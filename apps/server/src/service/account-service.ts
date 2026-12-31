// Accounts (docs/06 §10.1): e-mail + password, a 6-digit code to register, short access tokens with
// rotating refresh tokens, and the user's workspaces. Registering joins the invitation it came with,
// otherwise creates the personal workspace.
import crypto from 'node:crypto';
import {
  AI_INSTRUCTIONS_MAX,
  isStrongPassword,
  type ChangePasswordRequest,
  type InitialPasswordRequest,
  type Me,
  type UpdatePreferencesRequest,
  type MySessions,
  type OtpRequest,
  type DomainJoin,
  type RegisterRequest,
  type RegisterResult,
  type ResetLink,
  type ResetLinkPreview,
  type ResetLinkRequest,
  type ResetPasswordRequest,
  type TokenPair,
  maskSecrets,
} from '@cloudcraft/core-protocol';
import { and, countDistinct, eq, getTableColumns, gt, isNull, or, sql } from 'drizzle-orm';
import { withWorkspaceTx, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import type { LoginClient } from '../db/events.ts';
import {
  adminSessions,
  refreshTokens,
  userAuthTokens,
  users,
  wsTickets,
} from '../db/schema/index.ts';
import { createWorkspace, recordEvent, redact } from '../db/write.ts';
import {
  announceSignOut,
  clearLoginFailures,
  countLoginFailure,
  endRefreshTokens,
  hitRateLimit,
  lockSessions,
  loginLockedSeconds,
  myWorkspaces,
  previewInvitation,
  takeOtpAttempt,
} from '../repo/account-repo.ts';
import {
  ACCESS_TTL_SECONDS,
  REFRESH_GRACE_SECONDS,
  REFRESH_TTL_DAYS,
  emailHmac,
  hashPassword,
  newOtp,
  normEmail,
  otpHash,
  passwordFingerprint,
  readPasswordChangeToken,
  signPasswordChangeToken,
  randomToken,
  invitationHash,
  sha256,
  signAccessToken,
  verifyPassword,
  type AuthSecrets,
} from './auth-crypto.ts';
import { ssoEnforcedDomain } from '../repo/sso-repo.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import type { Mailer } from './mailer.ts';
import { loginClient } from './request-source.ts';

export interface AccountSettings extends AuthSecrets {
  /** per hour and per e-mail / account (CC_AUTH_RATE_LIMIT_PER_HOUR) */
  rateLimitPerHour: number;
  /** per hour and per source IP, which several people may share (CC_AUTH_IP_RATE_LIMIT_PER_HOUR) */
  ipRateLimitPerHour: number;
  /** wrong passwords in a row that lock an address's password sign-in, and for how long (CC_LOGIN_LOCK_*) */
  loginLock: { failures: number; minutes: number };
  mailer: Mailer;
  /** base of invitation links, e.g. https://cloudcraft.example */
  publicUrl: string;
  /** CC_PUBLIC_URL as configured (null when unset): the default 执行器连的地址 (01 §14.5) */
  deploymentUrl?: string | null;
  /** deploy switches (06 §10.1) */
  deployMode: 'saas' | 'self_hosted';
  registerMode: 'open' | 'invite_only';
  /** false: nothing is mailed — join by invitation, admins hand out one-time reset links */
  smtpEnabled: boolean;
  /** how long an /admin session lasts (CC_ADMIN_SESSION_HOURS, default 8) */
  adminSessionHours?: number;
  /** DNS servers for 域名验证 (CC_DNS_SERVERS, host or host:port); none: the system's */
  dnsServers?: string[];
  /** the most rows one security audit export may hold (CC_AUDIT_EXPORT_MAX_ROWS, default 50000) */
  auditExportMax?: number;
  /** 同域同事自动加入 (M3o): days a request waits, days a refusal holds (CC_DOMAIN_JOIN_*, default 7) */
  domainJoin?: { requestDays: number; retryDays: number };
  /** 集团邀请空间加入 (M3q): days an invitation waits (CC_GROUP_INVITE_DAYS, default 7) */
  groupInviteDays?: number;
  /** 登录钥匙 (AL2a): days without use after which one stops (CC_ACCESS_KEY_IDLE_DAYS, default 90) */
  accessKeyIdleDays?: number;
  /** 单点登录 (M3p): identity providers may be plain http (CC_SSO_ALLOW_HTTP; only the local sim) */
  ssoAllowHttp?: boolean;
}

/** 换空间、改密码这些本人的事要用的几项；AI 进程也有这一份，没有签名用的密钥 */
export type Joining = Pick<
  AccountSettings,
  'smtpEnabled' | 'domainJoin' | 'rateLimitPerHour' | 'ipRateLimitPerHour'
>;

const RESET_LINK_MINUTES = 30;

const OTP_TTL_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const PURPOSE = { register: 'register_otp', password_reset: 'self_password_reset_otp' } as const;

const loginLockKey = (email: string) => sha256(`login_lock:${email}`);
const loginLocked = (seconds: number) =>
  new ApiFailure(429, 'auth.locked', { minutes: String(Math.ceil(seconds / 60)) }, seconds);

/** Throws 429 once any of the keys (IP, e-mail, account …) went over this hour's budget. */
export async function limit(db: Db, s: Joining, action: string, keys: (string | undefined)[]) {
  const given = keys.filter((k): k is string => !!k);
  const hashes = (ip: boolean) =>
    given.filter((k) => k.startsWith('ip:') === ip).map((k) => sha256(`${action}:${k}`));
  if (
    (await hitRateLimit(db.orm, hashes(true))) > s.ipRateLimitPerHour ||
    (await hitRateLimit(db.orm, hashes(false))) > s.rateLimitPerHour
  )
    throw new ApiFailure(429, 'auth.rate_limited', undefined, 3600);
}

export async function requestOtp(db: Db, s: AccountSettings, req: OtpRequest, ip: string) {
  if (!s.smtpEnabled) throw new ApiFailure(409, 'auth.mail_off');
  const email = normEmail(req.email);
  await limit(db, s, 'otp', [`ip:${ip}`, `email:${email}`]);
  const [existing] = await db.orm
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`);
  // never tell whether an address has an account: same answer, the mail says what applies
  const purpose = PURPOSE[req.purpose];
  const code = newOtp();
  const salt = randomToken(12);
  const eHmac = emailHmac(s, email);
  await db.orm.transaction(async (tx) => {
    await tx
      .update(userAuthTokens)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(userAuthTokens.emailHmac, eHmac),
          eq(userAuthTokens.purpose, purpose),
          isNull(userAuthTokens.usedAt),
        ),
      );
    await tx.insert(userAuthTokens).values({
      userId: existing?.id ?? null,
      purpose,
      salt,
      emailHmac: eHmac,
      tokenHash: otpHash(s, purpose, salt, eHmac, code),
      expiresAt: sql`now() + make_interval(mins => ${OTP_TTL_MINUTES})`,
    });
  });
  const [subject, text] =
    req.purpose === 'register'
      ? existing
        ? ['mail.otp.exists_subject', 'mail.otp.exists_body']
        : ['mail.otp.subject', 'mail.otp.body']
      : existing?.status === 'active'
        ? ['mail.reset.subject', 'mail.reset.body']
        : ['mail.reset.none_subject', 'mail.reset.none_body'];
  try {
    await s.mailer.send({
      to: email,
      subject: tr(subject!),
      text: tr(text!, { code, minutes: OTP_TTL_MINUTES }),
    });
  } catch (e) {
    // the reason is for whoever runs the server (logged), not for the person waiting for a code
    const failure = new ApiFailure(502, 'auth.mail_failed');
    failure.cause = e;
    throw failure;
  }
}

async function checkOtp(db: Db, s: AccountSettings, email: string, purpose: string, code: string) {
  const eHmac = emailHmac(s, email);
  const row = await takeOtpAttempt(db.orm, eHmac, purpose);
  const ok =
    !!row &&
    row.attempts <= OTP_MAX_ATTEMPTS &&
    crypto.timingSafeEqual(
      Buffer.from(otpHash(s, purpose, row.salt, eHmac, code)),
      Buffer.from(row.token_hash),
    );
  if (!ok) throw new ApiFailure(400, 'auth.code_invalid');
  await db.orm
    .update(userAuthTokens)
    .set({ usedAt: sql`now()` })
    .where(eq(userAuthTokens.id, row.id));
}

/** live, or spent on a refresh: a token that would still do something when it comes back */
const stillUsable = or(isNull(refreshTokens.endReason), eq(refreshTokens.endReason, 'rotated'));

/** Opens a new sign-in. */
export const issueTokens = (
  db: Db,
  s: AccountSettings,
  userId: string,
  deviceId?: string,
): Promise<TokenPair> =>
  addTokens(db.orm, s, userId, deviceId ?? null, crypto.randomUUID(), loginClient());

async function addTokens(
  q: Db['orm'] | Tx,
  s: AccountSettings,
  userId: string,
  deviceId: string | null,
  sessionId: string,
  client: LoginClient,
): Promise<TokenPair> {
  const refresh = randomToken(32);
  await q.insert(refreshTokens).values({
    userId,
    sessionId,
    deviceId,
    client,
    tokenHash: sha256(refresh),
    expiresAt: sql`now() + make_interval(days => ${REFRESH_TTL_DAYS})`,
  });
  return {
    access_token: signAccessToken(s, userId, Date.now(), client),
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refresh,
  };
}

/**
 * Verifies the code, creates the account and its first workspace: the one the invitation points to,
 * or a personal workspace. Joining goes through iam-service, passed in to keep the layers one-way.
 */
export async function register(
  db: Db,
  s: AccountSettings,
  req: RegisterRequest,
  ip: string,
  join: (userId: string, invitation: string) => Promise<string>,
  /** 同域同事自动加入 (M3o): after the account and its own workspace, by the proven address */
  byDomain: (userId: string) => Promise<DomainJoin | null>,
): Promise<RegisterResult> {
  const email = normEmail(req.email);
  await limit(db, s, 'register', [`ip:${ip}`, `email:${email}`]);
  // checked before the code is used up, so a weak password can be fixed and resent with the same code
  if (!isStrongPassword(req.password)) throw new ApiFailure(400, 'auth.password_weak');
  // invite-only, or no mail to prove the address with: only an invitation lets one in
  if (!req.invitation && (s.registerMode === 'invite_only' || !s.smtpEnabled))
    throw new ApiFailure(403, 'auth.invite_only');
  // a dead or someone else's invitation is refused before the code is used up and the account
  // exists, so a failed join never leaves an account without a workspace
  let boundEmail = false;
  if (req.invitation) {
    const inv = await previewInvitation(db.orm, invitationHash(req.invitation));
    if (!inv) throw new ApiFailure(404, 'invitation.not_found');
    if (inv.invited_email && normEmail(inv.invited_email) !== email)
      throw new ApiFailure(403, 'invitation.email_mismatch');
    boundEmail = !!inv.invited_email;
  }
  // without mail the invitation stands in for the code; the address counts as proven only when
  // the inviter bound the invitation to it
  if (s.smtpEnabled) {
    if (!req.code) throw new ApiFailure(400, 'auth.code_required');
    await checkOtp(db, s, email, PURPOSE.register, req.code);
  }
  const passwordHash = await hashPassword(req.password);
  const [user] = await db.orm
    .insert(users)
    .values({
      email,
      displayName: req.display_name.trim(),
      passwordHash,
      emailVerifiedAt: s.smtpEnabled || boundEmail ? sql`now()` : null,
    })
    .onConflictDoNothing()
    .returning();
  if (!user) throw new ApiFailure(409, 'auth.account_exists');
  const team = req.workspace_name?.trim();
  const workspaceId = req.invitation
    ? await join(user.id, req.invitation)
    : await db.orm.transaction(async (tx) => {
        const slug = (p: string) =>
          `${p}-${randomToken(6)
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '0')}`;
        const ctx = await createWorkspace(
          tx,
          user.id,
          team
            ? { kind: 'organization', slug: slug('t'), name: team }
            : {
                kind: 'personal',
                slug: slug('u'),
                name: tr('workspace.personal_name', { name: user.displayName }),
              },
        );
        return ctx.workspaceId;
      });
  // an invitation names the workspace already; otherwise the domain of a proven address may
  const domainJoin = req.invitation ? null : await byDomain(user.id);
  return {
    tokens: await issueTokens(db, s, user.id),
    user_id: user.id,
    workspace_id: workspaceId,
    domain_join: domainJoin,
  };
}

/**
 * Forgotten password (06 §10.1): the e-mailed code sets a new password and ends every session of the
 * account (refresh tokens, WebSocket tickets and connections, access tokens issued before now). An
 * address without an account answers like a wrong code.
 */
export async function resetPassword(
  db: Db,
  s: AccountSettings,
  req: ResetPasswordRequest,
  ip: string,
): Promise<TokenPair> {
  const email = normEmail(req.email);
  await limit(db, s, 'password_reset', [`ip:${ip}`, `email:${email}`]);
  // refused before the code is used up
  if (!s.smtpEnabled) throw new ApiFailure(409, 'auth.mail_off');
  if (!isStrongPassword(req.password)) throw new ApiFailure(400, 'auth.password_weak');
  await checkOtp(db, s, email, PURPOSE.password_reset, req.code);
  const passwordHash = await hashPassword(req.password);
  const userId = await db.orm.transaction(async (tx) => {
    const [user] = await tx
      .update(users)
      .set({
        passwordHash,
        emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`,
        rev: sql`${users.rev} + 1`,
        updatedAt: sql`now()`,
      })
      .where(and(sql`lower(${users.email}) = ${email}`, eq(users.status, 'active')))
      .returning({ id: users.id });
    if (!user) throw new ApiFailure(400, 'auth.code_invalid');
    // a new password lifts the wrong-password lock: the owner proved the mailbox
    await clearLoginFailures(tx, loginLockKey(email));
    await endSessions(tx, user.id);
    return user.id;
  });
  return issueTokens(db, s, userId);
}

/**
 * Ends every sign-in of the user: refresh tokens, unused ws tickets and handoff codes, /admin
 * sessions, live connections, access tokens.
 */
async function endSessions(tx: Tx, userId: string): Promise<void> {
  await endRefreshTokens(tx, userId);
  await tx
    .update(wsTickets)
    .set({ usedAt: sql`now()` })
    .where(and(eq(wsTickets.userId, userId), isNull(wsTickets.usedAt)));
  await tx
    .update(adminSessions)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(adminSessions.userId, userId), isNull(adminSessions.revokedAt)));
  await announceSignOut(tx, userId, Date.now());
}

/** 改密码之前：现在的密码对不对，新密码够不够强。算好的新密码由 `setPassword` 存 */
export async function provePassword(
  db: Db,
  s: Joining,
  userId: string,
  req: ChangePasswordRequest,
): Promise<{ from: string; hash: string }> {
  await limit(db, s, 'password_change', [`user:${userId}`]);
  const [user] = await db.orm.select().from(users).where(eq(users.id, userId));
  if (!user || user.status !== 'active') throw new ApiFailure(401, 'auth.unauthenticated');
  if (!(await verifyPassword(req.current_password, user.passwordHash)))
    throw new ApiFailure(400, 'auth.password_wrong');
  if (!isStrongPassword(req.password)) throw new ApiFailure(400, 'auth.password_weak');
  return { from: user.passwordHash!, hash: await hashPassword(req.password) };
}

/** 存新密码，结束这个账号所有的登录；接着用的新登录由接口另发 */
export async function setPassword(
  tx: Tx,
  userId: string,
  proved: { from: string; hash: string },
): Promise<void> {
  // only over the password proven above: a reset that came in between wins
  const changed = await tx
    .update(users)
    .set({
      passwordHash: proved.hash,
      systemBootstrapState: null,
      rev: sql`${users.rev} + 1`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(users.id, userId),
        eq(users.status, 'active'),
        sql`${users.passwordHash} = ${proved.from}`,
      ),
    )
    .returning({ id: users.id });
  if (!changed.length) throw new ApiFailure(400, 'auth.password_wrong');
  await endSessions(tx, userId);
}

/** My sign-ins that are still live, without the one asking (it always holds exactly one). */
export async function mySessions(db: Db, userId: string): Promise<MySessions> {
  const [r] = await db.orm
    .select({ n: countDistinct(refreshTokens.sessionId) })
    .from(refreshTokens)
    .where(
      and(
        eq(refreshTokens.userId, userId),
        isNull(refreshTokens.revokedAt),
        gt(refreshTokens.expiresAt, sql`now()`),
      ),
    );
  return { others: Math.max(0, (r?.n ?? 0) - 1) };
}

export async function login(
  db: Db,
  s: AccountSettings,
  req: { email: string; password: string; device_id?: string },
  ip: string,
): Promise<TokenPair> {
  const email = normEmail(req.email);
  await limit(db, s, 'login', [`ip:${ip}`, `email:${email}`]);
  // the lock is kept per address, account or not, so being locked tells nothing about an account
  const lockKey = loginLockKey(email);
  const lockedFor = await loginLockedSeconds(db.orm, lockKey);
  if (lockedFor > 0) throw loginLocked(lockedFor);
  const [user] = await db.orm
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`);
  const ok = await verifyPassword(req.password, user?.passwordHash ?? null);
  if (!ok || !user || user.status !== 'active') {
    const locked = await countLoginFailure(db.orm, lockKey, s.loginLock);
    throw locked > 0 ? loginLocked(locked) : new ApiFailure(401, 'auth.login_failed');
  }
  await clearLoginFailures(db.orm, lockKey);
  // the first admin of an empty instance gets no session until the initial password is replaced:
  // only a short token that can do nothing but that (06 §10.1)
  if (user.systemBootstrapState === 'password_change_required')
    throw new ApiFailure(403, 'auth.password_change_required', {
      change_token: signPasswordChangeToken(s, user.id, user.passwordHash!),
      email: user.email,
    });
  // 「必须用单点登录」(M3p): the address's domain signs in at the company only; its owners still can
  const ssoDomain = await ssoEnforcedDomain(db.orm, user.id);
  if (ssoDomain) throw new ApiFailure(403, 'auth.sso_required', { domain: ssoDomain });
  return issueTokens(db, s, user.id, req.device_id);
}

/** The first admin replaces the initial password with the token from the refused sign-in. */
export async function setInitialPassword(
  db: Db,
  s: AccountSettings,
  req: InitialPasswordRequest,
  ip: string,
): Promise<TokenPair> {
  const t = readPasswordChangeToken(s, req.change_token);
  if (!t) throw new ApiFailure(401, 'auth.password_change_expired');
  await limit(db, s, 'password_change', [`ip:${ip}`, `user:${t.userId}`]);
  const [user] = await db.orm.select().from(users).where(eq(users.id, t.userId));
  if (
    !user?.passwordHash ||
    user.status !== 'active' ||
    user.systemBootstrapState !== 'password_change_required' ||
    passwordFingerprint(user.passwordHash) !== t.ph
  )
    throw new ApiFailure(401, 'auth.password_change_expired');
  if (!isStrongPassword(req.password)) throw new ApiFailure(400, 'auth.password_weak');
  if (await verifyPassword(req.password, user.passwordHash))
    throw new ApiFailure(400, 'auth.password_same');
  const passwordHash = await hashPassword(req.password);
  await db.orm.transaction(async (tx) => {
    const changed = await tx
      .update(users)
      .set({
        passwordHash,
        systemBootstrapState: null,
        rev: sql`${users.rev} + 1`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(users.id, user.id), sql`${users.passwordHash} = ${user.passwordHash}`))
      .returning({ id: users.id });
    if (!changed.length) throw new ApiFailure(401, 'auth.password_change_expired');
    await endSessions(tx, user.id);
  });
  return issueTokens(db, s, user.id);
}

/**
 * Empty self-hosted instance (06 §10.1): with CC_INIT_ADMIN_EMAIL / PASSWORD set and no account
 * yet, creates the first admin and a team workspace they own. They must change the password first.
 */
export async function initInstanceAdmin(
  db: Db,
  init: {
    email?: string | undefined;
    password?: string | undefined;
    workspaceName?: string | undefined;
  },
): Promise<string | null> {
  if (!init.email || !init.password) return null;
  const email = normEmail(init.email);
  const passwordHash = await hashPassword(init.password);
  return db.orm.transaction(async (tx) => {
    // one instance starting twice at once: the second waits, then sees the account
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc.init_admin'))`);
    const [any] = await tx.select({ id: users.id }).from(users).limit(1);
    if (any) return null;
    const [user] = await tx
      .insert(users)
      .values({
        email,
        displayName: email.split('@')[0]!,
        passwordHash,
        isInstanceAdmin: true,
        emailVerifiedAt: sql`now()`,
        systemBootstrapState: 'password_change_required',
      })
      .returning();
    await createWorkspace(tx, user!.id, {
      kind: 'organization',
      slug: `t-${randomToken(6)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '0')}`,
      name: init.workspaceName?.trim() || tr('workspace.init_name'),
    });
    return user!.id;
  });
}

/** Admin reset links are only for a self-hosted instance that sends no mail (06 §10.1). */
export function resetLinksAllowed(s: AccountSettings) {
  return s.deployMode === 'self_hosted' && !s.smtpEnabled;
}

export const resetUrl = (s: AccountSettings, token: string) =>
  `${s.publicUrl.replace(/\/$/, '')}/reset/${token}`;

/**
 * A one-time reset link for a member, made by an admin (permission and membership are checked by
 * the caller): earlier links of the account are revoked; 30 minutes, works once.
 */
export async function createResetLink(
  tx: Tx,
  s: AccountSettings,
  userId: string,
  token = randomToken(32),
): Promise<ResetLink> {
  if (!resetLinksAllowed(s)) throw new ApiFailure(403, 'auth.reset_link_forbidden');
  const [u] = await tx.select().from(users).where(eq(users.id, userId));
  if (!u || u.status !== 'active') throw new ApiFailure(404, 'member.not_found');
  const eHmac = emailHmac(s, u.email);
  await tx
    .update(userAuthTokens)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        eq(userAuthTokens.userId, userId),
        eq(userAuthTokens.purpose, 'admin_reset_link'),
        isNull(userAuthTokens.usedAt),
        isNull(userAuthTokens.revokedAt),
      ),
    );
  const [row] = await tx
    .insert(userAuthTokens)
    .values({
      userId,
      purpose: 'admin_reset_link',
      salt: '',
      emailHmac: eHmac,
      tokenHash: sha256(`reset:${token}`),
      expiresAt: sql`now() + make_interval(mins => ${RESET_LINK_MINUTES})`,
    })
    .returning({ expiresAt: userAuthTokens.expiresAt });
  return {
    url: resetUrl(s, token),
    expires_at: row!.expiresAt.toISOString(),
  };
}

/**
 * Generates a one-time reset link for an account from the server ops CLI (`pnpm ops:reset-link`,
 * docs/06 §17.1 item 12). Reuses `createResetLink` (30-minute expiry, revokes older links) and
 * records a `security_audit` event in `workspaceId` when the account belongs to a workspace.
 */
export async function opsResetLink(
  db: Db,
  s: AccountSettings,
  email: string,
  workspaceId: string | null = null,
): Promise<ResetLink & { user_id: string; email: string }> {
  if (!resetLinksAllowed(s)) throw new ApiFailure(403, 'auth.reset_link_forbidden');
  const norm = email.trim().toLowerCase();
  const [u] = await db.orm
    .select({ id: users.id, email: users.email, status: users.status })
    .from(users)
    .where(eq(users.email, norm));
  if (!u || u.status !== 'active') throw new ApiFailure(404, 'member.not_found');
  const link = workspaceId
    ? await withWorkspaceTx(
        db,
        { userId: u.id, workspaceId, clientSource: 'system_sync' },
        async (tx, ctx) => {
          const out = await createResetLink(tx, s, u.id);
          await recordEvent(
            tx,
            { ...ctx, actorUserId: null },
            {
              category: 'security_audit',
              action: 'create',
              entityType: 'password_reset_links',
              entityId: u.id,
              after: { user_id: u.id, expires_at: out.expires_at, via: 'ops_cli' },
            },
          );
          return out;
        },
      )
    : await db.orm.transaction((tx) => createResetLink(tx, s, u.id));
  return { ...link, user_id: u.id, email: u.email };
}

async function liveResetLink(db: Db, token: string) {
  const [row] = await db.orm
    .select({
      id: userAuthTokens.id,
      userId: userAuthTokens.userId,
      expiresAt: userAuthTokens.expiresAt,
    })
    .from(userAuthTokens)
    .where(
      and(
        eq(userAuthTokens.tokenHash, sha256(`reset:${token}`)),
        eq(userAuthTokens.purpose, 'admin_reset_link'),
        isNull(userAuthTokens.usedAt),
        isNull(userAuthTokens.revokedAt),
        gt(userAuthTokens.expiresAt, sql`now()`),
      ),
    );
  return row?.userId ? row : null;
}

/** Whom an admin reset link is for, while it still works. */
export async function previewResetLink(
  db: Db,
  s: AccountSettings,
  token: string,
): Promise<ResetLinkPreview> {
  if (!resetLinksAllowed(s)) throw new ApiFailure(410, 'auth.reset_link_invalid');
  const row = await liveResetLink(db, token);
  if (!row) throw new ApiFailure(410, 'auth.reset_link_invalid');
  const [u] = await db.orm.select().from(users).where(eq(users.id, row.userId!));
  if (!u || u.status !== 'active') throw new ApiFailure(410, 'auth.reset_link_invalid');
  return { email: u.email, expires_at: row.expiresAt.toISOString() };
}

/** Sets the new password through an admin reset link: spent at once, every other sign-in ends. */
export async function useResetLink(
  db: Db,
  s: AccountSettings,
  req: ResetLinkRequest,
  ip: string,
): Promise<TokenPair> {
  await limit(db, s, 'password_reset', [`ip:${ip}`]);
  if (!resetLinksAllowed(s)) throw new ApiFailure(410, 'auth.reset_link_invalid');
  if (!isStrongPassword(req.password)) throw new ApiFailure(400, 'auth.password_weak');
  const passwordHash = await hashPassword(req.password);
  const userId = await db.orm.transaction(async (tx) => {
    const spent = await tx
      .update(userAuthTokens)
      .set({ usedAt: sql`now()` })
      .where(
        and(
          eq(userAuthTokens.tokenHash, sha256(`reset:${req.token}`)),
          eq(userAuthTokens.purpose, 'admin_reset_link'),
          isNull(userAuthTokens.usedAt),
          isNull(userAuthTokens.revokedAt),
          gt(userAuthTokens.expiresAt, sql`now()`),
        ),
      )
      .returning({ userId: userAuthTokens.userId });
    const id = spent[0]?.userId;
    if (!id) throw new ApiFailure(410, 'auth.reset_link_invalid');
    const [user] = await tx
      .update(users)
      .set({
        passwordHash,
        systemBootstrapState: null,
        rev: sql`${users.rev} + 1`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(users.id, id), eq(users.status, 'active')))
      .returning({ id: users.id, email: users.email });
    if (!user) throw new ApiFailure(410, 'auth.reset_link_invalid');
    await clearLoginFailures(tx, loginLockKey(normEmail(user.email)));
    await endSessions(tx, id);
    return id;
  });
  return issueTokens(db, s, userId);
}

/**
 * Rotates: the old refresh token is spent. Spent only moments ago, it still gets a new pair, as the
 * answer may never have arrived (a page reloaded meanwhile). Later it counts as stolen and ends every
 * sign-in of the user. One that ended any other way is refused, and nothing else happens.
 */
export async function refresh(db: Db, s: AccountSettings, token: string): Promise<TokenPair> {
  const tokenHash = sha256(token);
  const pair = await db.orm.transaction(async (tx) => {
    const [owner] = await tx
      .select({ userId: refreshTokens.userId })
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash));
    if (!owner) return null;
    await lockSessions(tx, owner.userId);
    // read under the lock, on the database's clock
    const [row] = await tx
      .select({
        ...getTableColumns(refreshTokens),
        expired: sql<boolean>`${refreshTokens.expiresAt} <= now()`,
        justSpent: sql<boolean>`${refreshTokens.revokedAt} > now() - make_interval(secs => ${REFRESH_GRACE_SECONDS})`,
      })
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash));
    if (!row || row.expired) return null;
    if (row.revokedAt) {
      if (row.endReason !== 'rotated') return null;
      if (!row.justSpent) {
        // the other spent ones too: brought back later, they must not end a sign-in opened since
        await tx
          .update(refreshTokens)
          .set({
            revokedAt: sql`coalesce(${refreshTokens.revokedAt}, now())`,
            endReason: 'replayed',
          })
          .where(and(eq(refreshTokens.userId, row.userId), stillUsable));
        return null;
      }
    } else {
      await tx
        .update(refreshTokens)
        .set({ revokedAt: sql`now()`, endReason: 'rotated' })
        .where(eq(refreshTokens.id, row.id));
    }
    return addTokens(tx, s, row.userId, row.deviceId, row.sessionId, row.client);
  });
  // thrown out here: inside, it would undo ending the sign-ins
  if (!pair) throw new ApiFailure(401, 'auth.session_expired');
  return pair;
}

/** Ends the sign-in the token belongs to, with every token it was refreshed from or into. */
export async function logout(db: Db, token: string) {
  await db.orm.transaction(async (tx) => {
    const [row] = await tx
      .select({ userId: refreshTokens.userId, sessionId: refreshTokens.sessionId })
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, sha256(token)));
    if (!row) return;
    await lockSessions(tx, row.userId);
    await tx
      .update(refreshTokens)
      .set({
        revokedAt: sql`coalesce(${refreshTokens.revokedAt}, now())`,
        endReason: 'signed_out',
      })
      .where(
        and(
          eq(refreshTokens.userId, row.userId),
          eq(refreshTokens.sessionId, row.sessionId),
          stillUsable,
        ),
      );
  });
}

/** 「个性化」 as it is kept: trimmed, null when empty; anything like a password is turned away (06 §16.20.1 第 18、48 条) */
function instructionsOf(raw: string | null): string | null {
  const text = (raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) return null;
  if ([...text].length > AI_INSTRUCTIONS_MAX)
    throw new ApiFailure(400, 'account.ai_instructions_too_long', { max: AI_INSTRUCTIONS_MAX });
  if (maskSecrets(text).lines.length || redact(text) !== text)
    throw new ApiFailure(400, 'account.ai_instructions_secret');
  return text;
}

/** 不属于哪个空间的事（语言、密码、换空间）记在哪里：本人的个人空间，没有就第一个；一个都没有是 null */
export async function homeOf(db: Db, userId: string): Promise<string | null> {
  const spaces = await myWorkspaces(db.orm, userId);
  return (spaces.find((w) => w.kind === 'personal') ?? spaces[0])?.id ?? null;
}

export async function preferencesOf(tx: Tx, userId: string) {
  const [u] = await tx
    .select({ locale: users.locale, themeId: users.themeId, instructions: users.aiInstructions })
    .from(users)
    .where(eq(users.id, userId));
  return u!;
}

/** 「我的账号」 language, skin (06 §9.1, §12.2 themes) and 「个性化」; a skin no longer installed falls back on the client */
export async function setPreferences(
  tx: Tx,
  /** 没有就不记：一个空间都没有的人没地方记 */
  ctx: ActorCtx | null,
  userId: string,
  b: UpdatePreferencesRequest,
): Promise<void> {
  const instructions =
    b.ai_instructions === undefined ? undefined : instructionsOf(b.ai_instructions);
  const before = await preferencesOf(tx, userId);
  await tx
    .update(users)
    .set({
      ...(b.locale ? { locale: b.locale } : {}),
      ...(b.theme_id !== undefined ? { themeId: b.theme_id } : {}),
      ...(instructions !== undefined ? { aiInstructions: instructions } : {}),
      updatedAt: sql`now()`,
    })
    .where(eq(users.id, userId));
  // that it changed, never what it says
  if (ctx && instructions !== undefined && instructions !== before.instructions)
    await recordEvent(tx, ctx, { action: 'update', entityType: 'users', entityId: userId });
}

export async function me(db: Db, userId: string): Promise<Me> {
  const [u] = await db.orm.select().from(users).where(eq(users.id, userId));
  if (!u || u.status !== 'active') throw new ApiFailure(401, 'auth.unauthenticated');
  const ws = await myWorkspaces(db.orm, userId);
  return {
    id: u.id,
    email: u.email,
    display_name: u.displayName,
    locale: u.locale,
    theme_id: u.themeId,
    ai_instructions: u.aiInstructions,
    workspaces: ws.map((w) => ({
      id: w.id,
      kind: w.kind as 'personal' | 'organization',
      name: w.name,
      slug: w.slug,
      unread_notifications: w.unread,
    })),
  };
}
