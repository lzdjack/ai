import { RELEASE_ASKS, type ReleaseRow, type TicketSummary } from '@cloudcraft/core-protocol';
import { createTranslate } from '@cloudcraft/ui-kit';
import { expect, it } from 'vitest';
import zh from '../../../i18n/zh-CN.json' with { type: 'json' };
import { releaseRowVM, waitingText } from './release-list.tsx';
import { groupTickets } from './ticket-map.ts';

const t = createTranslate(zh, 'zh-CN');
const now = new Date('2026-12-22T10:00:00Z');
const row = (over: Partial<ReleaseRow>): ReleaseRow => ({
  key: 'k',
  ticket_id: 't',
  ticket_no: 'M-1',
  ticket_title: '排序反了',
  round_no: 1,
  stage: 'production',
  stages: { test: false, production: false },
  environment_name: null,
  repo: null,
  version: null,
  bundle_no: null,
  group: 'running',
  state: 'before',
  step: null,
  steps_done: 0,
  mine: true,
  conflict: false,
  person_id: null,
  assignee_id: null,
  reviewers: null,
  tester_id: null,
  at: '2026-12-22T09:50:00Z',
  rolled_back: null,
  ...over,
});
const says = (over: Partial<ReleaseRow>) => {
  const { title, note, progress } = releaseRowVM(row(over), {}, t, now);
  return [title, note, progress];
};

it('发布列表按流程写：单主干从待合回到已合入，有测试、正式段的照旧', () => {
  expect(says({})).toEqual(['M-1 → 主分支', '审核通过 · 待合回主分支', undefined]);
  expect(says({ state: 'releasing', step: 0 })).toEqual(['M-1 → 主分支', '试合并中', 0]);
  expect(says({ state: 'releasing', step: 3, steps_done: 3 })).toEqual([
    'M-1 → 主分支',
    '合回主分支中',
    75,
  ]);
  expect(says({ state: 'merge_review', step: 2, group: 'waiting' })[1]).toBe(
    '等你审核 MR · 合回主分支',
  );
  expect(says({ state: 'effective', group: 'done' })[1]).toMatch(/^已合入主分支 · /);

  // 只有正式段：先合回主分支，再发正式
  expect(says({ stages: { test: false, production: true } }).slice(0, 2)).toEqual([
    'M-1 → 正式环境',
    '审核通过 · 待合回主分支',
  ]);
  const both = { test: true, production: true };
  expect(says({ stage: 'test', stages: both }).slice(0, 2)).toEqual([
    'M-1 → 测试环境',
    '审核通过 · 待发测试',
  ]);
  expect(says({ stage: 'test', stages: both, state: 'releasing', step: 1, steps_done: 1 })[2]).toBe(
    20,
  );
});

it('发布轮到我的单都在工单列表的「等你决定」里，写的话和 AI 同事右栏一样', () => {
  const both = { test: true, production: true };
  const rail = [
    row({ stages: both, stage: 'test' }),
    row({ state: 'merge_review' }),
    row({ state: 'pending_retest' }),
    row({}),
    row({ state: 'approval' }),
    row({ state: 'release_ready' }),
  ].map((x) => waitingText(x, t));
  expect(rail).toEqual([
    '等你发测试',
    '等你审核 MR',
    '等你复测',
    '等你合回主分支',
    '等你审批',
    '等你发布',
  ]);
  const list = RELEASE_ASKS.map(
    (x) =>
      ({
        id: x,
        no: 'M-1',
        title: 't',
        status: 'approved',
        is_assignee: false,
        waiting_on_me: x,
        updated_at: '2026-12-22T09:50:00Z',
        current_round: 1,
      }) as unknown as TicketSummary,
  );
  const { groups } = groupTickets(list, 'mine', t);
  expect(groups.map((g) => g.key)).toEqual(['waiting_you']);
  expect(groups[0]!.items.map((x) => x.note)).toEqual(rail.map((x) => `M-1 · ${x}`));
});
