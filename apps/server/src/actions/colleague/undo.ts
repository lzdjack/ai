// 撤回和一起撤回（docs/10 §4.6、§6.8）：说一句「撤回」、点结果后面的按钮、从「做过的事」里一起撤，走的都是这里。
import type { DidItem } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { ActorCtx, Tx } from '../../db/client.ts';
import {
  outsideOf,
  ownWords,
  runsOf,
  type DoneRun,
  type RunsOf,
} from '../../repo/action-run-repo.ts';
import { keyNamed } from '../../service/access-key-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr, type Locale } from '../../service/i18n.ts';
import { namedIn } from '../../service/named.ts';
import { defineAction, refusalFrom, type Action } from '../define.ts';
import { said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { rehearse, stateOf, takeBackAll, type TakenBack } from '../undo.ts';
import { closed, mine } from './targets.ts';

/** 一次最多看这么多件，后做的在前 */
const LIMIT = 100;
const ONE = 'colleague.undo';
const ALL = 'colleague.undo_all';
/** 撤回自己不算做过的事 */
const BACK = [ONE, ALL, 'item.undo'];

const chat = Type.Optional(Type.String({ format: 'uuid' }));
const words = (locale?: Locale) => ({
  title: (a: string) => tr(`action.${a}.title`, undefined, locale),
  done: (r: DoneRun) => tr(`action.${r.action}.done`, r.result as never, locale),
});

/** 总清单引用这里，这里不能反过来引用它，所以从外面传进来 */
export function undoDone(list: readonly Action[]) {
  const byId = new Map(list.map((a) => [a.id, a]));
  /** 没改掉什么的（检查、标成看过）不列 */
  const counts = (r: DoneRun) => byId.get(r.action)?.fix !== 'none';

  const runs = async (tx: Tx, userId: string, of: RunsOf) =>
    (await runsOf(tx, userId, of, BACK, LIMIT + 1)).filter(counts);

  /** 这几件各写成一条；`back` 是撤得怎么样，早就撤过的不在里面 */
  async function views(
    tx: Tx,
    userId: string,
    all: readonly DoneRun[],
    back: readonly TakenBack[],
    locale?: Locale,
  ): Promise<DidItem[]> {
    const own = await ownWords(
      tx,
      userId,
      all.map((r) => r.id),
    );
    const w = words(locale);
    return all.map((r) => {
      const x = back.find((b) => b.run.id === r.id);
      const state = !x ? 'undone' : stateOf(x.no);
      const fix = byId.get(r.action)?.fix;
      const why =
        state === 'changed' || (state === 'no' && !fix)
          ? tr(`error.${x!.no!.code}`, x!.no!.data as never, locale)
          : state === 'no'
            ? tr(`action.fix.${fix}`, undefined, locale)
            : null;
      return {
        id: r.id,
        title: w.title(r.action),
        text: own.get(r.id) ?? w.done(r),
        at: r.createdAt.toISOString(),
        state,
        why,
      };
    });
  }

  const ctxOf = (ws: string, userId: string): ActorCtx => ({
    workspaceId: ws,
    actorUserId: userId,
    clientSource: 'pc_ui',
    requestId: crypto.randomUUID(),
  });

  /** 做过的事，每件现在能不能撤：真的撤一遍看看，再退回去 */
  async function didOf(tx: Tx, ws: string, userId: string, of: RunsOf, locale?: Locale) {
    const found = await runsOf(tx, userId, of, BACK, LIMIT + 1);
    const all = found.slice(0, LIMIT).filter(counts);
    const back = await rehearse(tx, (sp) =>
      takeBackAll(
        sp,
        ctxOf(ws, userId),
        byId,
        all.filter((r) => !r.undone),
        'pc_ui',
      ),
    );
    const outside = (await outsideOf(tx, userId, of, LIMIT)).map((x): DidItem => ({
      id: x.id,
      title: x.text,
      text: '',
      at: x.at!.toISOString(),
      state: 'no',
      why: tr('action.fix.outside', undefined, locale),
    }));
    return {
      items: [...(await views(tx, userId, all, back, locale)), ...outside].sort((a, b) =>
        b.at.localeCompare(a.at),
      ),
      has_more: found.length > LIMIT,
    };
  }

  /** 说的是哪一件；没说就是最近的那件。最近的那件撤不回，就说撤不回，不去撤更早的 */
  async function one(tx: Tx, userId: string, a: { what?: string; chat?: string }) {
    if (!a.chat) throw new ApiFailure(409, 'action.nothing_done');
    const left = (await runs(tx, userId, { sessionId: a.chat })).filter((r) => !r.undone);
    if (!left.length) throw new ApiFailure(409, 'action.nothing_done');
    const own = await ownWords(
      tx,
      userId,
      left.map((r) => r.id),
    );
    const w = words();
    const run = a.what
      ? namedIn(
          left.map((r) => ({
            id: r.id,
            name: [w.title(r.action), own.get(r.id) ?? w.done(r)].join(' · '),
            r,
          })),
          a.what,
          'action.done',
        ).r
      : left[0]!;
    const act = byId.get(run.action);
    if (!act?.undo)
      throw new ApiFailure(409, 'action.one_way', {
        what: w.title(run.action),
        fix: act?.fix ? tr(`action.fix.${act.fix}`) : '',
      });
    return run;
  }

  const undoOne = defineAction({
    ...mine,
    id: ONE,
    fix: 'again',
    description: '撤回这次对话里刚替他做的一件事，改回做之前的样子。后来又被改过的不动。',
    use_when:
      '人说撤回、刚才那个不算、改回去，没说是哪张单，或者说的是设置、记忆、要求、定时这些。',
    not_for:
      '好几件一起撤；说了单号的（撤回刚才的改动）；很久以前的、别人做的（恢复操作记录里的一条）。',
    examples: [
      { say: '撤回', args: {} },
      { say: '刚才记住的「周报只写上线的」不算', args: { what: '周报只写上线的' } },
    ],
    input: Type.Object(
      { what: Type.Optional(said('哪一件，用里面的几个字；不写就是最近的一件')), chat },
      closed,
    ),
    page_only: ['chat'],
    chat: 'chat',
    level: 'direct',
    on: SPACE,
    ref: null,
    check: (tx, userId, _w, a) => refusalFrom(async () => a && one(tx, userId, a)),
    async run(tx, ctx, userId, _w, a) {
      const run = await one(tx, userId, a);
      const [x] = await takeBackAll(tx, ctx, byId, [run], ctx.clientSource);
      if (x!.no) throw x!.no;
      return { what: words().title(run.action), undid: [run.id] };
    },
    card: async (tx, userId, _w, a) => {
      const run = await one(tx, userId, a);
      return { text: tr('ai.card.undo', { what: words().title(run.action) }), fields: [] };
    },
  });

  /** 一起撤的是哪些 */
  async function which(
    tx: Tx,
    userId: string,
    a: { key?: string; chat?: string; runs?: string[] },
  ): Promise<{ of: RunsOf; key: string | null }> {
    if (a.runs) return { of: { ids: a.runs }, key: null };
    if (a.key) {
      const k = await keyNamed(tx, userId, a.key);
      return { of: { keyId: k.id }, key: k.name };
    }
    if (!a.chat) throw new ApiFailure(409, 'action.nothing_done');
    return { of: { sessionId: a.chat }, key: null };
  }

  const undoAll = defineAction({
    ...mine,
    id: ALL,
    fix: 'again',
    description:
      '把这次对话里做的，或者一把登录钥匙做的，一起撤回。先给他看清单：哪些能撤、哪些后来又改过、哪些撤不回和怎么补救。后来改过的不动。',
    use_when: '人说刚才做的全都撤回、那把钥匙做的都不要了。',
    not_for: '只撤一件；作废钥匙（在「我的账号」里点）；别人做的。',
    examples: [
      { say: '刚才做的全都撤回', args: {} },
      { say: '「值班脚本」那把钥匙做的都撤回', args: { key: '值班脚本' } },
    ],
    input: Type.Object(
      {
        key: Type.Optional(said('哪把登录钥匙，用它的名字；不写就是这次对话里做的')),
        chat,
        runs: Type.Optional(
          Type.Array(Type.String({ format: 'uuid' }), { minItems: 1, maxItems: LIMIT }),
        ),
      },
      closed,
    ),
    page_only: ['chat', 'runs'],
    chat: 'chat',
    level: 'confirm',
    on: SPACE,
    ref: null,
    check: (tx, userId, w, a) =>
      refusalFrom(async () => {
        if (!a) return;
        const { of } = await which(tx, userId, a);
        if ('ids' in of) return;
        const { items } = await didOf(tx, w.id, userId, of);
        if (!items.some((x) => x.state === 'can')) throw new ApiFailure(409, 'action.none_left');
      }),
    async run(tx, ctx, userId, _w, a) {
      const { of } = await which(tx, userId, a);
      const all = (await runs(tx, userId, of)).slice(0, LIMIT);
      if ('ids' in of && all.length !== of.ids.length)
        throw new ApiFailure(404, 'action.run_not_found');
      // 点名要撤的那几件里早就撤过的也说一声
      const todo = 'ids' in of ? all : all.filter((r) => !r.undone);
      const back = await takeBackAll(tx, ctx, byId, todo, ctx.clientSource);
      const w = words();
      return {
        count: back.filter((x) => !x.no).length,
        undid: back.filter((x) => !x.no).map((x) => x.run.id),
        left: back
          .filter((x) => x.no)
          .map((x) => ({
            what: w.title(x.run.action),
            why: tr(`error.${x.no!.code}`, x.no!.data as never),
            code: x.no!.code,
          })),
      };
    },
    async card(tx, userId, w, a) {
      const { of, key } = await which(tx, userId, a);
      const { items } = await didOf(tx, w.id, userId, of);
      const rows = (state: DidItem['state']) =>
        items
          .filter((x) => x.state === state)
          .map((x) => [x.title, x.text, x.why].filter(Boolean).join(' · '))
          .join('\n');
      return {
        text: key ? tr('ai.card.undo_key', { key }) : tr('ai.card.undo_chat'),
        fields: (['can', 'changed', 'no'] as const).flatMap((s) => {
          const value = rows(s);
          return value ? [{ label: tr(`ai.card.f.undo_${s}`), value }] : [];
        }),
      };
    },
  });

  return { undoOne, undoAll, didOf };
}
