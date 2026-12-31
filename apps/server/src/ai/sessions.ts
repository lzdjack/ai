// AI 会话的租约（docs/06 §16.4、§16.5）：同一会话同一时间只有一个进程能写。认领 → 续租 → 写 → 还回去，
// 每次换手令牌加一；拿着旧令牌的进程续不了租、写不进记录，也过不了出口（outlet.ts）。
import { AI_LIMIT_DEFAULTS, type AiQueue } from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { SessionTransaction } from '@cloudcraft/durable-session';
import type { PoolClient } from 'pg';
import type { Db, Orm } from '../db/client.ts';
import * as schema from '../db/schema/index.ts';
import { faultPoint } from './faults.ts';
import { hasQueuedInbox } from './inbox.ts';

export interface AiSessionLease {
  workspaceId: string;
  durableSessionId: string;
  token: number;
}

export interface AiLeaseSettings {
  /** 多久不续租就让别人接手；每三分之一这么久续一次 */
  leaseMs: number;
  /** 进程冻在事务中间、攥着会话行的锁时，数据库等多久断开它 */
  idleInTxMs: number;
  /** 停止登记多久还没被持有的进程取走，就让别的进程直接接手 */
  stopAnswerMs: number;
}
export const AI_LEASE_DEFAULTS: AiLeaseSettings = {
  leaseMs: 30_000,
  idleInTxMs: 5_000,
  stopAnswerMs: 1_000,
};

export class AiLeaseLostError extends Error {
  constructor() {
    super('ai session lease lost');
    this.name = 'AiLeaseLostError';
  }
}

/**
 * 从一队里认领一个到点又没人持有的会话，或者停止登记了 `stopAnswerMs` 还没被取走的；没有、或者有活的空间都满了就
 * 返回 undefined。各个空间轮着来（docs/10 §12.8）。
 */
export async function claimAiSession(
  db: Db,
  o: {
    owner: string;
    workerVersion: number;
    leaseMs: number;
    stopAnswerMs: number;
    queue: AiQueue;
  },
): Promise<AiSessionLease | undefined> {
  const r = await db.pool.query<{
    workspace_id: string;
    durable_session_id: string;
    lease_token: string;
  }>('select * from sys_claim_ai_session($1, $2, $3, $4, $5, $6)', [
    o.owner,
    o.workerVersion,
    o.leaseMs,
    o.stopAnswerMs,
    o.queue,
    AI_LIMIT_DEFAULTS.at_once,
  ]);
  const x = r.rows[0];
  return (
    x && {
      workspaceId: x.workspace_id,
      durableSessionId: x.durable_session_id,
      token: Number(x.lease_token),
    }
  );
}

/** false：会话已经是别人的了，马上停手 */
export async function renewAiSession(
  db: Db,
  lease: AiSessionLease,
  leaseMs: number,
): Promise<boolean> {
  const r = await db.pool.query<{ ok: boolean }>('select sys_renew_ai_session($1, $2, $3) as ok', [
    lease.durableSessionId,
    lease.token,
    leaseMs,
  ]);
  return r.rows[0]?.ok === true;
}

const BEGIN = {
  commit: 'begin',
  read: 'begin read only',
  snapshot: 'begin isolation level repeatable read read only',
} as const;

/**
 * 持有者的每个事务：第一句核对令牌并以会话主人的身份进空间，写的时候还锁住会话行直到提交，所以换手只会发生
 * 在它之前或之后。`step` 是故障注入点的名字。
 */
async function inSession<T>(
  db: Db,
  lease: AiSessionLease,
  o: { mode: keyof typeof BEGIN; idleInTxMs: number; step: string; committed?: () => void },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const writing = o.mode === 'commit';
  if (writing) faultPoint(`${o.step}:before`);
  const client = await db.pool.connect();
  let broken = false;
  try {
    await client.query(BEGIN[o.mode]);
    await client.query('select app_enter_ai_session($1, $2, $3, $4)', [
      lease.durableSessionId,
      lease.token,
      writing,
      o.idleInTxMs,
    ]);
    const out = await fn(client);
    if (writing) faultPoint(`${o.step}:commit`);
    await client.query('commit');
    if (writing) faultPoint(`${o.step}:after`);
    if (writing) o.committed?.();
    return out;
  } catch (e) {
    await client.query('rollback').catch(() => (broken = true));
    if ((e as { code?: string }).code === 'CC002') throw new AiLeaseLostError();
    throw e;
  } finally {
    client.release(broken);
  }
}

/** 给 pi-durable 的存储用；`committed` 在每次写入提交之后调用 */
export const sessionTransaction =
  (
    db: Db,
    lease: AiSessionLease,
    s: AiLeaseSettings = AI_LEASE_DEFAULTS,
    committed?: () => void,
  ): SessionTransaction =>
  (mode, fn) =>
    inSession(db, lease, { mode, idleInTxMs: s.idleInTxMs, step: 'storage', committed }, fn);

/** 持有者写业务表（收件箱、确认卡、投影…）用 */
export const withAiSessionTx = <T>(
  db: Db,
  lease: AiSessionLease,
  fn: (tx: Orm) => Promise<T>,
  s: AiLeaseSettings = AI_LEASE_DEFAULTS,
  step = 'business',
  committed?: () => void,
): Promise<T> =>
  inSession(db, lease, { mode: 'commit', idleInTxMs: s.idleInTxMs, step, committed }, (client) =>
    fn(drizzle({ client, schema, casing: 'snake_case' })),
  );

/**
 * 还回会话（没活了、只剩等人、发版排空）。先停掉 pi-durable 实例再调它。`wakeAt` 是下一个到点时间：null 没有，
 * 过去的时间表示还有活、马上可以再认领。锁住会话行之后再看一眼收件箱，刚到的消息不会没人管。
 */
export const releaseAiSession = (
  db: Db,
  lease: AiSessionLease,
  wakeAt: Date | null,
  s: AiLeaseSettings = AI_LEASE_DEFAULTS,
): Promise<void> =>
  withAiSessionTx(
    db,
    lease,
    async (tx) => {
      const waiting = await hasQueuedInbox(tx, lease.durableSessionId);
      const next = waiting
        ? sql`clock_timestamp()`
        : sql`${wakeAt?.toISOString() ?? null}::timestamptz`;
      await tx.execute(sql`
        update ai_durable_sessions
        set lease_owner = null, lease_expires_at = null, wake_at = ${next}, updated_at = now(),
            held_ms = extract(epoch from clock_timestamp() - claimed_at) * 1000
        where id = ${lease.durableSessionId}::uuid`);
    },
    s,
    'release',
  );
