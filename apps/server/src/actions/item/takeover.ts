// 人自己来修：接手、不接手了、提交人工代码。做事的代码在 service/takeover-service.ts；分支和提交要问代码平台，在事务外先问好。
import { SelfDeliveryRequest } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { tr } from '../../service/i18n.ts';
import {
  giveBackIn,
  handable,
  handInIn,
  takeable,
  taken,
  takeOverIn,
} from '../../service/takeover-service.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field, itemCard, ItemRef, RUNNING_TICKET } from './ticket.ts';

const Item = Type.Object({ item: ItemRef }, { additionalProperties: false });
const words = SelfDeliveryRequest.properties;

export const takeOver = defineAction({
  id: 'item.take_over',
  page: 'tickets',
  description: 'AI 停下，这张单改由本人自己改代码，接着用它的分支。',
  use_when: '人说我来修、我自己改。',
  not_for: '换别人当负责人；只是让 AI 停下。',
  examples: [
    { say: 'M-8 我来改吧', args: { item: 'M-8' } },
    { say: 'M-12 别让 AI 修了，我接手', args: { item: 'M-12' } },
  ],
  input: Item,
  level: 'undoable',
  no_rev: 'new',
  permission: null,
  on: RUNNING_TICKET,
  ref: 'item',
  check: (tx, userId, t) => refusalFrom(() => takeable(tx, userId, t.id)),
  repeat: 'safe',
  prepare: (host, who, t) => host.vault.branchToTake(who.ws, who.userId, t.id),
  async run(tx, ctx, userId, t, _a, { prepared }) {
    const branch = await takeOverIn(tx, ctx, userId, t.id, prepared);
    return { item: ticketNo(t.seqNo), branch };
  },
  undo: (tx, ctx, run) => giveBackIn(tx, ctx, ctx.actorUserId!, run.targetId),
  card: async (_tx, _userId, t) => itemCard('item.take_over', t),
});

export const giveBack = defineAction({
  id: 'item.give_back',
  fix: 'ticket',
  page: 'tickets',
  description: '人不自己改了，交还给 AI，新开一轮在同一个分支上接着修。',
  use_when: '接手以后人说不改了、还给 AI。',
  not_for: '改好了要提交；没有人接手的单。',
  examples: [
    { say: 'M-8 还是让 AI 修吧', args: { item: 'M-8' } },
    { say: 'M-12 我不改了，交回去', args: { item: 'M-12' } },
  ],
  input: Item,
  level: 'direct',
  permission: null,
  on: RUNNING_TICKET,
  ref: 'item',
  check: (tx, userId, t) => refusalFrom(() => taken(tx, userId, t.id)),
  async run(tx, ctx, userId, t) {
    await giveBackIn(tx, ctx, userId, t.id);
    return { item: ticketNo(t.seqNo), round: t.currentRound + 1 };
  },
  card: async (_tx, _userId, t) => itemCard('item.give_back', t),
});

export const handIn = defineAction({
  id: 'item.hand_in',
  fix: 'ticket',
  page: 'tickets',
  description: '接手的人把自己推上去的代码交出来，系统跑检查，过了再等审核。',
  use_when: '接手的人说改好了、推上去了，要提交。',
  not_for: 'AI 修的交付；代码还没推到分支上。',
  examples: [
    {
      say: 'M-8 我改好推上去了：根因是缓存没清，保存后清一下，本地点过没问题',
      args: {
        item: 'M-8',
        root_cause: '缓存没清',
        summary: '保存后清一下缓存',
        verification: '本地点过没问题',
      },
    },
    {
      say: '提交 M-12，原因是空指针，加了判断，单测跑过了',
      args: {
        item: 'M-12',
        root_cause: '空指针',
        summary: '加了判断',
        verification: '单测跑过了',
      },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      root_cause: { ...words.root_cause, description: '根因，用人的原话；没说就先问' },
      summary: { ...words.summary, description: '改了什么，用人的原话；没说就先问' },
      verification: {
        ...words.verification,
        description: '怎么自测的，用人的原话；没说就先问，不替他编',
      },
      restart_node_key: words.restart_node_key,
    },
    { additionalProperties: false },
  ),
  page_only: ['restart_node_key'],
  level: 'confirm',
  permission: null,
  on: RUNNING_TICKET,
  ref: 'item',
  check: async (tx, userId, t, a) =>
    (await refusalFrom(() => handable(tx, userId, t.id, a?.restart_node_key))) ??
    (a && [a.root_cause, a.summary, a.verification].some((x) => !x.trim())
      ? { status: 400, code: 'takeover.text_required' }
      : null),
  repeat: 'safe',
  prepare: (host, who, t) => host.vault.headsToHandIn(who.ws, who.userId, t.id),
  async run(tx, ctx, userId, t, a, { prepared }) {
    const { root_cause, summary, verification, restart_node_key } = a;
    const req = { root_cause, summary, verification, restart_node_key };
    await handInIn(tx, ctx, userId, t.id, req, prepared);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t, a) {
    const { round } = await taken(tx, userId, t.id);
    return itemCard('item.hand_in', t, [
      field('root_cause', a.root_cause),
      field('summary', a.summary),
      field('verification', a.verification),
      field('now', tr('ai.card.hand_in.now', { branch: round.takeoverBranch! })),
      field('after', tr('ai.card.hand_in.after')),
    ]);
  },
});
