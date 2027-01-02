// 修单中途断了自己接着做（docs/06 §16.20.1 U11）：任务会话一个回合停下、还给别人之前看一眼为什么停，能自己接的排一个
// 到点的步骤（和 AI 节点同一条队列，cc-sys 领），到点以负责人的身份给同一个任务发一条「接着做」；接不上的把这一步
// 交给人。人点的停止、正等人回答的不接。
import type { AiSessionView, AiTurnEndReason, DeliveryDecision } from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Lease, Orm, Tx } from '../db/client.ts';
import {
  aiEnvironments,
  aiInbox,
  aiSessions,
  aiSessionViews,
  aiTasks,
  nodeRuns,
  tickets,
  workItems,
} from '../db/schema/index.ts';
import { guardOf } from '../ai/guard.ts';
import { postAiInbox } from '../ai/inbox.ts';
import type { AiWorkerSettings } from '../ai/settings.ts';
import { PLAN_FIRST } from '../ai/task-brief.ts';
import { outOfCredit } from '../ai/turn-end.ts';
import { AI_TASK_STEP } from '../orchestrator/flow.ts';
import { completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { roundAsks, turnTail, workedSince } from '../repo/ai-task-repo.ts';
import { planLocked } from '../repo/plan-repo.ts';
import { runnerCanHostComputers, teamComputerRunner } from '../repo/computer-repo.ts';
import { publish } from './changes.ts';
import { usedUp } from './ai-usage-service.ts';
import { settleNoCredit, tellNoCredit } from './credit-notice.ts';

/** 这一步为什么停下交给人；节点的原因写成 `stopped: <这里>`（round-reason.ts 换成人话），missing 后面跟缺的是什么 */
export type StepLimit =
  | 'timeout'
  | 'max_requests'
  | 'no_delivery'
  | 'model_unreachable'
  | 'no_model'
  | 'engine_crashed'
  | 'same_call_failed'
  | 'too_many_blocks'
  | 'missing';

const GIVE_UP: Record<
  Exclude<
    AiTurnEndReason,
    'stopped' | 'too_many_changes' | 'read_only' | 'month_used_up' | 'day_used_up'
  >,
  StepLimit
> = {
  time_limit: 'timeout',
  step_limit: 'max_requests',
  same_call_failed: 'same_call_failed',
  too_many_blocks: 'too_many_blocks',
  model_error: 'model_unreachable',
  no_model: 'no_model',
  interrupted: 'engine_crashed',
};

/** 排着的一次「接着做」 */
export interface Resume {
  owner: string;
  task_id: string;
  session_id: string;
  /** 停下时最后一条输入的序号：之后又来了输入，这次就不用接了 */
  order: number;
  /** 发出去的那条的编号（`resume:<停下时最后一条记录>:<第几次>`、`nudge:…`），下次停下时从它往后数 */
  msg: string;
  /** 不算次数的等：电脑上线、频率恢复、充值、「AI 只能看、不能改」关掉、用量上限加了或到了下一天下个月、子任务做完 */
  wait: 'computer' | 'quota' | 'credit' | 'read_only' | 'used_up' | 'children' | null;
  since: number;
  every: number;
}

const resumeKey = (taskId: string) => `ai_task_resume:${taskId}:`;
/** 这个任务断了、正等着自己接上（状态推算用） */
export const resumePending = sql<boolean>`exists (select 1 from work_items w
  where w.singleton_key like 'ai_task_resume:' || ${aiTasks.id}::text || ':%'
    and w.status in ('queued', 'leased'))`;
/** 等着的是充值 */
export const creditPending = sql<boolean>`exists (select 1 from work_items w
  where w.singleton_key like 'ai_task_resume:' || ${aiTasks.id}::text || ':%'
    and w.status in ('queued', 'leased') and w.payload->'resume'->>'wait' = 'credit')`;

/** 这些流程里，正在做的那一步停在「等充值」的；看得到单子的人都看得到，不像任务只有负责人看得到 */
export async function flowsOutOfCredit(tx: Tx | Orm, flowIds: string[]): Promise<Set<string>> {
  if (!flowIds.length) return new Set();
  const flow = sql<string>`${workItems.payload}->>'flow_instance_id'`;
  const rows = await tx
    .select({ flow })
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, AI_TASK_STEP),
        inArray(workItems.status, ['queued', 'leased']),
        sql`${workItems.payload}->'resume'->>'wait' = 'credit'`,
        inArray(flow, flowIds),
      ),
    );
  return new Set(rows.map((r) => r.flow));
}

/** 供应商说频率到顶、过一会儿自己好的几种说法；没钱了的先由 outOfCredit 认走，权限不够这些等多久都不会好 */
const QUOTA = /\b429\b|quota|(rate|usage).?limit|额度|限流/i;

const SENT = /^(resume|nudge):(\d+):(\d+)$/;

/**
 * 一个任务会话的回合停下了，该不该自己接。每次还给别人之前都会来，同一次停下只排一次。`detail` 是没答完的回合的
 * 原始报错。
 */
export async function afterTaskTurn(
  tx: Orm,
  o: { workspaceId: string; durableSessionId: string; sessionId: string; detail: string | null },
  s: Pick<AiWorkerSettings, 'taskResumeMax' | 'taskResumeMs' | 'taskWaitMs' | 'taskQuotaMs'>,
): Promise<void> {
  const [row] = await tx
    .select({ task: aiTasks, view: aiSessionViews.view, node: nodeRuns.status })
    .from(aiTasks)
    .leftJoin(aiSessionViews, eq(aiSessionViews.sessionId, aiTasks.sessionId))
    .leftJoin(nodeRuns, eq(nodeRuns.id, aiTasks.nodeRunId))
    .where(eq(aiTasks.sessionId, o.sessionId));
  if (!row) return;
  const { task } = row;
  const end = (row.view as AiSessionView | null)?.last_end?.reason ?? null;
  const ctx = {
    workspaceId: o.workspaceId,
    actorUserId: null,
    clientSource: 'system_sync' as const,
  };
  // 上一次停下是因为没钱、到现在还没做成过事，就还是同一回：不再通知一遍。没断或者做成了事，就是充上了，任务交出去了也要
  // 把通知收掉
  const last = await lastResume(tx, task.id);
  const wasOut = last?.wait === 'credit';
  const worked =
    wasOut && (await workedSince(tx, o.durableSessionId, Number(SENT.exec(last.msg)?.[2] ?? 0)));
  if (wasOut && (!end || worked)) await settleNoCredit(tx, ctx);
  if (task.status !== 'active' || (task.nodeRunId && row.node !== 'running')) return;
  const node =
    task.nodeRunId && task.workflowInstanceId
      ? { flow_instance_id: task.workflowInstanceId, node_run_id: task.nodeRunId }
      : null;
  // 正在并到别的那件里（merge-service.ts）：保存好代码就停掉，不再自己接着做
  if (task.mergeInto) return;
  // 人停下的；一次改满了停下的只有对话
  if (end === 'stopped' || end === 'too_many_changes') return;
  const [sent] = await tx
    .select({ order: aiInbox.orderNo, msg: aiInbox.clientMsgId })
    .from(aiInbox)
    .where(eq(aiInbox.sessionId, o.sessionId))
    .orderBy(desc(aiInbox.orderNo))
    .limit(1);
  if (!sent) return;
  const tail = await turnTail(tx, o.durableSessionId);
  if (!end && tail.asked) return;

  const [, , from, times] = SENT.exec(sent.msg) ?? [];
  const again = async (
    kind: 'resume' | 'nudge',
    n: number,
    after: number,
    wait: Resume['wait'],
  ) => {
    const resume: Resume = {
      owner: task.ownerUserId,
      task_id: task.id,
      session_id: o.sessionId,
      order: sent.order,
      msg: `${kind}:${tail.last}:${n}`,
      wait,
      since: Date.now(),
      every: wait === 'quota' || wait === 'credit' ? s.taskQuotaMs : s.taskWaitMs,
    };
    await enqueueWork(tx, ctx, {
      kind: AI_TASK_STEP,
      singletonKey: `${resumeKey(task.id)}${sent.order}`,
      payload: { ...node, resume },
      runAfter: new Date(Date.now() + after),
    });
  };
  /** 交给人：停掉任务、这一步记成没做完。不是工作流的任务就停在这里，任务卡上写着为什么 */
  const giveUp = async (limit: StepLimit, missing?: string) => {
    if (!node) return;
    await enqueueWork(tx, ctx, {
      kind: AI_TASK_STEP,
      singletonKey: `ai_task_give_up:${node.node_run_id}`,
      payload: { ...node, limit, ...(missing ? { missing } : {}) },
    });
  };
  const n = Number(times ?? 0);
  const planFirst = await planLocked(tx, task.id);
  // 计划写好了：等人点头，不催
  if (!end && planFirst && task.plan) return;

  // 「AI 只能看、不能改」打开着：等管理员关掉
  if (end === 'read_only') return again('resume', n, s.taskWaitMs, 'read_only');
  // 用量到了上限：等管理员加，或者到了下一天、下个月
  if (end === 'month_used_up' || end === 'day_used_up')
    return again('resume', n, s.taskWaitMs, 'used_up');
  // 电脑离线：等它上线，不算次数
  if (tail.computer && (!end || end === 'same_call_failed'))
    return again('resume', n, s.taskWaitMs, 'computer');
  if (end === 'model_error' || end === 'interrupted') {
    if (outOfCredit(o.detail)) {
      await again('resume', n, s.taskQuotaMs, 'credit');
      if (!wasOut || worked)
        await tellNoCredit(tx, ctx, {
          since: await outSince(tx, o.workspaceId),
          everyMs: s.taskQuotaMs,
        });
      return;
    }
    if (QUOTA.test(o.detail ?? '')) return again('resume', n, s.taskQuotaMs, 'quota');
    // 接上以后真干了活又断的，重新数
    const next = from && !(await workedSince(tx, o.durableSessionId, Number(from))) ? n + 1 : 1;
    if (next > s.taskResumeMax) return giveUp(GIVE_UP[end]);
    return again('resume', next, s.taskResumeMs[Math.min(next, s.taskResumeMs.length) - 1]!, null);
  }
  if (end) return giveUp(GIVE_UP[end]);
  // 没断，但话说完了没交改动：只有工作流的步骤才有「交」这件事
  if (!node) return;
  if (tail.missing) return giveUp('missing', tail.missing);
  if (!planFirst && (await childrenBusy(tx, task.id)))
    return again('nudge', n, s.taskWaitMs, 'children');
  if (n >= s.taskResumeMax) return giveUp('no_delivery');
  await again('nudge', n + 1, 0, null);
}

/** 这个任务最近排过的一次「接着做」 */
async function lastResume(tx: Orm, taskId: string): Promise<Resume | null> {
  const [x] = await tx
    .select({ resume: sql<Resume>`${workItems.payload}->'resume'` })
    .from(workItems)
    .where(
      sql`${workItems.payload}->'resume' is not null and ${workItems.payload}->'resume'->>'task_id' = ${taskId}`,
    )
    .orderBy(desc(workItems.createdAt))
    .limit(1);
  return x?.resume ?? null;
}

/** 空间里最早从什么时候开始等充值：几个任务前后脚停下，算同一回 */
async function outSince(tx: Orm, workspaceId: string): Promise<number> {
  const r = await tx.execute<{ since: string | null }>(sql`
    select min((payload->'resume'->>'since')::bigint) as since from work_items
     where workspace_id = ${workspaceId} and kind = ${AI_TASK_STEP}
       and status in ('queued', 'leased') and payload->'resume'->>'wait' = 'credit'`);
  return Number(r.rows[0]?.since ?? Date.now());
}

/** 任务会话停下了：开着这张单的页面重读一遍（停下在等人、点头的那件做完了没有，都不改工单这一行） */
export async function tellTicket(tx: Orm, workspaceId: string, sessionId: string): Promise<void> {
  const [t] = await tx
    .select({ id: tickets.id, rev: tickets.rev, projectId: tickets.projectId })
    .from(aiTasks)
    .innerJoin(tickets, eq(tickets.id, aiTasks.workItemId))
    .where(eq(aiTasks.sessionId, sessionId));
  if (!t) return;
  await publish(
    tx,
    { workspaceId, actorUserId: null, clientSource: 'system_sync' },
    { entity: 'ticket', entityId: t.id, op: 'upsert', rev: t.rev, projectId: t.projectId },
  );
}

/** 子任务还有在干活（或等着接上）的：没有回合、没有没读的输入才算停下 */
async function childrenBusy(tx: Tx | Orm, taskId: string): Promise<boolean> {
  const [x] = await tx
    .select({ id: aiTasks.id })
    .from(aiTasks)
    .innerJoin(aiSessions, eq(aiSessions.id, aiTasks.sessionId))
    .leftJoin(aiSessionViews, eq(aiSessionViews.sessionId, aiSessions.id))
    .where(
      and(
        eq(aiTasks.parentTaskId, taskId),
        eq(aiTasks.status, 'active'),
        sql`(${aiSessionViews.view} is null
          or jsonb_typeof(${aiSessionViews.view}->'turn') = 'object'
          or ${resumePending}
          or exists (select 1 from ai_inbox i where i.session_id = ${aiSessions.id} and i.status = 'queued'))`,
      ),
    )
    .limit(1);
  return !!x;
}

/** 任务用的电脑现在连得上了吗：成员自己的看它在不在线，执行器上的看执行器 */
async function computerBack(tx: Tx, envId: string | null): Promise<boolean> {
  const [env] = envId
    ? await tx.select().from(aiEnvironments).where(eq(aiEnvironments.id, envId))
    : [];
  if (!env) return true;
  if (env.provider === 'local-host') return env.state === 'online';
  if (env.provider !== 'runner') return true;
  return env.runnerId
    ? runnerCanHostComputers(tx, env.runnerId)
    : ((await teamComputerRunner(tx))?.online ?? false);
}

const SAY: Record<'resume' | 'nudge', string> = {
  resume:
    'This task broke off (the model, the network or the computer was away, or changes were switched off or the usage limit was reached for a while) and is taken up again by the system. Look at what is already done on the branch and in the working folder, and go on from there on the same branch; do not start over.',
  nudge:
    'You stopped without handing anything in, and nobody is waiting to answer you. Go on by yourself: settle what is open with ask_person and default, finish, push, then call the tool that hands this task in. If part of it cannot be done, hand in the rest and say what is missing.',
};

/**
 * 到点了，以负责人的身份在他的事务里做：任务已经不在做、这中间来了别的输入，就不接；还没等到的回 `wait`。
 */
export async function resumeTask(tx: Tx, r: Resume): Promise<'gone' | 'wait' | 'sent'> {
  const [t] = await tx
    .select({
      workspaceId: aiTasks.workspaceId,
      status: aiTasks.status,
      envId: aiTasks.envId,
      roundNo: aiTasks.roundNo,
      mergeInto: aiTasks.mergeInto,
    })
    .from(aiTasks)
    .where(eq(aiTasks.id, r.task_id));
  const [last] = await tx
    .select({ order: sql<number>`max(${aiInbox.orderNo})::int` })
    .from(aiInbox)
    .where(eq(aiInbox.sessionId, r.session_id));
  if (t?.status !== 'active' || t.mergeInto || last?.order !== r.order) return 'gone';
  if (r.wait === 'computer' && !(await computerBack(tx, t.envId))) return 'wait';
  if (r.wait === 'read_only' && (await guardOf(tx)).read_only) return 'wait';
  if (r.wait === 'used_up' && (await usedUp(tx, t.workspaceId, r.owner))) return 'wait';
  if (r.wait === 'children' && (await childrenBusy(tx, r.task_id))) return 'wait';
  const kids =
    r.wait === 'children'
      ? await tx
          .select({ branch: aiTasks.branch, title: aiSessions.title })
          .from(aiTasks)
          .innerJoin(aiSessions, eq(aiSessions.id, aiTasks.sessionId))
          .where(eq(aiTasks.parentTaskId, r.task_id))
      : [];
  const kind = r.msg.startsWith('nudge') ? 'nudge' : 'resume';
  await postAiInbox(tx, {
    sessionId: r.session_id,
    kind: 'material',
    clientMsgId: r.msg,
    payload: {
      text: kids.length
        ? `The sub-tasks have stopped working. Their branches: ${kids.map((k) => `${k.branch} (${k.title})`).join('; ')}. Fetch them, check what they pushed, merge what is right into this task's branch, then go on.`
        : (await planLocked(tx, r.task_id))
          ? PLAN_FIRST
          : SAY[kind],
      round_no: t.roundNo ?? 1,
      hidden: true,
    },
  });
  return 'sent';
}

/** 等的那段时间不算进一次修复的最长时间：上限顺延 */
export async function giveBackTime(tx: Tx, nodeRunId: string, waitedMs: number) {
  await tx
    .update(workItems)
    .set({ runAfter: sql`${workItems.runAfter} + ${`${waitedMs} milliseconds`}::interval` })
    .where(
      and(
        eq(workItems.singletonKey, `ai_task_timeout:${nodeRunId}`),
        eq(workItems.status, 'queued'),
      ),
    );
}

/** 到了最长时间，但任务正等着电脑、额度、充值、用量上限或「只能看」关掉：先不停，过一会儿再看 */
export async function waitingToResume(tx: Tx, taskId: string): Promise<boolean> {
  const r = await tx.execute<{ ok: boolean }>(sql`
    select exists (select 1 from work_items
      where singleton_key like ${`${resumeKey(taskId)}%`} and status in ('queued', 'leased')
        and payload->'resume'->>'wait' in ('computer', 'quota', 'credit', 'read_only', 'used_up')) as ok`);
  return r.rows[0]?.ok === true;
}

/** 这一项做完，同样的再排一次 */
export async function requeue(
  tx: Tx,
  lease: Lease,
  key: string,
  payload: Record<string, unknown>,
  afterMs: number,
  kind = AI_TASK_STEP,
) {
  await completeWork(tx, lease, 'done');
  await enqueueWork(
    tx,
    { workspaceId: lease.workspaceId, actorUserId: null, clientSource: 'system_sync' },
    {
      kind,
      singletonKey: key,
      payload,
      runAfter: new Date(Date.now() + afterMs),
    },
  );
}

/** 任务这一轮自己定下的（「替你定的」），先定的在前 */
export async function decisionsOf(tx: Tx | Orm, taskId: string): Promise<DeliveryDecision[]> {
  return (await roundAsks(tx, taskId)).flatMap(({ question: q }) =>
    q?.chose ? [{ question: q.text, chose: q.chose, why: q.why, options: q.options }] : [],
  );
}
