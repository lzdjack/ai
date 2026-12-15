// The executors built into the desktop client (M3j; docs/06 §5.3a). For the signed-in user's personal
// space this computer runs two personal executors as child processes, one per key domain (06 §2.10):
// the Bot executor, whose steps run in the process sandbox (M3i), and the release executor. Their
// model requests go through the server (CC_RUNNER_MODEL=server), so no model key is on this computer.
//
// Preparing goes in the steps of PC-执行器初始化: the tools the steps call (on the login shell's PATH:
// an app opened from the Dock gets a bare one), registering (the page holds the session, so it asks
// the server for the one-time tokens), a browser (Chrome or Edge if installed, else Playwright's
// Chromium is downloaded), then the two processes until both say they are up. Afterwards they are
// watched: one that stops is started again, and one the server no longer accepts (removed in 设置 →
// 执行器) has its identity deleted.
//
// Each space's identities are kept apart (<base>/runner/<space>/<role>); steps never read them, nor
// the app's own profile with the session in it. The executors run from source with Electron as Node:
// the checkout's in development; a package carries them with their dependencies, and the tools the
// steps call, which then come first on the PATH (pack-local-runner.mjs).
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {
  fingerprintGroups,
  type LocalRunnerRole,
  type LocalRunnerStatus,
  type LocalRunnerTool,
} from '@cloudcraft/core-protocol';
import { allowFolders, allowedFolders } from '@cloudcraft/kernel-git/local';

export const TOOLS: LocalRunnerTool[] = ['git', 'node', 'pnpm', 'rg'];
const ROLES: LocalRunnerRole[] = ['bot', 'release'];
const ENTRY: Record<LocalRunnerRole, string> = {
  bot: 'apps/bot-executor/src/main.ts',
  release: 'apps/bot-executor/src/release/main.ts',
};
/** where a missing tool is got; Git on macOS comes with the system's command line tools instead */
export const DOWNLOAD: Record<LocalRunnerTool, string> = {
  git: 'https://git-scm.com/downloads',
  node: 'https://nodejs.org/zh-cn/download',
  pnpm: 'https://pnpm.io/zh/installation',
  rg: 'https://github.com/BurntSushi/ripgrep#installation',
};
/** the executors' exit code when the server refuses their identity for good (解绑, removed) */
const REFUSED = 3;
/** how long a starting executor may take to say it is up */
const UP_MS = 120_000;
/** an executor that stopped is started again after this, at most RESTARTS times in RESTART_WINDOW */
const RESTART_MS = 5_000;
const RESTARTS = 3;
const RESTART_WINDOW = 10 * 60_000;
/** lines of an executor's output kept for 复制出错信息 */
const TAIL = 40;
/** what of the app's environment the executors get */
export const KEEP_ENV = [
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SystemRoot',
  'COMSPEC',
  'PATHEXT',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMFILES',
  'PLAYWRIGHT_BROWSERS_PATH',
  // the engine a developer picks for a run without a model (tools/runner/patch-engine.ts)
  'CC_AGENT_RUNTIME',
  'CC_PATCH_ENGINE_FILE',
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface LocalRunnerOptions {
  /** the repository the executors run from (a package: the copy it carries) */
  root: string;
  /** the tools a package carries, put before the computer's own (its tools.json names the directories) */
  tools?: string;
  /** where they keep identities, data and logs */
  base: string;
  /** cc-app, where the page comes from */
  server: string;
  /** more paths steps never read (the app's own profile: the session is in it) */
  denyRead: string[];
  changed(ws: string, s: LocalRunnerStatus): void;
  /** opens a download page in the system browser */
  openExternal(url: string): void;
}

interface Space {
  status: LocalRunnerStatus;
  children: Partial<Record<LocalRunnerRole, ChildProcess>>;
  /** bumped by every start and stop: work of an older one stops where it notices */
  run: number;
  restarts: number[];
}

const idle = (): LocalRunnerStatus => ({
  state: 'none',
  step: null,
  missing: [],
  download: null,
  detail: null,
});

export function localRunners(o: LocalRunnerOptions) {
  const spaces = new Map<string, Space>();
  let searchPath: Promise<string> | null = null;

  function space(ws: string): Space {
    if (!UUID.test(ws)) throw new Error('bad workspace');
    let s = spaces.get(ws);
    if (!s) spaces.set(ws, (s = { status: idle(), children: {}, run: 0, restarts: [] }));
    return s;
  }
  function set(ws: string, patch: Partial<LocalRunnerStatus>) {
    const s = space(ws);
    s.status = { ...s.status, ...patch };
    o.changed(ws, s.status);
  }
  const dirOf = (ws: string, role: LocalRunnerRole) => path.join(o.base, 'runner', ws, role);
  const registered = (ws: string, role: LocalRunnerRole) =>
    fs.existsSync(path.join(dirOf(ws, role), 'credentials.json'));

  function stopChildren(s: Space) {
    s.run++;
    for (const c of Object.values(s.children)) c?.kill('SIGTERM');
    s.children = {};
  }

  /** Step 1; says which executors still have to be registered. Starts over what was under way. */
  async function check(ws: string): Promise<{ ok: boolean; register: LocalRunnerRole[] }> {
    const s = space(ws);
    stopChildren(s);
    s.restarts = [];
    set(ws, { state: 'preparing', step: 'tools', missing: [], download: null, detail: null });
    // a tool may have just been installed, and the shell's PATH changed with it
    searchPath = null;
    const PATH = await envPath();
    const missing: LocalRunnerTool[] = [];
    for (const t of TOOLS) if (!(await usable(t, PATH))) missing.push(t);
    if (missing.length) {
      set(ws, {
        state: 'failed',
        missing,
        detail: `not found: ${missing.join(', ')}\nPATH=${PATH}`,
      });
      return { ok: false, register: [] };
    }
    const register = ROLES.filter((r) => !registered(ws, r));
    if (register.length) set(ws, { step: 'register' });
    return { ok: true, register };
  }

  /** Steps 3 and 4, in the background: a browser, then the executors until both are up. */
  function start(ws: string, tokens: Partial<Record<LocalRunnerRole, string>>) {
    const s = space(ws);
    if (s.status.state !== 'preparing') throw new Error('not checked');
    const lacking = ROLES.filter((r) => !registered(ws, r) && !tokens[r]);
    if (lacking.length) throw new Error(`no enrollment token for ${lacking.join(', ')}`);
    const run = ++s.run;
    void (async () => {
      try {
        set(ws, { step: 'browser' });
        const browser = await findBrowser(ws, run);
        if (s.run !== run) return;
        set(ws, { step: 'connect', download: null });
        await Promise.all(ROLES.map((r) => launch(ws, r, run, tokens[r], browser)));
        if (s.run === run) set(ws, { state: 'running', step: null, detail: null });
      } catch (e) {
        if (s.run !== run) return;
        stopChildren(s);
        set(ws, { state: 'failed', download: null, detail: (e as Error).message });
      }
    })();
  }

  function fail(ws: string, detail: string) {
    const s = space(ws);
    if (s.status.state === 'preparing' && s.status.step === 'register')
      set(ws, { state: 'failed', detail: detail.slice(0, 4000) });
  }

  /** A new app run: starts the space's executors if this computer was prepared for it. */
  async function resume(ws: string) {
    const s = space(ws);
    if (s.status.state === 'preparing' || s.status.state === 'running') return;
    if (!ROLES.every((r) => registered(ws, r))) return;
    const c = await check(ws);
    if (c.ok && !c.register.length) start(ws, {});
  }

  /** The browser steps launch: an installed Chrome or Edge, else Playwright's own Chromium. */
  async function findBrowser(ws: string, run: number): Promise<string | null> {
    const own = installedBrowser(await envPath());
    if (own) return own;
    const cli = path.join(
      path.dirname(
        createRequire(path.join(o.root, 'packages/browser-sandbox/package.json')).resolve(
          'playwright-core/package.json',
        ),
      ),
      'cli.js',
    );
    let last = { at: Date.now(), mb: 0 };
    await new Promise<void>((resolve, reject) => {
      const p = spawn(process.execPath, [cli, 'install', 'chromium'], {
        env: { ...childEnv(process.env.PATH ?? ''), ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const tail: string[] = [];
      const read = (d: Buffer) => {
        const text = d.toString();
        keep(tail, text);
        // |■■■■■■■■       |  40% of 164.9 MiB
        const m = /(\d+)% of ([\d.]+) MiB/.exec(text.split('\n').at(-1) || text);
        if (!m || space(ws).run !== run) return;
        const total = Number(m[2]);
        const mb = (Number(m[1]) / 100) * total;
        const now = Date.now();
        const speed = now > last.at ? ((mb - last.mb) * 1000) / (now - last.at) : 0;
        last = { at: now, mb };
        set(ws, {
          download: {
            received_mb: Math.round(mb),
            total_mb: Math.round(total),
            mb_per_s: Math.max(0, Math.round(speed * 10) / 10),
          },
        });
      };
      p.stdout.on('data', read);
      p.stderr.on('data', read);
      p.on('error', reject);
      p.on('exit', (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`browser download failed (${code})\n${tail.join('\n')}`)),
      );
    });
    return null;
  }

  /** Starts one executor; resolves once it is up. Watched afterwards. */
  async function launch(
    ws: string,
    role: LocalRunnerRole,
    run: number,
    token: string | undefined,
    browser: string | null,
  ): Promise<void> {
    const s = space(ws);
    const dir = dirOf(ws, role);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const logs = path.join(o.base, 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const log = fs.createWriteStream(path.join(logs, `${ws}-${role}.log`), { flags: 'a' });
    const PATH = await envPath();
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(o.root, ENTRY[role])], {
      cwd: o.root,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...childEnv(PATH),
        ELECTRON_RUN_AS_NODE: '1',
        CC_RUNNER_SERVER: o.server,
        CC_DATA_DIR: path.join(o.base, 'data'),
        CC_RUNNER_DIR: dir,
        ...(token ? { CC_RUNNER_ENROLL_TOKEN: token } : {}),
        ...(role === 'bot'
          ? {
              CC_EXECUTOR_ISOLATION: 'process',
              CC_RUNNER_MODEL: 'server',
              // every identity of this computer, and the app's profile
              CC_EXECUTOR_DENY_READ: [path.join(o.base, 'runner'), ...o.denyRead].join(','),
              ...(browser ? { CC_BROWSER_EXECUTABLE: browser } : {}),
            }
          : {}),
      },
    });
    s.children[role] = child;
    const tail: string[] = [];
    const out = (d: Buffer) => {
      log.write(d);
      keep(tail, d.toString());
    };
    child.stdout!.on('data', out);
    child.stderr!.on('data', out);

    let up = false;
    await new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`the ${role} executor did not come up\n${tail.join('\n')}`));
      }, UP_MS);
      child.on('message', (m) => {
        if ((m as { cc_runner?: unknown })?.cc_runner !== 'up') return;
        up = true;
        clearTimeout(late);
        resolve();
      });
      child.on('error', (e) => {
        clearTimeout(late);
        reject(e);
      });
      child.on('exit', (code) => {
        clearTimeout(late);
        log.end();
        if (s.children[role] === child) delete s.children[role];
        if (code === REFUSED) {
          refused(ws, role, run);
          return reject(new Error(`the server refused the ${role} executor`));
        }
        if (!up)
          return reject(new Error(`the ${role} executor stopped (${code})\n${tail.join('\n')}`));
        if (s.run === run) restart(ws, role, run, browser, tail);
      });
    });
  }

  /**
   * The server no longer accepts this identity: removed in 设置 → 执行器, or unbound. The computer
   * stops working for the space altogether (half of it cannot fix and release); the other one, if
   * still registered, shows offline there and is removed the same way.
   */
  function refused(ws: string, role: LocalRunnerRole, run: number) {
    const s = space(ws);
    fs.rmSync(dirOf(ws, role), { recursive: true, force: true });
    if (s.run !== run) return;
    stopChildren(s);
    for (const r of ROLES) fs.rmSync(dirOf(ws, r), { recursive: true, force: true });
    s.status = idle();
    o.changed(ws, s.status);
  }

  function restart(
    ws: string,
    role: LocalRunnerRole,
    run: number,
    browser: string | null,
    tail: string[],
  ) {
    const s = space(ws);
    const now = Date.now();
    s.restarts = [...s.restarts.filter((t) => now - t < RESTART_WINDOW), now];
    if (s.restarts.length > RESTARTS) {
      stopChildren(s);
      set(ws, {
        state: 'failed',
        step: 'connect',
        detail: `the ${role} executor keeps stopping\n${tail.join('\n')}`,
      });
      return;
    }
    set(ws, { state: 'preparing', step: 'connect' });
    setTimeout(() => {
      if (s.run !== run) return;
      launch(ws, role, run, undefined, browser).then(
        () => {
          if (s.run === run && Object.keys(s.children).length === ROLES.length)
            set(ws, { state: 'running', step: null, detail: null });
        },
        (e: Error) => {
          if (s.run !== run) return;
          stopChildren(s);
          set(ws, { state: 'failed', step: 'connect', detail: e.message });
        },
      );
    }, RESTART_MS);
  }

  const install = (tool: LocalRunnerTool) => installTool(tool, o.openExternal);

  function envPath(): Promise<string> {
    return (searchPath ??= loginPath().then((p) =>
      [...carried(o.tools), p].filter(Boolean).join(path.delimiter),
    ));
  }

  /** 本机代码目录 (M3k): the space's Bot executor here, once registered (its id, not its secret) */
  function botExecutor(ws: string): string | null {
    space(ws);
    try {
      const c = JSON.parse(
        fs.readFileSync(path.join(dirOf(ws, 'bot'), 'credentials.json'), 'utf8'),
      ) as { runnerId?: unknown };
      return typeof c.runnerId === 'string' ? c.runnerId : null;
    } catch {
      return null;
    }
  }

  /**
   * 数据加密 (M3r): each executor of the space here and its fingerprint, computed from the public half
   * of the key it made on this computer, for a holder to compare with what the platform received.
   */
  function fingerprints(ws: string): Record<string, string[]> {
    space(ws);
    const out: Record<string, string[]> = {};
    for (const role of ROLES) {
      const dir = dirOf(ws, role);
      try {
        const c = JSON.parse(fs.readFileSync(path.join(dir, 'credentials.json'), 'utf8')) as {
          runnerId?: unknown;
        };
        const key = fs.readFileSync(
          path.join(dir, role === 'bot' ? 'bot_exec.key' : 'release_exec.key'),
          'utf8',
        );
        const spki = crypto
          .createPublicKey(crypto.createPrivateKey(key))
          .export({ type: 'spki', format: 'der' });
        if (typeof c.runnerId === 'string')
          out[c.runnerId] = fingerprintGroups(
            crypto.createHash('sha256').update(spki).digest('hex'),
          );
      } catch {
        // not registered here
      }
    }
    return out;
  }

  /** The folders the space's Bot executor may work in: read at each of its calls, so no restart. */
  function allow(ws: string, roots: string[], picked: ReadonlySet<string>) {
    space(ws);
    const dir = dirOf(ws, 'bot');
    if (!registered(ws, 'bot')) throw new Error('this computer has no Bot executor for the space');
    // only folders picked in the system window, or allowed before
    const before = new Set(allowedFolders(dir));
    for (const r of roots)
      if (!path.isAbsolute(r) || !fs.statSync(r, { throwIfNoEntry: false })?.isDirectory())
        throw new Error('not a folder');
      else if (!picked.has(r) && !before.has(fs.realpathSync(r))) throw new Error('not picked');
    allowFolders(dir, roots);
  }

  return {
    status: (ws: string) => space(ws).status,
    botExecutor,
    fingerprints,
    allow,
    check,
    start,
    fail,
    resume,
    install,
    stopAll() {
      for (const s of spaces.values()) stopChildren(s);
    },
  };
}

/** Git: the system's installer (the command line tools bring it); the others: their download page */
export function installTool(tool: LocalRunnerTool, openExternal: (url: string) => void) {
  if (!TOOLS.includes(tool)) throw new Error('bad tool');
  if (tool === 'git' && process.platform === 'darwin')
    spawn('xcode-select', ['--install'], { stdio: 'ignore', detached: true }).unref();
  else openExternal(DOWNLOAD[tool]);
}

export function keep(tail: string[], text: string) {
  for (const line of text.split(/\r?\n|\r/)) if (line.trim()) tail.push(line);
  tail.splice(0, Math.max(0, tail.length - TAIL));
}

export function childEnv(PATH: string): Record<string, string> {
  const env: Record<string, string> = { PATH };
  for (const k of KEEP_ENV) if (process.env[k]) env[k] = process.env[k]!;
  return env;
}

/** The directories on PATH of the tools a package carries. */
export function carried(dir: string | undefined): string[] {
  if (!dir) return [];
  const t = JSON.parse(fs.readFileSync(path.join(dir, 'tools.json'), 'utf8')) as { path: string[] };
  return t.path.map((d) => path.join(dir, d));
}

/** The login shell's PATH with the app's own: an app opened from the Dock gets a bare one. */
export async function loginPath(): Promise<string> {
  const own = (process.env.PATH ?? '').split(path.delimiter);
  if (process.platform === 'win32') return own.join(path.delimiter);
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  const out = await new Promise<string>((resolve) =>
    execFile(
      shell,
      ['-ilc', 'printf "\\n__CC_PATH__%s\\n" "$PATH"'],
      { timeout: 10_000, encoding: 'utf8' },
      (_e, stdout) => resolve(stdout ?? ''),
    ),
  );
  const fromShell = /__CC_PATH__(.*)/.exec(out)?.[1]?.split(':') ?? [];
  const usual = process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : [];
  return [...new Set([...fromShell, ...own, ...usual])].filter(Boolean).join(path.delimiter);
}

function onPath(cmd: string, PATH: string): string | null {
  const exts =
    process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of PATH.split(path.delimiter))
    for (const ext of exts) {
      const file = path.join(dir, cmd + ext);
      try {
        if (!fs.statSync(file).isFile()) continue;
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        // not here
      }
    }
  return null;
}

export async function usable(tool: LocalRunnerTool, PATH: string): Promise<boolean> {
  const file = onPath(tool, PATH);
  if (!file) return false;
  // macOS's /usr/bin/git is a stand-in until the command line tools are installed (running it
  // would put up their installer)
  if (tool === 'git' && process.platform === 'darwin' && file === '/usr/bin/git')
    return new Promise((resolve) =>
      execFile('xcode-select', ['-p'], { timeout: 10_000 }, (e) => resolve(!e)),
    );
  return true;
}

/** An installed Chrome or Edge, which browser steps launch instead of downloading Chromium. */
export function installedBrowser(PATH: string): string | null {
  const home = os.homedir();
  const files =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : process.platform === 'win32'
        ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
            .filter((d): d is string => !!d)
            .flatMap((d) => [
              path.join(d, 'Google/Chrome/Application/chrome.exe'),
              path.join(d, 'Microsoft/Edge/Application/msedge.exe'),
            ])
        : [];
  const found = files.find((f) => fs.existsSync(f));
  if (found) return found;
  if (process.platform !== 'linux') return null;
  for (const cmd of ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'chromium'])
    if (onPath(cmd, PATH)) return onPath(cmd, PATH);
  return null;
}
