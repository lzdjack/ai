// The computer's browser (docs/06 §16.8, AC5-4): one headless Chromium the executor starts the first
// time it is needed and closes after a while unused. The AI reads an accessibility snapshot with refs
// and acts by ref; whoever looks at the computer gets frames of the page (a screencast while someone
// is looking), and the person who took over sends clicks, wheel and keys. The executor starts the
// browser itself and connects over CDP, so in a server computer it runs as the ordinary user.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  COMPUTER_VIEWPORT,
  type BrowserActParams,
  type BrowserActResult,
  type BrowserOpenParams,
  type BrowserPage,
  type BrowserSnapshotResult,
  type ViewBox,
  type ViewFrameParams,
  type ViewFrameResult,
  type ViewInput,
} from '@cloudcraft/core-protocol/computer';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core';
import { ComputerError } from './workspace.ts';

export interface BrowserLimits {
  /** closed after this long with no call at all */
  idleMs: number;
  /** most of a snapshot one call returns */
  snapshotChars: number;
  /** most a view.frame waits for a newer frame */
  frameWaitMs: number;
  /** how long one action, or loading a page, may take */
  actionMs: number;
  /** a screencast runs while someone asked for a frame this recently */
  watchMs: number;
}
export const BROWSER_LIMITS: BrowserLimits = {
  idleMs: 15 * 60_000,
  snapshotChars: 60_000,
  frameWaitMs: 10_000,
  actionMs: 15_000,
  watchMs: 15_000,
};
/** how long the ring where the AI last acted stays on the picture, and how long it counts as using it */
const POINT_MS = 4_000;
const ACTIVE_MS = 30_000;
const JPEG_QUALITY = 60;

/** Chrome or Edge where they usually are; Playwright's own Chromium if it was downloaded */
function findExecutable(): string | null {
  const given = process.env.CC_BROWSER_EXECUTABLE;
  if (given) return given;
  const known =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ]
      : process.platform === 'win32'
        ? [
            `${process.env['PROGRAMFILES']}\\Google\\Chrome\\Application\\chrome.exe`,
            `${process.env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  let own: string | null = null;
  try {
    own = chromium.executablePath();
  } catch {
    // no registry entry
  }
  return [...known, ...(own ? [own] : [])].find((p) => fs.existsSync(p)) ?? null;
}

export interface ComputerBrowser {
  open(p: BrowserOpenParams): Promise<BrowserPage>;
  snapshot(): Promise<BrowserSnapshotResult>;
  act(p: BrowserActParams): Promise<BrowserActResult>;
  frame(p: ViewFrameParams): Promise<ViewFrameResult>;
  input(p: ViewInput): Promise<null>;
  close(): Promise<void>;
}

export function computerBrowser(o: {
  /** the executor's own folder: the browser's pid, and its profile unless it runs as another user */
  dir: string;
  /** a server computer: the browser runs as this user, who cannot enter `dir`, its profile in `home` */
  runAs?: { uid: number; gid: number; home: string };
  runEnv?: Record<string, string>;
  /** a member's computer in a sandbox: the egress outlet, so pages follow the AI network rules (AC5-4c) */
  proxy?: string;
  limits?: BrowserLimits;
}): ComputerBrowser {
  const limits = o.limits ?? BROWSER_LIMITS;
  const W = COMPUTER_VIEWPORT.width;
  const H = COMPUTER_VIEWPORT.height;
  let starting: Promise<{ browser: Browser; proc: ChildProcess }> | null = null;
  let page: Page | null = null;
  let lastUsed = Date.now();
  let idle: NodeJS.Timeout | null = null;

  // the newest frame, and who waits for the next one
  let seq = 0;
  let image = '';
  let cast: CDPSession | null = null;
  let castPage: Page | null = null;
  let watchedAt = 0;
  const waiters = new Set<() => void>();
  let point: { box: ViewBox; at: number } | null = null;
  let aiAt = 0;

  const touch = () => {
    lastUsed = Date.now();
    if (idle) return;
    idle = setInterval(() => {
      if (Date.now() - lastUsed > limits.idleMs) void close();
      else if (cast && Date.now() - watchedAt > limits.watchMs) void stopCast();
    }, 5_000);
    idle.unref();
  };

  function launch(): Promise<{ browser: Browser; proc: ChildProcess }> {
    const exe = findExecutable();
    if (!exe) throw new ComputerError('no_browser', 'no Chrome, Edge or Chromium on this computer');
    const profile = o.runAs
      ? path.join(o.runAs.home, '.cc-browser-profile')
      : path.join(o.dir, 'browser-profile');
    // a browser an earlier life of this executor left running (it was killed) holds the profile
    const pidFile = path.join(o.dir, 'browser.pid');
    const left = Number(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8') : 0);
    if (left > 0 && process.platform !== 'win32')
      try {
        // only if that process really is the browser on this profile: the number may be reused
        const cmd = execFileSync('ps', ['-p', String(left), '-o', 'command='], {
          encoding: 'utf8',
        });
        if (cmd.includes(`--user-data-dir=${profile}`)) process.kill(left, 'SIGKILL');
      } catch {
        // gone already
      }
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    if (o.runAs) fs.chownSync(profile, o.runAs.uid, o.runAs.gid);
    const proxy = o.proxy ?? o.runEnv?.HTTPS_PROXY;
    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      `--window-size=${W},${H}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--lang=zh-CN',
      // a server computer: the computer itself is the sandbox (a container or a VM with no user
      // namespaces for Chromium's own); everything goes through the egress proxy, which checks the
      // sites' certificates itself and shows the browser its own (so does a member's sandbox, AC5-4c)
      ...(o.runAs ? ['--no-sandbox'] : []),
      ...(proxy
        ? [
            `--proxy-server=${proxy}`,
            '--proxy-bypass-list=<-loopback>',
            '--ignore-certificate-errors',
          ]
        : []),
      'about:blank',
    ];
    const proc = spawn(exe, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: o.runAs
        ? { ...o.runEnv, PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: o.runAs.home }
        : process.env,
      ...(o.runAs ? { uid: o.runAs.uid, gid: o.runAs.gid } : {}),
    });
    if (proc.pid) fs.writeFileSync(pidFile, String(proc.pid), { mode: 0o600 });
    return new Promise((resolve, reject) => {
      const lines = readline.createInterface({ input: proc.stderr! });
      const tail: string[] = [];
      const fail = (why: string) => {
        lines.close();
        proc.kill('SIGKILL');
        reject(new ComputerError('no_browser', `the browser did not start: ${why}`));
      };
      const timer = setTimeout(() => fail(tail.join('\n') || 'timed out'), 30_000);
      proc.once('exit', (code) => {
        clearTimeout(timer);
        fail(tail.join('\n') || `exit ${code}`);
      });
      lines.on('line', (line) => {
        tail.push(line);
        if (tail.length > 20) tail.shift();
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(line);
        if (!m) return;
        clearTimeout(timer);
        proc.removeAllListeners('exit');
        chromium.connectOverCDP(m[1]!).then(
          (browser) => {
            proc.once('exit', () => {
              fs.rmSync(pidFile, { force: true });
              starting = null;
              page = null;
              cast = null;
              castPage = null;
            });
            resolve({ browser, proc });
          },
          (e: Error) => fail(e.message),
        );
      });
    });
  }

  /** the page the AI and the person see: the newest open one */
  async function current(): Promise<Page> {
    touch();
    starting ??= launch().catch((e: unknown) => {
      starting = null;
      throw e;
    });
    const { browser } = await starting;
    const ctx = browser.contexts()[0] ?? (await browser.newContext());
    const open = ctx.pages().filter((p) => !p.isClosed());
    const p = page && !page.isClosed() ? page : (open.at(-1) ?? (await ctx.newPage()));
    if (p !== page) {
      page = p;
      await p.setViewportSize({ width: W, height: H }).catch(() => {});
      // a link that opens a new tab: that tab is what everyone sees next
      ctx.removeAllListeners('page');
      ctx.on('page', (np) => {
        page = np;
        void np.setViewportSize({ width: W, height: H }).catch(() => {});
        if (cast) void startCast(np);
      });
      if (cast) await startCast(p);
    }
    return p;
  }

  function newFrame(data: string) {
    image = data;
    seq += 1;
    for (const w of waiters) w();
    waiters.clear();
  }

  async function startCast(p: Page) {
    await stopCast();
    const s = await p.context().newCDPSession(p);
    cast = s;
    castPage = p;
    s.on('Page.screencastFrame', (f: { data: string; sessionId: number }) => {
      if (cast !== s) return;
      newFrame(f.data);
      s.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
    });
    await s.send('Page.startScreencast', {
      format: 'jpeg',
      quality: JPEG_QUALITY,
      maxWidth: W,
      maxHeight: H,
    });
  }
  async function stopCast() {
    const s = cast;
    cast = null;
    castPage = null;
    await s?.send('Page.stopScreencast').catch(() => {});
    await s?.detach().catch(() => {});
  }

  async function settle(p: Page) {
    await p.waitForLoadState('load', { timeout: limits.actionMs }).catch(() => {});
    await p.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
  }
  const pageOf = async (p: Page) => ({ url: p.url(), title: await p.title().catch(() => '') });

  async function close() {
    if (idle) clearInterval(idle);
    idle = null;
    const s = starting;
    starting = null;
    page = null;
    await stopCast();
    if (!s) return;
    const { browser, proc } = await s.catch(() => ({ browser: null, proc: null }));
    await browser?.close().catch(() => {});
    proc?.kill('SIGKILL');
  }

  return {
    async open(p) {
      const pg = await current();
      aiAt = Date.now();
      let status: number;
      try {
        const r = await pg.goto(p.url, { waitUntil: 'load', timeout: limits.actionMs });
        status = r?.status() ?? 0;
      } catch (e) {
        throw new ComputerError('failed', (e as Error).message.split('\n')[0]!);
      }
      await settle(pg);
      return { ...(await pageOf(pg)), status };
    },

    async snapshot() {
      const pg = await current();
      aiAt = Date.now();
      const full = await pg.ariaSnapshot({ mode: 'ai' });
      return {
        ...(await pageOf(pg)),
        snapshot: full.slice(0, limits.snapshotChars),
        truncated: full.length > limits.snapshotChars,
      };
    },

    async act(p) {
      const pg = await current();
      aiAt = Date.now();
      const x = pg.locator(`aria-ref=${p.ref}`);
      if (!(await x.count())) return { ...(await pageOf(pg)), missing: true };
      await x.scrollIntoViewIfNeeded({ timeout: limits.actionMs }).catch(() => {});
      const b = await x.boundingBox().catch(() => null);
      if (b)
        point = {
          box: { x: b.x / W, y: b.y / H, w: b.width / W, h: b.height / H },
          at: Date.now(),
        };
      const t = { timeout: limits.actionMs };
      try {
        if (p.action === 'fill') await x.fill(p.value ?? '', t);
        else if (p.action === 'select') await x.selectOption(p.value ?? '', t);
        else if (p.action === 'press') await x.press(p.value ?? 'Enter', t);
        else await x.click(t);
      } catch (e) {
        throw new ComputerError('failed', (e as Error).message.split('\n')[0]!);
      }
      await settle(pg);
      return pageOf(pg);
    },

    async frame(p) {
      watchedAt = Date.now();
      const view = (pg: Page | null) => ({
        seq,
        image,
        url: pg?.url() ?? '',
        title: '',
        ai_point: point && Date.now() - point.at < POINT_MS ? point.box : null,
        ai_active: Date.now() - aiAt < ACTIVE_MS,
      });
      // looking does not start a browser, and does not keep one open
      if (!starting) return view(null);
      const pg = await current();
      if (!cast || castPage !== pg) await startCast(pg);
      if (!image)
        newFrame((await pg.screenshot({ type: 'jpeg', quality: JPEG_QUALITY })).toString('base64'));
      if (seq <= (p.after ?? 0)) {
        const wait = Math.min(p.wait_ms ?? 0, limits.frameWaitMs);
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            waiters.delete(done);
            resolve();
          };
          const timer = setTimeout(done, wait);
          waiters.add(done);
        });
      }
      return { ...view(pg), title: await pg.title().catch(() => '') };
    },

    async input(p) {
      const pg = await current();
      const at = { x: (p.x ?? 0.5) * W, y: (p.y ?? 0.5) * H };
      if (p.kind === 'click') await pg.mouse.click(at.x, at.y);
      else if (p.kind === 'wheel') {
        await pg.mouse.move(at.x, at.y);
        await pg.mouse.wheel(0, p.delta_y ?? 0);
      } else if (p.kind === 'key') await pg.keyboard.press(p.key ?? 'Enter');
      else await pg.keyboard.type(p.text ?? '');
      return null;
    },

    close,
  };
}
