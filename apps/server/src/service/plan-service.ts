// 先看计划（docs/10 §17.15）：人说了，AI 先写一份计划，点头以前改不了代码。拦截在 repo/plan-repo.ts 问同一处；这里是
// 打开、写、点头。
import type { AiTaskPlan } from '@cloudcraft/core-protocol';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { PLAN_AGREED, PLAN_FIRST, PLAN_OFF } from '../ai/task-brief.ts';
import { postAiInbox } from '../ai/inbox.ts';
import type { ActorCtx, Tx } from '../db/client.ts';
import { aiTasks, flowInstances, nodeRuns, ticketRequests, tickets } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { AI_TASK_STEP } from '../orchestrator/flow.ts';
import { enqueueWork } from '../orchestrator/queue.ts';
import { lockSessionOf } from '../repo/ai-task-repo.ts';
import { planLocked } from '../repo/plan-repo.ts';
import { giveBackTime } from './ai-task-resume.ts';
import { ApiFailure } from './errors.ts';
import { wantsPlan } from './plan-words.ts';
import { tellPlanReady } from './round-notice.ts';
import { publishTicket } from './supplement-service.ts';

type Task = typeof aiTasks.$inferSelect;

/** 一张单要不要先看计划；它名下提的问题跟着变，换地方重新找时才带得过去 */
export async function planFirstOn(
  tx: Tx,
  ctx: ActorCtx,
  ticketId: string,
  on: boolean,
): Promise<void> {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).for('update');
  if (!t) throw new ApiFailure(404, 'ticket.not_found');
  const from = await tx
    .select({ id: ticketRequests.id, planFirst: ticketRequests.planFirst })
    .from(ticketRequests)
    .where(and(eq(ticketRequests.ticketId, ticketId), isNull(ticketRequests.deletedAt)));
  for (const r of from)
    if (r.planFirst !== on)
      await updateRow(tx, ctx, ticketRequests, r.id, { planFirst: on } as never);
  if (t.planFirst === on) return;
  await publishTicket(tx, ctx, await updateRow(tx, ctx, tickets, t.id, { planFirst: on } as never));
}

/** 补充、打回、重试时写的话里说了先看计划 */
export async function planIfSaid(
  tx: Tx,
  ctx: ActorCtx,
  ticketId: string,
  text: string | null | undefined,
): Promise<void> {
  if (text && wantsPlan(text)) await planFirstOn(tx, ctx, ticketId, true);
}

/** 最上面那个任务：计划写在它上面 */
async function rootOf(tx: Tx, taskId: string): Promise<Task> {
  const [t] = await tx.select().from(aiTasks).where(eq(aiTasks.id, taskId));
  if (!t) throw new ApiFailure(404, 'task.not_found');
  return t.parentTaskId ? rootOf(tx, t.parentTaskId) : t;
}

/** 先锁单子、再锁会话、再锁任务：和合成一件、AI 工作进程的顺序一样 */
async function held(tx: Tx, taskId: string): Promise<Task> {
  const { id, workItemId, sessionId } = await rootOf(tx, taskId);
  if (workItemId)
    await tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(eq(tickets.id, workItemId))
      .for('update');
  if (sessionId) await lockSessionOf(tx, sessionId);
  const [t] = await tx.select().from(aiTasks).where(eq(aiTasks.id, id)).for('update');
  if (t?.status !== 'active' || t.mergeInto) throw new ApiFailure(409, 'task.not_active');
  return t;
}

const switchOf = (tx: Tx, ctx: ActorCtx, t: Task, on: boolean) =>
  t.workItemId
    ? planFirstOn(tx, ctx, t.workItemId, on)
    : tx.update(aiTasks).set({ planFirst: on }).where(eq(aiTasks.id, t.id));

/** 人在任务里说了先看计划：从这一刻起拦住。已经做完的不管 */
export async function planInTask(tx: Tx, ctx: ActorCtx, taskId: string): Promise<void> {
  const t = await rootOf(tx, taskId);
  if (t.status === 'active' && t.kind === 'code' && !(await planLocked(tx, t.id)))
    await switchOf(tx, ctx, t, true);
}

/** 要正在做的这一件先写计划；在别处说的（不是在任务里），告诉它停下来写 */
export async function askForPlan(tx: Tx, ctx: ActorCtx, taskId: string): Promise<void> {
  const t = await held(tx, taskId);
  if (t.kind !== 'code') throw new ApiFailure(409, 'task.plan_not_here');
  if (await planLocked(tx, t.id)) return;
  await switchOf(tx, ctx, t, true);
  if (t.sessionId)
    await postAiInbox(tx, {
      sessionId: t.sessionId,
      kind: 'material',
      clientMsgId: `plan_first:${crypto.randomUUID()}`,
      payload: { text: PLAN_FIRST, round_no: t.roundNo, hidden: true },
    });
}

/** AI 写的计划，改一次加一版；没说过先看计划的，写了就要等人点头 */
export async function writePlan(
  tx: Tx,
  ctx: ActorCtx,
  taskId: string,
  p: Omit<AiTaskPlan, 'version' | 'at' | 'agreed'>,
): Promise<AiTaskPlan> {
  const [own] = await tx
    .select({ parent: aiTasks.parentTaskId, kind: aiTasks.kind })
    .from(aiTasks)
    .where(eq(aiTasks.id, taskId));
  if (!own || own.parent || own.kind !== 'code') throw new ApiFailure(409, 'task.plan_not_here');
  const t = await held(tx, taskId);
  const at = new Date().toISOString();
  const plan = { version: (t.plan?.version ?? 0) + 1, at, agreed: false, ...p };
  await switchOf(tx, ctx, t, true);
  await tx
    .update(aiTasks)
    .set({ plan, lastActivityAt: sql`now()` })
    .where(eq(aiTasks.id, t.id));
  if (t.workItemId) {
    const [item] = await tx.select().from(tickets).where(eq(tickets.id, t.workItemId));
    if (item)
      await tellPlanReady(tx, ctx, t.ownerUserId, {
        ticket: item,
        key: `plan:${t.id}:${plan.version}`,
      });
  }
  return plan;
}

/** 现在能不能点头：还没点过，看到的是最新那一版 */
export async function agreeable(tx: Tx, taskId: string, version: number | null): Promise<Task> {
  const t = await rootOf(tx, taskId);
  if (t.status !== 'active' || t.mergeInto) throw new ApiFailure(409, 'task.not_active');
  if (!(await planLocked(tx, t.id))) throw new ApiFailure(409, 'task.plan_agreed');
  if (version !== null && (!t.plan || t.plan.agreed))
    throw new ApiFailure(409, 'task.plan_not_written');
  if (version !== null && t.plan!.version !== version)
    throw new ApiFailure(409, 'task.plan_changed', { version: t.plan!.version });
  return t;
}

/** 写验收用例那一步里先写的计划：点头以后这一步从头走，先写用例（第 15 条） */
async function beforeTests(tx: Tx, t: Task): Promise<boolean> {
  if (!t.nodeRunId) return false;
  const [run] = await tx
    .select({ key: nodeRuns.nodeKey, status: nodeRuns.status, plan: flowInstances.plan })
    .from(nodeRuns)
    .innerJoin(flowInstances, eq(flowInstances.id, nodeRuns.flowInstanceId))
    .where(eq(nodeRuns.id, t.nodeRunId));
  const node = (run?.plan as Plan | undefined)?.nodes.find((n) => n.key === run!.key);
  return run?.status === 'running' && node?.node_kind === 'acceptance_test';
}

/**
 * 点头（第 16 条），或者人说不用看了（`version` 为 null，第 18 条）。`inside` 是 AI 在任务里替他点的：它这一回合还在，
 * 不用另外叫它。答它接下来做什么。
 */
export async function agreePlan(
  tx: Tx,
  ctx: ActorCtx,
  taskId: string,
  version: number | null,
  inside: boolean,
): Promise<'go_on' | 'tests_first'> {
  await held(tx, taskId);
  const t = await agreeable(tx, taskId, version);
  await switchOf(tx, ctx, t, false);
  // 等他点头的时间不算进这一步的最长时间
  const plan = t.plan && !t.plan.agreed ? t.plan : null;
  if (t.nodeRunId && plan) await giveBackTime(tx, t.nodeRunId, Date.now() - Date.parse(plan.at));
  if (plan)
    await tx
      .update(aiTasks)
      .set({ plan: { ...plan, agreed: true } })
      .where(eq(aiTasks.id, t.id));
  if (await beforeTests(tx, t)) {
    await tx
      .update(aiTasks)
      .set({ status: 'done', nodeRunId: null, lastActivityAt: sql`now()` })
      .where(eq(aiTasks.id, t.id));
    await enqueueWork(tx, ctx, {
      kind: AI_TASK_STEP,
      singletonKey: `node_run:${t.nodeRunId}`,
      payload: { flow_instance_id: t.workflowInstanceId, node_run_id: t.nodeRunId },
    });
    return 'tests_first';
  }
  await tx
    .update(aiTasks)
    .set({ lastActivityAt: sql`now()` })
    .where(eq(aiTasks.id, t.id));
  if (!inside && t.sessionId)
    await postAiInbox(tx, {
      sessionId: t.sessionId,
      kind: 'material',
      clientMsgId: `plan_agreed:${crypto.randomUUID()}`,
      payload: {
        text: version === null ? PLAN_OFF : PLAN_AGREED,
        round_no: t.roundNo,
        hidden: true,
      },
    });
  return 'go_on';
}
