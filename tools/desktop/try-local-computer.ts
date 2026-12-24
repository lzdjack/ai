// pnpm desktop:computer —— AC5-4b 验收（docs/07 AC5-4b，06 §16.8）：PC 客户端里「让 AI 用这台电脑」。
// 要先 pnpm dev:up 和 pnpm dev（cc-app、页面、模拟服务都在跑）。不跑 AI 回合，不调模型。
//   1. 新注册一个账号，起客户端（独立的用户目录）登录，选「使用这台电脑」进工作台
//   2. AI 同事右栏「我的电脑」：还没有电脑，底部一行「也可以让 AI 用这台电脑 · 登记本机」
//   3. 点「登记本机」：弹窗两种用法，默认隔离的工作区（macOS、Windows），出网照「AI 同事出网」的规则走；
//      「直接用这台电脑」空间没打开，不能选
//   4. 点「登记本机」：一步连上（不用终端、不复制码），服务端多一台 local-host 电脑，隔离程度对得上
//   4b. 隔离工作区出网（AC5-4c）：经执行器的本机出口连本机的服务被出口代理拦下（个人电脑连本机要写规则），
//       「全局 AI」的出网记录里看得到这台电脑，记成个人电脑；不经出口直连在沙箱里不通
//   5. 管理员打开「直接用这台电脑」，在「设置」里换成直接用、保存：执行器重连，服务端看到 host
//   6. 「移除本机」：服务端那台电脑没了，这台电脑上的身份被删掉，卡片回到登记前
// 窗口截图（亮色、暗色）放在 ~/.cloudcraft-dev/qa/AC5-4b/。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '@cloudcraft/config';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { ROOT } from '../fixtures/lib.ts';

type Json = Record<string, unknown>;
const c = loadConfig();
const appBase = `http://127.0.0.1:${c.CC_APP_PORT}`;
const mailpit = `http://127.0.0.1:${c.CC_MAILPIT_UI_PORT}`;
const DESKTOP = path.join(ROOT, 'apps', 'desktop');
const PASSWORD = 'demo-password-123';
const SANDBOX = process.platform === 'darwin' || process.platform === 'win32';
const fail = (m: string): never => {
  throw new Error(m);
};

async function waitFor<T>(
  what: string,
  fn: () => Promise<T | null | undefined | false>,
  ms: number,
) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > until) return fail(`等了 ${ms / 1000}s 还没有${what}`);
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

// ---------- 1. a new account ----------
const run = Date.now().toString(36);
const email = `local-computer-${run}@demo.test`;
const post = (p: string, body: unknown) =>
  fetch(`${appBase}${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
if ((await post('/v1/auth/otp', { email, purpose: 'register' })).status !== 202)
  fail('验证码没发出去');
const otp = await waitFor(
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
const reg = await post('/v1/auth/register', {
  email,
  code: otp,
  password: PASSWORD,
  display_name: '登记本机验收',
});
if (!reg.ok) fail(`注册失败：${reg.status} ${await reg.text()}`);
const token = ((await reg.json()) as { tokens: { access_token: string } }).tokens.access_token;
const call = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`${appBase}${p}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json)}`);
  return json;
};
await call('PATCH', '/v1/me/preferences', { locale: 'zh-CN' });
const me = (await call('GET', '/v1/me')) as { workspaces: { id: string; kind: string }[] };
const wsId = (me.workspaces.find((w) => w.kind === 'personal') ?? fail('新账号没有个人空间')).id;
const ws = `/v1/workspaces/${wsId}`;
// a topic besides the main conversation, so the page is past its first-open state and shows the right rail
await call('POST', `${ws}/ai/sessions`, {});
console.log(`▶ 新账号 ${email}（验证码走 mailpit）`);

interface Pc {
  id: string;
  kind: string;
  provider: string;
  state: string;
  isolation: string | null;
}
const computers = async () =>
  ((await call('GET', `${ws}/ai/computers`)) as unknown as { items: Pc[] }).items;
const device = async () => (await computers()).find((x) => x.kind === 'device') ?? null;

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-local-computer-'));
const userData = path.join(scratch, 'user-data');
/** where the client keeps this computer's identities (apps/desktop main.ts runnerSource) */
const IDENTITY = path.join(c.CC_DATA_DIR, 'desktop-runner', 'computer', wsId);
const qa = path.join(c.CC_DATA_DIR, 'qa', 'AC5-4b');
fs.mkdirSync(qa, { recursive: true });
const ok: string[] = [];
const build = spawnSync(process.execPath, ['build-electron.mjs'], {
  cwd: DESKTOP,
  stdio: 'inherit',
});
if (build.status !== 0) fail('客户端打包失败');
const electronBin = createRequire(path.join(DESKTOP, 'package.json'))(
  'electron',
) as unknown as string;
let app: ElectronApplication | null = null;
let page: Page | null = null;

/** the executor the client started (a child of Electron's main process) and the loopback port it opened for the sandbox */
function egressOutlet(electronPid: number): number {
  const kids = (pid: number): number[] => {
    const out = (() => {
      try {
        return execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' });
      } catch {
        return '';
      }
    })();
    const ids = out.split('\n').filter(Boolean).map(Number);
    return ids.flatMap((k) => [k, ...kids(k)]);
  };
  for (const pid of kids(electronPid)) {
    const cmd = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
    if (!cmd.includes('computer/main.ts')) continue;
    const lsof = execFileSync(
      'lsof',
      ['-nP', '-a', '-p', String(pid), '-iTCP@127.0.0.1', '-sTCP:LISTEN'],
      { encoding: 'utf8' },
    );
    const port = /127\.0\.0\.1:(\d+) \(LISTEN\)/.exec(lsof)?.[1];
    if (port) return Number(port);
  }
  return fail('没找到执行器给隔离区开的本机出口');
}

const shot = async (page: Page, name: string) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(400);
    await page.screenshot({
      path: path.join(qa, `${name}-${scheme === 'light' ? '亮色' : '暗色'}.png`),
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

try {
  app = await _electron.launch({
    executablePath: electronBin,
    args: [path.join(DESKTOP, 'dist-electron', 'main.cjs'), `--user-data-dir=${userData}`],
    cwd: DESKTOP,
    env: { ...(process.env as Record<string, string>) },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForLoadState('domcontentloaded');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.locator('button[type=submit]').click();
  await page.getByText('选择云匠在哪里为你干活').waitFor({ timeout: 60_000 });
  await page.getByRole('button', { name: '使用这台电脑并继续' }).click();
  // a new space opens on the first-run setup; skip it
  await page.getByText('稍后再填，先进入工作台').click({ timeout: 120_000 });
  ok.push('✓ 登录，选「使用这台电脑」，跳过第一次接入');

  // ---------- 2. no computer yet: the offer line ----------
  const offer = page.getByText('也可以让 AI 用这台电脑');
  await offer.waitFor({ timeout: 120_000 });
  await shot(page, '1-还没登记');
  ok.push('✓ 右栏「我的电脑」：也可以让 AI 用这台电脑 · 登记本机');

  // ---------- 3. the dialog ----------
  const card = page.locator('.aic-mini', { hasText: '我的电脑' });
  await card.getByRole('button', { name: '登记本机' }).click();
  const dlg = page.locator('.aic-reg');
  await dlg.getByText('工具齐了').or(dlg.getByText('还缺工具')).waitFor({ timeout: 20_000 });
  await dlg.getByText(/找到浏览器|没找到浏览器/).waitFor({ timeout: 20_000 });
  const sandboxOpt = dlg.locator('.aic-reg-opt', { hasText: '隔离的工作区' });
  const hostOpt = dlg.locator('.aic-reg-opt', { hasText: '直接用这台电脑' });
  await dlg.getByText('空间管理员没打开').waitFor({ timeout: 10_000 });
  if (!(await hostOpt.isDisabled())) fail('空间没打开时「直接用这台电脑」还能选');
  if (SANDBOX && (await sandboxOpt.getAttribute('aria-pressed')) !== 'true')
    fail('默认没选隔离的工作区');
  await sandboxOpt.getByText('出网照「AI 同事出网」的规则走').waitFor({ timeout: 5_000 });
  await shot(page, '2-登记弹窗');
  ok.push(
    `✓ 弹窗：默认${SANDBOX ? '隔离的工作区' : '（这台电脑不能隔离）'}；「直接用这台电脑」空间没打开，不能选`,
  );
  if (!SANDBOX) fail('这台电脑不能隔离：隔离的工作区不能选，下面的步骤要先打开「直接用这台电脑」');

  // ---------- 4. register: one step, no terminal ----------
  const t0 = Date.now();
  await dlg.getByRole('button', { name: '登记本机' }).click();
  await dlg.waitFor({ state: 'detached', timeout: 90_000 });
  const pc = await waitFor(
    '服务端的本机在线',
    async () => {
      const d = await device();
      return d?.state === 'online' ? d : null;
    },
    20_000,
  );
  if (pc.provider !== 'local-host') fail(`服务端那台电脑不是本机：${pc.provider}`);
  if (pc.isolation !== 'sandbox') fail(`隔离程度应是 sandbox，看到 ${pc.isolation}`);
  if (!fs.existsSync(path.join(IDENTITY, 'identity.json'))) fail('这台电脑上没有存下身份');
  await card.getByText('这台 Mac · 在线').waitFor({ timeout: 20_000 });
  await shot(page, '3-本机在线');
  ok.push(
    `✓ 点「登记本机」${((Date.now() - t0) / 1000).toFixed(1)}s 连上；服务端：本机、隔离的工作区、在线`,
  );

  // ---------- 4b. the sandbox goes out only under the AI network rules ----------
  const outlet = egressOutlet(app!.process().pid!);
  const target = `http://127.0.0.1:${c.CC_APP_PORT}/healthz`;
  const via = execFileSync(
    'curl',
    [
      '-s',
      '-m',
      '10',
      '-o',
      '/dev/null',
      '-w',
      '%{http_code}',
      // NO_PROXY of this machine often names 127.0.0.1, and curl would pass the outlet by
      '--noproxy',
      '',
      '-x',
      `http://127.0.0.1:${outlet}`,
      target,
    ],
    { encoding: 'utf8' },
  );
  if (via !== '403') fail(`经本机出口连本机服务应被拦下（403），看到 ${via}`);
  const direct = execFileSync(
    'sandbox-exec',
    [
      '-p',
      `(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:${outlet}"))`,
      'sh',
      '-c',
      `curl -s -m 5 --noproxy '*' ${target} || echo direct-failed`,
    ],
    { encoding: 'utf8' },
  );
  if (!direct.includes('direct-failed')) fail(`沙箱里直连居然通了：${direct}`);
  const evs = await waitFor(
    '出网记录里的本机',
    async () => {
      const r = (await call('GET', `${ws}/ai-egress/events`)) as {
        items: {
          computer_kind: string;
          computer_owner: string | null;
          host: string;
          outcome: string;
        }[];
      };
      return r.items.filter((e) => e.host === '127.0.0.1' && e.outcome === 'blocked');
    },
    20_000,
  );
  if (evs[0]!.computer_kind !== 'personal' || !evs[0]!.computer_owner)
    fail(`出网记录应记成个人电脑、带主人，看到 ${JSON.stringify(evs[0])}`);
  const dock = page.locator('.cc-dock');
  await dock.getByRole('button', { name: '设置' }).click();
  await page.locator('.set-left').getByRole('button', { name: '全局 AI' }).click();
  await page.getByText('最近出网记录').waitFor({ timeout: 20_000 });
  await page.locator('.aig-all').last().click();
  await page.getByText('登记本机验收').first().waitFor({ timeout: 20_000 });
  await shot(page, '3b-出网记录');
  await page.keyboard.press('Escape');
  await dock.getByRole('button', { name: 'AI 同事' }).click();
  await card.waitFor({ timeout: 20_000 });
  ok.push(
    `✓ 隔离工作区出网：经本机出口（${outlet}）连本机服务被拦下，出网记录记成个人电脑、${evs[0]!.computer_owner}；沙箱里直连不通`,
  );

  // ---------- 5. the admin opens 直接用这台电脑, the member switches ----------
  const g = (await call('GET', `${ws}/ai-guard`)) as {
    rev: number;
    guard: { capabilities: Record<string, boolean> };
  };
  await call('PUT', `${ws}/ai-guard`, {
    rev: g.rev,
    guard: { ...g.guard, capabilities: { ...g.guard.capabilities, local_direct: true } },
  });
  await card.getByRole('button', { name: '设置' }).click();
  await dlg.getByText('已连上服务器').waitFor({ timeout: 20_000 });
  await hostOpt.click();
  await shot(page, '4-设置换用法');
  await dlg.getByRole('button', { name: '保存' }).click();
  await dlg.waitFor({ state: 'detached', timeout: 90_000 });
  await waitFor(
    '服务端看到直接用这台电脑',
    async () => {
      const d = await device();
      return d?.state === 'online' && d.isolation === 'host';
    },
    20_000,
  );
  const mode = JSON.parse(fs.readFileSync(path.join(IDENTITY, 'desktop.json'), 'utf8')) as {
    mode: string;
  };
  if (mode.mode !== 'host') fail(`客户端存的用法应是 host，看到 ${mode.mode}`);
  ok.push('✓ 管理员打开后换成「直接用这台电脑」：重连，服务端隔离程度 host，不用重新登记');

  // ---------- 6. remove ----------
  await card.getByRole('button', { name: '设置' }).click();
  await dlg.getByRole('button', { name: '移除本机' }).click();
  await dlg.waitFor({ state: 'detached', timeout: 30_000 });
  await offer.waitFor({ timeout: 20_000 });
  await waitFor('服务端那台本机没了', async () => !(await device()), 20_000);
  if (fs.existsSync(IDENTITY)) fail('这台电脑上的身份没删掉');
  ok.push('✓ 移除本机：服务端那台没了，身份删掉，卡片回到登记前');
} catch (e) {
  await page?.screenshot({ path: path.join(qa, '失败时.png') }).catch(() => {});
  throw e;
} finally {
  await app?.close().catch(() => {});
  console.log(ok.join('\n'));
  console.log(`截图：${qa}`);
}
