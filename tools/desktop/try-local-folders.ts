// pnpm desktop:folders —— M3k 验收（docs/07 M3k，06 §10）：选本机代码目录当仓库，Bot 在副本上改。
// 要先起接口服务（4100）、页面（4300）和官方集成服务（4400），见 07 §9 交接栏；电脑上要有 Git、Node、pnpm、rg。
//   1. 新注册一个账号，客户端里「使用这台电脑」，进首次开工第 1 步：本机代码目录卡还没选目录
//   2. 点「选择目录 ›」，添加三个目录（系统的选择文件夹窗口换成依次给出这三个目录）：
//      放两个 demo 仓的目录、本身就是仓库的目录、没有仓库的目录；保存后卡上写识别了几个仓库
//   3. 登记本机（隔离的工作区），把两个 demo 仓接进项目，建一张单，修到待我审核（本机执行器做准备和回放；
//      AI 步是任务会话，任务的电脑就是这台、从选过的目录检出，交出时推回目录（AC6-7f）；这个空间的模型网关
//      指向本机假模型，不调模型）
//   4. 原目录的文件和当前分支都没动，修复分支回到了原仓库，推回目录的那次记成「这台电脑推的」
// 截图（亮暗各一张）放在 ~/.cloudcraft-dev/qa/M3k/；这次建的目录留在 ~/.cloudcraft-dev/local-folders/<次>/，可以去看原仓库。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { loadConfig } from '@cloudcraft/config';
import pg from 'pg';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { deployDemoEnv } from '../fixtures/env.ts';
import { ROOT, freshRepo, git, injectAll, loadBugs } from '../fixtures/lib.ts';
import { drillGateway } from '../runner/drill-model.ts';

type Json = Record<string, unknown>;
const c = loadConfig();
const appBase = `http://127.0.0.1:${c.CC_APP_PORT}`;
const mailpit = `http://127.0.0.1:${c.CC_MAILPIT_UI_PORT}`;
const DESKTOP = path.join(ROOT, 'apps', 'desktop');
const PASSWORD = 'demo-password-123';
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
  ['接口服务', `${appBase}/healthz`],
  ['页面', `http://127.0.0.1:${c.CC_WEB_PORT}/`],
  ['官方集成服务', c.CC_PLUGIN_MARKET],
] as const) {
  const up = await fetch(url, { signal: AbortSignal.timeout(2000) })
    .then((r) => r.ok)
    .catch(() => false);
  if (!up) {
    console.error(`✗ ${what}没在跑（${url}）`);
    process.exit(1);
  }
}

// ---------- the account ----------
const run = Date.now().toString(36);
const email = `local-folders-${run}@demo.test`;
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
const reg = await post('/v1/auth/register', {
  email,
  code,
  password: PASSWORD,
  display_name: '本机目录验收',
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
console.log(`▶ 新账号 ${email}`);

// ---------- the folders on this computer ----------
const scratch = path.join(c.CC_DATA_DIR, 'local-folders', run);
const workspace = path.join(scratch, 'workspace');
const solo = path.join(scratch, 'payroll-web');
const empty = path.join(scratch, 'demo');
fs.mkdirSync(workspace, { recursive: true });
fs.mkdirSync(empty, { recursive: true });
fs.writeFileSync(path.join(empty, 'readme.txt'), 'not a repository\n');
const bugs = loadBugs();
for (const r of ['demo-lib', 'demo-web'] as const) {
  await freshRepo(r, path.join(workspace, r));
  await injectAll(r, path.join(workspace, r), bugs);
}
fs.mkdirSync(solo);
await git(solo, ['init', '-q', '-b', 'main']);
fs.writeFileSync(path.join(solo, 'README.md'), '# payroll-web\n');
await git(solo, ['add', '-A']);
await git(solo, [
  '-c',
  'user.name=demo',
  '-c',
  'user.email=demo@demo.test',
  'commit',
  '-qm',
  'init',
]);
const libDir = path.join(workspace, 'demo-lib');
const libHead = (await git(libDir, ['rev-parse', 'HEAD'])).out.trim();

const env = await deployDemoEnv(c);
const qa = path.join(c.CC_DATA_DIR, 'qa', 'M3k');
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

let gateway: { close: () => Promise<void> } | null = null;
try {
  const bug = bugs.find((b) => b.id === 'B002')!;
  // the AI step is the dev server's task session: this workspace's model is the fake one
  gateway = await drillGateway(c, call, ws, [bug]);
  const app = await _electron.launch({
    executablePath: electronBin,
    args: [
      path.join(DESKTOP, 'dist-electron', 'main.cjs'),
      `--user-data-dir=${path.join(scratch, 'user-data')}`,
    ],
    cwd: DESKTOP,
    env: process.env as Record<string, string>,
  });
  electronApp = app;
  // the system's choose-folder window gives these folders, one each time
  await app.evaluate(
    ({ dialog }, folders) => {
      let i = 0;
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [folders[i++]!],
      })) as never;
    },
    [workspace, solo, empty],
  );
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForLoadState('domcontentloaded');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.locator('button[type=submit]').click();
  await page.getByRole('button', { name: '使用这台电脑并继续' }).click({ timeout: 20_000 });

  // ---------- 1. step 1: the card with no folder yet ----------
  await page.getByText('还没选目录').waitFor({ timeout: 120_000 });
  await shot(page, '第1步-还没选目录');
  ok.push('✓ 首次开工第 1 步出「本机代码目录」卡：写这台电脑的名字、还没选目录');
  await waitFor(
    '本机 Bot 执行器登记好',
    async () => fs.existsSync(path.join(RUNNER_BASE, 'runner', wsId, 'bot', 'credentials.json')),
    120_000,
  );

  // ---------- 2. the drawer: three folders, then saved ----------
  await page.getByRole('button', { name: '选择目录 ›' }).click();
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '添加目录' }).click();
  await page.getByText('找到 2 个仓库').waitFor({ timeout: 15_000 });
  await page.getByText('这个目录就是仓库').waitFor();
  await page.getByText('没找到 Git 仓库').waitFor();
  await shot(page, '增减目录');
  ok.push('✓ 抽屉里三个目录：找到 2 个仓库 / 这个目录就是仓库 / 没找到 Git 仓库');
  await page.getByRole('button', { name: '保存（3 个仓库）' }).click();
  await page.getByText('识别 3 个本地仓库').waitFor({ timeout: 30_000 });
  await shot(page, '第1步-已选目录');
  const conns = (await call('GET', `${ws}/connectors`)).items as Json[];
  const conn = conns.find((x) => x.plugin_id === 'kernel.local') ?? fail('没有存下本机代码目录');
  ok.push('✓ 保存后卡上写「识别 3 个本地仓库」，空间里多了本机代码目录这个代码来源');

  // the AI step's task works on this computer (AC6-7f): 登记本机, as the page does it, in a sandbox
  const { code } = (await call('POST', `${ws}/ai/computers/device-code`)) as { code: string };
  await page.evaluate(
    ([id, c]) =>
      (
        window as unknown as {
          ccHost: { runner: { computer: { register(w: string, m: string, c: string): unknown } } };
        }
      ).ccHost.runner.computer.register(id, 'sandbox', c),
    [wsId, code] as const,
  );
  await waitFor(
    '本机登记成 AI 同事的电脑、在线',
    async () =>
      ((await call('GET', `${ws}/ai/computers`)).items as Json[]).some(
        (x) => x.kind === 'device' && x.state === 'online',
      ),
    90_000,
  );

  // ---------- 3. the two demo repositories in a project, a ticket fixed on this computer ----------
  const remote = (
    (await call('GET', `${ws}/connectors/${conn.id}/remote-repos?q=demo-`)).items as Json[]
  ).filter((r) => String(r.path).startsWith(workspace));
  if (remote.length !== 2)
    fail(`第 2 步列出的 demo 仓不是两个：${remote.map((r) => r.path).join('、')}`);
  const attached = (
    (await call('POST', `${ws}/repos/batch-attach`, {
      connector_id: conn.id,
      remote_ids: remote.map((r) => r.remote_id),
    })) as { items: Json[] }
  ).items;
  const web = attached.find((r) => String(r.path).endsWith('demo-web'))!;
  const lib = attached.find((r) => String(r.path).endsWith('demo-lib'))!;
  const webRw = web.project_id
    ? web
    : await call('PATCH', `${ws}/repos/${web.id}`, { access_mode: 'read_write' });
  const project = webRw.project_id as string;
  if (!lib.project_id)
    await call('PATCH', `${ws}/repos/${lib.id}`, {
      access_mode: 'read_write',
      project_id: project,
    });
  await call('POST', `${ws}/projects/${project}/environments`, {
    env_code: 'test',
    name: '测试环境',
    env_tier: 'test_gate',
    entry_url: env.url,
  }).catch(() => null);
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
  ok.push(`✓ 建单 ${sec(Date.now() - t1)} 后本机执行器在副本上修到待我审核`);

  // ---------- 4. the folder itself is as it was; the fix branch came back to it ----------
  const status = (await git(libDir, ['status', '--porcelain'])).out.trim();
  const head = (await git(libDir, ['rev-parse', 'HEAD'])).out.trim();
  const branch = (await git(libDir, ['symbolic-ref', '--short', 'HEAD'])).out.trim();
  if (status || head !== libHead || branch !== 'main')
    fail(
      `原目录被动了：分支 ${branch}，${head === libHead ? '提交没变' : '提交变了'}，改动 ${status}`,
    );
  const fixes = (await git(libDir, ['branch', '--list', 'fix/*'])).out.trim();
  if (!fixes) fail('原仓库里没有修复分支');
  ok.push(
    `✓ 原目录的文件和当前分支 main 都没动；修复分支 ${fixes.replace(/^[*\s]+/, '')} 回到了原仓库`,
  );
  // the push back is on record as this computer's (no API lists pushes: read the table, past row security)
  const db = new pg.Client({
    connectionString: `postgres://postgres:${encodeURIComponent(c.CC_PG_SUPERUSER_PASSWORD)}@${c.CC_PG_HOST}:${c.CC_PG_PORT}/${c.CC_PG_DATABASE}`,
  });
  await db.connect();
  const pushes = await db
    .query<{ via: string; outcome: string }>(
      `select via, outcome from git_pushes where workspace_id = $1 and ref like 'refs/heads/fix/%'`,
      [wsId],
    )
    .finally(() => db.end());
  const mine = pushes.rows.filter((r) => r.via === 'computer');
  if (!mine.length || mine.some((r) => r.outcome !== 'pushed'))
    fail(`推回目录没记成这台电脑推的：${JSON.stringify(pushes.rows)}`);
  ok.push(`✓ 推回目录记了 ${mine.length} 次「这台电脑推的」，都推成了`);
  console.log(`\n${ok.join('\n')}\n· 截图：${qa}/\n· 目录：${scratch}`);
} catch (e) {
  console.error(`\n${ok.join('\n')}\n✗ ${(e as Error).message}`);
  process.exitCode = 1;
  const shown = await electronApp?.firstWindow().catch(() => null);
  if (shown) {
    await shown.screenshot({ path: path.join(qa, '失败时.png') }).catch(() => {});
    const text = await shown
      .locator('body')
      .innerText()
      .catch(() => '');
    console.error(`· 失败时窗口：${qa}/失败时.png\n${text.slice(0, 600)}`);
  }
} finally {
  await electronApp?.close().catch(() => {});
  await gateway?.close();
  fs.rmSync(path.join(RUNNER_BASE, 'runner', wsId), { recursive: true, force: true });
}
