// pnpm eval [B001 B002 …] [--drill] —— S3 基线成功率（本地版，docs/07 S3、06 §8.1、§15 第 13 项）：
// 题库（fixtures/bugs，07 §6.2）一题建一张单，走项目的标准工作流：准备 → AI 步（任务会话：先盲写验收检查，
// 再改代码、推送、请求检查）→ 执行器回放、检查运行器判定 → 待我审核。到「待我审核」且检查都过算平台判定通过，
// 再用 Bot 看不到的隐藏测试在推上去的分支上复核（修前失败、修后通过），两项都过才算修好。到「需要协助」、
// 超时、检查没过都算没修好。最后输出成功率、平均耗时、用量与花费，结果另存一份在 <数据目录>/eval/。
//
// 评测有自己的库和整套服务端（和演练一样，harness.ts tasks，每次重建）；题目在模拟 GitLab 的 eval/ 命名空间里，
// 每次开跑前删仓重建成「初始版本 + 全部植入」，不审核、不合入，主分支一直是植入后的样子；每题前测试环境数据复原。
// 用量是每张单 AI 步记下的（任务会话从这一步开始的模型回答，AC6-7a）。花费按 CC_LLM_PRICE_*（美元 / 百万 token）算，
// 没填只报用量。默认真实调用模型、要花钱，不进 verify；--drill 换成本机假模型（drill-model.ts：盲写交的就是隐藏测试，
// 打参考修复），不调模型，只用来走通整条流程。需要 Docker 和 pnpm dev:up。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DeliveryCard } from '@cloudcraft/core-protocol';
import { loadConfig } from '@cloudcraft/config';
import { accountSettings, signAccessToken } from '@cloudcraft/server';
import { deployDemoEnv } from '../fixtures/env.ts';
import { loadBugs, withSim, type Bug } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { setupDemoProject } from '../runner/demo-project.ts';
import { startDrillAi } from '../runner/drill-model.ts';
import { drillSandbox, fail, sec, startHarness, waitFor } from '../runner/harness.ts';
import { addUsage, avg, costOf as costUsd, k, pct, pricing, usd, type Usage } from './common.ts';
import { hiddenCheck } from './hidden-check.ts';

const EVAL_NAMESPACE = 'eval';
/** one ticket may take this long to reach review or ask for help */
const TICKET_TIMEOUT_MS = 40 * 60_000;
const argv = process.argv.slice(2);
const drill = argv.includes('--drill');
if (argv.includes('--thinking'))
  fail('--thinking 不再支持：AI 步是任务会话，用空间「全局 AI」的模型设置（06 §8.1）');
const c = loadConfig();
if (!drill && (!c.CC_LLM_BASE_URL || !c.CC_LLM_MODEL || !c.CC_LLM_API_KEY))
  fail(
    '~/.cloudcraft-dev/.env 里的模型接入还没填（填好后先跑 pnpm llm:check；只想走通流程用 --drill）',
  );
if (argv.includes('AC10e')) {
  if (drill || argv.length !== 1) fail('AC10e 需单独选题，使用真实模型');
  await (await import('./layout.ts')).evalLayout(c);
  process.exit(0);
}
const all = loadBugs();
const wanted = argv.filter((a) => /^B\d+$/.test(a));
for (const id of wanted) if (!all.some((b) => b.id === id)) fail(`题库里没有 ${id}`);
const bugs = wanted.length ? all.filter((b) => wanted.includes(b.id)) : all;

const api = drill ? 'openai-completions' : (c.CC_LLM_API ?? 'openai-responses');
const price = drill ? null : pricing(c);
const costOf = (u: Usage | null) => costUsd(u, price, api);
type Json = Record<string, unknown>;

/** where a ticket stopped: `done` is fixed (platform verdict and hidden test both passed) */
type Stage = 'done' | 'prepare' | 'fix' | 'verify' | 'hidden' | 'timeout';
const STAGE: Record<Stage, string> = {
  done: '修好',
  prepare: '准备工作区失败',
  fix: 'AI 步没交付',
  verify: '检查没过',
  hidden: '隐藏测试复核没过',
  timeout: '超时',
};

interface Result {
  bug: Bug;
  no: string | null;
  stage: Stage;
  reason: string | null;
  /** creating the ticket → review or help (the hidden-test check not included) */
  ms: number;
  /** the AI steps of the round (every attempt) */
  aiMs: number | null;
  usage: Usage | null;
  model: string | null;
  checks: { key: string; ok: boolean }[];
  files: string[];
}

await seedDemoRepos(c, { namespace: EVAL_NAMESPACE, reset: true });
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-eval-'));
  const ai = await startDrillAi(c, { bugs: all, model: !drill, dir: scratch });
  const h = await startHarness(c, {
    leaseSeconds: 30,
    integrations: true,
    tasks: { llmProxySocket: ai.llmProxySocket },
  });
  const token = signAccessToken(accountSettings(c), h.team.user);
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`${h.server}${p}`, {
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
  const ws = `/v1/workspaces/${h.team.ws}`;
  const started = new Date();
  const results: Result[] = [];
  try {
    console.log(`· 题库 ${bugs.length} 道，AI 步：${ai.label}`);
    console.log(
      price
        ? `· 单价（美元 / 百万 token）：输入 ${price.input}，缓存命中 ${price.cached}，输出 ${price.output}`
        : drill
          ? '· 假模型不算钱'
          : '· 没配模型单价（CC_LLM_PRICE_INPUT / CC_LLM_PRICE_OUTPUT），只报用量',
    );
    const gitToken = await botToken(simBase);
    const { project } = await setupDemoProject({
      call,
      ws,
      simBase,
      botToken: gitToken,
      testEnvUrl: env.url,
      namespace: EVAL_NAMESPACE,
    });
    h.startExecutor({ CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('eval') });
    const sandbox = await drillSandbox(c);
    const hiddenSetup = {
      c,
      ws: h.team.ws,
      simBase,
      namespace: EVAL_NAMESPACE,
      gitToken,
      sandbox,
      scratch,
    };
    console.log('');
    for (const bug of bugs) {
      console.log(`▶ ${bug.id} [${bug.level}] ${bug.title}`);
      // 每题从同一份测试环境数据开跑：前一题复现时新建的审批单不留到这一题
      const reset = await fetch(`${simBase}/__sim/envs/test/data/reset`, { method: 'POST' });
      if (!reset.ok) throw new Error(`测试环境数据没能复原（${reset.status}）`);
      const r = await one(bug);
      results.push(r);
      console.log(line(r));
    }
    summary(results);
    const stamp = started.toISOString().replace(/[:.]/g, '-');
    const out = path.join(c.CC_DATA_DIR, 'eval', `${stamp}.json`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(report(started, results), null, 2));
    console.log(`\n· 结果另存在 ${out}`);

    /** one bug: a ticket through the workflow, then the hidden test on what it pushed */
    async function one(bug: Bug): Promise<Result> {
      const t0 = Date.now();
      const ticket = await call('POST', `${ws}/projects/${project}/tickets`, {
        title: bug.title,
        body: bug.report.trim(),
        repro_steps: bug.repro,
        priority: 'P1',
      });
      const r: Result = {
        bug,
        no: ticket.no as string,
        stage: 'timeout',
        reason: null,
        ms: 0,
        aiMs: null,
        usage: null,
        model: null,
        checks: [],
        files: [],
      };
      let detail: Json | null = null;
      try {
        detail = await waitFor(
          '进入待我审核或需要协助',
          async () => {
            const d = await call('GET', `${ws}/tickets/${ticket.id}`);
            return d.status === 'in_review' || d.status === 'needs_help' ? d : null;
          },
          TICKET_TIMEOUT_MS,
        );
      } catch (e) {
        r.reason = (e as Error).message;
      }
      r.ms = Date.now() - t0;
      // what the AI steps recorded: every attempt of the round (a failed replay sends it back once more)
      const runs = await h.roundRunsOf(ticket.id as string);
      const aiRuns = runs.filter((x) => (x.structuredOutput as Json | null)?.usage);
      if (aiRuns.length) {
        r.usage = addUsage(aiRuns.map((x) => (x.structuredOutput as { usage: Usage }).usage));
        r.aiMs = aiRuns.reduce((s, x) => s + (+x.updatedAt - +x.createdAt), 0);
        r.model = ((aiRuns.at(-1)!.structuredOutput as Json).model as string | null) ?? null;
      }
      if (!detail) {
        // stop it: its task and computer give way to the next bug
        await call('POST', `${ws}/tickets/${ticket.id}/stop`).catch(() => {});
        return r;
      }
      const round = (detail.rounds as Json[])[0]!;
      if (detail.status === 'needs_help') {
        const failed = runs.find((x) => x.status === 'failed');
        r.stage =
          failed?.nodeKey === 'prepare'
            ? 'prepare'
            : failed?.nodeKey === 'verify'
              ? 'verify'
              : 'fix';
        r.reason = String(round.reason ?? failed?.errorRaw ?? '').slice(0, 300) || null;
        return r;
      }
      const card = round.delivery as DeliveryCard;
      r.checks = card.checks.map((x) => ({ key: x.key, ok: x.ok }));
      r.files = card.repos.flatMap((x) => x.files.map((f) => `${x.repo}/${f}`));
      const failedChecks = card.checks.filter((x) => !x.ok);
      if (failedChecks.length) {
        r.stage = 'verify';
        r.reason = `没过：${failedChecks.map((x) => x.key).join('、')}`;
        return r;
      }
      const hidden = await hiddenCheck(
        hiddenSetup,
        bug,
        card.repos.map((x) => ({ repo: x.repo, branch: x.branch })),
      );
      if (hidden.ok) r.stage = 'done';
      else {
        r.stage = 'hidden';
        r.reason = hidden.reason;
      }
      return r;
    }
  } catch (e) {
    // a failed fetch says only "fetch failed": where, and why (refused, reset), is in the stack and the cause
    console.error(`\n✗ ${(e as Error).stack}`, (e as Error).cause ?? '');
    if (results.length) summary(results);
    process.exitCode = 1;
  } finally {
    await h.close();
    await ai.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

function line(r: Result) {
  const u = r.usage;
  const use = u
    ? `${u.requests} 次请求，输入 ${k(u.input)}（缓存 ${pct(u.cacheRead, u.input)}），输出 ${k(u.output)}，${usd(costOf(u))}`
    : '没有用量';
  const head = `${r.stage === 'done' ? '✓' : '✗'} ${r.bug.id} ${r.no ?? ''} [${r.bug.level}] ${sec(r.ms).padStart(7)}（AI ${r.aiMs === null ? '—' : sec(r.aiMs)}）  ${use}`;
  return r.stage === 'done' ? head : `${head}\n    ${STAGE[r.stage]}：${r.reason ?? ''}`;
}

function summary(rs: Result[]) {
  const ok = rs.filter((r) => r.stage === 'done');
  const costs = rs.map((r) => costOf(r.usage));
  const known = costs.filter((x): x is number => x !== null);
  const total = addUsage(rs.map((r) => r.usage));
  console.log(`\n成功率 ${ok.length} / ${rs.length}（${pct(ok.length, rs.length)}）`);
  for (const level of ['L0', 'L1', 'L2'] as const) {
    const of = rs.filter((r) => r.bug.level === level);
    if (of.length)
      console.log(`  ${level}：${of.filter((r) => r.stage === 'done').length} / ${of.length}`);
  }
  const failed = rs.filter((r) => r.stage !== 'done');
  if (failed.length)
    console.log(`  没修好：${failed.map((r) => `${r.bug.id}（${STAGE[r.stage]}）`).join('、')}`);
  console.log(
    `平均耗时 ${sec(avg(rs.map((r) => r.ms)))}（修好的 ${sec(avg(ok.map((r) => r.ms)))}；其中 AI 步平均 ${sec(avg(rs.filter((r) => r.aiMs !== null).map((r) => r.aiMs!)))}）`,
  );
  console.log(
    `用量合计 ${k(total.requests)} 次请求，输入 ${k(total.input)}（缓存命中 ${pct(total.cacheRead, total.input)}），输出 ${k(total.output)}`,
  );
  if (known.length)
    console.log(
      `花费合计 ${usd(known.reduce((s, x) => s + x, 0))}，平均每题 ${usd(avg(known))}，每修好一题 ${usd(ok.length ? known.reduce((s, x) => s + x, 0) / ok.length : null)}`,
    );
  else console.log(drill ? '花费：假模型，不算' : '花费：没配模型单价，没算');
}

function report(started: Date, rs: Result[]) {
  return {
    started_at: started.toISOString(),
    model: drill ? 'drill' : c.CC_LLM_MODEL,
    api,
    pricing_per_million_usd: price,
    results: rs.map((r) => ({
      bug: r.bug.id,
      ticket: r.no,
      level: r.bug.level,
      fixed: r.stage === 'done',
      stage: r.stage,
      reason: r.reason,
      ms: r.ms,
      ai_ms: r.aiMs,
      usage: r.usage,
      model: r.model,
      cost_usd: costOf(r.usage),
      checks: r.checks,
      files: r.files,
      expect_files: r.bug.expect_files,
    })),
  };
}
