// 撤回做过的操作（docs/10 §6.8）：同一次只撤一回，怎么撤写在那个操作自己的 undo 里。
import type { UndoState } from '@cloudcraft/core-protocol';
import { grants } from '@cloudcraft/core-protocol';
import { and, eq, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import type { ClientSource } from '../db/events.ts';
import { actionRuns } from '../db/schema/index.ts';
import { UNDO, undone, type DoneRun } from '../repo/action-run-repo.ts';
import { keptBy, putBack } from '../repo/own-repo.ts';
import { ApiFailure } from '../service/errors.ts';
import { permissionsOf } from '../service/iam-service.ts';
import { tr } from '../service/i18n.ts';
import { assertEdits } from '../service/item-kind-service.ts';
import type { Action, ActionRun } from './define.ts';

export const mayDo = async (tx: Tx, userId: string, a: Action, projectId: string | null) =>
  !a.permission ||
  grants(await permissionsOf(tx, userId, (!a.whole_space && projectId) || undefined), a.permission);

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
  if (a.edits_item)
    await assertEdits(tx, ctx.actorUserId!, (await a.on.find(tx, run.targetId, false)) as never);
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

/** 一件撤得怎么样；`no` 是为什么没撤成 */
export interface TakenBack {
  run: DoneRun;
  no: ApiFailure | null;
}

/** 从后做的往前撤，这样同一样东西改过两次也能一路撤回去。撤不成的跳过，不影响别的；撤成的各记一笔 */
export async function takeBackAll(
  tx: Tx,
  ctx: ActorCtx,
  list: ReadonlyMap<string, Action>,
  runs: readonly DoneRun[],
  clientSource: ClientSource,
): Promise<TakenBack[]> {
  const out: TakenBack[] = [];
  const userId = ctx.actorUserId!;
  for (const run of runs) {
    const started = performance.now();
    try {
      await tx.transaction(async (sp) => {
        const a = list.get(run.action);
        if (!a?.undo) throw new ApiFailure(409, 'action.cannot_undo');
        if (!(await mayDo(sp as Tx, userId, a, run.projectId)))
          throw new ApiFailure(403, 'auth.forbidden');
        await takeBack(sp as Tx, ctx, a, run);
        const id = crypto.randomUUID();
        await sp.insert(actionRuns).values({
          id,
          workspaceId: ctx.workspaceId,
          action: UNDO,
          runKey: id,
          argsDigest: run.argsDigest,
          userId,
          projectId: run.projectId,
          targetType: run.targetType,
          targetId: run.targetId,
          clientSource,
          result: { undoes: run.id },
          tookMs: Math.round(performance.now() - started),
        });
      });
      out.push({ run, no: null });
    } catch (e) {
      if (!(e instanceof ApiFailure)) throw e;
      out.push({ run, no: e });
    }
  }
  return out;
}

/** 做一遍再全部退回去，只要结果：能不能撤和真的去撤是同一段代码 */
export async function rehearse<T>(tx: Tx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out!: T;
  const over = new Error('rehearsed');
  try {
    await tx.transaction(async (sp) => {
      out = await fn(sp as Tx);
      throw over;
    });
  } catch (e) {
    if (e !== over) throw e;
  }
  return out;
}

const CHANGED = ['action.changed_since', 'triage.value_conflict'];
/** 没撤成是哪种情况 */
export const stateOf = (no: ApiFailure | null): UndoState =>
  !no
    ? 'can'
    : no.code === 'action.undone'
      ? 'undone'
      : CHANGED.includes(no.code)
        ? 'changed'
        : 'no';
