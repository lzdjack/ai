// 发布中等人审核的合并请求：合到测试分支或主分支之前看一眼。做事的代码在 service/delivery-service.ts。
import { Type } from 'typebox';
import {
  approveMergeIn,
  mergeApprovable,
  mergeRejectable,
  rejectMergeIn,
} from '../../service/delivery-service.ts';
import { tr } from '../../service/i18n.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field, itemCard, ItemRef, TICKET } from '../item/ticket.ts';
import { Comment, RestartFrom, said } from './shared.ts';

/** 页面上看到的是哪一次提交；没说的就是现在这一次，写在确认卡上 */
const Head = Type.Optional(Type.String({ minLength: 7, maxLength: 64 }));

export const approveMerge = defineAction({
  id: 'release.approve_merge',
  fix: 'code',
  page: 'releases',
  description: '审核通过发布里正在等的那个合并请求，用本人的代码平台账号合进去。',
  use_when: '发布停在合并审核，人看过改动、说可以合。',
  not_for: '审核 AI 刚修好的那一轮；要求合回主分支；高合规的放行。',
  examples: [
    { say: 'M-8 的合并请求看过了，合吧', args: { item: 'M-8' } },
    {
      say: 'M-12 那个 MR 审核通过，备注一下改动不大',
      args: { item: 'M-12', comment: '改动不大' },
    },
  ],
  input: Type.Object(
    { item: ItemRef, comment: Comment, head: Head },
    { additionalProperties: false },
  ),
  page_only: ['head'],
  level: 'confirm',
  repeat: 'safe',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(() => mergeApprovable(tx, userId, t, a?.head)),
  async run(tx, ctx, userId, t, a) {
    await approveMergeIn(tx, ctx, userId, t, a);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t, a) {
    const { mr, repo } = await mergeApprovable(tx, userId, t, a.head);
    return itemCard('release.approve_merge', t, [
      field('mr', mr.externalIid ? `${repo} !${mr.externalIid}` : repo),
      field('version', mr.headSha?.slice(0, 7) ?? ''),
      ...said(a.comment),
      field('now', tr('ai.card.mr.now')),
      field('after', tr('ai.card.mr.after', { branch: mr.targetBranch })),
    ]);
  },
});

export const rejectMerge = defineAction({
  id: 'release.reject_merge',
  fix: 'ticket',
  page: 'releases',
  description: '打回发布里正在等审核的那个合并请求，这次发布停下，AI 按意见再修一轮。',
  use_when: '发布停在合并审核，人看了改动不同意合。',
  not_for: '打回 AI 刚修好、还没发布的那一轮；复测没通过。',
  examples: [
    {
      say: 'M-8 的合并请求打回，别把调试日志带进来',
      args: { item: 'M-8', comment: '别把调试日志带进来' },
    },
    {
      say: 'M-12 那个 MR 不能合，改到公共组件了',
      args: { item: 'M-12', comment: '改到公共组件了' },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      comment: Type.String({
        maxLength: 5000,
        description: '为什么不合，用人的原话，会原样交给修单的 AI；人没说就先问',
      }),
      head: Head,
      restart_from: RestartFrom,
    },
    { additionalProperties: false },
  ),
  page_only: ['head', 'restart_from'],
  level: 'direct',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(() => mergeRejectable(tx, userId, t, a)),
  async run(tx, ctx, userId, t, a) {
    await rejectMergeIn(tx, ctx, userId, t, a);
    return { item: ticketNo(t.seqNo) };
  },
  card: async (_tx, _userId, t, a) =>
    itemCard('release.reject_merge', t, [field('comment', a.comment)]),
});
