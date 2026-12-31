// 要求（docs/10 §6.2、06 §16.2 D12）：每次回答都照着做的话，只收本人的原话。
import { AI_CONSTRAINT_SCOPES, type AiConstraint } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { keeping } from '../../repo/own-repo.ts';
import {
  addConstraint,
  deleteConstraint,
  ruleWords,
  updateConstraint,
  wordsAt,
} from '../../service/ai-colleague-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { prefsOf } from '../../service/notify-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { changes, row, said, type Change } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { undoOwn } from '../undo.ts';
import { closed, mine, RULE } from './targets.ts';

const Scope = Type.Enum([...AI_CONSTRAINT_SCOPES], {
  description: 'user 是所有对话都照做，session 只在这个话题里',
});
const Until = Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
  description: '到什么时候为止，带时区的完整时间；null 是一直有效',
});
const Which = said('哪一条要求，用它里面的几个字');

const scopeText = (s: AiConstraint['scope']) => tr(`aic.rule.scope.${s}`);
/** 有效期按本人的时区写 */
async function untilText(tx: Tx, userId: string, at: Date | null) {
  if (!at) return tr('ai.card.until.always');
  const { timezone } = await prefsOf(tx, userId);
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(at);
}
const dateOf = (at: string | null | undefined) =>
  at === undefined ? undefined : at === null ? null : new Date(at);
const mustBeLater = (at: string | null | undefined) => {
  if (at && !(new Date(at) > new Date())) throw new ApiFailure(422, 'constraint.past');
};

export const addRule = defineAction({
  ...mine,
  id: 'colleague.add_rule',
  description:
    '加一条要求，以后每次回答都照着做。只收他这一回合亲口说的话：text 是其中一段，一个字都不能改；不写就是整句。',
  use_when: '人说以后回答都要怎样、不要怎样，是对你怎么做事的要求。',
  not_for: '记一件事实（用 remember）；代码、团队、单子该去哪（用 teach）；改「给 AI 的说明」。',
  examples: [
    {
      say: '以后都用表格列单子，记成一条要求',
      args: { text: '以后都用表格列单子', scope: 'user' },
    },
    {
      say: '在这个话题里先别碰数据库，定成要求',
      args: { text: '先别碰数据库', scope: 'session' },
    },
  ],
  input: Type.Object(
    {
      text: Type.Optional(
        Type.String({ minLength: 1, maxLength: 2000, description: '他原话里的那一段，照抄' }),
      ),
      scope: Scope,
      expires_at: Type.Optional(Until),
      session_id: Type.Optional(Type.String({ format: 'uuid' })),
      entry_id: Type.Optional(Type.Integer({ minimum: 1 })),
    },
    closed,
  ),
  page_only: ['session_id', 'entry_id'],
  level: 'undoable',
  no_rev: 'new',
  on: SPACE,
  ref: null,
  check: (_tx, _userId, _w, a) =>
    refusalFrom(async () => {
      if (a?.text) ruleWords(a.text, a.text);
      mustBeLater(a?.expires_at);
    }),
  // 页面上点的是哪句话，回到对话记录里核对
  repeat: 'safe',
  prepare: async ({ db }, who, _w, { session_id: at, entry_id: entry }) =>
    at && entry
      ? ((await wordsAt(db, { userId: who.userId, workspaceId: who.ws }, at, entry)) ?? '')
      : null,
  async run(tx, ctx, userId, _w, a, { prepared, spoken }) {
    const from =
      prepared === null
        ? { said: spoken?.said, sessionId: spoken?.sessionId, entryId: spoken?.entryId }
        : { said: prepared, sessionId: a.session_id, entryId: a.entry_id };
    const text = ruleWords(from.said, a.text);
    if (!from.sessionId || !from.entryId) throw new ApiFailure(422, 'ai.not_your_words');
    const { sessionId, entryId } = from;
    const id = await keeping(tx, ctx, userId, 'constraints', () =>
      addConstraint(
        tx,
        { userId, workspaceId: ctx.workspaceId },
        { text, scope: a.scope, sessionId, entryId, expiresAt: dateOf(a.expires_at) ?? null },
      ),
    );
    return { rule_id: id };
  },
  undo: undoOwn,
  card: async (tx, userId, _w, a) => ({
    text: tr('ai.card.add_rule'),
    fields: [
      row('text', a.text ?? tr('ai.card.whole_words')),
      row('scope', scopeText(a.scope)),
      row('until', await untilText(tx, userId, dateOf(a.expires_at) ?? null)),
    ],
  }),
});

export const editRule = defineAction({
  ...mine,
  id: 'colleague.edit_rule',
  description:
    '改一条要求在哪里算数、管到什么时候。只改说到的那几项；原话改不了，要换就删了重新加。',
  use_when: '人说某条要求改成所有对话都算、只在这个话题算，或者只管到哪天。',
  not_for: '改要求的内容；加一条新要求；改记忆。',
  examples: [
    {
      say: '「用表格列单子」那条只在原来的话题里算',
      args: { rule: '用表格列单子', scope: 'session' },
    },
    {
      say: '「回答写短一点」管到 2099 年元旦就行',
      args: { rule: '回答写短一点', expires_at: '2099-01-01T00:00:00+08:00' },
    },
  ],
  input: Type.Object(
    { rule: Which, scope: Type.Optional(Scope), expires_at: Type.Optional(Until) },
    { ...closed, minProperties: 2 },
  ),
  level: 'undoable',
  no_rev: 'own',
  on: RULE,
  ref: 'rule',
  check: (_tx, _userId, _c, a) => refusalFrom(async () => mustBeLater(a?.expires_at)),
  async run(tx, ctx, userId, c, a) {
    await keeping(tx, ctx, userId, 'constraints', () =>
      updateConstraint(tx, c, { scope: a.scope, expiresAt: dateOf(a.expires_at) }),
    );
    return {};
  },
  undo: undoOwn,
  async card(tx, userId, c, a) {
    const until = dateOf(a.expires_at);
    const now = c.scope as AiConstraint['scope'];
    const list: Change[] = [
      ...(a.scope && a.scope !== now
        ? [[tr('ai.card.f.scope'), scopeText(now), scopeText(a.scope)] satisfies Change]
        : []),
      ...(until === undefined
        ? []
        : [
            [
              tr('ai.card.f.until'),
              await untilText(tx, userId, c.expiresAt),
              await untilText(tx, userId, until),
            ] satisfies Change,
          ]),
    ];
    return { text: tr('ai.card.edit_rule', { text: c.text }), fields: changes(list) };
  },
});

export const deleteRule = defineAction({
  ...mine,
  id: 'colleague.delete_rule',
  fix: 'again',
  description: '删掉一条要求，之后的回答不再照它做。',
  use_when: '人说某条要求不要了、不用再照着做。',
  not_for: '只停一阵子（改管到什么时候）；忘掉一条记忆；删全队的经验。',
  examples: [
    { say: '「用表格列单子」那条要求不要了', args: { rule: '用表格列单子' } },
    { say: '把「回答写短一点」这条要求删掉', args: { rule: '回答写短一点' } },
  ],
  input: Type.Object({ rule: Which }, closed),
  level: 'confirm',
  on: RULE,
  ref: 'rule',
  check: async () => null,
  async run(tx, _ctx, _userId, c) {
    await deleteConstraint(tx, c);
    return {};
  },
  card: async (tx, userId, c) => ({
    text: tr('ai.card.delete_rule', { text: c.text }),
    fields: [
      row('scope', scopeText(c.scope as AiConstraint['scope'])),
      row('until', await untilText(tx, userId, c.expiresAt)),
    ],
  }),
});
