// Releases and an emergency rollback of the same place (docs/06 §7.4 item 4 rule 2): the lock both take,
// and stopping a release where it stands. A paused release's step waits for a person's retry.
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { flowInstances, nodeRuns, releaseTasks, workItems } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { isActive, type Plan, type PlanNode } from '../orchestrator/advance.ts';
import { pgOrchestrator } from '../orchestrator/flow.ts';
import { cancelWork } from '../orchestrator/queue.ts';
import { cfgOf, stepFailed } from './delivery-service.ts';
import { tr } from './i18n.ts';

export type ReleaseTask = typeof releaseTasks.$inferSelect;

/** Delivery steps an executor runs (the rest of a delivery flow is people or cc-sys). */
export const isExecutorDeliveryStep = (n: PlanNode | undefined) =>
  (n?.node_kind === 'release_deploy' &&
    ['build', 'publish', 'release', 'verify'].includes(String(cfgOf(n).slot))) ||
  (n?.node_kind === 'cr_merge' && ['trial', 'merge'].includes(String(cfgOf(n).step))) ||
  n?.node_kind === 'package_publish' ||
  n?.node_kind === 'dep_upgrade';

/** Held to the end of the transaction: one decision at a time about who may change the place. */
export async function lockReleases(tx: Tx, repoIds: string[], environmentId: string) {
  for (const id of [...repoIds].sort())
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('cc:release_lock'), hashtext(${`${id}:${environmentId}`}))`,
    );
}

/** The executor step this release is at, if it is at one; its work item is locked. */
export async function openReleaseStep(tx: Tx, task: ReleaseTask) {
  if (!task.flowInstanceId) return null;
  const [flow] = await tx
    .select()
    .from(flowInstances)
    .where(eq(flowInstances.id, task.flowInstanceId));
  const runs = await tx
    .select()
    .from(nodeRuns)
    .where(eq(nodeRuns.flowInstanceId, task.flowInstanceId))
    .orderBy(desc(nodeRuns.createdAt));
  for (const run of runs) {
    if (!isActive(run)) continue;
    const node = (flow!.plan as Plan).nodes.find((n) => n.key === run.nodeKey);
    const c = cfgOf(node);
    if (node?.node_kind !== 'release_deploy' || !isExecutorDeliveryStep(node)) continue;
    if (c.env_id !== task.environmentId || c.repo_id !== task.repoId) continue;
    const [item] = await tx
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.singletonKey, `node_run:${run.id}`),
          inArray(workItems.status, ['queued', 'leased']),
        ),
      )
      .for('update');
    if (item) return { run, slot: String(c.slot), leased: item.status === 'leased' };
  }
  return null;
}

/**
 * Pauses a release for a rollback (its flow is locked): at once when no executor is on its step, else
 * after that step. False: it is not at a step that could be paused.
 */
export async function pauseRelease(tx: Tx, ctx: ActorCtx, task: ReleaseTask): Promise<boolean> {
  const at = await openReleaseStep(tx, task);
  if (!at) return false;
  const reason = tr('delivery.paused_by_rollback');
  if (at.leased) {
    await updateRow(tx, ctx, releaseTasks, task.id, { pausedReason: reason } as never);
    return true;
  }
  await cancelWork(tx, { singletonKey: `node_run:${at.run.id}`, queuedOnly: true });
  await updateRow(tx, ctx, nodeRuns, at.run.id, { errorRaw: reason });
  await pgOrchestrator.signal(tx, ctx, task.flowInstanceId!, {
    type: 'node_finished',
    nodeRunId: at.run.id,
    outcome: 'failed',
  });
  await updateRow(tx, ctx, releaseTasks, task.id, {
    status: 'paused',
    pausedReason: reason,
  } as never);
  await stepFailed(tx, ctx, task.flowInstanceId!, at.run.id, reason, { paused: true });
  return true;
}
