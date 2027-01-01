// Tickets and their first delivery round (docs/06 §2.5, §3.1, §3.2, §5.7; 05 step 3).
//   create: M-<seq> number, the creator as assignee, round 1 compiled from the built-in template
//           "standard frontend bug fix" (prepare → AI fix → host replay → human review), dispatched
//   after the replay passed: a round_deliver work item; cc-sys checks the facts outside any
//           transaction (each fix/ branch head on the platform must be the commit the host made), then
//           records the delivery card, risk level and digest, moves the ticket to review and notifies
//   a failed node: the round needs help, with the reason
//   a step asked (P11c, 06 §5.6): the question is recorded and the round waits like needs-help;
//           an assignee's answer sends the flow back to that step, which reads the answer
//   review (P5): an assignee approves the latest delivery, or sends it back — which records the
//           review and starts the next round on the same fix/ branch, the comment handed to the bot
import { assertUnsure, settleStep } from './plugin-waits.ts';
import crypto from 'node:crypto';
import {
  ROUND_ACTIVE,
  type CompleteTicketRequest,
  type RetryRoundRequest,
  AI_TASK_AI_STEPS,
  DEFAULT_RISK_RULES,
  SEND_TO_PC,
  evidenceName,
  RECORDING_NAMES,
  STEP_LOG_NAME,
  type DeliveryCard,
  type DiagnosisFacts,
  type FailedCheck,
  type DeliveryRepoFacts,
  type ExternalPerson,
  type IntakeItem,
  type IntakeSnapshot,
  deliveryRejected,
  deliveryStepKey,
  helpReasonText,
  missingOf,
  isCodeReview,
  type NoPage,
  type PageUnproven,
  type ProjectFixerList,
  type ReproEnv,
  type RestartChoices,
  type ReopenRoundRequest,
  type ReviewRequest,
  type TaskDelivery,
  type TicketAttachment,
  type TicketFile,
  type TicketKind,
  type TicketListQuery,
  type RiskLevel,
  type RatchetTest,
  type RiskRules,
  type RoundExecutor,
  type RoundQueueReason,
  type TicketDetail,
  workflowChain,
  type WorkflowGraph,
  type UsedSkill,
  type SkillsSnapshot,
  isAiTaskNode,
  maskSecrets,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  LeaseLostError,
  SNAPSHOT_READ,
  withLeaseTx,
  type ActorCtx,
  type Db,
  type Lease,
  type Tx,
  withAllProjects,
} from '../db/client.ts';
import type { LoginClient } from '../db/events.ts';
import {
  acceptanceChecks,
  connectors,
  envAccounts,
  environments,
  evidences,
  flowInstances,
  identityIssues,
  mergeRequests,
  nodeRuns,
  platformConfirms,
  projects,
  repos,
  releaseTasks,
  type requestFiles,
  reviews,
  roundRepoSlices,
  rounds,
  ticketAssignees,
  tickets,
  users,
  verifyRuns,
  workspaceMembers,
} from '../db/schema/index.ts';
import { insertRow, redact, updateRow } from '../db/write.ts';
import { retryAt, type Plan } from '../orchestrator/advance.ts';
import { pgOrchestrator } from '../orchestrator/flow.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { botAccounts } from './env-account-service.ts';
import { retireMergeRequests } from './merge-cleanup.ts';
import { guessedPlaces } from '../repo/find-code-repo.ts';
import { pushedThroughProxy } from '../repo/git-push-repo.ts';
import { lessonTeachers } from '../repo/lessons-repo.ts';
import { flowsOutOfCredit } from './ai-task-resume.ts';
import { roundTasks } from './ai-task-service.ts';
import { nextTicketNo, phaseSql, phasesOf, ticketsRolledBack } from '../repo/ticket-repo.ts';
import {
  mergedInto,
  peopleIn,
  reportsOf,
  reportsOfTickets,
  ticketsJoinedBy,
  type RequestRow,
} from '../repo/request-repo.ts';
import { peopleOf } from './intake-service.ts';
import { publish } from './changes.ts';
import { ticketWork } from './later-actions.ts';
import { onTicket } from './module-records.ts';
import { emitEvent, reposOf } from './plugin-event-service.ts';
import { aiStepConfig, autoRetryLimit } from './ai-settings-service.ts';
import { routeStepConfig } from './engine-route-service.ts';
import { freezeApprovedRound, freezeEvalCase } from './eval-case-service.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf, projectMembersWith } from './iam-service.ts';
import { notify, settleTicketNotices } from './notify-service.ts';
import { fieldFilters } from './source-field-service.ts';
import {
  itemFieldFilters,
  itemFieldsText,
  listedFields,
  shownFields,
  whyNotChange,
} from './item-field-service.ts';
import { sourceFieldsOf } from './source-fields.ts';
import { sourceRecallOf } from './source-recall-service.ts';
import { noteCorrection } from './learning-service.ts';
import { roundLessons } from './lesson-service.ts';
import { roundSkills } from './skill-service.ts';
import type { ConnectorRegistry } from './plugins.ts';
import { alsoSaid, filesText, ticketFiles } from './ticket-material.ts';
import { noteSamePlace } from './same-change.ts';
import { connectorManifests } from './workspace-connectors.ts';
import { opened, projectRepoSpecs, type SourceSettings } from './source-service.ts';
import { compileRound, restartChoices, roundConditions } from './workflow-compile.ts';
import { finishedRuns, reopenFacts } from './round-reopen.ts';
import {
  queueSecondReview,
  secondReviewView,
  type SecondReviewSettings,
} from './second-review-service.ts';
import type { Attestation } from './runner-service.ts';
import { currentStages, planStages } from './delivery-stages.ts';
import { afterApprove, startApproved } from './delivery-service.ts';
import { releaseAsksOf } from './release-list-service.ts';
import { currentWorkflow, graphOfVersion } from './workflow-service.ts';
import { workspaceRiskRules } from './scoped-config-service.ts';
import { attachmentsFor } from './evidence-service.ts';
import { policyVersion, recordVerdict, type CheckRun } from './check-runner.ts';
import {
  acceptanceOfItem,
  latestVerdict,
  needsAcceptanceConfirm,
  roundAcceptances,
  roundTask,
} from './ai-result.ts';
import { findOwner } from './auto-owner.ts';
import { askReporterTx, closeInfoRequestsTx } from './info-request-service.ts';
import {
  tellDropped,
  tellUsable,
  tellRoundDelivered,
  tellRoundStopped,
  type NoticeTicket,
} from './round-notice.ts';
import { activeFallbackOwner, canSeeProject } from './ticket-owner.ts';
import {
  enqueueTriageTx,
  loadTeamAgentSettings,
  queueTriageWaitTimeoutTx,
  suggestAssigneesRepo,
} from '../repo/triage-repo.ts';
import {
  infoRequests,
  triageDecisions,
  triageResults,
  type StoredTriageSuggestion,
} from '../db/schema/index.ts';
import { pageFields, pagesNow } from './item-page-service.ts';
import { holdKinds, kindLives, kindToMake, mayEdit } from './item-kind-service.ts';
import { grants, RELEASE_UNFINISHED, type ItemFieldValues } from '@cloudcraft/core-protocol';

export const ROUND_DELIVER = 'round_deliver';
export const deliverKey = (roundId: string) => `round_deliver:${roundId}`;
export const STANDARD_FRONTEND_BUGFIX = 'standard_frontend_bugfix';

/** What the AI node reads: the report, and from round 2 on the review it answers (untrusted text). */
interface Material {
  title: string;
  body: string;
  review?: {
    round_no: number;
    comment: string;
    category: string | null;
    location: ReviewRequest['location'] | null;
  };
  /** main_conflict (06 §6.5): the branch each repo (by name) merges in first, resolving conflicts */
  merge?: Record<string, string>;
}

/** 编号在建单时定下，以后不变；还没有编号的是空的 */
export const ticketNo = (t: { no: string | null }) => t.no ?? '';
export const ticketSummary = (t: typeof tickets.$inferSelect) => ({
  id: t.id,
  no: ticketNo(t),
  title: t.title,
  status: t.status,
  close_reason: t.closeReason,
  priority: t.priority,
  kind: t.kind,
  labels: [...(t.labels ?? [])],
  current_round: t.currentRound,
});
/** Who works on a round: what a person took over is theirs. */
export const executorOf = (r: { executorType: string } | null | undefined): RoundExecutor =>
  r?.executorType === 'human' ? 'human' : 'bot';
const sourceOf = (t: typeof tickets.$inferSelect) =>
  t.connectorId
    ? { connector_id: t.connectorId, external_key: t.externalKey, url: t.sourceUrl }
    : null;

/** The rules a round's AI steps loaded, by name (06 §5.9). */
const skillNames = (s: SkillsSnapshot | null | undefined) => [
  ...new Set(
    Object.values(s ?? {})
      .flat()
      .filter((e) => e.loaded)
      .map((e) => e.name),
  ),
];

/** Tickets with an open identity issue (06 §4.4): collected without every fixer found. */
async function missingFixers(tx: Tx, ticketId?: string) {
  const rows = await tx
    .selectDistinct({ id: identityIssues.ticketId })
    .from(identityIssues)
    .where(
      and(
        eq(identityIssues.status, 'open'),
        isNull(identityIssues.deletedAt),
        // somebody has it: only a ticket nobody was found for says so (01 §10.22)
        sql`not exists (select 1 from ticket_assignees a
          where a.ticket_id = ${identityIssues.ticketId} and a.deleted_at is null)`,
        ticketId ? eq(identityIssues.ticketId, ticketId) : undefined,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** The report as the AI node reads it: body, the repro steps the person listed, the names of its files. */
export function reportOf(t: { body: string; reproSteps: string[]; attachments: TicketFile[] }) {
  const steps = t.reproSteps.map((x, i) => `${i + 1}. ${x}`).join('\n');
  return [t.body, steps && `${tr('ticket.repro_steps')}\n${steps}`, filesText(t.attachments)]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Where a round of the ticket starting now reproduces the problem: the environment the ticket asks for
 * (06 §4.3, §17.1 第 17 条), else the project's first test one; none when its maker chose none.
 */
async function reproductionOf(tx: Tx, ticket: typeof tickets.$inferSelect) {
  const envs = await tx
    .select()
    .from(environments)
    .where(and(eq(environments.projectId, ticket.projectId), isNull(environments.deletedAt)))
    .orderBy(asc(environments.sortOrder));
  const asked = ticket.reproEnvCode;
  const picked = asked ? envs.find((e) => e.envCode === asked) : undefined;
  const env = ticket.reproWithoutEnv
    ? undefined
    : (picked ?? envs.find((e) => e.envTier === 'test_gate'));
  const reproEnv: ReproEnv = {
    name: env?.name ?? null,
    url: env?.entryUrl ?? null,
    tier: env?.envTier ?? null,
    missing: asked && !picked ? await environmentName(tx, ticket.projectId, asked) : null,
  };
  return { env, reproEnv };
}

/** What a removed environment was called; its code when it never was one of the project's. */
async function environmentName(tx: Tx, projectId: string, code: string) {
  const [e] = await tx
    .select({ name: environments.name })
    .from(environments)
    .where(and(eq(environments.projectId, projectId), eq(environments.envCode, code)))
    .orderBy(desc(environments.createdAt))
    .limit(1);
  return e?.name ?? code;
}

/**
 * Round <roundNo> of a ticket, dispatched at once: its plan compiled from the project's current
 * workflow version with the project's repos and test environment of this moment (06 §3.1, §5.9: a
 * new round binds the newest version and keeps it, delivery included), on the ticket's fix/ branch
 * — round 2 on continues from what round 1 pushed.
 */
export async function startRound(
  tx: Tx,
  ctx: ActorCtx,
  o: {
    ticket: typeof tickets.$inferSelect;
    project: typeof projects.$inferSelect;
    repoSpecs: Plan['repos'];
    roundNo: number;
    cause:
      | 'new'
      | 'code_rejected'
      | 'mr_rejected'
      | 'test_rejected'
      | 'main_conflict'
      | 'manual_restart';
    review?: Material['review'];
    merge?: Material['merge'];
    /** later rounds: the branch the earlier one pushed (it may carry a -2 suffix) */
    branch?: string;
    /** nothing of this ticket is on a branch yet; left out: only of a new ticket */
    fresh?: boolean;
    /** a round queued earlier (waiting_onboard) starts now instead of a new one */
    queuedRoundId?: string;
    /** sent back to this step: the steps before it keep the earlier round's results (06 §5.1a) */
    restart?: { from: string; round: typeof rounds.$inferSelect };
  },
) {
  // whatever the round before asked for is over: sent back, retried anew, taken out of delivery
  if (o.roundNo > 1) await settleTicketNotices(tx, ctx, o.ticket.id);
  const { env, reproEnv } = await reproductionOf(tx, o.ticket);
  // who the Bot may sign in as there (06 §5.2 browser_login); production only with look-only accounts
  const accounts = env
    ? botAccounts(
        env.envTier,
        await tx
          .select()
          .from(envAccounts)
          .where(and(eq(envAccounts.environmentId, env.id), isNull(envAccounts.deletedAt)))
          .orderBy(asc(envAccounts.sortOrder)),
      )
    : [];
  const workflow = await currentWorkflow(tx, ctx, o.project.id);
  // the Skill versions of this moment, frozen for the round: edits reach the next one (06 §5.9)
  const skills = await roundSkills(tx, ctx, o.project.id, workflow.graph);
  // what the team wrote down that fits this ticket, the same whoever fixes it (06 §16.20.1 item 13)
  const lessons = await roundLessons(tx, o.project.id, o.ticket);
  const round = o.queuedRoundId
    ? await updateRow(tx, ctx, rounds, o.queuedRoundId, {
        status: 'fixing',
        queueReason: null,
        workflowTemplateVersionId: workflow.versionId,
        skillsSnapshot: skills.snapshot,
        lessonsSnapshot: lessons,
        reproEnv,
        sourceLang: o.project.defaultLocale,
      } as never)
    : await insertRow(tx, ctx, rounds, {
        projectId: o.project.id,
        ticketId: o.ticket.id,
        roundNo: o.roundNo,
        cause: o.cause,
        status: 'fixing',
        workflowTemplateVersionId: workflow.versionId,
        skillsSnapshot: skills.snapshot,
        lessonsSnapshot: lessons,
        reproEnv,
        sourceLang: o.project.defaultLocale,
      });
  const prevHeads = o.roundNo > 1 ? await lastDeliveredHeads(tx, o.ticket.id, o.repoSpecs) : {};
  const ratchet =
    o.roundNo > 1
      ? await ratchetTests(tx, o.ticket.id, o.repoSpecs, o.project.riskRules as RiskRules)
      : [];
  const plan = compileRound(workflow.graph, {
    skills: skills.byNode,
    lessons,
    // 按单选模型 (M2f-2): the route that matches this round chooses the engine and model, frozen here
    ai: {
      ...(await aiStepConfig(tx)),
      // the Bot writes what people read in the project's language, recorded as the round's source_lang (06 §9.3)
      lang: o.project.defaultLocale,
      ...(await routeStepConfig(tx, {
        projectId: o.project.id,
        repoIds: (o.repoSpecs ?? []).map((r) => r.id),
        roundNo: o.roundNo,
      })),
    },
    autoRetry: await autoRetryLimit(tx),
    repos: o.repoSpecs,
    conditions: roundConditions(o.repoSpecs, o.ticket, o.cause),
    ...(o.restart && workflow.graph.upstream_evidence_policy !== 'fresh_run'
      ? {
          inherit: {
            from: o.restart.from,
            round_no: o.restart.round.roundNo,
            runs: await finishedRuns(tx, o.restart.round.flowInstanceId),
          },
        }
      : {}),
    branch: o.branch ?? `fix/${o.project.slug}/${ticketNo(o.ticket)}`,
    fresh: o.fresh ?? o.cause === 'new',
    material: {
      title: o.ticket.title,
      body: [reportOf(o.ticket), await itemFieldsText(tx, o.ticket), await alsoSaid(tx, o.ticket)]
        .filter(Boolean)
        .join('\n\n'),
      ...(o.review ? { review: o.review } : {}),
      ...(o.merge ? { merge: o.merge } : {}),
    },
    envUrl: env?.entryUrl ?? null,
    envReadOnly: env?.envTier === 'production',
    ...(accounts.length ? { envAccounts: accounts } : {}),
    ...(Object.keys(prevHeads).length ? { prevHeads } : {}),
    ...(ratchet.length ? { ratchet } : {}),
  });
  const flowId = await pgOrchestrator.startFlow(tx, ctx, {
    projectId: o.project.id,
    kind: 'round',
    plan,
  });
  await updateRow(tx, ctx, flowInstances, flowId, {
    ticketId: o.ticket.id,
    roundId: round.id,
    workflowTemplateVersionId: workflow.versionId,
  } as never);
  await updateRow(tx, ctx, rounds, round.id, { flowInstanceId: flowId } as never);
  return flowId;
}

/** Where each repository ended in the last round that was delivered: "against the last round". */
async function lastDeliveredHeads(tx: Tx, ticketId: string, specs: Plan['repos']) {
  const rows = await tx
    .select({ repoId: roundRepoSlices.repoId, head: roundRepoSlices.headSha })
    .from(roundRepoSlices)
    .innerJoin(rounds, eq(rounds.id, roundRepoSlices.roundId))
    .where(eq(rounds.ticketId, ticketId))
    .orderBy(asc(rounds.roundNo));
  const out: Record<string, string> = {};
  for (const r of rows) {
    const spec = (specs ?? []).find((x) => x.id === r.repoId);
    if (spec) out[spec.name] = r.head;
  }
  return out;
}

/** How many tests of earlier rounds a round carries at most (the newest rounds' first). */
const RATCHET_MAX = 50;

/**
 * The verifier ratchet (06 §5.7 item 3): repro tests the Bot delivered in earlier rounds that the host
 * saw fail before the fix and pass after it. Their fingerprints come from that replay. Not those of a
 * round sent back for a reason the project leaves out (by default: the approach itself was turned down).
 */
async function ratchetTests(
  tx: Tx,
  ticketId: string,
  specs: Plan['repos'],
  rules: RiskRules,
): Promise<RatchetTest[]> {
  const r = { ...DEFAULT_RISK_RULES, ...rules };
  if (!r.ratchet) return [];
  const rows = await tx
    .select({ round: rounds, verify: verifyRuns, category: reviews.rejectCategory })
    .from(rounds)
    .innerJoin(verifyRuns, eq(verifyRuns.roundId, rounds.id))
    .leftJoin(reviews, eq(reviews.roundId, rounds.id))
    .where(eq(rounds.ticketId, ticketId))
    .orderBy(asc(rounds.roundNo), asc(verifyRuns.createdAt));
  const out: RatchetTest[] = [];
  for (const { round, verify, category } of rows) {
    const card = round.deliveryPayload as DeliveryCard | null;
    const verdict = verify.verdict as Record<string, boolean>;
    if (!card || card.diagnosis || round.executorType === 'human') continue;
    if (!verdict.repro_fails_before || !verdict.repro_passes_after) continue;
    if (category && (r.ratchet_skip as string[]).includes(category)) continue;
    const digests = verify.digests as Record<string, string>;
    for (const full of card.repro.tests) {
      const [repo, ...rest] = full.split('/');
      const path = rest.join('/');
      const commit = card.repos.find((x) => x.repo === repo)?.head_sha;
      const sha256 = digests[full];
      if (!commit || !sha256 || !(specs ?? []).some((x) => x.name === repo)) continue;
      // unchanged since an earlier round: once is enough
      if (out.some((x) => x.repo === repo && x.path === path && x.sha256 === sha256)) continue;
      out.push({ repo: repo!, path, commit, sha256, round_no: round.roundNo });
    }
  }
  return out.slice(-RATCHET_MAX);
}

/** 在项目里能当修复人（审核这张单的人）：看得到项目，有 core:tickets:review（拒绝规则已扣掉） */
async function mayFixIn(tx: Tx, userId: string, projectId: string): Promise<boolean> {
  if (!(await canSeeProject(tx, userId, projectId))) return false;
  return grants(await permissionsOf(tx, userId, projectId), 'core:tickets:review');
}

/** 成员在这个项目里能不能当修复人：在职，再按 mayFixIn */
async function canFixInProject(tx: Tx, targetUserId: string, projectId: string): Promise<boolean> {
  const [member] = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, targetUserId),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    )
    .limit(1);
  return !!member && mayFixIn(tx, targetUserId, projectId);
}

/** 项目可选修复人列表（06 §17.1 第 1 条）：在职、在项目里有 core:tickets:review，附手上没结的单数 */
export function listProjectFixers(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
): Promise<ProjectFixerList> {
  return inWorkspace(
    db,
    userId,
    ws,
    async (tx) => {
      if (!grants(await permissionsOf(tx, userId, projectId), 'core:tickets:view'))
        throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:tickets:view' });
      const [project] = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)));
      if (!project) throw new ApiFailure(404, 'project.not_found');
      const eligible = await projectMembersWith(tx, 'core:tickets:review', projectId, (u) =>
        mayFixIn(tx, u, projectId),
      );
      if (!eligible.length) return { items: [] };
      const openRows = await tx
        .select({
          userId: ticketAssignees.userId,
          n: sql<number>`count(distinct ${tickets.id})::int`,
        })
        .from(ticketAssignees)
        .innerJoin(tickets, eq(tickets.id, ticketAssignees.ticketId))
        .where(
          and(
            inArray(
              ticketAssignees.userId,
              eligible.map((m) => m.userId),
            ),
            ne(tickets.status, 'done'),
            isNull(ticketAssignees.deletedAt),
            isNull(tickets.deletedAt),
          ),
        )
        .groupBy(ticketAssignees.userId);
      const openByUser = new Map(openRows.map((r) => [r.userId, r.n]));
      return {
        items: eligible
          .map((m) => ({
            user_id: m.userId,
            name: m.name,
            avatar: null,
            open_count: openByUser.get(m.userId) ?? 0,
          }))
          .sort((a, b) => a.open_count - b.open_count || a.name.localeCompare(b.name, 'zh-CN')),
      };
    },
    SNAPSHOT_READ,
  );
}

/** What a ticket made while its code was looked for brings along (06 §16.20.1 第 33、37、42 条). */
export interface TicketExtras {
  labels?: string[];
  /** it was sorted while its code was looked for: the caller hands in the result, which lets round 1 go */
  sorted?: boolean;
  /** 「不是这里」: the number and kind of the ticket it replaces (already taken off that one), and that ticket's id */
  replaces?: {
    ticketId: string;
    seqNo: number | null;
    noPrefix: string;
    kind: string;
    itemFields: ItemFieldValues;
  };
}

/** What a person asked for, once its place is known (06 §16.20.1 第 32、42 条). */
export interface NewTicket extends TicketExtras {
  projectId: string;
  createdBy: string;
  title: string;
  body: string;
  kind?: TicketKind;
  priority?: string;
  /** left out: the one who asked when they may fix it, else whom the project suggests, else nobody yet */
  assigneeId?: string;
  /** whom the AI thinks likely: asked before the project's own suggestion */
  likelyAssigneeId?: string;
  reproSteps?: string[];
  /** the environment to reproduce it in; null: none, by tests only; left out: the first test one */
  reproEnvCode?: string | null;
  /** the files that came with it; each becomes an evidence of the round under the same id */
  files?: (typeof requestFiles.$inferSelect)[];
  /** the place was found later: an assignee or environment that does not fit it gives way to the default */
  lenient?: boolean;
}

/** 是哪一种、编号用哪个字母。换到别处重建的，照原来那张，停用了、改过字母也不变 */
async function kindOfNew(
  tx: Tx,
  ws: string,
  n: TicketExtras & { projectId: string; kind?: TicketKind },
  userId: string | null,
): Promise<{ kind: string; noPrefix: string }> {
  await holdKinds(tx, ws);
  const was = n.replaces;
  // 合走、挪走以后那一种删掉了的，编号照旧，种类换成还在的
  if (was && (await kindLives(tx, was.kind))) return { kind: was.kind, noPrefix: was.noPrefix };
  const k = await kindToMake(tx, was ? undefined : n.kind, userId, n.projectId);
  return { kind: k.kind, noPrefix: was?.noPrefix ?? k.prefix };
}

/** The ticket with its first round, in the caller's transaction, who has checked that it may be made. */
export async function createTicket(tx: Tx, ctx: ActorCtx, n: NewTicket) {
  const { projectId, createdBy } = n;
  const [project] = await tx
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)));
  if (!project) throw new ApiFailure(404, 'project.not_found');
  const repoSpecs = await projectRepoSpecs(tx, projectId);
  if (!repoSpecs.length) throw new ApiFailure(409, 'project.no_repos');
  const id = crypto.randomUUID();
  let assigneeId = n.assigneeId;
  if (assigneeId && !(await canFixInProject(tx, assigneeId, projectId))) {
    if (!n.lenient) throw new ApiFailure(422, 'ticket.assignee_not_fixer');
    assigneeId = undefined;
  }
  assigneeId ??= (await canFixInProject(tx, createdBy, projectId))
    ? createdBy
    : n.likelyAssigneeId && (await canFixInProject(tx, n.likelyAssigneeId, projectId))
      ? n.likelyAssigneeId
      : await suggestedFixer(tx, ctx.workspaceId, id, projectId);
  let envCode = n.reproEnvCode;
  if (envCode) {
    const [env] = await tx
      .select({ id: environments.id })
      .from(environments)
      .where(
        and(
          eq(environments.projectId, projectId),
          eq(environments.envCode, envCode),
          isNull(environments.deletedAt),
        ),
      );
    if (!env) {
      if (!n.lenient) throw new ApiFailure(422, 'ticket.env_not_found');
      envCode = undefined;
    }
  }
  // the ticket it replaces keeps its own evidences: the same files are written again under new ids
  const files = (n.files ?? []).map((f) => (n.replaces ? { ...f, id: crypto.randomUUID() } : f));
  const { settings: team } = await loadTeamAgentSettings(tx, ctx.workspaceId);
  const waitTriage = team.enabled && (n.sorted || team.wait_before_fix_min > 0);
  const hasOwner = !!assigneeId || (await activeFallbackOwner(tx, project)) !== null;
  const queueReason: RoundQueueReason | null = waitTriage
    ? 'waiting_triage'
    : hasOwner
      ? null
      : 'waiting_owner';
  const seq = n.replaces?.seqNo ?? (await nextTicketNo(tx, ctx.workspaceId));
  const kind = await kindOfNew(tx, ctx.workspaceId, n, createdBy);
  const ticket = await insertRow(tx, ctx, tickets, {
    id,
    projectId,
    seqNo: seq,
    ...kind,
    title: n.title,
    body: n.body,
    priority: n.priority ?? 'P2',
    labels: n.labels ?? [],
    reproSteps: n.reproSteps ?? [],
    reproEnvCode: envCode ?? null,
    reproWithoutEnv: envCode === null,
    attachments: files.map((f) => ({
      id: f.id,
      name: f.name,
      content_type: f.contentType,
      size_bytes: f.sizeBytes,
    })),
    itemFields: n.replaces?.itemFields ?? {},
    status: queueReason ? 'pending' : 'fixing',
    currentRound: 1,
    createdBy,
  });
  if (assigneeId)
    await insertRow(tx, ctx, ticketAssignees, {
      projectId,
      ticketId: ticket.id,
      userId: assigneeId,
    });
  let flowId: string | null = null;
  if (queueReason) {
    await insertRow(tx, ctx, rounds, {
      projectId,
      ticketId: ticket.id,
      roundNo: 1,
      cause: 'new',
      status: 'queued',
      queueReason,
    });
    if (waitTriage && !n.sorted)
      await queueTriageWaitTimeoutTx(
        tx,
        ctx,
        ticket.id,
        new Date(Date.now() + team.wait_before_fix_min * 60_000),
      );
  } else {
    flowId = await startRound(tx, ctx, { ticket, project, repoSpecs, roundNo: 1, cause: 'new' });
  }
  if (files.length) {
    const [round] = await tx
      .select({ id: rounds.id })
      .from(rounds)
      .where(eq(rounds.ticketId, ticket.id));
    for (const f of files)
      await insertRow(tx, ctx, evidences, {
        id: f.id,
        projectId,
        roundId: round!.id,
        kind: 'attachment',
        uploadedBy: f.uploadedBy,
        name: f.name,
        sha256: f.sha256,
        contentType: f.contentType,
        sizeBytes: f.sizeBytes,
      });
  }
  if (team.enabled && !n.sorted) await enqueueTriageTx(tx, ctx, ticket, 'created');
  // picked for them, not by a person: they have not heard of it yet
  if (assigneeId && assigneeId !== createdBy && !n.assigneeId)
    await notifyNewTicket(tx, ctx, ticket, assigneeId);
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: ticket.id,
    op: 'upsert',
    rev: ticket.rev,
    projectId,
    row: ticketSummary(ticket),
  });
  return { ticket, flowId };
}

/** Who the project suggests to fix it (06 §16.20.1 第 42 条), of those who may. */
async function suggestedFixer(tx: Tx, ws: string, ticketId: string, projectId: string) {
  const { candidates } = await suggestAssigneesRepo(
    tx,
    ws,
    { id: ticketId, projectId, connectorId: null },
    projectId,
    [],
  );
  for (const c of candidates) if (await canFixInProject(tx, c.user_id, projectId)) return c.user_id;
  return undefined;
}

/** What the intake decided for a collected report (06 §4.3, §4.4); the ticket is made from it. */
export interface CollectedTicket extends TicketExtras {
  projectId: string;
  connectorId: string;
  triggerId: string | null;
  /** earlier tickets of the same report (all closed) */
  reopenSeq: number;
  item: IntakeItem;
  kind?: TicketKind;
  priority: string;
  envCode: string | null;
  /** fixers found through identities (06 §4.4) */
  assignees: string[];
  /** the first tester found: the default retester (05 step 9 uses the reporter) */
  reporterId: string | null;
}

/**
 * A collected report becomes a ticket with round 1 (06 §4.3–§4.5, §16.18.9):
 * - project not ready yet (no repo): round 1 queues as `waiting_onboard` (highest priority)
 * - no owner (no matched assignee and project no_owner_policy != 'fallback' with active fallback):
 *   round 1 queues as `waiting_owner` until assigned / fallback configured
 * - otherwise: round 1 starts immediately.
 * Fixers get 「接到新单」.
 */
export async function createCollectedTicket(tx: Tx, ctx: ActorCtx, c: CollectedTicket) {
  const [project] = await tx.select().from(projects).where(eq(projects.id, c.projectId));
  if (!project || project.deletedAt) throw new ApiFailure(404, 'project.not_found');
  const repoSpecs = await projectRepoSpecs(tx, project.id);
  const waiting = repoSpecs.length === 0;
  const { settings: team } = await loadTeamAgentSettings(tx, ctx.workspaceId);
  const waitTriage = team.enabled && (c.sorted || team.wait_before_fix_min > 0);
  const hasOwner = c.assignees.length > 0 || (await activeFallbackOwner(tx, project)) !== null;
  const queueReason: RoundQueueReason | null = waiting
    ? 'waiting_onboard'
    : waitTriage
      ? 'waiting_triage'
      : !hasOwner
        ? 'waiting_owner'
        : null;
  const seq = c.replaces?.seqNo ?? (await nextTicketNo(tx, ctx.workspaceId));
  const kind = await kindOfNew(tx, ctx.workspaceId, c, null);
  const ticket = await insertRow(tx, ctx, tickets, {
    projectId: project.id,
    sourceType: 'connector',
    connectorId: c.connectorId,
    triggerId: c.triggerId,
    reopenSeq: c.reopenSeq,
    externalId: c.item.external_id,
    deliveryKey: c.item.delivery_key,
    externalKey: c.item.key,
    sourceUrl: c.item.url,
    sourceSnapshot: c.item.snapshot,
    snapshotHash: snapshotHash(c.item),
    sourceFields: c.item.fields ?? [],
    sourceFieldsAt: c.item.fields?.length ? new Date() : null,
    reproEnvCode: c.envCode,
    seqNo: seq,
    ...kind,
    title: c.item.title.slice(0, 120),
    body: c.item.snapshot.body,
    priority: c.priority,
    labels: c.labels ?? [],
    itemFields: c.replaces?.itemFields ?? {},
    status: queueReason ? 'pending' : 'fixing',
    currentRound: 1,
    createdBy: c.reporterId,
  });
  for (const userId of c.assignees)
    await insertRow(tx, ctx, ticketAssignees, {
      projectId: project.id,
      ticketId: ticket.id,
      userId,
      source: 'auto',
    });
  let flowId: string | null = null;
  if (queueReason) {
    await insertRow(tx, ctx, rounds, {
      projectId: project.id,
      ticketId: ticket.id,
      roundNo: 1,
      cause: 'new',
      status: 'queued',
      queueReason,
    });
    if (queueReason === 'waiting_triage' && !c.sorted) {
      await queueTriageWaitTimeoutTx(
        tx,
        ctx,
        ticket.id,
        new Date(Date.now() + team.wait_before_fix_min * 60_000),
      );
    }
  } else {
    flowId = await startRound(tx, ctx, { ticket, project, repoSpecs, roundNo: 1, cause: 'new' });
  }
  if (team.enabled && !c.sorted) await enqueueTriageTx(tx, ctx, ticket, 'created');
  for (const userId of c.assignees) await notifyNewTicket(tx, ctx, ticket, userId);
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: ticket.id,
    op: 'upsert',
    rev: ticket.rev,
    projectId: project.id,
    row: ticketSummary(ticket),
  });
  return { ticket, waiting, flowId };
}

/** 「接到新单」 for one fixer; once per ticket and person, however often it is resolved again. */
export function notifyNewTicket(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof tickets.$inferSelect,
  userId: string,
) {
  return notify(tx, ctx, userId, {
    eventType: 'ticket_assigned',
    dedupeKey: `ticket_assigned:${t.id}`,
    refType: 'ticket',
    refId: t.id,
    title: tr('notify.ticket_assigned.title', {
      no: t.externalKey ?? ticketNo(t),
      title: t.title,
    }),
  });
}

/**
 * Fingerprint of a report as collected: a change means 「原单有更新」 (06 §4.3). Who reported it is
 * left out: it is only shown, and reports collected before it was kept must not all look changed.
 */
export function snapshotHash(item: IntakeItem) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({ title: item.title, snapshot: { ...item.snapshot, reporter: undefined } }),
    )
    .digest('hex');
}

/**
 * Rounds queued while their project was not ready (06 §4.5): the ones whose project now has a
 * repository start, in the order they came in. Runs in a workspace transaction.
 */
export async function startWaitingRounds(tx: Tx, ctx: ActorCtx) {
  await startOwnerlessRounds(tx, ctx);
  const waiting = await tx
    .select({ round: rounds, ticket: tickets, project: projects })
    .from(rounds)
    .innerJoin(tickets, eq(tickets.id, rounds.ticketId))
    .innerJoin(projects, eq(projects.id, rounds.projectId))
    .where(
      and(
        eq(rounds.status, 'queued'),
        eq(rounds.queueReason, 'waiting_onboard'),
        isNull(rounds.deletedAt),
        isNull(projects.deletedAt),
        // withdrawn on its platform before it started: it waits for a fixer's word (M2k-1)
        sql`(${tickets.sourceRecalledAt} is null or ${tickets.sourceRecallKeptAt} is not null)`,
      ),
    )
    .orderBy(asc(rounds.createdAt));
  const { settings: team } = await loadTeamAgentSettings(tx, ctx.workspaceId);
  let started = 0;
  for (const w of waiting) {
    const repoSpecs = await projectRepoSpecs(tx, w.project.id);
    if (!repoSpecs.length) continue;
    // 开工就绪时若分诊还在排队/运行且未满等待时间，转成 waiting_triage（06 §16.18.9）
    if (team.enabled && team.wait_before_fix_min > 0) {
      const deadline = new Date(w.round.createdAt.getTime() + team.wait_before_fix_min * 60_000);
      if (deadline.getTime() > Date.now()) {
        const [activeTriage] = await tx
          .select({ id: triageResults.id })
          .from(triageResults)
          .where(
            and(
              eq(triageResults.ticketId, w.ticket.id),
              inArray(triageResults.status, ['queued', 'running']),
              isNull(triageResults.deletedAt),
            ),
          )
          .limit(1);
        if (activeTriage) {
          await updateRow(tx, ctx, rounds, w.round.id, { queueReason: 'waiting_triage' } as never);
          await queueTriageWaitTimeoutTx(tx, ctx, w.ticket.id, deadline);
          continue;
        }
      }
    }
    // 开工就绪后按负责人规则判断：没负责人且没配兜底人时转成 waiting_owner（06 §16.18.9）
    const owner = await findOwner(tx, ctx, w.ticket);
    if (!owner) {
      await updateRow(tx, ctx, rounds, w.round.id, { queueReason: 'waiting_owner' } as never);
      continue;
    }
    const ticket = await updateRow(tx, ctx, tickets, w.ticket.id, { status: 'fixing' } as never);
    await startRound(tx, ctx, {
      ticket,
      project: w.project,
      repoSpecs,
      roundNo: w.round.roundNo,
      cause: 'new',
      queuedRoundId: w.round.id,
    });
    await publish(tx, ctx, {
      entity: 'ticket',
      entityId: ticket.id,
      op: 'upsert',
      rev: ticket.rev,
      projectId: ticket.projectId,
      row: ticketSummary(ticket),
    });
    started += 1;
  }
  return started;
}

/**
 * 放行单张工单在 waiting_triage 排队的第 1 轮（06 §16.18.1、§16.18.9）：
 * 分诊完成 / 失败 / 跳过 / 等满 wait_before_fix_min 分钟 / 团队同事关闭时调用。
 * 放行后按负责人规则走：没仓库 → waiting_onboard；没负责人 → waiting_owner；有负责人 → 马上开修。
 */
export async function releaseWaitingTriageRound(
  tx: Tx,
  ctx: ActorCtx,
  ticketId: string,
): Promise<string | null> {
  const [w] = await tx
    .select({ round: rounds, ticket: tickets, project: projects })
    .from(rounds)
    .innerJoin(tickets, eq(tickets.id, rounds.ticketId))
    .innerJoin(projects, eq(projects.id, rounds.projectId))
    .where(
      and(
        eq(rounds.ticketId, ticketId),
        eq(rounds.status, 'queued'),
        eq(rounds.queueReason, 'waiting_triage'),
        isNull(rounds.deletedAt),
        isNull(tickets.deletedAt),
        isNull(projects.deletedAt),
        sql`${tickets.status} <> 'done'`,
        sql`(${tickets.sourceRecalledAt} is null or ${tickets.sourceRecallKeptAt} is not null)`,
      ),
    )
    .orderBy(asc(rounds.roundNo))
    .limit(1);
  if (!w) return null;
  const repoSpecs = await projectRepoSpecs(tx, w.project.id);
  if (!repoSpecs.length) {
    await updateRow(tx, ctx, rounds, w.round.id, { queueReason: 'waiting_onboard' } as never);
    return null;
  }
  const owner = await findOwner(tx, ctx, w.ticket);
  if (!owner) {
    await updateRow(tx, ctx, rounds, w.round.id, { queueReason: 'waiting_owner' } as never);
    await publish(tx, ctx, {
      entity: 'ticket',
      entityId: w.ticket.id,
      op: 'upsert',
      rev: w.ticket.rev,
      projectId: w.ticket.projectId,
      row: ticketSummary(w.ticket),
    });
    return null;
  }
  const ticket = await updateRow(tx, ctx, tickets, w.ticket.id, { status: 'fixing' } as never);
  const flowId = await startRound(tx, ctx, {
    ticket,
    project: w.project,
    repoSpecs,
    roundNo: w.round.roundNo,
    cause: 'new',
    queuedRoundId: w.round.id,
  });
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: ticket.id,
    op: 'upsert',
    rev: ticket.rev,
    projectId: ticket.projectId,
    row: ticketSummary(ticket),
  });
  return flowId;
}

/** 关闭团队同事或调小 wait_before_fix_min 时，放行已到点（或全部）waiting_triage 第 1 轮 */
export async function releaseWaitingTriageRoundsForWorkspace(
  tx: Tx,
  ctx: ActorCtx,
  maxWaitMin?: number,
): Promise<number> {
  const waiting = await tx
    .select({ ticketId: rounds.ticketId, createdAt: rounds.createdAt })
    .from(rounds)
    .where(
      and(
        eq(rounds.status, 'queued'),
        eq(rounds.queueReason, 'waiting_triage'),
        isNull(rounds.deletedAt),
      ),
    )
    .orderBy(asc(rounds.createdAt));
  let released = 0;
  const now = Date.now();
  for (const w of waiting) {
    if (maxWaitMin === undefined || maxWaitMin <= 0) {
      await releaseWaitingTriageRound(tx, ctx, w.ticketId);
      released += 1;
      continue;
    }
    const deadline = new Date(w.createdAt.getTime() + maxWaitMin * 60_000);
    if (deadline.getTime() <= now) {
      await releaseWaitingTriageRound(tx, ctx, w.ticketId);
      released += 1;
    } else {
      await queueTriageWaitTimeoutTx(tx, ctx, w.ticketId, deadline);
    }
  }
  return released;
}

/**
 * 放行单张工单在 waiting_owner 排队的第 1 轮（06 §16.18.9）：有人认领、采纳负责人、补上修复人、
 * 关联身份，或项目改成兜底策略时调用；若已具备仓库和负责人则马上开修。
 */
export async function startWaitingOwnerRound(
  tx: Tx,
  ctx: ActorCtx,
  ticketId: string,
): Promise<string | null> {
  const [w] = await tx
    .select({ round: rounds, ticket: tickets, project: projects })
    .from(rounds)
    .innerJoin(tickets, eq(tickets.id, rounds.ticketId))
    .innerJoin(projects, eq(projects.id, rounds.projectId))
    .where(
      and(
        eq(rounds.ticketId, ticketId),
        eq(rounds.status, 'queued'),
        eq(rounds.queueReason, 'waiting_owner'),
        isNull(rounds.deletedAt),
        isNull(tickets.deletedAt),
        isNull(projects.deletedAt),
        sql`${tickets.status} <> 'done'`,
        sql`(${tickets.sourceRecalledAt} is null or ${tickets.sourceRecallKeptAt} is not null)`,
      ),
    )
    .orderBy(asc(rounds.roundNo))
    .limit(1);
  if (!w) return null;
  const repoSpecs = await projectRepoSpecs(tx, w.project.id);
  if (!repoSpecs.length) {
    await updateRow(tx, ctx, rounds, w.round.id, { queueReason: 'waiting_onboard' } as never);
    return null;
  }
  const owner = await findOwner(tx, ctx, w.ticket);
  if (!owner) return null;
  const ticket = await updateRow(tx, ctx, tickets, w.ticket.id, { status: 'fixing' } as never);
  const flowId = await startRound(tx, ctx, {
    ticket,
    project: w.project,
    repoSpecs,
    roundNo: w.round.roundNo,
    cause: 'new',
    queuedRoundId: w.round.id,
  });
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: ticket.id,
    op: 'upsert',
    rev: ticket.rev,
    projectId: ticket.projectId,
    row: ticketSummary(ticket),
  });
  return flowId;
}

/** 还没人负责、项目让系统自己算的（§16.20.1 U5）：算得出人就开修，一个都没有的留着，下次再算 */
async function startOwnerlessRounds(tx: Tx, ctx: ActorCtx) {
  const waiting = await tx
    .select({ ticketId: rounds.ticketId })
    .from(rounds)
    .innerJoin(projects, eq(projects.id, rounds.projectId))
    .where(
      and(
        eq(rounds.status, 'queued'),
        eq(rounds.queueReason, 'waiting_owner'),
        eq(projects.noOwnerPolicy, 'auto'),
        isNull(rounds.deletedAt),
        isNull(projects.deletedAt),
      ),
    )
    .orderBy(asc(rounds.createdAt));
  for (const w of waiting) await startWaitingOwnerRound(tx, ctx, w.ticketId);
}

/** 项目改成兜底负责人或自动算时，放行该项目下所有已在 waiting_owner 排队的工单（06 §16.18.9） */
export async function startWaitingOwnerRoundsForProject(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
): Promise<number> {
  const waiting = await tx
    .select({ ticketId: rounds.ticketId })
    .from(rounds)
    .where(
      and(
        eq(rounds.projectId, projectId),
        eq(rounds.status, 'queued'),
        eq(rounds.queueReason, 'waiting_owner'),
        isNull(rounds.deletedAt),
      ),
    )
    .orderBy(asc(rounds.createdAt));
  let started = 0;
  for (const w of waiting) {
    if (await startWaitingOwnerRound(tx, ctx, w.ticketId)) started += 1;
  }
  return started;
}

/**
 * Gives a ticket back (06 §4.4 way out ③, core:tickets:cancel): its running round stops, the
 * ticket closes as cancelled. `delivered`: a round waiting to be reviewed stops too — its code is in the
 * wrong place (§16.20.1 第 37 条).
 */
export async function cancelTicket(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof tickets.$inferSelect,
  o: {
    delivered?: boolean;
    /** a person gave the ticket up: everyone who said the problem hears of it (§16.22 第 28 条) */
    said?: { by: string; reason: string | null };
  } = {},
) {
  const active = await tx
    .select()
    .from(rounds)
    .where(
      and(
        eq(rounds.ticketId, t.id),
        inArray(rounds.status, [...ROUND_ACTIVE, ...(o.delivered ? ['delivered'] : [])]),
        isNull(rounds.deletedAt),
      ),
    );
  for (const r of active) {
    if (r.flowInstanceId)
      await pgOrchestrator.signal(tx, ctx, r.flowInstanceId, { type: 'cancel' });
    await updateRow(tx, ctx, rounds, r.id, { status: 'stopped' } as never);
  }
  const closed = await updateRow(tx, ctx, tickets, t.id, {
    status: 'done',
    closeReason: 'cancelled',
    closedAt: new Date(),
    ...(o.said ? { contextMeta: { ...(t.contextMeta as object), cancelled: o.said } } : {}),
  } as never);
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: closed.id,
    op: 'upsert',
    rev: closed.rev,
    projectId: closed.projectId,
    row: ticketSummary(closed),
  });
  await settleTicketNotices(tx, ctx, closed.id);
  await closeInfoRequestsTx(tx, ctx, closed.id);
  if (o.said) await tellDropped(tx, ctx, closed, o.said);
  return closed;
}

/** Who gave the ticket up and why, on its page. */
async function cancelledOf(tx: Tx, t: typeof tickets.$inferSelect) {
  if (t.closeReason !== 'cancelled') return null;
  const said = (t.contextMeta as { cancelled?: { by: string; reason: string | null } }).cancelled;
  const [who] = said
    ? await tx.select({ name: users.displayName }).from(users).where(eq(users.id, said.by))
    : [];
  return {
    by_name: who?.name ?? null,
    at: (t.closedAt ?? t.updatedAt).toISOString(),
    reason: said?.reason ?? null,
  };
}

/** The ticket's 待原平台确认, one for each report it was made of, with who confirmed it (06 §2.7). */
const platformConfirmsOf = (tx: Tx, ticketId: string) =>
  tx
    .select({
      connectorId: platformConfirms.connectorId,
      externalId: platformConfirms.externalId,
      status: platformConfirms.status,
      confirmedAt: platformConfirms.confirmedAt,
      by: users.displayName,
      platform: connectors.name,
    })
    .from(platformConfirms)
    .innerJoin(connectors, eq(connectors.id, platformConfirms.connectorId))
    .leftJoin(users, eq(users.id, platformConfirms.confirmedBy))
    .where(and(eq(platformConfirms.ticketId, ticketId), isNull(platformConfirms.deletedAt)))
    .orderBy(asc(platformConfirms.createdAt), asc(platformConfirms.externalId));

/** Everything confirmed; null: nothing to confirm. */
const allConfirmed = (rows: { status: string }[]) =>
  rows.length ? rows.every((r) => r.status === 'confirmed') : null;

/** The platform's report behind each of a ticket's requests, and who has it there. */
export function sourceReports(t: typeof tickets.$inferSelect, reports: RequestRow[]) {
  const out = new Map<
    string,
    {
      connectorId: string;
      externalId: string;
      key: string;
      url: string | null;
      fixers: ExternalPerson[];
      recalled: boolean;
    }
  >();
  if (t.sourceType === 'connector' && t.connectorId && t.externalId)
    out.set(`${t.connectorId}:${t.externalId}`, {
      connectorId: t.connectorId,
      externalId: t.externalId,
      key: t.externalKey ?? t.externalId,
      url: t.sourceUrl,
      fixers: [],
      recalled: !!t.sourceRecalledAt,
    });
  for (const r of reports) {
    const item = r.item as IntakeItem | null;
    if (!item || !r.connectorId || !r.externalId) continue;
    out.set(`${r.connectorId}:${r.externalId}`, {
      connectorId: r.connectorId,
      externalId: r.externalId,
      key: item.key,
      url: item.url,
      fixers: item.fixers,
      recalled: !!r.same?.recalled_at,
    });
  }
  return out;
}

async function platformConfirmViews(
  tx: Tx,
  userId: string,
  t: typeof tickets.$inferSelect,
  reports: RequestRow[],
  isFixer: boolean,
): Promise<TicketDetail['platform_confirms']> {
  const rows = await platformConfirmsOf(tx, t.id);
  if (!rows.length) return [];
  const sources = sourceReports(t, reports);
  return Promise.all(
    rows.map(async (r) => {
      const at = sources.get(`${r.connectorId}:${r.externalId}`);
      return {
        connector_id: r.connectorId,
        external_id: r.externalId,
        key: at?.key ?? r.externalId,
        url: at?.url ?? null,
        handler_name: at?.fixers[0]?.display ?? null,
        recalled: at?.recalled ?? false,
        can:
          r.status === 'pending' &&
          (isFixer || (!!at && (await handles(tx, userId, r.connectorId, at.fixers)))),
        status: r.status as 'pending' | 'confirmed',
        confirmed_by_name: r.by ?? null,
        confirmed_at: r.confirmedAt?.toISOString() ?? null,
        platform: r.platform,
      };
    }),
  );
}

/** Whoever has the report on its platform is this member. */
const handles = async (tx: Tx, userId: string, connectorId: string, fixers: ExternalPerson[]) =>
  (await peopleOf(tx, connectorId, fixers)).found.includes(userId);

/**
 * Approving a ticket leaves a 待原平台确认 for each of its reports whose connector's plugin declares
 * capabilities.requires_external_confirm (06 §2.7, §3.4, §16.22 第 38 条): manual and derived ones, and
 * platforms that close their own, get none. Approved again after a send-back, the first ones stand. Not a
 * delivery step: it runs alongside the release and blocks nothing.
 */
async function openPlatformConfirms(
  tx: Tx,
  ctx: ActorCtx,
  reg: ConnectorRegistry,
  t: typeof tickets.$inferSelect,
) {
  const sources = [...sourceReports(t, await reportsOf(tx, t.id)).values()];
  if (!sources.length) return;
  const here = await connectorManifests(tx, reg);
  const plugins = new Map(
    (
      await tx
        .select({ id: connectors.id, pluginId: connectors.pluginId })
        .from(connectors)
        .where(inArray(connectors.id, [...new Set(sources.map((x) => x.connectorId))]))
    ).map((c) => [c.id, c.pluginId]),
  );
  const had = new Set(
    (await platformConfirmsOf(tx, t.id)).map((c) => `${c.connectorId}:${c.externalId}`),
  );
  for (const x of sources) {
    const plugin = plugins.get(x.connectorId);
    if (!plugin || had.has(`${x.connectorId}:${x.externalId}`)) continue;
    if (!here.get(plugin)?.capabilities?.requires_external_confirm) continue;
    await insertRow(tx, ctx, platformConfirms, {
      projectId: t.projectId,
      ticketId: t.id,
      connectorId: x.connectorId,
      externalId: x.externalId,
    });
  }
}

/**
 * 我已在原单确认 (05 step 13): a fixer, or whoever has that report on its platform; only the click —
 * opening the source link never counts. The confirmations still open that this person may give: of one
 * report, or of whichever they have when none is named.
 */
export async function platformToConfirm(
  tx: Tx,
  userId: string,
  t: Ticket,
  externalId?: string,
): Promise<(typeof platformConfirms.$inferSelect)[]> {
  const rows = await tx
    .select()
    .from(platformConfirms)
    .where(
      and(
        eq(platformConfirms.ticketId, t.id),
        externalId === undefined ? undefined : eq(platformConfirms.externalId, externalId),
        isNull(platformConfirms.deletedAt),
      ),
    );
  let his = rows;
  if (!(await fixes(tx, userId, t.id))) {
    const sources = sourceReports(t, await reportsOf(tx, t.id));
    const has = await Promise.all(
      rows.map((r) =>
        handles(
          tx,
          userId,
          r.connectorId,
          sources.get(`${r.connectorId}:${r.externalId}`)?.fixers ?? [],
        ),
      ),
    );
    if (!has.some(Boolean)) throw new ApiFailure(403, 'review.not_assignee');
    if (externalId === undefined) his = rows.filter((_, i) => has[i]);
  }
  if (!his.length) throw new ApiFailure(409, 'ticket.platform_confirm_none');
  return his.filter((r) => r.status !== 'confirmed');
}

/** The one report a person means, by its number there; none is named and several are open: they say which. */
export async function reportToConfirm(tx: Tx, userId: string, t: Ticket, said?: string) {
  const open = await platformToConfirm(tx, userId, t);
  // the same click again: that one is confirmed already, nothing is left to do for it
  const [done] = said
    ? await tx
        .select({ externalId: platformConfirms.externalId })
        .from(platformConfirms)
        .where(
          and(
            eq(platformConfirms.ticketId, t.id),
            eq(platformConfirms.externalId, said),
            eq(platformConfirms.status, 'confirmed'),
            isNull(platformConfirms.deletedAt),
          ),
        )
    : [];
  if (done) return { externalId: done.externalId, key: done.externalId };
  if (!open.length) throw new ApiFailure(409, 'ticket.platform_confirm_none');
  const sources = sourceReports(t, await reportsOf(tx, t.id));
  const all = open.map((r) => ({
    externalId: r.externalId,
    key: sources.get(`${r.connectorId}:${r.externalId}`)?.key ?? r.externalId,
  }));
  const want = said?.trim().toLowerCase();
  const found = want
    ? all.filter((r) => r.externalId.toLowerCase() === want || r.key.toLowerCase() === want)
    : all;
  if (found.length === 1) return found[0]!;
  const problems = all.map((r) => r.key);
  throw new ApiFailure(409, 'ticket.platform_confirm_which', {
    names: problems.join(tr('ob.list_sep')),
    problems,
  });
}

/** Who and when are kept; confirming again leaves the ticket as it is. */
export async function confirmPlatformIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  externalId: string,
): Promise<void> {
  const open = await platformToConfirm(tx, userId, t, externalId);
  if (!open.length) return;
  for (const pc of open)
    await updateRow(tx, ctx, platformConfirms, pc.id, {
      status: 'confirmed',
      confirmedBy: userId,
      confirmedAt: new Date(),
    } as never);
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: t.id,
    op: 'upsert',
    rev: t.rev,
    projectId: t.projectId,
    row: ticketSummary(t),
  });
}

// a release that only waits for someone's click (waiting_human) or failed does not hold completion
const IN_FLIGHT: readonly string[] = RELEASE_UNFINISHED.filter((s) => s !== 'waiting_human');

/** What the ticket's releases did: production took effect; delivered per flow; one is still on its way. */
export async function releaseFacts(tx: Tx, ticketId: string) {
  const rows = await tx
    .select({ status: releaseTasks.status, tier: environments.envTier })
    .from(releaseTasks)
    .innerJoin(environments, eq(environments.id, releaseTasks.environmentId))
    .where(and(eq(releaseTasks.ticketId, ticketId), isNull(releaseTasks.deletedAt)));
  const prod_live = rows.some((r) => r.tier === 'production' && r.status === 'effective');
  const releasing = rows.some((r) => IN_FLIGHT.includes(r.status));
  // 编译后的交付流程没有正式发布段时，合回主分支（to_main 全部 merged）就算交付完（06 §17.1 第 4 条）
  let delivered = prod_live;
  const [flow] = await tx
    .select({ id: flowInstances.id, plan: flowInstances.plan })
    .from(flowInstances)
    .where(and(eq(flowInstances.ticketId, ticketId), eq(flowInstances.kind, 'delivery')))
    .orderBy(desc(flowInstances.createdAt))
    .limit(1);
  const stages = flow ? planStages(flow.plan as Plan) : await currentStages(tx, ticketId);
  if (flow) {
    const plan = flow.plan as Plan;
    if (!stages.production) {
      const toMerge = plan.nodes
        .filter((n) => deliveryStepKey(n.key) === 'main_mr_merge' && !n.skip)
        .map((n) => (n.config as { repo_id?: string } | undefined)?.repo_id)
        .filter((id): id is string => !!id);
      if (toMerge.length) {
        const merged = await tx
          .select({ repoId: mergeRequests.repoId })
          .from(mergeRequests)
          .where(
            and(
              eq(mergeRequests.flowInstanceId, flow.id),
              eq(mergeRequests.direction, 'to_main'),
              eq(mergeRequests.state, 'merged'),
              isNull(mergeRequests.deletedAt),
            ),
          );
        delivered = toMerge.every((id) => merged.some((m) => m.repoId === id));
      }
    }
  }
  return { prod_live, releasing, delivered, stages };
}

/**
 * A ticket closed while its delivery waits for someone (修复完成, or 取消这张单 after the report was
 * withdrawn): the delivery flow stops, releases nobody started are cancelled. A release on its way is
 * the caller's to refuse first (releaseFacts().releasing).
 */
export async function dropWaitingDelivery(tx: Tx, ctx: ActorCtx, ticketId: string) {
  const waiting = await tx
    .select({ id: flowInstances.id })
    .from(flowInstances)
    .where(
      and(
        eq(flowInstances.ticketId, ticketId),
        eq(flowInstances.kind, 'delivery'),
        eq(flowInstances.status, 'running'),
      ),
    );
  for (const f of waiting) {
    await pgOrchestrator.signal(tx, ctx, f.id, { type: 'cancel' });
    // its open MRs are superseded, port/ branches deleted (06 §6.5)
    await retireMergeRequests(tx, ctx, f.id);
  }
  const unstarted = await tx
    .select({ id: releaseTasks.id })
    .from(releaseTasks)
    .where(
      and(
        eq(releaseTasks.ticketId, ticketId),
        inArray(releaseTasks.status, ['waiting_human', 'failed']),
      ),
    );
  for (const rt of unstarted)
    await updateRow(tx, ctx, releaseTasks, rt.id, { status: 'cancelled' } as never);
}

/**
 * 「修复完成」(05 step 14, 06 §3.1 审核通过 → 修复完成): whoever holds core:tickets:complete closes an
 * approved ticket as completed; a release on its way must end first. What it still lacks (not live in
 * production, the source not confirmed) is null when there is nothing.
 */
export async function completable(tx: Tx, userId: string, t: Ticket) {
  if (!grants(await permissionsOf(tx, userId, t.projectId), 'core:tickets:complete'))
    throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:tickets:complete' });
  if (t.status !== 'approved') throw new ApiFailure(409, 'ticket.complete_not_approved');
  const facts = await releaseFacts(tx, t.id);
  if (facts.releasing) throw new ApiFailure(409, 'ticket.complete_releasing');
  const confirmed = allConfirmed(await platformConfirmsOf(tx, t.id));
  return facts.delivered && confirmed !== false
    ? null
    : {
        prod_live: facts.prod_live,
        delivered: facts.delivered,
        platform_confirmed: confirmed,
      };
}

/**
 * Something still missing is a 409 once, and the caller may complete all the same (a fix only meant for
 * the test environment). The delivery flow still waiting on people (发正式) is cancelled. Who and when:
 * the operation log.
 */
export async function completeIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  req: CompleteTicketRequest,
): Promise<void> {
  const lacks = await completable(tx, userId, t);
  if (lacks && !req.confirm_unfinished)
    throw new ApiFailure(409, 'ticket.complete_unfinished', lacks);
  await dropWaitingDelivery(tx, ctx, t.id);
  await closeTicket(tx, ctx, t, 'completed');
}

/** Its code is not taken in the project; a deleted one gives its code back. */
export async function envCodeFree(tx: Tx, projectId: string, env_code: string) {
  const [taken] = await tx
    .select({ id: environments.id })
    .from(environments)
    .where(
      and(
        eq(environments.projectId, projectId),
        eq(environments.envCode, env_code),
        isNull(environments.deletedAt),
      ),
    );
  if (taken) throw new ApiFailure(409, 'environment.code_taken', { env_code });
}

/** A code nobody gave: the first part of its address, with a number when that one is taken. */
export async function envCodeFor(tx: Tx, projectId: string, url: string): Promise<string> {
  const host = URL.canParse(url) ? new URL(url).hostname : '';
  const first = host
    .split('.')[0]!
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 28);
  const base = /^[a-z]/.test(first) ? first : 'env';
  const taken = new Set(
    (
      await tx
        .select({ code: environments.envCode })
        .from(environments)
        .where(and(eq(environments.projectId, projectId), isNull(environments.deletedAt)))
    ).map((e) => e.code),
  );
  for (let n = 1; ; n++) {
    const code = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(code)) return code;
  }
}

export async function createEnvironment(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  req: { env_code: string; name: string; env_tier: string; entry_url: string },
) {
  const e = await insertRow(tx, ctx, environments, {
    projectId,
    envCode: req.env_code,
    name: req.name,
    envTier: req.env_tier,
    entryUrl: req.entry_url,
  });
  return {
    id: e.id,
    env_code: e.envCode,
    env_tier: e.envTier,
    name: e.name,
    entry_url: e.entryUrl,
  };
}

export function listEnvironments(db: Db, userId: string, ws: string, projectId: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    const rows = await tx
      .select()
      .from(environments)
      .where(and(eq(environments.projectId, projectId), isNull(environments.deletedAt)))
      .orderBy(asc(environments.sortOrder), asc(environments.createdAt));
    return {
      items: rows.map((e) => ({
        id: e.id,
        env_code: e.envCode,
        env_tier: e.envTier,
        name: e.name,
        entry_url: e.entryUrl,
      })),
      next_cursor: null,
      has_more: false,
    };
  });
}

export const listTickets = (db: Db, userId: string, ws: string, query?: TicketListQuery) =>
  inWorkspace(db, userId, ws, (tx) => ticketRows(tx, userId, query), SNAPSHOT_READ);

/** 工单列表这一刻的样子：最近变动的在前，最多 200 张 */
export async function ticketRows(tx: Tx, userId: string, query?: TicketListQuery) {
  const filters = [isNull(tickets.deletedAt)];
  if (query?.kind) filters.push(eq(tickets.kind, query.kind));
  if (query?.phase) filters.push(eq(phaseSql, query.phase));
  if (query?.label) filters.push(sql`${query.label} = any(${tickets.labels})`);
  filters.push(...(await fieldFilters(tx, query?.field)));
  filters.push(...(await itemFieldFilters(tx, query?.item_field)));
  const rows = await tx
    .select({
      t: tickets,
      phase: phaseSql,
      reporter: users.displayName,
      reason: rounds.helpReason,
      startedAt: rounds.createdAt,
      executorType: rounds.executorType,
      flowId: rounds.flowInstanceId,
      card: sql<DeliveryCard | null>`case when ${tickets.status} = 'in_review' then ${rounds.deliveryPayload} end`,
      platformPending: sql<boolean>`exists (
            select 1 from platform_confirms pc
             where pc.ticket_id = ${tickets.id} and pc.status = 'pending'
               and pc.deleted_at is null)`,
    })
    .from(tickets)
    .leftJoin(users, eq(users.id, tickets.createdBy))
    .leftJoin(
      rounds,
      and(eq(rounds.ticketId, tickets.id), eq(rounds.roundNo, tickets.currentRound)),
    )
    .where(and(...filters))
    .orderBy(desc(tickets.updatedAt))
    .limit(200);
  const mine = new Set(
    (
      await tx
        .select({ id: ticketAssignees.ticketId })
        .from(ticketAssignees)
        .where(and(eq(ticketAssignees.userId, userId), isNull(ticketAssignees.deletedAt)))
    ).map((x) => x.id),
  );
  // said by them too and put with this ticket (06 §16.22 第 16 条)
  const said = new Set(await ticketsJoinedBy(tx, userId));
  const reports = await reportsOfTickets(
    tx,
    rows.map((r) => r.t.id),
  );
  const waiting = await releaseAsksOf(tx, userId);
  const missing = await missingFixers(tx);
  const rolledBack = await ticketsRolledBack(
    tx,
    rows.filter((r) => r.t.status === 'approved' || r.t.status === 'done').map((r) => r.t.id),
  );
  // the task doing the round's AI step asks its owner (06 §16.2 D6)
  const fixing = rows.flatMap((r) => (r.t.status === 'fixing' && r.flowId ? [r.flowId] : []));
  const tasks = await roundTasks(tx, fixing);
  const unpaid = await flowsOutOfCredit(tx, fixing);
  // AC9d：列表副标题用（等提单人补充 / 建议交给某人）
  const ids = rows.map((r) => r.t.id);
  const guessed = await guessedPlaces(
    tx,
    rows.flatMap((r) => (r.t.status === 'pending' || r.t.status === 'fixing' ? r.t.id : [])),
  );
  const waitingReporter = new Set<string>();
  const waitingReporterMe = new Set<string>();
  const suggestedAssignee = new Map<string, string>();
  if (ids.length) {
    const sentReqs = await tx
      .select({
        ticketId: infoRequests.ticketId,
        channel: infoRequests.channel,
        createdBy: tickets.createdBy,
      })
      .from(infoRequests)
      .innerJoin(tickets, eq(tickets.id, infoRequests.ticketId))
      .where(
        and(
          inArray(infoRequests.ticketId, ids),
          eq(infoRequests.status, 'sent'),
          isNull(infoRequests.deletedAt),
        ),
      );
    for (const req of sentReqs) {
      waitingReporter.add(req.ticketId);
      if (
        req.channel === 'in_app' &&
        answerers(req.createdBy, reports.get(req.ticketId) ?? []).includes(userId)
      ) {
        waitingReporterMe.add(req.ticketId);
      }
    }

    const assignedSet = new Set(
      (
        await tx
          .selectDistinct({ ticketId: ticketAssignees.ticketId })
          .from(ticketAssignees)
          .where(and(inArray(ticketAssignees.ticketId, ids), isNull(ticketAssignees.deletedAt)))
      ).map((a) => a.ticketId),
    );
    const unassignedIds = ids.filter((id) => !assignedSet.has(id));
    if (unassignedIds.length) {
      const runs = await tx
        .select({
          id: triageResults.id,
          ticketId: triageResults.ticketId,
          runNo: triageResults.runNo,
          suggestions: triageResults.suggestions,
        })
        .from(triageResults)
        .where(
          and(
            inArray(triageResults.ticketId, unassignedIds),
            eq(triageResults.status, 'done'),
            isNull(triageResults.deletedAt),
          ),
        )
        .orderBy(desc(triageResults.runNo));
      const latestByTicket = new Map<string, (typeof runs)[number]>();
      for (const run of runs) {
        if (!latestByTicket.has(run.ticketId)) latestByTicket.set(run.ticketId, run);
      }
      const latestRunIds = [...latestByTicket.values()].map((r) => r.id);
      const decidedAssigneeRuns = new Set<string>();
      if (latestRunIds.length) {
        const decRows = await tx
          .select({
            resultId: triageDecisions.triageResultId,
            action: triageDecisions.action,
          })
          .from(triageDecisions)
          .where(
            and(
              inArray(triageDecisions.triageResultId, latestRunIds),
              eq(triageDecisions.key, 'assignee'),
              isNull(triageDecisions.deletedAt),
            ),
          )
          .orderBy(desc(triageDecisions.createdAt));
        const seenRun = new Set<string>();
        for (const d of decRows) {
          if (seenRun.has(d.resultId)) continue;
          seenRun.add(d.resultId);
          if (d.action !== 'undone') decidedAssigneeRuns.add(d.resultId);
        }
      }
      const candidateUserIds = new Set<string>();
      const ticketToUserId = new Map<string, string>();
      for (const [tid, run] of latestByTicket) {
        if (decidedAssigneeRuns.has(run.id)) continue;
        const suggs = (run.suggestions ?? []) as StoredTriageSuggestion[];
        const a = suggs.find((s) => s.key === 'assignee' && typeof s.value === 'string');
        if (a && typeof a.value === 'string') {
          ticketToUserId.set(tid, a.value);
          candidateUserIds.add(a.value);
        }
      }
      if (candidateUserIds.size) {
        const uRows = await tx
          .select({ id: users.id, name: users.displayName })
          .from(users)
          .where(inArray(users.id, [...candidateUserIds]));
        const uMap = new Map(uRows.map((u) => [u.id, u.name]));
        for (const [tid, uid] of ticketToUserId) {
          const name = uMap.get(uid);
          if (name) suggestedAssignee.set(tid, name);
        }
      }
    }
  }
  const pages = await pagesNow(tx);
  const listed = await listedFields(
    tx,
    rows.map((r) => r.t),
    (kind) => pageFields(pages, kind),
  );
  return {
    items: rows.map((r) => ({
      ...ticketSummary(r.t),
      item_fields: listed.get(r.t.id) ?? [],
      phase: r.phase,
      // collected: who reported it on the platform (created_by is the fixer found, 06 §4.4)
      reporter_name: r.t.connectorId
        ? ((r.t.sourceSnapshot as IntakeSnapshot | null)?.reporter ?? null)
        : (r.reporter ?? null),
      executor: executorOf({ executorType: r.executorType ?? 'bot' }),
      help_reason: r.t.status === 'needs_help' ? (r.reason ?? null) : null,
      question_open: !!r.flowId && tasks.get(r.flowId)?.state === 'asking',
      no_credit: !!r.flowId && unpaid.has(r.flowId),
      missing:
        r.t.status === 'needs_help'
          ? missingOf(r.reason ?? '')
          : ((r.flowId ? tasks.get(r.flowId)?.asked?.text : null) ?? null),
      finished: r.card && {
        at: r.card.delivered_at,
        started_at: (r.startedAt ?? r.t.createdAt).toISOString(),
        project_id: r.t.projectId,
        files: r.card.repos.reduce((n, x) => n + x.files.length, 0),
        decided: r.card.decisions.length,
      },
      is_assignee: mine.has(r.t.id),
      said_by_me: said.has(r.t.id),
      people: peopleIn(reports.get(r.t.id) ?? []),
      waiting_on_me: waiting.get(r.t.id) ?? null,
      source: sourceOf(r.t),
      missing_fixer: missing.has(r.t.id),
      platform_pending: r.platformPending,
      prod_rolled_back: rolledBack.has(r.t.id),
      triage_suggested_assignee: suggestedAssignee.get(r.t.id) ?? null,
      waiting_reporter: waitingReporter.has(r.t.id),
      waiting_reporter_me: waitingReporterMe.has(r.t.id),
      guessed_place: guessed.get(r.t.id) ?? null,
      updated_at: r.t.updatedAt.toISOString(),
    })),
    next_cursor: null,
    has_more: false,
  };
}

/** 404; or, put with another ticket the reader sees, where it is now (§16.22 第 19 条). */
export async function goneTicket(tx: Tx, id: string) {
  const [was, into] = await withAllProjects(tx, async () => {
    const [t] = await tx.select({ no: tickets.no }).from(tickets).where(eq(tickets.id, id));
    return [t, await mergedInto(tx, id)] as const;
  });
  const [seen] = into
    ? await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, into.id))
    : [];
  return seen
    ? new ApiFailure(409, 'ticket.merged', {
        ticket_id: into!.id,
        no: ticketNo(into!),
        was: was?.no ?? '',
      })
    : new ApiFailure(404, 'ticket.not_found');
}

/** 「和『…』可能是同一个」: those the reader sees that are still being worked on. */
async function maybeSameOf(
  tx: Tx,
  t: typeof tickets.$inferSelect,
  first: RequestRow | undefined,
  userId: string,
): Promise<TicketDetail['maybe_same']> {
  const maybe = first?.same?.maybe ?? [];
  if (!maybe.length || t.status === 'approved' || t.status === 'done') return [];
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
  const out: TicketDetail['maybe_same'] = [];
  for (const m of maybe) {
    const o = rows.find((x) => x.id === m.ticket_id);
    if (!o) continue;
    const can_merge = await mayEdit(tx, userId, o);
    out.push({ ticket_id: o.id, no: ticketNo(o), title: o.title, why: m.why, can_merge });
  }
  return out;
}

/** Said after what waits to be reviewed was handed in. */
function lateReports(round: typeof rounds.$inferSelect | undefined, reports: RequestRow[]) {
  const done = (round?.deliveryPayload as DeliveryCard | null)?.delivered_at;
  return done
    ? reports.flatMap((r) => (r.joinedTo && r.same?.at && r.same.at > done ? [r.id] : []))
    : [];
}

/**
 * Who may answer what is asked about a ticket: everyone who said the problem and sees it (§16.22 第 29
 * 条). The first who is still a member is the one told (info-request-service.ts).
 */
export const answerers = (createdBy: string | null, reports: RequestRow[]): string[] => [
  ...new Set([
    ...(createdBy ? [createdBy] : []),
    ...reports.flatMap((r) => (r.origin !== 'collect' && r.createdBy ? [r.createdBy] : [])),
  ]),
];

/** The task doing the current round's AI step, while the round is being fixed (06 §16.2 D6). */
async function roundTaskOf(
  tx: Tx,
  t: typeof tickets.$inferSelect,
  rs: (typeof rounds.$inferSelect)[],
): Promise<Pick<TicketDetail, 'round_task' | 'no_credit'>> {
  const r = rs.find((x) => x.roundNo === t.currentRound);
  const flow = r?.flowInstanceId;
  if (t.status !== 'fixing' || r?.status !== 'fixing' || !flow)
    return { round_task: null, no_credit: false };
  return {
    round_task: (await roundTasks(tx, [flow])).get(flow) ?? null,
    no_credit: (await flowsOutOfCredit(tx, [flow])).has(flow),
  };
}

/** 一张单的全部内容；接口再补上看的人能对它做什么（`TicketDetail.actions`，来自操作清单） */
export type TicketRecord = Omit<TicketDetail, 'actions'>;

export function ticketDetail(
  db: Db,
  userId: string,
  ws: string,
  id: string,
): Promise<TicketRecord> {
  return inWorkspace(
    db,
    userId,
    ws,
    async (tx) => {
      const [t] = await tx
        .select()
        .from(tickets)
        .where(and(eq(tickets.id, id), isNull(tickets.deletedAt)));
      if (!t) throw await goneTicket(tx, id);
      const reports = await reportsOf(tx, id);
      const rs = await tx
        .select()
        .from(rounds)
        .where(eq(rounds.ticketId, id))
        .orderBy(asc(rounds.roundNo));
      const rvs = (
        await tx
          .select({ rv: reviews })
          .from(reviews)
          .innerJoin(rounds, eq(rounds.id, reviews.roundId))
          .where(eq(rounds.ticketId, id))
      ).map((x) => x.rv);
      const assignees = await tx
        .select({
          user_id: ticketAssignees.userId,
          display_name: users.displayName,
          source: ticketAssignees.source,
        })
        .from(ticketAssignees)
        .innerJoin(users, eq(users.id, ticketAssignees.userId))
        .where(eq(ticketAssignees.ticketId, id))
        .orderBy(asc(ticketAssignees.createdAt));
      const checks = await tx
        .select({ roundId: verifyRuns.roundId, second: verifyRuns.secondReview })
        .from(verifyRuns)
        .innerJoin(rounds, eq(rounds.id, verifyRuns.roundId))
        .where(eq(rounds.ticketId, id))
        .orderBy(desc(verifyRuns.createdAt));
      const takerIds = rs.flatMap((r) => (r.takenOverBy ? [r.takenOverBy] : []));
      const takers = takerIds.length
        ? await tx
            .select({ id: users.id, name: users.displayName })
            .from(users)
            .where(inArray(users.id, takerIds))
        : [];
      const writerIds = [...new Set(rs.flatMap((r) => r.supplements.flatMap((s) => s.by ?? [])))];
      const writers = writerIds.length
        ? await tx
            .select({ id: users.id, name: users.displayName })
            .from(users)
            .where(inArray(users.id, writerIds))
        : [];
      const missing = await missingFixers(tx, id);
      const work = await ticketWork(tx, userId, id, rs.at(-1)?.flowInstanceId ?? null);
      const plugins = await onTicket(tx, id);
      const flowIds = rs.flatMap((r) => (r.flowInstanceId ? [r.flowInstanceId] : []));
      const flows = flowIds.length
        ? await tx.select().from(flowInstances).where(inArray(flowInstances.id, flowIds))
        : [];
      const runs = flowIds.length
        ? await tx.select().from(nodeRuns).where(inArray(nodeRuns.flowInstanceId, flowIds))
        : [];
      const teachers = await lessonTeachers(tx, [
        ...new Set(rs.flatMap((r) => r.lessonsSnapshot.map((x) => x.id))),
      ]);
      const working = await roundTaskOf(tx, t, rs);
      const acceptances = await roundAcceptances(tx, id, t.projectId, flowIds);
      const handedOver = (flowId: string | null) =>
        (flows.find((f) => f.id === flowId)?.plan as Plan | undefined)?.nodes.some(
          (n) => n.config?.human_delivery,
        ) ?? false;
      const stepsOf = (flowId: string | null) => {
        const flow = flows.find((f) => f.id === flowId);
        const plan = flow?.plan as Plan | undefined;
        return (plan?.nodes ?? [])
          .filter((n) => n.kind === 'auto')
          .map((n) => {
            const last = runs
              .filter((x) => x.flowInstanceId === flowId && x.nodeKey === n.key)
              .sort((a, b) => b.attemptNo - a.attemptNo)[0];
            // an AI step is done by a task (06 §16.2 D6): its progress is the task's steps
            const at = last?.status === 'running' ? working.round_task?.step : undefined;
            return {
              key: n.key,
              title: n.title ?? null,
              status: last?.status ?? 'pending',
              ...(last?.status === 'running' && last.errorRaw ? { waits: last.errorRaw } : {}),
              ...(isAiTaskNode(n.node_kind)
                ? {
                    milestones: AI_TASK_AI_STEPS.map((x) => tr(`aic.task.step.${x}`)),
                    milestone: at ? tr(`aic.task.step.${at}`) : null,
                  }
                : {}),
            };
          });
      };
      const runsInOrder = (flowId: string | null) => {
        const plan = flows.find((f) => f.id === flowId)?.plan as Plan | undefined;
        // steps opened together (skipped ones before the one that runs) share their time
        const at = (key: string) => plan?.nodes.findIndex((n) => n.key === key) ?? 0;
        return runs
          .filter((x) => x.flowInstanceId === flowId)
          .sort(
            (a, b) =>
              a.createdAt.getTime() - b.createdAt.getTime() || at(a.nodeKey) - at(b.nodeKey),
          );
      };
      /** a failed step a person had to start again */
      const helpedTimes = (flowId: string | null) =>
        runsInOrder(flowId).filter(
          (x, i, all) =>
            all[i - 1]?.status === 'failed' &&
            x.autoRetryNo === 0 &&
            x.autoReturnNo <= all[i - 1]!.autoReturnNo,
        ).length;
      const autoRetriesOf = (flowId: string | null) => {
        const plan = flows.find((f) => f.id === flowId)?.plan as Plan | undefined;
        const mine = runsInOrder(flowId);
        return mine.flatMap((x, i) => {
          const failed = mine[i - 1];
          // the steps after it carry the count on; only the first one follows the failure
          const returned = x.autoReturnNo > (failed?.autoReturnNo ?? 0);
          if ((x.autoRetryNo === 0 && !returned) || failed?.status !== 'failed') return [];
          return {
            key: failed.nodeKey,
            title: plan?.nodes.find((n) => n.key === failed.nodeKey)?.title ?? null,
            attempt_no: failed.attemptNo,
            error:
              failed.errorRaw === null ? null : (redact(failed.errorRaw) as string).slice(0, 300),
            returned,
            at: x.createdAt.toISOString(),
          };
        });
      };
      // a round still waiting has none frozen yet: it would start with this one
      const upcoming = rs.every((r) => r.reproEnv) ? null : (await reproductionOf(tx, t)).reproEnv;
      const [creator] = t.createdBy
        ? await tx.select({ name: users.displayName }).from(users).where(eq(users.id, t.createdBy))
        : [];
      // in review: the steps the reviewer may send the ticket back to (06 §5.1a)
      const latest = rs[rs.length - 1];
      const isFixer = assignees.some((a) => a.user_id === userId);
      const confirms = await platformConfirmViews(tx, userId, t, reports, isFixer);
      const restart =
        t.status === 'in_review' && latest?.workflowTemplateVersionId
          ? restartChoices(
              await graphOfVersion(tx, latest.workflowTemplateVersionId),
              'code_review',
            )
          : null;
      return {
        id: t.id,
        no: ticketNo(t),
        title: t.title,
        body: t.body,
        attachments: t.attachments,
        created_by_name: creator?.name ?? null,
        restart,
        reopen: assignees.some((a) => a.user_id === userId)
          ? await reopenFacts(tx, t, latest)
          : null,
        priority: t.priority,
        kind: t.kind,
        labels: [...(t.labels ?? [])],
        status: t.status as TicketDetail['status'],
        phase: (await phasesOf(tx, [t.id])).get(t.id)!,
        close_reason: t.closeReason,
        project_id: t.projectId,
        current_round: t.currentRound,
        rev: t.rev,
        is_assignee: assignees.some((a) => a.user_id === userId),
        mobile_l2_approve: await mobileL2Approve(tx, t.projectId),
        source: sourceOf(t),
        source_fields: await sourceFieldsOf(tx, t),
        item_fields: await shownFields(tx, t),
        item_fields_why: await whyNotChange(tx, userId, t),
        missing_fixer: missing.has(id),
        assignees: assignees.map((a) => ({ user_id: a.user_id, display_name: a.display_name })),
        completion:
          t.status === 'approved'
            ? {
                ...(await releaseFacts(tx, id)),
                platform_confirmed: allConfirmed(confirms),
                can: grants(await permissionsOf(tx, userId, t.projectId), 'core:tickets:complete'),
              }
            : null,
        stages: t.status === 'in_review' ? await currentStages(tx, id) : null,
        after_approve:
          latest && t.status === 'in_review' && assignees.some((a) => a.user_id === userId)
            ? await afterApprove(tx, userId, t, latest)
            : null,
        platform_confirms: confirms,
        maybe_same: await maybeSameOf(tx, t, reports[0], userId),
        late_reports: t.status === 'in_review' ? lateReports(latest, reports) : [],
        cancelled: await cancelledOf(tx, t),
        can: {
          merge:
            !!reports.length &&
            !['approved', 'done'].includes(t.status) &&
            grants(await permissionsOf(tx, userId, t.projectId), 'core:tickets:cancel') &&
            (await mayEdit(tx, userId, t)),
        },
        source_recall: await sourceRecallOf(tx, t),
        ...working,
        plugin_cards: plugins.cards,
        plugin_badges: plugins.badges,
        plugin_data: plugins.data,
        owner_likely: assignees.length === 1 && assignees[0]!.source === 'likely',
        rounds: rs.map((r, i) => {
          const rv = rvs.find((x) => x.roundId === r.id);
          const during = (at: Date) =>
            at >= r.createdAt && !(rs[i + 1] && at >= rs[i + 1]!.createdAt);
          return {
            round_no: r.roundNo,
            started_at: r.createdAt.toISOString(),
            cause: r.cause,
            status: r.status as TicketDetail['rounds'][number]['status'],
            queue_reason: (r.queueReason as RoundQueueReason | null) ?? null,
            reason: r.helpReason,
            executor: executorOf(r),
            takeover: r.takenOverBy
              ? {
                  by_name: takers.find((u) => u.id === r.takenOverBy)?.name ?? '',
                  by_me: r.takenOverBy === userId,
                  at: r.takenOverAt!.toISOString(),
                  branch: r.takeoverBranch ?? '',
                  checking: r.status === 'fixing' && handedOver(r.flowInstanceId),
                }
              : null,
            supplements: r.supplements
              // taking a report off again is told to the Bot only
              .filter((s) => !s.split)
              .map((s) => ({
                id: s.id,
                text: s.text,
                by_name: s.name ?? writers.find((u) => u.id === s.by)?.name ?? '',
                by_me: s.by === userId,
                request_id: s.split ? null : (s.report ?? null),
                at: s.at,
                status: s.status,
                note: s.note,
              })),
            repro_env: r.reproEnv ?? upcoming!,
            skills: skillNames(r.skillsSnapshot as SkillsSnapshot | null),
            lessons: r.lessonsSnapshot.map((x) => {
              const by = teachers.get(x.id);
              return {
                text: x.text,
                by: by ? { name: by.name, me: by.user_id === userId, left: by.left } : null,
              };
            }),
            flow_id: r.flowInstanceId,
            steps: stepsOf(r.flowInstanceId),
            auto_retries: autoRetriesOf(r.flowInstanceId),
            review_rev: r.reviewRev,
            delivery: (r.deliveryPayload as DeliveryCard | null) ?? null,
            later: work.later.filter((x) => during(x.at)).map((x) => x.action),
            resumed: work.resumed.filter(during).length,
            stops:
              r === latest && work.asked !== null
                ? work.asked + helpedTimes(r.flowInstanceId)
                : null,
            acceptance: r.flowInstanceId ? (acceptances.get(r.flowInstanceId) ?? null) : null,
            second_review: secondReviewView(checks.find((x) => x.roundId === r.id)?.second ?? null),
            review: rv
              ? {
                  result: rv.result as 'approved' | 'rejected',
                  reviewer_id: rv.reviewerId,
                  comment: rv.comment,
                  reject_category: rv.rejectCategory,
                  location: (rv.location as ReviewRequest['location'] | null) ?? null,
                  attachments: (rv.attachments as TicketAttachment[] | null) ?? [],
                  // an approval turned into a send-back (reopenRound) is told at that moment
                  at: rv.updatedAt.toISOString(),
                }
              : null,
          };
        }),
      };
    },
    SNAPSHOT_READ,
  );
}

type Ticket = typeof tickets.$inferSelect;
type Round = typeof rounds.$inferSelect;

/** Whether this person is one of the ticket's fixers. */
export async function fixes(tx: Tx, userId: string, ticketId: string): Promise<boolean> {
  const [mine] = await tx
    .select({ id: ticketAssignees.id })
    .from(ticketAssignees)
    .where(and(eq(ticketAssignees.ticketId, ticketId), eq(ticketAssignees.userId, userId)));
  return !!mine;
}

const roundNow = async (tx: Tx, t: Ticket): Promise<Round | undefined> =>
  (
    await tx
      .select()
      .from(rounds)
      .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)))
  )[0];

/** the delivery the reviewer saw; what is left out is not compared */
type SeenDelivery = Partial<Pick<ReviewRequest, 'round_no' | 'delivery_digest' | 'review_rev'>>;

/**
 * 这一轮交付现在能不能由这个人审：审核通过、打回、按钮要不要变灰都只看这里。Only an assignee, only
 * the latest round as they saw it.
 */
export async function reviewable(
  tx: Tx,
  userId: string,
  t: Ticket,
  seen: SeenDelivery = {},
): Promise<{ round: Round } | { status: 403 | 409; code: string }> {
  if (!(await fixes(tx, userId, t.id))) return { status: 403, code: 'review.not_assignee' };
  if (t.status !== 'in_review') return { status: 409, code: 'review.not_in_review' };
  const round = await roundNow(tx, t);
  const other = <T>(a: T | undefined, b: T) => a !== undefined && a !== b;
  if (
    !round?.deliveryDigest ||
    round.status !== 'delivered' ||
    other(seen.round_no, round.roundNo) ||
    other(seen.delivery_digest, round.deliveryDigest) ||
    other(seen.review_rev, round.reviewRev)
  )
    return { status: 409, code: 'review.stale' };
  return { round };
}

async function underReview(tx: Tx, userId: string, t: Ticket, seen?: SeenDelivery) {
  const now = await reviewable(tx, userId, t, seen);
  if ('code' in now) throw new ApiFailure(now.status, now.code);
  return now.round;
}

/** One review per round (whoever writes first); the reviewed flow's review step closes with it. */
async function writeReview(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  round: Round,
  r: Pick<typeof reviews.$inferInsert, 'result' | 'rejectCategory' | 'location' | 'attachments'> & {
    comment: string;
    verdictId: string | null;
  },
) {
  const { comment, verdictId, ...rest } = r;
  try {
    await insertRow(tx, ctx, reviews, {
      projectId: t.projectId,
      roundId: round.id,
      deliveryDigest: round.deliveryDigest!,
      reviewRev: round.reviewRev,
      reviewerId: userId,
      comment: comment || null,
      riskLevel: round.riskLevel,
      textSnapshot: comment || null,
      gateVerdictId: verdictId,
      ...rest,
    });
  } catch (e) {
    if (pgCode(e) === '23505') throw new ApiFailure(409, 'review.already_reviewed');
    throw e;
  }
  await closeReviewGate(tx, ctx, round.flowInstanceId);
}

/** The task that made the round's change, and the check runner's verdict on it. */
async function checkedChange(tx: Tx, round: Round) {
  const task = round.flowInstanceId ? await roundTask(tx, round.flowInstanceId) : null;
  return { task, verdict: task ? await latestVerdict(tx, task.id) : null };
}

/**
 * 待我审核 → 打回重修 (06 §3.1, 05 step 4), in the caller's transaction, with the ticket locked: the
 * next round starts at once with the comment. Returns the round it sent back.
 */
export async function sendBackIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  o: Pick<ReviewRequest, 'reject_category' | 'restart_from' | 'location' | 'attachment_ids'> & {
    comment: string;
    round?: number;
    seen?: Omit<SeenDelivery, 'round_no'>;
  },
): Promise<number> {
  const round = await underReview(tx, userId, t, { round_no: o.round, ...o.seen });
  const comment = maskSecrets(o.comment.trim()).text;
  const graph = round.workflowTemplateVersionId
    ? await graphOfVersion(tx, round.workflowTemplateVersionId)
    : null;
  const restartFrom = pickRestart(graph && restartChoices(graph, 'code_review'), o.restart_from);
  const category = o.reject_category ?? null;
  const location = o.location ?? null;
  await writeReview(tx, ctx, userId, t, round, {
    result: 'rejected',
    comment,
    rejectCategory: category,
    location,
    attachments: await attachmentsFor(tx, t.id, userId, o.attachment_ids),
    verdictId: (await checkedChange(tx, round)).verdict?.id ?? null,
  });
  await restartRound(tx, ctx, t, {
    cause: 'code_rejected',
    comment,
    roundId: round.id,
    restartFrom,
    category,
    location,
  });
  await noteCorrection(tx, ctx, 'review', t.projectId, category);
  return round.roundNo;
}

/**
 * 「发到 PC」 (01 §16.4 item 2): the phone hands the review over to the caller's own computer, a
 * notice that pops up there and opens the ticket's change. Anyone who sees the ticket may send it.
 */
export async function sendToPcIn(tx: Tx, ctx: ActorCtx, userId: string, t: Ticket): Promise<void> {
  await notify(tx, ctx, userId, {
    eventType: SEND_TO_PC,
    dedupeKey: `send_to_pc:${crypto.randomUUID()}`,
    refType: 'ticket',
    refId: t.id,
    title: tr('notify.send_to_pc.title', { no: ticketNo(t), round: t.currentRound }),
    body: t.title,
    alwaysPush: true,
  });
}

/** The project's risk rules say the phone may approve L2 (risk_rules.mobile_l2_approve). */
async function mobileL2Approve(tx: Tx, projectId: string): Promise<boolean> {
  const [project] = await tx
    .select({ rules: projects.riskRules })
    .from(projects)
    .where(eq(projects.id, projectId));
  return !!{
    ...DEFAULT_RISK_RULES,
    ...((project?.rules ?? {}) as RiskRules),
    ...(await workspaceRiskRules(tx)),
  }.mobile_l2_approve;
}

/** What the reviewer says yes to, besides the change itself */
export interface ApprovedWith {
  /** the checks that did not hold are let through knowingly */
  accept_failed_checks?: boolean;
  /** the version of the acceptance check they saw; `card`: the confirmation card shows the one of now */
  acceptance?: number | 'card';
  comment?: string;
  /** where they approve from */
  client: LoginClient;
}

/**
 * 待我审核 → 审核通过 (06 §3.1, 05 step 4): whether this person can approve the delivery they saw, and
 * what they approve with it. Read again right before it is written.
 */
export async function approvable(
  tx: Tx,
  userId: string,
  t: Ticket,
  seen: SeenDelivery,
  o: ApprovedWith,
) {
  const round = await underReview(tx, userId, t, seen);
  // an L2 change is approved on PC unless the project lets the phone do it (01 §16.4 item 2); the
  // phone asks for a tick that the reviewer looked at it, files marked seen are not counted (02)
  if (
    o.client === 'mobile' &&
    round.riskLevel === 'L2' &&
    !(await mobileL2Approve(tx, t.projectId))
  )
    throw new ApiFailure(409, 'review.l2_on_pc');
  // the template let the change through with checks that did not hold (06 §5.7): the reviewer says so.
  // The check runner's verdict on the task's change (06 §16.12 step 9): the review records which one it
  // saw; a failed one is let through only knowingly, and from L1 up (L0 per the risk rules) the reviewer
  // confirms the acceptance check with it (step 2)
  const { task, verdict } = await checkedChange(tx, round);
  const failed = [
    ...(round.deliveryPayload as DeliveryCard).checks.filter((c) => !c.ok).map((c) => c.key),
    ...(verdict?.result === 'fail' ? [tr('review.failed_verdict')] : []),
  ];
  if (failed.length && !o.accept_failed_checks) throw new ApiFailure(409, 'review.failed_checks');
  const a = verdict && task?.workItemId ? await acceptanceOfItem(tx, task.workItemId) : null;
  const open = a && !a.confirmedBy ? a : null;
  // the card shows the check, approving confirms the version it showed (§16.20.1 U8)
  if (
    open &&
    o.acceptance !== 'card' &&
    o.acceptance !== open.version &&
    (o.acceptance || (await needsAcceptanceConfirm(tx, t.projectId, verdict!.level)))
  )
    throw new ApiFailure(409, 'review.acceptance_unconfirmed');
  return { round, verdict, failed, acceptance: o.acceptance === undefined ? null : open };
}

/**
 * Approving a round that concluded no code has to change closes the ticket (确认结单): nothing to merge,
 * to release or to confirm on the source. A passed change goes on by itself from here (startApproved).
 */
export async function approveIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  seen: SeenDelivery,
  o: ApprovedWith,
  reg: ConnectorRegistry,
): Promise<number> {
  const { round, verdict, acceptance } = await approvable(tx, userId, t, seen, o);
  if (acceptance)
    await tx
      .update(acceptanceChecks)
      .set({ confirmedBy: userId, confirmedAt: new Date() })
      .where(eq(acceptanceChecks.id, acceptance.id));
  await writeApproval(tx, ctx, userId, t, round, verdict, o.comment ?? '', reg);
  await startApproved(tx, ctx, userId, t.id);
  return round.roundNo;
}

async function writeApproval(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  round: Round,
  verdict: Awaited<ReturnType<typeof checkedChange>>['verdict'],
  comment: string,
  reg: ConnectorRegistry,
): Promise<void> {
  const graph = round.workflowTemplateVersionId
    ? await graphOfVersion(tx, round.workflowTemplateVersionId)
    : null;
  await writeReview(tx, ctx, userId, t, round, {
    result: 'approved',
    comment: maskSecrets(comment.trim()).text,
    rejectCategory: null,
    location: null,
    attachments: [],
    verdictId: verdict?.id ?? null,
  });
  if (round.deliveryMode === 'no_code_fix') {
    await closeTicket(tx, ctx, t, 'no_code_fix');
    await freezeApprovedRound(tx, ctx, round.id);
    return;
  }
  // nothing after the review in this version: the ticket is done once approved (06 §5.1a item 1)
  const empty = graph && !hasDelivery(graph);
  const fresh = await updateRow(tx, ctx, tickets, t.id, {
    status: empty ? 'done' : 'approved',
    ...(empty ? { closedAt: new Date() } : {}),
  } as never);
  await settleTicketNotices(tx, ctx, t.id, { events: ['round_delivered'] });
  if (empty) await freezeApprovedRound(tx, ctx, round.id);
  await openPlatformConfirms(tx, ctx, reg, t);
  if (empty) await tellUsable(tx, ctx, t.id);
  await emitEvent(tx, ctx, 'ticket.code_approved', {
    ...eventSubject(t),
    round_no: round.roundNo,
    ...(verdict ? { verdict_id: verdict.id, commit: verdict.commitSha } : {}),
    repos: reposOf(round.deliveryPayload as DeliveryCard | null),
  });
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: fresh.id,
    op: 'upsert',
    rev: fresh.rev,
    projectId: fresh.projectId,
    row: ticketSummary(fresh),
  });
}

/**
 * 「重新开一轮」 (06 §5.1a): an approved ticket whose delivery has not started gets a new round, which
 * binds the project's workflow of now. keep: the Bot does not work again, the checks replay what the
 * round delivered, and it is reviewed anew. redo: the approval becomes a send-back with the reason,
 * as if it had been sent back in review. The ticket lock is the one starting a delivery takes.
 */
export async function reopenable(tx: Tx, userId: string, t: Ticket, roundNo?: number) {
  if (!(await fixes(tx, userId, t.id))) throw new ApiFailure(403, 'ticket.reopen_not_assignee');
  const round = await roundNow(tx, t);
  const facts = await reopenFacts(tx, t, round);
  if (!facts || (roundNo !== undefined && round!.roundNo !== roundNo))
    throw new ApiFailure(409, 'ticket.reopen_not_here');
  return { round: round!, facts };
}

export async function reopenIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  req: Omit<ReopenRoundRequest, 'round_no'> & { round_no?: number },
): Promise<void> {
  const { round, facts } = await reopenable(tx, userId, t, req.round_no);
  if (req.mode === 'keep') {
    if (!facts.keep) throw new ApiFailure(409, 'ticket.reopen_keep_blocked');
    await restartRound(tx, ctx, t, {
      cause: 'manual_restart',
      roundId: round.id,
      restartFrom: facts.keep.from,
    });
    return;
  }
  const comment = maskSecrets(req.comment?.trim() ?? '').text;
  if (!comment) throw new ApiFailure(400, 'review.comment_required');
  const restartFrom = pickRestart(facts.restart, req.restart_from);
  const [rv] = await tx.select().from(reviews).where(eq(reviews.roundId, round.id));
  if (!rv) throw new ApiFailure(409, 'ticket.reopen_not_here');
  await updateRow(
    tx,
    ctx,
    reviews,
    rv.id,
    {
      result: 'rejected',
      reviewerId: userId,
      comment,
      rejectCategory: req.reject_category ?? null,
      textSnapshot: comment,
    } as never,
    { revertMode: 'non_revertible' },
  );
  await restartRound(tx, ctx, t, {
    cause: 'code_rejected',
    comment,
    roundId: round.id,
    restartFrom,
    category: req.reject_category ?? null,
  });
  await noteCorrection(tx, ctx, 'review', t.projectId, req.reject_category ?? null);
}

/** What every event about a ticket says of it. */
export const eventSubject = (t: typeof tickets.$inferSelect) => ({
  project_id: t.projectId,
  ticket_id: t.id,
  ticket_no: ticketNo(t),
});

/** The reviewed flow's human step is over. */
async function closeReviewGate(tx: Tx, ctx: ActorCtx, flowId: string | null) {
  if (!flowId) return;
  const [gate] = await tx
    .select()
    .from(nodeRuns)
    .where(and(eq(nodeRuns.flowInstanceId, flowId), eq(nodeRuns.status, 'waiting_human')));
  if (gate)
    await pgOrchestrator.signal(tx, ctx, flowId, {
      type: 'node_finished',
      nodeRunId: gate.id,
      outcome: 'done',
    });
}

/**
 * A plugin sends back the delivery under review (06 §12.3 triggerRework). The round's review stays
 * unwritten: nobody reviewed it. The next round starts where the template says by default.
 */
export async function reworkInReview(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof tickets.$inferSelect,
  comment: string,
) {
  const [round] = await tx
    .select()
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
  if (t.status !== 'in_review' || round?.status !== 'delivered')
    throw new ApiFailure(409, 'host.rework_not_here');
  const graph = round.workflowTemplateVersionId
    ? await graphOfVersion(tx, round.workflowTemplateVersionId)
    : null;
  const restartFrom = pickRestart(graph && restartChoices(graph, 'code_review'), undefined);
  await closeReviewGate(tx, ctx, round.flowInstanceId);
  await restartRound(tx, ctx, t, {
    cause: 'code_rejected',
    comment,
    roundId: round.id,
    restartFrom,
  });
}

/** The ticket is done, by a person's decision. Publishes it. */
async function closeTicket(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof tickets.$inferSelect,
  reason: 'completed' | 'no_code_fix',
) {
  const closed = await updateRow(tx, ctx, tickets, t.id, {
    status: 'done',
    closeReason: reason,
    closedAt: new Date(),
  } as never);
  await settleTicketNotices(tx, ctx, closed.id);
  await closeInfoRequestsTx(tx, ctx, closed.id);
  await tellUsable(tx, ctx, closed.id);
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: closed.id,
    op: 'upsert',
    rev: closed.rev,
    projectId: closed.projectId,
    row: ticketSummary(closed),
  });
}

/**
 * Where a send-back starts again: the node picked in the dropdown when it may be picked there, else
 * the template's default (06 §5.1a). 422 for a node that cannot be picked.
 */
export function pickRestart(choices: RestartChoices | null, picked: string | undefined) {
  if (picked === undefined) return choices?.default ?? null;
  if (!choices?.nodes.some((n) => n.key === picked && n.selectable))
    throw new ApiFailure(422, 'review.restart_invalid', { node_key: picked });
  return picked;
}

const hasDelivery = (g: WorkflowGraph) => {
  const chain = workflowChain(g);
  return !chain || chain.findIndex(isCodeReview) < chain.length - 1;
};

/**
 * 打回重修 (06 §3.1): the next round starts at once on the branch the sent-back round delivered, with
 * the comment handed to the bot — after a code review, an MR review or a retest. manual_restart: nobody
 * sent it back, the change goes through the project's new workflow (reopenRound). Publishes the ticket.
 */
export async function restartRound(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof tickets.$inferSelect,
  o: {
    cause: 'code_rejected' | 'mr_rejected' | 'test_rejected' | 'main_conflict' | 'manual_restart';
    /** left out with manual_restart only: there is nothing to tell the bot */
    comment?: string;
    roundId: string;
    /** main_conflict: what the next round merges in first (06 §6.5) */
    merge?: Material['merge'];
    category?: string | null;
    location?: ReviewRequest['location'] | null;
    /** the execution step the next round starts from; null: from the start */
    restartFrom?: string | null;
  },
) {
  const [round] = await tx.select().from(rounds).where(eq(rounds.id, o.roundId));
  // the round a person sent back is a negative sample of the eval set (06 §8 item 6); a conflict
  // with main is nobody's verdict on the fix
  const sentBack = o.cause !== 'manual_restart';
  if (!ctx.moduleId && o.cause !== 'manual_restart' && o.cause !== 'main_conflict')
    await freezeEvalCase(tx, ctx, o.roundId, {
      label: 'rejected',
      cause: o.cause,
      comment: o.comment ?? '',
      category: o.category ?? null,
      location: o.location ?? null,
    });
  if (sentBack)
    await emitEvent(tx, ctx, 'ticket.reworked', {
      ...eventSubject(t),
      round_no: round?.roundNo ?? t.currentRound,
      repos: reposOf((round?.deliveryPayload as DeliveryCard | null) ?? null),
      reason_code: o.cause,
    });
  const [project] = await tx.select().from(projects).where(eq(projects.id, t.projectId));
  const repoSpecs = await projectRepoSpecs(tx, t.projectId);
  if (!repoSpecs.length) throw new ApiFailure(409, 'project.no_repos');
  // a round that concluded no code has to change pushed nothing: the last one that did counts
  const [coded] = await tx
    .select({ branch: roundRepoSlices.branch })
    .from(roundRepoSlices)
    .innerJoin(rounds, eq(rounds.id, roundRepoSlices.roundId))
    .where(eq(rounds.ticketId, t.id))
    .orderBy(desc(rounds.roundNo))
    .limit(1);
  const branch =
    (round?.deliveryPayload as DeliveryCard | null)?.repos[0]?.branch || coded?.branch || undefined;
  const fresh = await updateRow(tx, ctx, tickets, t.id, {
    status: 'fixing',
    currentRound: t.currentRound + 1,
  } as never);
  const pictures = (await ticketFiles(tx, t))
    .filter((f) => round && f.sent_back === round.roundNo)
    .map((f) => f.name);
  await startRound(tx, ctx, {
    ticket: fresh,
    project: project!,
    repoSpecs,
    roundNo: t.currentRound + 1,
    cause: o.cause,
    branch,
    ...(round?.deliveryMode === 'no_code_fix' && !branch ? { fresh: true } : {}),
    ...(sentBack
      ? {
          review: {
            round_no: round?.roundNo ?? t.currentRound,
            comment: o.comment ?? '',
            category: o.category ?? (o.cause === 'code_rejected' ? null : o.cause),
            location: o.location ?? null,
            ...(pictures.length ? { pictures } : {}),
          },
        }
      : {}),
    ...(o.restartFrom && round ? { restart: { from: o.restartFrom, round } } : {}),
    ...(o.merge ? { merge: o.merge } : {}),
  });
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: fresh.id,
    op: 'upsert',
    rev: fresh.rev,
    projectId: fresh.projectId,
    row: ticketSummary(fresh),
  });
  return fresh;
}

// ---------- after the executor wrote back ----------

/**
 * Called in the runner's write-back transaction, after the orchestrator advanced. No network here:
 * a passed replay only queues the delivery check.
 */
export async function roundStepFinished(
  tx: Tx,
  ctx: ActorCtx,
  flowId: string,
  nodeRunId: string,
  outcome: 'done' | 'failed',
  /**
   * retried: the orchestrator runs it again by itself, nobody is asked (06 §5.8); attestation: the
   * executor's signature of the result, kept with a replay verdict
   */
  o: { retried?: boolean; retries?: number; attestation?: Attestation } = {},
) {
  if (o.retried) return;
  const [round] = await tx.select().from(rounds).where(eq(rounds.flowInstanceId, flowId));
  if (!round || round.status !== 'fixing') return;
  const [run] = await tx.select().from(nodeRuns).where(eq(nodeRuns.id, nodeRunId));
  if (outcome === 'done') await keepAtlasKeys(tx, flowId, run?.structuredOutput);
  if (outcome !== 'done') {
    const reason = (run?.errorRaw ?? 'step failed').slice(0, 300);
    if (reason.startsWith(WEAKENED_TESTS)) await raiseToHighRisk(tx, ctx, round.id);
    const retries = (run?.autoRetryNo ?? 0) + (o.retries ?? 0);
    const returns = run?.autoReturnNo ?? 0;
    const help =
      returns && deliveryRejected(reason)
        ? `after ${returns} auto returns: ${reason}`
        : retries
          ? `after ${retries} auto retries: ${reason}`
          : reason;
    return needsHelp(tx, ctx, round, help);
  }
  const [flow] = await tx.select().from(flowInstances).where(eq(flowInstances.id, flowId));
  const node = (flow!.plan as Plan).nodes.find((n) => n.key === run!.nodeKey);
  if (node?.node_kind === 'deterministic_verify' && node.config?.action === 'replay')
    await enqueueWork(tx, ctx, {
      kind: ROUND_DELIVER,
      singletonKey: deliverKey(round.id),
      payload: {
        round_id: round.id,
        verify_node_run_id: nodeRunId,
        fence_token: round.fenceToken,
        ...(o.attestation ? { attestation: o.attestation } : {}),
      },
    });
}

/**
 * Which Repo Atlas of each repository is the latest one (06 §5.7 item 4), as the prepared step reports
 * it. A cache position, not a setting: no revision, no record.
 */
async function keepAtlasKeys(tx: Tx, flowId: string, output: unknown) {
  const made = (output as { atlas?: unknown } | null)?.atlas;
  if (!Array.isArray(made) || !made.length) return;
  const [flow] = await tx.select().from(flowInstances).where(eq(flowInstances.id, flowId));
  const specs = (flow?.plan as Plan | undefined)?.repos ?? [];
  for (const a of made as { repo?: unknown; key?: unknown }[]) {
    const spec = specs.find((x) => x.name === a.repo);
    if (!spec || typeof a.key !== 'string' || a.key.length > 200) continue;
    await tx
      .update(repos)
      .set({ atlasSnapshotKey: a.key })
      .where(and(eq(repos.id, spec.id), sql`atlas_snapshot_key is distinct from ${a.key}`));
  }
}

/** The executor's error when the Bot made tests easier to pass (test-guard). */
const WEAKENED_TESTS = 'gate.weakened_tests';
/** a risk reason: this round was stopped once because of its tests */
const STOPPED_FOR_TESTS = 'stopped_for_tests';

/** 强升 L2 (06 §5.7 item 3): stays with the round, whatever it delivers after it was stopped. */
const raiseToHighRisk = (tx: Tx, ctx: ActorCtx, roundId: string) =>
  updateRow(tx, ctx, rounds, roundId, { riskLevel: 'L2' } as never);

const noticeOf = (t: typeof tickets.$inferSelect): NoticeTicket => ({
  id: t.id,
  no: t.no,
  title: t.title,
  priority: t.priority,
});

async function needsHelp(tx: Tx, ctx: ActorCtx, round: typeof rounds.$inferSelect, reason: string) {
  await updateRow(tx, ctx, rounds, round.id, { status: 'needs_help', helpReason: reason } as never);
  const t = await updateRow(tx, ctx, tickets, round.ticketId, { status: 'needs_help' } as never);
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: t.id,
    op: 'upsert',
    rev: t.rev,
    projectId: t.projectId,
    row: ticketSummary(t),
  });
  // the notice says it in the same words as the workbench (06 §5.7)
  const missing = missingOf(reason);
  for (const a of await tx.select().from(ticketAssignees).where(eq(ticketAssignees.ticketId, t.id)))
    await tellRoundStopped(tx, ctx, a.userId, {
      ticket: noticeOf(t),
      key: `round_needs_help:${round.id}`,
      ...(missing ? { missing } : { reason: helpReasonText(reason, tr) }),
    });
}

/**
 * 「补充后让 Bot 重试」(06 §3.1 需要协助 → AI 修复中, 01 PC-执行日志报错): a round that stopped goes back to fixing in place, to where retryAt starts the step that failed (it holds the
 * flow: hold_on_fail) or, when none did (facts or gate after the replay), its last AI step: the
 * executor drops the workspace once its steps stop, and the fix branch is only pushed after the
 * replay. The branch and the MR are kept. The note goes with the material of the AI step that stopped, or
 * the last one.
 */
export async function retryable(tx: Tx, userId: string, t: Ticket) {
  if (!(await fixes(tx, userId, t.id))) throw new ApiFailure(403, 'ticket.retry_not_assignee');
  const [round] = await tx
    .select()
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.status, 'needs_help')));
  if (!round?.flowInstanceId || t.status !== 'needs_help')
    throw new ApiFailure(409, 'ticket.retry_not_stuck');
  // the Bot does not go on with what a person works on; 放弃接手 gives it back
  if (round.executorType === 'human') throw new ApiFailure(409, 'ticket.retry_taken_over');
  const [flow] = await tx
    .select()
    .from(flowInstances)
    .where(eq(flowInstances.id, round.flowInstanceId));
  // rounds that stopped before steps held on failure have a finished flow: nothing to resume
  if (flow?.status !== 'running') throw new ApiFailure(409, 'ticket.retry_unavailable');
  const runs = await tx
    .select()
    .from(nodeRuns)
    .where(eq(nodeRuns.flowInstanceId, flow.id))
    .orderBy(asc(nodeRuns.createdAt));
  const last = runs.at(-1);
  const plan = flow.plan as Plan;
  const lastAi = plan.nodes.filter((n) => n.node_kind === 'ai_agent' && !n.skip).at(-1);
  const failed =
    last?.status === 'failed' ? plan.nodes.find((n) => n.key === last.nodeKey) : undefined;
  const from = failed ?? lastAi;
  if (!from) throw new ApiFailure(409, 'ticket.retry_unavailable');
  return { round, flow, plan, from, lastAi, run: failed ? last : undefined };
}

/** The ticket locked by the caller. */
export async function retryIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  req: RetryRoundRequest,
): Promise<void> {
  const { round, flow, plan, from, lastAi, run } = await retryable(tx, userId, t);
  if (req.already_done) assertUnsure(run);
  // a check only judges what the AI steps left: what is run again is their work
  const to = retryAt(plan, from, from.node_kind === 'deterministic_verify').key;
  const stopped = from.node_kind === 'deterministic_verify' ? (lastAi ?? from) : from;
  const note = maskSecrets(req.note?.trim() ?? '').text;
  await updateRow(tx, ctx, rounds, round.id, {
    status: 'fixing',
    helpReason: null,
    ...(note
      ? {
          retryNotes: [
            ...((round.retryNotes as unknown[]) ?? []),
            {
              node_key: stopped.key,
              reason: round.helpReason ?? '',
              note,
              by: userId,
              at: new Date().toISOString(),
            },
          ],
        }
      : {}),
  } as never);
  const fresh = await updateRow(tx, ctx, tickets, t.id, { status: 'fixing' } as never);
  await settleTicketNotices(tx, ctx, t.id, { events: ['round_needs_help'] });
  await pgOrchestrator.signal(tx, ctx, flow.id, { type: 'rework', toNodeKey: to });
  if (req.already_done) await settleStep(tx, flow.id, to, userId);
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: fresh.id,
    op: 'upsert',
    rev: fresh.rev,
    projectId: fresh.projectId,
    row: ticketSummary(fresh),
  });
}

const DEPS = /(^|\/)(package\.json|pnpm-lock\.yaml|yarn\.lock|package-lock\.json)$/;
/** generated and minified files (06 §16.12 第 6 步): nobody reads them in a review */
const GENERATED =
  /(\.min\.(js|css)|\.map|\.generated\.[a-z]+|\.pb\.go|_pb2\.py)$|(^|\/)__generated__\//;

/** A git glob pathspec of risk.ci_paths as a regex: `**` any depth, `*` and `?` within a segment. */
function pathspec(glob: string): RegExp {
  const body = glob
    .replace(/^\/+/, '')
    .split(/(\*\*\/?|\*|\?)/)
    .map((part) =>
      part === '**/'
        ? '(?:.*/)?'
        : part === '**'
          ? '.*'
          : part === '*'
            ? '[^/]*'
            : part === '?'
              ? '[^/]'
              : part.replace(/[.+^${}()|[\]\\]/g, '\\$&'),
    )
    .join('');
  return new RegExp(`^${body}$`);
}

/**
 * L0–L2 by the project's rules (06 §5.7 item 2), defaults of 06 §13.6 for what they leave out. Every
 * reason makes it L2; besides multi_repo and large_change they are protected paths (check-runner.ts).
 */
export function riskOf(
  repos: DeliveryRepoFacts[],
  touchedTests: string[],
  rules: RiskRules = {},
  /** the acceptance check written blind for the ticket (repo/path): the change may not touch it */
  acceptance: string[] = [],
): { level: RiskLevel; reasons: string[] } {
  const r = { ...DEFAULT_RISK_RULES, ...rules };
  const words = r.high_risk_paths.map((w) => w.toLowerCase());
  const highRisk = (f: string) =>
    f
      .toLowerCase()
      .split('/')
      .some((seg) => words.some((w) => seg === w || seg.startsWith(`${w}.`)));
  const files = repos.flatMap((x) => x.files.map((f) => f.slice(2)));
  const lines = repos.reduce((n, x) => n + x.added + x.deleted, 0);
  const reasons: string[] = [];
  if (repos.length > 1) reasons.push('multi_repo');
  if (touchedTests.length) reasons.push('touched_existing_tests');
  if (files.some(highRisk)) reasons.push('high_risk_path');
  if (files.some((f) => DEPS.test(f))) reasons.push('dependency_change');
  // a person's change may reach these; the Git proxy refuses them to an AI (06 §16.13)
  const ci = r.ci_paths.map(pathspec);
  if (files.some((f) => ci.some((re) => re.test(f)))) reasons.push('ci_config');
  if (files.some((f) => GENERATED.test(f))) reasons.push('generated_file');
  if (repos.some((x) => x.files.some((f) => acceptance.includes(`${x.repo}/${f.slice(2)}`))))
    reasons.push('acceptance_check');
  if (lines > r.l1_max_lines || files.length > r.l1_max_files) reasons.push('large_change');
  if (reasons.length) return { level: 'L2', reasons };
  if (lines > r.l0_max_lines || files.length > r.l0_max_files)
    return { level: 'L1', reasons: ['medium_change'] };
  return { level: 'L0', reasons: [] };
}

/** cc-sys: finishes queued deliveries. Network only between the two lease transactions. */
export async function deliverRounds(
  db: Db,
  checker: Db,
  sources: SourceSettings,
  owner: string,
  second?: SecondReviewSettings,
  /** where evidence files are kept: read to see whether two tickets changed the same place */
  evidenceDir = second?.evidenceDir,
) {
  const leases = await claimWork(db, {
    kinds: [ROUND_DELIVER],
    limit: 5,
    owner,
    leaseSeconds: 120,
  });
  for (const lease of leases)
    await deliverOne(db, checker, sources, lease, second, evidenceDir).catch((e: unknown) => {
      // a person took the round over in the meantime: their work takes its place
      if (!(e instanceof LeaseLostError)) throw e;
    });
}

/** What the AI step wrote back of submit_diagnosis. */
interface SubmittedDiagnosis {
  category: DiagnosisFacts['category'];
  attempts: string[];
  next_step?: string;
}

/** what the verdict says when the page showed the bug before the change and not after it */
const PAGE_CHECKS = ['browser_fails_before', 'browser_passes_after', 'replacement_invariants'];

interface Pending {
  round: typeof rounds.$inferSelect;
  card: Omit<DeliveryCard, 'delivered_at' | 'risk_level' | 'risk_reasons' | 'delivery_digest'>;
  checks: {
    repo: string;
    repoId: string;
    connectorId: string | null;
    remoteId: string | null;
    branch: string;
    head: string;
    /** a Bot round's head came through the Git proxy (or was reported by a 数据加密 executor) */
    pushedHere: boolean;
  }[];
  verdict: Record<string, unknown>;
  digests: Record<string, unknown>;
  verifyNodeRunId: string;
  /** how the executor that replayed it keeps runs apart (node_runs.isolation_tier) */
  verifyIsolation: string | null;
  /** the executor's signature of the replay result; none when a person replayed it */
  attestation: Attestation | null;
  rules: RiskRules;
  /** what the check runner judges: a task's change (06 §16.12); a person's and a diagnosis are not */
  check: Omit<CheckRun, 'risk' | 'mismatch'> | null;
}

async function deliverOne(
  db: Db,
  checker: Db,
  sources: SourceSettings,
  lease: Lease,
  second?: SecondReviewSettings,
  evidenceDir?: string,
) {
  // 1. read what the executor reported, in the lease's workspace
  const pending = await withLeaseTx(db, lease, async (tx): Promise<Pending | null> => {
    const [item] = (
      await tx.execute<{
        payload: {
          round_id: string;
          verify_node_run_id: string;
          fence_token?: number;
          attestation?: Attestation;
        };
      }>(sql`select payload from work_items where id = ${lease.workItemId}`)
    ).rows;
    const [round] = await tx.select().from(rounds).where(eq(rounds.id, item!.payload.round_id));
    const fence = item!.payload.fence_token;
    if (!round || round.status !== 'fixing' || (fence ?? round.fenceToken) !== round.fenceToken)
      return null;
    const human = round.executorType === 'human';
    const [flow] = await tx
      .select()
      .from(flowInstances)
      .where(eq(flowInstances.id, round.flowInstanceId!));
    const runs = await tx
      .select()
      .from(nodeRuns)
      .where(eq(nodeRuns.flowInstanceId, flow!.id))
      .orderBy(desc(nodeRuns.attemptNo));
    // the last AI step that finished holds what was delivered (runs are newest attempt first)
    const plan = flow!.plan as Plan;
    const ai = plan.nodes.filter((n) => n.node_kind === 'ai_agent').map((n) => n.key);
    const fix = ai
      .reverse()
      // a step kept from the earlier round carries its result (skipped_inherited)
      .map((k) =>
        runs.find(
          (r) => r.nodeKey === k && (r.status === 'done' || r.status === 'skipped_inherited'),
        ),
      )
      .find(Boolean);
    const verify = runs.find((r) => r.id === item!.payload.verify_node_run_id)!;
    const vo = (verify.structuredOutput ?? {}) as Record<string, unknown>;
    // a person's change, and a task's, is read by the check itself, from the branch they pushed
    const fo =
      human || Array.isArray(vo.changes)
        ? vo
        : ((fix?.structuredOutput ?? {}) as Record<string, unknown>);
    // what the AI step's task asked to be checked (06 §16.2 D6)
    const task = (fix?.structuredOutput as { task_delivery?: TaskDelivery } | null)?.task_delivery;
    // the Bot concluded that no code has to change, and the replay checked that, not a change
    const diag =
      !human && vo.diagnosis === true
        ? task?.diagnosis
          ? { ...task.diagnosis, root_cause: task.root_cause, summary: task.summary }
          : (fo.diagnosis as SubmittedDiagnosis | undefined)
        : undefined;
    const d = (diag ?? fo.delivery ?? {}) as Record<string, unknown>;
    const changes = (diag ? [] : (fo.changes ?? [])) as {
      repo: string;
      base_sha: string;
      head_sha: string;
      files: string[];
      added?: number;
      deleted?: number;
    }[];
    const pushed = (vo.pushed ?? []) as { repo: string; branch: string; head_sha: string }[];
    const repoFacts: DeliveryRepoFacts[] = changes.map((c) => ({
      repo: c.repo,
      branch: pushed.find((p) => p.repo === c.repo)?.branch ?? '',
      base_sha: c.base_sha,
      head_sha: c.head_sha,
      files: c.files,
      added: c.added ?? 0,
      deleted: c.deleted ?? 0,
    }));
    const checks = [];
    for (const f of repoFacts) {
      const spec = (plan.repos ?? []).find((r) => r.name === f.repo)!;
      const [repo] = await tx.select().from(repos).where(eq(repos.id, spec.id));
      checks.push({
        repo: f.repo,
        repoId: spec.id,
        connectorId: repo?.connectorId ?? null,
        remoteId: repo?.remoteRepoId ?? null,
        branch: f.branch,
        head: f.head_sha,
        pushedHere: human || (await pushedThroughProxy(tx, spec.id, f.branch, f.head_sha)),
      });
    }
    const verdict = (vo.verdict ?? {}) as Record<string, boolean>;
    const [project] = await tx
      .select({ rules: projects.riskRules })
      .from(projects)
      .where(eq(projects.id, round.projectId));
    const [taker] = round.takenOverBy
      ? await tx
          .select({ name: users.displayName })
          .from(users)
          .where(eq(users.id, round.takenOverBy))
      : [];
    // screenshots the executor uploaded during the replay
    const files = await tx
      .select({ id: evidences.id, name: evidences.name })
      .from(evidences)
      .where(eq(evidences.nodeRunId, verify.id));
    const shot = (side: 'base' | 'head') => (x: { name: string; sha256: string }) => {
      const name = evidenceName(side, x.name);
      return {
        name,
        sha256: x.sha256,
        evidence_id: files.find((f) => f.name === name)?.id ?? null,
      };
    };
    type Side = {
      screenshots?: { name: string; sha256: string }[];
      recording?: { duration_ms: number };
    };
    const browser = vo.browser as
      { repo?: string; unproven?: PageUnproven; base?: Side; head?: Side } | undefined;
    // why the page shows nothing about the change, when it could have (06 §16.21 第 19 条)
    const noPage: NoPage | null =
      human || diag
        ? null
        : browser?.unproven
          ? { code: browser.unproven, note: null }
          : task?.no_browser_repro
            ? { code: 'ai_skipped', note: task.no_browser_repro }
            : null;
    // a recording counts once its video arrived
    const video = (side: 'base' | 'head') => {
      const rec = browser?.[side]?.recording;
      return rec && files.some((f) => f.name === evidenceName(side, RECORDING_NAMES.video))
        ? [
            {
              side: side === 'base' ? ('before' as const) : ('after' as const),
              duration_ms: rec.duration_ms,
            },
          ]
        : [];
    };
    // the review levels the workspace sets apply to every project (配置下发)
    const rules = { ...((project?.rules ?? {}) as RiskRules), ...(await workspaceRiskRules(tx)) };
    const attestation = item!.payload.attestation ?? null;
    const [stepLog] = await tx
      .select({ id: evidences.id })
      .from(evidences)
      .where(and(eq(evidences.nodeRunId, verify.id), eq(evidences.name, STEP_LOG_NAME)));
    // the acceptance check the replay ran with (06 §16.12 第 2 步)
    const [accepted] =
      typeof vo.acceptance_id === 'string'
        ? await tx
            .select({
              id: acceptanceChecks.id,
              tests: acceptanceChecks.tests,
              heads: acceptanceChecks.heads,
            })
            .from(acceptanceChecks)
            .where(eq(acceptanceChecks.id, vo.acceptance_id))
        : [];
    return {
      round,
      verifyNodeRunId: verify.id,
      verifyIsolation: verify.isolationTier,
      attestation,
      rules,
      check:
        task && !human && !diag
          ? {
              taskId: task.task_id,
              repos: repoFacts,
              specs: plan.repos ?? [],
              reproTests: task.repro_tests,
              acceptance: accepted ?? null,
              results: (vo.results ?? {}) as Record<string, number>,
              checks: verdict,
              ...(browser?.repo ? { browser: { repo: browser.repo as string } } : {}),
              logId: stepLog?.id ?? null,
              producer: attestation ? `runner:${attestation.runner_id}` : 'unsigned',
              policyVersion: policyVersion(
                rules,
                plan.nodes.find((n) => n.key === verify.nodeKey)?.config,
              ),
            }
          : null,
      verdict,
      digests: (vo.digests ?? {}) as Record<string, unknown>,
      checks,
      card: {
        round_no: round.roundNo,
        root_cause: String(d.root_cause ?? ''),
        summary: String(d.summary ?? ''),
        verification: String(d.verification ?? ''),
        decisions: human ? [] : (task?.decisions ?? []),
        repos: repoFacts,
        checks: Object.entries(verdict).map(([key, ok]) => ({ key, ok: !!ok })),
        ...(vo.failed_checks ? { failed_checks: vo.failed_checks as FailedCheck[] } : {}),
        repro: {
          tests: (d.repro_tests as string[]) ?? [],
          browser: PAGE_CHECKS.every((k) => verdict[k] === true),
          no_page: noPage,
        },
        claims: human ? [] : (task?.claims ?? []),
        screenshots: [
          ...(browser?.base?.screenshots ?? []).map(shot('base')),
          ...(browser?.head?.screenshots ?? []).map(shot('head')),
        ],
        videos: [...video('base'), ...video('head')],
        touched_tests: diag ? [] : ((fo.touched_tests as string[]) ?? []),
        executor: executorOf(round),
        by: taker?.name ?? null,
        model: human ? null : typeof fo.model === 'string' ? fo.model : (task?.model ?? null),
        skills: human ? [] : roundUsedSkills(plan, runs),
        ...(diag
          ? {
              diagnosis: {
                category: diag.category,
                attempts: diag.attempts,
                next_step: diag.next_step?.trim() || null,
                verified: verdict.diagnosis_tests === true,
              },
            }
          : {}),
      },
    };
  });

  // 2. the facts, from the platform (outside any transaction)
  let mismatch: string | null = null;
  if (pending) {
    if (!pending.card.repos.length && !pending.card.diagnosis) mismatch = 'facts.no_changes';
    for (const c of pending.checks) {
      if (mismatch) break;
      if (!c.connectorId || !c.remoteId) continue;
      // a Bot's commits reach the platform only through the Git proxy (06 §16.13)
      if (!c.pushedHere) {
        mismatch = `facts.not_via_git_proxy:${c.repo}`;
        break;
      }
      const head = await withLeaseTx(db, lease, (tx) => opened(tx, sources, c.connectorId!)).then(
        (o) => o.plugin.branchHead(o.config, o.credential, c.remoteId!, c.branch),
      );
      if (head !== c.head) mismatch = `facts.head_mismatch:${c.repo}`;
    }
  }

  // 3. the check runner judges a task's change, on its own connection (06 §16.12)
  if (pending?.check)
    await recordVerdict(checker, lease.workspaceId, {
      ...pending.check,
      risk: deliveryRisk(pending.round, pending),
      mismatch,
    });

  // 4. record the outcome with the lease
  await withLeaseTx(db, lease, async (tx, ctx) => {
    // the item before the round, like a takeover, which takes the item back (takeover-service)
    await tx.execute(sql`select id from work_items where id = ${lease.workItemId} for update`);
    if (pending) {
      const fresh = (await tx.select().from(rounds).where(eq(rounds.id, pending.round.id)))[0]!;
      if (fresh.status === 'fixing' && fresh.fenceToken === pending.round.fenceToken) {
        if (mismatch) await needsHelp(tx, ctx, fresh, mismatch);
        // the Bot may not touch the tests that judge it; a person may, at the highest risk level
        else if (pending.card.touched_tests.length && pending.card.executor !== 'human') {
          await raiseToHighRisk(tx, ctx, fresh.id);
          await needsHelp(tx, ctx, fresh, 'gate.touched_existing_tests');
        } else {
          const t = await recordDelivery(tx, ctx, fresh, pending, second);
          if (evidenceDir) await noteSamePlace(tx, ctx, evidenceDir, t, pending.card);
        }
      }
    }
    await completeWork(tx, {
      workspaceId: lease.workspaceId,
      workItemId: lease.workItemId,
      leaseToken: lease.leaseToken,
      fence: lease.fence,
    });
  });
}

/**
 * What the round's AI steps used, each version once (the latest finished run of each step). A delivery
 * kept from an earlier round brings what it was made with; acceptance tests kept from one do not.
 */
function roundUsedSkills(plan: Plan, runs: (typeof nodeRuns.$inferSelect)[]): UsedSkill[] {
  const seen = new Map<string, UsedSkill>();
  for (const n of plan.nodes.filter((x) => isAiTaskNode(x.node_kind))) {
    const run = runs.find(
      (r) =>
        r.nodeKey === n.key &&
        (r.status === 'done' ||
          (r.status === 'skipped_inherited' && n.node_kind !== 'acceptance_test')),
    );
    for (const u of (run?.usedSkillVersions ?? []) as UsedSkill[])
      if (!seen.has(u.version_id)) seen.set(u.version_id, u);
  }
  return [...seen.values()];
}

/** A delivery's review level: the project's rules, then what the round went through before. */
function deliveryRisk(
  round: typeof rounds.$inferSelect,
  p: Pending,
): { level: RiskLevel; reasons: string[] } {
  const noCode = !!p.card.diagnosis;
  // closing without a change is a person's judgement, never the quick review of small changes (L0)
  const risk: { level: RiskLevel; reasons: string[] } = noCode
    ? { level: 'L1', reasons: ['no_code_fix'] }
    : riskOf(p.card.repos, p.card.touched_tests, p.rules, p.check?.acceptance?.tests);
  // the round was stopped for its tests before: whatever it delivers now is looked at closely
  if (!noCode && round.riskLevel === 'L2') {
    risk.level = 'L2';
    risk.reasons.push(STOPPED_FOR_TESTS);
  }
  // a check did not hold and the template lets it through: not a quick review either
  if (p.card.failed_checks?.length && risk.level === 'L0') {
    risk.level = 'L1';
    risk.reasons.push('checks_failed');
  }
  return risk;
}

async function recordDelivery(
  tx: Tx,
  ctx: ActorCtx,
  round: typeof rounds.$inferSelect,
  p: Pending,
  second?: SecondReviewSettings,
) {
  const noCode = !!p.card.diagnosis;
  const risk = deliveryRisk(round, p);
  const failed = p.card.failed_checks ?? [];
  const digest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        repos: p.card.repos.map((r) => [r.repo, r.head_sha]),
        root_cause: p.card.root_cause,
        checks: p.card.checks,
        ...(noCode ? { summary: p.card.summary, diagnosis: p.card.diagnosis } : {}),
      }),
    )
    .digest('hex');
  const card: DeliveryCard = {
    ...p.card,
    delivered_at: new Date().toISOString(),
    risk_level: risk.level,
    risk_reasons: risk.reasons,
    delivery_digest: digest,
  };
  for (const c of p.checks) {
    const f = p.card.repos.find((r) => r.repo === c.repo)!;
    await insertRow(tx, ctx, roundRepoSlices, {
      projectId: round.projectId,
      roundId: round.id,
      repoId: c.repoId,
      branch: f.branch,
      startSha: f.base_sha,
      headSha: f.head_sha,
    });
  }
  const check = await insertRow(tx, ctx, verifyRuns, {
    projectId: round.projectId,
    roundId: round.id,
    nodeRunId: p.verifyNodeRunId,
    isolationTier: p.verifyIsolation,
    verdict: p.verdict,
    digests: p.digests,
    passed: !failed.length,
    attestation: p.attestation,
  });
  await updateRow(tx, ctx, rounds, round.id, {
    status: 'delivered',
    deliveryMode: noCode ? 'no_code_fix' : 'code_fix',
    deliveryPayload: card,
    deliveryDigest: digest,
    riskLevel: risk.level,
  } as never);
  if (!noCode) await queueSecondReview(tx, ctx, second, check.id);
  const t = await updateRow(tx, ctx, tickets, round.ticketId, { status: 'in_review' } as never);
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: t.id,
    op: 'upsert',
    rev: t.rev,
    projectId: t.projectId,
    row: ticketSummary(t),
  });
  // what it had stopped for came, and it went on by itself: nobody clicks 重试 then
  await settleTicketNotices(tx, ctx, t.id, { events: ['round_needs_help'] });
  for (const a of await tx.select().from(ticketAssignees).where(eq(ticketAssignees.ticketId, t.id)))
    await tellRoundDelivered(tx, ctx, a.userId, {
      ticket: noticeOf(t),
      roundId: round.id,
      failed: failed.length,
      noCode,
    });
  // could not reproduce it: now the reporter is asked for what the report leaves out (§16.20.1 U6)
  if (p.card.diagnosis?.category === 'not_reproduced') await askReporterTx(tx, ctx, t.id);
  else await closeInfoRequestsTx(tx, ctx, t.id);
  return t;
}
