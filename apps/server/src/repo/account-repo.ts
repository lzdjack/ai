// Raw SQL of the account system (docs/06 §2.9, §10.1). Global (class A) tables need no workspace;
// the definer functions cross workspaces on the user's behalf.
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';

export type Exec = Db['orm'] | Tx;

/** Counts one hit per key in this hour's window; returns the highest count among the keys. */
export async function hitRateLimit(db: Exec, keyHashes: string[]): Promise<number> {
  let max = 0;
  for (const k of keyHashes) {
    const r = await db.execute<{ count: number }>(sql`
      insert into auth_rate_limits (key_hash, window_start, count)
      values (${k}, date_trunc('hour', now()), 1)
      on conflict (key_hash, window_start) do update set count = auth_rate_limits.count + 1
      returning count`);
    max = Math.max(max, r.rows[0]!.count);
  }
  return max;
}

/** Seconds the address's password sign-in stays locked; 0: not locked (CC_LOGIN_LOCK_*). */
export async function loginLockedSeconds(db: Exec, keyHash: string): Promise<number> {
  const r = await db.execute<{ s: number }>(sql`
    select ceil(extract(epoch from locked_until - now()))::int as s from auth_login_failures
    where key_hash = ${keyHash} and locked_until > now()`);
  return r.rows[0]?.s ?? 0;
}

/**
 * Counts one wrong password in a row; at the limit the address locks for the set minutes and the
 * count starts over. A miss older than the lock time starts the count again. Returns the seconds of
 * a lock this miss set, else 0.
 */
export async function countLoginFailure(
  db: Exec,
  keyHash: string,
  lock: { failures: number; minutes: number },
): Promise<number> {
  const r = await db.execute<{ failures: number }>(sql`
    insert into auth_login_failures as f (key_hash, failures, last_failed_at)
    values (${keyHash}, 1, now())
    on conflict (key_hash) do update set
      failures = case when f.last_failed_at < now() - make_interval(mins => ${lock.minutes})
        then 1 else f.failures + 1 end,
      last_failed_at = now()
    returning failures`);
  if (r.rows[0]!.failures < lock.failures) return 0;
  await db.execute(sql`
    update auth_login_failures
    set failures = 0, locked_until = now() + make_interval(mins => ${lock.minutes})
    where key_hash = ${keyHash}`);
  return lock.minutes * 60;
}

/** A right password, or a new one, forgets the misses. */
export async function clearLoginFailures(db: Exec, keyHash: string): Promise<void> {
  await db.execute(sql`delete from auth_login_failures where key_hash = ${keyHash}`);
}

/**
 * Locks the newest live code for (email, purpose) and counts the try whatever the outcome, in one
 * statement (06 §2.9). The caller compares the hash and marks it used.
 */
export async function takeOtpAttempt(db: Exec, eHmac: string, purpose: string) {
  const r = await db.execute<{
    id: string;
    salt: string;
    token_hash: string;
    attempts: number;
  }>(sql`
    with t as (
      select id from user_auth_tokens
      where email_hmac = ${eHmac} and purpose = ${purpose}
        and used_at is null and revoked_at is null and expires_at > now()
      order by created_at desc limit 1 for update
    )
    update user_auth_tokens x set attempts = x.attempts + 1 from t where x.id = t.id
    returning x.id, x.salt, x.token_hash, x.attempts`);
  return r.rows[0] ?? null;
}

export async function myWorkspaces(db: Exec, userId: string) {
  const r = await db.execute<{
    id: string;
    kind: string;
    name: string;
    slug: string;
    unread: number;
  }>(sql`select * from app_my_workspaces(${userId}::uuid)`);
  return r.rows;
}

export async function previewInvitation(db: Exec, hash: string) {
  const r = await db.execute<{
    workspace_id: string;
    workspace_name: string;
    workspace_kind: string;
    owner_name: string | null;
    inviter_name: string;
    role_key: string;
    role_name: string | null;
    org_unit_name: string | null;
    project_names: string[];
    invited_email: string | null;
    expires_at: Date;
  }>(sql`select * from app_preview_invitation(${hash})`);
  return r.rows[0] ?? null;
}

/** Joins the workspace of a live invitation and enters it; the caller records the events. */
export async function acceptInvitation(tx: Tx, userId: string, hash: string): Promise<string> {
  const r = await tx.execute<{ ws: string }>(
    sql`select app_accept_invitation(${userId}::uuid, ${hash}) as ws`,
  );
  return r.rows[0]!.ws;
}

/** 进过别的空间以后回到这次操作所在的空间：接着写的记录还是这里的 */
export const enter = (tx: Tx, userId: string, workspaceId: string) =>
  tx.execute(sql`select app_enter(${userId}::uuid, ${workspaceId}::uuid)`);

/** 同域加入 (M3o): what app_domain_join did; null when no workspace takes the address */
export async function domainJoin(
  tx: Tx,
  userId: string,
  requestDays: number,
  retryDays: number,
): Promise<{ id: string; workspaceId: string; status: string } | null> {
  const r = await tx.execute<{ r_join: string; r_workspace: string; r_status: string }>(
    sql`select * from app_domain_join(${userId}::uuid, ${requestDays}::int, ${retryDays}::int)`,
  );
  const row = r.rows[0];
  return row ? { id: row.r_join, workspaceId: row.r_workspace, status: row.r_status } : null;
}

/** an admin agrees to or refuses a waiting request in the current workspace; the person */
export async function decideDomainJoin(
  tx: Tx,
  joinId: string,
  actorId: string,
  approve: boolean,
  requestDays: number,
): Promise<string> {
  const r = await tx.execute<{ u: string }>(
    sql`select app_decide_domain_join(${joinId}::uuid, ${actorId}::uuid, ${approve}, ${requestDays}::int) as u`,
  );
  return r.rows[0]!.u;
}

/** the person takes back the request waiting; its id */
export async function withdrawDomainJoin(tx: Tx, userId: string): Promise<string> {
  const r = await tx.execute<{ id: string }>(
    sql`select app_withdraw_domain_join(${userId}::uuid) as id`,
  );
  return r.rows[0]!.id;
}

export type MyDomainJoinRow = {
  id: string;
  workspace_id: string;
  workspace_name: string;
  domain: string;
  status: string;
  member_count: number;
  admin_name: string | null;
  admin_count: number;
  role_key: string;
  role_name: string | null;
  org_unit_name: string | null;
  created_at: Date | string;
  decided_at: Date | string | null;
};

/** the person's latest same-domain join (or the one given), across workspaces */
export async function myDomainJoin(
  db: Exec,
  userId: string,
  requestDays: number,
  joinId: string | null = null,
): Promise<MyDomainJoinRow | null> {
  const r = await db.execute<MyDomainJoinRow>(
    sql`select * from app_my_domain_join(${userId}::uuid, ${requestDays}::int, ${joinId}::uuid)`,
  );
  return r.rows[0] ?? null;
}

export type TicketChannel = 'client' | 'admin' | 'admin_handoff' | 'group_handoff' | 'cli_login';

/**
 * One-time ticket of one channel: valid once, until it expires. A ticket of another channel is
 * never accepted (a handoff code does not open a WebSocket, a workbench ticket does not enter /admin).
 */
export async function consumeWsTicket(db: Exec, tokenHash: string, channel: TicketChannel) {
  const r = await db.execute<{
    user_id: string;
    workspace_id: string;
    organization_id: string | null;
    access_key_id: string | null;
    challenge: string | null;
    device: string | null;
  }>(sql`
    update ws_tickets set used_at = now()
    where token_hash = ${tokenHash} and channel = ${channel}
      and used_at is null and expires_at > now()
    returning user_id, workspace_id, organization_id, access_key_id, challenge, device`);
  return r.rows[0] ?? null;
}

/** A handoff code still usable, without using it (the confirmation page names the workspace). */
export async function peekWsTicket(db: Exec, tokenHash: string, channel: TicketChannel) {
  const r = await db.execute<{
    user_id: string;
    workspace_id: string;
    organization_id: string | null;
  }>(sql`
    select user_id, workspace_id, organization_id from ws_tickets
    where token_hash = ${tokenHash} and channel = ${channel}
      and used_at is null and expires_at > now()`);
  return r.rows[0] ?? null;
}

/** The live /admin session of a cookie, with its account still active. */
export async function liveAdminSession(db: Exec, tokenHash: string) {
  const r = await db.execute<{
    id: string;
    user_id: string;
    workspace_id: string;
    organization_id: string | null;
    expires_at: string;
  }>(sql`
    select s.id, s.user_id, s.workspace_id, s.organization_id, s.expires_at::text as expires_at
    from admin_sessions s join users u on u.id = s.user_id and u.status = 'active'
    where s.token_hash = ${tokenHash} and s.revoked_at is null and s.expires_at > now()`);
  return r.rows[0] ?? null;
}

/** Tells every server process, once the transaction commits, that the user's sessions ended. */
export async function announceSignOut(db: Exec, userId: string, at: number): Promise<void> {
  await db.execute(
    sql`select pg_notify('cc_signed_out', ${JSON.stringify({ user_id: userId, at })})`,
  );
}

/** 一把登录钥匙作废了：每个进程断开拿它连着的推送 */
export async function announceKeyEnded(db: Exec, keyId: string): Promise<void> {
  await db.execute(sql`select pg_notify('cc_key_ended', ${keyId})`);
}

/** 按摘要找登录钥匙，顺手记下用过了；停了的都找不到 (functions.sql) */
export async function useAccessKey(db: Exec, hash: string, idleDays: number) {
  const r = await db.execute<{ id: string; user_id: string; workspace_id: string }>(
    sql`select id, user_id, workspace_id from app_use_access_key(${hash}, ${idleDays})`,
  );
  return r.rows[0] ?? null;
}

/**
 * One change at a time to a user's sign-ins, until the transaction ends. Without it a refresh running
 * alongside a password change could add a token the change does not see.
 */
export async function lockSessions(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`select 1 from users where id = ${userId} for no key update`);
}

/**
 * Ends every refresh token of the user for good, the ones already traded in as well: a device that
 * tries one later is turned away, and that does not count as a replay.
 */
export async function endRefreshTokens(tx: Tx, userId: string): Promise<void> {
  await lockSessions(tx, userId);
  await tx.execute(sql`
    update refresh_tokens set revoked_at = coalesce(revoked_at, now()), end_reason = 'ended'
    where user_id = ${userId}`);
}

/**
 * Password resets and changes whose older access tokens may still be unexpired, for a process that
 * just started. A sign-in ended by either has a refresh token that says so.
 * `at` is on this process's clock, like the issue time in the tokens: the database's clock may run
 * ahead by more than the reset takes, which would end the session the reset itself opened.
 */
export async function recentSignOuts(db: Exec, withinSeconds: number) {
  const asked = Date.now();
  const r = await db.execute<{ user_id: string; ago: string }>(sql`
    select user_id, extract(epoch from clock_timestamp() - max(at)) * 1000 as ago
    from (
      select user_id, used_at as at from user_auth_tokens
      where purpose = 'self_password_reset_otp' and user_id is not null
        and used_at > now() - make_interval(secs => ${withinSeconds})
      union all
      select user_id, revoked_at from refresh_tokens
      where end_reason = 'ended' and revoked_at > now() - make_interval(secs => ${withinSeconds})
    ) t
    group by user_id`);
  return r.rows.map((x) => ({ user_id: x.user_id, at: asked - Number(x.ago) }));
}

/** Hands out sequence numbers to committed changes; returns the workspaces that got some. */
export async function assignStreamSeq(db: Exec, limit = 100): Promise<string[]> {
  const r = await db.execute<{ ws: string }>(sql`select sys_assign_stream_seq(${limit}) as ws`);
  return r.rows.map((x) => x.ws);
}

/** 用户级事件流编号（06 §16.3 user_changes）；返回拿到新号的人 */
export async function assignUserSeq(
  db: Exec,
  limit = 100,
): Promise<{ workspace_id: string; user_id: string }[]> {
  const r = await db.execute<{ workspace_id: string; user_id: string }>(
    sql`select workspace_id, user_id from sys_assign_user_seq(${limit})`,
  );
  return r.rows;
}

/** 正在做这件事的人的时区 */
export async function zoneOfMe(tx: Exec): Promise<string> {
  const r = await tx.execute<{ timezone: string }>(sql`
    select timezone from users
    where id = nullif(current_setting('app.current_user_id', true), '')::uuid`);
  return r.rows[0]?.timezone ?? 'Asia/Shanghai';
}
