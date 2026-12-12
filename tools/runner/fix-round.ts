// One bug fixed by the real engine, as `pnpm runner:fix` (one bug, printed in full) and `pnpm eval`
// (the whole bank, in a table) both run it (docs/07 E2, S3; 06 §5.4, §5.7, §15 item 13):
//   the round network's isolation self-check → a three-node flow (prepare → AI fix → host replay
//   verdict, which pushes fix/ only when it passes) → the bank's hidden test (the bot never sees it)
//   on the pushed branch: it must fail on main and pass on the branch.
import fs from 'node:fs';
import path from 'node:path';
import {
  WORK,
  installRoundDeps,
  sh,
  workspaceCaches,
  type Sandbox,
} from '@cloudcraft/bot-executor';
import type { Config } from '@cloudcraft/config';
import type { BotEnvAccount } from '@cloudcraft/core-protocol';
import { PLAN_SCHEMA_VERSION, type Plan } from '@cloudcraft/server';
import { BUGS_DIR, DEMO_REPOS, git, type Bug } from '../fixtures/lib.ts';
import { demoRepoSpec, printBrowserVerdict, sec, waitFor, type startHarness } from './harness.ts';

type Out = Record<string, unknown>;
type Harness = Awaited<ReturnType<typeof startHarness>>;
type NodeRun = Awaited<ReturnType<Harness['runsOf']>>[number];

export interface Usage {
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
}

/** where a round stopped: `done` is fixed (replay verdict and hidden test both passed) */
export type RoundStage = 'done' | 'prepare' | 'fix' | 'verify' | 'hidden' | 'timeout';

export interface RoundResult {
  bug: Bug;
  stage: RoundStage;
  /** why it stopped short (null when done) */
  reason: string | null;
  /** the whole flow (prepare + AI + replay), not the hidden-test check */
  ms: number;
  aiMs: number | null;
  usage: Usage | null;
  runs: NodeRun[];
  fixOut: Out;
  verOut: Out;
  hidden: { base: number | undefined; head: number | undefined } | null;
  /** the engine's files kept for a look when the round failed */
  kept: string | null;
}

const short = (s: unknown, n = 160) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .slice(0, n);

/** 06 §5.3 item 3, §15 item 6: a round network as the AI node gets it. Returns the failed checks. */
export async function checkRoundIsolation(
  sandbox: Sandbox,
  proxyPort: number,
): Promise<{ passed: string[]; failed: string[] }> {
  const net = await sandbox.openRoundNetwork({ routes: { '/llm': proxyPort } });
  // the executor's machine as a run would reach it
  const host = sandbox.isolation === 'container' ? 'host.docker.internal' : '127.0.0.1';
  try {
    const probe = await sandbox.run({
      image: 'code',
      network: net.network,
      mounts: [],
      script: [
        `node -e "fetch('https://registry.npmjs.org/',{signal:AbortSignal.timeout(4000)}).then(()=>console.log('FAIL 能连外网'),()=>console.log('PASS 连不上外网'))"`,
        `node -e "fetch('http://${host}:${proxyPort}/',{signal:AbortSignal.timeout(3000)}).then(()=>console.log('FAIL 能直连宿主机'),()=>console.log('PASS 不能直连宿主机'))"`,
        `node -e "fetch('${net.relayUrl}/llm/responses',{method:'POST'}).then(r=>console.log(r.status===401?'PASS 中继拒绝无令牌请求':'FAIL 中继放行了无令牌请求 '+r.status))"`,
        `node -e "fetch('${net.relayUrl}/other',{headers:{authorization:'Bearer ${net.token}'}}).then(r=>console.log(r.status===404?'PASS 中继只转发登记的路径':'FAIL 中继转发了未登记路径 '+r.status))"`,
      ].join('\n'),
    });
    const lines = probe.output.split('\n').filter((l) => /^(PASS|FAIL) /.test(l));
    const failed = lines.filter((l) => l.startsWith('FAIL')).map((l) => l.slice(5));
    if (lines.length !== 4) failed.push(`自检只回来 ${lines.length} 项`);
    return { passed: lines.filter((l) => l.startsWith('PASS')).map((l) => l.slice(5)), failed };
  } finally {
    net.close();
  }
}

export interface RoundSetup {
  c: Config;
  h: Harness;
  simBase: string;
  /** the namespace the demo repos are in on the simulated GitLab */
  namespace: string;
  gitToken: string;
  sandbox: Sandbox;
  envUrl: string;
  thinking: string;
  /** a scratch directory of this run (the hidden-test check clones into it) */
  scratch: string;
  /** failed rounds keep the engine's session under <evidence>/<bug id>/engine */
  evidenceDir: string;
  /** the test environment asks to sign in: the Bot may open it and sign in as these (06 §5.2) */
  accounts?: BotEnvAccount[];
}

/** fixes one bug with the executor already running (h.startExecutor) */
export async function fixRound(s: RoundSetup, bug: Bug): Promise<RoundResult> {
  const repro = bug.repro.map((x, i) => `${i + 1}. ${x}`).join('\n');
  const plan: Plan = {
    plan_schema_version: PLAN_SCHEMA_VERSION,
    repos: DEMO_REPOS.map((name) => demoRepoSpec(s.simBase, name, s.namespace)),
    nodes: [
      { key: 'prepare', kind: 'auto', node_kind: 'host_prepare' },
      {
        key: 'fix',
        kind: 'auto',
        node_kind: 'ai_agent',
        config: {
          material: {
            title: bug.title,
            body: `${bug.report.trim()}${repro ? `\n\n复现步骤：\n${repro}` : ''}`,
          },
          engine: { thinking: s.thinking },
          ...(s.accounts?.length
            ? {
                allowed_tools: ['browser', 'edit_code', 'submit_delivery'],
                browser: { env_url: s.envUrl, read_only: false },
                env_accounts: s.accounts,
              }
            : {}),
        },
      },
      {
        key: 'verify',
        kind: 'auto',
        node_kind: 'deterministic_verify',
        config: {
          action: 'replay',
          env_url: s.envUrl,
          ...(s.accounts?.length ? { env_accounts: s.accounts } : {}),
        },
      },
      { key: 'review', kind: 'human' },
    ],
  };
  const t0 = Date.now();
  const flowId = await s.h.startFlow(plan);
  const result: RoundResult = {
    bug,
    stage: 'timeout',
    reason: null,
    ms: 0,
    aiMs: null,
    usage: null,
    runs: [],
    fixOut: {},
    verOut: {},
    hidden: null,
    kept: null,
  };
  try {
    result.runs = await waitFor(
      '三个节点走完',
      async () => {
        const rs = await s.h.runsOf(flowId);
        const failed = rs.find((r) => r.status === 'failed');
        return failed || rs.some((r) => r.nodeKey === 'review') ? rs : null;
      },
      40 * 60_000,
    );
  } catch (e) {
    result.ms = Date.now() - t0;
    result.reason = (e as Error).message;
    result.runs = await s.h.runsOf(flowId);
    return result;
  }
  result.ms = Date.now() - t0;
  const by = (k: string) => result.runs.find((r) => r.nodeKey === k);
  const fix = by('fix');
  const verify = by('verify');
  result.fixOut = (fix?.structuredOutput ?? {}) as Out;
  result.verOut = (verify?.structuredOutput ?? {}) as Out;
  result.usage = (result.fixOut.usage as Usage | null) ?? null;
  if (fix) result.aiMs = +fix.updatedAt - +fix.createdAt;

  if (verify?.status !== 'done') {
    const failed = result.runs.find((r) => r.status === 'failed');
    result.stage = (failed?.nodeKey as RoundStage | undefined) ?? 'verify';
    result.reason =
      short(failed?.errorRaw, 300) ||
      (result.fixOut.error ? short(result.fixOut.error, 300) : '回放判定没有通过');
    result.kept = keepEngineFiles(s, bug, flowId);
    return result;
  }

  // ---- independent check with the hidden test the bot never saw ----
  const pushed = (result.verOut.pushed as { repo: string; branch: string }[]) ?? [];
  const dir = path.join(s.scratch, `check-${bug.id}`);
  const workDir = path.join(dir, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  try {
    for (const repo of DEMO_REPOS) {
      await git(workDir, ['clone', '-q', `${s.simBase}/${s.namespace}/${repo}.git`, repo], {
        token: s.gitToken,
      });
      const p = pushed.find((x) => x.repo === repo);
      if (p) {
        await git(path.join(workDir, repo), ['fetch', '-q', 'origin', p.branch], {
          token: s.gitToken,
        });
        await git(path.join(workDir, repo), ['checkout', '-q', 'FETCH_HEAD']);
      }
    }
    const deps = await installRoundDeps({
      sandbox: s.sandbox,
      workDir,
      repos: DEMO_REPOS,
      cacheRoot: workspaceCaches(s.c.CC_DATA_DIR, s.h.team.ws).deps,
      roundDir: dir,
    });
    if (!deps.ok) {
      result.stage = 'hidden';
      result.reason = `复核装依赖失败：${deps.label}`;
      return result;
    }
    const hidden = path.join('src', '__hidden__', `${bug.id}.test.ts`);
    fs.mkdirSync(path.join(workDir, bug.runIn, 'src', '__hidden__'), { recursive: true });
    fs.copyFileSync(path.join(BUGS_DIR, bug.verify.unit), path.join(workDir, bug.runIn, hidden));
    const test = (tag: string) =>
      `(cd "$${WORK.env}"/${sh(bug.runIn)} && pnpm exec vitest run ${hidden} >/dev/null 2>&1); echo "RESULT ${tag} $?"`;
    const check = await s.sandbox.run({
      image: 'code',
      network: 'none',
      mounts: deps.mounts,
      script: [
        `git config --global --add safe.directory '*'`,
        test('head'),
        ...pushed.map((p) => `cd "$${WORK.env}"/${sh(p.repo)} && git checkout -q origin/main`),
        test('base'),
      ].join('\n'),
    });
    const res = Object.fromEntries(
      [...check.output.matchAll(/^RESULT (\S+) (\d+)$/gm)].map((m) => [m[1], Number(m[2])]),
    );
    result.hidden = { base: res.base, head: res.head };
    if (res.base !== undefined && res.base !== 0 && res.head === 0) result.stage = 'done';
    else {
      result.stage = 'hidden';
      result.reason = `隐藏测试复核：修前${res.base ? '失败' : '未失败'}，修后${res.head === 0 ? '通过' : '未通过'}`;
    }
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** keeps the engine's files (session, trajectory) of this flow before the work root goes away */
function keepEngineFiles(s: RoundSetup, bug: Bug, flowId: string): string | null {
  const roots = path.join(s.c.CC_DATA_DIR, 'sandboxes');
  if (!fs.existsSync(roots)) return null;
  for (const r of fs.readdirSync(roots)) {
    const engine = path.join(roots, r, `flow-${flowId}`, 'engine');
    if (!fs.existsSync(engine)) continue;
    const keep = path.join(s.evidenceDir, bug.id, 'engine');
    fs.rmSync(keep, { recursive: true, force: true });
    fs.cpSync(engine, keep, { recursive: true });
    return keep;
  }
  return null;
}

/** the full report of one round (pnpm runner:fix) */
export function printRound(r: RoundResult, evidenceDir: string) {
  const by = (k: string) => r.runs.find((x) => x.nodeKey === k);
  console.log('\n节点');
  for (const x of [by('prepare'), by('fix'), by('verify')].filter(Boolean))
    console.log(
      `  ${x!.status === 'done' ? '✓' : '✗'} ${x!.nodeKey.padEnd(8)} ${sec(+x!.updatedAt - +x!.createdAt).padStart(7)}${x!.errorRaw ? `  ${short(x!.errorRaw, 300)}` : ''}`,
    );
  const f = r.fixOut;
  if (by('fix')) {
    const d = f.delivery as Out | null;
    const u = r.usage;
    console.log('\nAI 修题');
    console.log(
      `  引擎 ${short((f.engine as Out)?.id)}，结束原因 ${short(f.stop_reason)}，${f.turns} 个回合，${f.tool_calls} 次工具调用（${f.tool_errors} 次出错）${f.follow_up_used ? '，追问过一次' : ''}`,
    );
    if (f.error) console.log(`  ✗ ${short(f.error, 400)}`);
    if (d) {
      console.log(`  根因：${short(d.root_cause, 240)}`);
      console.log(`  改动：${short(d.summary, 240)}`);
      if ((d.repro_tests as string[]).length)
        console.log(`  复现测试：${(d.repro_tests as string[]).join('、')}`);
      if (d.browser_repro)
        console.log(`  浏览器复现物：${JSON.stringify(d.browser_repro).slice(0, 400)}`);
    }
    for (const ch of (f.changes as Out[]) ?? [])
      console.log(
        `  宿主机读到 ${ch.repo}：${(ch.files as string[]).join('、')}（${String(ch.head_sha).slice(0, 8)}）`,
      );
    if ((f.touched_tests as string[])?.length)
      console.log(`  ✗ 动了已有测试：${(f.touched_tests as string[]).join('、')}`);
    const br = f.browser as
      { calls: number; signed_in_as?: string[]; auth_required: number } | undefined;
    if (br)
      console.log(
        `  浏览器：${br.calls} 次调用，碰到要登录 ${br.auth_required} 次${br.signed_in_as?.length ? `，用「${br.signed_in_as.join('」「')}」登录` : ''}`,
      );
    if (u)
      console.log(
        `  模型代理计量：${u.requests} 次请求，输入 ${u.input}（缓存命中 ${u.cacheRead}），输出 ${u.output}`,
      );
  }
  if (by('verify')) {
    printBrowserVerdict(r.verOut, path.join(evidenceDir, r.bug.id));
    for (const p of (r.verOut.pushed as Out[]) ?? []) console.log(`  · 已推 ${p.repo} ${p.branch}`);
  }
  if (r.kept) console.log(`  引擎会话留在 ${r.kept}`);
  if (r.hidden)
    console.log(
      `\n${r.stage === 'done' ? '✓' : '✗'} 隐藏测试复核：修前${r.hidden.base ? '失败' : '未失败'} → 修后${r.hidden.head === 0 ? '通过' : '未通过'}`,
    );
}
