// Workspaces, roles, invitations and notifications (docs/06 §2.3, §2.8, §3.7, §10.1). Every decision
// is a permission key evaluated over the user's bindings (Deny-Overrides); responses carry ActionGate
// so clients only show what the server would allow. No branch on a role name.
import {
  ALL_CORE,
  CORE_PERMISSIONS,
  grants,
  mayGrant,
  type ActionGate,
  type OrgUnitProjectGrant,
  type CreateInvitationRequest,
  type InvitationPreview,
  type WorkspaceDetail,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import { asReader } from '../ai/read.ts';
import { withWorkspaceTx, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import type { ClientSource } from '../db/events.ts';
import {
  orgUnitMembers,
  orgUnits,
  roleBindings,
  roles,
  users,
  workspaceInvitations,
  workspaceMembers,
  workspaces,
} from '../db/schema/index.ts';
import { createWorkspace, insertRow, recordWritten, updateRow } from '../db/write.ts';
import {
  acceptInvitation as acceptRow,
  myWorkspaces,
  previewInvitation as previewRow,
} from '../repo/account-repo.ts';
import { limit, type AccountSettings } from './account-service.ts';
import { invitationHash, newShortCode, randomToken } from './auth-crypto.ts';
import { publish } from './changes.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { tr } from './i18n.ts';
import { notify } from './notify-service.ts';
import { overRev, uiSource } from './request-source.ts';

/** A user's transaction in a workspace; not being a member reads as "no such workspace". */
export async function inWorkspace<T>(
  db: Db,
  userId: string,
  workspaceId: string,
  fn: (tx: Tx, ctx: ActorCtx) => Promise<T>,
  config?: PgTransactionConfig,
  /** what the writes are recorded as coming from, and under which request */
  {
    asked,
    ...via
  }: Pick<ActorCtx, 'requestId' | 'asked'> & {
    clientSource?: ClientSource;
  } = {},
): Promise<T> {
  const over = overRev();
  return membersOnly(
    withWorkspaceTx(
      db,
      { userId, workspaceId, clientSource: uiSource(), ...via },
      (tx, ctx) =>
        fn(tx, {
          ...ctx,
          ...(over === undefined ? {} : { over }),
          ...(asked ? { asked } : {}),
        }),
      config,
    ),
  );
}
async function membersOnly<T>(run: Promise<T>): Promise<T> {
  try {
    return await run;
  } catch (e) {
    if (pgCode(e) === '42501' || pgCode(e) === '22P02')
      throw new ApiFailure(404, 'workspace.not_found');
    throw e;
  }
}
/** `asReader` for the API: not being a member reads as "no such workspace" here too. */
export const readInWorkspace: typeof asReader = (db, who, fn) => membersOnly(asReader(db, who, fn));

/** What a role row grants: built-in roles follow BUILTIN_ROLES (app_role_permissions, 06 §2.3). */
export const rolePermissions = sql<
  string[]
>`app_role_permissions(${roles.isBuiltin}, ${roles.key}, ${roles.permissions})`;

/** The user's live bindings (workspace-wide, and the project's), with what they allow and deny. */
async function bindingKeys(tx: Tx, userId: string, projectId?: string) {
  const scope = projectId
    ? or(
        eq(roleBindings.scopeType, 'workspace'),
        and(eq(roleBindings.scopeType, 'project'), eq(roleBindings.scopeId, projectId)),
      )
    : eq(roleBindings.scopeType, 'workspace');
  const rows = await tx
    .select({
      effect: roleBindings.effect,
      scopeType: roleBindings.scopeType,
      key: roleBindings.permissionKey,
      perms: rolePermissions,
    })
    .from(roleBindings)
    .leftJoin(roles, and(eq(roles.id, roleBindings.roleId), isNull(roles.deletedAt)))
    .where(
      and(
        eq(roleBindings.userId, userId),
        scope,
        isNull(roleBindings.deletedAt),
        sql`(${roleBindings.expiresAt} is null or ${roleBindings.expiresAt} > now())`,
      ),
    );
  const allow = new Set<string>();
  const deny = new Set<string>();
  for (const r of rows)
    for (const k of r.perms ?? (r.key ? [r.key] : [])) (r.effect === 'deny' ? deny : allow).add(k);
  return { rows, allow, deny };
}

/**
 * Whether a deny takes `key` away from the user (in the project): it wins even where something other
 * than permissions lets them act, such as a release policy naming the assignee (Deny-Overrides).
 */
export async function deniedTo(tx: Tx, userId: string, key: string, projectId?: string) {
  return grants((await bindingKeys(tx, userId, projectId)).deny, key);
}

/**
 * Permissions of the acting user, allowed keys minus denied ones (Deny-Overrides). Without a project:
 * workspace-wide bindings only. In a project: also the bindings scoped to that project, and when the
 * project reaches the user only through a department granting it read (org_units.default_package,
 * 06 §2.3), only the reading keys (`…:view`, `…:read`) of what the user holds.
 */
export async function permissionsOf(
  tx: Tx,
  userId: string,
  projectId?: string,
): Promise<Set<string>> {
  const { rows, allow, deny } = await bindingKeys(tx, userId, projectId);
  denyAll(allow, deny);
  if (!projectId) return allow;
  const bound = rows.some((r) => r.effect === 'allow' && r.scopeType === 'project');
  if (bound || grants(allow, 'core:projects:view_all')) return allow;
  if ((await departmentAccess(tx, userId, projectId)) === 'read') {
    // core:* stands for every key; spell out the reading ones it covers
    const keys = allow.has(ALL_CORE) ? [...CORE_PERMISSIONS, ...allow] : [...allow];
    return new Set(keys.filter((k) => k !== ALL_CORE && READ_KEY.test(k)));
  }
  return allow;
}

const READ_KEY = /:(view|read)$/;

/**
 * Takes the denied keys out of `allow` (Deny-Overrides). core:* stands for every core key, so a deny
 * of core:* takes them all, and a deny of one core key spells core:* out into the others.
 */
function denyAll(allow: Set<string>, deny: ReadonlySet<string>) {
  if (deny.has(ALL_CORE)) {
    for (const k of [...allow]) if (k.startsWith('core:')) allow.delete(k);
    return;
  }
  if (allow.has(ALL_CORE) && [...deny].some((k) => k.startsWith('core:'))) {
    allow.delete(ALL_CORE);
    for (const k of CORE_PERMISSIONS) allow.add(k);
  }
  for (const k of deny) allow.delete(k);
}

/** The strongest access the user's departments grant the project: write, read, or null. */
export async function departmentAccess(tx: Tx, userId: string, projectId: string) {
  const rows = await tx
    .select({ pkg: orgUnits.defaultPackage })
    .from(orgUnitMembers)
    .innerJoin(orgUnits, and(eq(orgUnits.id, orgUnitMembers.orgUnitId), isNull(orgUnits.deletedAt)))
    .where(
      and(
        eq(orgUnitMembers.userId, userId),
        isNull(orgUnitMembers.deletedAt),
        sql`(${orgUnitMembers.expiresAt} is null or ${orgUnitMembers.expiresAt} > now())`,
      ),
    );
  let best: 'read' | 'write' | null = null;
  for (const r of rows)
    for (const e of packageProjects(r.pkg))
      if (e.project_id === projectId && e.access !== 'none')
        best = best === 'write' || e.access === 'write' ? 'write' : 'read';
  return best;
}

/** default_package.projects, tolerating rows written before the field existed */
export function packageProjects(pkg: unknown): OrgUnitProjectGrant[] {
  const ps = (pkg as { projects?: unknown } | null)?.projects;
  return Array.isArray(ps) ? (ps as OrgUnitProjectGrant[]) : [];
}

export function gate(perms: Set<string>, key: string): ActionGate {
  const allowed = grants(perms, key);
  return { visible: true, allowed, reason_code: allowed ? null : ('RBAC_DENIED' as const) };
}

function require(perms: Set<string>, key: string) {
  if (!grants(perms, key)) throw new ApiFailure(403, 'auth.forbidden', { permission: key });
}

/** 建完就在新空间里；接着还要写原来那个空间的，自己 `enter` 回去 */
export async function createOrgWorkspace(
  tx: Tx,
  userId: string,
  w: { name: string; slug: string },
  clientSource: ClientSource,
) {
  try {
    const ctx = await createWorkspace(tx, userId, { kind: 'organization', ...w }, clientSource);
    return { id: ctx.workspaceId };
  } catch (e) {
    if (pgCode(e) === '23505') throw new ApiFailure(409, 'workspace.slug_taken');
    throw e;
  }
}

export function workspaceDetail(db: Db, userId: string, wsId: string): Promise<WorkspaceDetail> {
  return inWorkspace(db, userId, wsId, async (tx) => {
    const [w] = await tx.select().from(workspaces).where(eq(workspaces.id, wsId));
    const perms = await permissionsOf(tx, userId);
    return {
      id: w!.id,
      kind: w!.kind,
      name: w!.name,
      slug: w!.slug,
      permissions: [...perms].sort(),
      actions: {
        invite_members: gate(perms, 'core:members:invite'),
        manage_members: gate(perms, 'core:members:manage'),
        manage_roles: gate(perms, 'core:roles:manage'),
        create_project: gate(perms, 'core:projects:create'),
      },
    };
  });
}

export function listMembers(db: Db, userId: string, wsId: string) {
  return inWorkspace(db, userId, wsId, async (tx) => {
    require(await permissionsOf(tx, userId), 'core:members:view');
    const ms = await tx
      .select({
        m: workspaceMembers,
        u: { id: users.id, name: users.displayName, email: users.email },
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(isNull(workspaceMembers.deletedAt));
    const bs = await tx
      .select({ userId: roleBindings.userId, key: roles.key })
      .from(roleBindings)
      .innerJoin(roles, eq(roles.id, roleBindings.roleId))
      .where(and(isNull(roleBindings.deletedAt), eq(roleBindings.scopeType, 'workspace')));
    const ous = await tx
      .select()
      .from(orgUnitMembers)
      .innerJoin(
        orgUnits,
        and(eq(orgUnits.id, orgUnitMembers.orgUnitId), isNull(orgUnits.deletedAt)),
      )
      .where(
        and(
          isNull(orgUnitMembers.deletedAt),
          sql`(${orgUnitMembers.expiresAt} is null or ${orgUnitMembers.expiresAt} > now())`,
        ),
      );
    return ms.map(({ m, u }) => ({
      user_id: u.id,
      display_name: u.name,
      email: u.email,
      roles: bs.filter((b) => b.userId === u.id).map((b) => b.key),
      status: m.status === 'active' ? ('active' as const) : ('disabled' as const),
      org_units: ous
        .filter((o) => o.org_unit_members.userId === u.id)
        .sort((a, b) => Number(b.org_unit_members.isPrimary) - Number(a.org_unit_members.isPrimary))
        .map(({ org_unit_members: o }) => ({
          org_unit_id: o.orgUnitId,
          is_primary: o.isPrimary,
          expires_at: o.expiresAt?.toISOString() ?? null,
        })),
      joined_at: m.createdAt.toISOString(),
    }));
  });
}

// ---------- invitations ----------

/** Whether this actor may invite like this, and the role it gives. */
export async function invitable(tx: Tx, userId: string, req: Partial<CreateInvitationRequest>) {
  const perms = await permissionsOf(tx, userId);
  let role;
  if (req.role_key !== undefined) {
    [role] = await tx
      .select({ id: roles.id, isOwner: roles.isOwner, permissions: rolePermissions })
      .from(roles)
      .where(and(eq(roles.key, req.role_key), isNull(roles.deletedAt)));
    if (!role) throw new ApiFailure(400, 'invitation.role_unknown');
    // no escalation (06 §2.3): never the owner role, never more than the inviter may grant
    if (role.isOwner || role.permissions.some((k) => !mayGrant(perms, k)))
      throw new ApiFailure(403, 'invitation.role_too_high');
  }
  const visible = (
    await tx.execute<{ ids: string }>(
      sql`select current_setting('app.visible_project_ids', true) as ids`,
    )
  ).rows[0]!.ids;
  if (req.project_ids?.some((p) => !visible.includes(p)))
    throw new ApiFailure(403, 'invitation.project_not_visible');
  if (req.org_unit_id) {
    const [unit] = await tx
      .select({ id: orgUnits.id })
      .from(orgUnits)
      .where(and(eq(orgUnits.id, req.org_unit_id), isNull(orgUnits.deletedAt)));
    if (!unit) throw new ApiFailure(404, 'org_unit.not_found');
  }
  return role;
}

/** The link's token and the short code: shown once, only their hashes are kept. */
export const newInvitationSecrets = () => ({ token: randomToken(32), short_code: newShortCode() });
export type InvitationSecrets = ReturnType<typeof newInvitationSecrets>;

export async function createInvitation(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  req: CreateInvitationRequest,
  secrets: InvitationSecrets,
) {
  const role = (await invitable(tx, userId, req))!;
  const ttl = req.ttl_hours ?? 24;
  if (req.email) {
    // a resend replaces the pending invitation for the same address
    const pending = await tx
      .select({ id: workspaceInvitations.id })
      .from(workspaceInvitations)
      .where(
        and(
          sql`lower(${workspaceInvitations.invitedEmail}) = lower(${req.email})`,
          isNull(workspaceInvitations.acceptedAt),
          isNull(workspaceInvitations.revokedAt),
        ),
      );
    for (const p of pending)
      await updateRow(tx, ctx, workspaceInvitations, p.id, { revokedAt: new Date() });
  }
  return insertRow(tx, ctx, workspaceInvitations, {
    invitedEmail: req.email ?? null,
    tokenHash: invitationHash(secrets.token),
    shortCodeHash: invitationHash(secrets.short_code),
    presetRoleId: role.id,
    presetProjectIds: req.project_ids ?? [],
    presetOrgUnitId: req.org_unit_id ?? null,
    createdBy: userId,
    expiresAt: sql`now() + make_interval(hours => ${ttl})` as never,
  });
}

export function listInvitations(db: Db, userId: string, wsId: string) {
  return inWorkspace(db, userId, wsId, async (tx) => {
    require(await permissionsOf(tx, userId), 'core:members:invite');
    const rows = await tx
      .select({ i: workspaceInvitations, role: roles.key, by: users.displayName })
      .from(workspaceInvitations)
      .innerJoin(roles, eq(roles.id, workspaceInvitations.presetRoleId))
      .innerJoin(users, eq(users.id, workspaceInvitations.createdBy))
      .where(
        and(
          isNull(workspaceInvitations.acceptedAt),
          isNull(workspaceInvitations.revokedAt),
          gt(workspaceInvitations.expiresAt, sql`now()`),
        ),
      )
      .orderBy(desc(workspaceInvitations.createdAt));
    return rows.map(({ i, role, by }) => ({
      id: i.id,
      invited_email: i.invitedEmail,
      role_key: role,
      created_by: by,
      expires_at: i.expiresAt.toISOString(),
      rev: i.rev,
    }));
  });
}

export async function revokeInvitation(tx: Tx, ctx: ActorCtx, id: string, rev?: number) {
  await updateRow(tx, ctx, workspaceInvitations, id, { revokedAt: sql`now()` } as never, {
    expectedRev: rev,
  });
}

export async function previewInvitation(
  db: Db,
  s: AccountSettings,
  input: string,
  ip: string,
): Promise<InvitationPreview> {
  await limit(db, s, 'invite', [`ip:${ip}`]);
  const r = await previewRow(db.orm, invitationHash(input));
  if (!r) throw new ApiFailure(404, 'invitation.not_found');
  return {
    workspace_id: r.workspace_id,
    workspace_name: r.workspace_name,
    workspace_kind: r.workspace_kind,
    owner_name: r.owner_name ?? '',
    inviter_name: r.inviter_name,
    role_key: r.role_key,
    role_name: r.role_name,
    org_unit_name: r.org_unit_name,
    project_names: r.project_names,
    invited_email: r.invited_email,
    expires_at: new Date(r.expires_at).toISOString(),
  };
}

/** 这份邀请现在能不能用；要进的是哪个空间 */
export async function invitationFor(tx: Tx, userId: string, input: string) {
  const r = await previewRow(tx, invitationHash(input));
  if (!r) throw new ApiFailure(404, 'invitation.not_found');
  if ((await myWorkspaces(tx, userId)).some((w) => w.id === r.workspace_id))
    throw new ApiFailure(409, 'invitation.already_member');
  const [me] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId));
  if (r.invited_email && r.invited_email.toLowerCase() !== me!.email.toLowerCase())
    throw new ApiFailure(403, 'invitation.email_mismatch');
  return r;
}

/**
 * Joins the invitation's workspace with its preset role and projects, records what the definer
 * function wrote, and tells the members who manage members.
 */
export async function acceptInvitation(
  tx: Tx,
  userId: string,
  input: string,
  clientSource: ClientSource,
): Promise<string> {
  try {
    const wsId = await acceptRow(tx, userId, invitationHash(input));
    const ctx: ActorCtx = { workspaceId: wsId, actorUserId: userId, clientSource };
    const [member] = await tx
      .select()
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, userId));
    await recordWritten(tx, ctx, workspaceMembers, member!);
    for (const b of await tx
      .select()
      .from(roleBindings)
      .where(and(eq(roleBindings.userId, userId), sql`${roleBindings.createdAt} = now()`)))
      await recordWritten(tx, ctx, roleBindings, b);
    for (const m of await tx
      .select()
      .from(orgUnitMembers)
      .where(and(eq(orgUnitMembers.userId, userId), sql`${orgUnitMembers.createdAt} = now()`)))
      await recordWritten(tx, ctx, orgUnitMembers, m);
    const [inv] = await tx
      .select()
      .from(workspaceInvitations)
      .where(
        and(
          eq(workspaceInvitations.acceptedBy, userId),
          sql`${workspaceInvitations.acceptedAt} = now()`,
        ),
      );
    await recordWritten(tx, ctx, workspaceInvitations, inv!, 'update');
    const [me] = await tx.select().from(users).where(eq(users.id, userId));
    await publish(tx, ctx, {
      entity: 'member',
      entityId: userId,
      op: 'upsert',
      rev: member!.rev,
      row: { user_id: userId, display_name: me!.displayName },
    });
    for (const admin of await managers(tx, userId))
      await notify(tx, ctx, admin, {
        eventType: 'member_joined',
        dedupeKey: `member_joined:${userId}`,
        refType: 'user',
        refId: userId,
        title: tr('notify.member_joined.title', { name: me!.displayName }),
        body: tr('notify.member_joined.body', { name: me!.displayName }),
      });
    return wsId;
  } catch (e) {
    if (pgCode(e) === 'P0002') throw new ApiFailure(404, 'invitation.not_found');
    if (pgCode(e) === '42501') throw new ApiFailure(403, 'invitation.email_mismatch');
    if (pgCode(e) === 'CC409') throw new ApiFailure(409, 'invitation.already_member');
    throw e;
  }
}

/**
 * Active members who may hold `permission` in the project (null: in the whole workspace): one query keeps those with a live allow
 * binding (workspace-wide or on the project) naming the key or core:*; `exact` then decides each of
 * them (project visibility, department read-only access, Deny-Overrides), so a long member list costs
 * one query plus the few who could qualify.
 */
export async function projectMembersWith(
  tx: Tx,
  permission: string,
  /** null: what the whole workspace is managed with, workspace-wide bindings only */
  projectId: string | null,
  exact: (userId: string) => Promise<boolean>,
): Promise<{ userId: string; name: string }[]> {
  const wildcard = permission.startsWith('core:') ? ALL_CORE : permission;
  const rows = await tx
    .selectDistinct({ userId: workspaceMembers.userId, name: users.displayName })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .innerJoin(
      roleBindings,
      and(
        eq(roleBindings.userId, workspaceMembers.userId),
        eq(roleBindings.effect, 'allow'),
        isNull(roleBindings.deletedAt),
        sql`(${roleBindings.expiresAt} is null or ${roleBindings.expiresAt} > now())`,
        or(
          eq(roleBindings.scopeType, 'workspace'),
          projectId
            ? and(eq(roleBindings.scopeType, 'project'), eq(roleBindings.scopeId, projectId))
            : undefined,
        ),
      ),
    )
    .leftJoin(roles, and(eq(roles.id, roleBindings.roleId), isNull(roles.deletedAt)))
    .where(
      and(
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
        sql`(${roleBindings.permissionKey} in (${permission}, ${wildcard}) or coalesce(${rolePermissions}, '{}') && array[${permission}, ${wildcard}]::text[])`,
      ),
    );
  const out: { userId: string; name: string }[] = [];
  for (const r of rows) if (await exact(r.userId)) out.push(r);
  return out;
}

/** Members (other than `except`) whose workspace roles let them manage members. */
async function managers(tx: Tx, except: string): Promise<string[]> {
  return (await membersWith(tx, 'core:members:manage')).filter((u) => u !== except);
}

/**
 * Members whose workspace roles grant `permission` (who gets an admin notification), less those a
 * deny rule takes it from (Deny-Overrides, 06 §2.3).
 */
export async function membersWith(tx: Tx, permission: string): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ userId: roleBindings.userId })
    .from(roleBindings)
    .innerJoin(roles, eq(roles.id, roleBindings.roleId))
    .where(
      and(
        eq(roleBindings.scopeType, 'workspace'),
        eq(roleBindings.effect, 'allow'),
        isNull(roleBindings.deletedAt),
        sql`${rolePermissions} && array['core:*', ${permission}]::text[]`,
      ),
    );
  const out: string[] = [];
  for (const r of rows) if (!(await deniedTo(tx, r.userId, permission))) out.push(r.userId);
  return out;
}
