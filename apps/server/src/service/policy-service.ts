// 角色策略 in /admin (docs/06 §2.3, 01 §10.7): single-key allow and deny rules on one member,
// workspace-wide or in one project, kept as role_bindings without a role. A deny wins over every
// allow (permissionsOf). Writes need core:roles:manage on top of the /admin permission and follow the
// role rules: nobody rules on themselves, on a member holding what they lack, or with a key they may
// not grant; plugin keys only while the plugin is installed. Every write goes to the security audit
// and bumps the member's authorisation epoch, so the desktop recomputes its buttons.
import {
  CORE_PERMISSIONS,
  extPluginOf,
  grants,
  manifestKeys,
  type PolicyCheck,
  type PolicyPermission,
  type PolicyProject,
  type PolicyRule,
  type PolicyRuleRequest,
  type UpdatePolicyRuleRequest,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { projects, roleBindings, roles } from '../db/schema/index.ts';
import { insertRow, recordEvent, softDelete, updateRow } from '../db/write.ts';
import { asAdmin } from './admin-service.ts';
import { ApiFailure } from './errors.ts';
import { permissionsOf, rolePermissions } from './iam-service.ts';
import { assertGrantable, manifestOf, moduleRows, pendingKeys } from './module-keys.ts';
import { activeMember, bumpEpoch } from './org-service.ts';
import { actorPerms, lockRoles, within } from './role-service.ts';

type Binding = typeof roleBindings.$inferSelect;

const live = sql`(${roleBindings.expiresAt} is null or ${roleBindings.expiresAt} > now())`;

/** Rules are the role-less bindings on the workspace or one project. */
const isRule = and(
  isNull(roleBindings.roleId),
  isNull(roleBindings.deletedAt),
  inArray(roleBindings.scopeType, ['workspace', 'project']),
);

/** Plugin keys a rule may name: declared by an installed plugin and reviewed. */
async function pluginKeys(tx: Tx): Promise<Map<string, NonNullable<PolicyPermission['plugin']>>> {
  const out = new Map<string, NonNullable<PolicyPermission['plugin']>>();
  for (const m of await moduleRows(tx)) {
    if (m.status !== 'enabled' && m.status !== 'disabled') continue;
    const man = manifestOf(m);
    const pending = pendingKeys(m);
    const names = new Map((man.permissions ?? []).map((p) => [p.action, p.name]));
    for (const k of manifestKeys(man).keys())
      if (!pending.has(k))
        out.set(k, {
          id: m.moduleId,
          name: man.name,
          key_name: names.get(k.split(':').slice(2).join(':')) ?? k,
          enabled: m.status === 'enabled',
        });
  }
  return out;
}

const toWire = (b: Binding, suspended: boolean): PolicyRule => ({
  id: b.id,
  user_id: b.userId,
  effect: b.effect as PolicyRule['effect'],
  permission_key: b.permissionKey!,
  project_id: b.scopeType === 'project' ? b.scopeId : null,
  expires_at: b.expiresAt?.toISOString() ?? null,
  suspended,
  rev: b.rev,
});

const audit = (b: Binding) => ({
  user_id: b.userId,
  effect: b.effect,
  permission_key: b.permissionKey,
  project_id: b.scopeType === 'project' ? b.scopeId : null,
  expires_at: b.expiresAt?.toISOString() ?? null,
});

/** The rules in force, newest first; ones whose time ran out no longer count and are left out. */
export function listRules(db: Db, userId: string, wsId: string): Promise<PolicyRule[]> {
  return asAdmin(db, userId, wsId, async (tx) => {
    const ext = await pluginKeys(tx);
    const rows = await tx
      .select()
      .from(roleBindings)
      .where(and(isRule, live))
      .orderBy(sql`${roleBindings.createdAt} desc`);
    return rows.map((b) => toWire(b, ext.get(b.permissionKey!)?.enabled === false));
  });
}

/** Every key a rule may name: the core keys, then the installed plugins' keys. */
export function listPermissions(db: Db, userId: string, wsId: string): Promise<PolicyPermission[]> {
  return asAdmin(db, userId, wsId, async (tx) => [
    ...CORE_PERMISSIONS.map((key) => ({ key, plugin: null })),
    ...[...(await pluginKeys(tx))].map(([key, plugin]) => ({ key, plugin })),
  ]);
}

export function listProjects(db: Db, userId: string, wsId: string): Promise<PolicyProject[]> {
  return asAdmin(db, userId, wsId, (tx) =>
    tx
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(isNull(projects.deletedAt))
      .orderBy(asc(projects.createdAt)),
  );
}

/** Nobody rules on themselves, nor on a member holding what they lack. */
async function assertTarget(tx: Tx, actorId: string, perms: Set<string>, userId: string) {
  if (userId === actorId) throw new ApiFailure(400, 'policy.self');
  if (!(await activeMember(tx, userId))) throw new ApiFailure(404, 'member.not_found');
  within(perms, await permissionsOf(tx, userId), 'policy.target_too_high');
}

/** A rule being set: a key the actor may grant, an existing project (call under lockRoles). */
async function assertRule(tx: Tx, actorId: string, perms: Set<string>, r: PolicyRuleRequest) {
  await assertTarget(tx, actorId, perms, r.user_id);
  const key = r.permission_key;
  if (extPluginOf(key)) {
    if (!(await pluginKeys(tx)).has(key))
      throw new ApiFailure(400, 'role.permission_unknown', { keys: [key] });
    // a switched-off plugin's keys are locked for new allows; a deny may still be set
    if (r.effect === 'allow') await assertGrantable(tx, { added: [key], removed: [] });
  } else if (!(CORE_PERMISSIONS as readonly string[]).includes(key))
    throw new ApiFailure(400, 'role.permission_unknown', { keys: [key] });
  within(perms, [key]);
  if (r.project_id) {
    const [p] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, r.project_id), isNull(projects.deletedAt)));
    if (!p) throw new ApiFailure(404, 'project.not_found');
  }
}

/** A rule being changed or taken away: the same people and keys as setting it. */
async function assertHeld(tx: Tx, actorId: string, perms: Set<string>, b: Binding) {
  await assertTarget(tx, actorId, perms, b.userId);
  within(perms, [b.permissionKey!]);
}

function expiry(at: string | null): Date | null {
  if (!at) return null;
  const d = new Date(at);
  if (d.getTime() <= Date.now()) throw new ApiFailure(400, 'policy.expires_past');
  return d;
}

/** The same rule twice says nothing new. */
async function assertNew(tx: Tx, r: PolicyRuleRequest, except?: string) {
  const [dup] = await tx
    .select({ id: roleBindings.id })
    .from(roleBindings)
    .where(
      and(
        isRule,
        live,
        eq(roleBindings.userId, r.user_id),
        eq(roleBindings.effect, r.effect),
        eq(roleBindings.permissionKey, r.permission_key),
        r.project_id
          ? and(eq(roleBindings.scopeType, 'project'), eq(roleBindings.scopeId, r.project_id))
          : eq(roleBindings.scopeType, 'workspace'),
        except ? ne(roleBindings.id, except) : undefined,
      ),
    );
  if (dup) throw new ApiFailure(409, 'policy.duplicate');
}

const columns = (r: PolicyRuleRequest) => ({
  userId: r.user_id,
  effect: r.effect,
  permissionKey: r.permission_key,
  scopeType: r.project_id ? 'project' : 'workspace',
  scopeId: r.project_id,
  expiresAt: expiry(r.expires_at),
});

/** A write: /admin, core:roles:manage, the role lock; the audit record and the epoch bump after. */
function write<T>(
  db: Db,
  actorId: string,
  wsId: string,
  fn: (tx: Tx, ctx: ActorCtx, perms: Set<string>) => Promise<{ out: T; touched: string[] }>,
): Promise<T> {
  return asAdmin(db, actorId, wsId, async (tx, ctx) => {
    const perms = await actorPerms(tx, actorId, 'core:roles:manage');
    await lockRoles(tx, ctx);
    const { out, touched } = await fn(tx, ctx, perms);
    await bumpEpoch(tx, ctx, touched);
    return out;
  });
}

async function suspendedOf(tx: Tx, key: string) {
  return (await pluginKeys(tx)).get(key)?.enabled === false;
}

export function createRule(
  db: Db,
  actorId: string,
  wsId: string,
  req: PolicyRuleRequest,
): Promise<PolicyRule> {
  return write(db, actorId, wsId, async (tx, ctx, perms) => {
    await assertRule(tx, actorId, perms, req);
    await assertNew(tx, req);
    const b = await insertRow(tx, ctx, roleBindings, columns(req));
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'create',
      entityType: 'role_bindings',
      entityId: b.id,
      after: audit(b),
    });
    return { out: toWire(b, await suspendedOf(tx, b.permissionKey!)), touched: [b.userId] };
  });
}

async function ruleOf(tx: Tx, id: string): Promise<Binding> {
  const [b] = await tx
    .select()
    .from(roleBindings)
    .where(and(eq(roleBindings.id, id), isRule));
  if (!b) throw new ApiFailure(404, 'policy.not_found');
  return b;
}

/** Changing a rule is taking the old one away and setting the new one: both are checked. */
export function updateRule(
  db: Db,
  actorId: string,
  wsId: string,
  id: string,
  req: UpdatePolicyRuleRequest,
): Promise<PolicyRule> {
  return write(db, actorId, wsId, async (tx, ctx, perms) => {
    const before = await ruleOf(tx, id);
    await assertHeld(tx, actorId, perms, before);
    await assertRule(tx, actorId, perms, req);
    await assertNew(tx, req, id);
    const b = await updateRow(tx, ctx, roleBindings, id, columns(req), { expectedRev: req.rev });
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'update',
      entityType: 'role_bindings',
      entityId: b.id,
      before: audit(before),
      after: audit(b),
    });
    return {
      out: toWire(b, await suspendedOf(tx, b.permissionKey!)),
      touched: [before.userId, b.userId],
    };
  });
}

export function deleteRule(
  db: Db,
  actorId: string,
  wsId: string,
  id: string,
  rev: number,
): Promise<void> {
  return write(db, actorId, wsId, async (tx, ctx, perms) => {
    const before = await ruleOf(tx, id);
    await assertHeld(tx, actorId, perms, before);
    await softDelete(tx, ctx, roleBindings, id, { expectedRev: rev });
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'soft_delete',
      entityType: 'role_bindings',
      entityId: id,
      before: audit(before),
    });
    return { out: undefined, touched: [before.userId] };
  });
}

/**
 * 权限模拟: for every key, whether the member may use it in the project (or workspace-wide) and
 * what decides it. The verdict is permissionsOf's; the reason is the first binding that explains it.
 */
export function checkMember(
  db: Db,
  actorId: string,
  wsId: string,
  memberId: string,
  projectId: string | null,
): Promise<PolicyCheck[]> {
  return asAdmin(db, actorId, wsId, async (tx) => {
    if (!(await activeMember(tx, memberId))) throw new ApiFailure(404, 'member.not_found');
    const perms = await permissionsOf(tx, memberId, projectId ?? undefined);
    const scope = projectId
      ? or(
          eq(roleBindings.scopeType, 'workspace'),
          and(eq(roleBindings.scopeType, 'project'), eq(roleBindings.scopeId, projectId)),
        )
      : eq(roleBindings.scopeType, 'workspace');
    const rows = await tx
      .select({
        id: roleBindings.id,
        roleId: roleBindings.roleId,
        effect: roleBindings.effect,
        key: roleBindings.permissionKey,
        perms: rolePermissions,
      })
      .from(roleBindings)
      .leftJoin(roles, and(eq(roles.id, roleBindings.roleId), isNull(roles.deletedAt)))
      .where(and(eq(roleBindings.userId, memberId), scope, isNull(roleBindings.deletedAt), live))
      // single-key rules explain before whole roles
      .orderBy(sql`${roleBindings.roleId} is not null`, asc(roleBindings.createdAt));
    const ext = await pluginKeys(tx);
    const keys = [...CORE_PERMISSIONS, ...ext.keys()];
    const covers = (r: (typeof rows)[number], key: string) =>
      grants(new Set(r.perms ?? (r.key ? [r.key] : [])), key);
    const why = (effect: string, key: string) => {
      const r = rows.find((x) => x.effect === effect && covers(x, key));
      return { role_id: r?.roleId ?? null, rule_id: r && !r.roleId ? r.id : null };
    };
    return keys.map((key): PolicyCheck => {
      if (ext.get(key)?.enabled === false)
        return { key, result: 'unavailable', role_id: null, rule_id: null };
      if (grants(perms, key)) return { key, result: 'allow', ...why('allow', key) };
      const denied = why('deny', key);
      if (denied.role_id || denied.rule_id) return { key, result: 'deny', ...denied };
      return { key, result: 'none', role_id: null, rule_id: null };
    });
  });
}
