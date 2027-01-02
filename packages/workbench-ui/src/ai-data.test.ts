import type { AiTaskResult, AiTaskSummary } from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import { changeFate, moved, newestRead, taskOverAt } from './ai-data.ts';

/** 每次读都由测试决定什么时候回来 */
function setup() {
  const replies: ((x: string) => void)[] = [];
  const list: string[] = [];
  const reload = newestRead(
    () => new Promise<string>((done) => void replies.push(done)),
    (x) => list.push(x),
  );
  return { reload, replies, list };
}

describe('会话列表重读（newestRead）', () => {
  it('第一次一直没有回应，第二次照样读到', async () => {
    const { reload, replies, list } = setup();
    void reload();
    const second = reload();
    expect(replies).toHaveLength(2);
    replies[1]!('第二次');
    await second;
    expect(list).toEqual(['第二次']);
  });

  it('先发的后回来，不盖掉新的', async () => {
    const { reload, replies, list } = setup();
    const both = [reload(), reload()];
    replies[1]!('第二次');
    await both[1];
    replies[0]!('第一次');
    await both[0];
    expect(list).toEqual(['第二次']);
  });

  it('等完一次，自己那次或更新的结果已经在列表里', async () => {
    const { reload, replies, list } = setup();
    const first = reload();
    const second = reload();
    replies[0]!('第一次');
    await first;
    expect(list).toEqual(['第一次']);
    replies[1]!('第二次');
    await second;
    expect(list).toEqual(['第一次', '第二次']);
  });
});

describe('跟着重读（moved）', () => {
  it('第一次读到不算变，之后换了才算', () => {
    const first = ['一'];
    expect(moved([null], [first])).toBe(false);
    expect(moved([first], [first])).toBe(false);
    expect(moved([first], [['一', '二']])).toBe(true);
  });

  it('变回空、再读到，都不算变', () => {
    expect(moved(['甲'], [null])).toBe(false);
    expect(moved([null], ['乙'])).toBe(false);
  });

  it('几样里有一样换了就算；开关来回都算', () => {
    const list = ['一'];
    expect(moved([list, false], [list, true])).toBe(true);
    expect(moved([list, true], [list, false])).toBe(true);
    expect(moved([null, false], [list, false])).toBe(false);
  });
});

describe('任务会话头和改动说明', () => {
  const task = (over: Partial<AiTaskSummary>): AiTaskSummary => ({
    id: 't',
    state: 'running',
    steps: [],
    plan: null,
    owner_name: '小刘',
    work_item_id: null,
    parent_task_id: null,
    children: 0,
    started_at: '2026-12-24T01:00:00Z',
    last_activity_at: '2026-12-24T01:20:00Z',
    stopped_at: null,
    merged: null,
    merge_left: null,
    ...over,
  });
  const result = (stage: AiTaskResult['stage']) =>
    ({ stage, checked_at: '2026-12-24T01:30:00Z' }) as AiTaskResult;

  it('结束了的任务停在结束时刻，还在做的没有', () => {
    for (const state of ['running', 'asking', 'queued', 'stuck'] as const)
      expect(taskOverAt(task({ state })), state).toBeNull();
    for (const state of ['done', 'cancelled', 'failed', 'review'] as const)
      expect(taskOverAt(task({ state })), state).toBe('2026-12-24T01:20:00Z');
    expect(taskOverAt(task({ state: 'stopped', stopped_at: '2026-12-24T01:25:00Z' }))).toBe(
      '2026-12-24T01:25:00Z',
    );
  });

  it('改动写真实状态：没交过是还没提交，判定过的看审核到哪，判定之后又改的还没提交', () => {
    const [before, after] = ['2026-12-24T01:10:00Z', '2026-12-24T01:40:00Z'];
    expect(changeFate(task({}), null, before)).toBe('open');
    expect(changeFate(task({ state: 'review' }), null, before)).toBe('submitted');
    expect(changeFate(task({ state: 'review' }), result('review'), before)).toBe('submitted');
    expect(changeFate(task({ state: 'done' }), result('fixed'), before)).toBe('approved');
    expect(changeFate(task({}), result('rejected'), before)).toBe('rejected');
    expect(changeFate(task({}), result('rejected'), after)).toBe('open');
    expect(changeFate(task({ state: 'done' }), null, before)).toBeNull();
  });
});
