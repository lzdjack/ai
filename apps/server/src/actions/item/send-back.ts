// 打回：做事的代码在 service/ticket-service.ts 的 sendBackIn。
import { REJECT_CATEGORIES, ReviewRequest } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { tr } from '../../service/i18n.ts';
import { reviewable, sendBackIn, ticketNo } from '../../service/ticket-service.ts';
import { defineAction } from '../define.ts';
import { ItemRef, TICKET } from './ticket.ts';

const page = ReviewRequest.properties;

export const sendBack = defineAction({
  id: 'item.send_back',
  fix: 'ticket',
  page: 'tickets',
  at_hand: 'send_back',
  description: '把已经交付的修复退回去，AI 按意见再修一轮。',
  use_when: '人看了结果不满意，说了哪里不对。',
  not_for: '从头重修、暂停或取消工单；修复还没交付时补充说明。',
  examples: [
    {
      say: 'M-8 不行，按钮还是点不了，重新改',
      args: { item: 'M-8', comment: '按钮还是点不了' },
    },
    {
      say: '把 M-12 打回去，手机上布局乱了',
      args: { item: 'M-12', comment: '手机上布局乱了' },
    },
    {
      say: 'M-3 没改对，保存以后还是空的，让它再改一次',
      args: { item: 'M-3', comment: '保存以后还是空的' },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      comment: Type.String({
        maxLength: 5000,
        description: '哪里不对，用人的原话，会原样交给修单的 AI；人没说哪里不对就先问',
      }),
      round: Type.Optional(
        Type.Integer({
          minimum: 1,
          description: '人看的是第几轮；看过这张单就写上，它后来又交付了新的一轮就不会打回',
        }),
      ),
      reject_category: Type.Optional(
        Type.Enum([...REJECT_CATEGORIES], {
          description:
            'still_broken 问题还在；regression 改坏了别的；insufficient_verification 没验证到位；approach_rejected 改法不对。拿不准就不写',
        }),
      ),
      /** 页面上看到的是哪一份交付 */
      seen: Type.Optional(
        Type.Object({ delivery_digest: page.delivery_digest, review_rev: page.review_rev }),
      ),
      restart_from: page.restart_from,
      location: page.location,
      attachment_ids: page.attachment_ids,
    },
    { additionalProperties: false },
  ),
  page_only: ['seen', 'restart_from', 'location', 'attachment_ids'],
  level: 'direct',
  permission: null,
  on: TICKET,
  ref: 'item',
  async check(tx, userId, t, args) {
    const now = await reviewable(tx, userId, t, { round_no: args?.round, ...args?.seen });
    if ('code' in now) return now;
    return args && !args.comment.trim() ? { status: 400, code: 'review.comment_required' } : null;
  },
  async run(tx, ctx, userId, t, a) {
    const round = await sendBackIn(tx, ctx, userId, t, a);
    return { item: ticketNo(t.seqNo), round };
  },
  card: async (_tx, _userId, t, a) => ({
    text: tr('ai.card.send_back', { ticket: ticketNo(t.seqNo), round: a.round ?? t.currentRound }),
    fields: [{ label: tr('ai.card.f.comment'), value: a.comment }],
  }),
});
