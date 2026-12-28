// 每个登记的操作都要过的检查（docs/10 §14.2），照它登记时写的例子、确认办法生成，新登记一个自动就有。从按钮做、和 AI 说话做、
// 别的程序用 SDK 做，改到的数据和留下的记录一样；没权限的都做不了，原因也一样；同一个编号只做一次；能撤回的真能撤回。
// 操作多，按页面分到几个测试文件里同时跑。
import crypto from 'node:crypto';
import type { TicketDetail } from '@cloudcraft/core-protocol';
import type { TurnEvent } from '@cloudcraft/sdk';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Action } from '../../src/actions/define.ts';
import { parametersOf } from '../../src/ai/action-tools.ts';
import { tr } from '../../src/service/i18n.ts';
import { actionBench, besidesCard, differences, type ActionBench } from './action-bench.ts';
import { asked } from './model.ts';
import { SECRET } from './settings-bench.ts';

let b: ActionBench;
/** 开一个演示环境给这个文件用；`bench()` 在测试里拿 */
export function useBench(): () => ActionBench {
  beforeAll(async () => {
    b = await actionBench();
  }, 60_000);
  afterEach(() => {
    expect(b.errors.splice(0).slice(0, 3)).toEqual([]);
    // 存着的密码一次都没给模型看过
    expect(asked.filter((x) => JSON.stringify(x).includes(SECRET))).toEqual([]);
  });
  afterAll(() => b?.stop());
  return () => b;
}

export const args = (e: Action['examples'][number]) => e.args as Record<string, unknown>;

const PAGE = '页面上的按钮';
/** 页面上看的那一份里有「大约什么时候轮到」，每次读都不一样 */
/** 每次都不一样的：时间，和里面带着过期时间的凭据 */
const noTime = (body: unknown) =>
  JSON.parse(
    JSON.stringify(body)
      .replace(/"\d{4}-\d\d-\d\dT[^"]*Z"/g, '"<时间>"')
      .replace(/"checked":"[^"]+"/g, '"checked":"<凭据>"'),
  ) as unknown;

/** 告诉模型的结果 */
const result = (r: { text: string }) => JSON.parse(r.text.slice(r.text.indexOf('{'))) as object;
/** 找不到的：页面给的是编号，人说的是名字，话不一样，是同一个意思 */
const sameNo = (code: string | null) => code?.replace('.named_', '.');

export const checkActions = (actions: readonly Action[]) =>
  describe.each(actions.map((a) => [a.id, a] as const))('%s', (_id, a) => {
    it('这些要人自己填的内容，下面查得到', () => {
      // 要人自己填的：例子里没有，AI 也看不到有这一项（填了以后记不记原文，看登记它的那个测试）
      const mine = a.by_person ?? [];
      const shown = Object.keys(parametersOf(a).properties);
      expect(shown.filter((k) => (mine as readonly string[]).includes(k))).toEqual([]);
      expect(a.examples.filter((x) => mine.some((k) => k in args(x)))).toEqual([]);
      expect(b.waysToPress(a).length).toBeGreaterThan(0);
      // 「同一个编号、内容换了」要用第二个例子
      expect(a.examples.length).toBeGreaterThan(1);
    });

    it.each(a.examples.map((e) => [e.say, e] as const))(
      '按钮、说话、SDK 改的一样：%s',
      async (_say, e) => {
        const talked = await b.demoSpace(a);
        const byTalk = await b.watching(talked, () =>
          b.talk(talked, talked.userId, a, b.argsOf(talked, a, e)),
        );
        expect(byTalk.refused).toBeNull();
        const logs = !b.unlogged(a);
        expect(Object.keys(byTalk.changes)).toEqual(
          expect.arrayContaining(['action_runs', ...(logs ? ['events'] : [])]),
        );
        // 不只是记了一笔：真的改了东西
        expect(Object.keys(byTalk.changes).length > 1).toBe(!b.asks(a));
        expect(await b.runs(talked)).toMatchObject([
          {
            action: a.id,
            client_source: 'ai',
            said_via: 'pc',
            words: true,
            confirmed: a.level === 'confirm',
            logged: logs ? ['ai'] : null,
          },
        ]);
        for (const { name, press } of b.waysToPress(a)) {
          const s = await b.demoSpace(a);
          if (name === PAGE && !(await b.onPage(s, a, b.argsOf(s, a, e)))) continue;
          const client = name === '卡上的按钮' ? 'mobile' : 'pc';
          const pressed = await b.watching(s, async () =>
            b.refusal(await press(s, s.userId, a, b.argsOf(s, a, e), { client })),
          );
          expect(pressed.refused, name).toBeNull();
          expect(besidesCard(differences(byTalk.changes, pressed.changes)), name).toEqual([]);
          expect(await b.runs(s), name).toMatchObject([
            {
              action: a.id,
              client_source: client === 'mobile' ? 'mobile_ui' : 'pc_ui',
              said_via: null,
              words: false,
              confirmed: false,
              logged: logs ? [client === 'mobile' ? 'mobile_ui' : 'pc_ui'] : null,
            },
          ]);
        }
        const s = await b.demoSpace(a);
        const { key } = await b.newKey(s, s.userId);
        let events: TurnEvent[] = [];
        const bySdk = await b.watching(s, async () => {
          const r = await b.sdk(key, a, b.argsOf(s, a, e));
          events = r.events;
          return r.refused;
        });
        expect(bySdk.refused).toBeNull();
        expect(differences(byTalk.changes, bySdk.changes)).toEqual([]);
        expect(await b.runs(s)).toMatchObject([
          {
            action: a.id,
            client_source: 'ai',
            said_via: 'sdk',
            key_name: '示例程序',
            words: true,
            confirmed: a.level === 'confirm',
            confirmed_via: a.level === 'confirm' ? 'sdk' : null,
            logged: logs ? ['ai'] : null,
          },
        ]);
        expect(events.at(-1)).toEqual({
          type: 'done',
          reason: null,
          actions: [{ what: expect.any(String), outcome: 'done' }],
        });
      },
      60_000,
    );

    const e = a.examples[0]!;
    it('找到以后用「做操作」做，和直接叫手边的工具一样；参数不对的先说清楚，不出卡', async () => {
      const [first, ...others] = b.waysToTalk(a);
      const one = await b.demoSpace(a);
      const direct = await b.watching(one, () =>
        b.talk(one, one.userId, a, b.argsOf(one, a, e), { as: first }),
      );
      for (const as of others) {
        const s = await b.demoSpace(a);
        const found = await b.watching(s, () => b.talk(s, s.userId, a, b.argsOf(s, a, e), { as }));
        expect(found.refused).toBeNull();
        expect(differences(found.changes, direct.changes)).toEqual([]);
      }
      const nothing = await b.watching(one, () =>
        b.talk(one, one.userId, a, { nope: 1 }, { as: 'found' }),
      );
      expect(nothing).toEqual({ refused: 'action.bad_args', changes: {} });
    }, 60_000);

    it('没说过的先出确认卡，点了才做；改的一样，记着是谁点的', async () => {
      const [s, plain] = [await b.demoSpace(a), await b.demoSpace(a)];
      const asked = await b.watching(s, () =>
        b.talk(s, s.userId, a, b.argsOf(s, a, e), {
          unasked: {
            by: 'mobile',
            card: async (said) => {
              expect(await b.runs(s)).toEqual([]);
              expect(said).toEqual(await b.cardFor(s, a, b.argsOf(s, a, e)));
            },
          },
        }),
      );
      expect(asked.refused).toBeNull();
      expect(await b.runs(s)).toMatchObject([
        { client_source: 'ai', said_via: 'pc', confirmed: true, confirmed_via: 'mobile' },
      ]);
      const direct = await b.watching(plain, () =>
        b.talk(plain, plain.userId, a, b.argsOf(plain, a, e)),
      );
      expect(direct.refused).toBeNull();
      expect(besidesCard(differences(asked.changes, direct.changes))).toEqual([]);
    }, 60_000);

    if (a.level === 'confirm')
      it('AI 不能自己确认：没有人点过的卡，或者点过以后内容变了，都不做', async () => {
        const s = await b.demoSpace(a);
        const card = await b.cardFor(s, a, b.argsOf(s, a, e));
        for (const as of b.waysToTalk(a))
          for (const [given, no] of [
            [null, 'action.not_confirmed'],
            [{ ...card, text: `${card.text}！` }, 'action.card_changed'],
          ] as const) {
            const outcome = await b.watching(s, async () => {
              const r = await b.rerun(s, a, b.argsOf(s, a, e), crypto.randomUUID(), as, given);
              return /^Not done: ([a-z0-9_.]+)\./.exec(r.text)?.[1] ?? r.text;
            });
            expect(outcome).toEqual({ refused: no, changes: {} });
          }
      }, 60_000);

    it('管理员打开「AI 只能看、不能改」：说话做不了，点按钮照常；等确认的时候打开的，点了也不做', async () => {
      const s = await b.demoSpace(a);
      const late = await b.watching(s, () =>
        b.talk(s, s.userId, a, b.argsOf(s, a, e), {
          unasked: { by: 'pc', card: () => b.lookOnly(s, true) },
        }),
      );
      expect(late.refused).toBe('ai.read_only');
      for (const as of b.waysToTalk(a))
        expect(await b.talk(s, s.userId, a, b.argsOf(s, a, e), { as }), as).toBe('ai.read_only');
      expect(await b.runs(s)).toEqual([]);
      const { press } = b.waysToPress(a)[0]!;
      const held = b.held(a);
      expect(b.refusal(await press(s, s.userId, a, b.argsOf(s, a, e)))).toBe(
        held ? 'ai.read_only' : null,
      );
      expect(await b.runs(s)).toHaveLength(held ? 0 : 1);
    }, 60_000);

    if (a.level === 'undoable')
      it.each(a.examples.map((x) => [x.say, x] as const))(
        '做完能撤回，改的东西和原来一样；别人撤不了，撤过的不能再撤：%s',
        async (_say, x) => {
          const s = await b.demoSpace(a);
          const was = await b.nowOf(s, a);
          expect(await b.talk(s, s.userId, a, b.argsOf(s, a, x))).toBeNull();
          const [run] = await b.runs(s);
          expect(await b.nowOf(s, a)).not.toEqual(was);
          expect(await b.undo(s, s.viewer, run!.id)).toBe('action.run_not_found');
          await b.lookOnly(s, true);
          expect(await b.undo(s, s.userId, run!.id, 'ai')).toBe('ai.read_only');
          expect(await b.undo(s, s.userId, run!.id)).toBeNull();
          expect(await b.nowOf(s, a)).toEqual(was);
          expect(await b.undo(s, s.userId, run!.id)).toBe('action.undone');
        },
        60_000,
      );
    else
      it('没说能撤回的，撤不了', () => {
        expect(a.undo).toBeUndefined();
      });

    it('没权限的、看不见的，按钮、说话、SDK 都做不了，原因一样，数据没变', async () => {
      const s = await b.demoSpace(a);
      for (const who of b.anyone(a) ? [s.outsider] : [s.viewer, s.outsider]) {
        const talked = await b.watching(s, () => b.talk(s, who, a, b.argsOf(s, a, e)));
        expect(talked).toEqual({ refused: expect.any(String), changes: {} });
        for (const as of b.waysToTalk(a))
          expect(await b.talk(s, who, a, b.argsOf(s, a, e), { as }), as).toBe(talked.refused);
        for (const { name, press } of b.waysToPress(a)) {
          const body = await press(s, who, a, b.argsOf(s, a, e));
          expect(sameNo(b.refusal(body)), name).toBe(sameNo(talked.refused));
        }
        const { key } = await b.newKey(s, who);
        const nothing = await b.watching(s, async () => {
          expect((await b.sdk(key, a, b.argsOf(s, a, e))).refused).toBe(talked.refused);
          for (const { press } of b.waysToPress(a)) await press(s, who, a, b.argsOf(s, a, e));
          return null;
        });
        expect(nothing.changes).toEqual({});
        if (a.on.type !== 'ticket') continue;
        // 页面上按钮变灰时写的原因，就是真去做会得到的那一句
        const seen = await b.call(
          s,
          who,
          'GET',
          `/tickets/${s.items.get(String(args(e)[a.ref!]))}`,
        );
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
        const s = await b.demoSpace(a);
        const key = crypto.randomUUID();
        const both = await Promise.all(
          [1, 2].map(() => press(s, s.userId, a, b.argsOf(s, a, e), { key })),
        );
        expect(both.map(b.refusal), name).toEqual([null, null]);
        expect(noTime(both[0]!.body), name).toEqual(noTime(both[1]!.body));
        const later = await b.watching(s, async () =>
          b.refusal(await press(s, s.userId, a, b.argsOf(s, a, e), { key })),
        );
        expect(later, name).toEqual({ refused: null, changes: {} });
        expect(await b.runs(s), name).toHaveLength(1);
        const other = b.argsOf(s, a, a.examples[1]!);
        if (JSON.stringify(other) !== JSON.stringify(b.argsOf(s, a, e)))
          expect(b.refusal(await press(s, s.userId, a, other, { key })), name).toBe(
            'action.key_reused',
          );
      }
      // AI 那边断了重跑
      for (const as of b.waysToTalk(a)) {
        const s = await b.demoSpace(a);
        const key = crypto.randomUUID();
        const card = a.level === 'confirm' ? await b.cardFor(s, a, b.argsOf(s, a, e)) : null;
        const first = await b.rerun(s, a, b.argsOf(s, a, e), key, as, card);
        expect(first.text, as).toContain(`Done: ${a.id}`);
        const again = await b.watching(s, async () => {
          expect(result(await b.rerun(s, a, b.argsOf(s, a, e), key, as, card))).toEqual(
            result(first),
          );
          return null;
        });
        expect(again.changes, as).toEqual({});
      }
    }, 60_000);
  });
