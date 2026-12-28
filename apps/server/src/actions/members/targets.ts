// 「成员与身份」里操作的对象：成员、部门、角色、邀请、关联的外部账号、认不出的人。页面给编号，人和 AI 说的是名字。看不了成员
// 目录的人，说名字、给编号都找不到人，也不告诉他有哪些名字。
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.ts';
import {
  connectors,
  identities,
  identityIssues,
  orgUnits,
  roles,
  tickets,
  users,
  workspaceInvitations,
  workspaceMembers,
} from '../../db/schema/index.ts';
import { ApiFailure } from '../../service/errors.ts';
import { permissionsOf, rolePermissions } from '../../service/iam-service.ts';
import { grants } from '@cloudcraft/core-protocol';
import { tr } from '../../service/i18n.ts';
import type { TargetKind } from '../define.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { idOf, list, said } from '../settings/targets.ts';

export const MemberRef = said('哪位成员：人说的名字或邮箱；说「我」就写「我」；人没说就先问');
export const UnitRef = said('哪个部门，用人说的名字；同名的写成「上级 / 部门」；人没说就先问');
export const RoleRef = said('哪个角色，用人说的名字；人没说就先问');

/** 谁在找；管成员的几项权限一项都没有的，这一页本来就打不开 */
async function finder(tx: Tx): Promise<string> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`select current_setting('app.current_user_id') as id`,
  );
  const perms = await permissionsOf(tx, rows[0]!.id);
  const keys = ['view', 'invite', 'manage', 'reset_password'].map((k) => `core:members:${k}`);
  if (![...keys, 'core:roles:manage'].some((k) => grants(perms, k)))
    throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:members:view' });
  return rows[0]!.id;
}

interface MemberTarget {
  id: string;
  projectId: null;
  name: string;
  email: string;
}
/** 在职的成员 */
export const MEMBER: TargetKind<MemberTarget> = {
  type: 'member',
  async find(tx, ref, lock) {
    const me = await finder(tx);
    const all = () =>
      tx
        .select({ id: users.id, name: users.displayName, email: users.email })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(and(eq(workspaceMembers.status, 'active'), isNull(workspaceMembers.deletedAt)))
        .orderBy(asc(users.displayName));
    const want = ref.trim().toLowerCase();
    let id = want === tr('named.me', undefined, 'zh-CN') ? me : undefined;
    id ??= await idOf(ref, 'member', async () => {
      const people = await all();
      const mailed = people.filter((x) => x.email.toLowerCase() === want);
      if (mailed.length) return mailed.map((x) => ({ id: x.id, name: ref }));
      // 重名的后面写上邮箱，问人的时候分得清
      const twice = (name: string) => people.filter((x) => x.name === name).length > 1;
      return people.map((x) => ({
        id: x.id,
        name: twice(x.name) ? `${x.name}（${x.email}）` : x.name,
      }));
    });
    const m = (await all()).find((x) => x.id === id);
    if (!m) throw new ApiFailure(404, 'member.not_found');
    if (lock)
      await tx
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, m.id))
        .for('update');
    return { ...m, projectId: null };
  },
};

/** 部门的全名：从最上面一级写下来 */
export async function unitPaths(tx: Tx): Promise<Map<string, string>> {
  const all = await tx.select().from(orgUnits).where(isNull(orgUnits.deletedAt));
  const byId = new Map(all.map((u) => [u.id, u]));
  const path = (id: string): string => {
    const u = byId.get(id)!;
    return u.parentId && byId.has(u.parentId) ? `${path(u.parentId)} / ${u.name}` : u.name;
  };
  return new Map(all.map((u) => [u.id, path(u.id)]));
}

export const ORG_UNIT: TargetKind<
  typeof orgUnits.$inferSelect & { projectId: null; path: string }
> = {
  type: 'org_unit',
  async find(tx, ref, lock) {
    await finder(tx);
    const paths = await unitPaths(tx);
    const id = await idOf(ref, 'org_unit', async () => {
      const all = [...paths].map(([id, path]) => ({ id, path, own: path.split(' / ').at(-1)! }));
      // 只说了部门自己的名字，正好只有一个
      const same = all.filter((x) => x.own.toLowerCase() === ref.trim().toLowerCase());
      return same.length === 1
        ? [{ id: same[0]!.id, name: same[0]!.own }]
        : all.map((x) => ({ id: x.id, name: x.path }));
    });
    const q = tx
      .select()
      .from(orgUnits)
      .where(and(eq(orgUnits.id, id), isNull(orgUnits.deletedAt)));
    const [u] = await (lock ? q.for('update') : q);
    if (!u) throw new ApiFailure(404, 'org_unit.not_found');
    return { ...u, projectId: null, path: paths.get(u.id) ?? u.name };
  },
};

/** 内置角色的名字在词条里，自己建的用它自己的名字 */
export const roleName = (r: { key: string; name: string | null }) =>
  r.name ?? tr(`ik.role.${r.key}`);

interface RoleTarget {
  id: string;
  projectId: null;
  key: string;
  name: string;
  perms: string[];
}
export const ROLE: TargetKind<RoleTarget> = {
  type: 'role',
  async find(tx, ref, lock) {
    await finder(tx);
    const rows = await tx
      .select({ id: roles.id, key: roles.key, name: roles.name, perms: rolePermissions })
      .from(roles)
      .where(isNull(roles.deletedAt))
      .orderBy(asc(roles.createdAt));
    const all = rows.map((r) => ({ ...r, name: roleName(r), projectId: null }));
    const id = await idOf(ref, 'role', async () => all);
    const r = all.find((x) => x.id === id);
    if (!r) throw new ApiFailure(404, 'role.not_found');
    if (lock) await tx.select({ id: roles.id }).from(roles).where(eq(roles.id, r.id)).for('update');
    return r;
  },
};

/** 还没领取的邀请：写了邮箱的说邮箱，没写的说是哪个角色、谁发的 */
export const INVITATION: TargetKind<
  typeof workspaceInvitations.$inferSelect & { projectId: null; name: string }
> = {
  type: 'invitation',
  async find(tx, ref, lock) {
    await finder(tx);
    const q = tx
      .select({ i: workspaceInvitations, key: roles.key, role: roles.name, by: users.displayName })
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
      .orderBy(asc(workspaceInvitations.createdAt));
    const all = (await (lock ? q.for('update', { of: workspaceInvitations }) : q)).map((x) => ({
      ...x.i,
      projectId: null,
      name:
        x.i.invitedEmail ??
        tr('ai.card.member.any_email', { role: roleName({ key: x.key, name: x.role }), by: x.by }),
    }));
    const id = await idOf(ref, 'invitation', async () => all);
    const i = all.find((x) => x.id === id);
    if (!i) throw new ApiFailure(404, 'invitation.not_found');
    return i;
  },
};

/** 名字：谁 · 哪个平台 · 平台上叫什么 */
export const IDENTITY: TargetKind<
  typeof identities.$inferSelect & { projectId: null; name: string }
> = {
  type: 'identity',
  async find(tx, ref, lock) {
    await finder(tx);
    const q = tx
      .select({ i: identities, who: users.displayName, at: connectors.name })
      .from(identities)
      .innerJoin(users, eq(users.id, identities.userId))
      .innerJoin(connectors, eq(connectors.id, identities.connectorId))
      .orderBy(asc(users.displayName), asc(identities.createdAt));
    const all = (await (lock ? q.for('update', { of: identities }) : q)).map((x) => ({
      ...x.i,
      projectId: null,
      name: [x.who, x.at, x.i.externalDisplay || x.i.externalId].join(' · '),
    }));
    const id = await idOf(ref, 'identity', async () => all);
    const i = all.find((x) => x.id === id);
    if (!i) throw new ApiFailure(404, 'identity.not_found');
    return i;
  },
};

/** 收进来的单上写的人对不上成员；名字：单号 · 平台上叫什么。看得见那张单的人才看得见 */
export const IDENTITY_ISSUE: TargetKind<typeof identityIssues.$inferSelect & { name: string }> = {
  type: 'identity_issue',
  async find(tx, ref, lock) {
    const q = tx
      .select({ i: identityIssues, key: tickets.externalKey, seq: tickets.seqNo })
      .from(identityIssues)
      .innerJoin(tickets, eq(tickets.id, identityIssues.ticketId))
      .where(isNull(identityIssues.deletedAt))
      .orderBy(asc(identityIssues.createdAt));
    const all = (await (lock ? q.for('update', { of: identityIssues }) : q)).map((x) => ({
      ...x.i,
      name: [
        x.key ?? ticketNo(x.seq),
        x.i.externalDisplay ?? x.i.externalId ?? tr('ik.iss.nobody'),
      ].join(' · '),
    }));
    const id = await idOf(ref, 'identity_issue', async () =>
      all.filter((x) => x.status === 'open'),
    );
    const i = all.find((x) => x.id === id);
    if (!i) throw new ApiFailure(404, 'identity_issue.not_found');
    return i;
  },
};

/**
 * AI 不能替说话的人给他自己加权限（docs/10 §6.9）。写在 `card` 里：AI 送来的，出卡前、点了确认以后都要过它；人自己在
 * 页面上点的不出卡，照页面上的规矩来。
 */
export const notForSelf = (more: boolean) => {
  if (more) throw new ApiFailure(403, 'member.ai_self_access');
};

export const none = (xs: readonly string[]) => (xs.length ? list(xs) : tr('ai.card.none'));
