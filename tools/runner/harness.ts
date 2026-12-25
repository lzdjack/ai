// Shared by the executor drills (pnpm tickets:try, browser:try and the like): cc-app and cc-sys in this
// process with short leases, the demo team dev:up seeded, and real executor processes that talk to
// cc-app only.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { cachesDir, openSandbox, type Sandbox } from '@cloudcraft/bot-executor';
import { databaseUrls, loadConfig, type Config } from '@cloudcraft/config';
import {
  accountSettings,
  buildApp,
  sourceSettings,
  createDb,
  issueEnrollToken,
  pgOrchestrator,
  pluginSettings,
  presetKey,
  schema,
  startSysLoop,
  syncPresetMarket,
  withWorkspaceTx,
  type Db,
  type Plan,
  type SourceSettings,
  rejectionsOf,
} from '@cloudcraft/server';
import type { RepoSpec } from '@cloudcraft/core-protocol';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { DEMO_NAMESPACE, ROOT, type DemoRepo } from '../fixtures/lib.ts';
import { drillConfig } from './drill-db.ts';

export const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
export const fail = (msg: string): never => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

/** the demo team, as dev:up seeded it (ids looked up as the migrator, like an admin console) */
async function demoTeam(c: Config) {
  const m = new pg.Client({ connectionString: databaseUrls(c).migrator });
  await m.connect();
  try {
    const r = await m.query<{ ws: string; project: string; user: string }>(`
      select w.id as ws, p.id as project, u.id as user
      from workspaces w
      join projects p on p.workspace_id = w.id and p.deleted_at is null
      join users u on u.email = 'zhangsan@demo.local'
      where w.slug = 'demo' limit 1`);
    return r.rows[0] ?? fail('没有演示团队，先跑 pnpm dev:up');
  } finally {
    await m.end();
  }
}

/**
 * A demo repo as the plan carries it. The commands and the browser settings are what P3's repo probe
 * and repo targets will fill in; demo-web is checked in a browser on the test environment too.
 */
export function demoRepoSpec(
  simBase: string,
  name: DemoRepo,
  namespace = DEMO_NAMESPACE,
): RepoSpec {
  return {
    id: name,
    name,
    clone_url: `${simBase}/${namespace}/${name}.git`,
    ref: 'main',
    build_command: 'pnpm build',
    test_command: 'pnpm exec vitest run',
    typecheck_command: 'pnpm exec tsc -p .',
    ...(name === 'demo-web'
      ? {
          verify_strategy: 'browser_dist_replace' as const,
          dist_dir: 'dist',
          asset_url_patterns: ['/assets/'],
        }
      : {}),
  };
}

type Out = Record<string, unknown>;
interface RunSummary {
  passed: boolean;
  failed_step: number | null;
  failed_on_assert: boolean;
  steps: { step: number; op: string; ok: boolean; error?: string; actual?: string | null }[];
  invariants: Record<string, boolean | number>;
  screenshots: { name: string; file: string }[];
  console_errors: string[];
  stale: string[];
  denied: string[];
  error?: string;
  ms: number;
}

/**
 * Prints the browser part of a replay verdict and copies the screenshots to `evidenceDir` (the round
 * workspace goes away with the drill). Returns that directory, or null when there was no browser run.
 */
export function printBrowserVerdict(out: Out, evidenceDir: string): string | null {
  const v = (out.verdict ?? {}) as Record<string, boolean>;
  const b = out.browser as
    | { repo: string; env_url: string; unproven?: string; base?: RunSummary; head?: RunSummary }
    | undefined;
  console.log('\n宿主机回放判定');
  const mark = (x: boolean | undefined) => (x ? '✓' : '✗');
  if ('repro_fails_before' in v)
    console.log(
      `  ${mark(v.repro_fails_before)} 复现测试修前失败  ${mark(v.repro_passes_after)} 修后通过`,
    );
  if ('repro_fails_reversed' in v)
    console.log(`  ${mark(v.repro_fails_reversed)} 撤掉修复后复现测试重新失败`);
  if ('browser_fails_before' in v) {
    console.log(`  ${mark(v.browser_fails_before)} 浏览器复现物修前停在断言上`);
    console.log(`  ${mark(v.browser_passes_after)} 浏览器复现物修后通过`);
    console.log(`  ${mark(v.replacement_invariants)} 产物替换四项不变量（修前、修后两次）`);
  }
  console.log(`  ${mark(v.typecheck)} 类型检查  ${mark(v.tests)} 改动仓全部测试`);
  if (!b) {
    if (out.logs) console.log(JSON.stringify(out.logs, null, 2));
    return null;
  }
  if (b.unproven) console.log(`  页面复现没跑成：${b.unproven}`);
  if (!b.base || !b.head) return null;
  fs.mkdirSync(evidenceDir, { recursive: true });
  for (const [label, r] of [
    ['修前', b.base],
    ['修后', b.head],
  ] as const) {
    const i = r.invariants;
    console.log(
      `\n  浏览器（${label}构建换进 ${b.env_url}）${sec(r.ms)}：${r.passed ? '通过' : `第 ${r.failed_step} 步没过${r.failed_on_assert ? '（断言）' : ''}`}`,
    );
    for (const s of r.steps)
      console.log(
        `    ${s.ok ? '✓' : '✗'} ${String(s.step).padStart(2)} ${s.op}${s.actual !== undefined ? `  实际：${String(s.actual).replace(/\s+/g, ' ').slice(0, 80)}` : ''}${s.error ? `  ${s.error}` : ''}`,
      );
    console.log(
      `    入口换成本地构建 ${i.entry_js_replaced ? '是' : '否'} · 本地产物命中 ${i.dist_asset_hits} · 拦下线上旧代码 ${i.stale_prod_chunk_blocked} · 页面崩溃 ${i.page_crash ? '是' : '否'}`,
    );
    if (r.console_errors.length)
      console.log(`    页面报错：${r.console_errors.slice(0, 3).join(' | ')}`);
    if (r.denied.length)
      console.log(`    拒绝的请求（不在放行范围）：${r.denied.slice(0, 3).join(' ')}`);
    if (r.error) console.log(`    ${r.error}`);
    // the executor may have cleaned the round's workspace by now (eval reads it after the hidden test)
    const gone = r.screenshots.filter((s) => !fs.existsSync(s.file));
    for (const s of r.screenshots)
      if (!gone.includes(s)) fs.copyFileSync(s.file, path.join(evidenceDir, path.basename(s.file)));
    if (gone.length) console.log(`    截图 ${gone.length} 张已随本轮工作区清掉，没有留下`);
  }
  if (out.logs) console.log(JSON.stringify(out.logs, null, 2));
  return evidenceDir;
}

export async function waitFor<T>(what: string, fn: () => Promise<T | null | false>, ms: number) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`等待超时：${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const a = probe.address() as net.AddressInfo;
      probe.close(() => resolve(a.port));
    });
  });

/**
 * A whole server of its own for a drill whose AI step is done by a task session (AC6-7a): `main.ts all`
 * on the drill database, on ports of its own and with the model proxy the drill started, so the AI turns,
 * the task computers and the egress proxy run as they do when deployed. The developer's own server keeps
 * running: it sees another database. Mail goes to the local Mailpit, as in development.
 */
async function serverOf(
  c: Config,
  o: { llmProxySocket: string; leaseSeconds: number },
): Promise<{ url: string; proc: ChildProcess }> {
  const [port, sandboxPort, egressPort] = [await freePort(), await freePort(), await freePort()];
  const url = `http://127.0.0.1:${port}`;
  // what the drill changed of the environment's configuration (its settings, the integrations'
  // market, its database), as the server reads it
  const base = loadConfig();
  const changed = Object.fromEntries(
    Object.entries(c).flatMap(([k, v]) =>
      v !== undefined && v !== (base as Record<string, unknown>)[k] ? [[k, String(v)]] : [],
    ),
  );
  const proc = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts', 'all'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ...changed,
      CC_APP_HOST: '127.0.0.1',
      CC_APP_PORT: String(port),
      CC_APP_SANDBOX_PORT: String(sandboxPort),
      CC_EGRESS_PORT: String(egressPort),
      CC_PUBLIC_URL: url,
      CC_LLM_PROXY_SOCKET: o.llmProxySocket,
      CC_RUNNER_LEASE_SECONDS: String(o.leaseSeconds),
      CC_RUNNER_POLL_MS: '500',
      CC_SYS_REAP_INTERVAL_MS: '1000',
      CC_SMTP_HOST: '127.0.0.1',
      CC_SMTP_PORT: String(c.CC_MAILPIT_SMTP_PORT),
      CC_SMTP_SECURITY: 'none',
      // Docker Desktop has no gVisor (07 §9 走查任务界面)
      ...(process.platform === 'darwin' && !process.env.CC_COMPUTER_DOCKER_RUNTIME
        ? { CC_COMPUTER_DOCKER_RUNTIME: 'runc' }
        : {}),
    },
  });
  const out = (d: Buffer) =>
    d
      .toString()
      .split('\n')
      .filter((l) => l && !l.startsWith('{"level":30'))
      .forEach((l) => console.log(`    [服务端] ${l.slice(0, 400)}`));
  proc.stdout!.on('data', out);
  proc.stderr!.on('data', out);
  process.on('exit', () => proc.kill('SIGTERM'));
  await waitFor(
    '演练服务端启动',
    async () => {
      if (proc.exitCode !== null) fail(`演练服务端退出了（${proc.exitCode}）`);
      return (await fetch(`${url}/healthz`).catch(() => null))?.ok ?? false;
    },
    120_000,
  );
  return { url, proc };
}

/**
 * The official integrations service (06 §12.5): GitLab, Jira, Tita, Apollo and the official plugins are
 * no part of the core but the plugins of its preset market, so a drill that needs them runs the service
 * from its checkout next to this one (CC_INTEGRATIONS_DIR, default ../cloudcraft-integrations), given
 * the key of this core's preset market, unless CC_PLUGIN_MARKET names a market already running.
 */
async function integrationsFor(c: Config): Promise<{ c: Config; proc: ChildProcess | null }> {
  if (process.env.CC_PLUGIN_MARKET) return { c, proc: null };
  const dir = path.resolve(
    process.env.CC_INTEGRATIONS_DIR ?? path.join(ROOT, '../cloudcraft-integrations'),
  );
  if (!fs.existsSync(path.join(dir, 'src/main.ts')))
    fail(
      `没有官方集成服务：把 cloudcraft-integrations 检出到 ${dir}（或设 CC_INTEGRATIONS_DIR），装好依赖后重跑`,
    );
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['src/main.ts'], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      CI_SIGNING_KEY: presetKey(sourceSettings(c).masterKey),
      CI_PORT: String(port),
      CI_PUBLIC_URL: url,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  // a drill that fails exits at once (fail() above): the service goes with it
  process.on('exit', () => proc.kill('SIGTERM'));
  return { c: { ...c, CC_PLUGIN_MARKET: `${url}/cloudcraft-market.json` }, proc };
}

/**
 * The preset market taken before the drill goes on: what each drill needs of it, it installs
 * itself through the market, as an admin does (demo-project.ts ensurePlugin).
 */
async function awaitPreset(db: Db, sources: SourceSettings) {
  await waitFor(
    '预置市场同步（官方集成服务启动）',
    async () => {
      const r = await syncPresetMarket(db, sources);
      if (r.read && r.problems.length) fail(`预置市场有插件没收下：${JSON.stringify(r.problems)}`);
      return r.read;
    },
    30_000,
  );
}

/**
 * How the executor isolates its runs (06 §5.3), as the drills pass it on: CC_EXECUTOR_ISOLATION=process
 * runs the drill without Docker (CC_EXECUTOR_OS_SANDBOX, CC_EXECUTOR_DENY_READ as for the executor).
 */
export const ISOLATION_ENV = [
  'CC_EXECUTOR_ISOLATION',
  'CC_EXECUTOR_OS_SANDBOX',
  'CC_EXECUTOR_DENY_READ',
] as const;

/** The same sandbox as the executor the drill starts, for what the drill runs itself. */
export function drillSandbox(c: Config): Promise<Sandbox> {
  const e = process.env;
  return openSandbox(
    {
      isolation: e.CC_EXECUTOR_ISOLATION === 'process' ? 'process' : 'docker',
      osSandbox: e.CC_EXECUTOR_OS_SANDBOX !== 'false',
      denyRead: [
        path.join(c.CC_DATA_DIR, '.env'),
        ...(e.CC_EXECUTOR_DENY_READ ?? '').split(',').flatMap((x) => (x.trim() ? [x.trim()] : [])),
      ],
      shared: [cachesDir(c.CC_DATA_DIR), path.join(c.CC_DATA_DIR, 'sandboxes')],
    },
    {
      sandboxesDir: path.join(c.CC_DATA_DIR, 'sandboxes'),
      contextDir: path.join(ROOT, 'infra', 'sandbox'),
    },
  );
}

export async function startHarness(
  config: Config,
  o: {
    leaseSeconds: number;
    second?: Parameters<typeof startSysLoop>[1]['second'];
    /** the drill uses GitLab, Jira, Tita, Apollo or an official plugin */
    integrations?: boolean;
    /**
     * the AI step is done by task sessions (AC6-7a): a whole server of its own on the drill database
     * (drill-db.ts), its AI turns going to the model proxy on this control socket
     */
    tasks?: { llmProxySocket: string };
  },
) {
  const svc = o.integrations
    ? await integrationsFor(config)
    : { c: { ...config, CC_PLUGIN_MARKET: '' }, proc: null };
  const c = o.tasks ? await drillConfig(svc.c) : svc.c;
  const team = await demoTeam(c);
  const db = createDb(databaseUrls(c).app, { max: 6 });
  const sources = sourceSettings(c);
  if (o.integrations) await awaitPreset(db, sources);
  const plugins = pluginSettings(c);
  const child = o.tasks ? await serverOf(c, { ...o.tasks, leaseSeconds: o.leaseSeconds }) : null;
  const app = child
    ? null
    : buildApp({
        db,
        runner: { leaseSeconds: o.leaseSeconds, pollMs: 500 },
        accounts: accountSettings(c),
        sources,
        plugins,
        evidenceDir: path.join(c.CC_DATA_DIR, 'evidence'),
        artifactDir: path.join(c.CC_DATA_DIR, 'artifacts'),
      });
  await app?.listen({ host: '127.0.0.1', port: 0 });
  const addr = app?.server.address();
  const server =
    child?.url ?? `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  plugins.hostUrl = `${server}/v1/host`;
  // a connector service fetches built files from where this server listens
  sources.artifactLinkBase = server;
  const sys = child
    ? null
    : startSysLoop(db, {
        reapIntervalMs: 1000,
        sources,
        checker: createDb(databaseUrls(c).checker, { max: 2 }),
        plugins,
        ...(o.second ? { second: o.second } : {}),
        onError: (e) => console.error(e),
      });
  const asOwner = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
    withWorkspaceTx(db, { userId: team.user, workspaceId: team.ws }, fn);
  const runnerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-runner-'));

  const releaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-release-runner-'));
  const procs: { bot: ChildProcess | null; release: ChildProcess | null } = {
    bot: null,
    release: null,
  };
  const spawnRunner = (
    which: 'bot' | 'release',
    env: Record<string, string | undefined>,
  ): ChildProcess => {
    const entry =
      which === 'bot' ? 'apps/bot-executor/src/main.ts' : 'apps/bot-executor/src/release/main.ts';
    const p = spawn(process.execPath, ['--import', 'tsx', entry], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        CC_RUNNER_SERVER: server,
        CC_DATA_DIR: c.CC_DATA_DIR,
        CC_RUNNER_DIR: which === 'bot' ? runnerDir : releaseDir,
        ...Object.fromEntries(ISOLATION_ENV.map((k) => [k, process.env[k]])),
        ...env,
      },
    });
    const out = (d: Buffer) =>
      d
        .toString()
        .split('\n')
        .filter(Boolean)
        .forEach((l) => console.log(`    ${l}`));
    p.stdout!.on('data', out);
    p.stderr!.on('data', out);
    procs[which] = p;
    return p;
  };
  const kill = async (which: 'bot' | 'release', signal: NodeJS.Signals) => {
    const p = procs[which];
    if (!p || p.exitCode !== null || p.signalCode !== null) return;
    const exited = new Promise((r) => p.once('exit', r));
    p.kill(signal);
    await exited;
  };
  const startExecutor = (env: Record<string, string | undefined>) => spawnRunner('bot', env);
  const killExecutor = (signal: NodeJS.Signals) => kill('bot', signal);

  return {
    db,
    /** the demo team (张三 is its owner) and the in-process cc-app's address */
    team,
    server,
    asOwner,
    /** the acceptance check the blind task of a ticket handed in (AC6-5), to confirm before the review */
    acceptanceOf: async (ticketId: string) =>
      (
        await asOwner((tx) =>
          tx.execute<{ id: string; version: number }>(
            sql`select id, version from acceptance_checks where work_item_id = ${ticketId} and deleted_at is null`,
          ),
        )
      ).rows[0],
    /** the node runs of a ticket's round, in order (the flow the round ran) */
    roundRunsOf: (ticketId: string, roundNo = 1) =>
      asOwner((tx) =>
        tx
          .select({ run: schema.nodeRuns })
          .from(schema.nodeRuns)
          .innerJoin(
            schema.rounds,
            eq(schema.rounds.flowInstanceId, schema.nodeRuns.flowInstanceId),
          )
          .where(
            sql`${schema.rounds.ticketId} = ${ticketId} and ${schema.rounds.roundNo} = ${roundNo}`,
          )
          .orderBy(schema.nodeRuns.createdAt),
      ).then((rs) => rs.map((r) => r.run)),
    /** how often the machine check turned a ticket's round down, and the AI looked up what was written down */
    roundLookupsOf: (ticketId: string, roundNo = 1) =>
      asOwner(async (tx) => {
        const [round] = await tx
          .select({ flowId: schema.rounds.flowInstanceId })
          .from(schema.rounds)
          .where(
            sql`${schema.rounds.ticketId} = ${ticketId} and ${schema.rounds.roundNo} = ${roundNo}`,
          );
        if (!round?.flowId) return null;
        const { rows } = await tx.execute<{ n: number }>(sql`
          select count(*)::int as n from ai_outlet_claims c
            join ai_tasks t on t.session_id = c.session_id
           where t.workflow_instance_id = ${round.flowId} and c.tool_name = 'recall_lessons'`);
        return { rejections: await rejectionsOf(tx, round.flowId), recalls: rows[0]!.n };
      }),
    startExecutor,
    killExecutor,
    /** where the Bot executor keeps its identity (credentials.json, keys) */
    runnerDir,
    /** the release executor (06 §1.2): its own process, identity and release_exec key; restartable */
    startReleaseExecutor: (env: Record<string, string | undefined> = {}) =>
      spawnRunner('release', env),
    killReleaseExecutor: (signal: NodeJS.Signals) => kill('release', signal),
    enrollToken: async (name: string, roles?: string[]) =>
      (await asOwner((tx, ctx) => issueEnrollToken(tx, ctx, { name, ...(roles ? { roles } : {}) })))
        .token,
    startFlow: (plan: Plan) =>
      asOwner((tx, ctx) =>
        pgOrchestrator.startFlow(tx, ctx, { projectId: team.project, kind: 'round', plan }),
      ),
    runsOf: (flowId: string) =>
      asOwner((tx) =>
        tx
          .select()
          .from(schema.nodeRuns)
          .where(eq(schema.nodeRuns.flowInstanceId, flowId))
          .orderBy(schema.nodeRuns.createdAt),
      ),
    async close() {
      await killExecutor('SIGTERM');
      await kill('release', 'SIGTERM');
      svc.proc?.kill('SIGTERM');
      fs.rmSync(releaseDir, { recursive: true, force: true });
      await sys?.stop();
      await app?.close();
      if (child && child.proc.exitCode === null) {
        const exited = new Promise((r) => child.proc.once('exit', r));
        child.proc.kill('SIGTERM');
        await exited;
      }
      await db.close();
      // this drill's executor identity is thrown away, and with it its work root
      const cred = path.join(runnerDir, 'credentials.json');
      if (fs.existsSync(cred)) {
        const { runnerId } = JSON.parse(fs.readFileSync(cred, 'utf8')) as { runnerId: string };
        fs.rmSync(path.join(c.CC_DATA_DIR, 'sandboxes', `runner-${runnerId}`), {
          recursive: true,
          force: true,
        });
      }
      fs.rmSync(runnerDir, { recursive: true, force: true });
    },
  };
}
