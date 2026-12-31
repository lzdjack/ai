// Steps of a flow that wait for a plugin (docs/10 §13.3, §13.6): it does not answer, or it was turned off.
// The step stays open with its reason written on it; what is waiting is said before a plugin is turned off.
import type { ModuleWaits } from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { withAllProjects, type ActorCtx, type Tx } from '../db/client.ts';
import { flowInstances, nodeRuns, tickets, workItems } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { PLUGIN_STEP, publishNodeRun } from '../orchestrator/flow.ts';
import { enqueueWork } from '../orchestrator/queue.ts';
import { ApiFailure } from './errors.ts';
import { PLUGIN_RUN, type StepNews } from './plugin-run-service.ts';

const UNSURE = 'plugin_unsure:';
/** Why a step has not gone on, by the plugin's name; put into words by round-reason.ts. */
export const WAITING = {
  /** open: turned off or removed, goes on when it is on again */
  off: (name: string) => `plugin_off:${name}`,
  /** open: no reply or busy, tried again by itself */
  busy: (name: string) => `plugin_busy:${name}`,
  /** failed: tried as often as it may be, nothing was done */
  silent: (name: string) => `plugin_silent:${name}`,
  /** failed: it may have been done, somebody has to look */
  unsure: (name: string) => `${UNSURE}${name}`,
};

const stepKey = (runId: string) => `node_run:${runId}`;

/** The step stays open and says what it waits for. */
export async function parkStep(tx: Tx, ctx: ActorCtx, runId: string, reason: string | null) {
  const run = await updateRow(tx, ctx, nodeRuns, runId, { errorRaw: reason } as never);
  const [f] = await tx
    .select({ ticketId: flowInstances.ticketId })
    .from(flowInstances)
    .where(eq(flowInstances.id, run.flowInstanceId));
  await publishNodeRun(tx, ctx, f?.ticketId ?? null, run);
}

const using = (plan: unknown, moduleId: string) =>
  (plan as Plan).nodes.filter(
    (n) => n.node_kind === 'plugin_step' && n.config?.plugin_id === moduleId && !n.skip,
  );

/** The flows still going on that have a step done by this plugin, with what ran of it so far. */
async function flowsUsing(tx: Tx, moduleId: string) {
  const flows = await tx
    .select({ f: flowInstances, t: tickets })
    .from(flowInstances)
    .innerJoin(tickets, eq(tickets.id, flowInstances.ticketId))
    .where(
      and(
        eq(flowInstances.status, 'running'),
        ne(flowInstances.kind, PLUGIN_RUN),
        sql`${flowInstances.plan} @> ${JSON.stringify({ nodes: [{ node_kind: 'plugin_step', config: { plugin_id: moduleId } }] })}::jsonb`,
      ),
    )
    .orderBy(tickets.seqNo);
  const runs = flows.length
    ? await tx
        .select()
        .from(nodeRuns)
        .where(
          inArray(
            nodeRuns.flowInstanceId,
            flows.map((x) => x.f.id),
          ),
        )
        .orderBy(desc(nodeRuns.attemptNo))
    : [];
  return flows.flatMap(({ f, t }) => {
    for (const n of using(f.plan, moduleId)) {
      const run = runs.find((r) => r.flowInstanceId === f.id && r.nodeKey === n.key);
      if (!run || ['running', 'waiting_human', 'failed'].includes(run.status))
        return [{ t, node: n, run }];
    }
    return [];
  });
}

/** Which tickets would stop at a step of this plugin; those out of the person's sight only counted. */
export async function waitsFor(tx: Tx, moduleId: string): Promise<Omit<ModuleWaits, 'used_by'>> {
  const seen = await flowsUsing(tx, moduleId);
  const all = await withAllProjects(tx, () => flowsUsing(tx, moduleId));
  return {
    total: all.length,
    items: seen.slice(0, 50).map(({ t, node, run }) => ({
      ticket_id: t.id,
      no: `M-${t.seqNo}`,
      title: t.title,
      step: node.title ?? '',
      here: run !== undefined,
    })),
  };
}

/** The plugin is on again: the steps that waited for that go on, with what was answered before kept. */
export async function resumeSteps(tx: Tx, ctx: ActorCtx, moduleId: string) {
  await withAllProjects(tx, async () => {
    for (const { run } of await flowsUsing(tx, moduleId)) {
      if (run?.status !== 'running' || !run.errorRaw?.startsWith(WAITING.off(''))) continue;
      const [last] = await tx
        .select({ payload: workItems.payload })
        .from(workItems)
        .where(eq(workItems.singletonKey, stepKey(run.id)))
        .orderBy(desc(workItems.createdAt))
        .limit(1);
      await enqueueWork(tx, ctx, {
        kind: PLUGIN_STEP,
        singletonKey: stepKey(run.id),
        payload: {
          ...(last?.payload as object | undefined),
          flow_instance_id: run.flowInstanceId,
          node_run_id: run.id,
        },
      });
    }
  });
}

/** 「已经做成了」 is only for a step nobody knows the end of. */
export function assertUnsure(run: { errorRaw: string | null } | undefined) {
  if (!run?.errorRaw?.startsWith(UNSURE)) throw new ApiFailure(409, 'capability.not_unsure');
}

/** Somebody looked and it was done: the attempt just opened ends as done without a call. */
export async function settleStep(tx: Tx, flowId: string, nodeKey: string, userId: string) {
  const [run] = await tx
    .select({ id: nodeRuns.id })
    .from(nodeRuns)
    .where(and(eq(nodeRuns.flowInstanceId, flowId), eq(nodeRuns.nodeKey, nodeKey)))
    .orderBy(desc(nodeRuns.attemptNo))
    .limit(1);
  const settled: StepNews = { settled_by: userId };
  await tx
    .update(workItems)
    .set({ payload: sql`${workItems.payload} || ${JSON.stringify(settled)}::jsonb` })
    .where(and(eq(workItems.singletonKey, stepKey(run!.id)), eq(workItems.status, 'queued')));
}
