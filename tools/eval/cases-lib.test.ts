import { describe, expect, it } from 'vitest';
import type { EvalCaseRow, EvalRunRow, EvalScore } from '@cloudcraft/server';
import {
  carried,
  estimate,
  lessonSettings,
  overlap,
  parseCaseArgs,
  runName,
  tally,
  type Tallied,
} from './cases-lib.ts';
import { costOf, usageText } from './common.ts';
import { report } from './compare-lib.ts';

describe('pnpm eval:cases（P10e）', () => {
  it('选择条件：id 前缀、空间、项目、结论、条数；只列时默认多列一些；看不懂的参数直接报错', () => {
    expect(parseCaseArgs(['3f2a', '9C1B', '--space', 'walk', '--label', 'approved'])).toMatchObject(
      {
        ids: ['3f2a', '9c1b'],
        space: 'walk',
        label: 'approved',
        limit: 5,
        drill: false,
        yes: false,
      },
    );
    expect(parseCaseArgs(['--list', '--project', 'web'])).toMatchObject({
      list: true,
      limit: 50,
      project: 'web',
    });
    expect(parseCaseArgs(['--drill', '--limit', '2', '--yes'])).toMatchObject({
      drill: true,
      limit: 2,
      yes: true,
    });
    expect(() => parseCaseArgs(['--label', 'maybe'])).toThrow('approved 或 rejected');
    expect(() => parseCaseArgs(['--limit', '0'])).toThrow('1～200');
    expect(() => parseCaseArgs(['--space'])).toThrow('要跟值');
    expect(() => parseCaseArgs(['web-bug'])).toThrow('看不懂');
    expect(() => parseCaseArgs(['--thinking', 'high'])).toThrow('不再支持');
    expect(() => parseCaseArgs(['--drill', '--model', 'x'])).toThrow('只对真实模型');
  });

  it('花钱前的估算按 S3 实测每例用量算；没配单价只给用量', () => {
    expect(estimate(3, null)).toEqual({
      usage: { requests: 36, input: 411_000, output: 8_100, cacheRead: 0 },
      cost: null,
    });
    const priced = estimate(1, { input: 2, cached: 0.5, output: 8 });
    expect(priced.cost).toBeCloseTo((137_000 * 2 + 2_700 * 8) / 1e6);
  });

  it('输入不含缓存命中：显示时加起来，缓存部分按缓存单价算', () => {
    const u = { requests: 36, input: 100_000, output: 4_000, cacheRead: 600_000 };
    expect(usageText(u)).toBe('36 次请求，输入 70.0 万（缓存命中 86%），输出 4000');
    expect(costOf(u, { input: 2, cached: 0.5, output: 8 })).toBeCloseTo(0.2 + 0.3 + 0.032);
  });

  it('成功率分栏：通过的用例按有没有复核测试分两栏，被打回的只报平台判定、另列原因；跑不了的不算', () => {
    const r = (o: Partial<Tallied>): Tallied => ({
      label: 'approved',
      stage: 'done',
      reject_cause: null,
      has_tests: true,
      ...o,
    });
    const t = tally([
      r({}),
      r({ stage: 'hidden' }),
      r({ stage: 'fix' }),
      r({ stage: 'unchecked', has_tests: false }),
      r({ stage: 'verify', has_tests: false }),
      r({ stage: 'no_base' }),
      r({ label: 'rejected', stage: 'done', reject_cause: 'code_rejected' }),
      r({ label: 'rejected', stage: 'fix', reject_cause: 'test_rejected' }),
      r({ label: 'rejected', stage: 'no_plan', reject_cause: 'code_rejected' }),
    ]);
    expect(t).toEqual({
      skipped: 2,
      approved: { verified: { fixed: 1, of: 3 }, platform_only: { passed: 1, of: 2 } },
      rejected: {
        platform_passed: 1,
        of: 2,
        causes: { code_rejected: 1, test_rejected: 1 },
      },
    });
  });

  it('带和不带记住的（06 §16.20.1 第 50 条第 28 项）：不带时开轮和能查的次数都是 0、一条都不抄', () => {
    expect(parseCaseArgs(['3f2a']).lessons).toBe('on');
    const off = parseCaseArgs(['3f2a', '--drill', '--lessons', 'off']);
    expect(runName(off, null)).toBe('drill skills=frozen lessons=off');
    expect(() => parseCaseArgs(['--lessons', 'maybe'])).toThrow('on 或 off');

    // 是 0 时服务端开轮不带、没有 recall_lessons（apps/server/test/lessons.int.test.ts）
    expect(lessonSettings('off')).toEqual({
      CC_AI_ROUND_LESSON_TOKENS: 0,
      CC_AI_TASK_RECALL_MAX: 0,
    });
    expect(lessonSettings('on')).toEqual({});
    const has = { start: ['用 pnpm'], more: ['导出走后台任务'] };
    expect(carried('on', has)).toEqual(has);
    expect(carried('off', has)).toEqual({ start: [], more: [] });
  });

  it('对比报告多四行：修对几张、检查没过几次、用了多少 token、查了几次；没有数的写「—」', () => {
    const run = (id: string, lessons: 'on' | 'off'): EvalRunRow => ({
      id,
      name: `m ${lessons}`,
      config: { engine: 'task', model: 'm', api: null, thinking: null, skills: 'frozen', lessons },
      status: 'done',
      created_at: '2026-12-25T08:00:00Z',
      cases: 3,
    });
    const score = (run_id: string, o: Partial<EvalScore>): EvalScore => ({
      run_id,
      cases: 3,
      skipped: 0,
      verified: { fixed: 1, of: 2 },
      platform_only: { passed: 1, of: 1 },
      rejected: { passed: 0, of: 0, by_cause: {} },
      avg_ms: 60_000,
      input_tokens: 100_000,
      output_tokens: 20_000,
      cache_read_tokens: 380_000,
      rejections: 1,
      recalls: 4,
      cost_usd: null,
      priced: 0,
      ...o,
    });
    const cases: EvalCaseRow[] = [
      {
        case_id: 'c1',
        label: 'approved',
        reject_cause: null,
        ticket: 'M-1',
        by_run: {
          a: { stage: 'done', ms: 1000, cost_usd: null },
          b: { stage: 'done', ms: 1000, cost_usd: null },
        },
      },
    ];
    const text = report(
      [run('a', 'on'), run('b', 'off')],
      [
        score('a', {}),
        score('b', { verified: { fixed: 0, of: 2 }, rejections: null, recalls: null }),
      ],
      cases,
    );
    const line = (name: string) => text.split('\n').find((l) => l.startsWith(`| ${name} |`));
    expect(line('修对几张')).toBe('| 修对几张 | 2 / 3（67%） | 1 / 3（33%） |');
    expect(line('检查没过几次')).toBe('| 检查没过几次 | 1 次 | — |');
    expect(line('用了多少 token')).toBe('| 用了多少 token | 50.0 万 | 50.0 万 |');
    expect(line('查了几次')).toBe('| 查了几次 | 4 次 | — |');
    expect(line('配置')).toMatch(/记住的带上.*记住的不带/);
    // 带不带不同，不能说成「同一配置重跑一致」
    expect(text).not.toContain('同一配置');
    expect(report([run('a', 'on'), run('b', 'on')], [], cases)).toContain('同一配置重跑一致');
  });

  it('改动文件重合只作参考', () => {
    expect(overlap(['web/a.ts', 'web/b.ts'], ['web/b.ts', 'api/c.ts'])).toEqual({
      common: 1,
      bot_only: 1,
      human_only: 1,
      ratio: 1 / 3,
    });
    expect(overlap([], []).ratio).toBeNull();
  });
});
