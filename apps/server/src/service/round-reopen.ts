// 审核通过、还没开始交付的单重新开一轮（06 §5.1a）：能选什么——要不要提示流程改过、从哪一步开始、
// 能不能沿用这次改动。真正开轮在 ticket-service 的 reopenRound，这里只算事实，详情页和动作用同一份。
import {
  isCodeReview,
  runWhenMatches,
  workflowChain,
  type TicketReopen,
  type WorkflowGraph,
} from '@cloudcraft/core-protocol';
import { and, asc, eq } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { flowInstances, nodeRuns, type rounds, type tickets } from '../db/schema/index.ts';
import { projectRepoSpecs } from './source-service.ts';
import { restartChoices, roundConditions, type InheritedRun } from './workflow-compile.ts';
import { currentVersion } from './workflow-service.ts';

/** The latest finished run of each step of a flow: what a later round may keep (skipped_inherited). */
export async function finishedRuns(tx: Tx, flowId: string | null) {
  if (!flowId) return {};
  const runs = await tx
    .select()
    .from(nodeRuns)
    .where(eq(nodeRuns.flowInstanceId, flowId))
    .orderBy(asc(nodeRuns.attemptNo));
  const out: Record<string, InheritedRun> = {};
  const last = new Map(runs.map((r) => [r.nodeKey, r]));
  for (const [key, r] of last)
    if (r.status === 'done' || r.status === 'skipped_inherited')
      out[key] = {
        id: r.id,
        output: (r.structuredOutput as Record<string, unknown> | null) ?? null,
      };
  return out;
}

/** Delivery of this round was started at least once (also when it was stopped again). */
async function deliveryStarted(tx: Tx, roundId: string) {
  const [f] = await tx
    .select({ id: flowInstances.id })
    .from(flowInstances)
    .where(and(eq(flowInstances.roundId, roundId), eq(flowInstances.kind, 'delivery')))
    .limit(1);
  return !!f;
}

/**
 * Whether the change of `round` can go through `g` without the Bot working on it again: every AI step
 * the new version runs has a result in that round, and a machine check comes after them to replay it.
 */
async function keepable(
  tx: Tx,
  t: typeof tickets.$inferSelect,
  round: typeof rounds.$inferSelect,
  g: WorkflowGraph,
): Promise<Pick<TicketReopen, 'keep' | 'keep_blocked'>> {
  const no = (
    reason: NonNullable<TicketReopen['keep_blocked']>['reason'],
    steps: string[] = [],
  ) => ({ keep: null, keep_blocked: { reason, steps } });
  // a person's own change has no AI result a check could take over
  if (round.executorType === 'human') return no('human_delivery');
  if (g.upstream_evidence_policy === 'fresh_run') return no('fresh_run');
  const chain = workflowChain(g) ?? [];
  const exec = chain.slice(0, Math.max(chain.findIndex(isCodeReview), 0));
  const facts = roundConditions(await projectRepoSpecs(tx, t.projectId), t, 'manual_restart');
  const runs = await finishedRuns(tx, round.flowInstanceId);
  const ai = exec.filter((n) => n.node_kind === 'ai_agent' && runWhenMatches(n.run_when, facts));
  const missing = ai.filter((n) => !runs[n.key]);
  if (missing.length)
    return no(
      'new_ai_step',
      missing.map((n) => n.title),
    );
  const after = exec.slice(exec.findLastIndex((n) => n.node_kind === 'ai_agent') + 1);
  const check = after.some(
    (n) => n.node_kind === 'deterministic_verify' && runWhenMatches(n.run_when, facts),
  );
  if (!ai.length || !check) return no('no_check');
  return { keep: { from: after[0]!.key, title: after[0]!.title }, keep_blocked: null };
}

/** null: the ticket is not approved, or its delivery has started — nothing to open again. */
export async function reopenFacts(
  tx: Tx,
  t: typeof tickets.$inferSelect,
  round: typeof rounds.$inferSelect | undefined,
): Promise<TicketReopen | null> {
  if (t.status !== 'approved' || !round || (await deliveryStarted(tx, round.id))) return null;
  const now = await currentVersion(tx, t.projectId);
  const outdated = now.versionId !== null && now.versionId !== round.workflowTemplateVersionId;
  return {
    outdated,
    restart: restartChoices(now.graph, 'code_review'),
    // with the same version there is nothing to change over to
    ...(outdated ? await keepable(tx, t, round, now.graph) : { keep: null, keep_blocked: null }),
  };
}
