// 撤回和一起撤回（docs/10 §4.6、§6.8）：说一句「撤回」、点那一行后面的按钮、从「做过的事」里一起撤；后来又改过的、
// 撤不回的不动，说清楚为什么；别人做的撤不了。
import type { AiSessionDetail, AiSessionList, DidList } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import type { Action } from '../../src/actions/define.ts';
import { undoAll, undoOne } from '../../src/actions/index.ts';
import { addRule, editRule } from '../../src/actions/colleague/rules.ts';
import { forget, remember } from '../../src/actions/colleague/memory.ts';
import { change } from '../../src/actions/item/triage.ts';
import { stop } from '../../src/actions/item/round.ts';
import { VISITS, type ActionBench, type DemoSpace } from './action-bench.ts';
import { useBench } from './action-checks.ts';

const bench = useBench();
const did = async (b: ActionBench, s: DemoSpace, of: string, userId = s.userId) =>
  (await b.call(s, userId, 'GET', `/action-runs?${of}`)).body as DidList;
/** 改单子只能在项目对话里说，要撤回的都在那一段里说 */
const HERE = { inProject: true };
const chat = async (b: ActionBench, s: DemoSpace) =>
  ((await b.call(s, s.userId, 'GET', '/ai/sessions')).body as AiSessionList).items.find(
    (x) => x.kind === 'project',
  )!.id;
const read = async (b: ActionBench, s: DemoSpace) =>
  (await b.call(s, s.userId, 'GET', `/ai/sessions/${await chat(b, s)}`)).body as AiSessionDetail;
const back = (b: ActionBench, s: DemoSpace, runs: string[], userId = s.userId) =>
  b.call(s, userId, 'POST', '/action-runs/undo', { body: { runs } });
const texts = async (b: ActionBench, s: DemoSpace) =>
  (
    await b.su.query<{ text: string }>(
      `select text from memory_items where workspace_id = $1 and deleted_at is null and status <> 'deleted'
       union all select text from constraints where workspace_id = $1 and deleted_at is null order by 1`,
      [s.workspaceId],
    )
  ).rows.map((x) => x.text);
const severity = (b: ActionBench, s: DemoSpace) => b.nowOf(s, change);

it('说「撤回」撤的是最近的一件，再说一次撤上一件；说得出是哪件的按那几个字找；没有了就说没有', async () => {
  const b = bench();
  const s = await b.demoSpace(change);
  const say = (a: Action, args: object) => b.talk(s, s.userId, a, args as never, HERE);
  const was = await severity(b, s);
  expect(await say(undoOne, {})).toBe('action.nothing_done');
  expect(await say(remember, { text: '周报只写上线的' })).toBeNull();
  expect(await say(addRule, { text: '回答写短一点', scope: 'user' })).toBeNull();
  expect(await say(change, { item: 'M-8', field: 'severity', value: 'P1' })).toBeNull();
  expect(await severity(b, s)).not.toEqual(was);
  expect(await say(undoOne, {})).toBeNull();
  expect(await severity(b, s)).toEqual(was);
  expect(await texts(b, s)).toEqual(['周报只写上线的', '回答写短一点'].sort());
  expect(await say(undoOne, { what: '没做过的' })).toBe('action.done_not_found');
  expect(await say(undoOne, { what: '周报只写上线的' })).toBeNull();
  expect(await texts(b, s)).toEqual(['回答写短一点']);
  await b.lookOnly(s, true);
  expect(await say(undoOne, {})).toBe('ai.read_only');
  await b.lookOnly(s, false);
  expect(await say(undoOne, {})).toBeNull();
  expect(await texts(b, s)).toEqual([]);
  expect(await say(undoOne, {})).toBe('action.nothing_done');
  // 三行都写着已撤回
  const { items } = await read(b, s);
  expect(items.flatMap((x) => (x.undo ? [x.undo.done] : []))).toEqual([true, true, true]);
}, 90_000);

it('同一样东西改过两次、再加两件别的，一次全撤回去；清单上写的就是真去撤的结果', async () => {
  const b = bench();
  const s = await b.demoSpace(change);
  const say = (a: Action, args: object) => b.talk(s, s.userId, a, args as never, HERE);
  const was = [await severity(b, s), await texts(b, s)];
  for (const value of ['P1', 'P0'])
    expect(await say(change, { item: 'M-8', field: 'severity', value })).toBeNull();
  expect(await say(remember, { text: '周报只写上线的' })).toBeNull();
  expect(await say(addRule, { text: '回答写短一点', scope: 'user' })).toBeNull();
  const list = await did(b, s, `session_id=${await chat(b, s)}`);
  expect(list.items.map((x) => x.state)).toEqual(['can', 'can', 'can', 'can']);
  expect(list.items.slice(0, 2).map((x) => x.text)).toEqual(['回答写短一点', '周报只写上线的']);
  // 只看清单，什么都没动
  expect(await severity(b, s)).not.toEqual(was[0]);
  expect(
    await b.talk(
      s,
      s.userId,
      undoAll,
      {},
      {
        ...HERE,
        unasked: {
          by: 'pc',
          card: async (c) => {
            expect(c.fields.map((f) => f.label)).toHaveLength(1);
            expect(c.fields[0]!.value.split('\n')).toHaveLength(4);
          },
        },
      },
    ),
  ).toBeNull();
  expect([await severity(b, s), await texts(b, s)]).toEqual(was);
  expect((await did(b, s, `session_id=${await chat(b, s)}`)).items.map((x) => x.state)).toEqual([
    'undone',
    'undone',
    'undone',
    'undone',
  ]);
  expect(await say(undoAll, {})).toBe('action.none_left');
}, 90_000);

it('后来又改过的、撤不回的不动，写清楚为什么；别人的看不到也撤不了；页面上撤过的那一行跟着变', async () => {
  const b = bench();
  const s = await b.demoSpace(change);
  const say = (a: Action, args: object) => b.talk(s, s.userId, a, args as never, HERE);
  expect(await say(change, { item: 'M-8', field: 'severity', value: 'P1' })).toBeNull();
  expect(await say(remember, { text: '周报只写上线的' })).toBeNull();
  const of = `session_id=${await chat(b, s)}`;
  // 他自己在页面上又改了一次
  const pressed = await b.page(s, s.userId, change, {
    item: 'M-8',
    field: 'severity',
    value: 'P0',
  });
  expect(b.refusal(pressed)).toBeNull();
  const now = await severity(b, s);
  const { items } = await did(b, s, of);
  expect(items.map((x) => x.state)).toEqual(['can', 'changed']);
  expect(items[1]!.why).toBeTruthy();
  const runs = items.map((x) => x.id);
  expect((await did(b, s, of, s.viewer)).items).toEqual([]);
  expect((await back(b, s, runs, s.viewer)).status).toBe(404);
  const after = (await back(b, s, runs)).body as DidList;
  expect(after.items.map((x) => x.state)).toEqual(['undone', 'changed']);
  expect(await severity(b, s)).toEqual(now);
  expect(await texts(b, s)).toEqual([]);
  expect((await read(b, s)).items.flatMap((x) => (x.undo ? [x.undo.done] : []))).toEqual([
    false,
    true,
  ]);
  // 又撤一次：早就撤过了，不会撤两遍
  expect(((await back(b, s, runs)).body as DidList).items.map((x) => x.state)).toEqual([
    'undone',
    'changed',
  ]);
}, 90_000);

it('改了又撤掉的，前面那次还能撤；撤掉以后别人又改成别的，就不动', async () => {
  const b = bench();
  const s = await b.demoSpace(editRule);
  const say = (a: Action, args: object) => b.talk(s, s.userId, a, args as never, HERE);
  const item = { item: 'M-8', field: 'severity' };
  const t = await b.demoSpace(change);
  const was = await severity(b, t);
  for (const value of ['P1', 'P0'])
    expect(await b.talk(t, t.userId, change, { ...item, value }, HERE)).toBeNull();
  expect(await b.talk(t, t.userId, undoOne, {}, HERE)).toBeNull();
  expect(await b.talk(t, t.userId, undoOne, {}, HERE)).toBeNull();
  expect(await severity(b, t)).toEqual(was);
  // 忘掉的也能找回来
  expect(await say(remember, { text: '早会改到十点' })).toBeNull();
  expect(await say(forget, { memory: '早会改到十点' })).toBeNull();
  expect(await say(undoOne, {})).toBeNull();
  expect(await texts(b, s)).toContain('早会改到十点');
}, 90_000);

it('撤不回的说清楚怎么补救，不去撤更早的那件；插件做的也列出来', async () => {
  const b = bench();
  const s = await b.demoSpace(stop);
  const say = (a: Action, args: object) => b.talk(s, s.userId, a, args as never, HERE);
  expect(await say(remember, { text: '周报只写上线的' })).toBeNull();
  expect(await say(stop, stop.examples[0]!.args)).toBeNull();
  expect(await say(undoOne, {})).toBe('action.one_way');
  expect(await texts(b, s)).toEqual(['周报只写上线的']);
  await b.installVisits(s);
  const plan = { id: `${VISITS}.plan`, level: 'confirm' } as unknown as Action;
  await b.talk(s, s.userId, plan, { customer: '王总' }, HERE).catch(() => null);
  const { items } = await did(b, s, `session_id=${await chat(b, s)}`);
  expect(items.map((x) => x.state)).toEqual(['no', 'no', 'can']);
  expect(items.slice(0, 2).every((x) => x.why)).toBe(true);
}, 90_000);

it('一把钥匙做的，作废以后也能按名字一起撤；别的地方做的不动', async () => {
  const b = bench();
  const s = await b.demoSpace(undoAll);
  const { key, item } = await b.newKey(s, s.userId);
  expect((await b.sdk(key, remember, { text: '早会改到十点' })).refused).toBeNull();
  expect((await b.sdk(key, addRule, { text: '回答写短一点', scope: 'user' })).refused).toBeNull();
  expect(await b.talk(s, s.userId, remember, { text: '周报只写上线的' })).toBeNull();
  expect((await did(b, s, `key_id=${item.id}`)).items.map((x) => x.state)).toEqual(['can', 'can']);
  await b.call(s, s.userId, 'DELETE', `/access-keys/${item.id}`);
  const say = (args: object) => b.talk(s, s.userId, undoAll, args as never);
  expect(await say({ key: '没有这把' })).toBe('access_key.named_not_found');
  expect(await say({ key: '示例程序' })).toBeNull();
  expect(await texts(b, s)).toEqual(['周报只写上线的', '周报每周五下午发'].sort());
  // 他说的「刚才做的」是这次对话里的，不是钥匙那边的
  expect(await say({})).toBeNull();
  expect(await texts(b, s)).toEqual(['周报每周五下午发']);
}, 90_000);
