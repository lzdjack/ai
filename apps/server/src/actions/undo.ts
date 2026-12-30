// 撤回做过的一次操作（docs/10 §6.8）：同一次只撤一回，怎么撤写在那个操作自己的 undo 里。
import { and, eq, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { actionRuns } from '../db/schema/index.ts';
import { ApiFailure } from '../service/errors.ts';
import { tr } from '../service/i18n.ts';
import { keptBy, putBack } from '../repo/own-repo.ts';
import type { Action, ActionRun } from './define.ts';

/** 撤回也记一笔，写的是这个名字；撤的是哪一次在结果的 `undoes` 里 */
export const UNDO = 'undo';

/** 这一次已经撤过了 */
export const undone = sql<boolean>`exists (select 1 from action_runs u
  where u.target_id = ${actionRuns.targetId} and u.result ->> 'undoes' = ${actionRuns.id}::text)`;

export async function takeBack(tx: Tx, ctx: ActorCtx, a: Action, run: ActionRun): Promise<void> {
  // 连点两下：后一次等前一次撤完，再看有没有撤过
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:action_undo'), hashtext(${run.id}))`,
  );
  const [done] = await tx
    .select({ id: actionRuns.id })
    .from(actionRuns)
    .where(and(eq(actionRuns.id, run.id), undone));
  if (done) throw new ApiFailure(409, 'action.undone');
  await a.undo!(tx, ctx, run);
}

/** 撤回只有本人读得到的那些数据：做的时候用 `keeping` 包着的。后来又改过的不动 */
export async function undoOwn(tx: Tx, ctx: ActorCtx, run: ActionRun): Promise<void> {
  const kept = await keptBy(tx, run.id, ctx.actorUserId!);
  if (!kept.length) throw new ApiFailure(409, 'action.cannot_undo');
  const moved = kept.find((x) => !x.same);
  if (moved)
    throw new ApiFailure(409, 'action.changed_since', { name: tr(`action.own.${moved.name}`) });
  for (const x of kept) await putBack(tx, ctx, x);
}
