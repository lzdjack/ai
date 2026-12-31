// AI 用量的合计（docs/10 §12.5）。只有数字；谁能看由调用的接口定。
import { AI_LIMIT_DEFAULTS } from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';

/** 整个空间这个月、这个人今天用了多少（新读的加写出来的），和现在是哪个月、哪一天 */
export async function tokensSoFar(tx: Tx | Orm, workspaceId: string, userId: string | null) {
  const r = await tx.execute<{ month: number; day: number; month_of: string; day_of: string }>(sql`
    with t as (
      select w.timezone as tz, date_trunc('month', now() at time zone w.timezone) as m,
             date_trunc('day', now() at time zone w.timezone) as d
        from workspaces w where w.id = ${workspaceId}::uuid)
    select coalesce(sum(u.input + u.output), 0)::float8 as month,
           coalesce(sum(u.input + u.output) filter (
             where u.user_id = ${userId}::uuid and u.created_at >= t.d at time zone t.tz), 0)::float8 as day,
           to_char(t.m, 'YYYY-MM') as month_of, to_char(t.d, 'YYYY-MM-DD') as day_of
      from t left join ai_usage u
        on u.workspace_id = ${workspaceId}::uuid and u.created_at >= t.m at time zone t.tz
     group by t.m, t.d`);
  const x = r.rows[0]!;
  return { month: x.month, day: x.day, monthOf: x.month_of, dayOf: x.day_of };
}

/** 还没轮到的会话前面有几个、大约多少秒（docs/10 §12.8）；没在等是空，估不出时间 `seconds` 是空 */
export async function aiLine(
  tx: Tx | Orm,
  sessionId: string,
): Promise<{ ahead: number; seconds: number | null } | null> {
  const r = await tx.execute<{ ahead: number; seconds: number | null }>(
    sql`select ahead, seconds from app_ai_line(${sessionId}::uuid, ${AI_LIMIT_DEFAULTS.at_once}::int)`,
  );
  return r.rows[0] ?? null;
}
