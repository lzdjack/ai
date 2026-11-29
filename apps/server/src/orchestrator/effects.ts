// External side effects that cannot be undone — merging an MR, uploading artifacts, switching a
// release (docs/06 §3.6 item 5, §3.3) — and the lease reaper that notices when a worker died
// halfway through one (06 §2.12, §5.8).
import { and, eq, sql } from 'drizzle-orm';
import {
  LeaseLostError,
  withLeaseTx,
  type ActorCtx,
  type Db,
  type Lease,
  type Tx,
} from '../db/client.ts';
import { effects, nodeRuns, workItems } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { getNodeRunWithFlow, lockFlowOfWork } from '../repo/runner-repo.ts';
import type { Plan } from './advance.ts';
import { BOT_STEP, pgOrchestrator } from './flow.ts';
import { completeWork, registerEffect } from './queue.ts';

export interface EffectSpec {
  /** idempotency key: the same key means the same outside change (include the version it ships) */
  key: string;
  kind: string;
  request: Record<string, unknown>;
  nodeRunId: string;
}

export interface EffectIo<R> {
  execute(): Promise<R>;
  /** what the outside world says about this change; null when it did not happen */
  readBack(): Promise<R | null>;
}

/**
 * Runs an external change at most once per key. The key is registered (committed) before the call;
 * if an earlier attempt registered it and never recorded an outcome, the outside world is read back
 * first and the call is skipped when the change is already there. `then` commits in the same
 * transaction as the recorded success — typically completeWork() + advance().
 */
export async function runEffect<R extends Record<string, unknown>, T>(
  db: Db,
  lease: Lease,
  spec: EffectSpec,
  io: EffectIo<R>,
  then: (tx: Tx, ctx: ActorCtx, result: R) => Promise<T>,
): Promise<T> {
  const prior = await withLeaseTx(db, lease, async (tx, ctx) => {
    const { effect, created } = await registerEffect(tx, ctx, spec);
    if (created) return { result: null, readBack: false };
    if (effect.status === 'succeeded') return { result: effect.result as R, readBack: false };
    // an earlier attempt never recorded an outcome: claim it for this node run, then read back
    await tx
      .update(effects)
      .set({ status: 'pending', nodeRunId: spec.nodeRunId, updatedAt: sql`now()` })
      .where(eq(effects.id, effect.id));
    return { result: null, readBack: true };
  });

  let result = prior.result;
  let verified = false;
  if (!result && prior.readBack) {
    result = await io.readBack();
    verified = result !== null;
  }
  // a throw leaves the effect pending: its outcome is unknown, the next attempt reads back first
  result ??= await io.execute();

  return withLeaseTx(db, lease, async (tx, ctx) => {
    await tx
      .update(effects)
      .set({
        status: 'succeeded',
        result,
        verifiedAt: verified ? sql`now()` : null,
        updatedAt: sql`now()`,
      })
      .where(eq(effects.effectKey, spec.key));
    return then(tx, ctx, result!);
  });
}

/** The error of a round's step whose executors all stopped answering (06 §5.8). */
export const EXECUTOR_LOST = 'executor_lost';

/**
 * The round step of this item, once it was handed out as often as its round allows (1 + auto_retry):
 * a step that takes its executor down each time must not go round for ever. Steps compiled without
 * auto_retry (other flows, older rounds) always go back to the queue.
 */
async function worn(tx: Tx, item: typeof workItems.$inferSelect) {
  const p = item.payload as { node_run_id?: string };
  if (item.kind !== BOT_STEP || !p.node_run_id) return null;
  const { run, flow } = await getNodeRunWithFlow(tx, p.node_run_id);
  if (flow.kind !== 'round') return null;
  const limit = (flow.plan as Plan).nodes.find((n) => n.key === run.nodeKey)?.auto_retry;
  return limit !== undefined && item.attempts > limit ? { run, flow } : null;
}

/**
 * lease_reaper: items whose worker stopped renewing. A node run with an external change in flight is
 * marked interrupted and waits for a person (06 §3.6 item 5); a round's step that used up its retries
 * fails and waits for a person; anything else goes back to the queue and resumes from its checkpoint.
 * Returns how many items were handled.
 */
export async function reapExpiredLeases(
  db: Db,
  o: {
    owner: string;
    limit?: number;
    leaseSeconds?: number;
    /** the domain records of an interrupted node run (e.g. a release step) follow, same transaction */
    onInterrupted?: (tx: Tx, ctx: ActorCtx, flowId: string, nodeRunId: string) => Promise<void>;
    /** the round of a step that failed here follows, same transaction; retries: leases after the first */
    onStepLost?: (
      tx: Tx,
      ctx: ActorCtx,
      flowId: string,
      nodeRunId: string,
      retries: number,
    ) => Promise<void>;
  },
): Promise<number> {
  const r = await db.pool.query<{
    workspace_id: string;
    work_item_id: string;
    lease_token: string;
    fence: number;
  }>('select * from sys_claim_expired($1, $2, $3)', [o.limit ?? 20, o.owner, o.leaseSeconds ?? 30]);
  for (const x of r.rows) {
    const lease: Lease = {
      workspaceId: x.workspace_id,
      workItemId: x.work_item_id,
      leaseToken: x.lease_token,
      fence: x.fence,
    };
    await withLeaseTx(db, lease, async (tx, ctx) => {
      // the flow before the work item, like the write-backs and everything that stops a step (flow.ts)
      await lockFlowOfWork(tx, lease.workItemId);
      const [item] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
      const p = item!.payload as { flow_instance_id?: string; node_run_id?: string };
      // node work (run_node, bot_step) carries its node run; other kinds just go back to the queue
      const inFlight = p.node_run_id
        ? await tx
            .update(effects)
            .set({ status: 'interrupted', updatedAt: sql`now()` })
            .where(and(eq(effects.nodeRunId, p.node_run_id), eq(effects.status, 'pending')))
            .returning({ id: effects.id })
        : [];
      if (inFlight.length > 0) {
        await completeWork(tx, lease, 'failed', 'interrupted');
        await pgOrchestrator.signal(tx, ctx, p.flow_instance_id!, {
          type: 'node_finished',
          nodeRunId: p.node_run_id!,
          outcome: 'interrupted',
        });
        await o.onInterrupted?.(tx, ctx, p.flow_instance_id!, p.node_run_id!);
        return;
      }
      const lost = await worn(tx, item!);
      if (lost) {
        await completeWork(tx, lease, 'failed', EXECUTOR_LOST);
        await updateRow(tx, ctx, nodeRuns, lost.run.id, { errorRaw: EXECUTOR_LOST });
        await pgOrchestrator.signal(tx, ctx, lost.flow.id, {
          type: 'node_finished',
          nodeRunId: lost.run.id,
          outcome: 'failed',
        });
        await o.onStepLost?.(tx, ctx, lost.flow.id, lost.run.id, item!.attempts - 1);
        return;
      }
      await tx
        .update(workItems)
        .set({
          status: 'queued',
          leaseToken: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          // run_after stays as it was, so the item goes back to the front of the queue (06 §5.8)
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(workItems.id, lease.workItemId),
            eq(workItems.leaseToken, lease.leaseToken),
            // stopped by a person while this waited for the flow: it stays taken back
            eq(workItems.status, 'leased'),
          ),
        );
    }).catch((e: unknown) => {
      // cancelled (or taken over) in the meantime: nothing left to reap, the others still are
      if (!(e instanceof LeaseLostError)) throw e;
    });
  }
  return r.rows.length;
}
