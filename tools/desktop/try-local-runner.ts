// pnpm desktop:local —— M3j 验收（docs/07 M3j，06 §5.3a）：PC 客户端里内置的本机执行器。
// 要先 pnpm dev:up 和 pnpm dev（cc-app、页面、模拟服务都在跑）；电脑上要有 Git、Node、pnpm、rg。
//   1. 新注册一个账号，在它的个人空间接入模拟 GitLab、demo 两仓
//   2. 起客户端（独立的用户目录）登录：个人空间还没有执行器，出「选择执行环境」
//   3. 点「使用这台电脑并继续」，看「正在准备这台电脑」，计时到两台个人执行器在线、进入工作台
//   4. 建一张单，本机执行器把它修到待我审核（演练引擎，不调模型；模型轮次经服务器开）
//   5. 关掉客户端执行器跟着停；再开客户端，执行器自动接上，不再出选择页
//   6. 在「设置 → 执行器」解绑 Bot 执行器：本机两台执行器停下，这台电脑上的身份被删掉
// 客户端窗口截图放在 ~/.cloudcraft-dev/qa/。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '@cloudcraft/config';
import { startLlmProxy } from '@cloudcraft/llm-proxy';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { deployDemoEnv } from '../fixtures/env.ts';
import { ROOT, loadBugs, withSim } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { drillEngineFile, setupDemoProject } from '../runner/demo-project.ts';

type Json = Record<string, unknown>;
const c = loadConfig();
const appBase = `http://127.0.0.1:${c.CC_APP_PORT}`;
const mailpit = `http://127.0.0.1:${c.CC_MAILPIT_UI_PORT}`;
const DESKTOP = path.join(ROOT, 'apps', 'desktop');
const PASSWORD = 'demo-password-123';
/** where the client keeps this computer's executors in development (apps/desktop main.ts) */
const RUNNER_BASE = path.join(c.CC_DATA_DIR, 'desktop-runner');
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
  const email = `local-runner-${run}@demo.test`;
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
    display_name: '本机执行器验收',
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
// the steps below read the screens' Chinese text, whatever language this computer is set to
await call('PATCH', '/v1/me/preferences', { locale: 'zh-CN' });
const me = (await call('GET', '/v1/me')) as { workspaces: { id: string; kind: string }[] };
const own = me.workspaces.find((w) => w.kind === 'personal') ?? fail('新账号没有个人空间');
const wsId = own.id;
const ws = `/v1/workspaces/${wsId}`;
console.log(`▶ 新账号 ${account.email}（验证码走 mailpit）`);

interface Runner {
  id: string;
  name: string;
  roles: string[];
  status: string;
  rev: number;
  last_heartbeat_at: string | null;
}
const runners = async () =>
  ((await call('GET', `${ws}/runners`)) as unknown as { items: Runner[] }).items.filter(
    (r) => r.status !== 'revoked',
  );
/** both of this computer's executors heartbeat after `since` */
const bothOnline = async (since: number) => {
  const rs = await runners();
  const fresh = rs.filter(
    (r) => r.last_heartbeat_at && Date.parse(r.last_heartbeat_at) >= since - 1000,
  );
  return fresh.length === 2 ? rs : null;
};

await seedDemoRepos(c);
const env = await deployDemoEnv(c);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-local-runner-'));
const userData = path.join(scratch, 'user-data');
const qa = path.join(c.CC_DATA_DIR, 'qa');
fs.mkdirSync(qa, { recursive: true });
const ok: string[] = [];
let electronApp: ElectronApplication | null = null;

const build = spawnSync(process.execPath, ['build-electron.mjs'], {
  cwd: DESKTOP,
  stdio: 'inherit',
});
if (build.status !== 0) fail('客户端打包失败');
const electronBin = createRequire(path.join(DESKTOP, 'package.json'))(
  'electron',
) as unknown as string;

/** the model proxy cc-app opens rounds on: one already running, else one with no model behind it */
const proxySocket = path.join(c.CC_DATA_DIR, 'run', 'llm-proxy.sock');
const proxyUp = () =>
  new Promise<boolean>((resolve) => {
    const req = http.request({ socketPath: proxySocket, path: '/info', timeout: 1000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => req.destroy());
    req.end();
  });

async function launch(engineFile: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await _electron.launch({
    executablePath: electronBin,
    args: [path.join(DESKTOP, 'dist-electron', 'main.cjs'), `--user-data-dir=${userData}`],
    cwd: DESKTOP,
    env: {
      ...(process.env as Record<string, string>),
      // the drill engine: the round is real, no model is called
      CC_AGENT_RUNTIME: path.join(ROOT, 'tools', 'runner', 'patch-engine.ts'),
      CC_PATCH_ENGINE_FILE: engineFile,
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

/** the client's executors for this space, as processes */
const executorPids = () =>
  spawnSync('pgrep', ['-f', `desktop-runner/runner/${wsId}`], { encoding: 'utf8' })
    .stdout.split('\n')
    .filter(Boolean);

await withSim(c, async (simBase) => {
  const proxy = (await proxyUp())
    ? null
    : await startLlmProxy({
        upstream: {
          api: 'openai-responses',
          baseUrl: 'http://127.0.0.1:9',
          apiKey: 'unused',
          model: 'none',
        },
        port: 0,
        controlSocket: proxySocket,
        keyFile: path.join(scratch, 'llm-proxy.key'),
      });
  try {
    const { project } = await setupDemoProject({
      call,
      ws,
      simBase,
      botToken: await botToken(simBase),
      testEnvUrl: env.url,
    });
    const bug = loadBugs().find((b) => b.id === 'B002')!;
    const engineFile = drillEngineFile(bug, scratch);

    // ---------- 2. signed in, a personal space with no executor: the first-run choice ----------
    let { app, page } = await launch(engineFile);
    electronApp = app;
    await page.locator('input[type=email]').fill(account.email);
    await page.locator('input[type=password]').fill(PASSWORD);
    await page.locator('button[type=submit]').click();
    await page.getByText('选择云匠在哪里为你干活').waitFor({ timeout: 20_000 });
    await page.screenshot({ path: path.join(qa, 'M3j-选择执行环境.png') });
    ok.push('✓ 登录后个人空间还没有执行器，出「选择执行环境」');

    // ---------- 3. 使用这台电脑: preparing, then both executors online ----------
    const t0 = Date.now();
    await page.getByRole('button', { name: '使用这台电脑并继续' }).click();
    await page.getByText('正在准备这台电脑').waitFor({ timeout: 10_000 });
    await page.screenshot({ path: path.join(qa, 'M3j-执行器初始化.png') });
    await page.getByText('工单', { exact: true }).first().waitFor({ timeout: 120_000 });
    const tReady = Date.now() - t0;
    const rs = await waitFor('两台执行器都在线', () => bothOnline(t0), 30_000);
    const names = rs.map((r) => `${r.name}（${r.roles.join('、')}）`).join('、');
    ok.push(`✓ 点「使用这台电脑并继续」${sec(tReady)} 后进入工作台；在线：${names}`);
    if (!fs.existsSync(path.join(RUNNER_BASE, 'runner', wsId, 'bot', 'credentials.json')))
      fail('本机没有存下 Bot 执行器的身份');

    // ---------- 4. a ticket fixed by this computer ----------
    const ticket = await call('POST', `${ws}/projects/${project}/tickets`, {
      title: bug.title,
      body: bug.report.trim(),
      repro_steps: bug.repro,
      priority: 'P1',
    });
    const t1 = Date.now();
    const done = await waitFor(
      '进入待我审核或需要协助',
      async () => {
        const d = await call('GET', `${ws}/tickets/${ticket.id}`);
        return d.status === 'in_review' || d.status === 'needs_help' ? d : null;
      },
      15 * 60_000,
    );
    if (done.status !== 'in_review')
      fail(`单子需要协助：${JSON.stringify((done.rounds as Json[])[0]?.reason)}`);
    ok.push(`✓ 建单 ${sec(Date.now() - t1)} 后本机执行器交付到待我审核（模型轮次经服务器开）`);

    // ---------- 5. closing the client stops them; opening it starts them again ----------
    await app.close();
    electronApp = null;
    await waitFor('客户端关掉后执行器停下', async () => executorPids().length === 0, 15_000);
    const t2 = Date.now();
    ({ app, page } = await launch(engineFile));
    electronApp = app;
    await page.getByText('工单', { exact: true }).first().waitFor({ timeout: 20_000 });
    if (await page.getByText('选择云匠在哪里为你干活').count()) fail('重开后又出了选择页');
    await waitFor('重开后两台执行器重新在线', () => bothOnline(t2), 60_000);
    ok.push(`✓ 关掉客户端执行器跟着停；重开 ${sec(Date.now() - t2)} 后自动接上，不再问`);

    // ---------- 6. removed in 设置 → 执行器: this computer forgets it ----------
    const bot = (await runners()).find((r) => r.roles.includes('bot')) ?? fail('没有 Bot 执行器');
    await call('POST', `${ws}/runners/${bot.id}/revoke`, { rev: bot.rev });
    await waitFor(
      '解绑后本机删掉执行器的身份',
      async () =>
        !fs.existsSync(path.join(RUNNER_BASE, 'runner', wsId, 'bot')) &&
        !fs.existsSync(path.join(RUNNER_BASE, 'runner', wsId, 'release')),
      30_000,
    );
    await waitFor('解绑后本机执行器停下', async () => executorPids().length === 0, 15_000);
    ok.push('✓ 解绑 Bot 执行器后，本机两台执行器停下，身份从这台电脑删掉');
    console.log(`\n${ok.join('\n')}\n· 截图：${qa}/M3j-*.png`);
  } catch (e) {
    console.error(`\n${ok.join('\n')}\n✗ ${(e as Error).message}`);
    process.exitCode = 1;
    // what the window showed when it stopped
    const shown = await electronApp?.firstWindow().catch(() => null);
    if (shown) {
      await shown.screenshot({ path: path.join(qa, 'M3j-失败时.png') }).catch(() => {});
      const text = await shown
        .locator('body')
        .innerText()
        .catch(() => '');
      console.error(`· 失败时窗口：${qa}/M3j-失败时.png\n${text.slice(0, 600)}`);
    }
  } finally {
    await electronApp?.close().catch(() => {});
    await proxy?.close();
    fs.rmSync(path.join(RUNNER_BASE, 'runner', wsId), { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
