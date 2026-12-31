// 同一个问题：合到一起、不是同一个。做事的代码在 service/same-service.ts。
import { Type } from 'typebox';
import { tr } from '../../service/i18n.ts';
import {
  mergeable,
  mergeFrom,
  mergeIn,
  needCancel,
  notSameIn,
  separable,
} from '../../service/same-service.ts';
import { DEFAULT_SAME_SETTINGS } from '../../service/same-settings.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field, itemCard, ItemRef, TICKET_AS_IS, otherTicket } from './ticket.ts';

/** 页面上看到的是第几版 */
const rev = Type.Optional(Type.Integer());

export const merge = defineAction({
  id: 'item.merge',
  fix: 'ticket',
  page: 'tickets',
  description: '两张单是同一个问题：这张停掉，它的内容并到另一张，跟着那张一起修、一起发。',
  use_when: '人说两张单重复了、是同一个问题，要合到一起。',
  not_for: '合并代码、合回主分支；两张只是相关但要分别修。',
  examples: [
    { say: 'M-8 和 M-18 是一回事，合到 M-18 去', args: { item: 'M-8', into: 'M-18' } },
    { say: 'M-12 重复了，并到 M-3', args: { item: 'M-12', into: 'M-3' } },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      into: { ...ItemRef, description: '合到哪张单，留下的是它；说不清留哪张就先问' },
      rev,
    },
    { additionalProperties: false },
  ),
  page_only: ['rev'],
  level: 'confirm',
  permission: null,
  on: TICKET_AS_IS,
  ref: 'item',
  check: (tx, userId, t, a) =>
    refusalFrom(async () =>
      a
        ? mergeable(tx, userId, t.id, (await otherTicket(tx, a.into)).id, a.rev)
        : mergeFrom(tx, userId, t),
    ),
  async run(tx, ctx, userId, t, a, { host }) {
    const into = await otherTicket(tx, a.into);
    const { tellMax } = host.find?.same ?? DEFAULT_SAME_SETTINGS;
    await mergeIn(tx, ctx, userId, t.id, { into: into.id, rev: a.rev }, tellMax);
    return { item: ticketNo(t.seqNo), into: ticketNo(into.seqNo) };
  },
  async card(tx, _userId, t, a) {
    const into = await otherTicket(tx, a.into);
    const no = ticketNo(into.seqNo);
    return itemCard('item.merge', t, [
      field('into', `${no} ${into.title}`),
      field('now', tr('ai.card.merge.now')),
      field('after', tr('ai.card.merge.after', { item: ticketNo(t.seqNo), into: no })),
    ]);
  },
});

export const notSame = defineAction({
  id: 'item.not_same',
  fix: 'ticket',
  page: 'tickets',
  description: '两张单不是同一个问题，以后不再提示它们可能重复。',
  use_when: '系统提示两张单可能是同一个问题，人说不是。',
  not_for: '已经合到一起的再分开；拒绝或取消工单。',
  examples: [
    { say: 'M-8 和 M-18 不是一个问题', args: { item: 'M-8', other: 'M-18' } },
    { say: 'M-12 跟 M-3 没重复，别再提示了', args: { item: 'M-12', other: 'M-3' } },
  ],
  input: Type.Object(
    { item: ItemRef, other: { ...ItemRef, description: '另一张单的单号' }, rev },
    { additionalProperties: false },
  ),
  page_only: ['rev'],
  level: 'direct',
  permission: null,
  on: TICKET_AS_IS,
  ref: 'item',
  check: (tx, userId, t, a) =>
    refusalFrom(async () =>
      a
        ? separable(tx, userId, t.id, (await otherTicket(tx, a.other)).id, a.rev)
        : needCancel(tx, userId, t.projectId),
    ),
  async run(tx, ctx, userId, t, a) {
    const other = await otherTicket(tx, a.other);
    await notSameIn(tx, ctx, userId, t.id, { ticket_id: other.id, rev: a.rev });
    return { item: ticketNo(t.seqNo), other: ticketNo(other.seqNo) };
  },
  async card(tx, _userId, t, a) {
    const other = await otherTicket(tx, a.other);
    return itemCard('item.not_same', t, [
      field('other', `${ticketNo(other.seqNo)} ${other.title}`),
    ]);
  },
});
