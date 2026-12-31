// 只有本人读得到的数据，撤回要用的那一份（docs/10 §6.8）：做之前、做之后各是什么样，另存在 action_undos。这些内容不进操作
// 记录，所以不能像别的设置那样照操作记录写回去。
import { canonicalJson } from '@cloudcraft/core-protocol';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  actionUndos,
  constraints,
  memoryItems,
  notifySettings,
  schedules,
  users,
} from '../db/schema/index.ts';
import { recordEvent, updateRow } from '../db/write.ts';

type Fields = Record<string, unknown>;
interface Own {
  table: PgTable & { id: PgColumn };
  owner: PgColumn;
  /** 会写回去的几项 */
  fields: readonly string[];
}
/** 每张表在词条 `action.own.<表名>` 里有一个给人看的名字 */
const OWN = {
  notify_settings: {
    table: notifySettings,
    owner: notifySettings.userId,
    fields: [
      'timezone',
      'dndEnabled',
      'dndStart',
      'dndEnd',
      'digestHour',
      'burstWindowSec',
      'kinds',
    ],
  },
  users: { table: users, owner: users.id, fields: ['locale', 'themeId', 'aiInstructions'] },
  memory_items: {
    table: memoryItems,
    owner: memoryItems.ownerUserId,
    fields: ['text', 'status', 'sourceTrust', 'share', 'projectId', 'lessonId', 'deletedAt'],
  },
  constraints: {
    table: constraints,
    owner: constraints.ownerUserId,
    // 原话改不了，留着是为了说得出撤的是哪一条
    fields: ['text', 'scope', 'sessionId', 'expiresAt', 'deletedAt'],
  },
  // 不含下一次什么时候跑：改回去以后从那时起重新算
  schedules: {
    table: schedules,
    owner: schedules.ownerUserId,
    fields: ['title', 'prompt', 'rule', 'deliver', 'status', 'pauseReason', 'deletedAt'],
  },
} satisfies Record<string, Own>;
export type OwnTable = keyof typeof OWN;

const TIMES = ['deletedAt', 'expiresAt'];
const plain = (o: Own, row: Fields): Fields =>
  JSON.parse(JSON.stringify(Object.fromEntries(o.fields.map((k) => [k, row[k] ?? null]))));

export const purgeActionUndos = (db: Db, days: number) =>
  db.orm.execute(sql`select sys_purge_action_undos(${days})`);

/** 这个人在一张表里的，按编号 */
async function mine(tx: Tx, userId: string, name: OwnTable): Promise<Map<string, Fields>> {
  const o: Own = OWN[name];
  const rows = (await tx.select().from(o.table).where(eq(o.owner, userId))) as (Fields & {
    id: string;
  })[];
  return new Map(rows.map((r) => [r.id, plain(o, r)]));
}

/** 做一件改本人数据的事，记下改之前和改之后；ctx.requestId 是这次操作的编号 */
export async function keeping<T>(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  name: OwnTable,
  act: () => Promise<T>,
): Promise<T> {
  const was = await mine(tx, userId, name);
  const out = await act();
  for (const [rowId, after] of await mine(tx, userId, name)) {
    const before = was.get(rowId) ?? null;
    if (canonicalJson(before) === canonicalJson(after)) continue;
    await tx.insert(actionUndos).values({
      workspaceId: ctx.workspaceId,
      runId: ctx.requestId!,
      ownerUserId: userId,
      tableName: name,
      rowId,
      before,
      after,
    });
  }
  return out;
}

/** 这次操作改过的，现在还是不是它改完的样子 */
export async function keptBy(tx: Tx, runId: string, userId: string) {
  const rows = await tx
    .select()
    .from(actionUndos)
    .where(and(eq(actionUndos.runId, runId), eq(actionUndos.ownerUserId, userId)))
    .orderBy(asc(actionUndos.createdAt), asc(actionUndos.id));
  const out = [];
  for (const kept of rows) {
    const name = kept.tableName as OwnTable;
    const o: Own = OWN[name];
    const [now] = (await tx
      .select()
      .from(o.table)
      .where(eq(o.table.id, kept.rowId))
      .for('update')) as Fields[];
    const same = !!now && canonicalJson(plain(o, now)) === canonicalJson(kept.after);
    out.push({ ...kept, name, same });
  }
  return out;
}
/** 写回改之前的样子；这次才有的那一条删掉 */
export async function putBack(
  tx: Tx,
  ctx: ActorCtx,
  kept: { name: OwnTable; rowId: string; before: Fields | null },
) {
  const { table, fields }: Own = OWN[kept.name];
  const back: Fields = kept.before
    ? Object.fromEntries(
        fields.map((k) => {
          const v = kept.before![k];
          return [k, TIMES.includes(k) && v ? new Date(String(v)) : v];
        }),
      )
    : { deletedAt: sql`now()` };
  if (kept.name === 'notify_settings') {
    await updateRow(tx, ctx, notifySettings, kept.rowId, back as never);
    return;
  }
  await tx
    .update(table)
    .set({ ...back, updatedAt: sql`now()` } as never)
    .where(eq(table.id, kept.rowId));
  // 只记改过，不记内容
  if (kept.name === 'users')
    await recordEvent(tx, ctx, { action: 'update', entityType: 'users', entityId: kept.rowId });
}
