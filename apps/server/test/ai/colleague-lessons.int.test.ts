// 全队共用的经验、本人的电脑：过一遍共用的检查；管不了的地方教了等点头，等点头的只能处理一次；认不定的不惊动人。
import type { RememberedList } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { connectComputer, removeComputer } from '../../src/actions/colleague/computers.ts';
import {
  agreeLesson,
  dropLesson,
  editLesson,
  refuseLesson,
  shareAll,
  teach,
} from '../../src/actions/colleague/lessons.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([
  teach,
  editLesson,
  dropLesson,
  agreeLesson,
  refuseLesson,
  shareAll,
  connectComputer,
  removeComputer,
]);

it('管不了的人教的等点头，提的人能改；点过头的不能再处理', async () => {
  const b = bench();
  const s = await b.demoSpace(teach);
  const text = '发版前要跑冒烟';
  expect(await b.talk(s, s.viewer, teach, { lesson: { to: 'team', text } } as never)).toBeNull();
  const list = async () =>
    ((await b.call(s, s.userId, 'GET', '/remembered')).body as RememberedList).items;
  const mine = (await list()).find((x) => x.text === text)!;
  expect(mine.status).toBe('pending');
  const say = (who: string, a: Parameters<typeof b.talk>[2], args: object) =>
    b.talk(s, who, a, { lesson: '跑冒烟', ...args } as never);
  expect(await say(s.viewer, agreeLesson, {})).toBe('auth.forbidden');
  expect(await say(s.viewer, editLesson, { text: '发版前要跑冒烟测试' })).toBeNull();
  expect(await say(s.userId, agreeLesson, {})).toBeNull();
  expect(await say(s.userId, refuseLesson, {})).toBe('lesson.not_pending');
  expect(await say(s.viewer, editLesson, { text: '改掉' })).toBe('auth.forbidden');
}, 60_000);

it('撤回教的那句：它换掉的旧的那条接着用；后来改过的不撤', async () => {
  const b = bench();
  const s = await b.demoSpace(teach);
  const say = (lesson: object) =>
    b.talk(s, s.userId, teach, { lesson: { to: 'team', ...lesson } } as never);
  const inUse = async () =>
    ((await b.call(s, s.userId, 'GET', '/remembered')).body as RememberedList).items.map(
      (x) => x.text,
    );
  const [old, now] = ['文件名不能带斜杠', '斜杠换成短横线'];
  expect(await say({ text: old })).toBeNull();
  expect(await say({ text: now, replaces: old })).toBeNull();
  expect(await inUse()).toEqual([now]);
  const last = async () => (await b.runs(s)).at(-1)!.id;
  expect(await b.undo(s, s.userId, await last())).toBeNull();
  expect(await inUse()).toEqual([old]);

  expect(await say({ text: now, replaces: old })).toBeNull();
  const run = await last();
  const edited = { lesson: '短横线', text: '斜杠换成下划线' };
  expect(await b.talk(s, s.userId, editLesson, edited as never)).toBeNull();
  expect(await b.undo(s, s.userId, run)).toBe('action.changed_since');
  expect(await inUse()).toEqual(['斜杠换成下划线']);
}, 60_000);

it('没登记过电脑的，说清楚没有；登记码不进记录', async () => {
  const b = bench();
  const s = await b.demoSpace(connectComputer);
  expect(await b.talk(s, s.userId, removeComputer, {})).toBe('computer.not_found');
  const { body } = await b.call(s, s.userId, 'POST', '/ai/computers/device-code');
  const { code } = body as { code: string };
  expect(code.length).toBeGreaterThan(20);
  const { rows } = await b.su.query(
    'select r::text as r from action_runs r where workspace_id = $1',
    [s.workspaceId],
  );
  expect(rows.length).toBeGreaterThan(0);
  expect(JSON.stringify(rows)).not.toContain(code);
}, 60_000);
