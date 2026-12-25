// 每份 Skill 正在用在哪、最近一次用是什么时候（docs/06 §16.20.1 第 5、8 条）：都从实际引用现算，不存。
// 要数全就在 withAllProjects 里调；返回的只有个数和时间，不带项目、流程、定时的名字。
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';

const uuids = (ids: readonly string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`;

/** 几个项目修单时用、几个项目的流程节点挂着、几个定时照它做 */
export async function skillUseCounts(tx: Tx, ids: readonly string[]) {
  if (!ids.length)
    return new Map<string, { projects: number; workflows: number; schedules: number }>();
  const { rows } = await tx.execute<{
    id: string;
    projects: number;
    workflows: number;
    schedules: number;
  }>(sql`
    select s.id,
      (select count(*)::int from projects p
         left join project_skills ps
           on ps.project_id = p.id and ps.skill_id = s.id and ps.deleted_at is null
        where p.deleted_at is null and s.status = 'active'
          and case when s.project_id is null then coalesce(ps.enabled, s.default_on)
                   else p.id = s.project_id end) as projects,
      (select count(distinct t.project_id)::int from workflow_templates t
         join workflow_nodes n on n.version_id = t.current_version_id
         cross join lateral jsonb_array_elements(n.skill_bindings->'skills') m
        where t.deleted_at is null and m->>'skill_id' = s.id::text) as workflows,
      coalesce(sc.n, 0) as schedules
    from skills s left join app_skill_schedules() sc on sc.skill_id = s.id
    where s.id = any(${uuids(ids)})`);
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * `since` 以来最近一次用：修单的一步加载或读过、分诊照过、搭界面存过照它搭的一版、定时到点跑过。
 * 更早用过的不返回：几张流水表一直在长，只按时间索引读这一段。
 */
export async function skillLastUsed(
  tx: Tx,
  ids: readonly string[],
  since: Date,
): Promise<Map<string, Date>> {
  if (!ids.length) return new Map();
  const from = sql`${since.toISOString()}::timestamptz`;
  const { rows } = await tx.execute<{ id: string; at: string | Date }>(sql`
    select id, max(at) as at from (
      select v.skill_id as id, r.finished_at as at
        from node_runs r
        cross join lateral jsonb_array_elements(r.used_skill_versions) u
        join skill_versions v on v.id = (u->>'version_id')::uuid
        where r.used_skill_versions <> '[]'::jsonb and r.finished_at >= ${from}
      union all
      select skill_id, started_at from triage_results where started_at >= ${from}
      union all
      select skill_id, created_at from ui_layout_versions where created_at >= ${from}
      union all
      select skill_id, last_at from app_skill_schedules() where last_at >= ${from}
    ) x
    where id = any(${uuids(ids)})
    group by id`);
  return new Map(rows.map((r) => [r.id, new Date(r.at)]));
}
