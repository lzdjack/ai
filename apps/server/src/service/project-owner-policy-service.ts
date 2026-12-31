// 设置 → 项目 → 没负责人的单（docs/06 §16.18.2、§16.18.3、§16.18.9）：
// auto（默认，系统自己算给最像的人，§16.20.1 U5）、wait（排队等认领 waiting_owner）或 fallback（先交给指定
// 项目成员）；改成 auto、fallback 时，把该项目下已在 waiting_owner 排队的第 1 轮一起放行。
import {
  grants,
  type ProjectNoOwnerPolicy,
  type ProjectNoOwnerPolicyView,
  type SaveProjectNoOwnerPolicyRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { projects, users } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { activeMember } from './org-service.ts';
import { startWaitingOwnerRoundsForProject } from './ticket-service.ts';
import { canSeeProject } from './ticket-owner.ts';

const MANAGE = 'core:projects:manage';

async function projectOf(tx: Tx, projectId: string) {
  const [p] = await tx
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)));
  if (!p) throw new ApiFailure(404, 'project.not_found');
  return p;
}

/** How it is handled, in words; {name} is who gets them. */
export async function noOwnerText(tx: Tx, policy: string, ownerId: string | null) {
  const [owner] = ownerId
    ? await tx.select({ name: users.displayName }).from(users).where(eq(users.id, ownerId))
    : [];
  return tr(`set.no_owner.detail_${policy}`, { name: owner?.name ?? '' });
}

async function viewOf(
  tx: Tx,
  userId: string,
  p: typeof projects.$inferSelect,
): Promise<ProjectNoOwnerPolicyView> {
  const [owner] = p.fallbackOwnerUserId
    ? await tx
        .select({ name: users.displayName })
        .from(users)
        .where(eq(users.id, p.fallbackOwnerUserId))
    : [];
  return {
    rev: p.rev,
    policy: p.noOwnerPolicy as ProjectNoOwnerPolicy,
    fallback_owner_user_id: p.fallbackOwnerUserId,
    fallback_owner_name: owner?.name ?? null,
    can_manage: grants(await permissionsOf(tx, userId, p.id), MANAGE),
  };
}

export function getProjectNoOwnerPolicy(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
): Promise<ProjectNoOwnerPolicyView> {
  return inWorkspace(db, userId, ws, async (tx) =>
    viewOf(tx, userId, await projectOf(tx, projectId)),
  );
}

/** With `fallback` it takes somebody who works here and sees the project. */
export async function fallbackOwnerFits(
  tx: Tx,
  projectId: string,
  req: SaveProjectNoOwnerPolicyRequest,
) {
  if (req.policy !== 'fallback') return;
  const id = req.fallback_owner_user_id;
  if (!id) throw new ApiFailure(400, 'project.fallback_owner_required');
  if (!(await activeMember(tx, id)) || !(await canSeeProject(tx, id, projectId)))
    throw new ApiFailure(422, 'project.fallback_owner_not_member');
}

export async function saveProjectNoOwnerPolicy(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  req: SaveProjectNoOwnerPolicyRequest,
): Promise<void> {
  const saved = await updateRow(
    tx,
    ctx,
    projects,
    projectId,
    {
      noOwnerPolicy: req.policy,
      fallbackOwnerUserId: req.policy === 'fallback' ? req.fallback_owner_user_id : null,
    } as never,
    { expectedRev: req.rev, merge: true },
  );
  // 照存进去的看，不照送来的：没动过的可能别人刚改过
  if (saved.noOwnerPolicy !== 'wait') {
    await startWaitingOwnerRoundsForProject(tx, ctx, projectId);
  }
}
