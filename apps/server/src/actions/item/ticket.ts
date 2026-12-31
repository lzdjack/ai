// 对象是一张工单：页面给编号，人和 AI 说的是单号（M-8 或原平台的号）。
import type { AiCardField } from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { tickets } from '../../db/schema/index.ts';
import { ticketsNamed } from '../../service/assistant-tools.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { lockRound } from '../../service/takeover-service.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import type { ActionCard, TargetKind } from '../define.ts';

export type Ticket = typeof tickets.$inferSelect;

export const ItemRef = Type.String({
  minLength: 1,
  maxLength: 120,
  description: '哪张工单：单号，例如 M-8，或者它在原平台的号',
});

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function idOf(tx: Tx, ref: string): Promise<string> {
  const id = ID.test(ref) ? ref : (await ticketsNamed(tx, [ref])).found[0]?.id;
  if (!id) throw new ApiFailure(404, 'ticket.not_found');
  return id;
}

async function byId(tx: Tx, id: string, lock: boolean): Promise<Ticket> {
  const q = tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, id), isNull(tickets.deletedAt)));
  const [t] = await (lock ? q.for('update') : q);
  if (!t) throw new ApiFailure(404, 'ticket.not_found');
  return t;
}

const kind = (find: TargetKind<Ticket>['find']): TargetKind<Ticket> => ({ type: 'ticket', find });

export const TICKET = kind(async (tx, ref, lock) => byId(tx, await idOf(tx, ref), lock));

/** 要停下或接过正在跑的那一轮：连同它的流程按交付写回来的顺序锁，不会互相等 */
export const RUNNING_TICKET = kind(async (tx, ref, lock) => {
  const id = await idOf(tx, ref);
  if (lock) await lockRound(tx, id);
  return byId(tx, id, false);
});

/** 不锁：只是看，或者一次要动两张、做的时候两张按编号的顺序一起锁 */
export const TICKET_AS_IS = kind(async (tx, ref) => byId(tx, await idOf(tx, ref), false));

export const otherTicket = async (tx: Tx, ref: string) => byId(tx, await idOf(tx, ref), false);

export const field = (label: string, value: string): AiCardField => ({
  label: tr(`ai.card.f.${label}`),
  value,
});

/** 对一张单做什么：第一行写哪张单 */
export const itemCard = (id: string, t: Ticket, fields: AiCardField[] = []): ActionCard => ({
  text: tr('ai.card.on_item', { what: tr(`action.${id}.title`), ticket: ticketNo(t.seqNo) }),
  fields: [field('item', t.title), ...fields],
});
