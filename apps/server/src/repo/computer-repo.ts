// 电脑（06 §16.3 ai_environments，AC5-1）。读写都在调用方的事务里：成员的请求以成员身份进空间，执行器以
// app_enter_computer 进它那台电脑的空间和主人。
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { ComputerIsolation, ComputerState } from '@cloudcraft/core-protocol';
import type { Tx } from '../db/client.ts';
import { aiEnvironments } from '../db/schema/index.ts';

export type ComputerRow = typeof aiEnvironments.$inferSelect;

/** 成员自己的电脑在空间里的键：一人一台 */
export const deviceKey = (userId: string) => `device:${userId}`;

export async function computerByKey(tx: Tx, envKey: string): Promise<ComputerRow | null> {
  const [row] = await tx
    .select()
    .from(aiEnvironments)
    .where(and(eq(aiEnvironments.envKey, envKey), isNull(aiEnvironments.deletedAt)))
    .limit(1);
  return row ?? null;
}

/** 本人看得到的电脑，移除了的不算 */
export async function myComputers(tx: Tx, userId: string): Promise<ComputerRow[]> {
  return tx
    .select()
    .from(aiEnvironments)
    .where(
      and(
        eq(aiEnvironments.ownerUserId, userId),
        ne(aiEnvironments.state, 'removed'),
        isNull(aiEnvironments.deletedAt),
      ),
    )
    .orderBy(aiEnvironments.createdAt);
}

/** 登记（或换一把设备钥匙重新登记）成员自己的电脑；登记完是离线的，执行器连上来才在线 */
export async function enrollDevice(
  tx: Tx,
  o: { workspaceId: string; userId: string; fpr: string; isolation: ComputerIsolation },
): Promise<string> {
  const r = await tx.execute<{ id: string }>(sql`
    insert into ai_environments (workspace_id, env_key, owner_user_id, kind, provider, isolation_level,
      state, device_key_fpr)
    values (${o.workspaceId}, ${deviceKey(o.userId)}, ${o.userId}, 'device', 'local-host',
      ${o.isolation}, 'offline', ${o.fpr})
    on conflict (workspace_id, env_key) do update
    set device_key_fpr = excluded.device_key_fpr, isolation_level = excluded.isolation_level,
        state = 'offline', executor_version = null, deleted_at = null, updated_at = now(),
        rev = ai_environments.rev + 1
    returning id`);
  return r.rows[0]!.id;
}

/** 执行器连上、断开时：在不在线、它说自己是哪个版本、能隔离到什么程度 */
export async function setComputerState(
  tx: Tx,
  envId: string,
  o: { state: ComputerState; executorVersion?: string; isolation?: ComputerIsolation },
): Promise<void> {
  await tx
    .update(aiEnvironments)
    .set({
      state: o.state,
      ...(o.executorVersion ? { executorVersion: o.executorVersion } : {}),
      ...(o.isolation ? { isolationLevel: o.isolation } : {}),
      lastActiveAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(aiEnvironments.id, envId), ne(aiEnvironments.state, 'removed')));
}

/** 移除：钥匙作废，执行器再也认不出；行留着，回收和审计还要用 */
export async function removeComputer(tx: Tx, envId: string, userId: string): Promise<boolean> {
  const rows = await tx
    .update(aiEnvironments)
    .set({ state: 'removed', deviceKeyFpr: null, updatedAt: new Date() })
    .where(
      and(
        eq(aiEnvironments.id, envId),
        eq(aiEnvironments.ownerUserId, userId),
        ne(aiEnvironments.state, 'removed'),
        isNull(aiEnvironments.deletedAt),
      ),
    )
    .returning({ id: aiEnvironments.id });
  return rows.length > 0;
}
