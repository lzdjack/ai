// 清单本身：列得全、找得到；还有「发测试」和撤回才有的几条。每个操作都有的在 action-checks.ts，按页面分到几个文件里。
import type { ActionList } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { ACTIONS } from '../../src/actions/index.ts';
import { change } from '../../src/actions/item/triage.ts';
import { toTest } from '../../src/actions/release/to-test.ts';
import { VISITS, VISITS_MANIFEST } from './action-bench.ts';
import { args, useBench } from './action-checks.ts';

const bench = useBench();

/** 什么时候用、不管什么、人会怎么说：和自带的一样，用插件自己写的 */
const declared = (name: string) => {
  const c = VISITS_MANIFEST.contributes!.capabilities!.find((x) => x.name === name)!;
  return { use_when: c.use_when, not_for: c.not_for, says: c.examples!.map((x) => x.say) };
};

it('发测试：点确认之前情况变了，再查一遍，不发；点两下只发一次', async () => {
  const b = bench();
  const s = await b.demoSpace(toTest);
  const [first, other] = toTest.examples.map(args) as [
    Record<string, unknown>,
    Record<string, unknown>,
  ];
  const flows = async () =>
    (
      await b.su.query(
        "select 1 from flow_instances where workspace_id = $1 and kind = 'delivery'",
        [s.workspaceId],
      )
    ).rowCount;
  // 卡还在等的时候，别人把这一轮打回了
  const back = () =>
    b.su.query("update tickets set status = 'in_review' where id = $1", [
      s.items.get(String(first.item)),
    ]);
  expect(await b.talk(s, s.userId, toTest, first, { unasked: { by: 'pc', card: back } })).toBe(
    'delivery.not_approved',
  );
  expect(await flows()).toBe(0);
  // 环境改了名：和卡上写的不一样了
  const rename = () =>
    b.su.query(
      "update environments set name = '新测试' where workspace_id = $1 and env_code = 'test'",
      [s.workspaceId],
    );
  expect(await b.talk(s, s.userId, toTest, other, { unasked: { by: 'pc', card: rename } })).toBe(
    'action.card_changed',
  );
  expect(await flows()).toBe(0);
  expect(await b.talk(s, s.userId, toTest, other)).toBeNull();
  expect(await flows()).toBe(1);
  // 已经在发了，再说一次不会再发
  expect(await b.talk(s, s.userId, toTest, other)).toBe('delivery.already_running');
  // 找不到、分不清的说出有哪些，不猜
  for (const [more, no] of [
    [{ environment: '灰度' }, 'delivery.environment_not_found'],
    [{ tester: '李四' }, 'delivery.tester_not_found'],
  ] as const)
    expect(await b.talk(s, s.userId, toTest, { item: 'M-3', ...more })).toBe(no);
}, 60_000);

it('撤回：同一项后来又改过，撤前一次就不动；撤后一次照旧能撤', async () => {
  const b = bench();
  const s = await b.demoSpace(change);
  const sev = async (value: string) =>
    expect(await b.talk(s, s.userId, change, { item: 'M-8', field: 'severity', value })).toBeNull();
  await sev('P1');
  await sev('P0');
  const [first, second] = (await b.runs(s)).map((r) => r.id) as [string, string];
  const now = await b.nowOf(s, change);
  expect(await b.undo(s, s.userId, first)).toBe('action.changed_since');
  expect(await b.nowOf(s, change)).toEqual(now);
  expect(await b.undo(s, s.userId, second)).toBeNull();
  expect(await b.nowOf(s, change)).not.toEqual(now);
}, 60_000);

it('「能做的操作」照登记的原样列出来；别的空间的人看不到', async () => {
  const b = bench();
  const [s, other] = [await b.demoSpace(), await b.demoSpace()];
  const { body } = await b.call(s, s.viewer, 'GET', '/actions');
  expect((body as ActionList).items).toMatchObject(
    ACTIONS.map((a) => ({
      id: a.id,
      description: a.description,
      use_when: a.use_when,
      not_for: a.not_for,
      says: a.examples.map((e) => e.say),
      level: a.level,
    })),
  );
  expect((await b.call(s, other.userId, 'GET', '/actions')).status).toBeGreaterThanOrEqual(403);
});

it('说中文一句话，自带的操作和插件的功能都找得到；不能用的找不到；插件的也列进「能做的操作」', async () => {
  const b = bench();
  const s = await b.demoSpace();
  const first = async (text: string) => (await b.find(s, s.userId, text))[0];
  // 没装插件时没有这个功能
  expect((await b.find(s, s.userId, '约王总下周回访')).filter((x) => x.startsWith(VISITS))).toEqual(
    [],
  );
  await b.installVisits(s);
  for (const [text, id] of [
    ['这张单没修好，退回去再修一遍', 'item.send_back'],
    ['M-31 我看了不满意，打回', 'item.send_back'],
    ['把王总的回访时间改到下周三', `${VISITS}.move`],
    ['看看这周有哪些回访', `${VISITS}.list`],
    ['给王总新约一次回访', `${VISITS}.plan`],
    ['send it back', 'item.send_back'],
  ] as const)
    expect(await first(text), text).toBe(id);
  // 例子里有 z 开头的账号，字母会沾上边，用一个哪里都没有的字
  expect(await b.find(s, s.userId, '囍囍囍囍')).toEqual([]);
  // 只能看的人找不到要改回访的那两个；看不见项目的人一个插件功能都没有
  const visits = async (who: string) =>
    (await b.find(s, who, '回访')).filter((x) => x.startsWith(VISITS));
  expect(await visits(s.viewer)).toEqual([`${VISITS}.list`]);
  expect(await visits(s.outsider)).toEqual([]);

  const { items } = (await b.call(s, s.viewer, 'GET', '/actions')).body as ActionList;
  expect(items.slice(ACTIONS.length)).toMatchObject(
    (
      [
        ['list', '查回访', '看得见项目的人', 'direct'],
        ['plan', '约回访', '客户回访 · 改回访', 'confirm'],
        ['move', '改回访时间', '客户回访 · 改回访', 'confirm'],
      ] as const
    ).map(([name, title, who, level]) => ({
      id: `${VISITS}.${name}`,
      title,
      page: { key: `plugin:${VISITS}`, title: '客户回访' },
      plugin: { id: VISITS, name: '客户回访' },
      ...declared(name),
      who,
      level,
    })),
  );
}, 60_000);
