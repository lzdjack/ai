// pnpm eval:compare 的报告：几批成绩并排成一张表，逐例列在后面。
import type { EvalCaseRow, EvalRunRow, EvalScore } from '@cloudcraft/server';
import { sec } from '../runner/harness.ts';
import { STAGE_TEXT } from './cases-lib.ts';
import { k, pct, usd } from './common.ts';

export const STATUS: Record<string, string> = {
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

export const short8 = (id: string) => id.slice(0, 8);
export const when = (iso: string) => new Date(iso).toLocaleString('sv-SE').slice(0, 16);

/** 几批并排的一份报告（markdown） */
export function report(runs: EvalRunRow[], scores: EvalScore[], cases: EvalCaseRow[]) {
  const s = (r: EvalRunRow) => scores.find((x) => x.run_id === r.id);
  const row = (name: string, f: (r: EvalRunRow, x: EvalScore | undefined) => string) =>
    `| ${name} | ${runs.map((r) => f(r, s(r))).join(' | ')} |`;
  const frac = (a: number, b: number) => `${a} / ${b}（${pct(a, b)}）`;
  const times = (n: number | null | undefined) => (n == null ? '—' : `${n} 次`);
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
        `记住的${r.config.lessons === 'off' ? '不带' : '带上'}`,
      ]
        .filter(Boolean)
        .join('，'),
    ),
    row('跑的时间', (r) => `${when(r.created_at)}（${STATUS[r.status] ?? r.status}）`),
    row('用例', (_r, x) => `${x?.cases ?? 0} 例${x?.skipped ? `，跑不了 ${x.skipped}` : ''}`),
    // 带和不带记住的，看这四行（06 §16.20.1 第 16b 条）
    row('修对几张', (_r, x) =>
      x ? frac(x.verified.fixed + x.platform_only.passed, x.verified.of + x.platform_only.of) : '—',
    ),
    row('检查没过几次', (_r, x) => times(x?.rejections)),
    row('用了多少 token', (_r, x) =>
      x ? k(x.input_tokens + x.cache_read_tokens + x.output_tokens) : '—',
    ),
    row('查了几次', (_r, x) => times(x?.recalls)),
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
  const same = runs.every((r) =>
    (['engine', 'model', 'skills', 'lessons'] as const).every(
      (key) => r.config[key] === runs[0]!.config[key],
    ),
  );
  const differ = cases.filter((x) => {
    const st = runs.map((r) => x.by_run[r.id]?.stage ?? null);
    return st.some((v) => v !== st[0]);
  });
  lines.push(
    '## 逐例',
    '',
    differ.length
      ? `${differ.length} 例结果不同（标 ≠）。`
      : `${cases.length} 例结果全部相同${same ? '：同一配置重跑一致' : ''}。`,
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
