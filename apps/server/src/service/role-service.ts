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
import { insertRow, recordEvent, softDelete, updateRow } from '../db/write.ts';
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

/** One role as the settings page shows it. */
export function readRole(db: Db, userId: string, wsId: string, id: string): Promise<RoleRow> {
  return inWorkspace(db, userId, wsId, async (tx) =>
    toWire(await oneRole(tx, id), (await boundCounts(tx)).get(id) ?? 0),
  );
}

/** Members holding the role workspace-wide now. */
export const holdersOf = async (tx: Tx, id: string) => (await boundCounts(tx)).get(id) ?? 0;

/** The role a new one is copied from: never the owner's, nor one granting more than the actor may. */
export async function roleTemplate(tx: Tx, userId: string, fromId: string) {
  const from = await oneRole(tx, fromId);
  if (from.isOwner) throw new ApiFailure(400, 'role.owner_template');
  within(await permissionsOf(tx, userId), from.perms);
  return from;
}

const roleNameOf = (name: string) => {
  if (!name.trim()) throw new ApiFailure(400, 'role.name_empty');
  return name.trim();
};

export async function createRole(tx: Tx, ctx: ActorCtx, userId: string, req: CreateRoleRequest) {
  await lockRoles(tx, ctx);
  const from = await roleTemplate(tx, userId, req.from_role_id);
  const r = await insertRow(tx, ctx, roles, {
    key: `custom_${crypto.randomBytes(4).toString('hex')}`,
    name: roleNameOf(req.name),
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
  return r;
}

type RoleChange = Omit<UpdateRoleRequest, 'rev'>;
/** Whether the actor may change the role like this, and what it grants then. */
export async function roleChange(tx: Tx, userId: string, id: string, req: RoleChange) {
  const perms = await permissionsOf(tx, userId);
  const before = await oneRole(tx, id);
  if (before.isBuiltin && (req.name !== undefined || !req.permissions))
    throw new ApiFailure(400, 'role.builtin_fixed');
  if (req.name !== undefined) roleNameOf(req.name);
  if (!before.isBuiltin) within(perms, before.perms);
  const next = req.permissions ? [...new Set(req.permissions)].sort() : undefined;
  const ext = { added: [] as string[], removed: [] as string[] };
  if (next) {
    ext.added = next.filter((k) => extPluginOf(k) && !before.perms.includes(k));
    ext.removed = before.perms.filter((k) => extPluginOf(k) && !next.includes(k));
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
  return { before, next, ext };
}

/** Everybody the role is bound to, in the workspace or in one project. */
export async function boundTo(tx: Tx, id: string) {
  const bound = await tx
    .selectDistinct({ userId: roleBindings.userId })
    .from(roleBindings)
    .where(and(eq(roleBindings.roleId, id), isNull(roleBindings.deletedAt)));
  return bound.map((b) => b.userId);
}

export async function updateRole(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  id: string,
  req: RoleChange & { rev?: number },
) {
  await lockRoles(tx, ctx);
  const { before, next, ext } = await roleChange(tx, userId, id, req);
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
  if (next && next.join() !== [...before.perms].sort().join())
    await bumpEpoch(tx, ctx, await boundTo(tx, id));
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
}

/** Only an unused custom role goes: nobody bound to it, no pending invitation presetting it. */
export async function roleUnused(tx: Tx, id: string) {
  const r = await oneRole(tx, id);
  if (r.isBuiltin) throw new ApiFailure(400, 'role.builtin_fixed');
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
  if (invited || (await boundTo(tx, id)).length) throw new ApiFailure(409, 'role.in_use');
}

export async function deleteRole(tx: Tx, ctx: ActorCtx, id: string, rev?: number) {
  await lockRoles(tx, ctx);
  await roleUnused(tx, id);
  await publishRole(tx, ctx, await softDelete(tx, ctx, roles, id, { expectedRev: rev }));
}

/** The member's workspace-wide roles now. */
export async function memberRoles(tx: Tx, memberId: string): Promise<string[]> {
  const have = await tx
    .select({ roleId: roleBindings.roleId })
    .from(roleBindings)
    .where(and(eq(roleBindings.userId, memberId), workspaceBinding));
  return have.flatMap((h) => h.roleId ?? []);
}

/** What replacing the member's roles adds and takes away; the actor must be able to grant each of them. */
export async function rolesWanted(tx: Tx, userId: string, memberId: string, roleIds: string[]) {
  const perms = await permissionsOf(tx, userId);
  const want = [...new Set(roleIds)];
  const wanted = await roleRows(tx, want);
  if (wanted.length !== want.length) throw new ApiFailure(404, 'role.not_found');
  const have = await memberRoles(tx, memberId);
  const added = wanted.filter((r) => !have.includes(r.id));
  const removed = await roleRows(
    tx,
    have.filter((id) => !want.includes(id)),
  );
  for (const r of [...added, ...removed]) within(perms, r.perms);
  return { added, removed };
}

/**
 * Replaces a member's workspace-wide roles. The actor must hold every key of each role added or
 * taken away, and at least one active member keeps the owner role.
 */
export async function setMemberRoles(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  memberId: string,
  req: SetMemberRolesRequest,
) {
  await lockRoles(tx, ctx);
  const { added, removed } = await rolesWanted(tx, userId, memberId, req.role_ids);
  if (!added.length && !removed.length) return;
  if (removed.length) {
    const gone = await tx
      .select({ id: roleBindings.id })
      .from(roleBindings)
      .where(
        and(
          eq(roleBindings.userId, memberId),
          workspaceBinding,
          inArray(
            roleBindings.roleId,
            removed.map((r) => r.id),
          ),
        ),
      );
    for (const h of gone) await softDelete(tx, ctx, roleBindings, h.id);
  }
  for (const r of added)
    await insertRow(tx, ctx, roleBindings, {
      userId: memberId,
      roleId: r.id,
      scopeType: 'workspace',
    });
  await assertOwnerLeft(tx);
  await bumpEpoch(tx, ctx, [memberId]);
}
