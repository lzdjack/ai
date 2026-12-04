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
import { adminSessions, users, workspaces, wsTickets } from '../db/schema/index.ts';
import { recordEvent } from '../db/write.ts';
import { consumeWsTicket, liveAdminSession, peekWsTicket } from '../repo/account-repo.ts';
import type { AccountSettings } from './account-service.ts';
import { randomToken, sha256 } from './auth-crypto.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';

/** How long an /admin session lasts when CC_ADMIN_SESSION_HOURS is not set. */
export const ADMIN_SESSION_HOURS = 8;

export interface AdminCtx {
  sessionId: string;
  userId: string;
  workspaceId: string;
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
  if (!t) throw new ApiFailure(410, 'admin.handoff_invalid');
  return asAdmin(db, t.user_id, t.workspace_id, async (tx) => ({
    workspace_id: t.workspace_id,
    workspace_name: await nameOf(tx, t.workspace_id),
  }));
}

/**
 * Uses the code (once, whatever follows), checks the permission as it is now, and opens a session.
 * Returns the cookie value with the session the page needs.
 */
export async function exchangeHandoff(
  db: Db,
  s: AccountSettings,
  token: string,
): Promise<{ cookie: string; maxAge: number; session: AdminSession }> {
  const t = await consumeWsTicket(db.orm, sha256(token), 'admin_handoff');
  if (!t) throw new ApiFailure(410, 'admin.handoff_invalid');
  const hours = s.adminSessionHours ?? ADMIN_SESSION_HOURS;
  const cookie = randomToken(32);
  const ctx = await asAdmin(db, t.user_id, t.workspace_id, async (tx, actx) => {
    const [row] = await tx
      .insert(adminSessions)
      .values({
        userId: t.user_id,
        workspaceId: t.workspace_id,
        tokenHash: sha256(cookie),
        expiresAt: new Date(Date.now() + hours * 3600_000),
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
  return asAdmin(db, a.userId, a.workspaceId, async (tx) => {
    const perms = await permissionsOf(tx, a.userId);
    const [w] = await tx.select().from(workspaces).where(eq(workspaces.id, a.workspaceId));
    const [u] = await tx
      .select({ id: users.id, name: users.displayName, email: users.email })
      .from(users)
      .where(eq(users.id, a.userId));
    return {
      user: { id: u!.id, display_name: u!.name, email: u!.email },
      workspace: { id: w!.id, name: w!.name, slug: w!.slug },
      csrf_token: csrfToken(s, a.sessionId),
      expires_at: a.expiresAt,
      can_audit: grants(perms, AUDIT_PERMISSION),
    };
  });
}

export async function endSession(db: Db, a: AdminCtx): Promise<void> {
  await db.orm
    .update(adminSessions)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(adminSessions.id, a.sessionId), isNull(adminSessions.revokedAt)));
}
