// Runtime database access (docs/06 §2.3, §2.12, §13.5). Connects as cc_app, which cannot bypass RLS.
// Every unit of work runs in a transaction that first pins the workspace context:
//   withWorkspaceTx: a user acting in a workspace (membership checked by app_enter)
//   withLeaseTx:     a system task holding a committed lease (workspace taken from the work item)
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import pg from 'pg';
import type { ClientSource } from './events.ts';
import * as schema from './schema/index.ts';

export type Orm = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Orm['transaction']>[0]>[0];

export interface Db {
  pool: pg.Pool;
  orm: Orm;
  close(): Promise<void>;
}

/** Short write transactions (06 §13.5): idle-in-transaction 60 s, statements 30 s. */
/** the database's clock: `created_at`, `updated_at` and the rest are written by it (`now()`, the transaction's start) */
export async function dbNow(tx: Tx): Promise<Date> {
  const r = await tx.execute<{ t: Date | string }>(sql`select now() as t`);
  return new Date(r.rows[0]!.t);
}

export function createDb(appUrl: string, opts: { max?: number } = {}): Db {
  const pool = new pg.Pool({
    connectionString: appUrl,
    max: opts.max ?? 10,
    // jit 关掉：每张表都带着「看得到哪些项目」的检查，估出来的开销很容易过线，一次查询光编译就要一秒多，真正执行只要几十毫秒
    options: '-c idle_in_transaction_session_timeout=60000 -c statement_timeout=30000 -c jit=off',
  });
  // A connection the server cuts (restart, idle in a transaction too long) fails the query it was running,
  // and the pool replaces it; without a listener the same error would also end the process.
  pool.on('error', () => {});
  pool.on('connect', (c) => c.on('error', () => {}));
  return {
    pool,
    orm: drizzle({ client: pool, schema, casing: 'snake_case' }),
    close: () => pool.end(),
  };
}

/** Who is acting, carried into every event. */
export interface ActorCtx {
  workspaceId: string;
  /** null for system tasks */
  actorUserId: string | null;
  clientSource: ClientSource;
  requestId?: string;
  /** 看过第几版以后，仍然要「改成我写的」（docs/10 §13.4） */
  over?: number;
  /** AI 照人说的改已有的内容：哪个会话、那句话是什么时候说的 */
  asked?: { sessionId: string; at: Date };
  /** a plugin acting through the Host API (06 §12.3); then there is no acting user */
  moduleId?: string;
}

/**
 * For a read that takes several queries and has to agree with itself: every query sees the database
 * as of the first one (the default, read committed, takes a new look for each query).
 */
export const SNAPSHOT_READ: PgTransactionConfig = {
  isolationLevel: 'repeatable read',
  accessMode: 'read only',
};

export async function withWorkspaceTx<T>(
  db: Db,
  ctx: { userId: string; workspaceId: string; clientSource?: ClientSource; requestId?: string },
  fn: (tx: Tx, actor: ActorCtx) => Promise<T>,
  config?: PgTransactionConfig,
): Promise<T> {
  return db.orm.transaction(async (tx) => {
    await tx.execute(sql`select app_enter(${ctx.userId}::uuid, ${ctx.workspaceId}::uuid)`);
    return fn(tx, {
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.userId,
      clientSource: ctx.clientSource ?? 'api',
      requestId: ctx.requestId,
    });
  }, config);
}

export interface Lease {
  workspaceId: string;
  workItemId: string;
  leaseToken: string;
  fence: number;
}

export class LeaseLostError extends Error {
  constructor() {
    super('lease lost');
    this.name = 'LeaseLostError';
  }
}

const isLeaseLost = (e: unknown) =>
  (e as { code?: string; cause?: { code?: string } }).code === 'CC001' ||
  (e as { cause?: { code?: string } }).cause?.code === 'CC001';

export async function withLeaseTx<T>(
  db: Db,
  lease: Lease,
  fn: (tx: Tx, actor: ActorCtx) => Promise<T>,
): Promise<T> {
  try {
    return await db.orm.transaction(async (tx) => {
      await tx.execute(
        sql`select app_enter_lease(${lease.workItemId}::uuid, ${lease.leaseToken}::uuid)`,
      );
      return fn(tx, {
        workspaceId: lease.workspaceId,
        actorUserId: null,
        clientSource: 'system_sync',
      });
    });
  } catch (e) {
    if (isLeaseLost(e)) throw new LeaseLostError();
    throw e;
  }
}

/**
 * Reads a person's own rows in a system task done in their name (a step of a flow they moved). The
 * transaction's own user comes back after; what `read` throws ends the transaction.
 */
export async function readAs<T>(tx: Tx, userId: string, read: () => Promise<T>): Promise<T> {
  const { rows } = await tx.execute<{ was: string | null }>(
    sql`select current_setting('app.current_user_id', true) as was`,
  );
  await tx.execute(sql`select set_config('app.current_user_id', ${userId}, true)`);
  const out = await read();
  await tx.execute(sql`select set_config('app.current_user_id', ${rows[0]?.was ?? ''}, true)`);
  return out;
}

/**
 * Runs `fn` with every project of the workspace visible: which project a collected report belongs to is
 * decided over all rules, also those of projects the person who set it off does not see (06 §4.8). What
 * it returns must not name those projects. What `fn` throws ends the transaction.
 */
export async function withAllProjects<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  const { rows } = await tx.execute<{ was: string }>(sql`select app_see_all_projects() as was`);
  const out = await fn();
  await tx.execute(sql`select set_config('app.visible_project_ids', ${rows[0]!.was}, true)`);
  return out;
}

/** The runner's long-term secret did not match (or the runner was revoked). */
export class RunnerAuthError extends Error {
  readonly code = 'runner.unauthorized';
  constructor() {
    super('runner not recognised');
    this.name = 'RunnerAuthError';
  }
}

const isAuthFailure = (e: unknown) =>
  (e as { code?: string }).code === '28000' ||
  (e as { cause?: { code?: string } }).cause?.code === '28000';

/** Runner request: the secret decides the workspace (app_enter_runner, 06 §2.3). */
export async function withRunnerTx<T>(
  db: Db,
  runner: { runnerId: string; secret: string },
  fn: (tx: Tx, actor: ActorCtx) => Promise<T>,
): Promise<T> {
  try {
    return await db.orm.transaction(async (tx) => {
      const r = await tx.execute<{ ws: string }>(
        sql`select app_enter_runner(${runner.runnerId}::uuid, ${runner.secret}) as ws`,
      );
      return fn(tx, { workspaceId: r.rows[0]!.ws, actorUserId: null, clientSource: 'system_sync' });
    });
  } catch (e) {
    if (isAuthFailure(e)) throw new RunnerAuthError();
    throw e;
  }
}

/** Enrollment: a valid one-time token enters the runner's workspace (app_enroll_runner). */
export async function withEnrollTx<T>(
  db: Db,
  enrollToken: string,
  fn: (tx: Tx, actor: ActorCtx, runnerId: string) => Promise<T>,
): Promise<T> {
  try {
    return await db.orm.transaction(async (tx) => {
      const r = await tx.execute<{ id: string }>(
        sql`select app_enroll_runner(${enrollToken}) as id`,
      );
      const ws = await tx.execute<{ ws: string }>(
        sql`select current_setting('app.current_workspace_id') as ws`,
      );
      return fn(
        tx,
        { workspaceId: ws.rows[0]!.ws, actorUserId: null, clientSource: 'system_sync' },
        r.rows[0]!.id,
      );
    });
  } catch (e) {
    if (isAuthFailure(e)) throw new RunnerAuthError();
    throw e;
  }
}
