// 收尾：修复完成、原单已处理、原单撤回了怎么办。做事的代码在 service/ticket-service.ts、source-recall-service.ts。
import { Type } from 'typebox';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { decideRecallIn, recalled } from '../../service/source-recall-service.ts';
import {
  completable,
  completeIn,
  confirmPlatformIn,
  platformToConfirm,
  reportToConfirm,
  ticketNo,
} from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field, itemCard, ItemRef, TICKET } from './ticket.ts';

type Lacks = NonNullable<Awaited<ReturnType<typeof completable>>>;
const lacking = (l: Lacks) =>
  [
    ...(l.delivered ? [] : [tr('ai.card.complete.not_live')]),
    ...(l.platform_confirmed === false ? [tr('ai.card.complete.not_confirmed')] : []),
  ].join(tr('ob.list_sep'));

export const complete = defineAction({
  id: 'item.complete',
  fix: 'ticket',
  page: 'tickets',
  description: '审核通过的单标成修复完成，工单结束；还在等人点的发布一起取消。',
  use_when: '人说这张单做完了、可以关了。',
  not_for: '发正式；审核通过；不想修了要取消工单。',
  examples: [
    { say: 'M-8 已经上线没问题，修复完成', args: { item: 'M-8' } },
    {
      say: 'M-12 只要测试环境有就行，不发正式了，直接完成',
      args: { item: 'M-12', confirm_unfinished: true },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      confirm_unfinished: Type.Optional(
        Type.Boolean({
          description: '正式环境还没生效、或者原平台还没确认，人知道了、说仍然完成，才写 true',
        }),
      ),
    },
    { additionalProperties: false },
  ),
  level: 'confirm',
  permission: 'core:tickets:complete',
  on: TICKET,
  ref: 'item',
  async check(tx, userId, t, a) {
    let lacks: Lacks | null = null;
    const no = await refusalFrom(async () => (lacks = await completable(tx, userId, t)));
    if (no || !a || !lacks || a.confirm_unfinished) return no;
    return { status: 409, code: 'ticket.complete_unfinished', data: lacks };
  },
  async run(tx, ctx, userId, t, a) {
    await completeIn(tx, ctx, userId, t, a);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t) {
    const lacks = await completable(tx, userId, t);
    return itemCard('item.complete', t, [
      ...(lacks ? [field('lacks', lacking(lacks))] : []),
      field('now', tr('ai.card.complete.now')),
      field('after', tr('ai.card.complete.after')),
    ]);
  },
});

export const platformDone = defineAction({
  id: 'item.platform_done',
  fix: 'outside',
  repeat: 'safe',
  page: 'tickets',
  description: '记下本人已经在原平台把原单处理好了。只在云匠里记，不会替人去改原平台。',
  use_when: '工单在等人回原平台确认，人说原单已经改好状态了。',
  not_for: '替人去原平台改状态；把工单标成修复完成。',
  examples: [
    { say: 'M-8 的原单我已经关了', args: { item: 'M-8' } },
    { say: 'M-12 的 OKR-412 在原平台处理好了', args: { item: 'M-12', report: 'OKR-412' } },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      report: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 200,
          description: '哪张原单：它在原平台的号；人没说就不写',
        }),
      ),
    },
    { additionalProperties: false },
  ),
  level: 'confirm',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) =>
    refusalFrom(async () => {
      if (a) return reportToConfirm(tx, userId, t, a.report);
      // 有几份没处理都算能做，点哪一份由页面说
      if (!(await platformToConfirm(tx, userId, t)).length)
        throw new ApiFailure(409, 'ticket.platform_confirm_none');
    }),
  async run(tx, ctx, userId, t, a) {
    const r = await reportToConfirm(tx, userId, t, a.report);
    await confirmPlatformIn(tx, ctx, userId, t, r.externalId);
    return { item: ticketNo(t.seqNo), report: r.key };
  },
  async card(tx, userId, t, a) {
    const r = await reportToConfirm(tx, userId, t, a.report);
    return itemCard('item.platform_done', t, [
      field('report', r.key),
      field('now', tr('ai.card.platform_done.now')),
      field('after', tr('ai.card.platform_done.after')),
    ]);
  },
});

export const recallDecide = defineAction({
  id: 'item.recall_decide',
  fix: 'ticket',
  page: 'tickets',
  description: '原单被撤回或关闭以后，定这张单怎么办：仍然继续修，或者取消。',
  use_when: '工单上提示原单被撤回了，人说还修或者不修了。',
  not_for: '原单没有撤回时取消工单。',
  examples: [
    { say: 'M-8 原单撤了也接着修', args: { item: 'M-8', decision: 'keep' } },
    { say: 'M-12 原单关了，那就不修了', args: { item: 'M-12', decision: 'cancel' } },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      decision: Type.Enum(['keep', 'cancel'] as const, {
        description: 'keep 仍然继续修；cancel 取消这张单',
      }),
    },
    { additionalProperties: false },
  ),
  level: 'confirm',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t) => refusalFrom(() => recalled(tx, userId, t)),
  async run(tx, ctx, userId, t, a) {
    await decideRecallIn(tx, ctx, userId, t, a);
    return { item: ticketNo(t.seqNo), decision: tr(`ai.card.recall.${a.decision}`) };
  },
  card: async (_tx, _userId, t, a) =>
    itemCard('item.recall_decide', t, [
      field('how', tr(`ai.card.recall.${a.decision}`)),
      field('now', tr('ai.card.recall.now')),
      field('after', tr(`ai.card.recall.${a.decision}.after`)),
    ]),
});
