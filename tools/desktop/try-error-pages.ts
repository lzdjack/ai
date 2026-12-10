// pnpm desktop:errors —— 桌面客户端出错页走查（01「桌面客户端出错页」，apps/desktop/src/main/page-guard.ts）：
// 开发版客户端打开一个本机假页面（CC_DESKTOP_URL），逐个造出七种情况，看窗口里是不是对应的出错页、能不能回来：
//   1. 正常打开：页面画出内容，不出出错页
//   2. 连不上：页面服务停掉 → 「连不上服务器」，原因「连接被拒绝」；服务起来后自己重试回到页面
//   3. 502：页面服务回 502 → 「服务器出错了」；服务正常后自己重试回来
//   4. 没画出来：页面加载完但 #root 一直是空的 → 「页面没能打开」；点「重新加载」回来
//   5. 崩溃：页面进程被结束 → 「页面没能打开」；点「重新加载」回来
//   6. 卡住：页面死循环，心跳没回应 → 「页面没能打开」，原因「卡住了」；点「重新加载」回来
//   7. 一打开就卡住：页面加载完马上死循环，没画出东西 → 「页面没能打开」，原因「没有显示内容」；点「重新加载」回来
// 亮色、暗色各走一遍，出错页截图放在 <数据目录>/qa/desktop-errors/。不用起接口服务和模拟服务。
// 所有操作走主进程（webContents），页面进程崩了、卡住了也照样能读能截图。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '@cloudcraft/config';
import { _electron, type ElectronApplication } from 'playwright-core';
import messages from '../../i18n/zh-CN.json' with { type: 'json' };
import { ROOT } from '../fixtures/lib.ts';

const c = loadConfig();
const DESKTOP = path.join(ROOT, 'apps', 'desktop');
const SECONDS = { load: 5, retry: 3, blank: 3, hung: 4 };
const out = path.join(c.CC_DATA_DIR, 'qa', 'desktop-errors');
fs.mkdirSync(out, { recursive: true });

const msg = messages as Record<string, string>;
const t = (key: string, values: Record<string, string | number> = {}) =>
  Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), msg[key] ?? key);

// ---------- the page the client opens ----------
type Mode = 'ok' | 'blank' | 'stuck' | '502';
let mode: Mode = 'ok';
const page = http.createServer((_req, res) => {
  if (mode === '502') {
    res.writeHead(502, { 'content-type': 'text/plain' }).end('bad gateway');
    return;
  }
  const root = mode === 'ok' ? '<main>workbench</main>' : '';
  const stuck =
    mode === 'stuck' ? '<script>onload = () => setTimeout(() => { for (;;); })</script>' : '';
  res
    .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    .end(`<!doctype html><title>workbench</title><div id="root">${root}</div>${stuck}`);
});
const listen = (port = 0) =>
  new Promise<number>((resolve) =>
    page.listen(port, '127.0.0.1', () => resolve((page.address() as AddressInfo).port)),
  );
const stop = () =>
  new Promise<void>((resolve) => {
    page.close(() => resolve());
    page.closeAllConnections();
  });
const port = await listen();
const URL_ = `http://127.0.0.1:${port}/`;

// ---------- the client ----------
const build = spawnSync(process.execPath, ['build-electron.mjs'], {
  cwd: DESKTOP,
  stdio: 'inherit',
});
if (build.status !== 0) throw new Error('客户端打包失败');
const electronBin = createRequire(path.join(DESKTOP, 'package.json'))(
  'electron',
) as unknown as string;

/** runs `js` in the window's page from the main process; null when the page cannot answer */
async function inPage<T>(app: ElectronApplication, js: string): Promise<T | null> {
  return app.evaluate(async ({ BrowserWindow }, code) => {
    const wc = BrowserWindow.getAllWindows()[0]?.webContents;
    if (!wc || wc.isCrashed()) return null;
    return Promise.race([
      wc.executeJavaScript(code, true).catch(() => null),
      new Promise((r) => setTimeout(() => r(null), 800)),
    ]);
  }, js) as Promise<T | null>;
}

const STATE = `(() => {
  const h = document.querySelector('.cc-err-h');
  if (h) return { error: h.textContent, reason: document.querySelectorAll('.cc-err-kv span')[1]?.textContent ?? '' };
  const r = document.getElementById('root');
  return { drawn: location.href.startsWith(${JSON.stringify(URL_)}) && !!r && r.childElementCount > 0 };
})()`;
type State = { error?: string; reason?: string; drawn?: boolean };

async function waitFor(
  app: ElectronApplication,
  what: string,
  ok: (s: State) => boolean,
  seconds: number,
) {
  const end = Date.now() + seconds * 1000;
  let last: State | null = null;
  while (Date.now() < end) {
    last = await inPage<State>(app, STATE);
    if (last && ok(last)) return last;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${seconds} 秒内没等到${what}，最后看到 ${JSON.stringify(last)}`);
}

async function shot(app: ElectronApplication, name: string) {
  await new Promise((r) => setTimeout(r, 400));
  const png = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'),
  );
  fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(png, 'base64'));
}

const open = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }, u) => {
    void BrowserWindow.getAllWindows()[0]!
      .webContents.loadURL(u)
      .catch(() => undefined);
  }, URL_);
const retry = (app: ElectronApplication) =>
  inPage(app, `document.querySelector('[data-act="retry"]').click(); 1`);
const drawn = (s: State) => !!s.drawn;
/** waits for the page drawn, then for the client to see it too (it looks every second) */
async function back(app: ElectronApplication, what: string, seconds: number) {
  await waitFor(app, what, drawn, seconds);
  await new Promise((r) => setTimeout(r, 1500));
}
const errorOf = (title: string, reasons: string[]) => (s: State) =>
  s.error === t(title) && reasons.includes(s.reason ?? '');

const ok: string[] = [];
for (const theme of ['light', 'dark'] as const) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-desktop-errors-'));
  const app = await _electron.launch({
    executablePath: electronBin,
    args: [path.join(DESKTOP, 'dist-electron', 'main.cjs'), `--user-data-dir=${userData}`],
    cwd: DESKTOP,
    // the error page follows the system's light / dark; Playwright stands in for the system here
    colorScheme: theme,
    env: {
      ...process.env,
      CC_DESKTOP_URL: URL_,
      CC_DESKTOP_LOAD_SECONDS: String(SECONDS.load),
      CC_DESKTOP_RETRY_SECONDS: String(SECONDS.retry),
      CC_DESKTOP_BLANK_SECONDS: String(SECONDS.blank),
      CC_DESKTOP_HUNG_SECONDS: String(SECONDS.hung),
    },
  });
  try {
    await app.firstWindow();
    const tag = theme === 'light' ? '亮色' : '暗色';
    const step = (name: string) => ok.push(`${name}（${tag}）`);

    // 1. opens normally
    mode = 'ok';
    await back(app, '页面画出内容', 15);
    await shot(app, `正常打开-${tag}`);
    step('正常打开');

    // 2. the server is down, then back
    await stop();
    await open(app);
    await waitFor(
      app,
      '「连不上服务器」',
      errorOf('desktop.error.net.title', [t('desktop.error.reason.refused')]),
      10,
    );
    await shot(app, `连不上-${tag}`);
    await listen(port);
    await back(app, '自己重试回到页面', SECONDS.retry + 8);
    step('连不上 → 自己回来');

    // 3. 502, then fine
    mode = '502';
    await open(app);
    await waitFor(
      app,
      '「服务器出错了」',
      errorOf('desktop.error.server.title', [t('desktop.error.reason.status_502')]),
      10,
    );
    await shot(app, `502-${tag}`);
    mode = 'ok';
    await back(app, '自己重试回到页面', SECONDS.retry + 8);
    step('502 → 自己回来');

    // 4. loads but draws nothing
    mode = 'blank';
    await open(app);
    const blank = t('desktop.error.reason.page_blank', { seconds: SECONDS.blank });
    await waitFor(
      app,
      '「没有显示内容」',
      errorOf('desktop.error.page.title', [blank]),
      SECONDS.blank + 8,
    );
    await shot(app, `没画出来-${tag}`);
    mode = 'ok';
    await retry(app);
    await back(app, '重新加载后回到页面', 10);
    step('没画出来 → 重新加载');

    // 5. the page's process dies
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer(),
    );
    const gone = ['page_crashed', 'page_killed'].map((k) => t(`desktop.error.reason.${k}`));
    await waitFor(app, '「页面进程崩溃」', errorOf('desktop.error.page.title', gone), 10);
    await shot(app, `崩溃-${tag}`);
    await retry(app);
    await back(app, '重新加载后回到页面', 10);
    step('崩溃 → 重新加载');

    // 6. the page stops answering
    await inPage(app, 'setTimeout(() => { for (;;); }, 50); 1');
    const hung = t('desktop.error.reason.page_hung', { seconds: SECONDS.hung });
    await waitFor(
      app,
      '「页面卡住了」',
      errorOf('desktop.error.page.title', [hung]),
      SECONDS.hung + 10,
    );
    await shot(app, `卡住-${tag}`);
    await retry(app);
    await back(app, '重新加载后回到页面', 10);
    step('卡住 → 重新加载');

    // 7. stuck as soon as it loads, before drawing anything
    mode = 'stuck';
    await open(app);
    await waitFor(
      app,
      '「没有显示内容」',
      errorOf('desktop.error.page.title', [blank]),
      SECONDS.blank + 8,
    );
    await shot(app, `一打开就卡住-${tag}`);
    mode = 'ok';
    await retry(app);
    await back(app, '重新加载后回到页面', 10);
    step('一打开就卡住 → 重新加载');
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  }
}
await stop();
console.log(`✓ 桌面出错页走查通过 ${ok.length} 项：\n  ${ok.join('\n  ')}\n截图：${out}`);
