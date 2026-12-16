// pnpm eval:cases —— 评测用例手动批量回放（docs/06 §8 第 6 项，P10e）：从一个空间冻结的评测用例里选一批，
// 按每例当时那一轮的计划重跑「准备 → AI 步 → 宿主机回放判定」，像 Bot 第一次看到这张单（不带打回意见、答复、
// 补充说明），再给报告。每批的成绩按配置（引擎、模型、thinking、Skill 版本）记进库里的评测批次（M2f-1），
// 用 pnpm eval:compare 对比；按成绩选路由是 M2f-2。
//
//   pnpm eval:cases --space <空间> --list                     只列用例
//   pnpm eval:cases --space <空间> [id 前缀…] [--project 名] [--label approved|rejected] [--limit N]
//                   [--thinking low|medium|high] [--engine real|drill] [--model 模型]
//                   [--skills frozen|current] [--name 配置名] [--yes] [--as 邮箱]
//
// 隔离：每例把相关仓的基线提交推到模拟 GitLab 的 eval/ 命名空间里本例专用的仓，主分支停在基线；回放推的 fix/
// 分支只落在那里，不碰原仓，也不改原单、轮次、用例。收尾删掉本次建的仓、工作目录；容器随执行器清掉。
// 读用例走空间自己的事务（RLS 生效），只为找到空间和身份才用迁移账号查一次编号，和其他演练一样。
// 真实引擎要花钱：不带 --yes 只打印将跑几例和估算用量后退出。--engine drill 用演练引擎（不调模型）：有
// CC_PATCH_ENGINE_FILE 就用它，没有就照人工最终改动打补丁，用来走通整条回放。
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  WORK,
  installRoundDeps,
  loadRuntime,
  sh,
  workspaceCaches,
  type Sandbox,
} from '@cloudcraft/bot-executor';
import { databaseUrls, loadConfig } from '@cloudcraft/config';
import { startLlmProxy } from '@cloudcraft/llm-proxy';
import {
  createDb,
  currentSkillsOf,
  finishEvalRun,
  readEvalCases,
  recordEvalResult,
  replayPlanOf,
  startEvalRun,
  withWorkspaceTx,
  type FrozenCase,
} from '@cloudcraft/server';
import type { NodeSkills } from '@cloudcraft/core-protocol';
import { ROOT, git, withSim } from '../fixtures/lib.ts';
import { botToken } from '../fixtures/seed.ts';
import { checkRoundIsolation } from '../runner/fix-round.ts';
import { drillSandbox, fail, sec, startHarness, waitFor } from '../runner/harness.ts';
import {
  PLATFORM_PASSED,
  SKIPPED,
  STAGE_TEXT,
  estimate,
  failedStage,
  overlap,
  parseCaseArgs,
  runName,
  tally,
  type CaseStage,
} from './cases-lib.ts';
import {
  addUsage,
  costOf,
  k,
  pct,
  pricing,
  spaceOf,
  usageText,
  usd,
  type Usage,
} from './common.ts';

const EVAL_NAMESPACE = 'eval';
type Out = Record<string, unknown>;

let args: ReturnType<typeof parseCaseArgs>;
try {
  args = parseCaseArgs(process.argv.slice(2));
} catch (e) {
  fail((e as Error).message);
}
const c = loadConfig();
if (!args!.space) fail('要指定空间：--space <空间名或标识>');
const a = args!;
const api = c.CC_LLM_API ?? 'openai-responses';
const price = pricing(c);
const short8 = (id: string) => id.slice(0, 8);

const who = await spaceOf(c, a.space!, a.as);
const db = createDb(databaseUrls(c).app, { max: 4 });
/** the workspace's own transaction (RLS applies) */
const inSpace = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: who.user, workspaceId: who.ws }, fn);
const cases = await inSpace((tx) =>
  readEvalCases(tx, {
    ...(a.ids.length ? { ids: a.ids } : {}),
    ...(a.project ? { project: a.project } : {}),
    ...(a.label ? { label: a.label } : {}),
    limit: a.ids.length ? 200 : a.limit,
  }),
);
// the drill engine calls no model; --model only names the configuration it stands in for
const model = a.engine === 'real' ? (a.model ?? c.CC_LLM_MODEL ?? null) : (a.model ?? null);
// the engine the executor loads, and its id as executors report it (what 按单选模型 matches on)
const runtimeSpec =
  a.engine === 'drill'
    ? path.join(ROOT, 'tools', 'runner', 'patch-engine.ts')
    : createRequire(path.join(ROOT, 'apps', 'bot-executor', 'package.json')).resolve(
        process.env.CC_AGENT_RUNTIME ?? '@cloudcraft/runtime-pi',
      );
const engineId = (await loadRuntime(runtimeSpec)).manifest.id;

if (a.list || !cases.length) {
  if (!cases.length) console.log('没有符合条件的评测用例');
  for (const x of cases)
    console.log(
      [
        short8(x.id),
        x.ticket.external_key ?? short8(x.ticket_id),
        `第 ${x.round_no} 轮`,
        x.label === 'approved' ? '通过' : `打回（${x.reject_cause}）`,
        x.repos.map((r) => r.repo).join('+'),
        x.risk_level ?? '—',
        x.model ?? '—',
        // local time, like everything else the person sees
        new Date(x.frozen_at).toLocaleString('sv-SE').slice(0, 16),
        x.ticket.title.slice(0, 40),
      ].join('  '),
    );
  await db.close();
  process.exit(0);
}

console.log(
  `· 选中 ${cases.length} 例（空间 ${a.space}）：${cases.map((x) => short8(x.id)).join('、')}`,
);
if (a.engine === 'real') {
  if (!c.CC_LLM_BASE_URL || !c.CC_LLM_MODEL || !c.CC_LLM_API_KEY)
    fail('~/.cloudcraft-dev/.env 里的模型接入还没填（填好后先跑 pnpm llm:check）');
  const est = estimate(cases.length, price, api);
  console.log(
    `· 按 S3 实测估算：${usageText(est.usage)}${est.cost === null ? '（没配单价，没算钱）' : `，约 ${usd(est.cost)}`}`,
  );
  if (!a.yes) {
    console.log('· 真实模型要花钱，确认后加 --yes 再跑；只想走通流程用 --engine drill');
    await db.close();
    process.exit(0);
  }
}

// Skills of each project as they are now (--skills current), by project id
const skillsNow = new Map<string, Record<string, NodeSkills>>();
if (a.skills === 'current')
  for (const p of new Set(cases.map((x) => x.project_id)))
    skillsNow.set(p, await inSpace((tx, ctx) => currentSkillsOf(tx, ctx, p)));
const config = {
  engine: engineId,
  model,
  api: a.engine === 'real' ? api : null,
  thinking: a.engine === 'real' ? a.thinking : null,
  skills: a.skills,
};
const runId = await inSpace((tx, ctx) =>
  startEvalRun(tx, ctx, {
    name: runName(a, model),
    config,
    selection: {
      ids: a.ids,
      project: a.project,
      label: a.label,
      limit: a.limit,
      cases: cases.map((x) => x.id),
    },
  }),
);
console.log(`· 评测批次 ${short8(runId)}「${runName(a, model)}」`);

interface CaseResult {
  c: FrozenCase;
  stage: CaseStage;
  reason: string | null;
  ms: number;
  usage: Usage | null;
  bot_files: string[];
  human_files: string[];
  notes: string[];
}

let stopping = false;
process.on('SIGINT', () => {
  if (stopping) process.exit(130);
  stopping = true;
  console.log('\n· 收到 Ctrl-C：停在这一例，汇总已跑完的并清理（再按一次直接退出）');
});

await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-eval-cases-'));
  const proxy = await startLlmProxy({
    upstream:
      a.engine === 'real'
        ? { api, baseUrl: c.CC_LLM_BASE_URL!, apiKey: c.CC_LLM_API_KEY!, model: model! }
        : // the drill engine never calls it; the executor still needs a proxy to talk to
          { api, baseUrl: 'http://127.0.0.1:9', apiKey: 'drill', model: 'drill' },
    port: 0,
    controlSocket: path.join(scratch, 'llm-proxy.sock'),
  });
  const h = await startHarness(c, { leaseSeconds: 30 });
  const started = new Date();
  const results: CaseResult[] = [];
  const made: string[] = [];
  const maintainer = await maintainerToken(simBase);
  const gitToken = await botToken(simBase);
  try {
    console.log(
      a.engine === 'real'
        ? `· 本次模型 ${proxy.info.model}（${proxy.info.api}，thinking=${a.thinking}）`
        : `· 演练引擎（不调模型）${process.env.CC_PATCH_ENGINE_FILE ? `：${process.env.CC_PATCH_ENGINE_FILE}` : '：照人工最终改动打补丁'}`,
    );
    const iso = await checkRoundIsolation(sandbox(), proxy.info.port);
    if (iso.failed.length) throw new Error(`本轮网络隔离自检没过：${iso.failed.join('；')}`);
    h.startExecutor({
      CC_RUNNER_GIT_TOKEN: gitToken,
      CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('eval-cases'),
      CC_LLM_PROXY_SOCKET: path.join(scratch, 'llm-proxy.sock'),
      CC_AGENT_RUNTIME: runtimeSpec,
      ...(a.engine === 'drill' ? { CC_PATCH_ENGINE_FILE: process.env.CC_PATCH_ENGINE_FILE } : {}),
    });
    for (const x of cases) {
      if (stopping) break;
      console.log(`\n▶ ${short8(x.id)} ${x.ticket.external_key ?? ''} ${x.ticket.title}`);
      const reset = await fetch(`${simBase}/__sim/envs/test/data/reset`, { method: 'POST' });
      if (!reset.ok) throw new Error(`测试环境数据没能复原（${reset.status}）`);
      const r = await replayCase(x, path.join(scratch, short8(x.id)));
      results.push(r);
      await inSpace((tx, ctx) =>
        recordEvalResult(tx, ctx, runId, {
          case_id: x.id,
          stage: r.stage,
          reason: r.reason,
          ms: r.ms,
          usage: r.usage,
          cost_usd: costOf(r.usage, price, api),
          bot_files: r.bot_files,
          notes: r.notes,
        }),
      );
      console.log(line(r));
    }
  } catch (e) {
    console.error(`\n✗ ${(e as Error).message}`);
    process.exitCode = 1;
  } finally {
    await inSpace((tx, ctx) =>
      finishEvalRun(tx, ctx, runId, process.exitCode ? 'failed' : stopping ? 'stopped' : 'done'),
    ).catch((e: unknown) => console.error(`· 批次状态没写上：${(e as Error).message}`));
    if (results.length) {
      summary(results);
      const out = path.join(
        c.CC_DATA_DIR,
        'eval',
        `cases-${started.toISOString().replace(/[:.]/g, '-')}.json`,
      );
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(report(started, results), null, 2));
      console.log(`\n· 结果另存在 ${out}`);
      console.log(
        `· 成绩记在评测批次 ${short8(runId)}，对比：pnpm eval:compare --space ${a.space} ${short8(runId)} <另一批>`,
      );
    }
    await h.close();
    await proxy.close();
    await db.close();
    for (const full of made)
      await fetch(`${simBase}/__sim/gitlab/projects?path=${encodeURIComponent(full)}`, {
        method: 'DELETE',
      }).catch(() => undefined);
    fs.rmSync(scratch, { recursive: true, force: true });
  }

  /** 一例：复原基线 → 拼回放计划 → 跑到人工节点 → 复核 */
  async function replayCase(x: FrozenCase, dir: string): Promise<CaseResult> {
    const t0 = Date.now();
    const res: CaseResult = {
      c: x,
      stage: 'timeout',
      reason: null,
      ms: 0,
      usage: null,
      bot_files: [],
      human_files: x.repos.flatMap((r) => r.files.map((f) => `${r.repo}/${f}`)),
      notes: [],
    };
    const done = (stage: CaseStage, reason: string | null = null) => {
      res.stage = stage;
      res.reason = reason;
      res.ms = Date.now() - t0;
      return res;
    };
    if (!x.plan) return done('no_plan');
    fs.mkdirSync(dir, { recursive: true });
    try {
      // ---- 原仓的基线（和人工最终提交）推到本例专用的仓；原仓只读 ----
      const orig = new Map<string, string>();
      const evalRepo = new Map<string, string>();
      const patches: Record<string, string> = {};
      for (const spec of x.plan.repos ?? []) {
        const bare = path.join(dir, 'orig', `${spec.name}.git`);
        const cloned = await git(dir, ['clone', '-q', '--bare', spec.clone_url, bare], {
          token: gitToken,
          allowFail: true,
        });
        if (!cloned.ok)
          return done('no_base', `${spec.name} 取不到：${cloned.out.trim().slice(0, 160)}`);
        orig.set(spec.name, bare);
        const facts = x.repos.find((r) => r.repo === spec.name);
        let base = facts?.base_sha;
        if (!base) {
          // 这一轮没改的仓：没有冻结基线，用它现在的主分支
          base = (await git(bare, ['rev-parse', spec.ref])).out.trim();
          res.notes.push(`${spec.name} 这一轮没改，用它现在的 ${spec.ref}`);
        }
        const has = await git(bare, ['cat-file', '-e', `${base}^{commit}`], { allowFail: true });
        if (!has.ok) return done('no_base', `${spec.name} 的基线 ${base.slice(0, 8)} 不在了`);
        if (facts && a.engine === 'drill' && !process.env.CC_PATCH_ENGINE_FILE) {
          const d = await git(bare, ['diff', '--binary', facts.base_sha, facts.head_sha], {
            allowFail: true,
          });
          if (!d.ok)
            return done(
              'no_base',
              `${spec.name} 的人工最终提交 ${facts.head_sha.slice(0, 8)} 不在了`,
            );
          if (d.out.trim()) patches[spec.name] = d.out;
        }
        const full = `${EVAL_NAMESPACE}/c${short8(x.id)}-${spec.name}`;
        await fetch(`${simBase}/__sim/gitlab/projects?path=${encodeURIComponent(full)}`, {
          method: 'DELETE',
        });
        const created = await fetch(`${simBase}/__sim/gitlab/projects`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path_with_namespace: full, default_branch: 'main' }),
        });
        if (!created.ok) throw new Error(`建回放仓 ${full} 失败：${created.status}`);
        made.push(full);
        await git(bare, ['push', '-q', `${simBase}/${full}.git`, `${base}:refs/heads/main`], {
          token: maintainer,
        });
        evalRepo.set(spec.name, `${simBase}/${full}.git`);
      }

      // ---- 测试环境：连不上就不做浏览器复核 ----
      const frozenEnv = x.plan.nodes
        .map((n) => (n.config as { env_url?: string } | undefined)?.env_url)
        .find(Boolean);
      const envUrl = frozenEnv && (await reachable(frozenEnv)) ? frozenEnv : null;
      if (frozenEnv && !envUrl) res.notes.push(`测试环境 ${frozenEnv} 连不上，没做浏览器复核`);

      const plan = replayPlanOf(x, {
        repo: (spec) => ({ clone_url: evalRepo.get(spec.name)!, ref: 'main' }),
        branch: `fix/eval/c${short8(x.id)}`,
        envUrl,
        ...(a.skills === 'current' ? { skills: skillsNow.get(x.project_id) ?? {} } : {}),
        ...(Object.keys(patches).length
          ? {
              engine: {
                patches,
                delivery: {
                  root_cause: 'drill: the person’s final change',
                  summary: `applied the final change of ${Object.keys(patches).join(', ')}`,
                  repro_tests: x.repro.tests,
                  verification: 'drill: replayed by the host',
                },
              },
            }
          : {}),
      });
      const end = plan.nodes.at(-1)!.key;
      const flowId = await h.startFlow(plan);
      let runs: Awaited<ReturnType<typeof h.runsOf>>;
      try {
        runs = await waitFor(
          '回放走到人工节点',
          async () => {
            if (stopping) throw new Error('interrupted');
            const rs = await h.runsOf(flowId);
            return rs.some((r) => r.status === 'failed') || rs.some((r) => r.nodeKey === end)
              ? rs
              : null;
          },
          40 * 60_000,
        );
      } catch (e) {
        const rs = await h.runsOf(flowId);
        res.usage = usageOf(plan.nodes, rs);
        return done(
          (e as Error).message === 'interrupted' ? 'interrupted' : 'timeout',
          (e as Error).message,
        );
      }
      res.usage = usageOf(plan.nodes, runs);
      const kindOf = (key: string) => plan.nodes.find((n) => n.key === key)?.node_kind;
      const lastAi = runs.filter((r) => kindOf(r.nodeKey) === 'ai_agent').at(-1);
      res.bot_files = (
        ((lastAi?.structuredOutput as Out | null)?.changes ?? []) as {
          repo: string;
          files: string[];
        }[]
      ).flatMap((ch) => ch.files.map((f) => `${ch.repo}/${f}`));
      const failed = runs.find((r) => r.status === 'failed');
      if (failed)
        return done(failedStage(kindOf(failed.nodeKey)), (failed.errorRaw ?? '').slice(0, 300));

      // ---- 复核：只有通过的用例拿冻结的复现测试当复核测试（Bot 看不到） ----
      if (x.label !== 'approved' || !x.repro.tests.length) return done('unchecked');
      const verify = runs.filter((r) => kindOf(r.nodeKey) === 'deterministic_verify').at(-1);
      const pushed = ((verify?.structuredOutput as Out | null)?.pushed ?? []) as {
        repo: string;
        branch: string;
      }[];
      return await hiddenCheck(x, dir, orig, evalRepo, pushed, done);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** 复核测试（人工最终提交里的文件）：基线失败、Bot 分支通过才算修好 */
  async function hiddenCheck(
    x: FrozenCase,
    dir: string,
    orig: Map<string, string>,
    evalRepo: Map<string, string>,
    pushed: { repo: string; branch: string }[],
    done: (s: CaseStage, r?: string | null) => CaseResult,
  ) {
    const workDir = path.join(dir, 'check', 'work');
    fs.mkdirSync(workDir, { recursive: true });
    const names = [...evalRepo.keys()];
    for (const name of names) {
      await git(workDir, ['clone', '-q', evalRepo.get(name)!, name], { token: gitToken });
      const p = pushed.find((y) => y.repo === name);
      if (p) {
        await git(path.join(workDir, name), ['fetch', '-q', 'origin', p.branch], {
          token: gitToken,
        });
        await git(path.join(workDir, name), ['checkout', '-q', 'FETCH_HEAD']);
      }
    }
    // the tests sit outside the repos and are copied in after each checkout
    const byRepo = new Map<string, string[]>();
    for (const t of x.repro.tests) {
      const [repo, ...rest] = t.split('/');
      const facts = x.repos.find((r) => r.repo === repo);
      const spec = x.plan!.repos?.find((s) => s.name === repo);
      if (!facts || !spec?.test_command) continue;
      const file = rest.join('/');
      const shown = await git(orig.get(repo!)!, ['show', `${facts.head_sha}:${file}`], {
        allowFail: true,
      });
      if (!shown.ok) continue;
      const to = path.join(workDir, '.hidden', repo!, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, shown.out);
      byRepo.set(repo!, [...(byRepo.get(repo!) ?? []), file]);
    }
    if (!byRepo.size) return done('unchecked', '冻结的复现测试取不出来');
    const deps = await installRoundDeps({
      sandbox: sandbox(),
      workDir,
      repos: names,
      cacheRoot: workspaceCaches(c.CC_DATA_DIR, h.team.ws).deps,
      roundDir: path.join(dir, 'check'),
    });
    if (!deps.ok) return done('hidden', `复核装依赖失败：${deps.label}`);
    const copyIn = [...byRepo].map(
      ([repo]) => `cp -r "$${WORK.env}"/.hidden/${sh(repo)}/. "$${WORK.env}"/${sh(repo)}/`,
    );
    const test = (tag: string) =>
      [...byRepo].map(([repo, files]) => {
        const cmd = x.plan!.repos!.find((s) => s.name === repo)!.test_command!;
        return `(cd "$${WORK.env}"/${sh(repo)} && ${cmd} ${files.map(sh).join(' ')} >/dev/null 2>&1); echo "RESULT ${tag} $?"`;
      });
    const check = await sandbox().run({
      image: 'code',
      network: 'none',
      mounts: deps.mounts,
      script: [
        `git config --global --add safe.directory '*'`,
        ...copyIn,
        ...test('head'),
        ...pushed.map((p) => `cd "$${WORK.env}"/${sh(p.repo)} && git checkout -q -f origin/main`),
        ...copyIn,
        ...test('base'),
      ].join('\n'),
    });
    const codes = [...check.output.matchAll(/^RESULT (\S+) (\d+)$/gm)];
    const head = codes.filter((m) => m[1] === 'head').map((m) => Number(m[2]));
    const base = codes.filter((m) => m[1] === 'base').map((m) => Number(m[2]));
    if (!head.length || !base.length) return done('hidden', '复核测试没跑起来');
    const fixed = head.every((n) => n === 0) && base.some((n) => n !== 0);
    return fixed
      ? done('done')
      : done(
          'hidden',
          `复核测试：修前${base.some((n) => n !== 0) ? '失败' : '未失败'}，修后${head.every((n) => n === 0) ? '通过' : '未通过'}`,
        );
  }
});

/** the executor's sandbox, opened once (building the image when it runs on Docker) */
let opened: Sandbox | null = null;
function sandbox() {
  return (opened ??= drillSandbox(c));
}

async function maintainerToken(base: string) {
  const users = (await (await fetch(`${base}/__sim/gitlab/users`)).json()) as {
    role: string;
    token: string;
  }[];
  return users.find((u) => u.role === 'maintainer')?.token ?? fail('模拟 GitLab 里没有维护者账号');
}

async function reachable(url: string) {
  return fetch(url, { signal: AbortSignal.timeout(3000) })
    .then(() => true)
    .catch(() => false);
}

/** AI 步的用量相加（一轮可能有几个 AI 步） */
function usageOf(
  nodes: { key: string; node_kind?: string }[],
  runs: { nodeKey: string; structuredOutput: unknown }[],
): Usage | null {
  const ai = new Set(nodes.filter((n) => n.node_kind === 'ai_agent').map((n) => n.key));
  const us = runs
    .filter((r) => ai.has(r.nodeKey))
    .map((r) => ((r.structuredOutput as Out | null)?.usage as Usage | undefined) ?? null);
  return us.some(Boolean) ? addUsage(us) : null;
}

function line(r: CaseResult) {
  const u = r.usage;
  const use = u ? `${usageText(u)}，${usd(costOf(u, price, api))}` : '没有用量';
  const mark =
    r.stage === 'done'
      ? '✓'
      : PLATFORM_PASSED.has(r.stage)
        ? '△'
        : SKIPPED.has(r.stage)
          ? '—'
          : '✗';
  const label = r.c.label === 'approved' ? '通过' : `打回 ${r.c.reject_cause}`;
  const ov = overlap(r.bot_files, r.human_files);
  return [
    `${mark} ${short8(r.c.id)} [${label}] ${sec(r.ms).padStart(7)}  ${use}`,
    `    ${STAGE_TEXT[r.stage]}${r.reason ? `：${r.reason}` : ''}`,
    ...(r.bot_files.length
      ? [
          `    改动文件与人工最终改动重合 ${ov.common} 个（Bot 多 ${ov.bot_only}，人工多 ${ov.human_only}）`,
        ]
      : []),
    ...r.notes.map((n) => `    · ${n}`),
  ].join('\n');
}

function summary(rs: CaseResult[]) {
  const t = tally(
    rs.map((r) => ({
      label: r.c.label,
      stage: r.stage,
      reject_cause: r.c.reject_cause,
      has_tests: r.c.repro.tests.length > 0,
    })),
  );
  const v = t.approved.verified;
  const p = t.approved.platform_only;
  console.log(
    `\n通过的用例：修好 ${v.fixed} / ${v.of}（${pct(v.fixed, v.of)}，平台判定 + 复核测试）`,
  );
  console.log(`  没有复核测试的：平台判定通过 ${p.passed} / ${p.of}（${pct(p.passed, p.of)}）`);
  const causes = Object.entries(t.rejected.causes)
    .map(([k2, n]) => `${k2} ${n}`)
    .join('、');
  console.log(
    `被打回的用例：平台判定通过 ${t.rejected.platform_passed} / ${t.rejected.of}（只作参考，不算修好）${causes ? `；当时打回原因：${causes}` : ''}`,
  );
  if (t.skipped) console.log(`跑不了的 ${t.skipped} 例（不算失败）`);
  const total = addUsage(rs.map((r) => r.usage));
  const cost = rs.map((r) => costOf(r.usage, price, api)).filter((x): x is number => x !== null);
  console.log(
    `用量合计 ${usageText(total)}${cost.length ? `，花费 ${usd(cost.reduce((s, x) => s + x, 0))}` : ''}`,
  );
  console.log(`  平均每例输入 ${k(Math.round(total.input / rs.length))}`);
}

function report(started: Date, rs: CaseResult[]) {
  return {
    run: runId,
    name: runName(a, model),
    config,
    started_at: started.toISOString(),
    space: a.space,
    engine: a.engine,
    model,
    api,
    thinking: a.thinking,
    pricing_per_million_usd: price,
    tally: tally(
      rs.map((r) => ({
        label: r.c.label,
        stage: r.stage,
        reject_cause: r.c.reject_cause,
        has_tests: r.c.repro.tests.length > 0,
      })),
    ),
    results: rs.map((r) => ({
      case: r.c.id,
      ticket: r.c.ticket.external_key ?? r.c.ticket_id,
      round_no: r.c.round_no,
      label: r.c.label,
      reject_cause: r.c.reject_cause,
      review_comment: r.c.review?.comment ?? null,
      stage: r.stage,
      stage_text: STAGE_TEXT[r.stage],
      reason: r.reason,
      ms: r.ms,
      usage: r.usage,
      cost_usd: costOf(r.usage, price, api),
      frozen_model: r.c.model,
      this_model: model ?? 'drill',
      bot_files: r.bot_files,
      human_files: r.human_files,
      overlap: overlap(r.bot_files, r.human_files),
      notes: r.notes,
    })),
  };
}
