// 任务一轮做完的结果卡（06 §16.12 第 7～9 步，定稿图 PC-AI同事-结果卡）：检查运行器的判定和证据在上，AI 的说明在下，
// 每句按它引用的检查项对到这次判定的证据上，对不上的标「未核实」。判定和证据只读，只有检查运行器写。
import {
  CLAIM_CITE_KINDS,
  deliveryStepKey,
  DEFAULT_RISK_RULES,
  type AcceptanceCheckRunStatus,
  type AcceptanceCheckRuns,
  type AcceptanceCheckView,
  type AiClaim,
  type AiEvidence,
  type AiFileChange,
  type AiTaskResult,
  type DeliveryCard,
  type RiskRules,
  type SecondReview,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { Db, Orm, Tx } from '../db/client.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import type { Who } from './ai-colleague-service.ts';
import {
  acceptanceChecks,
  aiTasks,
  evidenceItems,
  flowInstances,
  gateVerdicts,
  nodeRuns,
  projects,
  reviews,
  rounds,
  ticketAssignees,
  tickets,
  users,
  verifyRuns,
} from '../db/schema/index.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { planStages, roundStages } from './delivery-stages.ts';
import { workspaceRiskRules } from './scoped-config-service.ts';
import { ranPassed } from './check-runner.ts';

type AnyTx = Tx | Orm;
type Claim = AiTaskResult['claims'][number];

/**
 * 核对 AI 的说明：引用的检查项要在这次判定的证据里有、而且结果对得上，否则标未核实——没引用（no_cite）、
 * 这次提交没有这项检查（not_this_commit）、引用的检查没过（conflict，界面上划掉标红）。
 */
export function checkClaims(claims: AiClaim[], evidence: AiEvidence[]): Claim[] {
  return claims.map((c) => {
    if (!c.cites.length) return { text: c.text, evidence: [], unverified: 'no_cite' };
    const hit = c.cites.map((k) => evidence.filter((e) => CLAIM_CITE_KINDS[k].includes(e.kind)));
    const nos = [...new Set(hit.flat().map((e) => e.no))].sort((a, b) => a - b);
    if (hit.some((h) => !h.length))
      return { text: c.text, evidence: nos, unverified: 'not_this_commit' };
    if (hit.flat().some((e) => !e.ok))
      return { text: c.text, evidence: nos, unverified: 'conflict' };
    return { text: c.text, evidence: nos, unverified: null };
  });
}

/** 证据的排法：改之前、改之后、撤掉改动、原有测试、类型、构建，其余在后；同一项按仓库 */
const ORDER = [
  'base-accept',
  'base-repro',
  'browser-base',
  'head-accept',
  'head-repro',
  'browser-head',
  'reverse-accept',
  'reverse-repro',
  'head-tests',
  'head-typecheck',
  'head-build',
];
const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);

/** 审核通过前要不要有人确认验收检查（§16.12 第 2 步）：L1 及以上要；L0 看风险规则 */
export async function needsAcceptanceConfirm(
  tx: AnyTx,
  projectId: string,
  level: string,
): Promise<boolean> {
  if (level !== 'L0') return true;
  const [p] = await tx
    .select({ rules: projects.riskRules })
    .from(projects)
    .where(eq(projects.id, projectId));
  return !!{
    ...DEFAULT_RISK_RULES,
    ...((p?.rules ?? {}) as RiskRules),
    ...(await workspaceRiskRules(tx as Tx)),
  }.l0_acceptance_confirm;
}

/** 一轮改代码任务最近一次判定：审核和结果卡都看它 */
export async function latestVerdict(tx: AnyTx, taskId: string) {
  const [v] = await tx
    .select()
    .from(gateVerdicts)
    .where(eq(gateVerdicts.taskId, taskId))
    .orderBy(desc(gateVerdicts.createdAt))
    .limit(1);
  return v ?? null;
}

/** 这一轮的改代码任务（工作流 AI 步开的） */
export async function roundTask(tx: AnyTx, flowInstanceId: string) {
  const [t] = await tx
    .select()
    .from(aiTasks)
    .where(and(eq(aiTasks.workflowInstanceId, flowInstanceId), eq(aiTasks.kind, 'code')))
    .orderBy(desc(aiTasks.createdAt))
    .limit(1);
  return t ?? null;
}

/** 工作项上的验收检查（盲写或人写）：同一张单最近写的那份 */
export async function acceptanceOfItem(tx: AnyTx, workItemId: string) {
  const [a] = await tx
    .select()
    .from(acceptanceChecks)
    .where(and(eq(acceptanceChecks.workItemId, workItemId), isNull(acceptanceChecks.deletedAt)))
    .orderBy(desc(acceptanceChecks.createdAt))
    .limit(1);
  return a ?? null;
}

function acceptCheckStatus(
  evidence: ReadonlyArray<{ kind: string | null; ok: boolean | null }>,
  kind: string,
): AcceptanceCheckRunStatus {
  const hits = evidence.filter((e) => e.kind === kind);
  if (!hits.length) return 'skipped';
  // 给人看的是这次实际跑的结果：改前、撤掉改动后「失败」才说明修复有效（06 §17.1 第 2 条）
  return hits.every((e) => ranPassed(kind, !!e.ok)) ? 'passed' : 'failed';
}

/** 改前 / 改后 / 撤掉改动再跑三次验收检查的结果（06 §17.1 第 2 条） */
export function acceptanceCheckRuns(
  evidence: ReadonlyArray<{ kind: string | null; ok: boolean | null }>,
): AcceptanceCheckRuns {
  return {
    before: acceptCheckStatus(evidence, 'base-accept'),
    after: acceptCheckStatus(evidence, 'head-accept'),
    reversed: acceptCheckStatus(evidence, 'reverse-accept'),
  };
}

async function buildAcceptanceView(
  tx: AnyTx,
  projectId: string,
  a: typeof acceptanceChecks.$inferSelect,
  level: string,
  evidence: ReadonlyArray<{ kind: string | null; ok: boolean | null }>,
  confirmerName: string | null,
): Promise<AcceptanceCheckView> {
  return {
    id: a.id,
    kind: a.kind as AcceptanceCheckView['kind'],
    author_kind: a.authorKind as AcceptanceCheckView['author_kind'],
    expected: a.expectedOutcome,
    tests: a.tests,
    checks: acceptanceCheckRuns(evidence),
    confirmed_by: confirmerName,
    confirmed_at: a.confirmedAt?.toISOString() ?? null,
    need_confirm: await needsAcceptanceConfirm(tx, projectId, level),
    version: a.version,
  };
}

/**
 * 工单各轮对应的验收检查（06 §17.1 第 2 条）：和结果卡共用 AcceptanceCheckView 与判定口径。
 * 返回 flowInstanceId -> AcceptanceCheckView。
 */
export async function roundAcceptances(
  tx: AnyTx,
  ticketId: string,
  projectId: string,
  flowIds: string[],
): Promise<Map<string, AcceptanceCheckView>> {
  const out = new Map<string, AcceptanceCheckView>();
  if (!flowIds.length) return out;
  const a = await acceptanceOfItem(tx, ticketId);
  if (!a) return out;
  const tasks = await tx
    .select({
      id: aiTasks.id,
      flowId: aiTasks.workflowInstanceId,
      workItemId: aiTasks.workItemId,
    })
    .from(aiTasks)
    .where(and(inArray(aiTasks.workflowInstanceId, flowIds), eq(aiTasks.kind, 'code')))
    .orderBy(desc(aiTasks.createdAt));
  // 同一流程实例只取最新一条改代码任务（和 roundTask 一致）
  const taskByFlow = new Map<string, { id: string; workItemId: string | null }>();
  for (const t of tasks)
    if (t.flowId && !taskByFlow.has(t.flowId))
      taskByFlow.set(t.flowId, { id: t.id, workItemId: t.workItemId });
  const taskIds = [...taskByFlow.values()].map((t) => t.id);
  if (!taskIds.length) return out;
  const verdicts = await tx
    .select()
    .from(gateVerdicts)
    .where(inArray(gateVerdicts.taskId, taskIds))
    .orderBy(desc(gateVerdicts.createdAt));
  const verdictByTask = new Map<string, typeof gateVerdicts.$inferSelect>();
  for (const v of verdicts) if (!verdictByTask.has(v.taskId)) verdictByTask.set(v.taskId, v);
  const allEvidenceIds = [
    ...new Set([...verdictByTask.values()].flatMap((v) => (v.evidenceIds ?? []) as string[])),
  ];
  const evRows = allEvidenceIds.length
    ? await tx
        .select({ id: evidenceItems.id, kind: evidenceItems.kind, ok: evidenceItems.ok })
        .from(evidenceItems)
        .where(inArray(evidenceItems.id, allEvidenceIds))
    : [];
  const evById = new Map(evRows.map((e) => [e.id, e]));
  const [confirmer] = a.confirmedBy
    ? await tx.select({ name: users.displayName }).from(users).where(eq(users.id, a.confirmedBy))
    : [];
  const confirmerName = confirmer?.name ?? null;
  for (const [flowId, task] of taskByFlow) {
    if (!task.workItemId) continue;
    const v = verdictByTask.get(task.id);
    if (!v) continue;
    const ev = ((v.evidenceIds ?? []) as string[])
      .map((eid) => evById.get(eid))
      .filter((x): x is { id: string; kind: string; ok: boolean } => !!x);
    out.set(flowId, await buildAcceptanceView(tx, projectId, a, v.level, ev, confirmerName));
  }
  return out;
}

/** 这一轮的交付流程；还没开始交付时没有 */
async function deliveryOf(tx: AnyTx, roundId: string) {
  const [flow] = await tx
    .select({ id: flowInstances.id, status: flowInstances.status, plan: flowInstances.plan })
    .from(flowInstances)
    .where(and(eq(flowInstances.roundId, roundId), eq(flowInstances.kind, 'delivery')))
    .orderBy(desc(flowInstances.createdAt))
    .limit(1);
  return flow && { ...flow, plan: flow.plan as Plan };
}

/** 审核通过以后走到哪：交付流程正在跑的那一步 */
async function deliveryStage(
  tx: AnyTx,
  flow: Awaited<ReturnType<typeof deliveryOf>>,
): Promise<AiTaskResult['stage']> {
  if (!flow) return 'merge';
  if (flow.status === 'done') return 'fixed';
  const [run] = await tx
    .select({ key: nodeRuns.nodeKey })
    .from(nodeRuns)
    .where(
      and(
        eq(nodeRuns.flowInstanceId, flow.id),
        inArray(nodeRuns.status, ['running', 'waiting_human', 'pending', 'failed']),
      ),
    )
    .orderBy(desc(nodeRuns.createdAt))
    .limit(1);
  const nodes = flow.plan.nodes;
  const at = nodes.findIndex((n) => n.key === run?.key);
  if (at < 0) return 'merge';
  const kind = nodes[at]!.node_kind;
  // 没有测试段：合完主分支，后面的都是发正式
  if (!planStages(flow.plan).test)
    return at > nodes.findLastIndex((n) => n.node_kind === 'cr_merge') ? 'release' : 'merge';
  // 测试段走完（复测过了，或流程里不复测）：改动算修好，后面的合主分支、发正式在工单的「发布」里看
  const tested = nodes.findLastIndex((n) => /^(test_|retest$)/.test(deliveryStepKey(n.key)));
  if (at > tested) return 'fixed';
  if (kind === 'cr_merge') return 'merge';
  // 发完测试以后的人工节点就是复测
  const released = nodes.slice(0, at).some((n) => n.node_kind === 'release_deploy');
  return kind === 'release_deploy' ? 'release' : released ? 'retest' : 'merge';
}

/** 结果卡：任务最近一次判定，连同证据、核对过的说明、改了哪些文件、验收检查、走到哪 */
export async function taskResult(
  tx: AnyTx,
  task: typeof aiTasks.$inferSelect,
  files: AiFileChange[],
): Promise<AiTaskResult | null> {
  const v = await latestVerdict(tx, task.id);
  if (!v || !task.workflowInstanceId) return null;
  const [round] = await tx
    .select()
    .from(rounds)
    .where(eq(rounds.flowInstanceId, task.workflowInstanceId));
  if (!round) return null;
  const [ticket] = await tx
    .select({ id: tickets.id, status: tickets.status, projectId: tickets.projectId })
    .from(tickets)
    .where(and(eq(tickets.id, round.ticketId), isNull(tickets.deletedAt)));
  if (!ticket) return null;
  const ids = (v.evidenceIds ?? []) as string[];
  const rows = ids.length
    ? await tx.select().from(evidenceItems).where(inArray(evidenceItems.id, ids))
    : [];
  const evidence: AiEvidence[] = rows
    .sort(
      (a, b) =>
        rank(a.kind ?? '') - rank(b.kind ?? '') || (a.repo ?? '').localeCompare(b.repo ?? ''),
    )
    .map((e, i) => ({
      no: i + 1,
      id: e.id,
      kind: e.kind ?? '',
      repo: e.repo ?? '',
      ok: !!e.ok,
      commit_sha: e.commitSha,
      command: e.command,
      exit_code: e.exitCode,
      log_ref: e.logRef,
      producer: e.producer,
      at: e.createdAt.toISOString(),
    }));
  const card = (round.deliveryPayload ?? null) as DeliveryCard | null;
  const a = task.workItemId ? await acceptanceOfItem(tx, task.workItemId) : null;
  const guarded = new Set([...(card?.touched_tests ?? []), ...(a?.tests ?? [])]);
  const [confirmer] = a?.confirmedBy
    ? await tx.select({ name: users.displayName }).from(users).where(eq(users.id, a.confirmedBy))
    : [];
  const [review] = await tx
    .select({ result: reviews.result })
    .from(reviews)
    .where(eq(reviews.roundId, round.id));
  const [check] = await tx
    .select({ second: verifyRuns.secondReview })
    .from(verifyRuns)
    .where(eq(verifyRuns.roundId, round.id))
    .orderBy(desc(verifyRuns.createdAt))
    .limit(1);
  const second = (check?.second ?? null) as SecondReview | null;
  const flow = await deliveryOf(tx, round.id);
  const stage: AiTaskResult['stage'] =
    review?.result === 'rejected'
      ? 'rejected'
      : ticket.status === 'done'
        ? 'fixed'
        : ticket.status === 'approved'
          ? await deliveryStage(tx, flow)
          : 'review';
  return {
    verdict_id: v.id,
    result: v.result as AiTaskResult['result'],
    level: v.level as AiTaskResult['level'],
    reasons: (v.reasons ?? []) as string[],
    commit: v.commitSha,
    checked_at: v.createdAt.toISOString(),
    round_no: round.roundNo,
    ticket_id: ticket.id,
    evidence,
    claims: checkClaims(card?.claims ?? [], evidence),
    files: files.map((f) => ({ ...f, protected: guarded.has(f.path) })),
    second_review: second?.status === 'done' ? (second.findings[0]?.doubt ?? null) : null,
    stage,
    stages: flow ? planStages(flow.plan) : await roundStages(tx, ticket.id, round.roundNo),
    acceptance: a
      ? await buildAcceptanceView(
          tx,
          ticket.projectId,
          a,
          v.level,
          evidence,
          confirmer?.name ?? null,
        )
      : null,
  };
}

/**
 * 人确认验收检查（§16.12 第 2 步）：单子的处理人看过检查的内容和期望结果，按版本确认；确认过的不再改。审核 L1 及以上
 * 一轮时要先有这一步（ticket-service reviewIn）。
 */
export async function confirmAcceptance(
  db: Db,
  who: Who,
  id: string,
  version: number,
): Promise<void> {
  await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const [a] = await tx
      .select()
      .from(acceptanceChecks)
      .where(eq(acceptanceChecks.id, id))
      .for('update');
    if (!a) throw new ApiFailure(404, 'acceptance.not_found');
    const [mine] = await tx
      .select({ id: ticketAssignees.id })
      .from(ticketAssignees)
      .where(
        and(eq(ticketAssignees.ticketId, a.workItemId), eq(ticketAssignees.userId, who.userId)),
      );
    if (!mine) throw new ApiFailure(403, 'acceptance.not_assignee');
    if (a.version !== version) throw new ApiFailure(409, 'acceptance.stale');
    if (a.confirmedBy) return;
    await tx
      .update(acceptanceChecks)
      .set({ confirmedBy: who.userId, confirmedAt: new Date() })
      .where(eq(acceptanceChecks.id, id));
  });
}
