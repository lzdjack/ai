import type { RoundImage, RoundRecord, StepLogSection } from '@cloudcraft/core-protocol';
import { createTranslate } from '@cloudcraft/ui-kit';
import { describe, expect, it } from 'vitest';
import zh from '../../../i18n/zh-CN.json';
import {
  deliveryRejected,
  helpReasonText,
  PAGE_UNPROVEN,
  reasonText,
} from '@cloudcraft/core-protocol';
import {
  canAskPage,
  imagePairs,
  keyLines,
  noPageLine,
  openingStep,
  posterOf,
  relatedEvidence,
  verifyRows,
  VIDEOS,
} from './round-map.ts';

const t = createTranslate(zh, 'zh-CN');
const image = (name: string): RoundImage => ({
  evidence_id: name,
  name,
  sha256: name,
  side: name.startsWith('base-') ? 'before' : 'after',
  captured_at: null,
  purged: false,
});
const record = (over: Partial<RoundRecord>): RoundRecord => ({
  round_no: 1,
  prev_round_no: null,
  delivered_at: '2026-11-29T00:00:00Z',
  repos: [],
  images: [],
  videos: [],
  browser: null,
  no_page: null,
  browser_repos: [],
  retest: null,
  retest_planned: false,
  tests: [],
  checks: [],
  steps: [],
  seen: [],
  ...over,
});
const section = (o: Partial<StepLogSection>): StepLogSection => ({
  kind: 'head-tests',
  lines: [],
  omitted: 0,
  ...o,
});

describe('证据与日志的内容', () => {
  it('完整文件下面的关联证据：两侧都有录屏时放录屏和时长，录屏缺一侧或过期就放成对的截图', () => {
    const video = (side: 'before' | 'after', purged = false) => ({
      side,
      video_id: side,
      replay_id: null,
      trace_id: null,
      duration_ms: side === 'before' ? 8_458 : 2_317,
      no_video: null,
      purged,
      trace_purged: false,
    });
    const pairs = imagePairs([image('base-list'), image('head-list')], t);
    expect(relatedEvidence(pairs, [video('before'), video('after')], t)).toEqual([
      { side: 'before', pair: VIDEOS, label: '页面录屏 · 0:08' },
      { side: 'after', pair: VIDEOS, label: '页面录屏 · 0:02' },
    ]);
    for (const vs of [[], [video('after')], [video('before', true), video('after')]])
      expect(relatedEvidence(pairs, vs, t).map((x) => [x.side, x.pair, x.label])).toEqual([
        ['before', 0, 'list'],
        ['after', 0, 'list'],
      ]);
  });

  it('没有执行的步骤不算通过；修前就通过的复现测试也不算通过', () => {
    const rows = verifyRows(
      record({
        browser: {
          repo: 'web',
          env_url: 'https://test.example.test',
          steps: [
            {
              plan: { goto: '/list' },
              before: { ok: true, error: null, actual: null, start_ms: null, end_ms: null },
              after: null,
            },
            {
              plan: { expect_text: '张三', in: { role: 'list', name: '成员' } },
              before: {
                ok: false,
                error: 'not found',
                actual: '加载中',
                start_ms: null,
                end_ms: null,
              },
              after: { ok: true, error: null, actual: null, start_ms: null, end_ms: null },
            },
          ],
        },
        tests: [
          { path: 'web/a.test.ts', before: 1, after: 0 },
          { path: 'web/b.test.ts', before: 0, after: 0 },
          { path: 'web/c.test.ts', before: null, after: 0 },
        ],
        checks: [
          { key: 'repro_passes_after', ok: true },
          { key: 'typecheck', ok: false },
        ],
      }),
      t,
    );
    expect(rows.map((r) => r.verdict)).toEqual([
      'untested',
      'pass',
      'pass',
      'fail',
      'untested',
      'fail',
    ]);
    expect(rows[1]!.plan).toBe('「成员」上出现「张三」');
    expect(rows[1]!.actual).toBe('修前：实际是「加载中」；修后：符合');
  });

  it('没在页面上跑成：多一行灰色的「没跑成」写原因，跑过的步骤照列；浏览器没打开过就只剩这一行', () => {
    const plan = { click: { text: '保存' } } as const;
    const ran = { ok: true, error: null, actual: null, start_ms: null, end_ms: null };
    const rows = (code: 'before_broke' | 'no_browser' | 'ai_skipped', before: typeof ran | null) =>
      verifyRows(
        record({
          browser:
            code === 'ai_skipped'
              ? null
              : { repo: 'web', env_url: 'http://x', steps: [{ plan, before, after: before }] },
          no_page: { code, note: code === 'ai_skipped' ? '错在接口里' : null },
          repos: [{ repo: 'web' } as never],
          retest_planned: true,
        }),
        t,
        true,
      ).map((x) => [x.key, x.actual, x.verdict]);
    const later = ['retest', '审核通过、发到测试环境后再做', 'later'];
    expect(rows('before_broke', ran)).toEqual([
      ['step-0', '修前：已执行；修后：已执行', 'pass'],
      ['page', '修之前那一遍没走到要看的地方', 'unproven'],
      later,
    ]);
    expect(rows('no_browser', null)).toEqual([
      ['page', '这台执行器打不开浏览器', 'unproven'],
      later,
    ]);
    // the card and the delivery say why the AI left it out: no run to put in the table
    expect(rows('ai_skipped', null)).toEqual([later]);
  });

  it('每种没在页面上验的原因都有话说；打回能补上的才让人打回', () => {
    const codes = [...PAGE_UNPROVEN, 'ai_skipped' as const];
    for (const code of codes)
      expect(noPageLine({ code, note: '错在接口里' }, t)).not.toContain('wb.no_page');
    expect(noPageLine({ code: 'env', note: null }, t)).toBe(
      '在页面上复现 · 测试环境打不开 · 没跑成',
    );
    expect(noPageLine({ code: 'ai_skipped', note: '错在接口里' }, t)).toBe(
      '没在页面上验：错在接口里',
    );
    expect(codes.filter((code) => canAskPage({ code, note: null }))).toEqual([
      'not_before',
      'before_broke',
      'after_broke',
      'ai_skipped',
    ]);
    expect(canAskPage(null)).toBe(false);
  });

  it('录屏的封面用同一侧最后一张还在的截图', () => {
    const shots = [
      image('base-failed'),
      image('head-list'),
      image('head-final'),
      { ...image('head-gone'), purged: true },
    ];
    expect(posterOf(shots, 'before')).toBe('base-failed');
    expect(posterOf(shots, 'after')).toBe('head-final');
    expect(posterOf([], 'after')).toBeNull();
  });

  it('检查写明在哪份代码上跑的：改之前、撤掉修复后、修复后、现有代码', () => {
    const ran = (keys: string[]) =>
      verifyRows(record({ checks: keys.map((key) => ({ key, ok: true })) }), t).map(
        (r) => r.actual,
      );
    expect(
      ran([
        'acceptance_fails_before',
        'acceptance_passes_after',
        'acceptance_fails_reversed',
        'replacement_invariants',
        'tests',
      ]),
    ).toEqual([
      '在改之前的代码上运行',
      '在修复后的代码上运行',
      '在撤掉修复后的代码上运行',
      '修复前、修复后的产物都检查了',
      '在修复后的代码上运行',
    ]);
    expect(ran(['diagnosis_tests'])).toEqual(['在现有代码上运行']);
  });

  it('流程里有复测才写「发到测试环境后再做」', () => {
    const repos = [{ repo: 'web' }] as unknown as RoundRecord['repos'];
    const keys = (retest_planned: boolean) =>
      verifyRows(record({ repos, retest_planned }), t, true).map((r) => [r.key, r.verdict]);
    expect(keys(true)).toEqual([['retest', 'later']]);
    expect(keys(false)).toEqual([]);
  });

  it('同名截图修前修后配成一对，缺一侧留空', () => {
    const ps = imagePairs(
      ['base-list', 'base-menu', 'base-failed', 'head-list', 'head-final'].map(image),
      t,
    );
    expect(ps.map((p) => [p.label, p.before?.name ?? null, p.after?.name ?? null])).toEqual([
      ['list', 'base-list', 'head-list'],
      ['menu', 'base-menu', null],
      ['最后画面', 'base-failed', 'head-final'],
    ]);
  });

  it('没通过的检查和执行器常见的停法用中文写；认不出的报错日志里原样、列表里给一句', () => {
    expect(
      reasonText('replay failed: head-build-demo-web, head-tests-web, browser_fails_before', t),
    ).toBe('没通过的检查：修后构建 · demo-web、既有测试 · web、修前浏览器复现失败');
    expect(reasonText('stopped: timeout', t)).toBe(t('wb.reason.stop.timeout'));
    expect(reasonText('EACCES: permission denied, open x', t)).toBe(
      'EACCES: permission denied, open x',
    );
    expect(helpReasonText('EACCES: permission denied, open x', t)).toBe(t('wb.reason.other'));
    // run again by themselves, and what could not be run (06 §5.8)
    expect(helpReasonText('after 2 auto retries: executor_lost', t)).toBe(
      '已自动重跑 2 次，仍失败：执行器掉线，这一步没跑完',
    );
    expect(helpReasonText('after 2 auto returns: replay failed: head-tests-web', t)).toBe(
      '已自动退回 AI 改了 2 次，仍没过：没通过的检查：既有测试 · web',
    );
    // what the Bot can do something about goes back to it (06 §5.7)
    for (const [error, back] of [
      ['replay failed: head-tests-web, browser_fails_before', true],
      ['replay failed: base-repro-web', true],
      ['replay failed: base-build-web, head-build-web', false],
      ['replay failed: replacement_invariants', false],
      ['replay failed: container error', false],
      ['gate.weakened_tests: skip web/a.test.ts', false],
      ['diagnosis contradicted: web/a.test.ts', false],
    ] as const)
      expect(deliveryRejected(error), error).toBe(back);
    expect(helpReasonText('after 1 auto retries: EACCES: x', t)).toBe(
      `已自动重跑 1 次，仍失败：${t('wb.reason.other')}`,
    );
    expect(reasonText('stopped: model_unreachable', t)).toBe('连不上模型服务');
    expect(reasonText('replay failed: container error\n\nout of disk', t)).toBe(
      t('wb.reason.container'),
    );
    expect(reasonText('workspace_lost: no delivery here', t)).toBe(t('wb.reason.workspace_lost'));
    expect(reasonText('stopped for people: 12 files changed, at most 10', t)).toBe(
      '改了 12 个文件，超过全局 AI 里设的 10 个，停下来等人处理',
    );
    expect(reasonText('stopped for people: 缺测试账号', t)).toBe('AI 停下来找人：缺测试账号');
  });

  it('日志先打开出错的一步；没有出错就看正在跑的，都完成看最后一步', () => {
    const s = (key: string, status: string) => ({
      key,
      title: null,
      node_kind: '',
      status,
      attempts: [],
    });
    expect(openingStep([s('a', 'done'), s('b', 'failed'), s('c', 'pending')])).toBe('b');
    expect(openingStep([s('a', 'done'), s('b', 'running')])).toBe('b');
    expect(openingStep([s('a', 'done'), s('b', 'skipped_inherited'), s('c', 'pending')])).toBe('b');
    expect(openingStep([])).toBeNull();
  });

  it('黑底块只放没过的段，从第一处报错附近开始；都过了放最后一段的结尾', () => {
    const lines = Array.from({ length: 100 }, (_, i) => ({
      text: `l${i}`,
      ...(i === 50 ? { level: 'error' as const } : {}),
    }));
    const bad = keyLines([
      section({ kind: 'deps', ok: true, lines }),
      section({ ok: false, lines }),
    ]);
    expect(bad).toHaveLength(1);
    expect(bad[0]!.lines[0]!.text).toBe('l47');
    expect(bad[0]!.hidden).toBe(60);
    const ok = keyLines([
      section({ ok: true, lines: lines.map((l) => ({ text: l.text })) }),
      section({ kind: 'container' }),
    ]);
    expect(ok[0]!.section.kind).toBe('head-tests');
    expect(ok[0]!.lines.at(-1)!.text).toBe('l99');
  });
});
