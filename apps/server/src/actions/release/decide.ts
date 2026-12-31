// 发布中等人给结果的两步：测试人的复测、高合规的放行。做事的代码在 service/delivery-service.ts。
import { Type } from 'typebox';
import { approvalIn, approvalOpen, retestable, retestIn } from '../../service/delivery-service.ts';
import { tr } from '../../service/i18n.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field, itemCard, ItemRef, TICKET } from '../item/ticket.ts';
import { Reason, RestartFrom, said } from './shared.ts';

export const retest = defineAction({
  id: 'release.retest',
  fix: 'ticket',
  page: 'releases',
  description: '填测试环境的复测结果：通过就接着往下发，不通过就停下发布、让 AI 再修一轮。',
  use_when: '发到测试以后，负责复测的人说测过了、好了，或者说还有问题。',
  not_for: '审核 AI 刚修好的那一轮；别人的复测结果，只有定好的复测人能填。',
  examples: [
    { say: 'M-8 在测试环境试过了，没问题', args: { item: 'M-8', decision: 'pass' } },
    {
      say: 'M-12 复测不通过，刷新以后又没了',
      args: { item: 'M-12', decision: 'reject', comment: '刷新以后又没了' },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      decision: Type.Enum(['pass', 'reject'], {
        description: 'pass 测过没问题；reject 还有问题，要重新修',
      }),
      comment: Reason,
      /** 页面上看到的是哪一次发布 */
      release_task_id: Type.Optional(Type.String({ format: 'uuid' })),
      restart_from: RestartFrom,
    },
    { additionalProperties: false },
  ),
  page_only: ['release_task_id', 'restart_from'],
  level: 'confirm',
  repeat: 'safe',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(() => retestable(tx, userId, t, a)),
  async run(tx, ctx, userId, t, a) {
    await retestIn(tx, ctx, userId, t, a);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t, a) {
    const { version, env } = await retestable(tx, userId, t, a);
    return itemCard('release.retest', t, [
      field('result', tr(`ai.card.retest.${a.decision}`)),
      field('version', version),
      field('env', env),
      ...said(a.comment),
      field('now', tr('ai.card.retest.now')),
      field('after', tr(`ai.card.retest.${a.decision}.after`)),
    ]);
  },
});

export const letGo = defineAction({
  id: 'release.approve',
  fix: 'ticket',
  page: 'releases',
  description: '流程里要负责人放行的那一步：同意就接着往下走，不同意就停下发布、让 AI 再修一轮。',
  use_when: '发布停在人工确认，流程指定的人说同意放行或者不同意。',
  not_for: '审核 AI 刚修好的那一轮；审核合并请求；填复测结果；发正式。',
  examples: [
    { say: 'M-8 我同意放行', args: { item: 'M-8', decision: 'approve' } },
    {
      say: 'M-12 这次先不放行，赶上大促了，等下周改稳一点再来',
      args: {
        item: 'M-12',
        decision: 'reject',
        comment: '赶上大促了，等下周改稳一点再来',
      },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      decision: Type.Enum(['approve', 'reject'], {
        description: 'approve 同意往下走；reject 不同意，要重新修',
      }),
      comment: Reason,
      restart_from: RestartFrom,
    },
    { additionalProperties: false },
  ),
  page_only: ['restart_from'],
  level: 'confirm',
  repeat: 'safe',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(() => approvalOpen(tx, userId, t, a)),
  async run(tx, ctx, userId, t, a) {
    await approvalIn(tx, ctx, userId, t, a);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t, a) {
    const { step, description, version } = await approvalOpen(tx, userId, t, a);
    return itemCard('release.approve', t, [
      field('step', step),
      ...(description ? [field('about', description)] : []),
      field('result', tr(`ai.card.let_go.${a.decision}`)),
      ...(version ? [field('version', version)] : []),
      ...said(a.comment),
      field('now', tr('ai.card.let_go.now')),
      field('after', tr(`ai.card.let_go.${a.decision}.after`)),
    ]);
  },
});
