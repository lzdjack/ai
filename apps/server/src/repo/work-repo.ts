// 统一任务列表要的单子事实（docs/10 §17.16 第 19 条）：一次查一批，只取判断要用的几样；分到哪一组由
// service/work-service.ts 说。
import { ROUND_STOPPED } from '@cloudcraft/core-protocol';
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { deliveredSql } from './ticket-repo.ts';

export interface WorkTicket {
  id: string;
  /** 给人看的单号：原平台上的，没有就是我们自己的 */
  no: string | null;
  title: string;
  status: string;
  close_reason: string | null;
  project_id: string;
  project_name: string;
  created_by: string | null;
  connector_id: string | null;
  external_key: string | null;
  source_url: string | null;
  /** 原平台上提的人 */
  reporter: string | null;
  recalled: boolean;
  closed_at: string | null;
  updated_at: string;
  /** 修它的人，先派的在前 */
  fixers: string[];
  round_no: number;
  round_status: string | null;
  queue_reason: string | null;
  help_reason: string | null;
  stopped: boolean;
  flow_id: string | null;
  taken_by: string | null;
  /** 自己接手改的那一轮交上来了，还在检查 */
  checking: boolean;
  decided: number;
  confirming: boolean;
  /** 在请提的人补充 */
  asking_reporter: boolean;
  delivered: boolean;
  /** 现在这一轮还在发布 */
  releasing: boolean;
}

/** 还没完的：没关掉；通过了又用得上的，只有还在等人回原单确认、或者发布没走完的才算 */
export const openTicketSql = sql`(tickets.status <> 'done' and not (
  tickets.status = 'approved' and ${deliveredSql}
  and not exists (select 1 from platform_confirms pc
    where pc.ticket_id = tickets.id and pc.status = 'pending' and pc.deleted_at is null)
  and not exists (select 1 from flow_instances fi
    where fi.ticket_id = tickets.id and fi.kind = 'delivery' and fi.status = 'running')))`;

export async function workTickets(
  tx: Tx,
  where: SQL,
  page?: { limit: number },
): Promise<WorkTicket[]> {
  const r = await tx.execute<Record<string, unknown>>(sql`
    select tickets.id, coalesce(tickets.external_key, tickets.no) as no, tickets.title, tickets.status,
           tickets.close_reason, tickets.project_id, p.name as project_name, tickets.created_by,
           tickets.connector_id, tickets.external_key, tickets.source_url,
           case when tickets.connector_id is not null
             then tickets.source_snapshot->>'reporter' end as reporter,
           tickets.source_recalled_at is not null and tickets.source_recall_kept_at is null as recalled,
           tickets.closed_at, tickets.updated_at,
           coalesce((select array_agg(a.user_id::text order by a.created_at, a.id)
             from ticket_assignees a
            where a.ticket_id = tickets.id and a.deleted_at is null), '{}') as fixers,
           tickets.current_round as round_no, r.status as round_status, r.queue_reason,
           case when tickets.status = 'needs_help' then r.help_reason end as help_reason,
           coalesce(r.status = 'stopped' and r.help_reason = ${ROUND_STOPPED}, false) as stopped,
           r.flow_instance_id as flow_id,
           case when r.executor_type = 'human' then r.taken_over_by end as taken_by,
           r.executor_type = 'human' and r.status = 'fixing' and exists (select 1 from node_runs nr
             where nr.flow_instance_id = r.flow_instance_id
               and nr.status in ('pending', 'running')) as checking,
           case when tickets.status = 'in_review'
             then coalesce(jsonb_array_length(r.delivery_payload->'decisions'), 0) else 0 end as decided,
           exists (select 1 from platform_confirms pc
             where pc.ticket_id = tickets.id and pc.status = 'pending'
               and pc.deleted_at is null) as confirming,
           tickets.status <> 'done' and exists (select 1 from info_requests ir
             where ir.ticket_id = tickets.id and ir.status = 'sent'
               and ir.deleted_at is null) as asking_reporter,
           tickets.status in ('approved', 'done') and ${deliveredSql} as delivered,
           tickets.status = 'approved' and exists (select 1 from flow_instances fi
             where fi.round_id = r.id and fi.kind = 'delivery' and fi.status = 'running') as releasing
      from tickets
      join projects p on p.id = tickets.project_id and p.deleted_at is null
      left join rounds r on r.ticket_id = tickets.id and r.round_no = tickets.current_round
     where tickets.deleted_at is null and ${where}
     order by tickets.updated_at desc, tickets.id
     ${page ? sql`limit ${page.limit}` : sql``}`);
  return r.rows.map(
    (x) =>
      ({
        ...x,
        checking: x.checking === true,
        updated_at: new Date(x.updated_at as string).toISOString(),
        closed_at: x.closed_at ? new Date(x.closed_at as string).toISOString() : null,
      }) as unknown as WorkTicket,
  );
}

/** 这几张单什么时候发到正式环境的 */
export async function releasedAt(tx: Tx, ids: string[]): Promise<Map<string, Date>> {
  if (!ids.length) return new Map();
  const r = await tx.execute<{ id: string; at: string }>(sql`
    select rt.ticket_id as id, max(rt.updated_at) as at
      from release_tasks rt join environments e on e.id = rt.environment_id
     where rt.ticket_id = any(${sql.param(ids)}::uuid[]) and rt.deleted_at is null
       and e.env_tier = 'production' and rt.status = 'effective'
     group by rt.ticket_id`);
  return new Map(r.rows.map((x) => [x.id, new Date(x.at)]));
}

/** 看的人看得到的每个项目：谁也看得到它（先加进来的在前），单子最近一次有动静 */
export async function projectFacts(tx: Tx) {
  const r = await tx.execute<{
    id: string;
    people: { id: string; name: string }[];
    at: string;
  }>(sql`
    with seers as (
      select u.id, u.display_name as name, m.created_at as since, app_visible_to(m.user_id) as sees
        from workspace_members m join users u on u.id = m.user_id
       where m.status = 'active' and m.deleted_at is null)
    select p.id,
           coalesce((select json_agg(json_build_object('id', s.id, 'name', s.name)
               order by s.since, s.id)
             from seers s where p.id = any(s.sees)), '[]'::json) as people,
           greatest(p.created_at, (select max(t.updated_at) from tickets t
             where t.project_id = p.id and t.deleted_at is null),
             (select max(s.updated_at) from ai_sessions s
             where s.project_id = p.id and s.deleted_at is null)) as at
      from projects p
     where p.deleted_at is null`);
  return r.rows;
}
