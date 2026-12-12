// What a delivery leaves on the code platform once its MRs are done with (06 §6.5): an MR that was
// superseded or sent back is closed there, the port/ branch a test-branch conflict was resolved on is
// deleted once merged or given up. The record and the resolution stay in the database; the platform
// calls run after the transaction, best effort, as work items.
import { deliveryStepKey, type DeliveryConflict } from '@cloudcraft/core-protocol';
import { eq, sql } from 'drizzle-orm';
import { withLeaseTx, type ActorCtx, type Db, type Lease, type Tx } from '../db/client.ts';
import { mergeRequests, repos } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { opened, type SourceSettings } from './source-service.ts';

export const MR_CLEANUP = 'mr_cleanup';

/** The branch a test-branch conflict is resolved on, cut from fix/ (06 §6.5). */
export const PORT_PREFIX = 'port/';

type Mr = typeof mergeRequests.$inferSelect;

/**
 * Whether an MR step's run ran into the target branch: a trial merge that found a conflict, or a merge
 * the platform refused for one.
 */
export function conflictOf(key: string, status: string, output: unknown): DeliveryConflict | null {
  const o = (output ?? {}) as Record<string, unknown>;
  const step = deliveryStepKey(key);
  if (step.endsWith('_mr_trial') && status === 'done' && o.conflict === true && !o.already_in)
    return {
      files: Array.isArray(o.files) ? (o.files as string[]) : [],
      port_branch: typeof o.port_branch === 'string' ? o.port_branch : null,
      resolution: typeof o.resolution === 'string' ? o.resolution : null,
    };
  if (step.endsWith('_mr_merge') && status === 'failed' && o.refusal === 'conflict')
    return { files: [], port_branch: null, resolution: null };
  return null;
}

/** Queues the platform side of an MR that is done with; one that leaves nothing there is skipped. */
export async function queueMrCleanup(tx: Tx, ctx: ActorCtx, mr: Mr) {
  const close = !!mr.externalIid && mr.state !== 'open' && mr.state !== 'merged';
  const port = mr.sourceBranch.startsWith(PORT_PREFIX) && mr.state !== 'open';
  if (!close && !port) return;
  await enqueueWork(tx, ctx, {
    kind: MR_CLEANUP,
    singletonKey: `mr_cleanup:${mr.id}`,
    payload: { merge_request_id: mr.id },
  });
}

/**
 * The delivery's MRs are done with (sent back, a new round, a conflict, the ticket closed): those
 * still open are superseded, and each is cleaned up on the platform.
 */
export async function retireMergeRequests(tx: Tx, ctx: ActorCtx, flowId: string) {
  const rows = await tx
    .select()
    .from(mergeRequests)
    .where(eq(mergeRequests.flowInstanceId, flowId));
  for (const mr of rows) {
    const now =
      mr.state === 'open'
        ? await updateRow(tx, ctx, mergeRequests, mr.id, { state: 'superseded' } as never)
        : mr;
    await queueMrCleanup(tx, ctx, now as Mr);
  }
}

/** Runs the queued clean-ups (sys loop, next to the delivery nodes). */
export async function runMrCleanups(db: Db, sources: SourceSettings, owner: string) {
  const leases = await claimWork(db, { kinds: [MR_CLEANUP], limit: 5, owner, leaseSeconds: 120 });
  for (const lease of leases) {
    try {
      await cleanupOne(db, sources, lease);
      await withLeaseTx(db, lease, (tx) => completeWork(tx, lease, 'done'));
    } catch (e) {
      // nothing waits on it: the platform keeps an MR or a branch more, the record is right
      await withLeaseTx(db, lease, (tx) =>
        completeWork(tx, lease, 'failed', (e as Error).message.slice(0, 1000)),
      ).catch(() => {});
    }
  }
}

async function cleanupOne(db: Db, sources: SourceSettings, lease: Lease) {
  const at = await withLeaseTx(db, lease, async (tx) => {
    const [item] = (
      await tx.execute<{ payload: { merge_request_id: string } }>(
        sql`select payload from work_items where id = ${lease.workItemId}`,
      )
    ).rows;
    const [mr] = await tx
      .select()
      .from(mergeRequests)
      .where(eq(mergeRequests.id, item!.payload.merge_request_id));
    const [repo] = mr ? await tx.select().from(repos).where(eq(repos.id, mr.repoId)) : [];
    if (!mr || !repo?.connectorId || !repo.remoteRepoId) return null;
    return { mr, remote: repo.remoteRepoId, o: await opened(tx, sources, repo.connectorId) };
  });
  if (!at) return;
  const { mr, remote, o } = at;
  if (mr.externalIid && mr.state !== 'open' && mr.state !== 'merged')
    await o.plugin.closeMergeRequest(o.config, o.credential, remote, mr.externalIid);
  if (mr.sourceBranch.startsWith(PORT_PREFIX) && mr.state !== 'open')
    await o.plugin.deleteBranch(o.config, o.credential, remote, mr.sourceBranch);
}
