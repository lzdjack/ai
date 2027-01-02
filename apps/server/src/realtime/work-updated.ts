// 任务列表变了（docs/10 §17.16 第 21 条）：不另记一份变更，从工作区的变更流和本人的变更流里认出来，只说是哪个项目。
import type { WsEnvelope } from '@cloudcraft/core-protocol';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Orm } from '../db/client.ts';
import { aiSessions, aiTasks, tickets } from '../db/schema/index.ts';

/** 变了会动到列表的：单子、还没变成单的问题、谁看得到哪些项目 */
const ENTITIES = ['ticket', 'ticket_request', 'member', 'role', 'org_unit'];

type Places = (string | null)[];

export const ofChanges = (rows: { entity: string; projectId: string | null }[]): Places => [
  ...new Set(rows.flatMap((r) => (ENTITIES.includes(r.entity) ? [r.projectId] : []))),
];

/** 本人的任务、项目对话：在做、停下、有卡在等 */
export async function ofSessions(orm: Orm, rows: { ref: string | null }[]): Promise<Places> {
  const ids = rows.flatMap((r) => r.ref ?? []);
  if (!ids.length) return [];
  const found = await orm
    .selectDistinct({
      id: sql<
        string | null
      >`coalesce(${aiSessions.projectId}, ${aiTasks.projectId}, ${tickets.projectId})`,
    })
    .from(aiSessions)
    .leftJoin(aiTasks, eq(aiTasks.id, aiSessions.taskId))
    .leftJoin(tickets, eq(tickets.id, aiTasks.workItemId))
    .where(and(inArray(aiSessions.id, ids), inArray(aiSessions.kind, ['task', 'project'])));
  return found.map((x) => x.id);
}

export const workUpdated = (places: Places): string[] =>
  places.map((project_id) =>
    JSON.stringify({
      v: 1,
      op: 'work_updated',
      ts: new Date().toISOString(),
      data: { project_id },
    } satisfies WsEnvelope),
  );
