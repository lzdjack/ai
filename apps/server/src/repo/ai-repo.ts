// AI 会话和用量的库读写：会话列表变了时写用户级变更（docs/06 §16.3）；AI 步骤用了多少（docs/06 §2.4，
// 设置 → 全局 AI「运行情况」），按模型代理给每一步计的数算，只有 AI 步骤有。
import type { HostUsageSource, UserChangeKind } from '@cloudcraft/core-protocol';
import { eq, sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { aiSessions, userChanges } from '../db/schema/index.ts';

/**
 * 会话列表里的样子变了：在让它变的那个事务里告诉会话主人的各个端（06 §16.3 user_changes），提交后由中继推出去。
 * 团队同事的会话没有主人，不推。
 */
export async function sessionChanged(tx: Tx | Orm, sessionId: string, ...kinds: UserChangeKind[]) {
  if (!kinds.length) return;
  const [s] = await tx
    .select({ workspaceId: aiSessions.workspaceId, userId: aiSessions.ownerUserId })
    .from(aiSessions)
    .where(eq(aiSessions.id, sessionId));
  const userId = s?.userId;
  if (!userId) return;
  await tx
    .insert(userChanges)
    .values(kinds.map((kind) => ({ workspaceId: s.workspaceId, userId, kind, refId: sessionId })));
}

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
export async function aiRunsSince(tx: Tx, since: string, ticketId?: string) {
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
       and (${ticketId ?? null}::uuid is null or t.id = ${ticketId ?? null}::uuid)
     order by at`);
  return r.rows.map((x) => ({ ...x, at: new Date(x.at).toISOString() }));
}

/** What the transaction's workspace used outside tickets since a time, summed by day, source and model. */
export async function assistantUsageSince(tx: Tx, since: string, timezone: string) {
  const r = await tx.execute<{
    day: string;
    source: HostUsageSource;
    model: string;
    input: number;
    output: number;
    cache_read: number;
  }>(sql`
    select day::text as day, source, model, input::float8 as input, output::float8 as output,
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
export async function aiStepUsage(
  tx: Tx | Orm,
  ticketId: string,
  kind: 'code' | 'acceptance',
  since: Date,
) {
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
      from app_ai_step_usage(${ticketId}::uuid, ${kind}, ${since.toISOString()}::timestamptz)`);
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
 * 统计单个 AI 会话自 since 以来的模型调用用量与实际使用的模型名（06 §17.1 第 7 条），和 aiStepUsage 同一个
 * SQL 函数（app_ai_usage）读 pi 的回答记录；按当前身份的权限读。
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
    select requests, failed, input::float8 as input, output::float8 as output,
           cache_read::float8 as cache_read, cache_write::float8 as cache_write, model
      from app_ai_usage(array[${sessionId}::uuid], ${since.toISOString()}::timestamptz)`);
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
