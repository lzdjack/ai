// Ticket numbers (docs/06 §2.3 workspace_counters): one UPDATE … RETURNING, no gaps from races.
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { HEARTBEAT_FRESH } from './runner-repo.ts';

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
 * The tickets among `ids` whose current round waits for an executor that runs its engine (按单选模型,
 * M2f-2; the list's 「等执行器」): a Bot round whose route names an engine, nothing of it taken by an
 * executor yet, and no online executor taking new work runs that engine. `since`: when the round's
 * flow started.
 */
export async function roundsWaitingEngine(
  tx: Tx,
  ids: string[],
): Promise<Map<string, { since: Date; engine_id: string; route_no: number | null }>> {
  if (!ids.length) return new Map();
  const r = await tx.execute<{
    id: string;
    since: Date;
    engine_id: string;
    route_no: number | null;
  }>(sql`
    select t.id, f.created_at as since, ai.engine_id, ai.route_no
      from tickets t
      join rounds rd on rd.ticket_id = t.id and rd.round_no = t.current_round
      join flow_instances f on f.id = rd.flow_instance_id
      join lateral (
        select n -> 'config' ->> 'engine_id' as engine_id,
               (n -> 'config' -> 'route' ->> 'no')::int as route_no
          from jsonb_array_elements(f.plan -> 'nodes') n
         where n ->> 'node_kind' = 'ai_agent' and n -> 'config' ->> 'engine_id' is not null
         limit 1) ai on true
     where t.id in (${sql.join(
       ids.map((x) => sql`${x}::uuid`),
       sql`, `,
     )})
       and t.status = 'fixing' and rd.status = 'fixing' and rd.executor_type <> 'human'
       and f.status = 'running'
       and not exists (
         select 1 from node_runs nr
          where nr.flow_instance_id = f.id and nr.executor_id is not null)
       and not exists (
         select 1 from runners r
          where r.status = 'online' and not r.drain_mode and 'bot' = any(r.runner_roles)
            and ${HEARTBEAT_FRESH} and r.host -> 'engine' ->> 'id' = ai.engine_id)`);
  return new Map(
    r.rows.map((x) => [
      x.id,
      { since: new Date(x.since), engine_id: x.engine_id, route_no: x.route_no },
    ]),
  );
}
