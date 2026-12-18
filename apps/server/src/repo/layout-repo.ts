import { and, eq, sql, type SQL } from 'drizzle-orm';
import { projects, tickets } from '../db/schema/index.ts';
import type { Tx } from '../db/client.ts';

export function ticketGroups(tx: Tx, where: SQL | undefined, group: string, days: number) {
  const since = new Date(Date.now() - days * 86400000);
  const key =
    group === 'project'
      ? tickets.projectId
      : group === 'priority'
        ? tickets.priority
        : tickets.status;
  const label = group === 'project' ? projects.name : key;
  return tx
    .select({
      key,
      label,
      created: sql<number>`count(*) filter (where ${tickets.createdAt} >= ${since})::int`,
      done: sql<number>`count(*) filter (where ${tickets.status} = 'done' and ${tickets.closedAt} >= ${since})::int`,
      sent_back: sql<number>`coalesce(sum(rejected.n),0)::int`,
    })
    .from(tickets)
    .leftJoin(projects, eq(projects.id, tickets.projectId))
    .leftJoin(
      sql`(select r.ticket_id,count(distinct r.id) n from rounds r join reviews v on r.id=v.round_id where v.result='rejected' and v.created_at >= ${since} group by r.ticket_id) rejected`,
      sql`rejected.ticket_id=${tickets.id}`,
    )
    .where(
      and(
        where,
        sql`(${tickets.createdAt} >= ${since} or (${tickets.status}='done' and ${tickets.closedAt} >= ${since}) or rejected.n>0)`,
      ),
    )
    .groupBy(key, label)
    .orderBy(label, key);
}

export function withinTickets(ids?: string[]) {
  return ids ? sql`${tickets.id} = any(${sql.param(ids)}::uuid[])` : undefined;
}
