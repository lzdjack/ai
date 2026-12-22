// 一张单要走哪几段交付（测试、正式）：还没开始交付时读这一轮的流程版本，开始以后读编译好的计划。
// 交付视图、任务结果卡、工单右栏和发布列表用同一份，免得两处显示的步骤不一样（06 §17.1 第 5 条）。
import {
  deliveryStepKey,
  isProdRelease,
  isTestRelease,
  workflowChain,
  type DeliveryStages,
} from '@cloudcraft/core-protocol';
import { and, eq } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { rounds, tickets } from '../db/schema/index.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { graphOfVersion } from './workflow-service.ts';

/** The plan runs this step, for some unit (it is there and not skipped). */
export const inPlan = (plan: Plan, step: string) =>
  plan.nodes.some((n) => deliveryStepKey(n.key) === step && !n.skip);

/**
 * The stages one round of the ticket would deliver through, read from its workflow version
 * before anything started (06 §17.1 item 5: no stage is assumed when there is no flow).
 */
export async function roundStages(
  tx: Tx | Orm,
  ticketId: string,
  roundNo: number,
): Promise<DeliveryStages> {
  const [round] = await tx
    .select({ version: rounds.workflowTemplateVersionId })
    .from(rounds)
    .where(and(eq(rounds.ticketId, ticketId), eq(rounds.roundNo, roundNo)));
  return versionStages(tx, round?.version ?? null);
}

/** The stages a workflow version delivers through. */
export async function versionStages(
  tx: Tx | Orm,
  versionId: string | null,
): Promise<DeliveryStages> {
  if (!versionId) return { test: false, production: false };
  const chain = workflowChain(await graphOfVersion(tx, versionId)) ?? [];
  return { test: chain.some(isTestRelease), production: chain.some(isProdRelease) };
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
