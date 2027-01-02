// 一件事分到哪一组（docs/10 §17.16 第 19 条的表）：每一格都有人看得到，同一件只在一组。
import { RELEASE_ASKS, type WorkGroup } from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import {
  workGroup,
  type ReleaseNow,
  type RequestNow,
  type TaskFacts,
  type TicketNow,
} from './work-service.ts';

const NOW = new Date('2027-01-10T00:00:00Z');
const OLD = new Date('2027-01-01T00:00:00Z');
const at = { n: 2, of: 5, title: '改接口' };

/** 有人修、AI 正在做的一张单，看的人是旁人 */
const ticket = (x: Partial<TicketNow>): TicketNow => ({
  status: 'fixing',
  closeReason: null,
  mine: false,
  fixer: 'li',
  mayClaim: false,
  taken: null,
  round: { status: 'running', queue: null, stopped: false },
  missing: null,
  decided: 0,
  unpaid: false,
  stop: null,
  doing: { at },
  reply: null,
  delivered: false,
  rolledBack: false,
  release: null,
  confirm: null,
  recalled: false,
  aside: null,
  closedAt: null,
  releasedAt: null,
  ...x,
});
const see = (x: Partial<TicketNow>) => {
  const j = workGroup({ type: 'ticket', now: ticket(x) }, NOW);
  return `${j.group} ${j.line}`;
};
const queued = (queue: string | null) => ({
  round: { status: 'queued', queue, stopped: false },
  doing: null,
});
const nobody = { fixer: null, ...queued('waiting_owner') };
const release = (x: Partial<ReleaseNow>): Partial<TicketNow> => ({
  status: 'approved',
  release: {
    ask: null,
    tested: null,
    failed: null,
    halted: false,
    waits: null,
    over: false,
    ...x,
  },
});

/** 现状 → 修的人看到的、旁人看到的 */
const CELLS: [string, Partial<TicketNow>, string, string][] = [
  ['AI 在做', {}, 'going step', 'going step'],
  ['还没开始', queued(null), 'going queued', 'going queued'],
  ['在等分诊', queued('waiting_triage'), 'going sorting', 'going sorting'],
  ['在等电脑', queued('waiting_runner'), 'going wait_computer', 'going wait_computer'],
  ['等审核', { status: 'in_review' }, 'needs_you review', 'going wait_review'],
  [
    '等审核，替人定了几处',
    { status: 'in_review', decided: 2 },
    'needs_you review_decided',
    'going wait_review',
  ],
  ['缺东西', { status: 'needs_help', missing: '账号' }, 'needs_you missing', 'going wait_help'],
  ['没做出来', { status: 'needs_help' }, 'needs_you help', 'going wait_help'],
  ['账号没钱了', { unpaid: true }, 'needs_you no_credit', 'going wait_credit'],
  [
    '停下了',
    { round: { status: 'stopped', queue: null, stopped: true } },
    'stopped stopped',
    'stopped stopped_other',
  ],
  ['在问提的人', { reply: 'other', ...queued(null) }, 'going wait_reply', 'going wait_reply'],
  [
    '发布没成',
    release({ failed: { retry: false } }),
    'needs_you release_failed',
    'going wait_failed',
  ],
  ['这一轮发不出去了', release({ halted: true }), 'needs_you release_halted', 'going wait_halted'],
  ['在发布', release({}), 'going releasing', 'going releasing'],
  [
    '等别人复测',
    release({ waits: { ask: 'retest', who: 'zhao' } }),
    'going wait_retest',
    'going wait_retest',
  ],
  [
    '发到正式环境了',
    { ...release({ over: true }), delivered: true, releasedAt: OLD },
    'done released',
    'done released',
  ],
  [
    '回滚了',
    { ...release({}), delivered: true, rolledBack: true, status: 'done' },
    'done rolled_back',
    'done rolled_back',
  ],
  ['不做了', { status: 'done', closeReason: 'cancelled' }, 'done dropped', 'done dropped'],
  ['撤回了', { ...release({}), recalled: true }, 'needs_you recalled', 'going releasing'],
];

describe('单子', () => {
  it.each(CELLS)('%s', (_, x, fixer, other) => {
    expect([see({ ...x, mine: true }), see(x)]).toEqual([fixer, other]);
  });

  it('还没人修的：能认领的人要处理，别人只是看着', () => {
    expect([see({ ...nobody, mayClaim: true }), see(nobody)]).toEqual([
      'needs_you claim',
      'going unclaimed',
    ]);
  });

  it('自己接手改的：接手的人要交，检查时和别人看到的都在做', () => {
    const taken = { by: 'li', me: true, checking: false };
    expect([
      see({ mine: true, taken }),
      see({ mine: true, taken: { ...taken, checking: true } }),
      see({ taken: { ...taken, me: false } }),
    ]).toEqual(['needs_you taken', 'going checking', 'going taken_by']);
  });

  it('请提的人补充：问的是他就要他处理，修的人那里还在进行', () => {
    expect([see({ reply: 'me' }), see({ mine: true, reply: 'other', ...queued(null) })]).toEqual([
      'needs_you reply',
      'going wait_reply',
    ]);
  });

  it.each(RELEASE_ASKS)('发布轮到他做的 %s 都要他处理', (ask) =>
    expect(see(release({ ask }))).toMatch(/^needs_you /),
  );

  it('回原单确认：流程走完才问，能点的人处理，别人看到在等谁', () => {
    const through = { ...release({ over: true }), delivered: true };
    expect([
      see({ ...through, confirm: { me: true } }),
      see({ ...through, confirm: { me: false } }),
      see({ ...release({}), confirm: { me: true } }),
    ]).toEqual(['needs_you confirm', 'going wait_confirm', 'going releasing']);
  });

  it('拆出来的那件在问他，写出是哪一件；单子自己等他的事排在前面', () => {
    const stop = { needs: 'asking' as const, child: '改后端' };
    const j = workGroup({ type: 'ticket', now: ticket({ mine: true, stop }) }, NOW);
    expect(j).toMatchObject({
      group: 'needs_you',
      line: 'child_asking',
      params: { child: '改后端' },
    });
    expect(see({ mine: true, stop, status: 'in_review' })).toBe('needs_you review');
  });

  it('对话里另开的那个做完了，单子还没动静，也要他看', () => {
    const aside: TaskFacts = { state: 'idle', stop: null, doing: null, at: NOW };
    expect(see({ aside })).toBe('needs_you result');
    expect(see({ aside, status: 'in_review' })).toBe('going wait_review');
  });
});

describe('没有单号的任务、还不知道放哪的', () => {
  const task = (x: Partial<TaskFacts>) => {
    const j = workGroup(
      { type: 'task', now: { state: 'going', stop: null, doing: { at }, at: NOW, ...x } },
      NOW,
    );
    return `${j.group} ${j.line}`;
  };
  it('任务', () => {
    const stop = { needs: 'asking' as const };
    expect([
      task({}),
      task({ doing: { at: null, planning: true } }),
      task({ state: 'idle', stop: { ...stop, plan: true } }),
      task({ state: 'idle', stop: { ...stop, asked: '导出几列？' } }),
      task({ state: 'idle', stop: { needs: 'stuck' } }),
      task({ state: 'idle' }),
      // 没有「看过了」这一步：过了一周没人接着说，就当看过了
      task({ state: 'idle', at: OLD }),
      task({ state: 'stopped' }),
      task({ state: 'done' }),
      task({ state: 'dropped' }),
      task({ state: 'merged' }),
    ]).toEqual([
      'going step',
      'going planning',
      'needs_you plan',
      'needs_you asked',
      'needs_you stuck',
      'needs_you result',
      'done finished',
      'stopped stopped',
      'done finished',
      'done dropped',
      'done merged',
    ]);
  });

  it('问题', () => {
    const ask = (x: Partial<RequestNow>): [WorkGroup, string] => {
      const now: RequestNow = {
        status: 'waiting',
        reason: 'not_found',
        placed: false,
        handedTo: null,
        asks: 'me',
        manages: false,
        ...x,
      };
      const j = workGroup({ type: 'request', now }, NOW);
      return [j.group, j.line];
    };
    expect([
      ask({ status: 'finding' }),
      ask({ status: 'finding', placed: true }),
      ask({}),
      ask({ reason: 'not_connected', manages: true }),
      ask({ reason: 'not_connected' }),
      ask({ asks: 'wang' }),
      ask({ asks: null }),
      ask({ handedTo: 'wang' }),
    ]).toEqual([
      ['going', 'finding'],
      ['going', 'comparing'],
      ['needs_you', 'place'],
      ['needs_you', 'connect'],
      ['needs_you', 'place'],
      ['going', 'wait_place'],
      ['going', 'wait_place_any'],
      ['going', 'handed_to'],
    ]);
  });
});
