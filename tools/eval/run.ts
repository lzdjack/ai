// pnpm eval [B001 B002 …] [--thinking low|medium|high] —— S3 基线成功率（本地版，docs/07 S3、06 §15 第 13 项）：
// 用题库（fixtures/bugs，07 §6.2）逐题跑真实模型，每题和 pnpm runner:fix 一样走三节点流程（准备 → AI 修题 →
// 宿主机回放判定）再用隐藏测试复核（fix-round.ts）。两项都过才算修好。最后输出成功率、平均耗时与花费，
// 结果另存一份在 <数据目录>/eval/。
//
// 题目在模拟 GitLab 的 eval/ 命名空间里，每次开跑前删仓重建成「初始版本 + 全部植入」，每题前测试环境数据复原：demo/ 下的仓会被
// 发布演练合进修复，不能拿来评测。花费按 CC_LLM_PRICE_*（美元 / 百万 token）算，没填只报用量。
// 真实调用模型、要花钱，不进 verify。需要 Docker 和 pnpm dev:up。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureSandboxImage } from '@cloudcraft/bot-executor';
import { loadConfig, type Config } from '@cloudcraft/config';
import { startLlmProxy } from '@cloudcraft/llm-proxy';
import { ROOT, loadBugs, withSim } from '../fixtures/lib.ts';
import { deployDemoEnv } from '../fixtures/env.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import {
  checkRoundIsolation,
  fixRound,
  type RoundResult,
  type Usage,
} from '../runner/fix-round.ts';
import { fail, sec, startHarness } from '../runner/harness.ts';

const EVAL_NAMESPACE = 'eval';
const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const thinking = flag('--thinking') ?? 'medium';
const c = loadConfig();
if (!c.CC_LLM_BASE_URL || !c.CC_LLM_MODEL || !c.CC_LLM_API_KEY)
  fail('~/.cloudcraft-dev/.env 里的模型接入还没填（填好后先跑 pnpm llm:check）');
const all = loadBugs();
const wanted = argv.filter((a) => /^B\d+$/.test(a));
for (const id of wanted) if (!all.some((b) => b.id === id)) fail(`题库里没有 ${id}`);
const bugs = wanted.length ? all.filter((b) => wanted.includes(b.id)) : all;

const api = c.CC_LLM_API ?? 'openai-responses';
const price = pricing(c);

/** 美元；没配单价时 null。OpenAI 两种协议的输入含缓存命中，Anthropic 的不含 */
function costOf(u: Usage | null): number | null {
  if (!u || !price) return null;
  const uncached = api === 'anthropic-messages' ? u.input : Math.max(0, u.input - u.cacheRead);
  return (uncached * price.input + u.cacheRead * price.cached + u.output * price.output) / 1e6;
}

function pricing(cfg: Config) {
  if (cfg.CC_LLM_PRICE_INPUT === undefined || cfg.CC_LLM_PRICE_OUTPUT === undefined) return null;
  return {
    input: cfg.CC_LLM_PRICE_INPUT,
    cached: cfg.CC_LLM_PRICE_CACHED ?? cfg.CC_LLM_PRICE_INPUT,
    output: cfg.CC_LLM_PRICE_OUTPUT,
  };
}

const STAGE: Record<RoundResult['stage'], string> = {
  done: '修好',
  prepare: '准备工作区失败',
  fix: 'AI 修题没交付',
  verify: '回放判定没过',
  hidden: '隐藏测试复核没过',
  timeout: '超时',
};
const k = (n: number) => (n >= 10_000 ? `${(n / 10_000).toFixed(1)} 万` : String(n));
const usd = (v: number | null) => (v === null ? '—' : `$${v.toFixed(3)}`);
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

interface BrowserRun {
  passed: boolean;
  failed_step: number | null;
  steps: { step: number; op: string; ok: boolean; error?: string; actual?: string | null }[];
}
/** which browser step stopped the replay, before and after the fix */
function browserNote(r: RoundResult): string | null {
  const b = r.verOut.browser as { base: BrowserRun; head: BrowserRun } | undefined;
  if (!b) return null;
  const at = (label: string, x: BrowserRun) => {
    const s = x.steps.find((st) => !st.ok);
    if (x.passed || !s) return `${label}通过`;
    const actual =
      s.actual == null ? '' : `，实际「${String(s.actual).replace(/\s+/g, ' ').slice(0, 60)}」`;
    return `${label}第 ${s.step} 步（${s.op}）没过${actual}${s.error ? `，${s.error.slice(0, 80)}` : ''}`;
  };
  return `浏览器复现物：${at('修前', b.base)}；${at('修后', b.head)}`;
}

function line(r: RoundResult) {
  const u = r.usage;
  const use = u
    ? `${u.requests} 次请求，输入 ${k(u.input)}（缓存 ${pct(u.cacheRead, u.input)}），输出 ${k(u.output)}，${usd(costOf(u))}`
    : '没有用量';
  const head = `${r.stage === 'done' ? '✓' : '✗'} ${r.bug.id} [${r.bug.level}] ${sec(r.ms).padStart(7)}（AI ${r.aiMs === null ? '—' : sec(r.aiMs)}）  ${use}`;
  if (r.stage === 'done') return head;
  const note = browserNote(r);
  return `${head}\n    ${STAGE[r.stage]}：${r.reason ?? ''}${note ? `\n    ${note}` : ''}`;
}

await seedDemoRepos(c, { namespace: EVAL_NAMESPACE, reset: true });
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-eval-'));
  const proxy = await startLlmProxy({
    upstream: {
      api,
      baseUrl: c.CC_LLM_BASE_URL!,
      apiKey: c.CC_LLM_API_KEY!,
      model: c.CC_LLM_MODEL!,
    },
    port: 0,
    controlSocket: path.join(scratch, 'llm-proxy.sock'),
  });
  const h = await startHarness(c, { leaseSeconds: 30 });
  const started = new Date();
  const results: RoundResult[] = [];
  try {
    console.log(
      `· 题库 ${bugs.length} 道，模型 ${proxy.info.model}（${proxy.info.api}，thinking=${thinking}）`,
    );
    console.log(
      price
        ? `· 单价（美元 / 百万 token）：输入 ${price.input}，缓存命中 ${price.cached}，输出 ${price.output}`
        : '· 没配模型单价（CC_LLM_PRICE_INPUT / CC_LLM_PRICE_OUTPUT），只报用量',
    );
    const image = ensureSandboxImage(path.join(ROOT, 'infra', 'sandbox'));
    const iso = await checkRoundIsolation(
      image.tag,
      path.join(ROOT, 'infra', 'sandbox'),
      proxy.info.port,
    );
    if (iso.failed.length) throw new Error(`本轮网络隔离自检没过：${iso.failed.join('；')}`);
    console.log('✓ 本轮网络隔离自检 4 项通过\n');
    const gitToken = await botToken(simBase);
    h.startExecutor({
      CC_RUNNER_GIT_TOKEN: gitToken,
      CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('eval'),
      CC_LLM_PROXY_SOCKET: path.join(scratch, 'llm-proxy.sock'),
    });
    const stamp = started.toISOString().replace(/[:.]/g, '-');
    const evidenceDir = path.join(c.CC_DATA_DIR, 'evidence', 'eval', stamp);
    for (const bug of bugs) {
      console.log(`▶ ${bug.id} [${bug.level}] ${bug.title}`);
      // 每题从同一份测试环境数据开跑：前一题浏览器复现时新建的审批单不留到这一题
      const reset = await fetch(`${simBase}/__sim/envs/test/data/reset`, { method: 'POST' });
      if (!reset.ok) throw new Error(`测试环境数据没能复原（${reset.status}）`);
      const r = await fixRound(
        {
          c,
          h,
          simBase,
          namespace: EVAL_NAMESPACE,
          gitToken,
          image: image.tag,
          envUrl: env.url,
          thinking,
          scratch,
          evidenceDir,
        },
        bug,
      );
      results.push(r);
      console.log(line(r));
      if (r.kept) console.log(`    引擎会话留在 ${r.kept}`);
    }
    summary(results);
    const out = path.join(c.CC_DATA_DIR, 'eval', `${stamp}.json`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(report(started, results), null, 2));
    console.log(`\n· 结果另存在 ${out}`);
  } catch (e) {
    console.error(`\n✗ ${(e as Error).message}`);
    if (results.length) summary(results);
    process.exitCode = 1;
  } finally {
    await h.close();
    await proxy.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

function summary(rs: RoundResult[]) {
  const ok = rs.filter((r) => r.stage === 'done');
  const costs = rs.map((r) => costOf(r.usage));
  const known = costs.filter((x): x is number => x !== null);
  const total = (f: (u: Usage) => number) => rs.reduce((s, r) => s + (r.usage ? f(r.usage) : 0), 0);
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
    `平均耗时 ${sec(avg(rs.map((r) => r.ms)))}（修好的 ${sec(avg(ok.map((r) => r.ms)))}；其中 AI 节点平均 ${sec(avg(rs.filter((r) => r.aiMs !== null).map((r) => r.aiMs!)))}）`,
  );
  console.log(
    `用量合计 ${k(total((u) => u.requests))} 次请求，输入 ${k(total((u) => u.input))}（缓存命中 ${pct(
      total((u) => u.cacheRead),
      total((u) => u.input),
    )}），输出 ${k(total((u) => u.output))}`,
  );
  if (known.length)
    console.log(
      `花费合计 ${usd(known.reduce((s, x) => s + x, 0))}，平均每题 ${usd(avg(known))}，每修好一题 ${usd(ok.length ? known.reduce((s, x) => s + x, 0) / ok.length : null)}`,
    );
  else console.log('花费：没配模型单价，没算');
}

function report(started: Date, rs: RoundResult[]) {
  return {
    started_at: started.toISOString(),
    model: c.CC_LLM_MODEL,
    api,
    thinking,
    pricing_per_million_usd: price,
    results: rs.map((r) => ({
      bug: r.bug.id,
      level: r.bug.level,
      fixed: r.stage === 'done',
      stage: r.stage,
      reason: r.reason,
      ms: r.ms,
      ai_ms: r.aiMs,
      usage: r.usage,
      cost_usd: costOf(r.usage),
      stop_reason: r.fixOut.stop_reason ?? null,
      verdict: r.verOut.verdict ?? null,
      browser: browserNote(r),
      turns: r.fixOut.turns ?? null,
      files: ((r.fixOut.changes as { repo: string; files: string[] }[] | undefined) ?? []).flatMap(
        (ch) => ch.files.map((f) => `${ch.repo}/${f}`),
      ),
      expect_files: r.bug.expect_files,
    })),
  };
}
