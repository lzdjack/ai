// Raw reads behind 设置 → 项目 → 截图和录像保留 (06 §2.10): what a project keeps and what would go.
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';

// the kinds a project's keeping time applies to; failure traces have their own fixed time
const KINDS = sql`e.kind in ('screenshot', 'video', 'replay') and e.storage_state = 'active'`;

/**
 * Screenshots, videos and replays a project still keeps; with a keeping time, only those a cleanup
 * would delete now (the same rule as sys_purge_project_evidence, without the purge hour).
 */
export async function evidenceUsage(
  tx: Tx,
  projectId: string,
  keep?: { keep_days: number; keep_from: 'ticket_end' | 'captured' },
) {
  const from = keep?.keep_from === 'captured' ? sql`e.created_at` : sql`t.closed_at`;
  const due = keep
    ? sql`${from} < now() - make_interval(days => ${keep.keep_days}::int)`
    : sql`true`;
  const r = await tx.execute<{
    screenshots: number;
    videos: number;
    bytes: string;
    tickets: number;
    oldest_at: Date | null;
  }>(sql`
    select count(*) filter (where e.kind = 'screenshot')::int as screenshots,
           count(*) filter (where e.kind = 'video')::int as videos,
           coalesce(sum(e.size_bytes), 0)::text as bytes,
           count(distinct r.ticket_id)::int as tickets,
           min(e.created_at) as oldest_at
    from evidences e
    left join rounds r on r.id = e.round_id
    left join tickets t on t.id = r.ticket_id
    where e.project_id = ${projectId} and ${KINDS} and ${due}`);
  const row = r.rows[0]!;
  return { ...row, bytes: Number(row.bytes) };
}
