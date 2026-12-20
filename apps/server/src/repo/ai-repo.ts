// What the AI steps cost today (docs/06 §2.4; 设置 → 全局 AI 「运行情况」), from the usage the model proxy
// counted for each step (only AI steps report one).
import { sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';

export async function aiUsageToday(tx: Tx, timezone: string) {
  const r = await tx.execute<{ requests: number; failed: number; ms: number; timed: number }>(sql`
    select coalesce(sum((u->>'requests')::int), 0)::int as requests,
           coalesce(sum((u->>'failed')::int), 0)::int as failed,
           coalesce(sum((u->>'ms')::bigint), 0)::float8 as ms,
           coalesce(sum((u->>'requests')::int) filter (where u ? 'ms'), 0)::int as timed
      from (select structured_output->'usage' as u from node_runs
             where structured_output ? 'usage'
               and finished_at >= date_trunc('day', now() at time zone ${timezone})
                                  at time zone ${timezone}) x
     where jsonb_typeof(u) = 'object'`);
  return r.rows[0]!;
}

/**
 * The AI steps of the visible tickets since a time, with the model and what the proxy counted for
 * each (06 §12, Token cost plugin). RLS keeps it to the transaction's projects.
 */
export async function aiRunsSince(tx: Tx, since: string) {
  const r = await tx.execute<{
    ticket_id: string;
    ticket_no: string;
    title: string;
    round_no: number;
    model: string;
    input: number;
    output: number;
    cache_read: number;
    at: Date | string;
  }>(sql`
    select t.id as ticket_id,
           coalesce(t.external_key, 'M-' || t.seq_no::text, '') as ticket_no, t.title, r.round_no,
           coalesce(n.structured_output->>'model', '') as model,
           coalesce((n.structured_output->'usage'->>'input')::bigint, 0)::float8 as input,
           coalesce((n.structured_output->'usage'->>'output')::bigint, 0)::float8 as output,
           coalesce((n.structured_output->'usage'->>'cacheRead')::bigint, 0)::float8 as cache_read,
           coalesce(n.finished_at, n.started_at, n.created_at) as at
      from node_runs n
      join rounds r on r.flow_instance_id = n.flow_instance_id and r.deleted_at is null
      join tickets t on t.id = r.ticket_id and t.deleted_at is null
     where n.structured_output ? 'usage'
       and jsonb_typeof(n.structured_output->'usage') = 'object'
       and coalesce(n.finished_at, n.started_at, n.created_at) >= ${since}::timestamptz
     order by at`);
  return r.rows.map((x) => ({ ...x, at: new Date(x.at).toISOString() }));
}

/** The AI colleague's answers of the transaction's workspace since a time, summed by day and model. */
export async function assistantUsageSince(tx: Tx, since: string, timezone: string) {
  const r = await tx.execute<{
    day: string;
    model: string;
    input: number;
    output: number;
    cache_read: number;
  }>(sql`
    select day::text as day, model, input::float8 as input, output::float8 as output,
           cache_read::float8 as cache_read
      from app_assistant_usage(${since}::timestamptz, ${timezone})
     order by day`);
  return r.rows;
}

/**
 * What an AI step's task sessions used since the step started (AC6-7a): the model answers summed, the
 * model of the last one and the Skills it read with read_skill. Through app_ai_step_usage, which reads
 * the sessions' totals only: the step may be finished by someone else than the sessions' owner.
 */
export async function aiStepUsage(tx: Tx | Orm, ticketId: string, since: Date) {
  const r = await tx.execute<{
    requests: number;
    failed: number;
    input: number;
    output: number;
    cache_read: number;
    model: string | null;
    skills_read: string[];
  }>(sql`
    select requests, failed, input::float8 as input, output::float8 as output,
           cache_read::float8 as cache_read, model, skills_read
      from app_ai_step_usage(${ticketId}::uuid, ${since.toISOString()}::timestamptz)`);
  const u = r.rows[0];
  if (!u?.requests) return null;
  return {
    usage: {
      requests: u.requests,
      failed: u.failed,
      input: u.input,
      output: u.output,
      cacheRead: u.cache_read,
    },
    model: u.model,
    skillsRead: u.skills_read,
  };
}

/**
 * 统计单个 AI 会话自 since 以来的模型调用用量与实际使用的模型名（06 §17.1 第 7 条，照 aiStepUsage 口径）。
 */
export async function aiSessionUsage(tx: Tx | Orm, sessionId: string, since: Date) {
  const r = await tx.execute<{
    requests: number;
    failed: number;
    input: number;
    output: number;
    cache_read: number;
    cache_write: number;
    model: string | null;
  }>(sql`
    with m as (
      select e.record->'model'->0 as message
      from ai_record_entries e
      join ai_sessions s
        on s.workspace_id = e.workspace_id and s.durable_session_id = e.durable_session_id
      where s.id = ${sessionId}::uuid
        and e.record->>'kind' = 'pi.assistant'
        and to_timestamp((e.record->'model'->0->>'timestamp')::float8 / 1000) >= ${since.toISOString()}::timestamptz
    )
    select count(*)::int as requests,
           (count(*) filter (where m.message->>'stopReason' in ('error', 'aborted')))::int as failed,
           coalesce(sum((m.message->'usage'->>'input')::bigint), 0)::float8 as input,
           coalesce(sum((m.message->'usage'->>'output')::bigint), 0)::float8 as output,
           coalesce(sum((m.message->'usage'->>'cacheRead')::bigint), 0)::float8 as cache_read,
           coalesce(sum((m.message->'usage'->>'cacheWrite')::bigint), 0)::float8 as cache_write,
           (select x.message->>'model' from m x
             order by (x.message->>'timestamp')::float8 desc limit 1) as model
    from m`);
  const u = r.rows[0];
  if (!u?.requests) return null;
  return {
    usage: {
      requests: u.requests,
      failed: u.failed,
      input: u.input,
      output: u.output,
      cacheRead: u.cache_read,
      cacheWrite: u.cache_write,
    },
    model: u.model,
  };
}
