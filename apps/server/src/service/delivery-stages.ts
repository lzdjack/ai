// 一张单要走哪几段交付（测试、正式）：还没开始交付时读这一轮的流程版本，开始以后读编译好的计划。
// 交付视图、任务结果卡、工单右栏和发布列表用同一份，免得两处显示的步骤不一样（06 §17.1 第 5 条）。
import {
  deliveryStepKey,
  isProdRelease,
  isTestRelease,
  runWhenMatches,
  workflowChain,
  type DeliveryStages,
  type WorkflowNode,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { repoTargets, rounds, tickets } from '../db/schema/index.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { effective } from './source-service.ts';
import { roundConditions } from './workflow-compile.ts';
import { graphOfVersion } from './workflow-service.ts';

/** The plan runs this step, for some unit (it is there and not skipped). */
export const inPlan = (plan: Plan, step: string) =>
  plan.nodes.some((n) => deliveryStepKey(n.key) === step && !n.skip);

type RoundOf = Pick<typeof rounds.$inferSelect, 'workflowTemplateVersionId' | 'cause'>;
type TicketOf = Pick<typeof tickets.$inferSelect, 'projectId' | 'sourceType' | 'priority'>;

/**
 * The release steps of the round's workflow version whose condition holds for this round, as
 * compiling it will decide. `seen`: versions read already.
 */
async function releasesOf(
  tx: Tx | Orm,
  t: TicketOf,
  round: RoundOf,
  seen = new Map<string, WorkflowNode[]>(),
): Promise<WorkflowNode[]> {
  const version = round.workflowTemplateVersionId;
  if (!version) return [];
  let releases = seen.get(version);
  if (!releases) {
    releases = (workflowChain(await graphOfVersion(tx, version)) ?? []).filter(
      (n) => isTestRelease(n) || isProdRelease(n),
    );
    seen.set(version, releases);
  }
  if (releases.some((n) => n.run_when?.rules.length)) {
    const repos = (
      await tx
        .select()
        .from(repoTargets)
        .where(and(eq(repoTargets.projectId, t.projectId), isNull(repoTargets.deletedAt)))
    ).map((x) => ({ verify_strategy: effective(x)?.verify_strategy }));
    const facts = roundConditions(repos as Plan['repos'], t, round.cause);
    releases = releases.filter((n) => runWhenMatches(n.run_when, facts));
  }
  return releases;
}

/**
 * The stages one round of the ticket delivers through, before anything started (06 §17.1 item 5: no
 * stage is assumed when there is no flow). `seen`: versions read already.
 */
export async function stagesOf(
  tx: Tx | Orm,
  t: TicketOf,
  round: RoundOf,
  seen?: Map<string, WorkflowNode[]>,
): Promise<DeliveryStages> {
  const releases = await releasesOf(tx, t, round, seen);
  return { test: releases.some(isTestRelease), production: releases.some(isProdRelease) };
}

/** The round goes to a test environment and someone retests it there. */
export const retestPlanned = async (tx: Tx | Orm, t: TicketOf, round: RoundOf) =>
  (await releasesOf(tx, t, round)).some((n) => isTestRelease(n) && !!n.config.retest);

/** The same by the round's number. */
export async function roundStages(
  tx: Tx | Orm,
  ticketId: string,
  roundNo: number,
): Promise<DeliveryStages> {
  const [x] = await tx
    .select({ round: rounds, t: tickets })
    .from(rounds)
    .innerJoin(tickets, eq(tickets.id, rounds.ticketId))
    .where(and(eq(rounds.ticketId, ticketId), eq(rounds.roundNo, roundNo)));
  return x ? stagesOf(tx, x.t, x.round) : { test: false, production: false };
}

/** The same for the round the ticket is on now. */
export async function currentStages(tx: Tx, ticketId: string): Promise<DeliveryStages> {
  const [t] = await tx
    .select({ round: tickets.currentRound })
    .from(tickets)
    .where(eq(tickets.id, ticketId));
  return t ? roundStages(tx, ticketId, t.round) : { test: false, production: false };
}

/** The stages a started delivery runs: its compiled plan, skipped steps left out. */
export const planStages = (plan: Plan): DeliveryStages => ({
  test: inPlan(plan, 'test_build'),
  production: inPlan(plan, 'prod_build') || inPlan(plan, 'prod_release'),
});
