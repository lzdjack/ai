// AI 同事的任务（docs/06 §16.2 D6、§16.12）：开任务、拆子任务、任务卡上的状态、任务详情右栏。
// 任务有自己的会话和电脑，负责人是开它的人，AI 是代办；状态由系统按记录推算（自上而下取第一个符合的），模型报不了。
import crypto from 'node:crypto';
import type {
  DeliveryCard,
  AiSessionView,
  AiTaskBrief,
  AiTaskDetail,
  AiTaskRepoChange,
  AiTaskState,
  AiTaskSummary,
  RoundTaskView,
} from '@cloudcraft/core-protocol';
import { AI_LIMIT_DEFAULTS } from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { Db, Orm, Tx } from '../db/client.ts';
import {
  aiDurableSessions,
  aiEnvironments,
  aiSessions,
  aiSessionViews,
  aiSettings,
  aiTasks,
  flowInstances,
  nodeRuns,
  projects,
  repos,
  repoTargets,
  tickets,
  users,
  rounds,
} from '../db/schema/index.ts';
import { NotFoundError } from '../db/write.ts';
import { primaryOf, type RequestRow } from '../repo/request-repo.ts';
import { openAsks, stepsSql, taskBriefOf, taskFileChanges } from '../repo/ai-task-repo.ts';
import { needPlanAgreed, planLocked, planLockedSql } from '../repo/plan-repo.ts';
import { shownSteps, type StepNote } from '../ai/task-steps.ts';
import { needStart } from '../ai/global-rules.ts';
import { postAiInbox } from '../ai/inbox.ts';
import { taskResult } from './ai-result.ts';
import { creditPending, resumePending } from './ai-task-resume.ts';
import { taskMerged } from './merged-into.ts';
import { ticketName } from './ticket-action.ts';
import { computerSummary } from './computer-service.ts';
import { readInWorkspace } from './iam-service.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { openLogs } from './log-search.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { tr } from './i18n.ts';
import { newSession, settled, type Who } from './ai-colleague-service.ts';
import { joinsSame } from './ai-settings-service.ts';
import { kindName } from './ticket-kind.ts';

type AnyTx = Tx | Orm;
type Ticket = typeof tickets.$inferSelect;

export interface NewTask {
  title: string;
  goal: string;
  /** 来源工作项；对话里一句话开的任务为空 */
  ticket: Ticket | null;
  /** 从哪段对话开的；流程自己开的没有 */
  fromSessionId?: string;
  /** 没有单子的任务是哪个项目的；不写就看它改的仓库在哪个项目（docs/10 §17.16 第 4 条） */
  projectId?: string | null;
  acceptance: string[];
  constraints: string[];
  /** 在哪几个仓库改（仓库路径）；空：工作项所在项目的仓库，子任务沿用父任务的 */
  repoPaths: string[];
  /** 子任务只改这些路径 */
  paths: string[];
  aiNotes: string | null;
  /** 从哪个任务拆出来的 */
  parentTaskId: string | null;
  /**
   * 工作流的 AI 节点开的（ai-node-service.ts）：哪一轮的哪个节点，任务分支就是这一轮的分支（§16.12「本轮分支」）
   */
  node?: { flowId: string; nodeRunId: string; roundNo: number; branch: string };
  /**
   * 「写验收测试」这一步（§16.12 第 2 步）：在自己的分支上只写测试，分支从这一轮的分支（还没改过）开；默认改代码
   */
  kind?: 'code' | 'acceptance';
  /** 说了先看计划（docs/10 §17.15）；带着单子的看那张单 */
  planFirst?: boolean;
  /** 工作流材料：和任务单一起进第一个回合（drive.ts），另起一个回合时 AI 会没看到材料就先做完 */
  material?: { clientMsgId: string; text: string; round_no: number };
}

type RepoRow = typeof repos.$inferSelect;

/**
 * 任务在哪几个仓库：点了名的按路径找；没点名的沿用父任务的，再没有就用工作项或任务所在项目的。哪条路来的都要负责人
 * 看得到仓库所在的一个项目（§16.20.1 第 38 条），说了是哪个项目的只能是那个项目的；不行的和不存在的说同一句话。
 */
async function reposOf(
  tx: AnyTx,
  userId: string,
  n: NewTask,
  parent: { repos: string[] } | null,
): Promise<(RepoRow & { projectIds: string[] })[]> {
  const projectId = n.ticket?.projectId ?? n.projectId;
  const by = n.repoPaths.length
    ? inArray(repos.path, n.repoPaths)
    : parent?.repos.length
      ? inArray(repos.id, parent.repos)
      : projectId
        ? sql`exists (
            select 1 from ${repoTargets} where ${repoTargets.repoId} = ${repos.id}
               and ${repoTargets.projectId} = ${projectId}::uuid
               and ${repoTargets.deletedAt} is null)`
        : null;
  if (!by) return [];
  const rows = await tx
    .select()
    .from(repos)
    .where(and(isNull(repos.deletedAt), by));
  const visible = await tx
    .select({ id: repoTargets.repoId, projectId: repoTargets.projectId })
    .from(repoTargets)
    .innerJoin(projects, eq(projects.id, repoTargets.projectId))
    .where(
      and(
        inArray(
          repoTargets.repoId,
          rows.map((r) => r.id),
        ),
        isNull(repoTargets.deletedAt),
        isNull(projects.deletedAt),
        sql`${repoTargets.projectId} = any(app_visible_to(${userId}::uuid))`,
        n.projectId ? eq(repoTargets.projectId, n.projectId) : undefined,
      ),
    )
    .orderBy(repoTargets.createdAt);
  const seen = rows.flatMap((r) => {
    const projectIds = visible.flatMap((v) => (v.id === r.id ? [v.projectId] : []));
    return projectIds.length ? [{ ...r, projectIds }] : [];
  });
  const unknown =
    n.repoPaths.find((p) => !seen.some((r) => r.path === p)) ??
    (n.repoPaths.length ? undefined : rows.find((r) => !seen.some((x) => x.id === r.id))?.path);
  if (unknown) throw new ApiFailure(404, 'task.repo_not_found', { repo: unknown });
  return seen;
}

/** 没有单子的任务归哪个项目：说了的，改的仓库在的那个，看得到的只有一个项目就是它；认不出就不开 */
async function ownProject(
  tx: AnyTx,
  userId: string,
  n: NewTask,
  rs: { projectIds: string[] }[],
): Promise<string> {
  if (n.projectId) return n.projectId;
  const of = rs[0]?.projectIds ?? [];
  const by = of.find((id) => rs.every((r) => r.projectIds.includes(id))) ?? of[0];
  if (by) return by;
  const seen = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(isNull(projects.deletedAt), sql`${projects.id} = any(app_visible_to(${userId}::uuid))`),
    )
    .limit(2);
  if (seen.length !== 1) throw new ApiFailure(409, 'task.project_unknown');
  return seen[0]!.id;
}

/**
 * 不挂工作流的任务的分支：`fix/ai-` 加任务编号的前 8 位。和修复轮次的 `fix/<项目>/<单号>` 同在 `fix/` 下，团队在
 * 代码平台上只许 Bot 推 `fix/*` 时也推得上去
 */
export const taskBranch = (taskId: string) => `fix/ai-${taskId.slice(0, 8)}`;

/** 这张单的项目里打开着的服务器日志（§16.23.1 第 15 条）；一份都没有就不提 */
async function logsOf(tx: Tx, userId: string, t: typeof tickets.$inferSelect | null) {
  const { logs } = t ? await openLogs(tx, userId, t.projectId) : { logs: [] };
  return logs.length
    ? { logs: logs.map((x) => ({ name: x.s.name, environment: x.environmentName })) }
    : {};
}

/**
 * 不是流程步骤的任务照什么干活：子任务用拆它的那一步在画布上的说明（那一步没写就没有），对话里开的用出厂的那份。
 * 任务单上写出来，打开任务就看得到。
 */
async function howOf(tx: Tx, parent: typeof aiTasks.$inferSelect | null) {
  if (!parent?.nodeRunId) return { how: tr('workflow.node.fix.instructions') };
  const [run] = await tx
    .select({ nodeKey: nodeRuns.nodeKey, plan: flowInstances.plan })
    .from(nodeRuns)
    .innerJoin(flowInstances, eq(flowInstances.id, nodeRuns.flowInstanceId))
    .where(eq(nodeRuns.id, parent.nodeRunId));
  const step = (run?.plan as Plan | undefined)?.nodes.find((n) => n.key === run!.nodeKey);
  const how = step?.config?.instructions as string | undefined;
  return how ? { how } : {};
}

/**
 * 开一个任务：建任务行和它的会话，把系统拼装的任务单作为第一条输入交给 worker。同一张单同时只有一个在做的顶层
 * 改代码任务（单一写者，D6）；子任务挂在父任务下面，不占这个名额。以负责人的身份在他的事务里写。
 */
export async function createTask(
  tx: Tx,
  who: Who,
  n: NewTask,
): Promise<{ taskId: string; sessionId: string }> {
  const [parent] = n.parentTaskId
    ? await tx.select().from(aiTasks).where(eq(aiTasks.id, n.parentTaskId))
    : [];
  if (n.parentTaskId && !parent) throw new NotFoundError();
  if (n.fromSessionId) await needStart(tx, n.fromSessionId);
  if (parent) await needPlanAgreed(tx, parent.id);
  const rs = await reposOf(tx, who.userId, n, parent ?? null);
  // 子任务的任务单也写上来源工作项
  const [t = null] = n.ticket
    ? [n.ticket]
    : parent?.workItemId
      ? await tx.select().from(tickets).where(eq(tickets.id, parent.workItemId))
      : [];
  const workItemKind = parent?.workItemKind ?? t?.kind ?? 'none';
  const workItemId = parent?.workItemId ?? t?.id ?? null;
  // 以前开的任务没记项目，从它拆出来的照现在的认
  const projectId = workItemId
    ? null
    : (parent?.projectId ?? (await ownProject(tx, who.userId, n, rs)));
  let taskId: string;
  try {
    // 撞上单一写者时只退回这一步，调用方的事务还能接着用
    taskId = await tx.transaction(async (sp) => {
      const id = crypto.randomUUID();
      const [row] = await sp
        .insert(aiTasks)
        .values({
          id,
          workspaceId: who.workspaceId,
          ownerUserId: who.userId,
          workItemKind,
          workItemId,
          projectId,
          parentTaskId: parent?.id ?? null,
          kind: n.kind ?? 'code',
          planFirst: !workItemId && n.planFirst === true,
          repos: rs.map((r) => r.id),
          // 任务自己的分支：AI 只能推这一条（Git 代理，§16.13）。AI 节点的任务跟着这一轮的分支起名，团队在 GitLab
          // 上限了分支名（如只许推 fix/*）也推得上去：改代码的就用这一轮的分支，盲写验收检查的加后缀另开一条
          branch: rs.length
            ? n.node
              ? n.kind === 'acceptance'
                ? `${n.node.branch}-acceptance`
                : n.node.branch
              : taskBranch(id)
            : null,
          ...(n.node
            ? {
                workflowInstanceId: n.node.flowId,
                nodeRunId: n.node.nodeRunId,
                roundNo: n.node.roundNo,
              }
            : {}),
          // 一次拆出的几个子任务在同一个事务里建，按真实先后排
          createdAt: sql`clock_timestamp()`,
          lastActivityAt: sql`now()`,
        })
        .returning({ id: aiTasks.id });
      return row!.id;
    });
  } catch (e) {
    if (pgCode(e) === '23505') throw new ApiFailure(409, 'task.single_writer');
    throw e;
  }
  const session = await newSession(tx, who, {
    kind: 'task',
    // 和随后改代码的任务是同一张单，列表里要分得出来
    title: n.kind === 'acceptance' ? tr('ai.task.acceptance_title', { title: n.title }) : n.title,
    taskId,
    about: workItemId ? { workItemId } : undefined,
  });
  await tx.update(aiTasks).set({ sessionId: session.id }).where(eq(aiTasks.id, taskId));
  const brief: AiTaskBrief = {
    title: n.title,
    goal: n.goal,
    ...(n.node ? {} : await howOf(tx, parent ?? null)),
    work_item: t
      ? {
          id: t.id,
          no: ticketName(t),
          title: t.title,
          kind: t.kind,
          kind_name: kindName(t.kind),
        }
      : null,
    repro: t?.reproSteps.length ? t.reproSteps.map((s, i) => `${i + 1}. ${s}`).join('\n') : null,
    acceptance: n.acceptance,
    constraints: n.constraints,
    repos: rs.map((r) => ({
      id: r.id,
      path: r.path,
      clone_url: r.cloneUrl,
      default_branch: r.defaultBranch,
    })),
    paths: n.paths,
    ai_notes: n.aiNotes,
    leads: workItemId ? await leadsOf(tx, workItemId) : [],
    ...(await logsOf(tx, who.userId, t)),
    parent_task_id: parent?.id ?? null,
    ...(n.node && n.kind !== 'acceptance' ? { workflow_round: n.node.roundNo } : {}),
    ...(n.kind === 'acceptance' ? { writes_acceptance: true as const } : {}),
    ...((await planLocked(tx, taskId)) ? { plan_first: true as const } : {}),
    at: new Date().toISOString(),
  };
  await postAiInbox(tx, {
    sessionId: session.id,
    kind: 'message',
    clientMsgId: `task:${taskId}`,
    payload: { brief, ...(n.material ? { material_follows: true } : {}) },
  });
  if (n.material) {
    const { clientMsgId, ...payload } = n.material;
    await postAiInbox(tx, { sessionId: session.id, kind: 'material', clientMsgId, payload });
  }
  return { taskId, sessionId: session.id };
}

/** 会话里正在跑的回合停下；没在跑的什么都不做。以负责人的身份。停了答 true */
export async function stopTurn(
  tx: Tx,
  sessionId: string | null,
  clientMsgId: string,
): Promise<boolean> {
  const [v] = sessionId
    ? await tx
        .select({ view: aiSessionViews.view })
        .from(aiSessionViews)
        .where(eq(aiSessionViews.sessionId, sessionId))
    : [];
  const turn = (v?.view as AiSessionView | undefined)?.turn;
  if (!turn) return false;
  await postAiInbox(tx, {
    sessionId: sessionId!,
    kind: 'stop',
    clientMsgId,
    expectedTurnId: turn.id,
  });
  return true;
}

// ---------- 状态推算（D6） ----------

/** 推算要用的一份记录：任务行、会话投影、写入单位的租约和待办、电脑、判定 */
interface TaskFacts {
  sessionId: string;
  title: string | null;
  durableSessionId: string;
  task: typeof aiTasks.$inferSelect;
  view: AiSessionView | null;
  viewAt: Date | null;
  /** AI 现列的步骤：从会话记录里现取 */
  steps: StepNote[] | null;
  /** 先看计划，还没点头 */
  planFirst: boolean;
  /** 收件箱里有没人接的消息 */
  inboxQueued: boolean;
  /** 断了，正等着自己接上（§16.20.1 U11） */
  resuming: boolean;
  /** 等的是充值 */
  outOfCredit: boolean;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  envState: string | null;
  passed: boolean;
  ownerName: string;
  children: number;
}

/**
 * 自上而下取第一个符合的：已停止 / 出错 → 待审核 → 在问你 → 排队中 → 可能卡住 → 进行中。
 * 断了等着自己接上的（§16.20.1 U11）算排队中，等的是充值算没额度。一轮做完了、没在等活：AI 交回给人了，算「在问你」；有活还没人接（worker 没起来、电脑在排队）算排队中。
 */
export function taskState(f: TaskFacts, stuckMinutes: number, now: Date): AiTaskState {
  const st = f.task.status;
  if (st === 'cancelled' || st === 'failed' || st === 'done') return st;
  // worker 空闲时还占着会话、wake_at 不清，有没有活要看收件箱和已经交给 AI 还没读到的
  const idle = !f.view?.turn;
  const settled = idle && !f.inboxQueued && !f.view?.queued.length;
  const end = f.view?.last_end;
  if (settled && f.resuming) return f.outOfCredit ? 'no_credit' : 'queued';
  if (settled && end) return end.reason === 'stopped' ? 'stopped' : 'failed';
  if (f.passed) return 'review';
  if (settled || f.view?.turn?.state === 'waiting') return 'asking';
  const held = !!f.leaseOwner && !!f.leaseExpiresAt && f.leaseExpiresAt > now;
  if (f.envState === 'queued' || !held) return 'queued';
  const last = f.task.lastActivityAt;
  if (last && now.getTime() - last.getTime() > stuckMinutes * 60_000) return 'stuck';
  return 'running';
}

/** 「可能卡住」多久没有新活动算（空间的 AI 设置，默认 10 分钟） */
export async function stuckMinutes(tx: AnyTx): Promise<number> {
  const [r] = await tx.select({ limits: aiSettings.limits }).from(aiSettings);
  return r?.limits?.task_stuck_minutes ?? AI_LIMIT_DEFAULTS.task_stuck_minutes!;
}

async function factsOf(tx: AnyTx, where: SQL): Promise<TaskFacts[]> {
  const children = sql<number>`(select count(*)::int from ai_tasks c
    where c.parent_task_id = ${aiTasks.id} and c.deleted_at is null)`;
  // 当前提交判过通过：检查运行器写判定（AC6-2），在那之前一直是假
  const passed = sql<boolean>`exists (select 1 from gate_verdicts g
    where g.task_id = ${aiTasks.id} and g.commit_sha = ${aiTasks.headSha} and g.result = 'pass')`;
  const inboxQueued = sql<boolean>`exists (select 1 from ai_inbox i
    where i.session_id = ${aiSessions.id} and i.status = 'queued' and i.kind in ('message', 'steer', 'material'))`;
  const rows = await tx
    .select({
      sessionId: aiSessions.id,
      title: aiSessions.title,
      durableSessionId: aiSessions.durableSessionId,
      task: aiTasks,
      view: aiSessionViews.view,
      viewAt: aiSessionViews.updatedAt,
      steps: stepsSql(aiSessions.durableSessionId),
      planFirst: planLockedSql(aiTasks.id),
      inboxQueued,
      resuming: resumePending,
      outOfCredit: creditPending,
      leaseOwner: aiDurableSessions.leaseOwner,
      leaseExpiresAt: aiDurableSessions.leaseExpiresAt,
      envState: aiEnvironments.state,
      passed,
      ownerName: users.displayName,
      children,
    })
    .from(aiSessions)
    .innerJoin(aiTasks, eq(aiTasks.id, aiSessions.taskId))
    .innerJoin(aiDurableSessions, eq(aiDurableSessions.id, aiSessions.durableSessionId))
    .innerJoin(users, eq(users.id, aiTasks.ownerUserId))
    .leftJoin(aiSessionViews, eq(aiSessionViews.sessionId, aiSessions.id))
    .leftJoin(aiEnvironments, eq(aiEnvironments.id, aiTasks.envId))
    .where(and(where, isNull(aiTasks.deletedAt)));
  return rows.map((r) => ({ ...r, view: r.view as AiSessionView | null }));
}

/** 先看计划到哪了：还在写，写好了等人点头；不用看、点过头的为空 */
const planOf = (f: Pick<TaskFacts, 'planFirst' | 'task'>) =>
  !f.planFirst || f.task.status !== 'active'
    ? null
    : f.task.plan && !f.task.plan.agreed
      ? 'waiting'
      : 'writing';

async function summaryOf(
  tx: AnyTx,
  f: TaskFacts,
  stuck: number,
  now: Date,
): Promise<AiTaskSummary> {
  const state = taskState(f, stuck, now);
  return {
    id: f.task.id,
    state,
    steps: shownSteps(f.steps),
    plan: planOf(f),
    owner_name: f.ownerName,
    work_item_id: f.task.workItemId,
    parent_task_id: f.task.parentTaskId,
    children: f.children,
    started_at: f.task.createdAt.toISOString(),
    last_activity_at: f.task.lastActivityAt?.toISOString() ?? null,
    stopped_at: state === 'stopped' ? (f.viewAt?.toISOString() ?? null) : null,
    merged: f.task.mergeInto ? ((await taskMerged(tx, f.task))?.into ?? null) : null,
    merge_left: f.task.mergeLeft,
  };
}

/**
 * 这些会话里任务会话的任务卡（列表、会话头用）；不是任务会话的不在结果里。投影用调用方核对过确认卡的那份，
 * 和同一行上的回合状态一致
 */
export async function taskSummaries(
  tx: AnyTx,
  views: Map<string, AiSessionView | null>,
): Promise<Map<string, AiTaskSummary>> {
  if (!views.size) return new Map();
  const facts = await factsOf(tx, inArray(aiSessions.id, [...views.keys()]));
  if (!facts.length) return new Map();
  const stuck = await stuckMinutes(tx);
  const now = new Date();
  const out = new Map<string, AiTaskSummary>();
  for (const f of facts)
    out.set(
      f.sessionId,
      await summaryOf(tx, { ...f, view: views.get(f.sessionId) ?? null }, stuck, now),
    );
  return out;
}

/**
 * 正在做这些流程 AI 节点的任务（工单页、工单列表用，06 §16.2 D6）：在问人没有、到了哪一步、去哪个会话回答。
 * 只算还在做的；请求检查之后、停掉之后都不算。
 */
export async function roundTasks(
  tx: AnyTx,
  flowIds: string[],
): Promise<Map<string, RoundTaskView>> {
  if (!flowIds.length) return new Map();
  const facts = await factsOf(
    tx,
    and(inArray(aiTasks.workflowInstanceId, flowIds), eq(aiTasks.status, 'active'))!,
  );
  if (!facts.length) return new Map();
  const stuck = await stuckMinutes(tx);
  const now = new Date();
  const states = new Map(facts.map((f) => [f.sessionId, taskState(f, stuck, now)]));
  const asks = await openAsks(
    tx,
    facts.filter((f) => states.get(f.sessionId) === 'asking').map((f) => f.durableSessionId),
  );
  return new Map(
    facts.map((f) => [
      f.task.workflowInstanceId!,
      {
        session_id: f.sessionId,
        state: states.get(f.sessionId)!,
        steps: shownSteps(f.steps),
        plan: planOf(f),
        asked: asks.get(f.durableSessionId) ?? null,
      },
    ]),
  );
}

/**
 * 这些任务现在怎么样，给回报用（opened-item-service.ts）。回合刚停、进程还没把会话还回去的那一小会儿，看不出是停下了
 * 还是马上自己接着做（ai-task-resume.ts），先算还在做；确认卡已经点过的也不算还在等。
 */
export async function tasksNow(tx: AnyTx, where: SQL) {
  const facts = await factsOf(tx, where);
  if (!facts.length) return [];
  const views = await settled(
    tx,
    facts.map((f) => f.view),
  );
  const stuck = await stuckMinutes(tx);
  const now = new Date();
  const rows = facts.map((f, i) => {
    const view = views[i] ?? null;
    const state = taskState({ ...f, view }, stuck, now);
    const held = !!f.leaseOwner && !!f.leaseExpiresAt && f.leaseExpiresAt > now;
    const leaving = held && f.task.status === 'active' && !view?.turn && state !== 'review';
    return {
      task: f.task,
      sessionId: f.sessionId,
      durableSessionId: f.durableSessionId,
      title: f.title ?? '',
      plan: planOf(f),
      steps: shownSteps(f.steps),
      /** 有一张卡在等人点 */
      card: view?.turn?.state === 'waiting',
      /** 正在跑的是哪个回合；停下只停它 */
      turn: view?.turn?.id ?? null,
      /** 最近一次有动静 */
      at: f.viewAt ?? f.task.createdAt,
      state: leaving ? ('running' as const) : state,
    };
  });
  const asks = await openAsks(
    tx,
    rows.flatMap((x) => (x.state === 'asking' ? [x.durableSessionId] : [])),
  );
  /** 停下来问的那句；话说完了、没留问题的是空的 */
  return rows.map((x) => ({ ...x, asked: asks.get(x.durableSessionId) ?? null }));
}
export type TaskNow = Awaited<ReturnType<typeof tasksNow>>[number];

/** 卡住了，自己接着做不了 */
const STUCK: readonly AiTaskState[] = ['stuck', 'failed', 'no_credit'];
/**
 * 这一件真的停在人这里：等点卡、问了一句、计划等点头，或者卡住了。子任务做完就闲着，不算在问（docs/10 §17.16
 * 第 22 条）
 */
export const needsPerson = (x: TaskNow): 'asking' | 'stuck' | null =>
  x.task.status !== 'active'
    ? null
    : STUCK.includes(x.state)
      ? 'stuck'
      : x.state === 'asking' && (x.card || x.asked || x.plan === 'waiting')
        ? 'asking'
        : null;

/** 这些任务拆出来的里面，每个任务先停下来等人的那一件；没有的不在结果里 */
export async function waitingChildren(
  tx: AnyTx,
  taskIds: string[],
): Promise<Map<string, WaitingChild>> {
  return firstWaiting(await childrenNow(tx, taskIds));
}

/** 这些任务拆出来的、还没结束的 */
export async function childrenNow(tx: AnyTx, taskIds: string[]): Promise<TaskNow[]> {
  if (!taskIds.length) return [];
  return tasksNow(tx, and(inArray(aiTasks.parentTaskId, taskIds), eq(aiTasks.status, 'active'))!);
}

export type WaitingChild = TaskNow & { needs: 'asking' | 'stuck' };
/** 每个任务先停下来等人的那一件子任务，按拆出它的任务分 */
export function firstWaiting(kids: TaskNow[]): Map<string, WaitingChild> {
  const out = new Map<string, WaitingChild>();
  for (const k of [...kids].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const needs = needsPerson(k);
    const was = out.get(k.task.parentTaskId!);
    // 在问的排在卡住的前面：答一句就能接着做
    if (needs && (!was || (was.needs === 'stuck' && needs === 'asking')))
      out.set(k.task.parentTaskId!, { ...k, needs });
  }
  return out;
}

/** 路径的第一段是仓库（电脑上每个仓库检出在工作目录下自己的目录里） */
const repoOf = (path: string) => {
  const p = path.replace(/^\.?\//, '');
  const at = p.indexOf('/');
  return at < 0 ? '' : p.slice(0, at);
};

/** 任务详情右栏：来源、代码改动、验收检查、这个任务的电脑、子任务 */
export async function readAiTask(db: Db, who: Who, sessionId: string): Promise<AiTaskDetail> {
  return readInWorkspace(db, who, async (r) => {
    const [raw] = await factsOf(r.orm, eq(aiSessions.id, sessionId));
    if (!raw) throw new NotFoundError();
    // 和会话头上的回合状态一样，以确认卡表为准
    const [view = null] = await settled(r.orm, [raw.view]);
    const f = { ...raw, view };
    const stuck = await stuckMinutes(r.orm);
    const now = new Date();
    const byRepo = new Map<string, AiTaskRepoChange>();
    const files = await taskFileChanges(r.orm, f.durableSessionId);
    for (const c of files) {
      const repo = repoOf(c.path);
      const x = byRepo.get(repo) ?? { repo, files: 0, added: 0, removed: 0 };
      x.files += 1;
      x.added += c.added;
      x.removed += c.removed;
      byRepo.set(repo, x);
    }
    const [env] = f.task.envId
      ? await r.orm.select().from(aiEnvironments).where(eq(aiEnvironments.id, f.task.envId))
      : [];
    const result = await taskResult(r.orm, f.task, files);
    const kids = await factsOf(r.orm, eq(aiTasks.parentTaskId, f.task.id));
    return {
      task: await summaryOf(r.orm, f, stuck, now),
      brief: await taskBriefOf(r.orm, f.durableSessionId),
      plan: f.task.plan,
      changes: [...byRepo.values()],
      checks_run: !!result,
      result,
      computer: env ? computerSummary(env) : null,
      subtasks: kids
        .sort((a, b) => a.task.createdAt.getTime() - b.task.createdAt.getTime())
        .map((k) => ({
          session_id: k.sessionId,
          title: k.title,
          state: taskState(k, stuck, now),
        })),
    };
  });
}

/** 以前和别的单合在一起，后来分开的：那边改了什么（§16.22 第 22 条）；只写同一个项目里的，读这张单的人都看得到 */
async function splitLead(tx: Tx, r: RequestRow, ticketId: string): Promise<string[]> {
  if (!r.same?.split_from) return [];
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId));
  const [from] = await tx.select().from(tickets).where(eq(tickets.id, r.same.split_from));
  if (!t || from?.projectId !== t.projectId) return [];
  const [round] = await tx
    .select({ card: rounds.deliveryPayload })
    .from(rounds)
    .where(and(eq(rounds.ticketId, from.id), isNotNull(rounds.deliveryPayload)))
    .orderBy(desc(rounds.roundNo))
    .limit(1);
  const card = round?.card as DeliveryCard | null | undefined;
  return [
    tr(card ? 'same.split_lead_changed' : 'same.split_lead', {
      no: ticketName(from),
      change: card?.summary ?? '',
      files: (card?.repos ?? [])
        .flatMap((x) => x.files)
        .slice(0, 10)
        .join(', '),
    }),
  ];
}

/** 可能是同一个的那几张（§16.22 第 24 条）：看看它们改了什么 */
async function maybeLeads(tx: Tx, r: RequestRow): Promise<string[]> {
  const maybe = r.same?.maybe ?? [];
  if (!maybe.length || !(await joinsSame(tx))) return [];
  const rows = await tx
    .select()
    .from(tickets)
    .where(
      and(
        inArray(
          tickets.id,
          maybe.map((m) => m.ticket_id),
        ),
        ne(tickets.status, 'done'),
        isNull(tickets.deletedAt),
      ),
    );
  return maybe.flatMap((m) => {
    const o = rows.find((x) => x.id === m.ticket_id);
    return o ? [tr('same.maybe_lead', { no: ticketName(o), title: o.title, why: m.why })] : [];
  });
}

/** 找代码时看到的（docs/06 §16.20.1 第 35 条），写进这张单的任务单；修的时候可以推翻 */
async function leadsOf(tx: Tx, ticketId: string): Promise<string[]> {
  const r = await primaryOf(tx, ticketId);
  return [
    ...(r?.leads?.evidence ?? []).flatMap((e) =>
      e.kind === 'code' ? [`${e.repo} ${e.path}:${e.line}: ${e.text}`] : [],
    ),
    ...(r?.leads?.clues ?? []),
    ...(r ? await splitLead(tx, r, ticketId) : []),
    ...(r ? await maybeLeads(tx, r) : []),
  ];
}

/** 这个任务在当前这一轮里推过代码没有（Git 代理记的，不信 AI 说的） */
export async function pushedThisRound(tx: Tx, t: typeof aiTasks.$inferSelect): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    select 1 from git_pushes g where g.task_id = ${t.id} and g.outcome = 'pushed'
      and g.created_at >= coalesce((select r.created_at from rounds r
        where r.flow_instance_id = ${t.workflowInstanceId}), '-infinity') limit 1`);
  return rows.length > 0;
}

/** 一个任务叫什么；看不到、没有的说没有这个任务 */
export async function taskTitle(tx: Tx, taskId: string): Promise<string> {
  const [x] = await tx
    .select({ title: aiSessions.title })
    .from(aiSessions)
    .where(eq(aiSessions.taskId, taskId))
    .limit(1);
  if (!x) throw new ApiFailure(404, 'task.not_found');
  return x.title ?? '';
}
