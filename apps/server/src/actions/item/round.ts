// 一轮修复怎么往下走：重试、重新开一轮、停止、重新开始。做事的代码在 service/ticket-service.ts 和 takeover-service.ts。
import { REJECT_CATEGORIES, ReopenRoundRequest } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { tr } from '../../service/i18n.ts';
import { restartable, restartIn, stopIn, stoppable } from '../../service/takeover-service.ts';
import {
  reopenable,
  reopenIn,
  retryable,
  retryIn,
  sendToPcIn,
  ticketNo,
} from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field, itemCard, ItemRef, RUNNING_TICKET, TICKET } from './ticket.ts';

const Item = Type.Object({ item: ItemRef }, { additionalProperties: false });

export const retry = defineAction({
  id: 'item.retry',
  fix: 'ticket',
  page: 'tickets',
  description: '修到一半停下来需要协助的单，补一句说明后从停下的那一步接着修。',
  use_when: '工单停在「需要协助」，人让它再试一次。',
  not_for: '人自己点了停止的（用重新开始）；已经交付、要打回重修的。',
  examples: [
    { say: 'M-8 再试一次', args: { item: 'M-8' } },
    {
      say: 'M-12 卡住了，告诉它接口地址换成 /v2 再重试',
      args: { item: 'M-12', note: '接口地址换成 /v2' },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      note: Type.Optional(
        Type.String({
          maxLength: 2000,
          description: '人补充的说明，用原话；没说就不写',
        }),
      ),
      already_done: Type.Optional(
        Type.Boolean({
          description:
            '只用在停下的原因是「不确定做成没有」时：人看过、亲口说已经做成了才写 true，这一步不再做，直接往下走',
        }),
      ),
    },
    { additionalProperties: false },
  ),
  level: 'direct',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t) => refusalFrom(() => retryable(tx, userId, t)),
  async run(tx, ctx, userId, t, a) {
    await retryIn(tx, ctx, userId, t, a);
    return { item: ticketNo(t.seqNo) };
  },
  card: async (_tx, _userId, t, a) =>
    itemCard('item.retry', t, [
      ...(a.note ? [field('instruction', a.note)] : []),
      ...(a.already_done ? [field('after', tr('rv.log.already_done'))] : []),
    ]),
});

export const reopen = defineAction({
  id: 'item.reopen',
  fix: 'ticket',
  page: 'tickets',
  description:
    '审核通过、还没开始交付的单重新开一轮：keep 改动不变，按项目现在的流程重新检查、重新审；redo 让 AI 按意见重修。',
  use_when: '审核通过以后，发布开始之前，人又想重新检查或者重修。',
  not_for: '还在待审核的（用打回）；已经开始发布的。',
  examples: [
    { say: 'M-8 改动不变，按新流程再走一遍', args: { item: 'M-8', mode: 'keep' } },
    {
      say: 'M-12 虽然通过了，还是重修吧，颜色不对',
      args: { item: 'M-12', mode: 'redo', comment: '颜色不对' },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      mode: Type.Enum(['keep', 'redo'] as const, {
        description: 'keep 改动不变，重新检查；redo 让 AI 重修',
      }),
      comment: Type.Optional(
        Type.String({ maxLength: 5000, description: '重修必填：哪里不对，用人的原话；没说就先问' }),
      ),
      round: Type.Optional(Type.Integer({ minimum: 1, description: '人说的是第几轮；没说就不写' })),
      reject_category: Type.Optional(Type.Enum([...REJECT_CATEGORIES])),
      restart_from: ReopenRoundRequest.properties.restart_from,
    },
    { additionalProperties: false },
  ),
  page_only: ['reject_category', 'restart_from'],
  level: 'direct',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: async (tx, userId, t, a) =>
    (await refusalFrom(() => reopenable(tx, userId, t, a?.round))) ??
    (a?.mode === 'redo' && !a.comment?.trim()
      ? { status: 400, code: 'review.comment_required' }
      : null),
  async run(tx, ctx, userId, t, { round, ...a }) {
    await reopenIn(tx, ctx, userId, t, { ...a, round_no: round });
    return { item: ticketNo(t.seqNo), round: t.currentRound + 1 };
  },
  card: async (_tx, _userId, t, a) =>
    itemCard('item.reopen', t, [
      field('how', tr(`ai.card.reopen.${a.mode}`)),
      ...(a.comment ? [field('comment', a.comment)] : []),
    ]),
});

export const stop = defineAction({
  id: 'item.stop',
  fix: 'ticket',
  page: 'tickets',
  description: '让修单的 AI 马上停下这一轮，工单留着，等人重新开始或者接手。',
  use_when: 'AI 正在修，人让它先停、别修了。',
  not_for: '取消工单；停掉正在进行的发布；人已经接手的。',
  examples: [
    { say: 'M-8 先别修了', args: { item: 'M-8' } },
    { say: '停一下 M-12', args: { item: 'M-12' } },
  ],
  input: Item,
  level: 'direct',
  permission: null,
  on: RUNNING_TICKET,
  ref: 'item',
  check: (tx, userId, t) => refusalFrom(() => stoppable(tx, userId, t.id)),
  async run(tx, ctx, userId, t) {
    await stopIn(tx, ctx, userId, t.id);
    return { item: ticketNo(t.seqNo), round: t.currentRound };
  },
  card: async (_tx, _userId, t) => itemCard('item.stop', t),
});

export const restart = defineAction({
  id: 'item.restart',
  fix: 'ticket',
  page: 'tickets',
  description: '人停下的单重新开始，新开一轮从头修，接着用上次的分支。',
  use_when: '这一轮是人点了停止停下来的，现在要它重新修。',
  not_for: 'AI 自己卡住停下的（用重试）；已经交付的。',
  examples: [
    { say: 'M-8 重新开始修', args: { item: 'M-8' } },
    { say: '刚才停掉的 M-12 继续修吧', args: { item: 'M-12' } },
  ],
  input: Item,
  level: 'confirm',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t) => refusalFrom(() => restartable(tx, userId, t)),
  async run(tx, ctx, userId, t) {
    await restartIn(tx, ctx, userId, t);
    return { item: ticketNo(t.seqNo), round: t.currentRound + 1 };
  },
  card: async (_tx, _userId, t) =>
    itemCard('item.restart', t, [
      field('now', tr('ai.card.restart.now', { round: t.currentRound })),
      field('after', tr('ai.card.restart.after', { round: t.currentRound + 1 })),
    ]),
});

export const sendToPc = defineAction({
  id: 'item.send_to_pc',
  fix: 'none',
  page: 'tickets',
  description: '在本人的电脑上弹一条提醒，点开就是这张单的改动。',
  use_when: '人在手机上，想回电脑前再看这张单。',
  not_for: '发给别人；发到测试环境。',
  examples: [
    { say: 'M-8 发到我电脑上看', args: { item: 'M-8' } },
    { say: 'M-12 我回去在电脑上审，提醒一下', args: { item: 'M-12' } },
  ],
  input: Item,
  level: 'direct',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: async () => null,
  async run(tx, ctx, userId, t) {
    await sendToPcIn(tx, ctx, userId, t);
    return { item: ticketNo(t.seqNo) };
  },
  card: async (_tx, _userId, t) => itemCard('item.send_to_pc', t),
});
