// pnpm desktop:try —— U2 验收（docs/07 U2，06 §1.3）：真的 Electron 客户端打开工作台、收到桌面通知、
// cloudcraft:// 链接跳到工单。要先 pnpm dev:up 和 pnpm dev（cc-app、页面、模拟服务都在跑）。
//   1. 新注册一个账号（验证码从 mailpit 读），在它的空间接入模拟 GitLab、demo 两仓（和其他演练一样）
//   2. 起客户端（独立的用户目录），在登录页输入邮箱密码、勾「记住我」登录，看到工作台；
//      会话加密存放（文件里找不到令牌原文），关掉再开不用重新登录
//   3. 手建两张单，起执行器（准备和回放）；AI 步是 pnpm dev 服务端的任务会话，这个空间的模型网关指向本机假模型
//      （drill-model.ts drillGateway，不调模型），把第一张修到待我审核：客户端弹出「第 1 轮交付」的
//      系统通知，点通知跳到这张单
//   4. 在系统里打开 cloudcraft://workspaces/<空间>/tickets/<第二张单>，客户端切到第二张单
// 客户端窗口截图放在 ~/.cloudcraft-dev/qa/。第一次运行时 macOS 会把 cloudcraft:// 登记给开发版 Electron。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { ticketLink } from '@cloudcraft/core-protocol';
import { loadConfig } from '@cloudcraft/config';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { deployDemoEnv } from '../fixtures/env.ts';
import { ROOT, loadBugs, withSim } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { setupDemoProject } from '../runner/demo-project.ts';
import { DRILL_NAMESPACE } from '../runner/drill-db.ts';
import { drillGateway } from '../runner/drill-model.ts';

type Json = Record<string, unknown>;
const c = loadConfig();
const appBase = `http://127.0.0.1:${c.CC_APP_PORT}`;
const mailpit = `http://127.0.0.1:${c.CC_MAILPIT_UI_PORT}`;
const DESKTOP = path.join(ROOT, 'apps', 'desktop');
const PASSWORD = 'demo-password-123';
const fail = (m: string): never => {
  throw new Error(m);
};
const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

async function waitFor<T>(
  what: string,
  fn: () => Promise<T | null | undefined | false>,
  ms: number,
) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > until) return fail(`等了 ${sec(ms)} 还没有${what}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

for (const [what, url] of [
  ['cc-app', `${appBase}/healthz`],
  ['页面', `http://127.0.0.1:${c.CC_WEB_PORT}/`],
] as const) {
  const up = await fetch(url, { signal: AbortSignal.timeout(2000) })
    .then(() => true)
    .catch(() => false);
  if (!up) {
    console.error(`✗ ${what}没在跑：先 pnpm dev:up，再 pnpm dev`);
    process.exit(1);
  }
}

// ---------- 1. a new account and its demo project ----------
async function register() {
  const run = Date.now().toString(36);
  const email = `desktop-${run}@demo.test`;
  const post = (p: string, body: unknown) =>
    fetch(`${appBase}${p}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  if ((await post('/v1/auth/otp', { email, purpose: 'register' })).status !== 202)
    fail('验证码没发出去');
  const code = await waitFor(
    `发给 ${email} 的验证码`,
    async () => {
      const s = (await (
        await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)
      ).json()) as { messages: { ID: string }[] };
      if (!s.messages.length) return null;
      const m = (await (await fetch(`${mailpit}/api/v1/message/${s.messages[0]!.ID}`)).json()) as {
        Text: string;
      };
      return /\b(\d{6})\b/.exec(m.Text)?.[1];
    },
    20_000,
  );
  const r = await post('/v1/auth/register', {
    email,
    code,
    password: PASSWORD,
    display_name: '桌面验收',
    workspace_name: '桌面验收',
  });
  if (!r.ok) fail(`注册失败：${r.status} ${await r.text()}`);
  const { tokens } = (await r.json()) as { tokens: { access_token: string } };
  return { email, token: tokens.access_token };
}

const account = await register();
const call = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`${appBase}${p}`, {
    method,
    headers: {
      authorization: `Bearer ${account.token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json)}`);
  return json;
};
const me = (await call('GET', '/v1/me')) as { workspaces: { id: string }[] };
const wsId = me.workspaces[0]!.id;
const ws = `/v1/workspaces/${wsId}`;
console.log(`▶ 新账号 ${account.email}（验证码走 mailpit）`);

// the drill's own copy of the demo repos, every bug in it again (drill-db.ts DRILL_NAMESPACE)
await seedDemoRepos(c, { namespace: DRILL_NAMESPACE, reset: true });
const env = await deployDemoEnv(c);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-desktop-'));
const userData = path.join(scratch, 'user-data');
const qa = path.join(c.CC_DATA_DIR, 'qa');
fs.mkdirSync(qa, { recursive: true });
const ok: string[] = [];
let electronApp: ElectronApplication | null = null;
let executor: ReturnType<typeof spawn> | null = null;

// ---------- the client ----------
const build = spawnSync(process.execPath, ['build-electron.mjs'], {
  cwd: DESKTOP,
  stdio: 'inherit',
});
if (build.status !== 0) fail('客户端打包失败');
const electronBin = createRequire(path.join(DESKTOP, 'package.json'))(
  'electron',
) as unknown as string;

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await _electron.launch({
    executablePath: electronBin,
    args: [path.join(DESKTOP, 'dist-electron', 'main.cjs'), `--user-data-dir=${userData}`],
    cwd: DESKTOP,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

/** the workbench is open, whichever dock it lands on: its top bar's search */
const inWorkbench = (page: Page) => page.getByText('搜索工单、MR、发布记录').first();

/** the title of the ticket open in the conversation */
const openTitle = (page: Page) => page.locator('h1.ell').first().textContent({ timeout: 2000 });

await withSim(c, async (simBase) => {
  let gateway: { close: () => Promise<void> } | null = null;
  try {
    const { project } = await setupDemoProject({
      call,
      ws,
      simBase,
      botToken: await botToken(simBase),
      testEnvUrl: env.url,
      namespace: DRILL_NAMESPACE,
    });
    // the AI step is the dev server's task session: this workspace's model is the fake one
    gateway = await drillGateway(c, call, ws, loadBugs());

    // ---------- 2. sign in on the login page, the session survives a restart ----------
    let { app, page } = await launch();
    electronApp = app;
    const title = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.getTitle(),
    );
    // 「记住我」is on by default
    await page.locator('input[type=email]').fill(account.email);
    await page.locator('input[type=password]').fill(PASSWORD);
    await page.locator('button[type=submit]').click();
    // the personal workspace has no executor yet: 选择执行环境 comes first (M3j); the drill starts its
    // own executor below, so it goes in without one
    const skip = page.getByRole('button', { name: /^先跳过，进入工作台/ });
    await skip.or(inWorkbench(page)).first().waitFor({ timeout: 20_000 });
    if (await skip.isVisible()) await skip.click();
    await inWorkbench(page).waitFor({ timeout: 20_000 });
    const store = fs.readFileSync(path.join(userData, 'secure-store.json'), 'utf8');
    const sealed =
      (JSON.parse(store) as Record<string, string>)['cc.session'] ?? fail('登录后会话没有存起来');
    if (/eyJ|refresh|access/.test(Buffer.from(sealed, 'base64').toString('latin1')))
      fail('会话是明文存的');
    await page.screenshot({ path: path.join(qa, 'U2-客户端-工作台.png') });
    ok.push(`✓ 客户端窗口「${title}」：登录页登录后进入工作台，会话用系统钥匙串加密存放`);

    await app.close();
    ({ app, page } = await launch());
    electronApp = app;
    await inWorkbench(page).waitFor({ timeout: 20_000 });
    if (await page.locator('input[type=password]').count()) fail('重开客户端后又要求登录');
    ok.push('✓ 关掉再开客户端，不用重新登录');

    // ---------- 3. a delivered round raises a system notification; clicking it opens the ticket ----------
    await app.evaluate(({ Notification }) => {
      const g = globalThis as unknown as { notes: InstanceType<typeof Notification>[] };
      g.notes = [];
      const show = Notification.prototype.show;
      Notification.prototype.show = function (this: InstanceType<typeof Notification>) {
        g.notes.push(this);
        return show.call(this);
      };
    });
    const bug = loadBugs().find((b) => b.id === 'B002')!;
    const first = await call('POST', `${ws}/projects/${project}/tickets`, {
      title: bug.title,
      body: bug.report.trim(),
      repro_steps: bug.repro,
      priority: 'P1',
    });
    const t0 = Date.now();
    executor = spawn(
      process.execPath,
      ['--import', 'tsx', 'tools/dev/executor.ts', account.email],
      {
        cwd: ROOT,
        stdio: 'ignore',
        env: process.env,
      },
    );
    const done = await waitFor(
      '进入待我审核或需要协助',
      async () => {
        const d = await call('GET', `${ws}/tickets/${first.id}`);
        return d.status === 'in_review' || d.status === 'needs_help' ? d : null;
      },
      15 * 60_000,
    );
    if (done.status !== 'in_review')
      fail(`第一张单需要协助：${(done.rounds as Json[])[0]!.reason}`);
    executor.kill('SIGTERM');
    executor = null;
    const note = await waitFor(
      '桌面通知',
      () =>
        app.evaluate(() => {
          const n = (globalThis as unknown as { notes: { title: string; body: string }[] }).notes;
          return n.length ? { title: n.at(-1)!.title, body: n.at(-1)!.body } : null;
        }),
      30_000,
    );
    if (!note.title.includes(String(first.no))) fail(`通知不是这张单的：${note.title}`);

    // the second ticket is the one on screen, then the notice is clicked
    const second = await call('POST', `${ws}/projects/${project}/tickets`, {
      title: '桌面验收：深链接要跳到的单',
      body: '桌面客户端验收用，不用修。',
      priority: 'P3',
    });
    // the workbench opens on 全局 AI: the tickets are under 对话
    await page.locator('nav.cc-dock').getByLabel('对话', { exact: true }).click();
    await page.getByText(String(second.title)).first().click({ timeout: 20_000 });
    await waitFor('第二张单打开', async () => (await openTitle(page)) === second.title, 10_000);
    await app.evaluate(() =>
      (globalThis as unknown as { notes: { emit(e: string): void }[] }).notes.at(-1)!.emit('click'),
    );
    await waitFor(
      '点通知后打开那张单',
      async () => (await openTitle(page)) === first.title,
      10_000,
    );
    await page.screenshot({ path: path.join(qa, 'U2-客户端-点通知.png') });
    ok.push(
      `✓ 第一张单 ${sec(Date.now() - t0)} 后交付，客户端弹出系统通知「${note.title}」，点通知打开了这张单`,
    );

    // ---------- 4. a cloudcraft:// link opened by the system ----------
    const link = ticketLink(wsId, String(second.id));
    const opened =
      process.platform === 'darwin'
        ? spawnSync('open', [link]).status === 0
        : (await app.evaluate(({ app: a }, l) => a.emit('second-instance', {}, [l]), link), true);
    if (!opened) fail(`系统打不开 ${link}`);
    await waitFor('链接打开第二张单', async () => (await openTitle(page)) === second.title, 15_000);
    await page.screenshot({ path: path.join(qa, 'U2-客户端-深链接.png') });
    ok.push(`✓ 在系统里打开 ${link}，客户端切到第二张单 ${second.no}`);
    console.log(`\n${ok.join('\n')}\n· 截图：${qa}/U2-客户端-*.png`);
  } catch (e) {
    console.error(`\n${ok.join('\n')}\n✗ ${(e as Error).message}`);
    process.exitCode = 1;
  } finally {
    executor?.kill('SIGTERM');
    await electronApp?.close().catch(() => {});
    await gateway?.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
