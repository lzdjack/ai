// The enterprise admin `/admin` (docs/06 §10.1): the desktop asks for a 60-second one-time handoff
// code (ws_tickets channel 'admin_handoff'); the browser shows a confirmation page and trades the code
// for an /admin session held in an HttpOnly cookie (admin_sessions keeps only its sha256). Every
// /admin request checks the session and, again, the permission to manage the workspace; writes also
// carry a CSRF token derived from the session. Bearer tokens are never accepted under /admin.
import crypto from 'node:crypto';
import {
  ADMIN_HANDOFF_SECONDS,
  ADMIN_PERMISSION,
  AUDIT_PERMISSION,
  grants,
  type AdminHandoff,
  type AdminHandoffPreview,
  type AdminSession,
} from '@cloudcraft/core-protocol';
import { eq, isNull, and, sql } from 'drizzle-orm';
import type { Db, Tx, ActorCtx } from '../db/client.ts';
import {
  adminSessions,
  organizationAdmins,
  organizations,
  users,
  workspaces,
  wsTickets,
} from '../db/schema/index.ts';
import { recordEvent } from '../db/write.ts';
import { consumeWsTicket, liveAdminSession, peekWsTicket } from '../repo/account-repo.ts';
import { groupName, isGroupAdmin, liveAdminRow, memberWorkspace } from '../repo/group-repo.ts';
import type { AccountSettings } from './account-service.ts';
import { randomToken, sha256 } from './auth-crypto.ts';
import { ApiFailure } from './errors.ts';
import { tellGroupAdmins, tellInGroup } from './group-notify.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';

/** How long an /admin session lasts when CC_ADMIN_SESSION_HOURS is not set. */
export const ADMIN_SESSION_HOURS = 8;

export interface AdminCtx {
  sessionId: string;
  userId: string;
  workspaceId: string;
  /** a 集团管理后台 session of this group (M3q); workspaceId is then the admin's own workspace in it */
  organizationId: string | null;
  expiresAt: string;
}

/** A transaction of the admin in their workspace; no longer allowed to manage it reads as 403. */
export async function asAdmin<T>(
  db: Db,
  userId: string,
  workspaceId: string,
  fn: (tx: Tx, ctx: ActorCtx) => Promise<T>,
): Promise<T> {
  try {
    return await inWorkspace(db, userId, workspaceId, async (tx, ctx) => {
      if (!grants(await permissionsOf(tx, userId), ADMIN_PERMISSION))
        throw new ApiFailure(403, 'admin.forbidden', {
          workspace_name: await nameOf(tx, workspaceId),
        });
      return fn(tx, ctx);
    });
  } catch (e) {
    // left the workspace (or it is gone): the same answer, without naming it
    if (e instanceof ApiFailure && e.code === 'workspace.not_found')
      throw new ApiFailure(403, 'admin.forbidden');
    throw e;
  }
}

async function nameOf(tx: Tx, workspaceId: string): Promise<string> {
  const [w] = await tx
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return w?.name ?? '';
}

/** 「企业管理后台 ↗」: a code for `/admin/#token=…`, only for someone who may manage the workspace. */
export async function issueHandoff(db: Db, userId: string, wsId: string): Promise<AdminHandoff> {
  return asAdmin(db, userId, wsId, async (tx) => {
    const token = randomToken(24);
    await tx.insert(wsTickets).values({
      userId,
      workspaceId: wsId,
      channel: 'admin_handoff',
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + ADMIN_HANDOFF_SECONDS * 1000),
    });
    return { token, expires_in: ADMIN_HANDOFF_SECONDS };
  });
}

/** What the confirmation page names; the code stays usable. Expired or used: 410. */
export async function previewHandoff(db: Db, token: string): Promise<AdminHandoffPreview> {
  const t = await peekWsTicket(db.orm, sha256(token), 'admin_handoff');
  if (!t) {
    const g = await peekWsTicket(db.orm, sha256(token), 'group_handoff');
    if (!g?.organization_id) throw new ApiFailure(410, 'admin.handoff_invalid');
    const orgId = g.organization_id;
    return db.orm.transaction(async (tx) => {
      const row = await groupStanding(tx, orgId, g.user_id);
      return {
        workspace_id: g.workspace_id,
        workspace_name: '',
        organization: {
          id: orgId,
          name: await groupName(tx, orgId),
          invited_by: row.status === 'pending' ? row.invited_by_name : null,
          pending: row.status === 'pending',
        },
      };
    });
  }
  return asAdmin(db, t.user_id, t.workspace_id, async (tx) => ({
    workspace_id: t.workspace_id,
    workspace_name: await nameOf(tx, t.workspace_id),
    organization: null,
  }));
}

/** A group admin (or one asked to be) still in one of the group's workspaces; otherwise 403. */
async function groupStanding(tx: Tx, orgId: string, userId: string) {
  const row = await liveAdminRow(tx, orgId, userId);
  if (!row || !(await memberWorkspace(tx, orgId, userId)))
    throw new ApiFailure(403, 'group.forbidden');
  return row;
}

/** 集团管理后台 ↗ (M3q): a code for `/admin/#token=…`, for a group admin or one asked to be. */
export async function issueGroupHandoff(
  db: Db,
  userId: string,
  orgId: string,
): Promise<AdminHandoff> {
  return db.orm.transaction(async (tx) => {
    await groupStanding(tx, orgId, userId);
    const ws = (await memberWorkspace(tx, orgId, userId))!;
    const token = randomToken(24);
    await tx.insert(wsTickets).values({
      userId,
      workspaceId: ws,
      organizationId: orgId,
      channel: 'group_handoff',
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + ADMIN_HANDOFF_SECONDS * 1000),
    });
    return { token, expires_in: ADMIN_HANDOFF_SECONDS };
  });
}

/** 拒绝 on the confirmation page of someone asked to be a group admin: uses the code, tells who asked. */
export async function declineGroupHandoff(db: Db, token: string): Promise<void> {
  const t = await consumeWsTicket(db.orm, sha256(token), 'group_handoff');
  if (!t?.organization_id) throw new ApiFailure(410, 'admin.handoff_invalid');
  const orgId = t.organization_id;
  await db.orm.transaction(async (tx) => {
    const row = await liveAdminRow(tx, orgId, t.user_id);
    if (row?.status !== 'pending') throw new ApiFailure(409, 'group.admin_not_pending');
    // told while still asked (app_org_enter lets one asked in), then marked declined
    const by = row.invited_by;
    const byWs = by ? await memberWorkspace(tx, orgId, by) : null;
    if (by && byWs) {
      const [me] = await tx.select().from(users).where(eq(users.id, t.user_id));
      const group = await groupName(tx, orgId);
      await tellInGroup(tx, orgId, t.user_id, byWs, by, {
        eventType: 'group_admin_declined',
        dedupeKey: `group_admin_declined:${row.id}`,
        refType: 'organization',
        refId: orgId,
        title: tr('notify.group_admin_declined.title', { name: me!.displayName, group }),
      });
    }
    await tx
      .update(organizationAdmins)
      .set({ status: 'declined', endedAt: sql`now()`, rev: sql`rev + 1`, updatedAt: sql`now()` })
      .where(eq(organizationAdmins.id, row.id));
  });
}

/**
 * Uses the code (once, whatever follows), checks the permission as it is now, and opens a session.
 * Returns the cookie value with the session the page needs.
 */
export async function exchangeHandoff(
  db: Db,
  s: AccountSettings,
  token: string,
  accept = false,
): Promise<{ cookie: string; maxAge: number; session: AdminSession }> {
  const hash = sha256(token);
  const t =
    (await consumeWsTicket(db.orm, hash, 'admin_handoff')) ??
    (await consumeWsTicket(db.orm, hash, 'group_handoff'));
  if (!t) throw new ApiFailure(410, 'admin.handoff_invalid');
  const hours = s.adminSessionHours ?? ADMIN_SESSION_HOURS;
  const cookie = randomToken(32);
  const expiresAt = new Date(Date.now() + hours * 3600_000);
  const orgId = t.organization_id;
  if (orgId) {
    const ctx = await db.orm.transaction(async (tx) => {
      const row = await groupStanding(tx, orgId, t.user_id);
      const ws = (await memberWorkspace(tx, orgId, t.user_id))!;
      const [session] = await tx
        .insert(adminSessions)
        .values({
          userId: t.user_id,
          workspaceId: ws,
          organizationId: orgId,
          tokenHash: sha256(cookie),
          expiresAt,
        })
        .returning();
      if (row.status === 'pending') {
        if (!accept) throw new ApiFailure(409, 'group.admin_not_accepted');
        await tx
          .update(organizationAdmins)
          .set({
            status: 'active',
            acceptedAt: sql`now()`,
            rev: sql`rev + 1`,
            updatedAt: sql`now()`,
          })
          .where(eq(organizationAdmins.id, row.id));
        const [me] = await tx.select().from(users).where(eq(users.id, t.user_id));
        const group = await groupName(tx, orgId);
        await tellGroupAdmins(tx, orgId, t.user_id, [t.user_id], {
          eventType: 'group_admin_added',
          dedupeKey: `group_admin_added:${row.id}`,
          refType: 'organization',
          refId: orgId,
          title: tr('notify.group_admin_added.title', { name: me!.displayName, group }),
        });
      }
      return {
        sessionId: session!.id,
        userId: t.user_id,
        workspaceId: ws,
        organizationId: orgId,
        expiresAt: expiresAt.toISOString(),
      };
    });
    return { cookie, maxAge: hours * 3600, session: await sessionView(db, s, ctx) };
  }
  const ctx = await asAdmin(db, t.user_id, t.workspace_id, async (tx, actx) => {
    const [row] = await tx
      .insert(adminSessions)
      .values({
        userId: t.user_id,
        workspaceId: t.workspace_id,
        tokenHash: sha256(cookie),
        expiresAt,
      })
      .returning();
    await recordEvent(tx, actx, {
      category: 'security_audit',
      action: 'create',
      entityType: 'admin_sessions',
      entityId: row!.id,
      after: { user_id: t.user_id, expires_at: row!.expiresAt.toISOString() },
      revertMode: 'non_revertible',
    });
    return {
      sessionId: row!.id,
      userId: t.user_id,
      workspaceId: t.workspace_id,
      organizationId: null,
      expiresAt: row!.expiresAt.toISOString(),
    };
  });
  return { cookie, maxAge: hours * 3600, session: await sessionView(db, s, ctx) };
}

/** The session of a cookie; none, expired, signed out or the account disabled: 401. */
export async function resolveSession(db: Db, cookie: string | null): Promise<AdminCtx> {
  const r = cookie ? await liveAdminSession(db.orm, sha256(cookie)) : null;
  if (!r) throw new ApiFailure(401, 'admin.signed_out');
  return {
    sessionId: r.id,
    userId: r.user_id,
    workspaceId: r.workspace_id,
    organizationId: r.organization_id,
    expiresAt: new Date(r.expires_at).toISOString(),
  };
}

/** The CSRF token of a session: derived, so nothing more is stored; useless without the cookie. */
export const csrfToken = (s: AccountSettings, sessionId: string) =>
  crypto
    .createHmac('sha256', s.authSecret)
    .update(`cc-admin-csrf.${sessionId}`)
    .digest('base64url');

export function checkCsrf(s: AccountSettings, a: AdminCtx, header: string | undefined) {
  const want = Buffer.from(csrfToken(s, a.sessionId));
  const got = Buffer.from(header ?? '');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want))
    throw new ApiFailure(403, 'admin.csrf_invalid');
}

export async function sessionView(db: Db, s: AccountSettings, a: AdminCtx): Promise<AdminSession> {
  const [u] = await db.orm
    .select({ id: users.id, name: users.displayName, email: users.email })
    .from(users)
    .where(eq(users.id, a.userId));
  const user = { id: u!.id, display_name: u!.name, email: u!.email };
  const orgId = a.organizationId;
  if (orgId) {
    if (!(await isGroupAdmin(db.orm, orgId, a.userId)))
      throw new ApiFailure(403, 'group.forbidden');
    return inWorkspace(db, a.userId, a.workspaceId, async (tx) => {
      const [w] = await tx.select().from(workspaces).where(eq(workspaces.id, a.workspaceId));
      const [o] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
      return {
        user,
        workspace: { id: w!.id, name: w!.name, slug: w!.slug },
        csrf_token: csrfToken(s, a.sessionId),
        expires_at: a.expiresAt,
        can_audit: false,
        organization: { id: orgId, name: o!.name, rev: o!.rev },
        enterprise: true,
      };
    });
  }
  return asAdmin(db, a.userId, a.workspaceId, async (tx) => {
    const perms = await permissionsOf(tx, a.userId);
    const [w] = await tx.select().from(workspaces).where(eq(workspaces.id, a.workspaceId));
    return {
      user,
      workspace: { id: w!.id, name: w!.name, slug: w!.slug },
      csrf_token: csrfToken(s, a.sessionId),
      expires_at: a.expiresAt,
      can_audit: grants(perms, AUDIT_PERMISSION),
      organization: null,
      enterprise: w!.kind === 'organization',
    };
  });
}

export async function endSession(db: Db, a: AdminCtx): Promise<void> {
  await db.orm
    .update(adminSessions)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(adminSessions.id, a.sessionId), isNull(adminSessions.revokedAt)));
}
