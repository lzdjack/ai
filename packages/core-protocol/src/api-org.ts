// Contracts of departments and members' departments (docs/06 §2.3, 01 §10.7). Wire fields are
// snake_case.
import { Type, type Static } from 'typebox';
import { Page } from './schema-kit.ts';

const Uuid = Type.String({ format: 'uuid' });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

/** What a department gives its members on one project: see and work, only see, or nothing. */
export const ORG_PROJECT_ACCESS = ['write', 'read', 'none'] as const;
export const OrgUnitProjectGrant = Type.Object({
  project_id: Uuid,
  access: Type.Union([Type.Literal('write'), Type.Literal('read'), Type.Literal('none')]),
});
export type OrgUnitProjectGrant = Static<typeof OrgUnitProjectGrant>;

/** A department's defaults (org_units.default_package). Personal credentials are never part of it. */
export const OrgUnitPackage = Type.Object({
  projects: Type.Array(OrgUnitProjectGrant, { maxItems: 200 }),
});
export type OrgUnitPackage = Static<typeof OrgUnitPackage>;

export const OrgUnitRow = Type.Object({
  id: Uuid,
  parent_id: Nullable(Uuid),
  name: Type.String(),
  lead_user_id: Nullable(Uuid),
  /** manual, or the organisation sync that owns it */
  source: Type.String(),
  sort_order: Type.Integer(),
  default_package: OrgUnitPackage,
  /** active members whose membership has not expired, secondments included */
  member_count: Type.Integer(),
  rev: Type.Integer(),
});
export type OrgUnitRow = Static<typeof OrgUnitRow>;
export const OrgUnitList = Page(OrgUnitRow);
export type OrgUnitList = Static<typeof OrgUnitList>;

const UnitName = Type.String({ minLength: 1, maxLength: 40 });

export const CreateOrgUnitRequest = Type.Object({
  name: UnitName,
  parent_id: Type.Optional(Nullable(Uuid)),
});
export type CreateOrgUnitRequest = Static<typeof CreateOrgUnitRequest>;

export const UpdateOrgUnitRequest = Type.Object({
  rev: Type.Integer({ minimum: 0 }),
  name: Type.Optional(UnitName),
  parent_id: Type.Optional(Nullable(Uuid)),
  lead_user_id: Type.Optional(Nullable(Uuid)),
  sort_order: Type.Optional(Type.Integer({ minimum: 0, maximum: 10_000 })),
  default_package: Type.Optional(OrgUnitPackage),
});
export type UpdateOrgUnitRequest = Static<typeof UpdateOrgUnitRequest>;

/** One department a member is in; secondments end at expires_at. */
export const MemberOrgUnit = Type.Object({
  org_unit_id: Uuid,
  is_primary: Type.Boolean(),
  expires_at: Nullable(Type.String()),
});
export type MemberOrgUnit = Static<typeof MemberOrgUnit>;

/** Replaces a member's departments: one primary (or none) and the secondments. */
export const SetMemberOrgUnitsRequest = Type.Object({
  primary_org_unit_id: Nullable(Uuid),
  secondments: Type.Array(
    Type.Object({ org_unit_id: Uuid, expires_at: Nullable(Type.String({ format: 'date-time' })) }),
    { maxItems: 20 },
  ),
  /** 打开时看到的：别人在这之后改过同一处，先不改（docs/10 §13.4） */
  was: Type.Optional(Type.Array(MemberOrgUnit)),
});
export type SetMemberOrgUnitsRequest = Static<typeof SetMemberOrgUnitsRequest>;

// ---------- roles (06 §2.3, 01 §10.7 「角色与权限」) ----------

export const RoleRow = Type.Object({
  id: Uuid,
  key: Type.String(),
  /** set for custom roles; built-in roles are named by the client from their key */
  name: Nullable(Type.String()),
  is_builtin: Type.Boolean(),
  is_owner: Type.Boolean(),
  /** what the role grants now (built-in roles: the code's keys plus plugin keys stored on top) */
  permissions: Type.Array(Type.String()),
  /** the role a custom role was copied from, as it is called now (deleted ones included) */
  copied_from: Nullable(Type.Object({ key: Type.String(), name: Nullable(Type.String()) })),
  /** members bound to it across the workspace */
  member_count: Type.Integer(),
  rev: Type.Integer(),
});
export type RoleRow = Static<typeof RoleRow>;
export const RoleList = Page(RoleRow);
export type RoleList = Static<typeof RoleList>;

const RoleName = Type.String({ minLength: 1, maxLength: 30 });

/** A custom role starts as a copy of a template role (never the owner role). */
export const CreateRoleRequest = Type.Object({ name: RoleName, from_role_id: Uuid });
export type CreateRoleRequest = Static<typeof CreateRoleRequest>;

export const UpdateRoleRequest = Type.Object({
  rev: Type.Integer({ minimum: 0 }),
  name: Type.Optional(RoleName),
  permissions: Type.Optional(Type.Array(Type.String({ maxLength: 120 }), { maxItems: 200 })),
});
export type UpdateRoleRequest = Static<typeof UpdateRoleRequest>;

/** Replaces the workspace-wide roles of a member. */
export const SetMemberRolesRequest = Type.Object({
  role_ids: Type.Array(Uuid, { minItems: 1, maxItems: 10 }),
  /** 打开时看到的：别人在这之后改过同一处，先不改（docs/10 §13.4） */
  was: Type.Optional(Type.Array(Uuid)),
});
export type SetMemberRolesRequest = Static<typeof SetMemberRolesRequest>;

// ---------- deactivating a member (06 §2.3 「防自锁与停用交接」, 01 PC-组织-停用交接) ----------

/**
 * What a member still holds: on deactivation every item goes to the successor in the same
 * transaction. Signatures on history (who created, reviewed, merged) stay theirs.
 */
export const MemberHandover = Type.Object({
  user_id: Uuid,
  /** unfinished tickets they handle (ticket_assignees) */
  tickets: Type.Array(
    Type.Object({ ticket_id: Uuid, project_id: Uuid, title: Type.String(), status: Type.String() }),
  ),
  /** retests waiting on them, or that a running delivery will ask them for */
  retests: Type.Array(Type.Object({ ticket_id: Uuid, project_id: Uuid, title: Type.String() })),
  /** approvals (人工确认) of running deliveries that name them: the successor takes their place */
  approvals: Type.Array(Type.Object({ ticket_id: Uuid, project_id: Uuid, title: Type.String() })),
  /** departments they lead (org_units.lead_user_id) */
  org_units: Type.Array(Type.Object({ org_unit_id: Uuid, name: Type.String() })),
  /**
   * repositories naming them, released or not: fixed MR reviewers, who releases, who retests;
   * `fields` are the ReleaseConfigRequest policy names (test_reviewers, main_reviewers, …)
   */
  repo_policies: Type.Array(
    Type.Object({
      repo_target_id: Uuid,
      project_id: Uuid,
      repo_id: Uuid,
      fields: Type.Array(Type.String()),
    }),
  ),
  /** their personal executors, revoked on deactivation */
  runners: Type.Array(Type.Object({ runner_id: Uuid, name: Type.String() })),
  /**
   * Not moved, only shown: approval steps of a project's published workflow naming them (a published
   * version never changes; replace them in the workflow), and unfinished tickets they reported (who
   * reported stays theirs; a retest that would default to them goes to whoever sends to test).
   */
  templates: Type.Array(Type.Object({ project_id: Uuid, steps: Type.Array(Type.String()) })),
  reported: Type.Array(Type.Object({ ticket_id: Uuid, project_id: Uuid, title: Type.String() })),
});
export type MemberHandover = Static<typeof MemberHandover>;

/** The successor is another active member; the one deactivated loses access at once. */
export const DeactivateMemberRequest = Type.Object({ successor_user_id: Uuid });
export type DeactivateMemberRequest = Static<typeof DeactivateMemberRequest>;

// The department tree as both admin screens read it (设置 → 成员与身份 and /admin 组织架构).
export interface UnitNode {
  unit: OrgUnitRow;
  depth: number;
}

/** Departments as the tree reads top to bottom: parents first, siblings by sort order then name. */
export function unitTree(units: OrgUnitRow[]): UnitNode[] {
  const out: UnitNode[] = [];
  const ids = new Set(units.map((u) => u.id));
  const walk = (parent: string | null, depth: number) => {
    units
      .filter((u) => (u.parent_id && ids.has(u.parent_id) ? u.parent_id : null) === parent)
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
      .forEach((u) => {
        out.push({ unit: u, depth });
        walk(u.id, depth + 1);
      });
  };
  walk(null, 0);
  return out;
}

/** a department and every department under it */
export function unitAndBelow(units: OrgUnitRow[], id: string): Set<string> {
  const all = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const u of units)
      if (u.parent_id && all.has(u.parent_id) && !all.has(u.id)) {
        all.add(u.id);
        grew = true;
      }
  }
  return all;
}

/** a member's primary department */
export const primaryUnit = (m: { org_units: { org_unit_id: string; is_primary: boolean }[] }) =>
  m.org_units.find((o) => o.is_primary)?.org_unit_id;
