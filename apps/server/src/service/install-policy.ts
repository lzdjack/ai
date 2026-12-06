// 谁能用上 (docs/06 §12.6 第 3 条): a plugin installed in a workspace is on for whom its install policy
// says — 自动装好 (auto) for the roles and departments named, everybody when none is; 可安装 (self) for
// those of them who installed it for themselves in the market (module_user_installs). What a person
// sees and calls of a plugin goes by it: its views, its tools on a ticket, the global assistant's.
// What the workspace runs as a whole — flow steps, connectors, craft slots, events — does not.
// The plugin's keys are still given by roles as before: the policy only says for whom it is on.
import type { InstallPolicy, ModuleForMe } from '@cloudcraft/core-protocol';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { moduleUserInstalls, orgUnits, roleBindings, roles } from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';
import { viewerOf } from './custom-plugins.ts';
import type { ModuleEntity } from './module-keys.ts';

/** What a workspace had before policies: on for everybody. */
export const EVERYBODY: InstallPolicy = { mode: 'auto', role_ids: [], department_ids: [] };

export const policyOf = (m: ModuleEntity): InstallPolicy =>
  (m.installPolicy as InstallPolicy | null) ?? EVERYBODY;

/** Who one person is for the policies: their roles, their departments, what they installed themselves. */
export interface Person {
  roles: ReadonlySet<string>;
  departments: ReadonlySet<string>;
  mine: ReadonlySet<string>;
}

export async function personOf(tx: Tx, userId: string): Promise<Person> {
  const held = await tx
    .selectDistinct({ id: roleBindings.roleId })
    .from(roleBindings)
    .where(
      and(
        eq(roleBindings.userId, userId),
        isNotNull(roleBindings.roleId),
        eq(roleBindings.effect, 'allow'),
        isNull(roleBindings.deletedAt),
        sql`(${roleBindings.expiresAt} is null or ${roleBindings.expiresAt} > now())`,
      ),
    );
  const own = await tx
    .select({ moduleId: moduleUserInstalls.moduleId })
    .from(moduleUserInstalls)
    .where(and(eq(moduleUserInstalls.userId, userId), isNull(moduleUserInstalls.deletedAt)));
  return {
    roles: new Set(held.flatMap((r) => (r.id ? [r.id] : []))),
    // the departments one is directly in, as the visibility of a package counts them
    departments: (await viewerOf(tx, userId)).departments,
    mine: new Set(own.map((r) => r.moduleId)),
  };
}

/** Whether the policy names the person, by a role or a department; naming nobody names everybody. */
export const named = (p: InstallPolicy, who: Person) =>
  (!p.role_ids.length && !p.department_ids.length) ||
  p.role_ids.some((r) => who.roles.has(r)) ||
  p.department_ids.some((d) => who.departments.has(d));

/** What an installed plugin is for the person. */
export function forMe(m: ModuleEntity, who: Person): ModuleForMe {
  const p = policyOf(m);
  if (!named(p, who)) return 'off';
  if (p.mode === 'auto') return 'on';
  return who.mine.has(m.moduleId) ? 'on' : 'available';
}

/** The test for one person, read once: is this installed plugin on for them? */
export async function onFor(tx: Tx, userId: string): Promise<(m: ModuleEntity) => boolean> {
  const who = await personOf(tx, userId);
  return (m) => forMe(m, who) === 'on';
}

/** 403 unless the plugin is on for the person (a call they make, a view they open). */
export async function assertOn(tx: Tx, userId: string, m: ModuleEntity) {
  if (!(await onFor(tx, userId))(m)) throw new ApiFailure(403, 'module.not_for_me');
}

/** The roles and departments a policy names exist in the workspace; 400 naming the ones that do not. */
export async function assertPolicy(tx: Tx, p: InstallPolicy) {
  const found = async (ids: string[], table: typeof roles | typeof orgUnits) =>
    ids.length
      ? new Set(
          (
            await tx
              .select({ id: table.id })
              .from(table)
              .where(and(inArray(table.id, ids), isNull(table.deletedAt)))
          ).map((r) => r.id),
        )
      : new Set<string>();
  const r = await found(p.role_ids, roles);
  const d = await found(p.department_ids, orgUnits);
  const stray = [
    ...p.role_ids.filter((x) => !r.has(x)),
    ...p.department_ids.filter((x) => !d.has(x)),
  ];
  if (stray.length) throw new ApiFailure(400, 'module.policy_unknown', { ids: stray });
}
