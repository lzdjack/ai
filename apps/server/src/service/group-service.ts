// 集团 (M3q, docs/06 §10.1; 01 PC-企业管理后台-集团汇总 / 集团管理员 / 所属集团). A group sits above
// several enterprise workspaces and sees their numbers only: no tickets, code, member lists,
// connectors or records, and no say in their settings. Group admins come from the members of the
// group's workspaces and count once they accept; at least one stays. A workspace joins and leaves by
// its own admin (所属集团), and is in one group at a time; once it leaves, its numbers are gone from
// the group, earlier ones too (they are read live). Invitations lapse after CC_GROUP_INVITE_DAYS.
import type {
  GroupAdmin,
  GroupInvite,
  GroupInviteRequest,
  GroupMembership,
  GroupPeriod,
  GroupSummary,
  GroupWorkspace,
  MyGroup,
  RenameGroupRequest,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  organizationAdmins,
  organizationInvites,
  organizations,
  users,
  workspaces,
} from '../db/schema/index.ts';
import { recordEvent } from '../db/write.ts';
import {
  activeAdmins,
  enterGroupWorkspace,
  groupName,
  isGroupAdmin,
  memberWorkspace,
} from '../repo/group-repo.ts';
import type { AccountSettings } from './account-service.ts';
import { asAdmin, type AdminCtx } from './admin-service.ts';
import { ApiFailure } from './errors.ts';
import { tellGroupAdmins, tellInGroup } from './group-notify.ts';
import { tr } from './i18n.ts';
import { membersWith } from './iam-service.ts';
import { notify } from './notify-service.ts';

const ADMIN = 'core:workspace:manage';
const DAY_MS = 86_400_000;
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
const inviteDays = (s: AccountSettings) => s.groupInviteDays ?? 7;

// ---------- the group's side: a 集团管理后台 session ----------

/** The group of an /admin session, checked again: a group admin still in one of its workspaces. */
async function groupOf(db: Db, a: AdminCtx): Promise<string> {
  const orgId = a.organizationId;
  if (!orgId || !(await isGroupAdmin(db.orm, orgId, a.userId)))
    throw new ApiFailure(403, 'group.forbidden');
  return orgId;
}

/** [since, until) of the period, and the same length just before it. */
function windows(period: GroupPeriod, now = new Date()) {
  let since: Date;
  if (period === 'quarter') {
    since = new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3, 1));
  } else since = new Date(now.getTime() - (period === '7d' ? 7 : 30) * DAY_MS);
  const before = new Date(since.getTime() - (now.getTime() - since.getTime()));
  return { since, until: now, before };
}

type SummaryRow = {
  workspace_id: string;
  name: string;
  admin_name: string | null;
  admin_count: number;
  member_count: number;
  open_count: number;
  fixed_count: number;
  fix_seconds: number | null;
  runners_online: number;
  runners_total: number;
  last_active_at: Date | string | null;
};

async function summaryRows(tx: Tx, orgId: string, userId: string, since: Date, until: Date) {
  const r = await tx.execute<SummaryRow>(
    sql`select * from app_org_summary(${orgId}::uuid, ${userId}::uuid, ${since.toISOString()}::timestamptz, ${until.toISOString()}::timestamptz)`,
  );
  return r.rows;
}

/** 各空间汇总 */
export async function summary(
  db: Db,
  s: AccountSettings,
  a: AdminCtx,
  period: GroupPeriod,
): Promise<GroupSummary> {
  const orgId = await groupOf(db, a);
  const w = windows(period);
  return db.orm.transaction(async (tx) => {
    const rows = await summaryRows(tx, orgId, a.userId, w.since, w.until);
    const prev = await summaryRows(tx, orgId, a.userId, w.before, w.since);
    const total = await tx.execute<{ n: number }>(
      sql`select app_org_member_total(${orgId}::uuid, ${a.userId}::uuid) as n`,
    );
    const invites = await tx.execute<{
      id: string;
      workspace_name: string;
      created_at: Date | string;
      expires_at: Date | string;
    }>(sql`select * from app_org_pending_invites(${orgId}::uuid, ${a.userId}::uuid)`);
    const fixed = rows.reduce((n, r) => n + r.fixed_count, 0);
    const seconds = rows.reduce((n, r) => n + (r.fix_seconds ?? 0) * r.fixed_count, 0);
    return {
      period,
      workspaces: rows.map((r): GroupWorkspace => ({
        id: r.workspace_id,
        name: r.name,
        admin_name: r.admin_name,
        admin_count: r.admin_count,
        member_count: r.member_count,
        open_count: r.open_count,
        fixed_count: r.fixed_count,
        fix_seconds: r.fix_seconds,
        runners_online: r.runners_online,
        runners_total: r.runners_total,
        last_active_at: iso(r.last_active_at),
      })),
      invites: invites.rows.map((i) => ({
        id: i.id,
        workspace_name: i.workspace_name,
        created_at: iso(i.created_at)!,
        expires_at: iso(i.expires_at)!,
      })),
      member_total: total.rows[0]?.n ?? 0,
      fixed_total: fixed,
      fixed_before: prev.reduce((n, r) => n + r.fixed_count, 0),
      fix_seconds: fixed ? seconds / fixed : null,
      invite_days: inviteDays(s),
    };
  });
}

/** Tells the admins of the invited workspace (the transaction is in it). */
async function tellInvited(tx: Tx, orgId: string, actorId: string, wsId: string, key: string) {
  const ctx: ActorCtx = { workspaceId: wsId, actorUserId: actorId, clientSource: 'api' };
  const [me] = await tx.select().from(users).where(eq(users.id, actorId));
  const group = await groupName(tx, orgId);
  for (const admin of await membersWith(tx, ADMIN))
    await notify(tx, ctx, admin, {
      eventType: 'group_invited',
      dedupeKey: key,
      refType: 'organization',
      refId: orgId,
      title: tr('notify.group_invited.title', { group }),
      body: tr('notify.group_invited.body', { name: me!.displayName, group }),
    });
}

async function pendingInvite(tx: Tx, orgId: string, id: string) {
  const [i] = await tx
    .select()
    .from(organizationInvites)
    .where(
      and(
        eq(organizationInvites.id, id),
        eq(organizationInvites.organizationId, orgId),
        eq(organizationInvites.status, 'pending'),
      ),
    )
    .for('update');
  if (!i) throw new ApiFailure(404, 'group.invite_not_found');
  return i;
}

/**
 * 邀请空间加入: the enterprise workspace with that name one of whose admins has that address. Nothing
 * that matches both reads the same as one already in a group, so nothing about either leaks.
 */
export async function invite(
  db: Db,
  s: AccountSettings,
  a: AdminCtx,
  req: GroupInviteRequest,
): Promise<GroupInvite> {
  const orgId = await groupOf(db, a);
  return db.orm.transaction(async (tx) => {
    const r = await tx.execute<{ invite_id: string; workspace_id: string; fresh: boolean }>(
      sql`select * from app_org_invite(${orgId}::uuid, ${a.userId}::uuid, ${req.workspace_name.trim()}, ${req.admin_email.trim()}, ${inviteDays(s)}::int)`,
    );
    const hit = r.rows[0];
    if (!hit) throw new ApiFailure(404, 'group.invite_no_match');
    const [i] = await tx
      .select()
      .from(organizationInvites)
      .where(eq(organizationInvites.id, hit.invite_id));
    if (hit.fresh)
      await tellInvited(tx, orgId, a.userId, hit.workspace_id, `group_invited:${i!.id}`);
    return {
      id: i!.id,
      workspace_name: req.workspace_name.trim(),
      created_at: i!.createdAt.toISOString(),
      expires_at: i!.expiresAt.toISOString(),
    };
  });
}

/** 再发一次: the invitation waits another CC_GROUP_INVITE_DAYS and the admins hear again. */
export async function resendInvite(
  db: Db,
  s: AccountSettings,
  a: AdminCtx,
  id: string,
): Promise<void> {
  const orgId = await groupOf(db, a);
  await db.orm.transaction(async (tx) => {
    const i = await pendingInvite(tx, orgId, id);
    const [row] = await tx
      .update(organizationInvites)
      .set({
        expiresAt: new Date(Date.now() + inviteDays(s) * DAY_MS),
        rev: sql`rev + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(organizationInvites.id, i.id))
      .returning();
    await enterGroupWorkspace(tx, orgId, a.userId, i.workspaceId);
    await tellInvited(tx, orgId, a.userId, i.workspaceId, `group_invited:${i.id}:${row!.rev}`);
  });
}

/** 撤回 */
export async function withdrawInvite(db: Db, a: AdminCtx, id: string): Promise<void> {
  const orgId = await groupOf(db, a);
  await db.orm.transaction(async (tx) => {
    const i = await pendingInvite(tx, orgId, id);
    await tx
      .update(organizationInvites)
      .set({ status: 'withdrawn', rev: sql`rev + 1`, updatedAt: sql`now()` })
      .where(eq(organizationInvites.id, i.id));
  });
}

export async function listAdmins(db: Db, a: AdminCtx): Promise<GroupAdmin[]> {
  const orgId = await groupOf(db, a);
  const r = await db.orm.execute<{
    id: string;
    user_id: string;
    display_name: string;
    email: string;
    workspace_name: string;
    status: 'pending' | 'active';
    invited_by_name: string | null;
    created_at: Date | string;
    accepted_at: Date | string | null;
  }>(sql`select * from app_org_admins(${orgId}::uuid, ${a.userId}::uuid)`);
  return r.rows.map((x) => ({
    ...x,
    created_at: iso(x.created_at)!,
    accepted_at: iso(x.accepted_at),
  }));
}

/** 添加集团管理员: a member of one of the group's workspaces, by address; counts once they accept. */
export async function addAdmin(db: Db, a: AdminCtx, email: string): Promise<GroupAdmin[]> {
  const orgId = await groupOf(db, a);
  await db.orm.transaction(async (tx) => {
    const c = await tx.execute<{ user_id: string; workspace_id: string }>(
      sql`select * from app_org_admin_candidate(${orgId}::uuid, ${a.userId}::uuid, ${email.trim()})`,
    );
    const hit = c.rows[0];
    if (!hit) throw new ApiFailure(404, 'group.admin_not_member');
    const [row] = await tx
      .insert(organizationAdmins)
      .values({
        organizationId: orgId,
        userId: hit.user_id,
        fromWorkspaceId: hit.workspace_id,
        status: 'pending',
        invitedBy: a.userId,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) throw new ApiFailure(409, 'group.admin_exists');
    const [me] = await tx.select().from(users).where(eq(users.id, a.userId));
    const group = await groupName(tx, orgId);
    await tellInGroup(tx, orgId, a.userId, hit.workspace_id, hit.user_id, {
      eventType: 'group_admin_invited',
      dedupeKey: `group_admin_invited:${row.id}`,
      refType: 'organization',
      refId: orgId,
      title: tr('notify.group_admin_invited.title', { name: me!.displayName, group }),
      body: tr('notify.group_admin_invited.body', { group }),
    });
  });
  return listAdmins(db, a);
}

/** 移除 an admin (one still waiting: 撤回). The last one who counts stays. */
export async function removeAdmin(db: Db, a: AdminCtx, id: string): Promise<GroupAdmin[]> {
  const orgId = await groupOf(db, a);
  await db.orm.transaction(async (tx) => {
    // one at a time per group, so two removals never leave none
    await tx.execute(sql`select 1 from organizations where id = ${orgId} for update`);
    const [row] = await tx
      .select()
      .from(organizationAdmins)
      .where(
        and(
          eq(organizationAdmins.id, id),
          eq(organizationAdmins.organizationId, orgId),
          sql`${organizationAdmins.status} in ('pending', 'active')`,
        ),
      );
    if (!row) throw new ApiFailure(404, 'group.admin_not_found');
    if (row.status === 'active') {
      const others = (await activeAdmins(tx, orgId)).filter((x) => x.user_id !== row.userId);
      if (!others.length) throw new ApiFailure(409, 'group.last_admin');
    }
    await tx
      .update(organizationAdmins)
      .set({ status: 'removed', endedAt: sql`now()`, rev: sql`rev + 1`, updatedAt: sql`now()` })
      .where(eq(organizationAdmins.id, row.id));
    if (row.status === 'active') {
      const [who] = await tx.select().from(users).where(eq(users.id, row.userId));
      const group = await groupName(tx, orgId);
      await tellGroupAdmins(tx, orgId, a.userId, [a.userId], {
        eventType: 'group_admin_removed',
        dedupeKey: `group_admin_removed:${row.id}`,
        refType: 'organization',
        refId: orgId,
        title: tr('notify.group_admin_removed.title', { name: who!.displayName, group }),
      });
    }
  });
  return listAdmins(db, a);
}

/**
 * 改集团名称: recorded in the security audit of the admin's own workspace in the group, and the other
 * group admins hear. Renamed by someone else meanwhile: 409 with the name it has now and its rev.
 */
export async function rename(db: Db, a: AdminCtx, req: RenameGroupRequest): Promise<void> {
  const orgId = await groupOf(db, a);
  const name = req.name.trim();
  await db.orm.transaction(async (tx) => {
    const [o] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .for('update');
    // again under the lock removeAdmin takes: removed meanwhile, no more renaming
    const ws = await memberWorkspace(tx, orgId, a.userId);
    if (!o || !ws || !(await isGroupAdmin(tx, orgId, a.userId)))
      throw new ApiFailure(403, 'group.forbidden');
    if (o.rev !== req.rev)
      throw new ApiFailure(409, 'group.name_changed', { name: o.name, rev: o.rev });
    if (o.name === name) return;
    const [row] = await tx
      .update(organizations)
      .set({ name, rev: sql`rev + 1`, updatedAt: sql`now()` })
      .where(eq(organizations.id, orgId))
      .returning();
    await enterGroupWorkspace(tx, orgId, a.userId, ws);
    await recordEvent(
      tx,
      { workspaceId: ws, actorUserId: a.userId, clientSource: 'api' },
      {
        category: 'security_audit',
        action: 'update',
        entityType: 'organizations',
        entityId: orgId,
        display: name,
        before: { name: o.name },
        after: { name },
        revertMode: 'non_revertible',
      },
    );
    const [me] = await tx.select().from(users).where(eq(users.id, a.userId));
    await tellGroupAdmins(tx, orgId, a.userId, [a.userId], {
      eventType: 'group_renamed',
      dedupeKey: `group_renamed:${orgId}:${row!.rev}`,
      refType: 'organization',
      refId: orgId,
      title: tr('notify.group_renamed.title', {
        name: me!.displayName,
        before: o.name,
        group: name,
      }),
    });
  });
}

/** 集团管理后台 ↗ on the desktop: the groups the person looks after or is asked to. */
export async function myGroups(db: Db, userId: string): Promise<MyGroup[]> {
  const r = await db.orm.execute<MyGroup>(sql`
    select o.id, o.name, a.status from organization_admins a
    join organizations o on o.id = a.organization_id
    where a.user_id = ${userId} and a.status in ('pending', 'active')
      and app_org_member_ws(a.organization_id, a.user_id) is not null
    order by o.name`);
  return r.rows;
}

// ---------- the workspace's side: 所属集团 in its own /admin ----------

async function namesIn(tx: Tx, orgId: string, wsId: string): Promise<string[]> {
  const r = await tx.execute<{ n: string }>(
    sql`select n from app_org_workspace_names(${orgId}::uuid, ${wsId}::uuid) as n`,
  );
  return r.rows.map((x) => x.n);
}

async function readMembership(tx: Tx, wsId: string): Promise<GroupMembership> {
  const [w] = await tx.select().from(workspaces).where(eq(workspaces.id, wsId));
  const invites = await tx
    .select({
      id: organizationInvites.id,
      orgId: organizationInvites.organizationId,
      orgName: organizations.name,
      by: users.displayName,
      byEmail: users.email,
      createdAt: organizationInvites.createdAt,
      expiresAt: organizationInvites.expiresAt,
    })
    .from(organizationInvites)
    .innerJoin(organizations, eq(organizations.id, organizationInvites.organizationId))
    .innerJoin(users, eq(users.id, organizationInvites.invitedBy))
    .where(
      and(
        eq(organizationInvites.workspaceId, wsId),
        eq(organizationInvites.status, 'pending'),
        sql`${organizationInvites.expiresAt} > now()`,
      ),
    )
    .orderBy(desc(organizationInvites.createdAt));
  let group: GroupMembership['group'] = null;
  const orgId = w!.organizationId;
  if (orgId) {
    const [o] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
    const [joined] = await tx
      .select({ at: organizationInvites.decidedAt })
      .from(organizationInvites)
      .where(
        and(
          eq(organizationInvites.workspaceId, wsId),
          eq(organizationInvites.organizationId, orgId),
          eq(organizationInvites.status, 'accepted'),
        ),
      )
      .orderBy(desc(organizationInvites.decidedAt))
      .limit(1);
    const admins = await activeAdmins(tx, orgId);
    const names = admins.length
      ? (
          await tx.execute<{ n: string }>(
            sql`select display_name as n from users where id in (${sql.join(
              admins.map((x) => sql`${x.user_id}::uuid`),
              sql`, `,
            )}) order by display_name`,
          )
        ).rows.map((x) => x.n)
      : [];
    group = {
      id: orgId,
      name: o!.name,
      joined_at: iso(joined?.at ?? o!.createdAt)!,
      workspace_names: await namesIn(tx, orgId, wsId),
      admin_names: names,
    };
  }
  return {
    group,
    invites: await Promise.all(
      invites.map(async (i) => ({
        id: i.id,
        organization_name: i.orgName,
        invited_by_name: i.by,
        invited_by_email: i.byEmail,
        created_at: i.createdAt.toISOString(),
        expires_at: i.expiresAt.toISOString(),
        workspace_names: await namesIn(tx, i.orgId, wsId),
      })),
    ),
  };
}

export function membership(db: Db, a: AdminCtx): Promise<GroupMembership> {
  return asAdmin(db, a.userId, a.workspaceId, (tx) => readMembership(tx, a.workspaceId));
}

async function enterprise(tx: Tx, wsId: string) {
  const [w] = await tx.select().from(workspaces).where(eq(workspaces.id, wsId)).for('update');
  if (w!.kind !== 'organization') throw new ApiFailure(409, 'group.not_enterprise');
  return w!;
}

async function setGroup(
  tx: Tx,
  ctx: ActorCtx,
  wsId: string,
  before: string | null,
  after: string | null,
) {
  await tx
    .update(workspaces)
    .set({ organizationId: after, rev: sql`rev + 1`, updatedAt: sql`now()` })
    .where(eq(workspaces.id, wsId));
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: 'update',
    entityType: 'workspaces',
    entityId: wsId,
    before: { organization_id: before },
    after: { organization_id: after },
    revertMode: 'non_revertible',
  });
}

/** 新建集团: this workspace is its first, its admin the first group admin. */
export function createGroup(db: Db, a: AdminCtx, name: string): Promise<GroupMembership> {
  return asAdmin(db, a.userId, a.workspaceId, async (tx, ctx) => {
    const w = await enterprise(tx, a.workspaceId);
    if (w.organizationId) throw new ApiFailure(409, 'group.already_in_group');
    const [o] = await tx
      .insert(organizations)
      .values({ name: name.trim(), createdBy: a.userId })
      .returning();
    await tx.insert(organizationAdmins).values({
      organizationId: o!.id,
      userId: a.userId,
      fromWorkspaceId: a.workspaceId,
      status: 'active',
      acceptedAt: new Date(),
    });
    await setGroup(tx, ctx, a.workspaceId, null, o!.id);
    return readMembership(tx, a.workspaceId);
  });
}

async function ownInvite(tx: Tx, wsId: string, id: string) {
  const [i] = await tx
    .select()
    .from(organizationInvites)
    .where(
      and(
        eq(organizationInvites.id, id),
        eq(organizationInvites.workspaceId, wsId),
        eq(organizationInvites.status, 'pending'),
        sql`${organizationInvites.expiresAt} > now()`,
      ),
    )
    .for('update');
  if (!i) throw new ApiFailure(404, 'group.invite_not_found');
  return i;
}

/** 同意加入 / 拒绝 an invitation; the group's admins hear either way. */
export function decideInvite(
  db: Db,
  a: AdminCtx,
  id: string,
  accept: boolean,
): Promise<GroupMembership> {
  return asAdmin(db, a.userId, a.workspaceId, async (tx, ctx) => {
    const w = await enterprise(tx, a.workspaceId);
    const i = await ownInvite(tx, a.workspaceId, id);
    if (accept && w.organizationId) throw new ApiFailure(409, 'group.already_in_group');
    await tx
      .update(organizationInvites)
      .set({
        status: accept ? 'accepted' : 'rejected',
        decidedBy: a.userId,
        decidedAt: sql`now()`,
        rev: sql`rev + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(organizationInvites.id, i.id));
    if (accept) await setGroup(tx, ctx, a.workspaceId, null, i.organizationId);
    else
      await recordEvent(tx, ctx, {
        category: 'security_audit',
        action: 'update',
        entityType: 'organization_invites',
        entityId: i.id,
        before: { status: 'pending' },
        after: { status: 'rejected' },
        revertMode: 'non_revertible',
      });
    const out = await readMembership(tx, a.workspaceId);
    const group = await groupName(tx, i.organizationId);
    await tellGroupAdmins(tx, i.organizationId, a.userId, [], {
      eventType: accept ? 'group_joined' : 'group_invite_rejected',
      dedupeKey: `group_invite_decided:${i.id}`,
      refType: 'organization',
      refId: i.organizationId,
      title: tr(accept ? 'notify.group_joined.title' : 'notify.group_invite_rejected.title', {
        ws: w.name,
        group,
      }),
    });
    return out;
  });
}

/** 退出集团: the group stops seeing this workspace at once, its earlier numbers too. */
export function leaveGroup(db: Db, a: AdminCtx): Promise<GroupMembership> {
  return asAdmin(db, a.userId, a.workspaceId, async (tx, ctx) => {
    const w = await enterprise(tx, a.workspaceId);
    const orgId = w.organizationId;
    if (!orgId) throw new ApiFailure(409, 'group.not_in_group');
    const group = await groupName(tx, orgId);
    // told while still linked, then back in this workspace for the change itself
    await tellGroupAdmins(tx, orgId, a.userId, [], {
      eventType: 'group_left',
      dedupeKey: `group_left:${a.workspaceId}:${Date.now()}`,
      refType: 'organization',
      refId: orgId,
      title: tr('notify.group_left.title', { ws: w.name, group }),
    });
    await tx.execute(sql`select app_enter(${a.userId}::uuid, ${a.workspaceId}::uuid)`);
    await setGroup(tx, ctx, a.workspaceId, orgId, null);
    return readMembership(tx, a.workspaceId);
  });
}
