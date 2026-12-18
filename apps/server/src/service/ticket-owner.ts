// 工单开修负责人判定（docs/06 §16.18.9，不做兼容、去掉 created_by 兜底）：
// 1. 有负责人（ticket_assignees 第一个，任何 source）→ 以他的身份开修；
// 2. 没有，项目 no_owner_policy = 'fallback' → 以在职的 fallback_owner_user_id 开修；
// 3. 都没有 → 返回 null（排 waiting_owner，不开修）。
import type { ProjectNoOwnerPolicy } from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { projects, ticketAssignees, workspaceMembers } from '../db/schema/index.ts';

export interface OwnerInput {
  firstAssigneeId: string | null;
  noOwnerPolicy: ProjectNoOwnerPolicy;
  fallbackOwnerUserId: string | null;
}

/** 负责人三条规则的纯逻辑（单测和 ownerOf 共用） */
export function pickOwner(input: OwnerInput): string | null {
  if (input.firstAssigneeId) return input.firstAssigneeId;
  if (input.noOwnerPolicy === 'fallback' && input.fallbackOwnerUserId)
    return input.fallbackOwnerUserId;
  return null;
}

/** 项目的兜底负责人（仅当策略为 fallback 且兜底人在职时返回） */
export async function activeFallbackOwner(
  tx: Tx,
  project: { noOwnerPolicy: string; fallbackOwnerUserId: string | null },
): Promise<string | null> {
  if (project.noOwnerPolicy !== 'fallback' || !project.fallbackOwnerUserId) return null;
  const [member] = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, project.fallbackOwnerUserId),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    )
    .limit(1);
  return member?.userId ?? null;
}

/** 按三条规则查一张工单当前应该以谁的身份开修；没有负责人且没配兜底人时返回 null */
export async function ownerOf(
  tx: Tx,
  ticket: { id: string; projectId: string },
): Promise<string | null> {
  const [assignee] = await tx
    .select({ userId: ticketAssignees.userId })
    .from(ticketAssignees)
    .where(and(eq(ticketAssignees.ticketId, ticket.id), isNull(ticketAssignees.deletedAt)))
    .orderBy(asc(ticketAssignees.createdAt))
    .limit(1);
  if (assignee) return assignee.userId;

  const [project] = await tx
    .select({
      noOwnerPolicy: projects.noOwnerPolicy,
      fallbackOwnerUserId: projects.fallbackOwnerUserId,
    })
    .from(projects)
    .where(and(eq(projects.id, ticket.projectId), isNull(projects.deletedAt)))
    .limit(1);
  if (!project) return null;

  const fallback = await activeFallbackOwner(tx, project);
  return pickOwner({
    firstAssigneeId: null,
    noOwnerPolicy: project.noOwnerPolicy as ProjectNoOwnerPolicy,
    fallbackOwnerUserId: fallback,
  });
}
