// Dock「发布」(docs/02「两个入口一份内容」, docs/06 §3.3): every ticket's releases as one list. A row is
// one approved round going to one environment; where it stands and whether it waits on the caller are
// computed on each read from the flow's node runs, MRs, release tasks and test records.
import {
  DELIVERY_STEPS,
  approvalStage,
  deliveryStepKey,
  releaseAsk,
  releaseSteps,
  type DeliveryStages,
  type ReleaseAsk,
  type ReleaseList,
  type ReleaseRow,
  type ReleaseRowState,
  type ReleaseStage,
  type WorkflowNode,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { SNAPSHOT_READ, type Db, type Tx } from '../db/client.ts';
import {
  bundles,
  environments,
  flowInstances,
  mergeRequests,
  nodeRuns,
  releaseTasks,
  repoTargets,
  repos,
  reviews,
  rollbacks,
  rounds,
  testRecords,
  ticketAssignees,
  tickets,
  users,
  type ActorPolicy,
} from '../db/schema/index.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { allowed, cfgOf, deliveryTarget, mrReviewers, starters } from './delivery-service.ts';
import { planStages, stagesOf } from './delivery-stages.ts';
import { inWorkspace } from './iam-service.ts';
import { conflictOf } from './merge-cleanup.ts';
import { ticketNo } from './ticket-service.ts';
import { withinTickets } from '../repo/ticket-repo.ts';
import { ticketsRolledBack } from '../repo/ticket-repo.ts';

/** The newest delivery flows listed; older releases stay reachable from their ticket. */
const LIMIT = 200;
/** Every flow of the tickets asked about: a bound no list of tickets being released comes near. */
const WITHIN_LIMIT = 50_000;

type Ticket = typeof tickets.$inferSelect;

interface Run {
  status: string;
  attemptNo: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  structuredOutput?: unknown;
}

/** What one stage of one flow looks like, before knowing who is asking. */
interface Facts {
  state: ReleaseRowState;
  step: number | null;
  stepsDone: number;
}

/**
 * Where a stage stands, from the latest run of each of its nodes. The template may leave steps out
 * or skip them by condition (06 §5.1a): those count as done, and a test stage without a retest is
 * done once it is released.
 */
function standing(o: {
  stage: ReleaseStage;
  stages: DeliveryStages;
  flowStatus: string;
  plan: Plan;
  runs: Map<string, Run>;
  rejectedMr: boolean;
  /** the stage's merge ran into its target branch */
  conflict: boolean;
  taskStatus: string | null;
  /** an approval step of the template (人工确认) in this stage waits on its approvers */
  approval: boolean;
}): Facts {
  const groups = releaseSteps(o.stage, o.stages);
  const has = (k: string) => o.plan.nodes.some((n) => deliveryStepKey(n.key) === k && !n.skip);
  const status = (k: string) => {
    if (!has(k)) return 'done';
    const r = o.runs.get(k);
    const s = r?.status ?? 'pending';
    // a merge refused for a conflict is no failure to retry: the trial runs again, or the next round
    if (s === 'failed' && conflictOf(k, s, r?.structuredOutput)) return 'cancelled';
    return s === 'skipped' || s === 'skipped_inherited' ? 'done' : s;
  };
  const done = groups.map((ks) => ks.every((k) => status(k) === 'done'));
  const at = (state: ReleaseRowState, step: number | null = null): Facts => ({
    state,
    step,
    stepsDone: done.filter(Boolean).length,
  });
  if (o.approval && o.flowStatus === 'running') return at('approval');
  // a stage that got as far as its goal stays that way, whatever happens to the flow later
  if (o.stage === 'test' && has('retest') && status('retest') === 'done')
    return at('retest_passed');
  if ((o.stage === 'production' || !has('retest')) && done.every(Boolean)) return at('effective');
  if (o.taskStatus === 'retest_rejected') return at('retest_rejected');
  if (o.flowStatus !== 'running')
    return at(
      o.rejectedMr
        ? 'review_rejected'
        : o.stage === 'production' && o.conflict
          ? 'main_conflict'
          : 'cancelled',
    );
  const failed = groups.findIndex((ks) => ks.some((k) => status(k) === 'failed'));
  if (failed >= 0) return at('failed', failed);
  if (o.taskStatus === 'stale_needs_upgrade') return at('stale');
  if (o.stage === 'test' && status('retest') === 'waiting_human') return at('pending_retest');
  if (o.stage === 'production' && status('main_request') === 'waiting_human')
    return at('main_request');
  const review = o.stage === 'test' ? 'test_mr_review' : 'main_mr_review';
  if (status(review) === 'waiting_human')
    return at(
      'merge_review',
      groups.findIndex((ks) => ks.includes(review)),
    );
  if (o.stage === 'production' && status('prod_request') === 'waiting_human')
    return at('release_ready');
  const next = done.indexOf(false);
  // every step of the test stage passed and the retest gate is about to open
  return at('releasing', next < 0 ? groups.length - 1 : next);
}

const ORDER = ['failed', 'waiting_human', 'running', 'pending', 'cancelled'];

/**
 * The latest run of each step. A cross-repo bundle runs a step once per unit (`<step>@<repo>`): the
 * step stands where its least advanced unit does — failed or waiting first, done only when every
 * unit is (06 §7.4.3).
 */
function stepRuns(plan: Plan, runs: (Run & { nodeKey: string })[]) {
  const latest = new Map<string, Run>();
  for (const r of runs)
    if (r.attemptNo >= (latest.get(r.nodeKey)?.attemptNo ?? 0)) latest.set(r.nodeKey, r);
  const out = new Map<string, Run>();
  for (const n of plan.nodes) {
    const step = deliveryStepKey(n.key);
    if (step === n.key) {
      const r = latest.get(n.key);
      if (r) out.set(step, r);
      continue;
    }
    const r: Run = latest.get(n.key) ?? {
      status: 'pending',
      attemptNo: 0,
      startedAt: null,
      finishedAt: null,
    };
    const was = out.get(step);
    if (!was) out.set(step, r);
    else {
      const rank = (x: Run) => {
        const i = ORDER.indexOf(x.status);
        return i < 0 ? ORDER.length : i;
      };
      out.set(step, rank(r) < rank(was) ? r : was);
    }
  }
  return out;
}

const FINISHED: ReleaseRowState[] = [
  'retest_passed',
  'effective',
  'review_rejected',
  'retest_rejected',
  'main_conflict',
  'cancelled',
];

export function releaseList(db: Db, userId: string, ws: string): Promise<ReleaseList> {
  return inWorkspace(db, userId, ws, (tx) => releaseRows(tx, userId), SNAPSHOT_READ);
}

/** What each ticket's release waits for the caller to do: the rows 「发布」 lists as waiting for them. */
export async function releaseAsksOf(tx: Tx, userId: string): Promise<Map<string, ReleaseAsk>> {
  // a release only goes on while its ticket is approved: the finished ones are not worked out
  const going = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where(and(eq(tickets.status, 'approved'), isNull(tickets.deletedAt)));
  const out = new Map<string, ReleaseAsk>();
  if (!going.length) return out;
  const { items } = await releaseRows(
    tx,
    userId,
    going.map((x) => x.id),
  );
  for (const x of items) {
    const ask = x.group === 'waiting' && !out.has(x.ticket_id) ? releaseAsk(x) : null;
    if (ask) out.set(x.ticket_id, ask);
  }
  return out;
}

export async function releaseRows(tx: Tx, userId: string, within?: string[]): Promise<ReleaseList> {
  // asked about certain tickets: none of theirs is left out, or what waits for someone goes unsaid
  const most = within ? WITHIN_LIMIT : LIMIT;
  const found = await tx
    .select({ f: flowInstances, t: tickets, roundNo: rounds.roundNo })
    .from(flowInstances)
    .innerJoin(tickets, eq(tickets.id, flowInstances.ticketId))
    .innerJoin(rounds, eq(rounds.id, flowInstances.roundId))
    .where(
      and(eq(flowInstances.kind, 'delivery'), withinTickets(within), isNull(tickets.deletedAt)),
    )
    .orderBy(desc(flowInstances.updatedAt))
    .limit(most + 1);
  const flows = found.slice(0, most);
  const notStarted = await approvedNotStarted(tx, most, within);
  const ticketIds = [...flows.map((x) => x.t.id), ...notStarted.map((x) => x.t.id)];
  const assignees = ticketIds.length
    ? await tx
        .select({ ticketId: ticketAssignees.ticketId, userId: ticketAssignees.userId })
        .from(ticketAssignees)
        .where(inArray(ticketAssignees.ticketId, ticketIds))
        .orderBy(asc(ticketAssignees.createdAt))
    : [];
  const assigneesOf = (id: string) =>
    assignees.filter((a) => a.ticketId === id).map((a) => a.userId);

  /**
   * Whether a step is the caller's to do: the policy names them. Under "anyone" it is listed
   * only for the assignee, who carries the release (never for everyone who happens to be able).
   */
  const theirs = async (p: ActorPolicy, t: Ticket, permission: string) => {
    const assigned = assigneesOf(t.id).includes(userId);
    if (p.type === 'anyone') return assigned && (await allowed(tx, userId, p, t, permission));
    return allowed(tx, userId, p, t, permission);
  };

  const flowIds = flows.map((x) => x.f.id);
  const runs = flowIds.length
    ? await tx.select().from(nodeRuns).where(inArray(nodeRuns.flowInstanceId, flowIds))
    : [];
  const tasks = flowIds.length
    ? await tx
        .select({ rt: releaseTasks, env: environments.name, repo: repos.path })
        .from(releaseTasks)
        .innerJoin(environments, eq(environments.id, releaseTasks.environmentId))
        .innerJoin(repos, eq(repos.id, releaseTasks.repoId))
        .where(inArray(releaseTasks.flowInstanceId, flowIds))
        .orderBy(asc(releaseTasks.createdAt))
    : [];
  const records = tasks.length
    ? await tx
        .select()
        .from(testRecords)
        .where(
          and(
            inArray(
              testRecords.releaseTaskId,
              tasks.map((x) => x.rt.id),
            ),
            isNull(testRecords.deletedAt),
          ),
        )
    : [];
  const rejected = flowIds.length
    ? await tx
        .select({ flowId: mergeRequests.flowInstanceId, direction: mergeRequests.direction })
        .from(mergeRequests)
        .where(
          and(inArray(mergeRequests.flowInstanceId, flowIds), eq(mergeRequests.state, 'rejected')),
        )
    : [];
  const bundleRows = flowIds.length
    ? await tx
        .select({
          flowId: bundles.flowInstanceId,
          envId: bundles.environmentId,
          seqNo: bundles.seqNo,
        })
        .from(bundles)
        .where(and(inArray(bundles.flowInstanceId, flowIds), isNull(bundles.deletedAt)))
    : [];
  const projectIds = [...new Set([...flows, ...notStarted].map((x) => x.t.projectId))];
  const targets = projectIds.length
    ? await tx
        .select()
        .from(repoTargets)
        .where(inArray(repoTargets.projectId, projectIds))
        .orderBy(sql`${repoTargets.deletedAt} desc nulls first`)
    : [];
  const envs = projectIds.length
    ? await tx
        .select()
        .from(environments)
        .where(and(inArray(environments.projectId, projectIds), isNull(environments.deletedAt)))
        .orderBy(asc(environments.sortOrder), asc(environments.createdAt))
    : [];

  // effective on production and taken off by an emergency rollback since (as the ticket list says)
  const rolledBack = await ticketsRolledBack(tx, [...new Set(flows.map((x) => x.t.id))]);
  const prodEnvIds = envs.filter((e) => e.envTier === 'production').map((e) => e.id);
  const lastRollbacks =
    rolledBack.size && prodEnvIds.length
      ? await tx
          .select()
          .from(rollbacks)
          .where(and(inArray(rollbacks.environmentId, prodEnvIds), eq(rollbacks.status, 'done')))
          .orderBy(desc(rollbacks.finishedAt))
      : [];
  const rolledBackOf = (ticketId: string, envId: string | undefined) => {
    const r = rolledBack.has(ticketId)
      ? lastRollbacks.find((x) => x.environmentId === envId)
      : undefined;
    return r?.finishedAt
      ? {
          version: (r.targetSnapshot as { version?: string | null } | null)?.version ?? null,
          operator_id: r.operatorId,
          at: r.finishedAt.toISOString(),
        }
      : null;
  };

  const items: ReleaseRow[] = [];
  const base = (t: Ticket, roundNo: number, stage: ReleaseStage, stages: DeliveryStages) => ({
    key: `${t.id}:${roundNo}:${stage}`,
    ticket_id: t.id,
    ticket_no: ticketNo(t),
    ticket_title: t.title,
    round_no: roundNo,
    stage,
    stages,
    assignee_id: assigneesOf(t.id)[0] ?? null,
  });

  for (const { f, t, roundNo } of flows) {
    const plan = f.plan as Plan;
    const stages = planStages(plan);
    const latest = stepRuns(
      plan,
      runs.filter((r) => r.flowInstanceId === f.id),
    );
    const assigned = assigneesOf(t.id).includes(userId);
    const testerId = cfgOf(plan.nodes.find((n) => n.key === 'retest')).tester_id ?? null;
    const configOf = (key: string) => cfgOf(plan.nodes.find((n) => deliveryStepKey(n.key) === key));
    const taskIn = (envId: string | null) =>
      tasks.filter((x) => x.rt.flowInstanceId === f.id && x.rt.environmentId === envId).at(-1);
    const testTask = taskIn(configOf('test_build').env_id);
    // an approval step (人工确认) waiting now, and the stage it holds up
    const gate =
      f.status === 'running'
        ? plan.nodes.find(
            (n) =>
              cfgOf(n).stage === 'approval' &&
              latest.get(deliveryStepKey(n.key))?.status === 'waiting_human',
          )
        : undefined;
    const gateStage = gate
      ? approvalStage(
          plan.nodes.map((n) => n.key),
          gate.key,
        )
      : null;
    const record = records.find((r) => r.releaseTaskId === testTask?.rt.id);
    for (const stage of ['test', 'production'] as const) {
      // a flow with no release has no build: its merge step carries the same settings
      const node = configOf(
        stage === 'test' ? 'test_build' : stages.production ? 'prod_build' : 'main_mr_review',
      );
      const task = stage === 'test' ? testTask : taskIn(node.env_id);
      const mr = stage === 'test' ? 'test' : 'main';
      const conflict = [`${mr}_mr_trial`, `${mr}_mr_merge`].some((k) => {
        const r = latest.get(k);
        return !!r && !!conflictOf(k, r.status, r.structuredOutput);
      });
      // production starts to exist when the merge back or production itself can be asked for, or it
      // ran into main, or an approval before it waits; with no test stage it is the whole delivery, there from the start
      if (
        !task &&
        (stage === 'test' ||
          (stages.test &&
            gateStage !== 'production' &&
            (f.status === 'running'
              ? !['main_request', 'prod_request'].some(
                  (k) => latest.get(k)?.status === 'waiting_human',
                )
              : !conflict)))
      )
        continue;
      const s = standing({
        stage,
        stages,
        flowStatus: f.status,
        plan,
        runs: latest,
        rejectedMr: rejected.some(
          (m) => m.flowId === f.id && m.direction === (stage === 'test' ? 'to_env' : 'to_main'),
        ),
        conflict,
        taskStatus: task?.rt.status ?? null,
        approval: gateStage === stage,
      });
      const targetOf = (repoId: string | undefined) =>
        targets.find((x) => x.projectId === t.projectId && x.repoId === repoId);
      // each repo's MR waits on its own reviewers; a bundle reviews them one after another
      const reviewing = cfgOf(
        plan.nodes.find(
          (n) =>
            deliveryStepKey(n.key) === `${mr}_mr_review` &&
            runs.some(
              (r) =>
                r.flowInstanceId === f.id && r.nodeKey === n.key && r.status === 'waiting_human',
            ),
        ),
      );
      const reviewed = s.state === 'merge_review' ? targetOf(reviewing.repo_id) : undefined;
      const reviewers = reviewed ? mrReviewers(reviewed, reviewing.direction) : null;
      const releaser = targetOf(configOf('prod_request').repo_id)?.prodDeployers;
      let waiting = false;
      if (reviewers)
        // like the ticket list: a review open to "anyone" waits on nobody in particular
        waiting =
          reviewers.type !== 'anyone' &&
          (await allowed(tx, userId, reviewers, t, 'core:tickets:review'));
      else if (s.state === 'pending_retest') waiting = record?.testerId === userId;
      else if (s.state === 'main_request') waiting = assigned;
      else if (s.state === 'approval' && gate)
        waiting = await theirs(
          cfgOf(gate).approvers ?? { type: 'anyone' },
          t,
          cfgOf(gate).step === 'upgrade_review' ? 'core:tickets:review' : 'core:releases:run',
        );
      else if (s.state === 'release_ready' && releaser)
        waiting = await theirs(releaser, t, 'core:releases:run');
      const mine = assigned || waiting || task?.rt.triggeredBy === userId || testerId === userId;
      const steps = DELIVERY_STEPS[stage]
        .flat()
        .concat(stage === 'test' ? ['retest'] : ['main_request', 'prod_request'])
        .concat(gate && gateStage === stage ? [deliveryStepKey(gate.key)] : []);
      // a bundle runs a step once per repo: the last one tells when the row moved
      const moved = runs
        .filter((r) => r.flowInstanceId === f.id && steps.includes(deliveryStepKey(r.nodeKey)))
        .flatMap((r) => [r.startedAt, r.finishedAt])
        .filter((x): x is Date => !!x)
        .map((x) => x.getTime());
      const started = task?.rt.createdAt ?? f.createdAt;
      items.push({
        ...base(t, roundNo, stage, stages),
        environment_name: task?.env ?? envs.find((e) => e.id === node.env_id)?.name ?? null,
        repo: task?.repo ?? null,
        version: task?.rt.version ?? null,
        bundle_no: (() => {
          const b = bundleRows.find((x) => x.flowId === f.id && x.envId === node.env_id);
          return b ? `B-${b.seqNo}` : null;
        })(),
        group: FINISHED.includes(s.state) ? 'done' : waiting ? 'waiting' : 'running',
        state: s.state,
        step: s.step,
        steps_done: s.stepsDone,
        mine,
        conflict,
        // before the merge back is asked for, the row is about whoever passed the retest
        person_id: task?.rt.triggeredBy ?? record?.testerId ?? null,
        reviewers,
        tester_id: record?.testerId ?? testerId,
        rolled_back:
          stage === 'production' && s.state === 'effective'
            ? rolledBackOf(t.id, task?.rt.environmentId)
            : null,
        at:
          FINISHED.includes(s.state) || !task
            ? new Date(Math.max(started.getTime(), ...moved)).toISOString()
            : started.toISOString(),
      });
    }
  }

  // approved and not released yet: the release record appears as soon as the review passes
  const versions = new Map<string, WorkflowNode[]>();
  for (const { t, round, approvedAt } of notStarted) {
    const roundNo = round.roundNo;
    const stages = await stagesOf(tx, t, round, versions);
    // the environment it goes to first; none when the flow ends at the merge into main
    const tier = stages.test ? 'test_gate' : stages.production ? 'production' : null;
    const assigned = assigneesOf(t.id).includes(userId);
    // the same repo as the release tab goes by; with no test stage it is the assignees whichever it is
    const about = stages.test ? await deliveryTarget(tx, t, stages) : null;
    const waiting = about
      ? await theirs(starters(about.target, true), t, 'core:releases:run')
      : await theirs({ type: 'assignee' }, t, 'core:releases:run');
    items.push({
      ...base(t, roundNo, stages.test ? 'test' : 'production', stages),
      environment_name:
        envs.find((e) => e.projectId === t.projectId && e.envTier === tier)?.name ?? null,
      repo: null,
      version: null,
      bundle_no: null,
      group: waiting ? 'waiting' : 'running',
      conflict: false,
      state: 'before',
      step: null,
      steps_done: 0,
      mine: assigned || waiting,
      person_id: assigneesOf(t.id)[0] ?? null,
      reviewers: null,
      tester_id: null,
      rolled_back: null,
      at: approvedAt.toISOString(),
    });
  }

  items.sort((a, b) => b.at.localeCompare(a.at));
  const ids = [
    ...new Set(
      items.flatMap((x) => [
        x.person_id,
        x.assignee_id,
        x.tester_id,
        x.rolled_back?.operator_id,
        ...(x.reviewers?.users ?? []),
      ]),
    ),
  ].filter((x): x is string => !!x);
  const people = ids.length
    ? await tx
        .select({ id: users.id, name: users.displayName })
        .from(users)
        .where(inArray(users.id, ids))
    : [];
  return {
    items,
    next_cursor: null,
    has_more: found.length > most,
    people: Object.fromEntries(people.map((p) => [p.id, p.name])),
  };
}

/** Approved tickets whose current round has no delivery flow yet. */
async function approvedNotStarted(tx: Tx, most: number, within?: string[]) {
  return tx
    .select({
      t: tickets,
      round: rounds,
      approvedAt: reviews.createdAt,
    })
    .from(tickets)
    .innerJoin(
      rounds,
      and(eq(rounds.ticketId, tickets.id), eq(rounds.roundNo, tickets.currentRound)),
    )
    .innerJoin(reviews, and(eq(reviews.roundId, rounds.id), eq(reviews.result, 'approved')))
    .where(
      and(
        eq(tickets.status, 'approved'),
        withinTickets(within),
        isNull(tickets.deletedAt),
        sql`not exists (select 1 from flow_instances fi
              where fi.round_id = ${rounds.id} and fi.kind = 'delivery')`,
      ),
    )
    .orderBy(desc(tickets.updatedAt))
    .limit(most);
}
