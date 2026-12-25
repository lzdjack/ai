// The reports a ticket was made of (docs/06 §16.22 第 14 条). Its first one points at the ticket
// (`ticket_id`); those put with it point at the first (`joined_to`) and keep no ticket of their own. Whoever
// needs a ticket's requests says which is meant: `primaryOf` or `reportsOf`.
import type { IntakeItem } from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { ticketRequests, tickets, users } from '../db/schema/index.ts';

type AnyTx = Tx | Orm;
export type RequestRow = typeof ticketRequests.$inferSelect;

/** The request a ticket was made of; the oldest, when the same report was handed over several times. */
export async function primaryOf(tx: AnyTx, ticketId: string): Promise<RequestRow | undefined> {
  const [r] = await tx
    .select()
    .from(ticketRequests)
    .where(and(eq(ticketRequests.ticketId, ticketId), isNull(ticketRequests.deletedAt)))
    .orderBy(asc(ticketRequests.createdAt), asc(ticketRequests.id))
    .limit(1);
  return r;
}

/** Every request fixed with this ticket: its own first, then the others as they were put with it. */
export async function reportsOf(tx: AnyTx, ticketId: string): Promise<RequestRow[]> {
  return (await reportsOfTickets(tx, [ticketId])).get(ticketId) ?? [];
}

export async function reportsOfTickets(
  tx: AnyTx,
  ticketIds: string[],
): Promise<Map<string, RequestRow[]>> {
  const out = new Map<string, RequestRow[]>();
  if (!ticketIds.length) return out;
  const own = await tx
    .select()
    .from(ticketRequests)
    .where(and(inArray(ticketRequests.ticketId, ticketIds), isNull(ticketRequests.deletedAt)))
    .orderBy(asc(ticketRequests.createdAt), asc(ticketRequests.id));
  const at = new Map(own.map((r) => [r.id, r.ticketId!]));
  const others = own.length ? await joinedTo(tx, [...at.keys()]) : [];
  for (const r of [...own, ...others]) {
    const id = r.ticketId ?? at.get(r.joinedTo!)!;
    out.set(id, [...(out.get(id) ?? []), r]);
  }
  return out;
}

/** Those put with these requests, in the order they were. */
export const joinedTo = (tx: AnyTx, ids: string[]): Promise<RequestRow[]> =>
  tx
    .select()
    .from(ticketRequests)
    .where(and(inArray(ticketRequests.joinedTo, ids), isNull(ticketRequests.deletedAt)))
    .orderBy(asc(sql`${ticketRequests.same}->>'at'`), asc(ticketRequests.createdAt));

/** On a ticket, its own or put with it. */
export const inTicket = (ticketId: string) =>
  and(
    isNull(ticketRequests.deletedAt),
    or(
      eq(ticketRequests.ticketId, ticketId),
      sql`${ticketRequests.joinedTo} in (select p.id from ticket_requests p
        where p.ticket_id = ${ticketId}::uuid and p.deleted_at is null)`,
    ),
  );

/** The tickets a request of this person's was put with: they are 「我的」 too (第 16 条). */
export async function ticketsJoinedBy(tx: AnyTx, userId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    select distinct p.ticket_id as id from ticket_requests q
      join ticket_requests p on p.id = q.joined_to and p.workspace_id = q.workspace_id
     where q.created_by = ${userId}::uuid and q.origin <> 'collect' and q.deleted_at is null
       and p.ticket_id is not null and p.deleted_at is null
       and (q.scope_user_id is null or q.scope_user_id = q.created_by)`);
  return rows.map((r) => r.id);
}

/** Who said it: a member, or whoever reported it on its platform. */
export const saidBy = (r: RequestRow) =>
  (r.origin === 'collect' ? (r.item as IntakeItem | null)?.snapshot.reporter : r.createdBy) ??
  r.createdBy ??
  r.id;

/** How many people said it: the same person twice counts once. */
export const peopleIn = (reports: RequestRow[]) =>
  Math.max(1, new Set(reports.map((r) => saidBy(r))).size);

/** Names of the members who said these; a collected one goes by the name on its platform. */
export async function reporterNames(tx: AnyTx, rows: RequestRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((r) => r.createdBy ?? []))];
  const names = new Map(
    ids.length
      ? (
          await tx
            .select({ id: users.id, name: users.displayName })
            .from(users)
            .where(inArray(users.id, ids))
        ).map((u) => [u.id, u.name])
      : [],
  );
  return new Map(
    rows.flatMap((r): [string, string][] => {
      const platform =
        r.origin === 'collect' ? (r.item as IntakeItem | null)?.snapshot.reporter : null;
      const name = platform ?? names.get(r.createdBy ?? '');
      return name ? [[r.id, name]] : [];
    }),
  );
}

/** Where a ticket that was put with another one is now; null: it was not, or that one is gone too. */
export async function mergedInto(tx: AnyTx, ticketId: string) {
  let id = ticketId;
  // each one was put with the next; a chain is as long as people made it, never a circle
  for (let i = 0; i < 20; i++) {
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, id));
    if (!t) return null;
    if (!t.deletedAt) return i ? t : null;
    const meta = t.contextMeta as { merged_into?: string; moved_to?: string };
    if (!i && !meta.merged_into) return null;
    // taken apart since: the one made then goes by its number
    const next = meta.moved_to ?? meta.merged_into;
    if (!next) return null;
    id = next;
  }
  return null;
}
