// 操作清单的自动检查（docs/10 §14.2）：每个操作照它登记时写的例子、确认办法生成下面这些检查，新登记一个自动就有。
// 从按钮做、和 AI 说话做，改到的数据和留下的记录一样；没权限的两边都做不了，原因也一样；同一个编号只做一次。
import crypto from 'node:crypto';
import type { ActionList, TicketDetail } from '@cloudcraft/core-protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Action } from '../../src/actions/define.ts';
import { ACTIONS } from '../../src/actions/index.ts';
import { tr } from '../../src/service/i18n.ts';
import { actionBench, differences, VISITS, type ActionBench } from './action-bench.ts';

let b: ActionBench;
beforeAll(async () => {
  b = await actionBench();
}, 60_000);
afterEach(() => {
  expect(b.errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(() => b?.stop());

const args = (e: Action['examples'][number]) => e.args as Record<string, unknown>;

describe.each(ACTIONS.map((a) => [a.id, a] as const))('%s', (_id, a) => {
  it('这一级确认、这些要人自己填的内容，下面查得到', () => {
    // 做完能撤回、先确认、要人自己填：第一个这样的操作登记时，把它那几条检查一起补上（docs/10 §14.2）
    expect(a.level).toBe('direct');
    expect(a.by_person ?? []).toEqual([]);
    expect(b.waysToPress(a).length).toBeGreaterThan(0);
    // 「同一个编号、内容换了」要用第二个例子
    expect(a.examples.length).toBeGreaterThan(1);
  });

  it.each(a.examples.map((e) => [e.say, e] as const))(
    '按钮和说话改的一样：%s',
    async (_say, e) => {
      const talked = await b.demoSpace();
      const byTalk = await b.watching(talked, () => b.talk(talked, talked.userId, a, args(e)));
      expect(byTalk.refused).toBeNull();
      expect(Object.keys(byTalk.changes)).toEqual(
        expect.arrayContaining(['action_runs', 'events']),
      );
      expect(await b.runs(talked)).toMatchObject([
        {
          action: a.id,
          client_source: 'ai',
          said_via: 'pc',
          words: true,
          confirmed: false,
          logged: ['ai'],
        },
      ]);
      for (const { name, press } of b.waysToPress(a)) {
        const s = await b.demoSpace();
        const client = name === '卡上的按钮' ? 'mobile' : 'pc';
        const pressed = await b.watching(s, async () =>
          b.refusal(await press(s, s.userId, a, args(e), { client })),
        );
        expect(pressed.refused, name).toBeNull();
        expect(differences(pressed.changes, byTalk.changes), name).toEqual([]);
        expect(await b.runs(s), name).toMatchObject([
          {
            action: a.id,
            client_source: client === 'mobile' ? 'mobile_ui' : 'pc_ui',
            said_via: null,
            words: false,
            confirmed: false,
            logged: [client === 'mobile' ? 'mobile_ui' : 'pc_ui'],
          },
        ]);
      }
    },
    60_000,
  );

  const e = a.examples[0]!;
  it('找到以后用「做操作」做，和直接叫手边的工具一样；参数不对的先说清楚，不出卡', async () => {
    const [first, ...others] = b.waysToTalk(a);
    const one = await b.demoSpace();
    const direct = await b.watching(one, () => b.talk(one, one.userId, a, args(e), { as: first }));
    for (const as of others) {
      const s = await b.demoSpace();
      const found = await b.watching(s, () => b.talk(s, s.userId, a, args(e), { as }));
      expect(found.refused).toBeNull();
      expect(differences(found.changes, direct.changes)).toEqual([]);
    }
    const nothing = await b.watching(one, () =>
      b.talk(one, one.userId, a, { nope: 1 }, { as: 'found' }),
    );
    expect(nothing).toEqual({ refused: 'action.bad_args', changes: {} });
  }, 60_000);

  it('没说过的先出确认卡，点了才做；改的一样，记着是谁点的', async () => {
    const [s, plain] = [await b.demoSpace(), await b.demoSpace()];
    const asked = await b.watching(s, () =>
      b.talk(s, s.userId, a, args(e), {
        unasked: { by: 'mobile', card: async () => expect(await b.runs(s)).toEqual([]) },
      }),
    );
    expect(asked.refused).toBeNull();
    expect(await b.runs(s)).toMatchObject([
      { client_source: 'ai', said_via: 'pc', confirmed: true, confirmed_via: 'mobile' },
    ]);
    const direct = await b.watching(plain, () => b.talk(plain, plain.userId, a, args(e)));
    expect(direct.refused).toBeNull();
    // 多出来的只有「等你确认」那条通知
    const more = differences(asked.changes, direct.changes);
    expect(more.filter((x) => !/^- .*("ai_card"|"table_name":"notifications")/.test(x))).toEqual(
      [],
    );
  }, 60_000);

  it('没权限的、看不见的，按钮和说话都做不了，原因一样，数据没变', async () => {
    const s = await b.demoSpace();
    for (const who of [s.viewer, s.outsider]) {
      const talked = await b.watching(s, () => b.talk(s, who, a, args(e)));
      expect(talked).toEqual({ refused: expect.any(String), changes: {} });
      for (const as of b.waysToTalk(a))
        expect(await b.talk(s, who, a, args(e), { as }), as).toBe(talked.refused);
      for (const { name, press } of b.waysToPress(a)) {
        const body = await press(s, who, a, args(e));
        expect(b.refusal(body), name).toBe(talked.refused);
      }
      const nothing = await b.watching(s, async () => {
        for (const { press } of b.waysToPress(a)) await press(s, who, a, args(e));
        return null;
      });
      expect(nothing.changes).toEqual({});
      // 页面上按钮变灰时写的原因，就是真去做会得到的那一句
      const seen = await b.call(s, who, 'GET', `/tickets/${s.items.get(String(args(e)[a.ref]))}`);
      if (seen.status === 200)
        expect((seen.body as TicketDetail).actions.find((x) => x.id === a.id)).toEqual({
          id: a.id,
          can: false,
          why: tr(`error.${talked.refused}`),
        });
      else expect(b.refusal(seen)).toBe(talked.refused);
    }
    expect(await b.runs(s)).toEqual([]);
  }, 60_000);

  it('同一个编号送几次都只做一次，得到上次的结果；内容换了的不认', async () => {
    for (const { name, press } of b.waysToPress(a)) {
      const s = await b.demoSpace();
      const key = crypto.randomUUID();
      const both = await Promise.all([1, 2].map(() => press(s, s.userId, a, args(e), { key })));
      expect(both.map(b.refusal), name).toEqual([null, null]);
      expect(both[0]!.body, name).toEqual(both[1]!.body);
      const later = await b.watching(s, async () =>
        b.refusal(await press(s, s.userId, a, args(e), { key })),
      );
      expect(later, name).toEqual({ refused: null, changes: {} });
      expect(await b.runs(s), name).toHaveLength(1);
      const other = args(a.examples[1]!);
      expect(b.refusal(await press(s, s.userId, a, other, { key })), name).toBe(
        'action.key_reused',
      );
    }
    // AI 那边断了重跑
    for (const as of b.waysToTalk(a)) {
      const s = await b.demoSpace();
      const key = crypto.randomUUID();
      const first = await b.rerun(s, a, args(e), key, as);
      expect(first.text, as).toContain(`Done: ${a.id}`);
      const again = await b.watching(s, async () => {
        expect(await b.rerun(s, a, args(e), key, as)).toEqual(first);
        return null;
      });
      expect(again.changes, as).toEqual({});
    }
  }, 60_000);
});

it('「能做的操作」照登记的原样列出来；别的空间的人看不到', async () => {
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
  const s = await b.demoSpace();
  const first = async (text: string) => (await b.find(s, s.userId, text))[0];
  // 没装插件时没有这个功能
  expect(await b.find(s, s.userId, '约王总下周回访')).toEqual([]);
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
  expect(await b.find(s, s.userId, 'zzzz')).toEqual([]);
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
      use_when: null,
      not_for: null,
      says: [],
      who,
      level,
    })),
  );
}, 60_000);
