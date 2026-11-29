// What the AI steps cost today (docs/06 §2.4; 设置 → 全局 AI 「运行情况」), from the usage the model proxy
// counted for each step (only AI steps report one).
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';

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
