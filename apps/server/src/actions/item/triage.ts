// 分诊：重新分诊、采纳、改一项、换项目。做事的代码在 service/triage-service.ts。
import {
  ChangeTriageFieldRequest,
  TRIAGE_FIELD_KEYS,
  TRIAGE_NOTE_MAX,
  type TriageFieldKey,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { ActorCtx, Tx } from '../../db/client.ts';
import { tr } from '../../service/i18n.ts';
import { TRIAGE_SEVERITIES } from '../../service/triage-check.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import {
  adoptable,
  adoptableKeys,
  adoptIn,
  changeable,
  changeIn,
  fieldName,
  fieldNow,
  fieldValue,
  retriable,
  retriageIn,
  undoFieldIn,
  type FieldChanged,
} from '../../service/triage-service.ts';
import { defineAction, refusalFrom, type ActionRun } from '../define.ts';
import { field, itemCard, ItemRef, TICKET, type Ticket } from './ticket.ts';

/** 页面上看的是哪一次分诊；没说就是最新的一次 */
const result_id = Type.Optional(Type.String({ format: 'uuid' }));
const FIELD_NAMES = 'kind 类型；severity 严重程度；assignee 负责人；labels 标签';

/** 做完说的话和撤回都看它：哪一项，从什么改成什么 */
async function told(tx: Tx, t: Ticket, c: FieldChanged) {
  return {
    item: ticketNo(t),
    field: c.field,
    field_name: tr(`triage.field.${c.field}`),
    to: await fieldName(tx, c.field, c.to),
    result_id: c.resultId,
    decision_id: c.decisionId,
  };
}
const back = async (tx: Tx, ctx: ActorCtx, { targetId, result: r }: ActionRun) => {
  await undoFieldIn(
    tx,
    ctx,
    ctx.actorUserId!,
    await TICKET.find(tx, targetId, true),
    r.field as TriageFieldKey,
    r.result_id as string,
    r.decision_id as string,
  );
};
/** 卡上写改之前和改之后 */
const fromTo = async (tx: Tx, t: Ticket, key: TriageFieldKey, to: unknown) => [
  field('what', tr(`triage.field.${key}`)),
  field('now', (await fieldName(tx, key, await fieldNow(tx, t, key))) || tr('ai.card.empty')),
  field('after', (await fieldName(tx, key, to)) || tr('ai.card.empty')),
];

export const retriage = defineAction({
  id: 'item.retriage',
  edits_item: true,
  fix: 'ticket',
  page: 'tickets',
  description: '让 AI 同事重新看这张单，再给一遍项目、类型、严重程度、负责人的建议。',
  use_when: '人说分诊不对、重新分一下。',
  not_for: '人已经说了要改成什么；重新修这张单。',
  examples: [
    { say: 'M-8 重新分诊', args: { item: 'M-8' } },
    {
      say: 'M-12 再分一次，其实是登录页的问题',
      args: { item: 'M-12', note: '其实是登录页的问题' },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      note: Type.Optional(
        Type.String({ maxLength: TRIAGE_NOTE_MAX, description: '人补充的说明；没说就不写' }),
      ),
    },
    { additionalProperties: false },
  ),
  level: 'direct',
  permission: 'core:tickets:triage',
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t) => refusalFrom(() => retriable(tx, userId, t)),
  async run(tx, ctx, userId, t, a) {
    await retriageIn(tx, ctx, userId, t, { note: a.note });
    return { item: ticketNo(t) };
  },
  card: async (_tx, _userId, t, a) =>
    itemCard('item.retriage', t, a.note ? [field('instruction', a.note)] : []),
});

export const adopt = defineAction({
  id: 'item.adopt',
  edits_item: true,
  page: 'tickets',
  description: '采纳 AI 同事分诊给的一项建议，写到工单上。',
  use_when: '分诊给了建议还没写上，人说按建议来、就这样。',
  not_for: '人说了别的值。',
  examples: [
    { say: 'M-8 的负责人就按分诊建议的来', args: { item: 'M-8', field: 'assignee' } },
    { say: 'M-12 严重程度采纳', args: { item: 'M-12', field: 'severity' } },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      field: Type.Enum([...TRIAGE_FIELD_KEYS], {
        description: `采纳哪一项：project 项目；${FIELD_NAMES}`,
      }),
      result_id,
    },
    { additionalProperties: false },
  ),
  page_only: ['result_id'],
  level: 'undoable',
  no_rev: 'checked',
  permission: 'core:tickets:assign',
  on: TICKET,
  ref: 'item',
  check: async (tx, userId, t, a) => {
    if (a) return refusalFrom(() => adoptable(tx, userId, t, a.field, a.result_id));
    let left: unknown[] = [];
    const no = await refusalFrom(async () => (left = await adoptableKeys(tx, userId, t)));
    return no ?? (left.length ? null : { status: 409, code: 'triage.already_decided' });
  },
  run: async (tx, ctx, userId, t, a) =>
    told(tx, t, await adoptIn(tx, ctx, userId, t, a.field, a.result_id)),
  undo: back,
  async card(tx, userId, t, a) {
    const { value } = await adoptable(tx, userId, t, a.field, a.result_id);
    return itemCard('item.adopt', t, await fromTo(tx, t, a.field, value));
  },
});

export const change = defineAction({
  id: 'item.change',
  edits_item: true,
  page: 'tickets',
  description: '改工单的类型、严重程度、负责人或标签。',
  use_when: '人说要把其中一项改成什么。',
  not_for: '换到别的项目；本人要接手自己改代码；改标题和描述。',
  examples: [
    { say: 'M-8 改成 P1', args: { item: 'M-8', field: 'severity', value: 'P1' } },
    { say: 'M-12 交给王敏修', args: { item: 'M-12', field: 'assignee', value: '王敏' } },
    { say: 'M-3 其实是个需求', args: { item: 'M-3', field: 'kind', value: '需求' } },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      field: Type.Enum(['kind', 'severity', 'assignee', 'labels'] as const, {
        description: FIELD_NAMES,
      }),
      value: {
        ...ChangeTriageFieldRequest.properties.value,
        description: `改成什么。类型：人说的名字，例如「Bug」「需求」；严重程度：${TRIAGE_SEVERITIES.join('、')}；负责人：人说的名字，说自己就写「我」；标签：写成数组，只能用工作空间里有的`,
      },
      result_id,
    },
    { additionalProperties: false },
  ),
  page_only: ['result_id'],
  level: 'undoable',
  no_rev: 'checked',
  permission: 'core:tickets:assign',
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) =>
    refusalFrom(async () => {
      await changeable(tx, userId, t, a?.field ?? null, a?.result_id);
      if (a) await fieldValue(tx, userId, t, a.field, a.value);
    }),
  async run(tx, ctx, userId, t, a) {
    const value = await fieldValue(tx, userId, t, a.field, a.value);
    return told(tx, t, await changeIn(tx, ctx, userId, t, a.field, value, a.result_id));
  },
  undo: back,
  card: async (tx, userId, t, a) =>
    itemCard(
      'item.change',
      t,
      await fromTo(tx, t, a.field, await fieldValue(tx, userId, t, a.field, a.value)),
    ),
});

export const moveProject = defineAction({
  id: 'item.move_project',
  edits_item: true,
  page: 'tickets',
  description: '还没开修的单换到另一个项目，负责人和附件一起过去。',
  use_when: '人说这张单分错项目了，应该在哪个项目。',
  not_for: '已经开修的单；换负责人；提问题时说「不是这里」。',
  examples: [
    { say: 'M-8 分错了，是会员中心的', args: { item: 'M-8', project: '会员中心' } },
    { say: '把 M-12 挪到运营后台项目', args: { item: 'M-12', project: '运营后台' } },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      project: Type.String({ minLength: 1, maxLength: 200, description: '哪个项目，用人说的名字' }),
      result_id,
    },
    { additionalProperties: false },
  ),
  page_only: ['result_id'],
  level: 'undoable',
  no_rev: 'checked',
  permission: 'core:tickets:assign',
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) =>
    refusalFrom(async () => {
      await changeable(tx, userId, t, 'project', a?.result_id);
      if (a) await fieldValue(tx, userId, t, 'project', a.project);
    }),
  async run(tx, ctx, userId, t, a) {
    const to = await fieldValue(tx, userId, t, 'project', a.project);
    return told(tx, t, await changeIn(tx, ctx, userId, t, 'project', to, a.result_id));
  },
  undo: back,
  card: async (tx, userId, t, a) =>
    itemCard(
      'item.move_project',
      t,
      await fromTo(tx, t, 'project', await fieldValue(tx, userId, t, 'project', a.project)),
    ),
});
