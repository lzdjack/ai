// 设置 → 项目 → 没负责人的单（docs/06 §16.18.2、§16.18.3、§16.18.9）：
// wait（默认，排队等认领 waiting_owner）或 fallback（先交给指定项目成员）；
// 改成 fallback 时，把该项目下已在 waiting_owner 排队的第 1 轮一起放行。
import {
  grants,
  type ProjectNoOwnerPolicy,
  type ProjectNoOwnerPolicyView,
  type SaveProjectNoOwnerPolicyRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { projects, users } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { activeMember } from './org-service.ts';
import { startWaitingOwnerRoundsForProject } from './ticket-service.ts';

const MANAGE = 'core:projects:manage';

async function projectOf(tx: Tx, projectId: string) {
  const [p] = await tx
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)));
  if (!p) throw new ApiFailure(404, 'project.not_found');
  return p;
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

export function saveProjectNoOwnerPolicy(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  req: SaveProjectNoOwnerPolicyRequest,
): Promise<ProjectNoOwnerPolicyView> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    if (!grants(await permissionsOf(tx, userId, projectId), MANAGE))
      throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
    await projectOf(tx, projectId);
    let fallbackOwnerUserId: string | null = null;
    if (req.policy === 'fallback') {
      if (!req.fallback_owner_user_id) throw new ApiFailure(400, 'project.fallback_owner_required');
      const member = await activeMember(tx, req.fallback_owner_user_id);
      if (!member) throw new ApiFailure(422, 'project.fallback_owner_not_member');
      const visible = (
        await tx.execute<{ ok: boolean }>(
          sql`select ${projectId}::uuid = any(app_visible_to(${req.fallback_owner_user_id}::uuid)) as ok`,
        )
      ).rows[0]?.ok;
      if (!visible) throw new ApiFailure(422, 'project.fallback_owner_not_member');
      fallbackOwnerUserId = req.fallback_owner_user_id;
    }
    const updated = await updateRow(
      tx,
      ctx,
      projects,
      projectId,
      {
        noOwnerPolicy: req.policy,
        fallbackOwnerUserId,
      } as never,
      { expectedRev: req.rev },
    );
    if (req.policy === 'fallback') {
      await startWaitingOwnerRoundsForProject(tx, ctx, projectId);
    }
    return viewOf(tx, userId, updated);
  });
}
