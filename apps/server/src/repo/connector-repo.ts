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
      select provider_connector_id, 'release', id, project_id
        from release_configs where deleted_at is null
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
