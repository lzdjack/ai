// 对象是一张工单：页面给编号，人和 AI 说的是单号（M-8 或原平台的号）。
import { and, eq, isNull } from 'drizzle-orm';
import { Type } from 'typebox';
import { tickets } from '../../db/schema/index.ts';
import { ticketsNamed } from '../../service/assistant-tools.ts';
import { ApiFailure } from '../../service/errors.ts';
import type { TargetKind } from '../define.ts';

export const ItemRef = Type.String({
  minLength: 1,
  maxLength: 120,
  description: '哪张工单：单号，例如 M-8，或者它在原平台的号',
});

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const TICKET: TargetKind<typeof tickets.$inferSelect> = {
  type: 'ticket',
  async find(tx, ref, lock) {
    const id = ID.test(ref) ? ref : (await ticketsNamed(tx, [ref])).found[0]?.id;
    const missing = new ApiFailure(404, 'ticket.not_found');
    if (!id) throw missing;
    const q = tx
      .select()
      .from(tickets)
      .where(and(eq(tickets.id, id), isNull(tickets.deletedAt)));
    const [t] = await (lock ? q.for('update') : q);
    if (!t) throw missing;
    return t;
  },
};
