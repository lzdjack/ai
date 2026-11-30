// Custom roles and members' roles (docs/06 §2.3, 01 §10.7 「角色与权限」). Built-in roles follow the
// code: only plugin keys are granted on top of them. A custom role starts as a copy of a template and
// holds core keys and plugin keys. Plugin keys are those registered in the workspace (06 §12.2,
// module-keys.ts). Nobody grants, takes away or edits more than they may grant, and the workspace
// always keeps an owner. Role and binding writes take the advisory lock cc:roles.
import {
  CORE_PERMISSIONS,
  extPluginOf,
  grants,
  mayGrant,
  type CreateRoleRequest,
  type RoleRow,
  type SetMemberRolesRequest,
  type UpdateRoleRequest,
} from '@cloudcraft/core-protocol';
import crypto from 'node:crypto';
import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { roleBindings, roles, workspaceInvitations, workspaceMembers } from '../db/schema/index.ts';
import { NotFoundError, insertRow, recordEvent, softDelete, updateRow } from '../db/write.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf, rolePermissions } from './iam-service.ts';
import { assertGrantable } from './module-keys.ts';
import { bumpEpoch } from './org-service.ts';

const CORE = new Set<string>(CORE_PERMISSIONS);

/** Role, binding and membership writes that could leave the workspace without an owner take it. */
export const lockRoles = (tx: Tx, ctx: ActorCtx) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:roles'), hashtext(${ctx.workspaceId}))`);

export async function actorPerms(tx: Tx, userId: string, key: string) {
  const perms = await permissionsOf(tx, userId);
  if (!grants(perms, key)) throw new ApiFailure(403, 'auth.forbidden', { permission: key });
  return perms;
}

/** No escalation: the actor may grant every key of what they hand out, take away or change. */
export function within(perms: Set<string>, keys: Iterable<string>, code = 'role.too_high') {
  if ([...keys].some((k) => !mayGrant(perms, k))) throw new ApiFailure(403, code);
}

const source = alias(roles, 'copied_from');

const workspaceBinding = and(
  eq(roleBindings.scopeType, 'workspace'),
  eq(roleBindings.effect, 'allow'),
  isNull(roleBindings.deletedAt),
);

/** At least one active member keeps the owner role (call under lockRoles, after the write). */
export async function assertOwnerLeft(tx: Tx) {
  const [owners] = await tx
    .select({ n: sql<number>`count(distinct ${roleBindings.userId})::int` })
    .from(roleBindings)
    .innerJoin(roles, and(eq(roles.id, roleBindings.roleId), eq(roles.isOwner, true)))
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.userId, roleBindings.userId),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    )
    .where(workspaceBinding);
  if (!owners?.n) throw new ApiFailure(409, 'role.last_owner');
}

async function roleRows(tx: Tx, ids?: string[]) {
  return tx
    .select({
      id: roles.id,
      key: roles.key,
      name: roles.name,
      isBuiltin: roles.isBuiltin,
      isOwner: roles.isOwner,
      stored: roles.permissions,
      perms: rolePermissions,
      fromKey: source.key,
      fromName: source.name,
      rev: roles.rev,
    })
    .from(roles)
    .leftJoin(source, eq(source.id, roles.copiedFromId))
    .where(and(isNull(roles.deletedAt), ids ? inArray(roles.id, ids) : undefined))
    .orderBy(asc(roles.createdAt));
}
type Role = Awaited<ReturnType<typeof roleRows>>[number];

async function oneRole(tx: Tx, id: string) {
  const [r] = await roleRows(tx, [id]);
  if (!r) throw new ApiFailure(404, 'role.not_found');
  return r;
}

/** members actively bound to each role workspace-wide */
async function boundCounts(tx: Tx) {
  const rows = await tx
    .select({
      roleId: roleBindings.roleId,
      n: sql<number>`count(distinct ${roleBindings.userId})::int`,
    })
    .from(roleBindings)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.userId, roleBindings.userId),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    )
    .where(workspaceBinding)
    .groupBy(roleBindings.roleId);
  return new Map(rows.map((r) => [r.roleId, r.n]));
}

const toWire = (r: Role, count: number): RoleRow => ({
  id: r.id,
  key: r.key,
  name: r.name,
  is_builtin: r.isBuiltin,
  is_owner: r.isOwner,
  permissions: [...r.perms].sort(),
  copied_from: r.fromKey === null ? null : { key: r.fromKey, name: r.fromName },
  member_count: count,
  rev: r.rev,
});

async function publishRole(tx: Tx, ctx: ActorCtx, r: typeof roles.$inferSelect) {
  await publish(tx, ctx, {
    entity: 'role',
    entityId: r.id,
    op: r.deletedAt ? 'tombstone' : 'upsert',
    rev: r.rev,
    row: { key: r.key, name: r.name },
  });
}

export function listRoles(db: Db, userId: string, wsId: string): Promise<RoleRow[]> {
  return inWorkspace(db, userId, wsId, async (tx) => {
    await actorPerms(tx, userId, 'core:members:view');
    const counts = await boundCounts(tx);
    return (await roleRows(tx)).map((r) => toWire(r, counts.get(r.id) ?? 0));
  });
}

export function createRole(db: Db, userId: string, wsId: string, req: CreateRoleRequest) {
  return inWorkspace(db, userId, wsId, async (tx, ctx) => {
    const perms = await actorPerms(tx, userId, 'core:roles:manage');
    await lockRoles(tx, ctx);
    const from = await oneRole(tx, req.from_role_id);
    if (from.isOwner) throw new ApiFailure(400, 'role.owner_template');
    within(perms, from.perms);
    const r = await insertRow(tx, ctx, roles, {
      key: `custom_${crypto.randomBytes(4).toString('hex')}`,
      name: req.name.trim(),
      permissions: [...from.perms].sort(),
      copiedFromId: from.id,
    });
    const copied = r.permissions.filter((k) => extPluginOf(k));
    if (copied.length)
      await recordEvent(tx, ctx, {
        category: 'security_audit',
        action: 'create',
        entityType: 'roles',
        entityId: r.id,
        display: r.name,
        after: { granted: copied, copied_from: from.key },
      });
    await publishRole(tx, ctx, r);
    return toWire(await oneRole(tx, r.id), 0);
  });
}

export function updateRole(
  db: Db,
  userId: string,
  wsId: string,
  id: string,
  req: UpdateRoleRequest,
) {
  return inWorkspace(db, userId, wsId, async (tx, ctx) => {
    const perms = await actorPerms(tx, userId, 'core:roles:manage');
    await lockRoles(tx, ctx);
    const before = await oneRole(tx, id);
    if (before.isBuiltin && (req.name !== undefined || !req.permissions))
      throw new ApiFailure(400, 'role.builtin_fixed');
    if (!before.isBuiltin) within(perms, before.perms);
    let next: string[] | undefined;
    const ext = { added: [] as string[], removed: [] as string[] };
    if (req.permissions) {
      next = [...new Set(req.permissions)].sort();
      ext.added = next.filter((k) => extPluginOf(k) && !before.perms.includes(k));
      ext.removed = before.perms.filter((k) => extPluginOf(k) && !next!.includes(k));
      await assertGrantable(tx, ext);
      if (before.isBuiltin) {
        const core = (keys: string[]) => keys.filter((k) => !extPluginOf(k)).sort();
        if (core(next).join() !== core(before.perms).join())
          throw new ApiFailure(400, 'role.builtin_fixed');
        within(perms, [...ext.added, ...ext.removed]);
      } else {
        const unknown = next.filter((k) => !extPluginOf(k) && !CORE.has(k));
        if (unknown.length) throw new ApiFailure(400, 'role.permission_unknown', { keys: unknown });
        within(perms, next);
      }
    }
    const r = await updateRow(
      tx,
      ctx,
      roles,
      id,
      {
        ...(req.name !== undefined ? { name: req.name.trim() } : {}),
        // a built-in role stores only what is granted on top of the code
        ...(next
          ? { permissions: before.isBuiltin ? next.filter((k) => extPluginOf(k)) : next }
          : {}),
      },
      { expectedRev: req.rev },
    );
    if (next && next.join() !== [...before.perms].sort().join()) {
      const bound = await tx
        .selectDistinct({ userId: roleBindings.userId })
        .from(roleBindings)
        .where(and(eq(roleBindings.roleId, id), isNull(roleBindings.deletedAt)));
      await bumpEpoch(
        tx,
        ctx,
        bound.map((b) => b.userId),
      );
    }
    if (ext.added.length || ext.removed.length)
      await recordEvent(tx, ctx, {
        category: 'security_audit',
        action: 'update',
        entityType: 'roles',
        entityId: id,
        display: r.name ?? r.key,
        before: { granted: before.perms.filter((k) => extPluginOf(k)) },
        after: { granted: next!.filter((k) => extPluginOf(k)) },
      });
    await publishRole(tx, ctx, r);
    return toWire(await oneRole(tx, id), (await boundCounts(tx)).get(id) ?? 0);
  });
}

/** Only an unused custom role goes: nobody bound to it, no pending invitation presetting it. */
export function deleteRole(db: Db, userId: string, wsId: string, id: string, rev?: number) {
  return inWorkspace(db, userId, wsId, async (tx, ctx) => {
    await actorPerms(tx, userId, 'core:roles:manage');
    await lockRoles(tx, ctx);
    const r = await oneRole(tx, id);
    if (r.isBuiltin) throw new ApiFailure(400, 'role.builtin_fixed');
    const [bound] = await tx
      .select({ id: roleBindings.id })
      .from(roleBindings)
      .where(and(eq(roleBindings.roleId, id), isNull(roleBindings.deletedAt)))
      .limit(1);
    const [invited] = await tx
      .select({ id: workspaceInvitations.id })
      .from(workspaceInvitations)
      .where(
        and(
          eq(workspaceInvitations.presetRoleId, id),
          isNull(workspaceInvitations.acceptedAt),
          isNull(workspaceInvitations.revokedAt),
          gt(workspaceInvitations.expiresAt, sql`now()`),
        ),
      )
      .limit(1);
    if (bound || invited) throw new ApiFailure(409, 'role.in_use');
    await publishRole(tx, ctx, await softDelete(tx, ctx, roles, id, { expectedRev: rev }));
  });
}

/**
 * Replaces a member's workspace-wide roles. The actor must hold every key of each role added or
 * taken away, and at least one active member keeps the owner role.
 */
export function setMemberRoles(
  db: Db,
  userId: string,
  wsId: string,
  memberId: string,
  req: SetMemberRolesRequest,
) {
  return inWorkspace(db, userId, wsId, async (tx, ctx) => {
    const perms = await actorPerms(tx, userId, 'core:members:manage');
    await lockRoles(tx, ctx);
    const [member] = await tx
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.userId, memberId),
          eq(workspaceMembers.status, 'active'),
          isNull(workspaceMembers.deletedAt),
        ),
      );
    if (!member) throw new NotFoundError('member not found');
    const want = [...new Set(req.role_ids)];
    const wanted = await roleRows(tx, want);
    if (wanted.length !== want.length) throw new ApiFailure(404, 'role.not_found');
    const have = await tx
      .select({ id: roleBindings.id, roleId: roleBindings.roleId })
      .from(roleBindings)
      .where(and(eq(roleBindings.userId, memberId), workspaceBinding));
    const haveIds = new Set(have.map((h) => h.roleId));
    const added = wanted.filter((r) => !haveIds.has(r.id));
    const removed = have.filter((h) => h.roleId && !want.includes(h.roleId));
    const removedRoles = await roleRows(
      tx,
      removed.map((h) => h.roleId!),
    );
    for (const r of [...added, ...removedRoles]) within(perms, r.perms);
    if (!added.length && !removed.length) return;
    for (const h of removed) await softDelete(tx, ctx, roleBindings, h.id);
    for (const r of added)
      await insertRow(tx, ctx, roleBindings, {
        userId: memberId,
        roleId: r.id,
        scopeType: 'workspace',
      });
    await assertOwnerLeft(tx);
    await bumpEpoch(tx, ctx, [memberId]);
  });
}
