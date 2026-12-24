// 没负责人的单自己找一个（docs/06 §16.20.1 U5）：项目没改设置（no_owner_policy = auto）时，先取最像的候选人，没有就取
// 能审这个项目的人里最近处理过单的；算给了谁就通知谁。一个都没有返回 null，单子排 waiting_owner。
import { grants } from '@cloudcraft/core-protocol';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import {
  projects,
  ticketAssignees,
  type tickets,
  users,
  workspaceMembers,
} from '../db/schema/index.ts';
import { recordEvent } from '../db/write.ts';
import { findSimilarTicketsRepo, suggestAssigneesRepo } from '../repo/triage-repo.ts';
import { tr } from './i18n.ts';
import { permissionsOf } from './iam-service.ts';
import { notify } from './notify-service.ts';
import { canSeeProject, ownerOf } from './ticket-owner.ts';
import { ticketNo } from './ticket-service.ts';

/** 以谁的身份开修：已有的负责人、兜底人；都没有就按项目设置算一个，写进工单并通知他 */
export async function findOwner(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof tickets.$inferSelect,
): Promise<string | null> {
  const known = await ownerOf(tx, t);
  if (known) return known;
  const [project] = await tx
    .select({ policy: projects.noOwnerPolicy })
    .from(projects)
    .where(eq(projects.id, t.projectId));
  if (project?.policy !== 'auto') return null;
  const similar = await findSimilarTicketsRepo(tx, t);
  const { candidates } = await suggestAssigneesRepo(
    tx,
    ctx.workspaceId,
    t,
    t.projectId,
    similar.map((x) => x.ticket_id),
  );
  const userId = candidates[0]?.user_id ?? (await lastReviewer(tx, t.projectId));
  if (!userId) return null;
  const [added] = await tx
    .insert(ticketAssignees)
    .values({
      workspaceId: ctx.workspaceId,
      projectId: t.projectId,
      ticketId: t.id,
      userId,
      source: 'likely',
    })
    .returning({ id: ticketAssignees.id });
  await recordEvent(tx, ctx, {
    action: 'bind_change',
    entityType: 'ticket_assignees',
    entityId: added!.id,
    projectId: t.projectId,
    after: { ticket_id: t.id, user_id: userId, source: 'likely' },
  });
  await notify(tx, ctx, userId, {
    eventType: 'ticket_assigned',
    dedupeKey: `ticket_assigned:${t.id}`,
    refType: 'ticket',
    refId: t.id,
    title: tr('notify.ticket_likely.title', { no: t.externalKey ?? ticketNo(t.seqNo) }),
    body: t.title,
  });
  return userId;
}

/** 能审这个项目的在职成员里，最近处理过单的在前；都没处理过的按进空间的先后 */
async function lastReviewer(tx: Tx, projectId: string): Promise<string | null> {
  const people = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        eq(workspaceMembers.status, 'active'),
        eq(workspaceMembers.accountType, 'human'),
        isNull(workspaceMembers.deletedAt),
      ),
    )
    .orderBy(
      sql`(select max(a.created_at) from ticket_assignees a
        where a.user_id = ${workspaceMembers.userId} and a.deleted_at is null) desc nulls last`,
      workspaceMembers.createdAt,
    );
  for (const p of people)
    if (
      (await canSeeProject(tx, p.userId, projectId)) &&
      grants(await permissionsOf(tx, p.userId, projectId), 'core:tickets:review')
    )
      return p.userId;
  return null;
}
