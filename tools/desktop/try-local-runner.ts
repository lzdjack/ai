// pnpm desktop:local —— M3j 验收（docs/07 M3j，06 §5.3a）：PC 客户端里内置的本机执行器。
// 要先 pnpm dev:up 和 pnpm dev（cc-app、页面、模拟服务都在跑）；电脑上要有 Git、Node、pnpm、rg。
//   1. 新注册一个账号，在它的个人空间接入模拟 GitLab、demo 两仓
//   2. 起客户端（独立的用户目录）登录：个人空间还没有执行器，出「选择执行环境」
//   3. 点「使用这台电脑并继续」，看「正在准备这台电脑」，计时到两台个人执行器在线、进入工作台
//   4. 建一张单，修到待我审核：本机执行器做准备和回放，AI 步是 pnpm dev 服务端的任务会话，这个空间的模型网关
//      指向本机假模型（drill-model.ts drillGateway，不调模型）
//   5. 再建一张单，执行器在步骤里时关掉客户端：执行器不等步骤做完、跟着退出；再开客户端，执行器自动
//      接上、不再出选择页，没做完的步骤重新领到并交付
//   6. 在「设置 → 执行器」解绑 Bot 执行器：本机两台执行器停下，这台电脑上的身份被删掉
// 客户端窗口截图放在 ~/.cloudcraft-dev/qa/。
//
// --packaged（M3j-2，Windows 是 M3i-3）：起 pnpm desktop:pack 打好的安装包，执行器和 Git、Node、pnpm、rg 都用
// 包里带的；页面仍从本机 pnpm dev 来。macOS 直接起打包目录里的应用，Windows 起安装包装好的那份（先双击装好）。
// 第 3 步之后多核对执行器的 PATH 开头是包里的工具（Windows 读不到别的进程的环境变量，只核对进程）。
// 不签名的包（--unsigned 打的）每次重打 macOS 都当成新应用，首次启动会弹钥匙串授权窗把客户端卡住，
// 所以用替身钥匙串（--use-mock-keychain）起；带证书签名的包用真实钥匙串。
//
// 服务端在另一台电脑上（M3i-3：Windows 笔记本上没有服务端）：先用 ssh 把服务端的端口接到这台的 127.0.0.1，再填
//   CC_TRY_MODEL=<假模型地址>  假模型跑在服务端那台上（服务端要连得到它），这里只把空间的模型网关指过去
//   CC_TRY_APP_DIR=<目录>      客户端没装在默认位置时，它在哪
//
// --real-model（M3 收口）：第 4、5 步不接假模型，用 ~/.cloudcraft-dev/.env 里服务端默认的真实模型修，会花钱；
// 要先 pnpm llm-proxy。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '@cloudcraft/config';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { deployDemoEnv } from '../fixtures/env.ts';
import { ROOT, loadBugs, withSim } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { setupDemoProject } from '../runner/demo-project.ts';
import { DRILL_NAMESPACE } from '../runner/drill-db.ts';
import { drillGateway, pointGateway, serverProxyUp } from '../runner/drill-model.ts';

type Json = Record<string, unknown>;
const c = loadConfig();
const appBase = `http://127.0.0.1:${c.CC_APP_PORT}`;
const mailpit = `http://127.0.0.1:${c.CC_MAILPIT_UI_PORT}`;
const DESKTOP = path.join(ROOT, 'apps', 'desktop');
const PASSWORD = 'demo-password-123';
const PACKAGED = process.argv.includes('--packaged');
const REAL_MODEL = process.argv.includes('--real-model');
const WINDOWS = process.platform === 'win32';
const SHOT = WINDOWS ? 'M3i-3' : PACKAGED ? 'M3j-2' : 'M3j';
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
  const up = await fetch(url, { signal: AbortSignal.timeout(5000) })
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
  running_steps: number;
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

// the drill's own copy of the demo repos, every bug in it again (drill-db.ts DRILL_NAMESPACE)
await seedDemoRepos(c, { namespace: DRILL_NAMESPACE, reset: true });
const env = await deployDemoEnv(c);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-local-runner-'));
const userData = path.join(scratch, 'user-data');
/** where the client keeps this computer's executors (apps/desktop main.ts runnerSource) */
const RUNNER_BASE = PACKAGED
  ? path.join(scratch, 'CloudCraft Runner')
  : path.join(c.CC_DATA_DIR, 'desktop-runner');
const qa = path.join(c.CC_DATA_DIR, 'qa');
fs.mkdirSync(qa, { recursive: true });
const ok: string[] = [];
let electronApp: ElectronApplication | null = null;

/** the package pnpm desktop:pack made for this version; on Windows, as its installer put it */
function packagedApp(): string {
  if (WINDOWS) {
    const dir =
      process.env.CC_TRY_APP_DIR ||
      path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'cloudcraft-desktop');
    const exe = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).find(
      (f) => f.endsWith('.exe') && !/^uninstall/i.test(f),
    );
    return exe
      ? path.join(dir, exe)
      : fail(`${dir} 里没有装好的客户端（先装 pnpm desktop:pack 打的包）`);
  }
  if (process.platform !== 'darwin') return fail('--packaged 只走查 macOS 和 Windows 的安装包');
  const { version } = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8')) as {
    version: string;
  };
  const name = (JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n', 'zh-CN.json'), 'utf8')) as Json)[
    'app.name'
  ] as string;
  const dir = process.arch === 'arm64' ? 'mac-arm64' : 'mac';
  const bin = path.join(
    c.CC_DATA_DIR,
    'desktop-dist',
    version,
    dir,
    `${name}.app`,
    'Contents',
    'MacOS',
    name,
  );
  return fs.existsSync(bin) ? bin : fail(`没有打好的安装包：${bin}（先 pnpm desktop:pack）`);
}
if (!PACKAGED) {
  const build = spawnSync(process.execPath, ['build-electron.mjs'], {
    cwd: DESKTOP,
    stdio: 'inherit',
  });
  if (build.status !== 0) fail('客户端打包失败');
}
const electronBin = PACKAGED
  ? packagedApp()
  : (createRequire(path.join(DESKTOP, 'package.json'))('electron') as unknown as string);
/** the package's resources, where it carries the executors and their tools */
const RESOURCES = WINDOWS
  ? path.join(path.dirname(electronBin), 'resources')
  : path.join(path.dirname(path.dirname(electronBin)), 'Resources');

/**
 * an ad hoc signed package (--unsigned) is another app to macOS after every pack, so on its first launch
 * the keychain asks whether it may read 「云匠 Safe Storage」, and the client waits for that answer
 * where it keeps the session; such a package is run with a stand-in keychain. A package signed with a
 * certificate stays the same app across packs and is run with the real one.
 */
const ADHOC =
  PACKAGED &&
  !WINDOWS &&
  /Signature=adhoc/.test(
    spawnSync('codesign', ['-dv', path.dirname(path.dirname(path.dirname(electronBin)))], {
      encoding: 'utf8',
    }).stderr,
  );

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await _electron.launch({
    executablePath: electronBin,
    args: [
      ...(PACKAGED ? [] : [path.join(DESKTOP, 'dist-electron', 'main.cjs')]),
      `--user-data-dir=${userData}`,
      ...(ADHOC ? ['--use-mock-keychain'] : []),
    ],
    cwd: DESKTOP,
    env: {
      ...(process.env as Record<string, string>),
      // the package opens its server's page; here the one pnpm dev serves
      ...(PACKAGED ? { CC_DESKTOP_URL: `http://127.0.0.1:${c.CC_WEB_PORT}/` } : {}),
    },
  });
  const page = await app.firstWindow();
  // a server on another machine: the first page may take a while
  await page.waitForLoadState('domcontentloaded', { timeout: 90_000 });
  return { app, page };
}

/** the client's executors for this space, as processes */
const executorPids = () =>
  (WINDOWS
    ? spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'bot-executor.src.(release.)?main\\.ts' -and $_.ExecutablePath -eq $env:CC_TRY_APP } | ForEach-Object { $_.ProcessId }`,
        ],
        { encoding: 'utf8', env: { ...process.env, CC_TRY_APP: electronBin } },
      )
    : spawnSync(
        'pgrep',
        [
          '-f',
          PACKAGED ? 'Resources/executor/apps/bot-executor/src' : `desktop-runner/runner/${wsId}`,
        ],
        { encoding: 'utf8' },
      )
  ).stdout
    .split(/\r?\n/)
    .filter(Boolean);

/** the PATH an executor process runs with (ps shows a process's environment to its own user) */
const executorPath = (pid: string) =>
  / PATH=(\S+)/.exec(
    spawnSync('ps', ['eww', '-o', 'command=', '-p', pid], { encoding: 'utf8' }).stdout,
  )?.[1] ?? fail(`读不到执行器 ${pid} 的 PATH`);

await withSim(c, async (simBase) => {
  if (REAL_MODEL && !(await serverProxyUp(c))) fail('--real-model 要先起 pnpm llm-proxy');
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
    const bug = loadBugs().find((b) => b.id === 'B002')!;
    // the AI step is the dev server's task session: this workspace's model is the fake one
    if (process.env.CC_TRY_MODEL) await pointGateway(call, ws, process.env.CC_TRY_MODEL);
    else if (!REAL_MODEL) gateway = await drillGateway(c, call, ws, [bug]);

    // ---------- 2. signed in, a personal space with no executor: the first-run choice ----------
    let { app, page } = await launch();
    electronApp = app;
    await page.locator('input[type=email]').fill(account.email);
    await page.locator('input[type=password]').fill(PASSWORD);
    await page.locator('button[type=submit]').click();
    // a package's first start checks the whole app first
    await page.getByText('选择云匠在哪里为你干活').waitFor({ timeout: 60_000 });
    await page.screenshot({ path: path.join(qa, `${SHOT}-选择执行环境.png`) });
    ok.push('✓ 登录后个人空间还没有执行器，出「选择执行环境」');

    // ---------- 3. 使用这台电脑: preparing, then both executors online ----------
    const t0 = Date.now();
    await page.getByRole('button', { name: '使用这台电脑并继续' }).click();
    await page.getByText('正在准备这台电脑').waitFor({ timeout: 10_000 });
    await page.screenshot({ path: path.join(qa, `${SHOT}-执行器初始化.png`) });
    await page.getByText('搜索工单、MR、发布记录').first().waitFor({ timeout: 120_000 });
    const tReady = Date.now() - t0;
    const rs = await waitFor('两台执行器都在线', () => bothOnline(t0), 30_000);
    const names = rs.map((r) => `${r.name}（${r.roles.join('、')}）`).join('、');
    ok.push(`✓ 点「使用这台电脑并继续」${sec(tReady)} 后进入工作台；在线：${names}`);
    if (!fs.existsSync(path.join(RUNNER_BASE, 'runner', wsId, 'bot', 'credentials.json')))
      fail('本机没有存下 Bot 执行器的身份');
    if (PACKAGED) {
      const pids = executorPids();
      if (pids.length !== 2) fail(`包里的执行器应有两个进程，看到 ${pids.length} 个`);
      const tools = path.join(RESOURCES, 'tools');
      const manifest = JSON.parse(fs.readFileSync(path.join(tools, 'tools.json'), 'utf8')) as {
        path: string[];
      };
      const want = manifest.path.map((d) => path.join(tools, d));
      for (const pid of WINDOWS ? [] : pids) {
        const first = executorPath(pid).split(':').slice(0, want.length);
        if (first.join(':') !== want.join(':'))
          fail(`执行器 ${pid} 的 PATH 开头不是包里的工具：${first.join(':')}`);
      }
      // what those directories give, with nothing of this computer's before them
      const v = (cmd: string, args: string[]) =>
        spawnSync(cmd, args, {
          encoding: 'utf8',
          env: WINDOWS
            ? { SystemRoot: process.env.SystemRoot, PATH: want.join(';') }
            : { PATH: [...want, '/usr/bin:/bin'].join(':') },
          // pnpm there is a .cmd, which only a shell starts
          shell: WINDOWS,
        })
          .stdout.trim()
          .split('\n')[0];
      ok.push(
        `✓ 两个执行器进程都从安装包启动，${WINDOWS ? '包里的工具能用' : 'PATH 开头是包里的工具'}：${v('git', ['--version'])}、node ${v('node', ['--version'])}、pnpm ${v('pnpm', ['--version'])}、${v('rg', ['--version'])}`,
      );
    }

    // ---------- 4. a ticket fixed by this computer ----------
    const ticket = await call('POST', `${ws}/projects/${project}/tickets`, {
      title: bug.title,
      body: bug.report.trim(),
      repro_steps: bug.repro,
      priority: 'P1',
    });
    const t1 = Date.now();
    // 06 §13.2: the fixing starts on this computer within 20 seconds. The round and its steps open
    // as soon as the ticket is made; what tells is this computer's Bot executor taking a step.
    await waitFor(
      '本机 Bot 执行器领到这张单的步骤',
      async () => (await runners()).some((r) => r.roles.includes('bot') && r.running_steps > 0),
      20_000,
    );
    ok.push(`✓ 建单 ${sec(Date.now() - t1)} 后本机 Bot 执行器领到步骤开始修（20 秒内）`);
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
    ok.push(
      `✓ 建单 ${sec(Date.now() - t1)} 后本机执行器交付到待我审核（${REAL_MODEL ? '真实模型，' : ''}模型轮次经服务器开）`,
    );

    // ---------- 5. closing the client mid-step stops them; opening it starts them again ----------
    // a second ticket, so the client closes while the Bot executor is in a step: the executors do not
    // wait for it, and after reopening the step is taken again and the ticket still gets fixed
    const second = await call('POST', `${ws}/projects/${project}/tickets`, {
      title: `${bug.title}（关客户端重来）`,
      body: bug.report.trim(),
      repro_steps: bug.repro,
      priority: 'P1',
    });
    await waitFor(
      '本机 Bot 执行器领到第二张单的步骤',
      async () => (await runners()).some((r) => r.roles.includes('bot') && r.running_steps > 0),
      20_000,
    );
    await app.close();
    electronApp = null;
    const tClose = Date.now();
    await waitFor('客户端关掉后执行器停下', async () => executorPids().length === 0, 10_000);
    ok.push(`✓ 执行器在步骤里时关掉客户端，${sec(Date.now() - tClose)} 后执行器进程都退出`);
    const t2 = Date.now();
    ({ app, page } = await launch());
    electronApp = app;
    await page.getByText('搜索工单、MR、发布记录').first().waitFor({ timeout: 20_000 });
    if (await page.getByText('选择云匠在哪里为你干活').count()) fail('重开后又出了选择页');
    await waitFor('重开后两台执行器重新在线', () => bothOnline(t2), 60_000);
    ok.push(`✓ 重开 ${sec(Date.now() - t2)} 后执行器自动接上，不再问`);
    const again = await waitFor(
      '第二张单重新领到后进入待我审核或需要协助',
      async () => {
        const d = await call('GET', `${ws}/tickets/${second.id}`);
        return d.status === 'in_review' || d.status === 'needs_help' ? d : null;
      },
      15 * 60_000,
    );
    if (again.status !== 'in_review')
      fail(`第二张单需要协助：${JSON.stringify((again.rounds as Json[])[0]?.reason)}`);
    ok.push(`✓ 关客户端时没做完的步骤，重开 ${sec(Date.now() - t2)} 后重新领到并交付到待我审核`);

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
    console.log(`\n${ok.join('\n')}\n· 截图：${qa}/${SHOT}-*.png`);
  } catch (e) {
    console.error(`\n${ok.join('\n')}\n✗ ${(e as Error).message}`);
    process.exitCode = 1;
    // what the window showed when it stopped
    const shown = await electronApp?.firstWindow().catch(() => null);
    if (shown) {
      await shown.screenshot({ path: path.join(qa, `${SHOT}-失败时.png`) }).catch(() => {});
      const text = await shown
        .locator('body')
        .innerText()
        .catch(() => '');
      console.error(`· 失败时窗口：${qa}/${SHOT}-失败时.png\n${text.slice(0, 600)}`);
    }
    // the executors' own output, before the scratch directory goes
    const logs = path.join(RUNNER_BASE, 'logs');
    for (const f of fs.existsSync(logs) ? fs.readdirSync(logs) : [])
      if (f.startsWith(wsId))
        console.error(
          `· ${f}\n${fs.readFileSync(path.join(logs, f), 'utf8').trim().split('\n').slice(-15).join('\n')}`,
        );
  } finally {
    await electronApp?.close().catch(() => {});
    await gateway?.close();
    // not rmSync: on Windows it does not wait for the client's last files to be let go
    const gone = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
    await fs.promises.rm(path.join(RUNNER_BASE, 'runner', wsId), gone);
    await fs.promises.rm(scratch, gone);
  }
});
