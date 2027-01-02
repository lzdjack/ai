// Ticket numbers (docs/06 §2.3 workspace_counters): one UPDATE … RETURNING, no gaps from races.
import { PHASE_OF_STATUS, TICKET_STATUSES, type ItemPhase } from '@cloudcraft/core-protocol';
import { projects, tickets } from '../db/schema/index.ts';
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';

export async function nextTicketNo(tx: Tx, workspaceId: string): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    insert into workspace_counters (workspace_id, counter_type, next_val)
    values (${workspaceId}::uuid, 'ticket', 2)
    on conflict (workspace_id, counter_type) do update set next_val = workspace_counters.next_val + 1
    returning (next_val - 1)::int as n`);
  return r.rows[0]!.n;
}

/**
 * The tickets among `ids` whose change an emergency rollback took off production (the list's
 * 「正式已回滚」): the same rule as the delivery view's `rolled_back.covers_ticket` — the ticket's
 * release is live there, the environment's latest done rollback came after it, no release went
 * live after the rollback, and the version it went back to is not this ticket's release or a later
 * one.
 */
export async function ticketsRolledBack(tx: Tx, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const live = sql`('effective', 'effective_pending_retest', 'stale_needs_upgrade')`;
  const r = await tx.execute<{ id: string }>(sql`
    select distinct mine.ticket_id as id
      from release_tasks mine
      join environments e on e.id = mine.environment_id and e.env_tier = 'production'
      join lateral (
        select rb.finished_at, rb.target_snapshot from rollbacks rb
         where rb.environment_id = mine.environment_id and rb.status = 'done'
           and rb.finished_at is not null
         order by rb.finished_at desc limit 1) rb on true
     where mine.ticket_id in (${sql.join(
       ids.map((x) => sql`${x}::uuid`),
       sql`, `,
     )})
       and mine.status in ${live}
       and rb.finished_at > mine.updated_at
       and not exists (
         select 1 from release_tasks later
          where later.environment_id = mine.environment_id and later.status in ${live}
            and later.updated_at >= rb.finished_at)
       and not exists (
         select 1 from release_tasks back
          where back.environment_id = mine.environment_id and back.status in ${live}
            and back.updated_at >= mine.updated_at
            and ((rb.target_snapshot ->> 'commit') = back.build_commit
              or (rb.target_snapshot ->> 'version') = back.version))`);
  return new Set(r.rows.map((x) => x.id));
}

/**
 * Which of the four phases an item is in (10 §8.5): the one place it is worked out, never stored. It goes by
 * the status; an approved one waits for a person unless its delivery runs with no step of it waiting for one.
 */
export const phaseSql = sql<ItemPhase>`case
  when tickets.status = 'approved' and not exists (
    select 1 from flow_instances fi
     where fi.ticket_id = tickets.id and fi.kind = 'delivery' and fi.status = 'running'
       and not exists (select 1 from node_runs nr
         where nr.flow_instance_id = fi.id and nr.status = 'waiting_human')) then 'waiting'
  ${sql.raw(TICKET_STATUSES.map((s) => `when tickets.status = '${s}' then '${PHASE_OF_STATUS[s]}'`).join(' '))} end`;

/**
 * The ticket's fix is where people use it: live on production; or, for a flow that releases nothing to
 * production, merged into main in every repository it changes (06 §17.1 第 4 条).
 */
export const deliveredSql = sql<boolean>`(exists (
    select 1 from release_tasks rt join environments e on e.id = rt.environment_id
     where rt.ticket_id = tickets.id and rt.deleted_at is null
       and e.env_tier = 'production' and rt.status = 'effective')
  or coalesce((
    select not bool_or(n.step in ('prod_build', 'prod_release'))
           and bool_or(n.step = 'main_mr_merge')
           and bool_and(n.step <> 'main_mr_merge' or exists (
             select 1 from merge_requests mr
              where mr.flow_instance_id = fi.id and mr.direction = 'to_main' and mr.state = 'merged'
                and mr.deleted_at is null and mr.repo_id::text = n.repo))
      from (select f.id, f.plan from flow_instances f
             where f.ticket_id = tickets.id and f.kind = 'delivery'
             order by f.created_at desc limit 1) fi
      cross join lateral (
        select split_part(x->>'key', '@', 1) as step, x->'config'->>'repo_id' as repo
          from jsonb_array_elements(fi.plan->'nodes') x
         where coalesce(x->'skip', 'null'::jsonb) = 'null'::jsonb) n), false))`;

export async function phasesOf(tx: Tx, ids: string[]) {
  if (!ids.length) return new Map<string, ItemPhase>();
  const rows = await tx
    .select({ id: tickets.id, phase: phaseSql })
    .from(tickets)
    .where(inArray(tickets.id, ids));
  return new Map(rows.map((r) => [r.id, r.phase]));
}

export function ticketGroups(tx: Tx, where: SQL | undefined, group: string, days: number) {
  const since = new Date(Date.now() - days * 86400000);
  const key =
    group === 'project'
      ? tickets.projectId
      : group === 'priority'
        ? tickets.priority
        : group === 'phase'
          ? phaseSql
          : group === 'kind'
            ? tickets.kind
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
