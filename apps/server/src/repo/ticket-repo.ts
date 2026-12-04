// Ticket numbers (docs/06 §2.3 workspace_counters): one UPDATE … RETURNING, no gaps from races.
import { sql } from 'drizzle-orm';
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
