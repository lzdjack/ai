// 一个问题接下来怎么办：分开单独修、请别人来看、不修了。做事的代码在 service/request-service.ts。
import { Type } from 'typebox';
import {
  droppable,
  dropIn,
  handOverIn,
  handsOver,
  requestNow,
  splitIn,
  splittable,
} from '../../service/request-service.ts';
import { filesOf, requestTitle } from '../../service/request-ticket.ts';
import { tr } from '../../service/i18n.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field } from '../item/ticket.ts';
import { request, requestCard, RequestRef, rev } from './target.ts';

const input = Type.Object({ request: RequestRef, rev }, { additionalProperties: false });

export const splitOff = defineAction({
  id: 'request.split',
  fix: 'ticket',
  page: 'tickets',
  description: '一个问题和别人的合在一起修，或者跟着修完了还没好：给它单独建一张单，马上开修。',
  use_when: '人说这不是同一个问题、分开修，或者说合着修的那张发了，自己的还没好。',
  not_for: '提示两张单可能重复、人说不是；打回一张等审核的单；提一个新问题。',
  examples: [
    { say: 'M-8 跟我说的不是一回事，把我那个分开修', args: { request: 'M-8' } },
    { say: 'M-12 修完了我这边还是不行，单独修我这个', args: { request: 'M-12' } },
  ],
  input,
  page_only: ['rev'],
  level: 'direct',
  permission: null,
  on: request('joined', 'ticketed'),
  ref: 'request',
  check: (tx, userId, r, a) => refusalFrom(() => splittable(tx, userId, r, a?.rev)),
  run: async (tx, ctx, userId, r, a) =>
    requestNow(tx, userId, await splitIn(tx, ctx, userId, r, a.rev)),
  card: (tx, _userId, r) => requestCard(tx, 'request.split', r),
});

export const handOver = defineAction({
  id: 'request.hand_over',
  fix: 'ticket',
  page: 'tickets',
  description: '自己说不清一个问题的代码在哪，请能管项目的同事来看；以后只告诉提的人进展。',
  use_when: '系统没找到代码，人也不知道在哪，说找别人看看、让懂的人来。',
  not_for: '换工单的负责人；人知道在哪个项目。',
  examples: [
    { say: '我也不知道在哪，请别人看看吧', args: {} },
    { say: '导出乱码那个问题让懂的人来看', args: { request: '导出乱码' } },
  ],
  input,
  page_only: ['rev'],
  level: 'confirm',
  permission: null,
  on: request('asking', 'waiting'),
  ref: 'request',
  check: (tx, userId, r, a) => refusalFrom(() => handsOver(tx, userId, r, a?.rev)),
  run: async (tx, ctx, userId, r, a) => {
    const { name } = await handsOver(tx, userId, r, a.rev);
    return { ...(await requestNow(tx, userId, await handOverIn(tx, ctx, userId, r, a.rev))), name };
  },
  async card(tx, userId, r) {
    const { name } = await handsOver(tx, userId, r);
    return requestCard(tx, 'request.hand_over', r, [
      field('helper', name),
      field('after', tr('ai.card.hand_over.after', { name })),
    ]);
  },
});

export const drop = defineAction({
  id: 'request.drop',
  fix: 'again',
  page: 'tickets',
  description: '一个还没建成工单的问题不修了，从列表里拿掉；以后能在「操作记录」里恢复。',
  use_when: '人说刚提的问题不用修了、提错了、撤回，而它还没建成工单。',
  not_for: '已经建成的工单：停下、标成完成；和别的单重复。',
  examples: [
    { say: '刚才那个问题我搞错了，撤回吧', args: {} },
    { say: '导出乱码那个不用修了', args: { request: '导出乱码' } },
  ],
  input,
  page_only: ['rev'],
  level: 'confirm',
  permission: null,
  on: request('finding', 'asking', 'waiting'),
  ref: 'request',
  check: (tx, userId, r, a) => refusalFrom(() => droppable(tx, userId, r, a?.rev)),
  async run(tx, ctx, userId, r, a) {
    const title = requestTitle(r, await filesOf(tx, r.id));
    return { title, event_id: await dropIn(tx, ctx, userId, r, a.rev) };
  },
  card: (tx, _userId, r) =>
    requestCard(tx, 'request.drop', r, [field('after', tr('ai.card.drop_request.after'))]),
});
