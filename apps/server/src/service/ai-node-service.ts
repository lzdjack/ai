// 工作流的 AI 节点由 AI 同事的任务来做（docs/06 §16.2 D6、§16.12、§16.16）：节点开始时 cc-sys 以负责人的身份开任务
// （任务单由工单拼，任务分支就是这一轮的分支），之后节点一直「进行中」，直到任务调「请求检查」交出改动；人停掉这一轮时
// 任务跟着取消。同一张单打回、检查没过再回到 AI 节点，都是同一个任务接着做，把这次的材料作为一条消息发过去。
// 发测试前试合并和测试分支有冲突（§6.5）也交给这个任务：它切到 port/ 分支合入测试分支、解冲突、推上去再请求检查，
// 试合并节点一直「进行中」，拿到它推的提交后再交给执行器核对、构建。
import {
  BROWSER_STEP_FORMS,
  browserReproErrors,
  DELIVERY_DECISIONS_MAX,
  normalizeBrowserRepro,
  type AiClaim,
  type BotEnvAccount,
  type DiagnosisCategory,
  type TaskDelivery,
  type TaskPageReproArgs,
  checksOf,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import {
  LeaseLostError,
  withLeaseTx,
  type ActorCtx,
  type Db,
  type Lease,
  type Orm,
  type Tx,
} from '../db/client.ts';
import {
  acceptanceChecks,
  aiSessions,
  aiTasks,
  evidences,
  flowInstances,
  gitPushes,
  nodeRuns,
  repos,
  rounds,
  tickets,
  workItems,
} from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { postAiInbox } from '../ai/inbox.ts';
import { PLAN_FIRST } from '../ai/task-brief.ts';
import { AI_TASK_STEP, BOT_STEP, pgOrchestrator } from '../orchestrator/flow.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { needPlanAgreed } from '../repo/plan-repo.ts';
import { getNodeRunWithFlow } from '../repo/runner-repo.ts';
import { gatewayOf } from './ai-settings-service.ts';
import { createTask, stopTurn } from './ai-task-service.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { moreLessons } from './lesson-service.ts';
import { planFirstOn } from './plan-service.ts';
import { lastRejection, preparedBranch, rejectionsOf } from './runner-service.ts';
import { deliveryStepFinished } from './release-step-service.ts';
import { accountText, tellAccount } from './account-added.ts';
import { noteText, takenOver } from './same-tell.ts';
import { publishTicket, supplementsFor } from './supplement-service.ts';
import { alsoSaid, filesText } from './ticket-material.ts';
import { roundStepFinished } from './ticket-service.ts';
import { ownerOf } from './ticket-owner.ts';
import {
  decisionsOf,
  giveBackTime,
  requeue,
  resumeTask,
  waitingToResume,
  type Resume,
  type StepLimit,
} from './ai-task-resume.ts';
import type {
  EngineThinking,
  NodeSkills,
  RoundLesson,
  SkillsSnapshot,
} from '@cloudcraft/core-protocol';
import { aiStepUsage } from '../repo/ai-repo.ts';
import { usedSkills } from './skill-service.ts';

interface Payload {
  flow_instance_id: string;
  node_run_id?: string;
  /** 修复中有人补了一句（supplement-service.ts）：转给正在做的任务 */
  supplement_id?: string;
  /** 这个环境的账号变了：告诉正等着账号的任务（account-added.ts） */
  account_env_id?: string;
  fence_token?: number;
  /** 人停掉了这一轮：取消做这个节点的任务 */
  stop?: boolean;
  /** 试合并和测试分支有冲突：交给这张单的任务在 port/ 分支上解（runner-service.ts 写回时排上） */
  port?: boolean;
  /** 这一步到了全局 AI 设的上限（最长时间、最多请求模型），或断了接不上：停掉任务，这一步交给人 */
  limit?: StepLimit;
  /** limit 是 missing 时：缺的是什么 */
  missing?: string;
  /** 断了的任务到点接着做（ai-task-resume.ts）；不挂工作流的任务没有上面的节点 */
  resume?: Resume;
}

/** 节点交给任务的事：开任务或接着做，用负责人的身份 */
interface Job {
  /** 哪种节点：写验收测试，还是改代码 */
  step: 'acceptance_test' | 'ai_agent';
  ws: string;
  owner: string;
  flowId: string;
  runId: string;
  roundNo: number;
  branch: string;
  ticket: typeof tickets.$inferSelect;
  /**
   * 这一步交给任务的东西（和以前交给执行器的一样）：节点上配的说明和 Skills、受保护的复现测试、环境和账号、
   * 打回意见，以及上次检查没过的原因、问过人的回答、补充说明、证据
   */
  material: Record<string, unknown>;
}

/** 试合并的冲突交给任务时要的：在哪条 port/ 分支上解，从哪条修复分支来、合入哪条测试分支，哪些文件冲突 */
interface PortJob {
  ws: string;
  owner: string;
  flowId: string;
  runId: string;
  roundNo: number;
  ticket: typeof tickets.$inferSelect;
  port: { branch: string; fix: string; target: string; repo: string; files: string[] };
}

/** 没负责人时不开修、不报 task.no_owner，退回 waiting_owner 排队等认领（§16.18.9） */
async function parkWaitingOwner(
  tx: Tx,
  ctx: ActorCtx,
  flowId: string,
  round: typeof rounds.$inferSelect,
  t: typeof tickets.$inferSelect,
) {
  await pgOrchestrator.signal(tx, ctx, flowId, { type: 'cancel' });
  await updateRow(tx, ctx, rounds, round.id, {
    status: 'queued',
    queueReason: 'waiting_owner',
    flowInstanceId: null,
  } as never);
  const next = await updateRow(tx, ctx, tickets, t.id, { status: 'pending' } as never);
  await publishTicket(tx, ctx, next);
}

function stepSkills(k: NodeSkills) {
  return {
    rules: k.rules,
    catalog: k.catalog.map(({ ref, name, summary }) => ({ ref, name, summary })),
  };
}

const LESSONS_NOTE =
  "What the team wrote down earlier. Where one conflicts with the ticket or with this round's review comments, those win.";
const textsOf = (lessons: unknown) => (lessons as RoundLesson[]).map((l) => l.text);

/** 节点配置里交给做事的一方的部分（workflow-compile.ts 编进计划，本轮冻结）；引擎、限额这些不归任务 */
function guideOf(c: Record<string, unknown>) {
  // 标题和描述在任务单里已经有了
  const said = Object.fromEntries(
    Object.entries((c.material ?? {}) as Record<string, unknown>).filter(
      ([k]) => k !== 'title' && k !== 'body',
    ),
  );
  const browser = c.browser as { env_url: string; read_only: boolean } | undefined;
  return {
    ...said,
    ...(c.instructions ? { instructions: c.instructions } : {}),
    ...(c.shared_prompt ? { shared_prompt: c.shared_prompt } : {}),
    // 加载的 Skills 带全文；目录里的只给名字和一句话，要用时 read_skill 按 ref 读冻结的那一版，读了才算用到
    ...(c.skills ? { skills: stepSkills(c.skills as NodeSkills) } : {}),
    // 以前记住的（§16.20.1 第 13 条），开轮时挑好、本轮冻结
    ...(c.lessons ? { lessons: { note: LESSONS_NOTE, items: textsOf(c.lessons) } } : {}),
    // 打回前证实过的复现测试，不能改弱（§5.7 第 3 项）
    ...(c.ratchet ? { protected_tests: c.ratchet } : {}),
    ...(c.read_only ? { read_only: true } : {}),
    ...(browser || c.env_accounts
      ? {
          environment: {
            ...(browser ?? {}),
            ...(c.env_accounts ? { accounts: c.env_accounts } : {}),
          },
        }
      : {}),
  };
}

/**
 * 这一步改的东西能不能在页面上验（§16.21 第 1 条）：哪些仓库、要不要登录；不能就是 null，不向 AI 要。
 * 材料和交活时的校验用同一个判断。
 */
function pageReproOf(
  config: Record<string, unknown>,
  plan: Plan,
): { repos: string[]; needs_account: boolean } | null {
  if (config.read_only || config.page_repro === false) return null;
  if (config.browser_repro === false || config.browser_replay === false) return null;
  const env = config.browser as { env_url?: string; read_only?: boolean } | undefined;
  if (!env?.env_url) return null;
  // 生产环境只用只能查看的账号进（botAccounts 只给这种），没有就不验
  const needs_account = env.read_only === true;
  if (needs_account && !(config.env_accounts as unknown[] | undefined)?.length) return null;
  const repos = (plan.repos ?? [])
    .filter(
      (r) =>
        r.verify_strategy === 'browser_dist_replace' && r.dist_dir && r.asset_url_patterns?.length,
    )
    .map((r) => r.name);
  return repos.length ? { repos, needs_account } : null;
}

async function materialOf(
  tx: Tx,
  t: typeof tickets.$inferSelect,
  flowId: string,
  nodeKey: string,
  plan: Plan,
) {
  const node = plan.nodes.find((n) => n.key === nodeKey);
  const config = node?.config ?? {};
  // 没开修时并进来的（docs/10 §17.13 第 31 条）：写测试、改代码都要照顾到
  const together = await takenOver(tx, t);
  const notes = await retryNotesFor(tx, flowId, nodeKey, plan);
  // 写验收测试的看不到改动：检查没过的原因、回放截图这些说的都是改动，不给
  if (node?.node_kind === 'acceptance_test') {
    const said = await supplementsFor(tx, flowId);
    return {
      ...guideOf(config),
      ...(together.length ? { put_together: together } : {}),
      ...(notes.length ? { retry_notes: notes } : {}),
      ...(said.length ? { supplements: said } : {}),
    };
  }
  const check = await lastRejection(tx, flowId);
  const stuck = check ? await stuckLessons(tx, flowId, check) : [];
  const supplements = await supplementsFor(tx, flowId);
  const evidence = await evidenceFor(tx, flowId);
  const page = pageReproOf(config, plan);
  return {
    ...guideOf(config),
    ...(together.length ? { put_together: together } : {}),
    ...(page ? { browser_repro: page } : {}),
    ...(notes.length ? { retry_notes: notes } : {}),
    ...(check ? { check } : {}),
    ...(stuck.length
      ? {
          maybe_related: {
            note: 'Written down earlier, may have to do with why the check did not pass.',
            items: textsOf(stuck),
          },
        }
      : {}),
    ...(supplements.length ? { supplements } : {}),
    ...(evidence.length ? { evidence } : {}),
  };
}

/**
 * 修单卡住（§16.20.1 第 16a 条）：这一轮检查第 2 次没过、退回 AI 步时，拿没过的原因找没带过的几条附上；一轮只查一次，
 * 这一步重新开始时还给那几条。
 */
async function stuckLessons(
  tx: Tx,
  flowId: string,
  check: { error: string; logs: Record<string, string> },
): Promise<RoundLesson[]> {
  if ((await rejectionsOf(tx, flowId)) !== 2) return [];
  const [round] = await tx
    .select()
    .from(rounds)
    .where(eq(rounds.flowInstanceId, flowId))
    .for('update');
  if (!round) return [];
  const had = round.lessonsSnapshot.filter((l) => l.via === 'stuck');
  if (had.length) return had;
  const why = [check.error, ...Object.values(check.logs).map((x) => x.slice(-500))].join('\n');
  return moreLessons(tx, round, why.slice(0, 2000), STUCK_LESSONS, 'stuck');
}
const STUCK_LESSONS = 3;

/**
 * 「补充后让 Bot 重试」时人写给这一步的话（06 §3.1）：这一步上次为什么停下、人补了什么。写验收测试那一步停下时补的，
 * 说的是这张单，后面改代码的也要看到；反过来不给，写测试的看不到后面怎么修
 */
async function retryNotesFor(tx: Tx, flowId: string, nodeKey: string, plan: Plan) {
  const from = new Set([nodeKey]);
  for (const n of plan.nodes) if (n.node_kind === 'acceptance_test') from.add(n.key);
  const [round] = await tx
    .select({ notes: rounds.retryNotes })
    .from(rounds)
    .where(eq(rounds.flowInstanceId, flowId));
  return ((round?.notes ?? []) as { node_key: string; reason: string; note: string }[])
    .filter((n) => from.has(n.node_key))
    .map((n) => ({ stopped: n.reason, note: n.note }));
}

/** 本轮和上一轮回放的截图（06 §11.3），每个名字取最新的一张，至多 8 张；说清是修复前还是修复后 */
async function evidenceFor(tx: Tx, flowId: string) {
  const [round] = await tx.select().from(rounds).where(eq(rounds.flowInstanceId, flowId));
  if (!round) return [];
  const rows = await tx
    .select({ id: evidences.id, name: evidences.name, roundNo: rounds.roundNo })
    .from(evidences)
    .innerJoin(rounds, eq(rounds.id, evidences.roundId))
    .where(
      and(
        eq(rounds.ticketId, round.ticketId),
        lte(rounds.roundNo, round.roundNo),
        sql`${rounds.roundNo} >= ${round.roundNo - 1}`,
        eq(evidences.kind, 'screenshot'),
        eq(evidences.storageState, 'active'),
        isNull(evidences.deletedAt),
      ),
    )
    .orderBy(desc(rounds.roundNo), desc(evidences.createdAt), asc(evidences.name));
  const seen = new Set<string>();
  return rows
    .filter((r) => {
      const key = `${r.roundNo}:${r.name}`;
      return !seen.has(key) && seen.add(key);
    })
    .slice(0, STEP_SHOTS)
    .map((r) => ({
      id: r.id,
      label: `round ${r.roundNo}, ${r.name.startsWith('base-') ? 'before' : 'after'} the fix: ${r.name}`,
    }));
}

/** screenshots an AI step is told of at most: its round's and the one before */
const STEP_SHOTS = 8;

/**
 * 节点结束：结果记在节点上，工作流往下走（和插件步骤、执行器写回同一条路）。这一步的任务会话用了多少（用量、
 * 模型）记在结果里，「运行情况」和 Token 费用按单明细从这里读；用到的 Skills 是本轮冻结时随这一步加载的，加上
 * 任务按需读过的（§5.9），交付卡列出来
 */
async function finishNode(
  tx: Tx,
  ctx: ActorCtx,
  flowId: string,
  runId: string,
  outcome: 'done' | 'failed',
  o: { output?: Record<string, unknown>; error?: string },
) {
  const [run] = await tx
    .select({
      nodeKey: nodeRuns.nodeKey,
      startedAt: nodeRuns.startedAt,
      createdAt: nodeRuns.createdAt,
      plan: flowInstances.plan,
    })
    .from(nodeRuns)
    .innerJoin(flowInstances, eq(flowInstances.id, nodeRuns.flowInstanceId))
    .where(eq(nodeRuns.id, runId));
  const [round] = await tx
    .select({ ticketId: rounds.ticketId, snapshot: rounds.skillsSnapshot })
    .from(rounds)
    .where(eq(rounds.flowInstanceId, flowId));
  const step =
    run && round
      ? await aiStepUsage(
          tx,
          round.ticketId,
          taskKindOf(run.plan as Plan, run.nodeKey),
          run.startedAt ?? run.createdAt,
        )
      : null;
  // 沿用已有测试、代码已改过：这一步没开任务，也就没用到 Skills
  const wrote = o.output?.acceptance as AcceptanceOutcome | undefined;
  const idle = !!wrote && ('kept' in wrote || 'skipped' in wrote);
  const skills =
    run && !idle ? (round?.snapshot as SkillsSnapshot | null)?.[run.nodeKey] : undefined;
  const read = new Set(step?.skillsRead ?? []);
  const used = usedSkills(
    skills,
    (skills ?? [])
      .filter((e) => read.has(e.version_id) || read.has(e.name))
      .map((e) => e.version_id),
  );
  const output = {
    ...o.output,
    ...(step ? { usage: step.usage, ...(step.model ? { model: step.model } : {}) } : {}),
  };
  await updateRow(tx, ctx, nodeRuns, runId, {
    ...(Object.keys(output).length ? { structuredOutput: output } : {}),
    ...(used.length ? { usedSkillVersions: used } : {}),
    ...(o.error ? { errorRaw: o.error } : {}),
  } as never);
  await pgOrchestrator.signal(tx, ctx, flowId, {
    type: 'node_finished',
    nodeRunId: runId,
    outcome,
  });
  await roundStepFinished(tx, ctx, flowId, runId, outcome);
}

/** 做这个节点的是哪种任务 */
const taskKindOf = (plan: Plan, nodeKey: string): 'code' | 'acceptance' =>
  plan.nodes.find((n) => n.key === nodeKey)?.node_kind === 'acceptance_test'
    ? 'acceptance'
    : 'code';

/** 这一步的材料：新开的任务跟着任务单一起给，接着做的作为一条消息 */
function materialText({ roundNo, material, ticket }: Job, again: boolean) {
  const head = !again
    ? `This task does round ${roundNo} of this ticket's workflow.`
    : ticket.planFirst
      ? `Round ${roundNo} of this ticket's workflow is on this task again. ${PLAN_FIRST}`
      : `Round ${roundNo} of this ticket's workflow is on this task again. Go on on the same branch, push, then call request_check.`;
  return Object.keys(material).length
    ? `${head}\nWhat this step of the workflow gives you (its instructions and Skills — read one of skills.catalog with read_skill and its ref when the task needs it — tests you must keep, the environment, review comments, checks that did not pass, what people said when they had this step run again, the plan the person agreed to, notes, screenshots of the replays):\n${JSON.stringify(material, null, 2)}`
    : head;
}

/** 写验收测试这一步的结果，记在节点上，修复日志里显示：写了哪些测试，或者为什么没写 */
export type AcceptanceOutcome =
  | { tests: string[]; kept?: true }
  | { cannot: string }
  /** 代码已经改过，看不到改动的测试写不成了 */
  | { skipped: 'code_changed' };

/**
 * 「写验收测试」这一步（§16.12 第 2 步）：开一个看不到改动的任务，只在这一轮的分支（还没改过）上写测试，写法是节点上
 * 配的那段话。测试一张单一份，各轮共用：写过的沿用；代码已经改过的不再写。返回结果就是这一步已经有结论，不用开任务。
 */
async function openAcceptance(tx: Tx, j: Job): Promise<AcceptanceOutcome | null> {
  const [written] = await tx
    .select({ tests: acceptanceChecks.tests })
    .from(acceptanceChecks)
    .where(and(eq(acceptanceChecks.workItemId, j.ticket.id), isNull(acceptanceChecks.deletedAt)))
    .limit(1);
  if (written) return { tests: written.tests, kept: true };
  if (await codeChanged(tx, j)) return { skipped: 'code_changed' };
  await withPlan(tx, j);
  // 这张单另有人在做改代码任务：写了测试，下一步也开不了改代码的任务，不先写，交给人（单一写者，D6）
  const [writer] = await tx
    .select({ id: aiTasks.id })
    .from(aiTasks)
    .where(
      and(
        eq(aiTasks.workItemId, j.ticket.id),
        eq(aiTasks.kind, 'code'),
        isNull(aiTasks.parentTaskId),
        eq(aiTasks.status, 'active'),
      ),
    )
    .limit(1);
  if (writer) throw new ApiFailure(409, 'task.single_writer');
  const [writing] = await tx
    .select({ id: aiTasks.id, nodeRunId: aiTasks.nodeRunId })
    .from(aiTasks)
    .where(
      and(
        eq(aiTasks.workItemId, j.ticket.id),
        eq(aiTasks.kind, 'acceptance'),
        eq(aiTasks.status, 'active'),
        isNull(aiTasks.deletedAt),
      ),
    )
    .limit(1);
  if (writing) {
    // 还在写：写完时结束的是这一步
    if (writing.nodeRunId !== j.runId)
      await tx
        .update(aiTasks)
        .set({ workflowInstanceId: j.flowId, nodeRunId: j.runId, roundNo: j.roundNo })
        .where(eq(aiTasks.id, writing.id));
    return null;
  }
  await openNew(tx, j, 'acceptance');
  return null;
}

/** 这一轮里点过头的计划，交给后面的步骤照着做（docs/10 §17.15 第 15 条） */
async function withPlan(tx: Tx, j: Job): Promise<void> {
  const task = j.ticket.planFirst ? null : await codeTaskOf(tx, j.ticket.id);
  if (!task?.plan || task.roundNo !== j.roundNo) return;
  const { steps, not_doing, done_when, touches } = task.plan;
  j.material = { ...j.material, agreed_plan: { steps, not_doing, done_when, touches } };
}

/** 这张单的代码改过没有：工作流的改代码任务开过（只写过计划的不算），或者以前有一轮交付过（人接手改的也算） */
async function codeChanged(tx: Tx, j: Job): Promise<boolean> {
  const task = await codeTaskOf(tx, j.ticket.id);
  if (task && (task.nodeRunId || (await pushedEver(tx, task.id)))) return true;
  const [delivered] = await tx
    .select({ id: rounds.id })
    .from(rounds)
    .where(
      and(
        eq(rounds.ticketId, j.ticket.id),
        lt(rounds.roundNo, j.roundNo),
        isNotNull(rounds.deliveryPayload),
      ),
    )
    .limit(1);
  return !!delivered;
}

const pushedEver = async (tx: Tx, taskId: string) =>
  (await tx.$count(gitPushes, and(eq(gitPushes.taskId, taskId), eq(gitPushes.outcome, 'pushed')))) >
  0;

/** 任务单上的目标：描述（没写就是标题）、附件名、后来别人说的同一个问题；复现步骤任务单另有一栏 */
export const goalOf = async (tx: Tx, t: typeof tickets.$inferSelect) =>
  [t.body || t.title, filesText(t.attachments), await alsoSaid(tx, t)].filter(Boolean).join('\n\n');

/**
 * 以负责人的身份开任务，或让这张单的任务接着做（打回、检查没过回到 AI 节点：同一个任务、同一条分支，§16.2 D6）。
 */
async function openTask(tx: Tx, j: Job) {
  await withPlan(tx, j);
  const kept = await codeTaskOf(tx, j.ticket.id);
  if (!kept?.sessionId) return openNew(tx, j, 'code');
  if (kept.nodeRunId === j.runId) return;
  // 这张单另有一个在做的改代码任务（单一写者，D6）：这一步停下交给人
  await tx
    .transaction((sp) =>
      sp
        .update(aiTasks)
        .set({
          status: 'active',
          workflowInstanceId: j.flowId,
          nodeRunId: j.runId,
          roundNo: j.roundNo,
          branch: j.branch,
          lastActivityAt: sql`now()`,
        })
        .where(eq(aiTasks.id, kept.id)),
    )
    .catch((e: unknown) => {
      if (pgCode(e) === '23505') throw new ApiFailure(409, 'task.single_writer');
      throw e;
    });
  await postAiInbox(tx, {
    sessionId: kept.sessionId,
    kind: 'material',
    clientMsgId: `node:${j.runId}`,
    payload: { text: materialText(j, true), round_no: j.roundNo },
  });
}

/** 给这一步新开一个任务：任务单由工单拼，这一步的材料跟着任务单一起给 */
const openNew = async (tx: Tx, j: Job, kind: 'code' | 'acceptance') => {
  await createTask(
    tx,
    { userId: j.owner, workspaceId: j.ws },
    {
      title: j.ticket.title,
      goal: await goalOf(tx, j.ticket),
      ticket: j.ticket,
      acceptance: [],
      constraints: [],
      repoPaths: [],
      paths: [],
      aiNotes: null,
      parentTaskId: null,
      node: { flowId: j.flowId, nodeRunId: j.runId, roundNo: j.roundNo, branch: j.branch },
      kind,
      ...(Object.keys(j.material).length
        ? {
            material: {
              clientMsgId: `node:${j.runId}`,
              text: materialText(j, false),
              round_no: j.roundNo,
            },
          }
        : {}),
    },
  );
};

/** 这张单做过工作流 AI 步的改代码任务（最近的一个） */
async function codeTaskOf(tx: Tx, ticketId: string) {
  const [kept] = await tx
    .select()
    .from(aiTasks)
    .where(
      and(
        eq(aiTasks.workItemId, ticketId),
        eq(aiTasks.kind, 'code'),
        isNull(aiTasks.parentTaskId),
        isNotNull(aiTasks.workflowInstanceId),
        isNull(aiTasks.deletedAt),
      ),
    )
    .orderBy(desc(aiTasks.createdAt))
    .limit(1);
  return kept ?? null;
}

function portText(j: PortJob) {
  const p = j.port;
  return [
    `The change of round ${j.roundNo} passed review and is going to the test environment, but merging it into the test branch ${p.target} conflicts in ${p.repo}: ${p.files.join(', ') || '(files not listed)'}.`,
    `Resolve it on the branch ${p.branch}, made from ${p.fix} as it was reviewed; the working folder is on it now and only it can be pushed. In ${p.repo}: git fetch origin ${p.target}, then git merge --no-ff origin/${p.target}; keep both what the fix does and what the test branch has, change nothing else, commit the merge and push it (git push -u origin ${p.branch}). Never merge the test branch into ${p.fix}.`,
    `Then call request_check: in summary say how you resolved each file, root_cause the conflict, verification how you checked it, repro_tests empty, and one claim citing build. The system checks the merge and builds it.`,
  ].join('\n');
}

/**
 * 试合并的冲突交给这张单的改代码任务（§6.5）：同一个任务、同一台电脑，分支换成这次的 port/ 分支；没有做过的（这一轮是
 * 人修的）就以负责人的身份开一个。
 */
async function openPort(tx: Tx, ctx: ActorCtx, j: PortJob) {
  // 改动已经有人点过通过了，只是合不进去：不用再看计划
  await planFirstOn(tx, ctx, j.ticket.id, false);
  const node = { workflowInstanceId: j.flowId, nodeRunId: j.runId, branch: j.port.branch };
  const kept = await codeTaskOf(tx, j.ticket.id);
  if (kept?.sessionId) {
    if (kept.nodeRunId === j.runId && kept.status === 'active') return;
    await tx
      .transaction((sp) =>
        sp
          .update(aiTasks)
          .set({ status: 'active', ...node, lastActivityAt: sql`now()` })
          .where(eq(aiTasks.id, kept.id)),
      )
      .catch((e: unknown) => {
        if (pgCode(e) === '23505') throw new ApiFailure(409, 'task.single_writer');
        throw e;
      });
    await postAiInbox(tx, {
      sessionId: kept.sessionId,
      kind: 'material',
      clientMsgId: `port:${j.runId}`,
      payload: { text: portText(j), round_no: j.roundNo },
    });
    return;
  }
  await createTask(
    tx,
    { userId: j.owner, workspaceId: j.ws },
    {
      title: j.ticket.title,
      goal: await goalOf(tx, j.ticket),
      ticket: j.ticket,
      acceptance: [],
      constraints: [],
      repoPaths: [],
      paths: [],
      aiNotes: null,
      parentTaskId: null,
      node: { flowId: j.flowId, nodeRunId: j.runId, roundNo: j.roundNo, branch: j.port.branch },
      material: { clientMsgId: `port:${j.runId}`, text: portText(j), round_no: j.roundNo },
    },
  );
}

/** 交不出去（没有负责人、单子另有人在做的任务……）：试合并这一步失败，交给人（和执行器写回失败一样） */
async function portFailed(tx: Tx, ctx: ActorCtx, flowId: string, runId: string, error: string) {
  await updateRow(tx, ctx, nodeRuns, runId, { errorRaw: error } as never);
  await pgOrchestrator.signal(tx, ctx, flowId, {
    type: 'node_finished',
    nodeRunId: runId,
    outcome: 'failed',
  });
  await deliveryStepFinished(tx, ctx, flowId, runId, 'failed', {}, error);
}

/** 人停掉了这一轮：做这个节点的任务取消（任务令牌随之失效），正在跑的回合停下 */
async function stopTask(tx: Tx, runId: string) {
  const [t] = await tx
    .select()
    .from(aiTasks)
    .where(and(eq(aiTasks.nodeRunId, runId), eq(aiTasks.status, 'active')));
  if (!t) return;
  // 先锁会话、再改任务，和 AI 工作进程的顺序一样，不然两边会互相等着
  await stopTurn(tx, t.sessionId, `node_stop:${runId}`);
  await tx.update(aiTasks).set({ status: 'cancelled' }).where(eq(aiTasks.id, t.id));
}

type Step =
  | { kind: 'open'; job: Job }
  | { kind: 'port'; job: PortJob }
  | { kind: 'stop'; ws: string; owner: string; runId: string }
  | {
      kind: 'limit';
      ws: string;
      owner: string | null;
      flowId: string;
      runId: string;
      limit: StepLimit;
      missing?: string;
    }
  | { kind: 'resume'; ws: string; owner: string; runId: string | null; resume: Resume }
  /** 到了最长时间，但任务在等电脑或额度：过一会儿再看 */
  | { kind: 'hold'; runId: string }
  | { kind: 'account'; ws: string; owner: string; flowId: string; id: string; text: string }
  | {
      kind: 'note';
      ws: string;
      owner: string;
      sessionId: string;
      roundId: string;
      roundNo: number;
      note: { id: string; text: string };
    }
  | null;

/** 这个流程里在做的任务和它的负责人：任务只有负责人看得见，系统先经数据库函数找到人，再以他的身份去做 */
async function flowTask(tx: Tx, flowId: string) {
  const { rows } = await tx.execute<{
    task_id: string;
    owner_user_id: string;
    session_id: string | null;
    node_run_id: string | null;
  }>(sql`select * from sys_flow_task(${flowId})`);
  return rows[0] ?? null;
}

/** 补的这句话交给正在做这一轮的任务；没有在做的（两步之间）就留着，下一步开始时随材料给 */
async function noteOf(tx: Tx, lease: Lease, p: Payload): Promise<Step> {
  const [round] = await tx
    .select()
    .from(rounds)
    .where(eq(rounds.flowInstanceId, p.flow_instance_id));
  const note = round?.supplements.find((x) => x.id === p.supplement_id);
  if (!round || round.status !== 'fixing' || !note || note.status !== 'sent') return null;
  const task = await flowTask(tx, p.flow_instance_id);
  if (!task?.session_id) return null;
  return {
    kind: 'note',
    ws: lease.workspaceId,
    owner: task.owner_user_id,
    sessionId: task.session_id,
    roundId: round.id,
    roundNo: round.roundNo,
    note: {
      id: note.id,
      text:
        note.report || note.together
          ? noteText(note)
          : `A person working on the ticket added this while you work on it:\n${note.text}`,
    },
  };
}

/** 插进正在做的这一回合：等它做完才读到，改动就已经交上去了。单子上已经写着这句，会话里不再显示 */
const postNote = (tx: Tx, step: Extract<Step, { kind: 'note' }>) =>
  postAiInbox(tx, {
    sessionId: step.sessionId,
    kind: 'steer',
    clientMsgId: `supplement:${step.note.id}`,
    payload: { text: step.note.text, round_no: step.roundNo, hidden: true },
  });

/** 转过去了：单子上这句显示「已读」 */
async function noteRead(tx: Tx, ctx: ActorCtx, step: Extract<Step, { kind: 'note' }>) {
  const [round] = await tx.select().from(rounds).where(eq(rounds.id, step.roundId)).for('update');
  if (!round) return;
  const next = round.supplements.map((x) =>
    x.id === step.note.id && x.status === 'sent' ? { ...x, status: 'read' as const } : x,
  );
  await updateRow(tx, ctx, rounds, round.id, { supplements: next } as never);
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, round.ticketId));
  if (t) await publishTicket(tx, ctx, t);
}

/** 在等人点头（或者还在写计划）的时间不算超时 */
async function planFirstIn(tx: Tx, ticketId: string | null): Promise<boolean> {
  const [t] = ticketId
    ? await tx.select({ on: tickets.planFirst }).from(tickets).where(eq(tickets.id, ticketId))
    : [];
  return t?.on === true;
}

/** 读这一步要做什么；节点已经不在跑、这一轮换了人做的，什么都不做 */
async function stepOf(tx: Tx, lease: Lease): Promise<Step> {
  const [item] = (
    await tx.execute<{ payload: Payload }>(
      sql`select payload from work_items where id = ${lease.workItemId}`,
    )
  ).rows;
  const p = item!.payload;
  if (p.supplement_id) return noteOf(tx, lease, p);
  if (p.account_env_id) {
    const task = await flowTask(tx, p.flow_instance_id);
    const text = await accountText(tx, p.account_env_id);
    if (!task || !text) return null;
    return {
      kind: 'account',
      ws: lease.workspaceId,
      owner: task.owner_user_id,
      flowId: p.flow_instance_id,
      id: lease.workItemId,
      text,
    };
  }
  if (p.resume)
    return {
      kind: 'resume',
      ws: lease.workspaceId,
      owner: p.resume.owner,
      runId: p.node_run_id ?? null,
      resume: p.resume,
    };
  const { run, flow } = await getNodeRunWithFlow(tx, p.node_run_id!);
  if (p.stop) {
    const task = await flowTask(tx, flow.id);
    return task?.node_run_id === run.id
      ? { kind: 'stop', ws: lease.workspaceId, owner: task.owner_user_id, runId: run.id }
      : null;
  }
  if (p.limit) {
    if (run.status !== 'running') return null;
    const task = await flowTask(tx, flow.id);
    if (
      p.limit === 'timeout' &&
      task &&
      ((await waitingToResume(tx, task.task_id)) || (await planFirstIn(tx, flow.ticketId)))
    )
      return { kind: 'hold', runId: run.id };
    return {
      kind: 'limit',
      ws: lease.workspaceId,
      owner: task?.node_run_id === run.id ? task.owner_user_id : null,
      flowId: flow.id,
      runId: run.id,
      limit: p.limit,
      ...(p.missing ? { missing: p.missing } : {}),
    };
  }
  if (p.port) return portOf(tx, lease, run, flow);
  const [round] = await tx.select().from(rounds).where(eq(rounds.flowInstanceId, flow.id));
  const [t] = round ? await tx.select().from(tickets).where(eq(tickets.id, round.ticketId)) : [];
  if (!round || !t) return null;
  const owner = await ownerOf(tx, t);
  if (run.status !== 'running' || round.status !== 'fixing') return null;
  if (p.fence_token !== undefined && p.fence_token !== round.fenceToken) return null;
  if (!owner) {
    await parkWaitingOwner(tx, ctxOfLease(lease), flow.id, round, t);
    return null;
  }
  const plan = flow.plan as Plan;
  const branch = await preparedBranch(tx, flow.id, plan);
  // 说了先看计划：走到第一个 AI 节点先由改代码的任务写计划，材料也给改代码那一步的（docs/10 §17.15 第 15 条）
  const codeKey = t.planFirst && plan.nodes.find((n) => n.node_kind === 'ai_agent')?.key;
  if (!branch) {
    await finishNode(tx, ctxOfLease(lease), flow.id, run.id, 'failed', {
      error: 'task.no_branch',
    });
    return null;
  }
  return {
    kind: 'open',
    job: {
      step:
        taskKindOf(plan, run.nodeKey) === 'acceptance' && !t.planFirst
          ? 'acceptance_test'
          : 'ai_agent',
      ws: lease.workspaceId,
      owner,
      flowId: flow.id,
      runId: run.id,
      roundNo: round.roundNo,
      branch,
      ticket: t,
      material: await materialOf(tx, t, flow.id, codeKey || run.nodeKey, plan),
    },
  };
}

/** 试合并发现的冲突交给谁、在哪条分支上解；试合并已经不在跑（人停了、重试了）的什么都不做 */
async function portOf(
  tx: Tx,
  lease: Lease,
  run: typeof nodeRuns.$inferSelect,
  flow: typeof flowInstances.$inferSelect,
): Promise<Step> {
  const out = (run.structuredOutput ?? {}) as Record<string, unknown>;
  if (run.status !== 'running' || out.resolve !== true || !flow.ticketId || !flow.roundId)
    return null;
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId));
  const [round] = await tx.select().from(rounds).where(eq(rounds.id, flow.roundId));
  if (!t || !round) return null;
  const owner = await ownerOf(tx, t);
  if (!owner) {
    // 合到别的分支也以负责人身份做；这时没有负责人（被移出、兜底人看不到项目）就停下交给人
    await portFailed(tx, ctxOfLease(lease), flow.id, run.id, 'port.no_owner');
    return null;
  }
  const repoId = (flow.plan as Plan).nodes.find((n) => n.key === run.nodeKey)?.config?.repo_id;
  const [repo] = repoId
    ? await tx
        .select({ path: repos.path })
        .from(repos)
        .where(eq(repos.id, String(repoId)))
    : [];
  return {
    kind: 'port',
    job: {
      ws: lease.workspaceId,
      owner,
      flowId: flow.id,
      runId: run.id,
      roundNo: round.roundNo,
      ticket: t,
      port: {
        branch: String(out.port_branch),
        fix: String(out.fix_branch),
        target: String(out.target_branch),
        repo: repo?.path ?? '',
        files: (out.files as string[] | undefined) ?? [],
      },
    },
  };
}

const ctxOfLease = (lease: Lease): ActorCtx => ({
  workspaceId: lease.workspaceId,
  actorUserId: null,
  clientSource: 'system_sync',
});

async function runOne(db: Db, lease: Lease) {
  const step = await withLeaseTx(db, lease, async (tx) => {
    const s = await stepOf(tx, lease);
    if (!s) await completeWork(tx, lease, 'done');
    return s;
  });
  if (!step) return;
  let refused: string | null = null;
  let settled: AcceptanceOutcome | null = null;
  const opens = step.kind === 'open' || step.kind === 'port';
  if (step.kind === 'limit') return stepOverLimit(db, lease, step);
  if (step.kind === 'resume') return resumeStep(db, lease, step);
  if (step.kind === 'hold')
    return withLeaseTx(db, lease, async (tx) => {
      const [item] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
      await requeue(
        tx,
        lease,
        `ai_task_timeout:${step.runId}`,
        item!.payload as Record<string, unknown>,
        HOLD_MS,
      );
    });
  try {
    await inWorkspace(
      db,
      opens ? step.job.owner : step.owner,
      opens ? step.job.ws : step.ws,
      async (tx, ctx) => {
        if (step.kind === 'open' && step.job.step === 'acceptance_test')
          settled = await openAcceptance(tx, step.job);
        else if (step.kind === 'open') await openTask(tx, step.job);
        else if (step.kind === 'port') await openPort(tx, ctx, step.job);
        else if (step.kind === 'stop') await stopTask(tx, step.runId);
        else if (step.kind === 'account') await tellAccount(tx, step);
        else if (step.kind === 'note') await postNote(tx, step);
      },
      undefined,
      { clientSource: 'system_sync' },
    );
  } catch (e) {
    // 开不了任务（这张单已经有人在做的任务、没有仓库……）：这一步停下，交给人
    if (!(e instanceof ApiFailure) || !opens) throw e;
    refused = e.code;
  }
  await withLeaseTx(db, lease, async (tx, ctx) => {
    if (refused && step.kind === 'open')
      await finishNode(tx, ctx, step.job.flowId, step.job.runId, 'failed', { error: refused });
    if (settled && step.kind === 'open')
      await finishNode(tx, ctx, step.job.flowId, step.job.runId, 'done', {
        output: { acceptance: settled },
      });
    if (refused && step.kind === 'port')
      await portFailed(tx, ctx, step.job.flowId, step.job.runId, refused);
    if (step.kind === 'note') await noteRead(tx, ctx, step);
    await completeWork(tx, lease, 'done');
  });
}

/** 等电脑、等额度、等「只能看」关掉的任务到了最长时间，隔多久再看一次 */
const HOLD_MS = 5 * 60_000;

/** 断了的任务到点接着做：以负责人的身份发一条；还没等到的再排一次，等的时间不算进最长时间 */
async function resumeStep(db: Db, lease: Lease, step: Extract<Step, { kind: 'resume' }>) {
  const r = step.resume;
  const done = await inWorkspace(db, step.owner, step.ws, (tx) => resumeTask(tx, r), undefined, {
    clientSource: 'system_sync',
  });
  await withLeaseTx(db, lease, async (tx) => {
    if (done === 'wait') {
      const [item] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
      return requeue(
        tx,
        lease,
        item!.singletonKey!,
        item!.payload as Record<string, unknown>,
        r.every,
      );
    }
    if (
      done === 'sent' &&
      step.runId &&
      ['computer', 'quota', 'credit', 'read_only', 'used_up'].includes(r.wait ?? '')
    )
      await giveBackTime(tx, step.runId, Date.now() - r.since);
    await completeWork(tx, lease, 'done');
  });
}

/** 到了上限：先以负责人的身份停掉在做的任务，再把这一步记成没做完，交给人（不自动重跑） */
async function stepOverLimit(db: Db, lease: Lease, step: Extract<Step, { kind: 'limit' }>) {
  if (step.owner)
    await inWorkspace(db, step.owner, step.ws, (tx) => stopTask(tx, step.runId), undefined, {
      clientSource: 'system_sync',
    });
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const [run] = await tx
      .select({ status: nodeRuns.status })
      .from(nodeRuns)
      .where(eq(nodeRuns.id, step.runId))
      .for('update');
    if (run?.status === 'running')
      await finishNode(tx, ctx, step.flowId, step.runId, 'failed', {
        error: `stopped: ${step.limit}${step.missing ? ` ${step.missing}` : ''}`,
      });
    await completeWork(tx, lease, 'done');
  });
}

/**
 * 领最多 `free` 个到点的 AI 节点：开任务或停任务。开完这一项就做完了，节点留在「进行中」，等任务请求检查。
 */
export async function startAiNodes(db: Db, owner: string, free: number): Promise<Promise<void>[]> {
  if (free <= 0) return [];
  const leases = await claimWork(db, {
    kinds: [AI_TASK_STEP],
    limit: free,
    owner,
    leaseSeconds: 60,
  });
  return leases.map((l) =>
    runOne(db, l).catch((e: unknown) => {
      if (!(e instanceof LeaseLostError)) throw e;
    }),
  );
}

/** 「请求检查」要的：AI 自己写的说明，和它说能证明 Bug 的测试；不用改代码时是它的结论 */
export interface CheckRequest {
  root_cause: string;
  summary: string;
  verification: string;
  repro_tests: string[];
  /** 说明，一句一个结论，带它引用的检查项（§16.12 第 8 步） */
  claims: AiClaim[];
  /** 要求里没做的、没测的（docs/10 §17.15 第 6 条） */
  not_done?: string[];
  diagnosis?: { category: DiagnosisCategory; attempts: string[]; next_step?: string };
  /** 在页面上看得见 Bug 的步骤，和为什么不在页面上验：最多给一个（§16.21 第 2 条） */
  browser_repro?: TaskPageReproArgs;
  no_browser_repro?: string;
}

/**
 * 交上来的页面复现（§16.21 第 3 条）：能在页面上验、又改到了那个仓库，就要给步骤或者写一句为什么不验；步骤写得
 * 不对的退回，逐条说哪里不对。不在页面上验的单两样都不收，也不退回。
 */
function pageHandedIn(
  config: Record<string, unknown>,
  plan: Plan,
  heads: Record<string, string>,
  a: CheckRequest,
): Pick<TaskDelivery, 'browser_repro' | 'no_browser_repro'> {
  const page = a.diagnosis ? null : pageReproOf(config, plan);
  if (!page) return {};
  const changed = page.repos.filter((r) => heads[r]);
  const reason = a.no_browser_repro?.trim();
  const bad = (problems: string[]) => new ApiFailure(422, 'task.page_repro_bad', { problems });
  if (a.browser_repro && reason)
    throw bad(['give either browser_repro or no_browser_repro, not both']);
  if (reason) return { no_browser_repro: reason };
  if (!a.browser_repro) {
    if (!changed.length) return {};
    throw new ApiFailure(422, 'task.page_repro_needed', {
      problems: [
        `you changed ${changed.join(', ')}, which can be checked on a page: give browser_repro, or say in no_browser_repro why not`,
      ],
    });
  }
  const r = normalizeBrowserRepro(a.browser_repro);
  const roles = ((config.env_accounts ?? []) as BotEnvAccount[]).map((x) => x.role);
  const wrongSteps = browserReproErrors(r);
  const problems = [
    ...wrongSteps,
    ...(wrongSteps.length ? [`steps: each is exactly one of ${BROWSER_STEP_FORMS}`] : []),
    ...(!page.repos.includes(r.repo)
      ? [`repo: "${r.repo}" cannot be checked on a page; it can be ${page.repos.join(', ')}`]
      : !changed.includes(r.repo)
        ? [`repo: you pushed no change to ${r.repo}`]
        : []),
    ...('goto' in r.steps[0]! ? [] : ['step 1: the first step must be goto']),
    ...(r.steps.some((s) => 'expect_text' in s)
      ? []
      : ['steps: at least one expect_text is needed, the one the code before the change stops on']),
    ...(r.account && !roles.includes(r.account)
      ? [
          `account: the environment has no account "${r.account}"${roles.length ? `; it has ${roles.join(', ')}` : ''}`,
        ]
      : !r.account && page.needs_account
        ? [`account: this environment needs one of ${roles.join(', ')}`]
        : []),
  ];
  if (problems.length) throw bad(problems);
  return { browser_repro: r };
}

/** 这一轮按规则选出的模型（按单选模型，M2f-2）：计划里 AI 节点的 config.model；没有规则命中时 null */
function routeModel(plan: Plan, nodeKey: string): string | null {
  const m = plan.nodes.find((n) => n.key === nodeKey)?.config?.model;
  return typeof m === 'string' && m ? m : null;
}

/** 这个任务会话正在做的 AI 节点；别的会话 undefined */
async function sessionNode(tx: Tx | Orm, durableSessionId: string) {
  const [row] = await tx
    .select({
      plan: flowInstances.plan,
      flowId: flowInstances.id,
      key: nodeRuns.nodeKey,
      runId: nodeRuns.id,
      status: nodeRuns.status,
      since: sql<Date>`coalesce(${nodeRuns.startedAt}, ${nodeRuns.createdAt})`.mapWith(
        (v: string | Date) => new Date(v),
      ),
      ticketId: aiTasks.workItemId,
    })
    .from(aiSessions)
    .innerJoin(aiTasks, eq(aiTasks.sessionId, aiSessions.id))
    .innerJoin(nodeRuns, eq(nodeRuns.id, aiTasks.nodeRunId))
    .innerJoin(flowInstances, eq(flowInstances.id, nodeRuns.flowInstanceId))
    .where(and(eq(aiSessions.durableSessionId, durableSessionId), eq(aiTasks.status, 'active')))
    .limit(1);
  return row;
}

/** 这个会话按单选出来的模型（M2f-2）；没有就是 null，用工作空间的主模型 */
export async function sessionModel(tx: Tx | Orm, durableSessionId: string): Promise<string | null> {
  const row = await sessionNode(tx, durableSessionId);
  return row ? routeModel(row.plan as Plan, row.key) : null;
}

/**
 * 做工作流 AI 节点的任务会话这次请求模型要按的（ai/models.ts 每次请求前问）：这一轮按规则选出的模型和思考深浅
 * （按单选模型，M2f-2；没有规则命中时 null，用工作空间的主模型）。这一步请求模型的次数到了上限就排上停下，
 * `over` 为真，这次不再请求。别的会话 null。
 */
export async function sessionStep(
  tx: Tx | Orm,
  workspaceId: string,
  durableSessionId: string,
): Promise<{
  model: string | null;
  thinking: Exclude<EngineThinking, 'default'> | null;
  over: boolean;
} | null> {
  const row = await sessionNode(tx, durableSessionId);
  if (!row) return null;
  const config = (row.plan as Plan).nodes.find((n) => n.key === row.key)?.config ?? {};
  const thinking = config.thinking as EngineThinking | undefined;
  const max = (config.limits as { max_requests?: number } | undefined)?.max_requests;
  const used =
    max && row.status === 'running' && row.ticketId
      ? ((await aiStepUsage(tx, row.ticketId, taskKindOf(row.plan as Plan, row.key), row.since))
          ?.usage.requests ?? 0)
      : 0;
  const over = !!max && used >= max;
  if (over)
    await enqueueWork(
      tx,
      { workspaceId, actorUserId: null, clientSource: 'system_sync' },
      {
        kind: AI_TASK_STEP,
        singletonKey: `ai_task_requests:${row.runId}`,
        payload: { flow_instance_id: row.flowId, node_run_id: row.runId, limit: 'max_requests' },
      },
    );
  return {
    model: routeModel(row.plan as Plan, row.key),
    thinking: thinking && thinking !== 'default' ? thinking : null,
    over,
  };
}

/**
 * 任务推到自己分支上的提交：各仓库取 Git 代理记下的最近一次推送，不信 AI 说的；按这一轮计划里的仓库名记
 * （执行器的工作区按这个名字放仓库）
 */
async function pushedHeads(
  tx: Tx,
  taskId: string,
  branch: string,
  plan: Plan,
): Promise<Record<string, string>> {
  const pushed = await tx
    .selectDistinctOn([gitPushes.repoId], { repoId: gitPushes.repoId, head: gitPushes.newSha })
    .from(gitPushes)
    .where(
      and(
        eq(gitPushes.taskId, taskId),
        eq(gitPushes.ref, `refs/heads/${branch}`),
        eq(gitPushes.outcome, 'pushed'),
      ),
    )
    .orderBy(gitPushes.repoId, desc(gitPushes.createdAt));
  const specs = plan.repos ?? [];
  return Object.fromEntries(
    pushed.flatMap((p) => {
      const spec = specs.find((r) => r.id === p.repoId);
      return spec ? [[spec.name, p.head]] : [];
    }),
  );
}

/** 盲写任务交上来的：测试文件（仓库名/路径）和改之前跑它时失败输出里要出现的一句；写不了时是为什么 */
export type AcceptanceSubmission =
  { tests: string[]; expected_failure: string } | { cannot: string };

/**
 * 写验收测试的任务交出测试（§16.12 第 2 步）：提交号取 Git 代理记下的这个任务的推送；记下检查，任务和这一步都做完，
 * 流程走到下一步。测不了的也算做完，不记检查、把原因记在节点上，改代码照常开始，判定会交给人。以负责人的身份在他的
 * 事务里做。
 */
export async function submitAcceptance(
  tx: Tx,
  ctx: ActorCtx,
  taskId: string,
  a: AcceptanceSubmission,
): Promise<{ heads: Record<string, string> }> {
  const [t] = await tx.select().from(aiTasks).where(eq(aiTasks.id, taskId));
  if (
    !t?.nodeRunId ||
    !t.workflowInstanceId ||
    !t.branch ||
    !t.workItemId ||
    t.kind !== 'acceptance'
  )
    throw new ApiFailure(409, 'task.not_a_node');
  if (t.status !== 'active') throw new ApiFailure(409, 'task.not_active');
  const [flow] = await tx
    .select({ plan: flowInstances.plan })
    .from(flowInstances)
    .where(eq(flowInstances.id, t.workflowInstanceId));
  const plan = (flow?.plan ?? {}) as Plan;
  const [run] = await tx
    .select({ status: nodeRuns.status })
    .from(nodeRuns)
    .where(eq(nodeRuns.id, t.nodeRunId));
  if (run?.status !== 'running') throw new ApiFailure(409, 'task.node_not_running');
  let heads: Record<string, string> = {};
  let outcome: AcceptanceOutcome = { cannot: 'cannot' in a ? a.cannot : '' };
  if ('tests' in a) {
    heads = await pushedHeads(tx, taskId, t.branch, plan);
    const names = (plan.repos ?? []).map((r) => r.name);
    const tests = [...new Set(a.tests.map((x) => x.replace(/^\/+/, '')))];
    const off = tests.find((x) => !names.includes(x.split('/')[0]!) || !x.includes('/'));
    if (off) throw new ApiFailure(422, 'task.acceptance_repo', { test: off });
    const unpushed = tests.find((x) => !heads[x.split('/')[0]!]);
    if (unpushed) throw new ApiFailure(409, 'task.nothing_pushed');
    outcome = { tests };
    const [item] = await tx
      .select({ kind: tickets.kind })
      .from(tickets)
      .where(eq(tickets.id, t.workItemId));
    await tx.insert(acceptanceChecks).values({
      workspaceId: t.workspaceId,
      taskId,
      workItemId: t.workItemId,
      kind: checksOf(item?.kind ?? 'bug'),
      authorKind: 'blind_session',
      branch: t.branch,
      // 只记有检查的仓库
      heads: Object.fromEntries(
        Object.entries(heads).filter(([r]) => tests.some((x) => x.startsWith(`${r}/`))),
      ),
      tests,
      expectedOutcome: a.expected_failure,
    });
  }
  await tx
    .update(aiTasks)
    .set({ status: 'done', lastActivityAt: sql`now()` })
    .where(eq(aiTasks.id, taskId));
  await finishNode(tx, ctx, t.workflowInstanceId, t.nodeRunId, 'done', {
    output: { acceptance: outcome },
  });
  return { heads };
}

/**
 * 任务请求检查（§16.12 第 4 步）：各仓库的头取 Git 代理记下的这个任务最近一次推送，不信 AI 说的；节点做完，
 * 交付交给后面的机器检查；任务算做完，令牌随之失效，交上去的提交不会再变。以负责人的身份在他的事务里做。
 */
export async function requestCheck(
  tx: Tx,
  ctx: ActorCtx,
  taskId: string,
  a: CheckRequest,
): Promise<TaskDelivery> {
  const [t] = await tx.select().from(aiTasks).where(eq(aiTasks.id, taskId));
  if (!t?.nodeRunId || !t.workflowInstanceId || !t.branch || t.kind !== 'code')
    throw new ApiFailure(409, 'task.not_a_node');
  if (t.status !== 'active') throw new ApiFailure(409, 'task.not_active');
  await needPlanAgreed(tx, t.id);
  const [run] = await tx.select().from(nodeRuns).where(eq(nodeRuns.id, t.nodeRunId));
  const [flow] = await tx
    .select({ kind: flowInstances.kind, plan: flowInstances.plan })
    .from(flowInstances)
    .where(eq(flowInstances.id, t.workflowInstanceId));
  if (run?.status === 'running' && flow?.kind === 'delivery')
    return portHandedIn(tx, ctx, t, run, flow.plan as Plan, a);
  if (run?.status !== 'running' || flow?.kind !== 'round')
    throw new ApiFailure(409, 'task.node_not_running');
  const plan = flow.plan as Plan;
  const heads = await pushedHeads(tx, taskId, t.branch, plan);
  // 不用改代码时可以什么都不推（它没写测试）；推了测试就要在原代码上跑通
  if (!Object.keys(heads).length && !(a.diagnosis && !a.repro_tests.length))
    throw new ApiFailure(409, 'task.nothing_pushed');
  const config = plan.nodes.find((n) => n.key === run.nodeKey)?.config ?? {};
  const delivery: TaskDelivery = {
    root_cause: a.root_cause,
    summary: a.summary,
    verification: a.verification,
    repro_tests: a.repro_tests,
    claims: a.claims,
    decisions: (await decisionsOf(tx, taskId)).slice(-DELIVERY_DECISIONS_MAX),
    not_done: a.not_done ?? [],
    heads,
    task_id: taskId,
    model: routeModel(plan, run.nodeKey) ?? (await gatewayOf(tx))?.model ?? null,
    ...(a.diagnosis ? { diagnosis: a.diagnosis } : {}),
    ...pageHandedIn(config, plan, heads, a),
  };
  await tx
    .update(aiTasks)
    .set({ status: 'done', lastActivityAt: sql`now()` })
    .where(eq(aiTasks.id, taskId));
  await finishNode(tx, ctx, t.workflowInstanceId, run.id, 'done', {
    output: { task_delivery: { ...delivery, branch: t.branch } },
  });
  return delivery;
}

/**
 * 解完冲突交上来（§6.5）：port/ 分支的头取 Git 代理记下的这个任务的推送，记在试合并节点上，再排给执行器核对是不是
 * 修复分支和测试分支的真合并、构建（release-step-service.ts 把它作为 port_head 带过去）。任务做完。
 */
async function portHandedIn(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof aiTasks.$inferSelect,
  run: typeof nodeRuns.$inferSelect,
  plan: Plan,
  a: CheckRequest,
): Promise<TaskDelivery> {
  const out = (run.structuredOutput ?? {}) as Record<string, unknown>;
  const repoId = plan.nodes.find((n) => n.key === run.nodeKey)?.config?.repo_id;
  const name = plan.repos?.find((r) => r.id === repoId)?.name;
  if (out.resolve !== true || !name) throw new ApiFailure(409, 'task.node_not_running');
  const head = (await pushedHeads(tx, t.id, t.branch!, plan))[name];
  if (!head) throw new ApiFailure(409, 'task.nothing_pushed');
  await updateRow(tx, ctx, nodeRuns, run.id, {
    structuredOutput: { ...out, resolve: false, port_pushed: head, port_note: a.summary },
  } as never);
  await tx
    .update(aiTasks)
    .set({ status: 'done', lastActivityAt: sql`now()` })
    .where(eq(aiTasks.id, t.id));
  await enqueueWork(tx, ctx, {
    kind: BOT_STEP,
    singletonKey: `node_run:${run.id}`,
    payload: { flow_instance_id: t.workflowInstanceId, node_run_id: run.id },
  });
  return {
    root_cause: a.root_cause,
    summary: a.summary,
    verification: a.verification,
    repro_tests: [],
    claims: a.claims,
    decisions: [],
    not_done: [],
    heads: { [name]: head },
    task_id: t.id,
    model: null,
  };
}
