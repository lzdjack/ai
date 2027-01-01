// 两张单：合到一起（同一个问题，或者不是同一个、合成一件做）、不是同一个。做事的代码在 service/same-service.ts，一起做的在
// service/merge-service.ts。
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { tr } from '../../service/i18n.ts';
import {
  mergeableTogether,
  mergeTogether,
  ofTicket,
  pairOf,
  type Piece,
} from '../../service/merge-service.ts';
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
import { togetherFields } from '../together.ts';
import { field, itemCard, ItemRef, TICKET_AS_IS, otherTicket, type Ticket } from './ticket.ts';

/** 页面上看到的是第几版 */
const rev = Type.Optional(Type.Integer());

/** 哪张停掉、哪张留下 */
async function pair(tx: Tx, t: Ticket, a: { into: string; either?: boolean }) {
  const { gone, kept } = pairOf(ofTicket(t), ofTicket(await otherTicket(tx, a.into)), a.either);
  const ticketIn = (p: Piece) => (p.type === 'ticket' ? p.ticket : t);
  return { gone: ticketIn(gone), kept: ticketIn(kept), both: { gone, kept } };
}

export const merge = defineAction({
  id: 'item.merge',
  fix: 'ticket',
  page: 'tickets',
  description:
    '两张单合成一张：这张停掉，它的内容并到另一张，跟着那张一起做、一起发。how 写 same 是同一个问题，together 是两个不一样的问题合成一件做，停之前先把没推的代码保存好。',
  use_when:
    '人说两张单重复了、是同一个问题（same）；或者说两张单合成一件做、放一起做（together）。',
  not_for:
    '合并代码、合回主分支；两张只是相关但要分别修；没有单号的任务（用 task.merge）；人没说要合、只是你觉得该合：只在话里提一句，不要调。',
  examples: [
    { say: 'M-8 和 M-18 是一回事，合到 M-18 去', args: { item: 'M-8', into: 'M-18', how: 'same' } },
    { say: 'M-12 重复了，并到 M-3', args: { item: 'M-12', into: 'M-3', how: 'same' } },
    {
      say: 'M-8 和 M-12 这两件合成一件做',
      args: { item: 'M-8', into: 'M-12', how: 'together', either: true },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      into: { ...ItemRef, description: '合到哪张单，留下的是它' },
      how: Type.Optional(
        Type.Enum(['same', 'together'], {
          description: 'same 是同一个问题，together 不是同一个问题、合成一件做；不写是 same',
        }),
      ),
      either: Type.Optional(
        Type.Boolean({ description: '人没说留哪张时填 true，由系统挑：留先开的' }),
      ),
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
    refusalFrom(async () => {
      if (!a) return mergeFrom(tx, userId, t);
      const { gone, kept, both } = await pair(tx, t, a);
      return a.how === 'together'
        ? mergeableTogether(tx, userId, both)
        : mergeable(tx, userId, gone.id, kept.id, a.rev);
    }),
  async run(tx, ctx, userId, t, a, { host, spoken }) {
    const { gone, kept, both } = await pair(tx, t, a);
    const done = { item: ticketNo(gone), into: ticketNo(kept) };
    if (a.how === 'together') {
      const state = await mergeTogether(tx, ctx, userId, both, spoken?.sessionId ?? null);
      return { ...done, state };
    }
    const { tellMax } = host.find?.same ?? DEFAULT_SAME_SETTINGS;
    await mergeIn(tx, ctx, userId, gone.id, { into: kept.id, rev: a.rev }, tellMax);
    return done;
  },
  async card(tx, _userId, t, a) {
    const { gone, kept, both } = await pair(tx, t, a);
    if (a.how === 'together')
      return { text: tr('ai.card.together.title'), fields: await togetherFields(tx, both) };
    const no = ticketNo(kept);
    return itemCard('item.merge', gone, [
      field('into', `${no} ${kept.title}`),
      field('now', tr('ai.card.merge.now')),
      field('after', tr('ai.card.merge.after', { item: ticketNo(gone), into: no })),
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
    return { item: ticketNo(t), other: ticketNo(other) };
  },
  async card(tx, _userId, t, a) {
    const other = await otherTicket(tx, a.other);
    return itemCard('item.not_same', t, [field('other', `${ticketNo(other)} ${other.title}`)]);
  },
});
