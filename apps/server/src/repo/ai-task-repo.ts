// 任务详情从会话记录里读的两样（docs/06 §16.2 D6）：任务单（会话的第一条输入）和电脑写文件时记下的行数。
// 以会话主人的身份读：隔离策略只放出他自己的记录。
import {
  AI_TASK_BRIEF_ENTRY,
  type AiFileChange,
  type AiTaskBrief,
} from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';

/** 这个写入单位里的任务单；子任务、重开都只有第一份算数 */
export async function taskBriefOf(tx: Tx | Orm, durableSessionId: string) {
  const r = await tx.execute<{ data: AiTaskBrief }>(sql`
    select record->'data' as data from ai_record_entries
     where durable_session_id = ${durableSessionId} and record->>'kind' = ${AI_TASK_BRIEF_ENTRY}
     order by id limit 1`);
  return r.rows[0]?.data ?? null;
}

/** 每个文件改了多少行：电脑写文件时按前后内容算的（computer_write_file、computer_edit_file 的结果） */
export async function taskFileChanges(
  tx: Tx | Orm,
  durableSessionId: string,
): Promise<AiFileChange[]> {
  const r = await tx.execute<AiFileChange>(sql`
    select c->>'path' as path, sum((c->>'added')::int)::int as added,
           sum((c->>'removed')::int)::int as removed
      from (select record->'model'->0->'details'->'change' as c from ai_record_entries
             where durable_session_id = ${durableSessionId} and record->>'kind' = 'pi.tool-result'
               and record->'model'->0->'details'->'change' is not null) x
     group by c->>'path'
     order by c->>'path'`);
  return r.rows;
}
