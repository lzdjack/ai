// pnpm eval:compare —— 评测批次的成绩对比（docs/06 §8 第 6 项，M2f-1）：pnpm eval:cases 每跑一批，按配置
// （引擎、模型、thinking、Skill 版本）记进库里；这里用 SQL 把几批的成绩并排，出一份对比报告。
//
//   pnpm eval:compare --space <空间> --list               列出评测批次
//   pnpm eval:compare --space <空间> [批次…] [--as 邮箱]   对比（批次写 id 前缀或配置名；不填比最近两批）
//
// 口径和 pnpm eval:cases 的报告一致：通过的用例按「平台判定 + 复核测试」和「只有平台判定」两栏，被打回的用例
// 只报平台判定、按当时的打回原因分开，不算修好；跑不了的用例不进成功率。逐例并排看哪几例两批结果不同：
// 同一配置重跑时应当一例都不差。报告写到 <数据目录>/eval/compare-<时间>.md。
import fs from 'node:fs';
import path from 'node:path';
import { databaseUrls, loadConfig } from '@cloudcraft/config';
import {
  createDb,
  evalCasesOfRuns,
  findEvalRuns,
  scoreEvalRuns,
  withWorkspaceTx,
  type EvalRunRow,
  type EvalScore,
} from '@cloudcraft/server';
import { fail, sec } from '../runner/harness.ts';
import { STAGE_TEXT } from './cases-lib.ts';
import { k, pct, spaceOf, usd } from './common.ts';

const argv = process.argv.slice(2);
let space: string | null = null;
let as: string | null = null;
let list = false;
const refs: string[] = [];
for (let i = 0; i < argv.length; i += 1) {
  const x = argv[i]!;
  if (x === '--list') list = true;
  else if (x === '--space' || x === '--as') {
    const v = argv[(i += 1)];
    if (v === undefined || v.startsWith('--')) fail(`${x} 后面要跟值`);
    if (x === '--space') space = v!;
    else as = v!;
  } else if (x.startsWith('--')) fail(`看不懂的参数：${x}`);
  else refs.push(x);
}
if (!space) fail('要指定空间：--space <空间名或标识>');

const c = loadConfig();
const who = await spaceOf(c, space!, as);
const db = createDb(databaseUrls(c).app, { max: 2 });
const STATUS: Record<string, string> = {
  running: '没跑完',
  done: '跑完',
  stopped: '中途停下',
  failed: '出错停下',
};

const CAUSE: Record<string, string> = {
  code_rejected: '代码审查',
  test_rejected: '复测',
  mr_rejected: 'MR 审核',
};

const short8 = (id: string) => id.slice(0, 8);
const when = (iso: string) => new Date(iso).toLocaleString('sv-SE').slice(0, 16);

try {
  await withWorkspaceTx(db, { userId: who.user, workspaceId: who.ws }, async (tx) => {
    if (list) {
      const runs = await findEvalRuns(tx, { limit: 50 });
      if (!runs.length) console.log('还没有评测批次：先跑 pnpm eval:cases');
      for (const r of runs)
        console.log(
          [
            short8(r.id),
            when(r.created_at),
            STATUS[r.status] ?? r.status,
            `${r.cases} 例`,
            r.name,
          ].join('  '),
        );
      return;
    }
    const runs = refs.length
      ? await findEvalRuns(tx, { refs })
      : await findEvalRuns(tx, { limit: 2 });
    const missing = refs.filter(
      (p) => !runs.some((r) => r.id.startsWith(p.toLowerCase()) || r.name === p),
    );
    if (missing.length) fail(`找不到评测批次：${missing.join('、')}（用 --list 看有哪些）`);
    if (runs.length < 2) fail('至少要两批才能对比（用 --list 看有哪些）');
    const ids = runs.map((r) => r.id);
    const md = report(runs, await scoreEvalRuns(tx, ids), await evalCasesOfRuns(tx, ids));
    console.log(md);
    const out = path.join(
      c.CC_DATA_DIR,
      'eval',
      `compare-${new Date().toISOString().replace(/[:.]/g, '-')}.md`,
    );
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, md);
    console.log(`\n· 报告另存在 ${out}`);
  });
} finally {
  await db.close();
}

function report(
  runs: EvalRunRow[],
  scores: EvalScore[],
  cases: Awaited<ReturnType<typeof evalCasesOfRuns>>,
) {
  const s = (r: EvalRunRow) => scores.find((x) => x.run_id === r.id);
  const row = (name: string, f: (r: EvalRunRow, x: EvalScore | undefined) => string) =>
    `| ${name} | ${runs.map((r) => f(r, s(r))).join(' | ')} |`;
  const frac = (a: number, b: number) => `${a} / ${b}（${pct(a, b)}）`;
  const causes = [...new Set(scores.flatMap((x) => Object.keys(x.rejected.by_cause)))].sort();
  const lines = [
    `# 评测对比（${when(new Date().toISOString())}）`,
    '',
    `| 项 | ${runs.map((r) => `${r.name}（${short8(r.id)}）`).join(' | ')} |`,
    `|---|${runs.map(() => '---').join('|')}|`,
    row('配置', (r) =>
      [
        r.config.engine,
        r.config.model,
        r.config.thinking && `thinking=${r.config.thinking}`,
        `Skill ${r.config.skills === 'current' ? '用现在的' : '用当时的'}`,
      ]
        .filter(Boolean)
        .join('，'),
    ),
    row('跑的时间', (r) => `${when(r.created_at)}（${STATUS[r.status] ?? r.status}）`),
    row('用例', (_r, x) => `${x?.cases ?? 0} 例${x?.skipped ? `，跑不了 ${x.skipped}` : ''}`),
    row('通过的用例修好（平台判定 + 复核测试）', (_r, x) =>
      x ? frac(x.verified.fixed, x.verified.of) : '—',
    ),
    row('没有复核测试的：平台判定通过', (_r, x) =>
      x ? frac(x.platform_only.passed, x.platform_only.of) : '—',
    ),
    row('被打回的用例：平台判定通过（只作参考）', (_r, x) =>
      x ? frac(x.rejected.passed, x.rejected.of) : '—',
    ),
    ...causes.map((cause) =>
      row(`· 其中当时因 ${CAUSE[cause] ?? cause} 打回`, (_r, x) => {
        const b = x?.rejected.by_cause[cause];
        return b ? frac(b.passed, b.of) : '—';
      }),
    ),
    row('平均每例耗时', (_r, x) => (x?.avg_ms != null ? sec(x.avg_ms) : '—')),
    row('输入 / 输出 token', (_r, x) => (x ? `${k(x.input_tokens)} / ${k(x.output_tokens)}` : '—')),
    row('花费', (_r, x) =>
      x?.cost_usd == null
        ? '没配单价'
        : `${usd(x.cost_usd)}${x.priced < x.cases ? `（${x.priced} 例有单价）` : ''}`,
    ),
    '',
  ];
  const differ = cases.filter((x) => {
    const st = runs.map((r) => x.by_run[r.id]?.stage ?? null);
    return st.some((v) => v !== st[0]);
  });
  lines.push(
    '## 逐例',
    '',
    differ.length
      ? `${differ.length} 例结果不同（标 ≠）。`
      : `${cases.length} 例结果全部相同${runs.every((r) => r.config.engine === runs[0]!.config.engine && r.config.model === runs[0]!.config.model && r.config.skills === runs[0]!.config.skills) ? '：同一配置重跑一致' : ''}。`,
    '',
    `| | 用例 | 单 | 当时 | ${runs.map((r) => r.name).join(' | ')} |`,
    `|---|---|---|---|${runs.map(() => '---').join('|')}|`,
    ...cases.map(
      (x) =>
        `| ${differ.includes(x) ? '≠' : ''} | ${short8(x.case_id)} | ${x.ticket} | ${x.label === 'approved' ? '通过' : `打回（${CAUSE[x.reject_cause ?? ''] ?? x.reject_cause}）`} | ${runs
          .map((r) => {
            const v = x.by_run[r.id];
            return v ? `${STAGE_TEXT[v.stage]}，${sec(v.ms)}` : '没跑';
          })
          .join(' | ')} |`,
    ),
  );
  return lines.join('\n');
}
