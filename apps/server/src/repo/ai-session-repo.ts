// 项目对话跟着项目走（docs/10 §17.16 第 3 条）：每次都按现在看不看得到那个项目算。离开项目、项目删了就当没有这段
// 对话，回来了还是原来那段。projects 的行级规则按调用的人过滤，所以读得到就是看得到。
import type { AiSessionKind } from '@cloudcraft/core-protocol';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { aiSessions, projects } from '../db/schema/index.ts';

/** 这几种对话里能交给项目、能看代码 */
const PASSES_ON: readonly AiSessionKind[] = ['main', 'outside', 'project'];
export const passesOn = (kind: AiSessionKind, byKey: boolean): boolean =>
  PASSES_ON.includes(kind) || (kind === 'topic' && byKey);

/** 不是项目对话，或者现在看得到那个项目；接在查 ai_sessions 的条件里 */
export const inSeenProject = sql<boolean>`(${aiSessions.projectId} is null or exists (
  select 1 from projects seen where seen.id = ${aiSessions.projectId} and seen.deleted_at is null))`;

/** 对话叫什么：项目对话用项目现在的名字 */
export const sessionTitle = sql<string | null>`coalesce(${aiSessions.title}, (
  select seen.name from projects seen where seen.id = ${aiSessions.projectId} and seen.deleted_at is null))`;

/** 现在看得到的一个项目；看不到的、删了的、不存在的都没有 */
export async function seenProject(tx: Tx | Orm, projectId: string) {
  const [p] = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)));
  return p;
}

/** 本人在这个项目里的那段对话；看不看得到项目由调用的先查 */
export async function projectSessionOf(tx: Tx | Orm, userId: string, projectId: string) {
  const [s] = await tx
    .select()
    .from(aiSessions)
    .where(
      and(
        eq(aiSessions.kind, 'project'),
        eq(aiSessions.ownerUserId, userId),
        eq(aiSessions.projectId, projectId),
        isNull(aiSessions.deletedAt),
      ),
    );
  return s;
}

/** 这段对话是哪个项目的；不是项目对话没有 */
export async function projectOfSession(tx: Tx | Orm, sessionId: string): Promise<string | null> {
  const [s] = await tx
    .select({ projectId: aiSessions.projectId })
    .from(aiSessions)
    .where(eq(aiSessions.id, sessionId));
  return s?.projectId ?? null;
}
