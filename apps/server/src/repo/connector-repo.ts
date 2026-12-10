// What hangs on each connector, and which collecting ones the system refuses (设置 → 连接器).
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';

export type ConnectorUse = {
  projects: number;
  repos: number;
  release_configs: number;
  triggers: number;
};

export async function connectorUsage(tx: Tx): Promise<Map<string, ConnectorUse>> {
  const r = await tx.execute<{ id: string } & ConnectorUse>(sql`
    with used as (
      select r.connector_id as id, 'repo' as what, r.id as item, t.project_id
        from repos r
        left join repo_targets t on t.repo_id = r.id and t.deleted_at is null
       where r.deleted_at is null and r.connector_id is not null
      union all
      -- a release setting counts only while its repository is still in the project
      select c.provider_connector_id, 'release', c.id, c.project_id
        from release_configs c
        join repo_targets t on t.id = c.repo_target_id and t.deleted_at is null
       where c.deleted_at is null
      union all
      select connector_id, 'trigger', id, project_id from triggers where deleted_at is null
    )
    select id, count(distinct project_id)::int as projects,
           count(distinct item) filter (where what = 'repo')::int as repos,
           count(distinct item) filter (where what = 'release')::int as release_configs,
           count(distinct item) filter (where what = 'trigger')::int as triggers
      from used group by id`);
  return new Map(r.rows.map(({ id, ...u }) => [id, u]));
}

/** Connectors whose last finished collection was refused (401 / 403). */
export async function refusedCollectors(tx: Tx): Promise<Set<string>> {
  const r = await tx.execute<{ id: string }>(sql`
    select id from (
      select distinct on (connector_id) connector_id as id, ok, error from collect_runs
       where finished_at is not null order by connector_id, started_at desc) last
     where ok is false and error ~ '^(401|403)([^0-9]|$)'`);
  return new Set(r.rows.map((x) => x.id));
}

/**
 * Tickets not done yet that still change a repository: a round of theirs works on it, or a change
 * request of theirs on it is still open. A repository leaves the workspace only when there are none.
 */
export async function ticketsChangingRepo(tx: Tx, repoId: string): Promise<number[]> {
  const r = await tx.execute<{ seq_no: number }>(sql`
    select t.seq_no from tickets t
     where t.deleted_at is null and t.status <> 'done' and t.seq_no is not null
       and (exists (select 1 from round_repo_slices s join rounds r on r.id = s.round_id
                     where r.ticket_id = t.id and s.repo_id = ${repoId})
         or exists (select 1 from merge_requests m
                     where m.ticket_id = t.id and m.repo_id = ${repoId} and m.state = 'open'
                       and m.deleted_at is null))
     order by t.seq_no`);
  return r.rows.map((x) => x.seq_no);
}
