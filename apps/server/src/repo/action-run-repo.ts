// 一个人用操作清单做过的事（docs/10 §6.8）：哪几件、撤过没有。
import { and, desc, eq, inArray, isNotNull, ne, notInArray, sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import {
  actionRuns,
  actionUndos,
  aiApprovals,
  aiSessions,
  aiOutletClaims,
} from '../db/schema/index.ts';

/** 撤回也记一笔，写的是这个名字；撤的是哪一次在结果的 `undoes` 里 */
export const UNDO = 'undo';

/** 这一次已经撤过了。外面那张表的名字要写明：只查一张表时 Drizzle 不带表名，里面会认成 u 的 */
export const undone = sql<boolean>`exists (select 1 from action_runs u
  where u.target_id = action_runs.target_id and u.result ->> 'undoes' = action_runs.id::text)`;

export type DoneRun = typeof actionRuns.$inferSelect;
/** 哪些：一次对话里做的、一把钥匙做的，或者就是这几件 */
export type RunsOf = { sessionId: string } | { keyId: string } | { ids: readonly string[] };

/** 他做过的，后做的在前；`not` 是撤回自己这几个操作 */
export async function runsOf(
  tx: Tx,
  userId: string,
  of: RunsOf,
  not: readonly string[],
  limit: number,
): Promise<(DoneRun & { undone: boolean })[]> {
  const rows = await tx
    .select({ run: actionRuns, undone })
    .from(actionRuns)
    .where(
      and(
        eq(actionRuns.userId, userId),
        notInArray(actionRuns.action, [UNDO, ...not]),
        'ids' in of
          ? inArray(actionRuns.id, [...of.ids])
          : 'keyId' in of
            ? sql`${actionRuns.accessKey} ->> 'id' = ${of.keyId}`
            : eq(actionRuns.sessionId, of.sessionId),
      ),
    )
    .orderBy(desc(actionRuns.createdAt), desc(actionRuns.id))
    .limit(limit);
  return rows.map((r) => ({ ...r.run, undone: r.undone }));
}

/** 这几次里撤过的 */
export async function undoneAmong(tx: Tx | Orm, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await (tx as Tx)
    .select({ id: actionRuns.id })
    .from(actionRuns)
    .where(and(inArray(actionRuns.id, [...ids]), undone));
  return new Set(rows.map((r) => r.id));
}

/** 只有本人读得到的那些（记忆、要求、定时）写的是什么：结果里不留，从撤回用的那份里取 */
export async function ownWords(tx: Tx, userId: string, ids: readonly string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await tx
    .select({
      runId: actionUndos.runId,
      text: sql<
        string | null
      >`coalesce(${actionUndos.after} ->> 'text', ${actionUndos.after} ->> 'title')`,
    })
    .from(actionUndos)
    .where(and(inArray(actionUndos.runId, [...ids]), eq(actionUndos.ownerUserId, userId)));
  return new Map(rows.flatMap((r) => (r.text ? [[r.runId, r.text] as const] : [])));
}

/** 他点过头、动到云匠外面的（插件的功能）：不在操作清单里，云匠撤不了，照样列出来 */
export const outsideOf = (tx: Tx, userId: string, of: RunsOf, limit: number) =>
  'ids' in of
    ? Promise.resolve([])
    : tx
        .select({
          id: aiApprovals.id,
          text: aiApprovals.systemDescription,
          at: aiApprovals.decidedAt,
        })
        .from(aiApprovals)
        .innerJoin(aiSessions, eq(aiSessions.id, aiApprovals.sessionId))
        .innerJoin(aiOutletClaims, eq(aiOutletClaims.approvalId, aiApprovals.id))
        .where(
          and(
            eq(aiSessions.ownerUserId, userId),
            'keyId' in of
              ? eq(aiSessions.accessKeyId, of.keyId)
              : eq(aiApprovals.sessionId, of.sessionId),
            eq(aiApprovals.status, 'approved'),
            isNotNull(aiApprovals.decidedAt),
            ne(aiApprovals.tier, 'workspace'),
            eq(aiOutletClaims.status, 'succeeded'),
          ),
        )
        .orderBy(desc(aiApprovals.decidedAt))
        .limit(limit);
