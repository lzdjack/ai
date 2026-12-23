/* global document, Node -- used only inside page.evaluate callbacks, which run in the page */
// Runs inside the browser container (docs/06 §5.2): headless Chromium with no network at all. Every
// request the page makes is sent to the host over stdout and answered over stdin; the host decides
// (local build / environment / refused). The host also sends the commands, one at a time.
// Protocol, one JSON per line:
//   out {t:'req', id, url, method, headers, body, nav}   in {t:'res', id, status, headers, body} | {t:'res', id, abort:true}
//   in  {t:'cmd', cid, op, ...}                          out {t:'done', cid, ok, data?, error?}
//   out {t:'console', text} | {t:'pageerror', text} | {t:'crash'} | {t:'ready'}
//   out {t:'frame', data}  a screencast frame (JPEG, base64) while recording; the host stamps the time
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

// by path: on Windows this file and the driver are on drives of their own, with no node_modules above
const driver = path.join(process.env.CC_PW_DRIVER, 'index.mjs');
const { chromium } = await import(pathToFileURL(driver).href);

const ACTION_MS = 5000;
const VIEW = { width: 1280, height: 800 };
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const pending = new Map();
let seq = 0;
const ask = (m) =>
  new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    send({ ...m, id });
  });

const init = JSON.parse(process.env.CC_BROWSER_INIT ?? '{}');
// a browser already on the executor's machine when it was given one (Chrome, Edge; M3j), with a
// temporary profile of its own as every launch has
const executablePath = process.env.CC_BROWSER_EXECUTABLE;
const args = ['--disable-dev-shm-usage'];

/**
 * In a Windows AppContainer (CC_BROWSER_CONNECT=port) the browser does not answer on the pipes
 * Playwright launches it with, so it is started here and spoken to over its own port, which only
 * this run can reach. The switches are the ones of Playwright's that a page or a screenshot shows.
 */
async function overPort() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-'));
  const child = spawn(
    executablePath ?? chromium.executablePath(),
    [
      ...['--headless', '--no-sandbox', '--no-first-run', '--no-startup-window', '--disable-sync'],
      ...['--disable-extensions', '--disable-background-networking', '--disable-component-update'],
      ...['--disable-default-apps', '--disable-popup-blocking', '--disable-prompt-on-repost'],
      ...['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
      ...['--disable-renderer-backgrounding', '--disable-ipc-flooding-protection'],
      ...['--force-color-profile=srgb', '--hide-scrollbars', '--mute-audio'],
      ...['--remote-debugging-port=0', `--user-data-dir=${profile}`, ...args],
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const address = await new Promise((resolve, reject) => {
    let log = '';
    child.stderr.on('data', (d) => {
      if (log === null) return;
      log += d;
      const at = /DevTools listening on (ws:\S+)/.exec(log)?.[1];
      if (at) resolve(at);
      if (at) log = null;
    });
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`the browser ended (${code}): ${log ?? ''}`)));
  });
  process.once('exit', () => child.kill());
  return chromium.connectOverCDP(address);
}
const browser =
  process.env.CC_BROWSER_CONNECT === 'port'
    ? await overPort()
    : await chromium.launch({ args, ...(executablePath ? { executablePath } : {}) });
const ctx = await browser.newContext({
  serviceWorkers: 'block',
  viewport: VIEW,
  locale: init.locale ?? 'zh-CN',
});
if (init.initScript) await ctx.addInitScript(init.initScript);
// kept only when the host asks for it at the end (a run that did not go as expected); no sources
if (init.trace) await ctx.tracing.start({ screenshots: true, snapshots: true, sources: false });
/** where the page is being redirected to (see the route below), and the last document's status */
let redirecting = null;
let docStatus = 0;
await ctx.routeWebSocket(/.*/, (ws) => ws.close());
await ctx.route('**/*', async (route) => {
  const req = route.request();
  const r = await ask({
    t: 'req',
    url: req.url(),
    method: req.method(),
    headers: await req.allHeaders(),
    body: req.postDataBuffer()?.toString('base64') ?? null,
    nav: req.isNavigationRequest(),
  });
  if (r.abort) return route.abort('blockedbyclient').catch(() => {});
  const location = r.headers?.location;
  if (req.isNavigationRequest() && r.status >= 300 && r.status < 400 && location) {
    // Chromium does not route the request that follows a fulfilled redirect (with no network it
    // would fail), so the page redirects itself; Set-Cookie still comes with this response.
    const target = new URL(location, req.url()).href;
    redirecting = target;
    const headers = { ...r.headers, 'content-type': 'text/html; charset=utf-8' };
    delete headers.location;
    return route
      .fulfill({
        status: 200,
        headers,
        body: `<!doctype html><meta charset="utf-8"><script>location.replace(${JSON.stringify(target)})</script>`,
      })
      .catch(() => {});
  }
  if (req.isNavigationRequest()) docStatus = r.status;
  return route
    .fulfill({ status: r.status, headers: r.headers, body: Buffer.from(r.body ?? '', 'base64') })
    .catch(() => {});
});
const page = await ctx.newPage();
page.setDefaultTimeout(ACTION_MS);
page.on(
  'console',
  (m) => m.type() === 'error' && send({ t: 'console', text: m.text().slice(0, 500) }),
);
page.on('pageerror', (e) => send({ t: 'pageerror', text: String(e).slice(0, 500) }));
page.on('crash', () => send({ t: 'crash' }));

function locate(l) {
  let x;
  if (l.role) x = page.getByRole(l.role, l.name ? { name: l.name } : {});
  else if (l.text) x = page.getByText(l.text);
  else if (l.label) x = page.getByLabel(l.label);
  else x = page.locator(l.css);
  return l.nth !== undefined ? x.nth(l.nth) : x.first();
}

// ---- recording (06 §5.2): CDP screencast while the steps run; the host encodes the video ----

let cast = null;
async function recordStart() {
  cast = await ctx.newCDPSession(page);
  cast.on('Page.screencastFrame', (f) => {
    send({ t: 'frame', data: f.data });
    cast?.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cast.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 70,
    maxWidth: VIEW.width,
    maxHeight: VIEW.height,
  });
}
async function recordStop() {
  const c = cast;
  cast = null;
  await c?.send('Page.stopScreencast').catch(() => {});
  await c?.detach().catch(() => {});
}

/** Acts on an element and says where it was, as a share of the viewport (for the click ring). */
async function acting(x, fn) {
  await x.scrollIntoViewIfNeeded({ timeout: ACTION_MS }).catch(() => {});
  const b = await x.boundingBox().catch(() => null);
  await fn(x);
  return {
    box: b && {
      x: b.x / VIEW.width,
      y: b.y / VIEW.height,
      w: b.width / VIEW.width,
      h: b.height / VIEW.height,
    },
  };
}

// ---- the Bot's own browser (06 §5.2): an aria snapshot with refs, actions by ref ----

/** A sign-in form or a captcha in the way: the Bot must stop and leave it to people (AUTH_REQUIRED). */
async function authWall() {
  if (await page.locator(PASSWORD).count()) return 'login_form';
  const captcha = await page
    .locator('iframe[src*="captcha" i], [class*="captcha" i], [id*="captcha" i], .geetest_holder')
    .count();
  return captcha ? 'captcha' : null;
}

/** With an account that may only look: a control whose words say it changes data, or a form submit (06 §5.2). */
async function writeControl(x) {
  return x
    .evaluate((target, words) => {
      // only what acts like a control: a sortable header or a row that opens details is browsing
      const el = target.closest(
        'button, a, input[type=submit], input[type=button], input[type=image], [role=button], [role=menuitem], [role=link]',
      );
      if (!el) return null;
      const text = [el.innerText, el.value, el.getAttribute('aria-label'), el.title]
        .filter((v) => typeof v === 'string' && v)
        .join(' ')
        .trim()
        .slice(0, 120);
      const lower = text.toLowerCase();
      const submits =
        (el.tagName === 'BUTTON' &&
          (el.getAttribute('type') ?? 'submit') === 'submit' &&
          el.form) ||
        (el.tagName === 'INPUT' && ['submit', 'image'].includes(el.type));
      return submits || words.some((w) => lower.includes(w)) ? text || el.tagName : null;
    }, init.writeWords ?? [])
    .catch(() => null);
}

async function act(c) {
  const x = page.locator(`aria-ref=${c.ref}`);
  if (!(await x.count())) return { missing: true };
  if (init.readOnly && c.action === 'click') {
    const w = await writeControl(x);
    if (w) return { blocked: w };
  }
  const r = await acting(x, (el) =>
    c.action === 'fill'
      ? el.fill(c.value ?? '')
      : c.action === 'select'
        ? el.selectOption(c.value ?? '')
        : el.click(),
  );
  await settle();
  return { ...r, url: page.url(), auth: await authWall() };
}

async function expectText(c) {
  const mode = c.mode ?? 'contains';
  const deadline = Date.now() + ACTION_MS;
  let actual;
  for (;;) {
    actual = c.in
      ? await locate(c.in)
          .innerText({ timeout: 1000 })
          .catch(() => null)
      : await page.locator('body').innerText();
    if (actual !== null) {
      const t = actual.trim();
      const ok =
        mode === 'equals'
          ? t === c.text
          : mode === 'not_contains'
            ? !t.includes(c.text)
            : t.includes(c.text);
      if (ok) return { ok: true, actual: t.slice(0, 300) };
    }
    if (Date.now() > deadline)
      return { ok: false, actual: actual === null ? null : actual.trim().slice(0, 300) };
    await page.waitForTimeout(150);
  }
}

// ---- environment sign-in (06 §2.4 env_accounts): a generic login form, no site-specific script ----

const PASSWORD = 'input[type=password]:visible';
/** where a signed-in page usually shows who you are */
const IDENTITY = [
  '[data-user-name]',
  '[data-testid="user-name"]',
  '.user-name',
  '.username',
  '.user-info .name',
  '#username',
];

async function settle() {
  await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
  // follow redirects the page does for us, up to a few hops
  for (let i = 0; i < 10 && redirecting; i++) {
    const target = redirecting;
    redirecting = null;
    await page
      .waitForURL((u) => u.href === target, { waitUntil: 'load', timeout: 15000 })
      .catch(() => {});
  }
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
}

/** Fills the visible password field and the text field right before it, then submits with Enter. */
async function login(c) {
  await settle();
  const pw = page.locator(PASSWORD).first();
  if (!(await pw.count())) return { form: false };
  if (c.user) {
    const marked = await pw.evaluate((el) => {
      const fields = [...document.querySelectorAll('input')].filter((x) => {
        const t = (x.getAttribute('type') || 'text').toLowerCase();
        return ['text', 'email', 'tel', ''].includes(t) && x.offsetParent !== null;
      });
      const before = fields.filter(
        (x) => x.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      const f = before[before.length - 1] ?? fields[0];
      if (!f) return false;
      f.setAttribute('data-cc-login-user', '');
      return true;
    });
    if (marked) await page.locator('[data-cc-login-user]').first().fill(c.user);
  }
  await pw.fill(c.pass);
  await pw.press('Enter');
  await settle();
  return { form: true };
}

async function probe() {
  await settle();
  const form = (await page.locator(PASSWORD).count()) > 0;
  const identity = await page.evaluate((sels) => {
    for (const s of sels) {
      const el = document.querySelector(s);
      const t = (el?.getAttribute('data-user-name') || el?.textContent || '').trim();
      if (t) return t.slice(0, 120);
    }
    return null;
  }, IDENTITY);
  return { login_form: form, identity };
}

async function run(c) {
  switch (c.op) {
    case 'goto': {
      docStatus = 0;
      const r = await page.goto(c.url, { waitUntil: 'load', timeout: 15000 });
      if (redirecting) await settle();
      return { status: docStatus || (r?.status() ?? 0) };
    }
    case 'add_cookies':
      await ctx.addCookies(c.cookies);
      return null;
    case 'login':
      return login(c);
    case 'probe':
      return probe();
    case 'set_read_only':
      // the account signed in as decides whether controls that change data are refused (06 §5.2)
      init.readOnly = !!c.value;
      return null;
    case 'click':
      return acting(locate(c.loc), (x) => x.click());
    case 'fill':
      return acting(locate(c.loc), (x) => x.fill(c.value));
    case 'select':
      return acting(locate(c.loc), (x) => x.selectOption(c.value));
    case 'record_start':
      return recordStart();
    case 'record_stop':
      return recordStop();
    case 'trace_stop': {
      if (!c.keep) {
        await ctx.tracing.stop();
        return null;
      }
      // the run's own temp dir
      const zip = path.join(os.tmpdir(), 'trace.zip');
      await ctx.tracing.stop({ path: zip });
      return fs.readFileSync(zip).toString('base64');
    }
    case 'open': {
      docStatus = 0;
      const r = await page.goto(c.url, { waitUntil: 'load', timeout: 15000 });
      await settle();
      return { status: docStatus || (r?.status() ?? 0), url: page.url(), auth: await authWall() };
    }
    case 'snapshot':
      return {
        url: page.url(),
        title: await page.title(),
        snapshot: await page.ariaSnapshot({ mode: 'ai' }),
      };
    case 'act':
      return act(c);
    case 'expect_text':
      return expectText(c);
    case 'screenshot':
      return (await page.screenshot({ type: 'png' })).toString('base64');
    case 'close':
      await browser.close();
      setImmediate(() => process.exit(0));
      return null;
    default:
      throw new Error(`unknown op ${c.op}`);
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.t === 'res') {
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  } else if (m.t === 'cmd') {
    run(m).then(
      (data) => send({ t: 'done', cid: m.cid, ok: true, data }),
      (e) =>
        send({
          t: 'done',
          cid: m.cid,
          ok: false,
          error: String(e?.message ?? e)
            .split('\n')[0]
            .slice(0, 500),
        }),
    );
  }
});
send({ t: 'ready' });
