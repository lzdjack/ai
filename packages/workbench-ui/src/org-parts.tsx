// Shared by 设置 → 成员与身份 (06 §2.3; 01 §10.7): the calls the app passes in, how a role and a
// permission are named on screen, and the department tree in display order.
import {
  CORE_PERMISSIONS,
  type CreatedInvitation,
  type CreateInvitationRequest,
  type CreateOrgUnitRequest,
  type CreateRoleRequest,
  type Member,
  type MemberHandover,
  type OrgUnitRow,
  type ResetLink,
  type RoleRow,
  type SetMemberOrgUnitsRequest,
  type UpdateOrgUnitRequest,
  type UpdateRoleRequest,
  type WorkspaceDetail,
} from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';

export interface OrgCalls {
  /** what the caller may press here (invite / manage members / manage roles) */
  workspace(): Promise<WorkspaceDetail>;
  /** every member, the deactivated ones too */
  members(): Promise<Member[]>;
  roles(): Promise<RoleRow[]>;
  createRole(body: CreateRoleRequest): Promise<RoleRow>;
  updateRole(id: string, body: UpdateRoleRequest): Promise<RoleRow>;
  orgUnits(): Promise<OrgUnitRow[]>;
  createOrgUnit(body: CreateOrgUnitRequest): Promise<OrgUnitRow>;
  updateOrgUnit(id: string, body: UpdateOrgUnitRequest): Promise<OrgUnitRow>;
  setMemberRoles(userId: string, roleIds: string[]): Promise<unknown>;
  setMemberOrgUnits(userId: string, body: SetMemberOrgUnitsRequest): Promise<unknown>;
  invite(body: CreateInvitationRequest): Promise<CreatedInvitation>;
  handover(userId: string): Promise<MemberHandover>;
  deactivate(userId: string, successorId: string): Promise<unknown>;
  /** a one-time reset link for a member; only where the instance mails nothing (self-hosted) */
  resetLink?: ((userId: string) => Promise<ResetLink>) | undefined;
}

/** A built-in role is named from its key, a custom one by its own name. */
export const roleName = (t: Translate, r: Pick<RoleRow, 'key' | 'name'>) =>
  r.name ?? t(`ik.role.${r.key}`);

/** A member's role keys as names, built-in or custom. */
export const roleOfKey = (t: Translate, roles: RoleRow[], key: string) => {
  const r = roles.find((x) => x.key === key);
  return r ? roleName(t, r) : t(`ik.role.${key}`);
};

/**
 * The two cards of built-in permissions (design PC-设置-角色与权限): the ticket / MR / release
 * work, and the workspace / people / connections around it. Every core key sits in one of them.
 */
export const PERMISSION_GROUPS: { key: 'work' | 'org'; perms: string[] }[] = [
  {
    key: 'work',
    perms: [
      'core:tickets:view',
      'core:tickets:create',
      'core:tickets:review',
      'core:tickets:cancel',
      'core:tickets:complete',
      'core:releases:run',
      'core:projects:view_all',
    ],
  },
  {
    key: 'org',
    perms: CORE_PERMISSIONS.filter(
      (k) =>
        ![
          'core:tickets:view',
          'core:tickets:create',
          'core:tickets:review',
          'core:tickets:cancel',
          'core:tickets:complete',
          'core:releases:run',
          'core:projects:view_all',
        ].includes(k),
    ),
  },
];

/** `core:tickets:view` → the i18n key of its name and its one-line description */
export const permKey = (k: string) => `org.perm.${k.replace(/^core:/, '').replace(/:/g, '.')}`;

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

export const primaryUnit = (m: Member) => m.org_units.find((o) => o.is_primary)?.org_unit_id;

/** yyyy-mm-dd of an ISO time, for date inputs and short labels */
export const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '');
