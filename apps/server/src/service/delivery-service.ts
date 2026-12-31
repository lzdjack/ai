// The delivery segment of a ticket (docs/06 §3.3, §2.6, §6.3–§6.5, §7.1–§7.4; 05 steps 5–12).
//
// 「发布到测试环境」 starts one delivery flow for the approved round. Its frozen plan is the delivery
// segment of the workflow version the round bound, step by step in the template's order, one node
// per piece of work so every piece has its own node run, its own executor and its own retry
// (06 §3.3 table, §5.1a, compiled):
//
//   test release:  MR open (cc-sys) → MR review (person; passes by itself when the ticket's reviewer
//                  is one and passed the very same diff, 06 §16.20.1 U9) → merge (release executor, reviewer's
//                  account) → build (build sandbox) → publish → release → verify (release executor,
//                  clicker's account) → notify (cc-sys) → retest, when the step asks for one
//   merge to main: the assignee asks to merge back (only after a test release) → MR open → review
//                  → merge; one that leads straight to production after a test is part of that
//                  one click instead
//   approval:      a person in charge lets it go on or sends it back
//   production:    a production releaser clicks (gates computed now) → build on main → publish →
//                  release → verify → notify
//
// A step whose condition does not hold is compiled as skipped. Steps with outside effects never
// retry by themselves: a failure holds the flow until a person clicks 「从这一步重试」 (advance()
// hold_on_fail), and the retry reads back first. Sending back to an execution step cancels the flow
// and starts the next round on the same fix/ branch; sending a retest or approval back to the test
// release rebuilds it in place, in the same round.
import { reasonText } from '@cloudcraft/core-protocol';
import { assertUnsure, settleStep } from './plugin-waits.ts';
import {
  deliveryStepKey,
  failedCheckText,
  KERNEL_COMMAND,
  maskSecrets,
  grants,
  isApproval,
  isCodeReview,
  isMainMerge,
  isProdRelease,
  isTestRelease,
  runWhenMatches,
  stepByStep,
  workflowChain,
  type AfterApprove,
  type ApprovalRecordView,
  type BundleUnitRole,
  type BundleView,
  type UnitUpgrade,
  type DeliveryCard,
  type DeliveryNodeView,
  type DeliverySetupGap,
  type DeliveryStages,
  type DeliveryView,
  type DeliveryWaitReason,
  type EnvRollback,
  type RollbackVerification,
  type StartedTestRelease,
  type RunWhenFacts,
  type StartTestReleaseRequest,
  type WorkflowGraph,
  type WorkflowNode,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  SNAPSHOT_READ,
  withLeaseTx,
  type ActorCtx,
  type Db,
  type Lease,
  type Tx,
} from '../db/client.ts';
import {
  bundles,
  connectors,
  environments,
  flowInstances,
  mergeRequests,
  nodeRuns,
  releaseConfigs,
  releaseSteps,
  releaseTasks,
  repoTargets,
  repos,
  reviews,
  rollbacks,
  roundRepoSlices,
  rounds,
  testRecords,
  ticketAssignees,
  tickets,
  users,
  workItems,
  workspaceMembers,
  type ActorPolicy,
} from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import {
  PLAN_SCHEMA_VERSION,
  type Plan,
  type PlanNode,
  type PlanSkip,
} from '../orchestrator/advance.ts';
import {
  BOT_STEP,
  RELEASE_STEP,
  RUN_NODE,
  pgOrchestrator,
  workKindFor,
} from '../orchestrator/flow.ts';
import { pushedThroughProxy } from '../repo/git-push-repo.ts';
import { releaseExecutorState } from '../repo/runner-repo.ts';
import { claimWork, completeWork } from '../orchestrator/queue.ts';
import { publish } from './changes.ts';
import { inPlan, planStages, retestPlanned, roundStages, stagesOf } from './delivery-stages.ts';
import { policiesOf } from './scoped-config-service.ts';
import { conflictOf, queueMrCleanup, retireMergeRequests, runMrCleanups } from './merge-cleanup.ts';
import { assertNotRecalled } from './source-recall-service.ts';
import { ApiFailure } from './errors.ts';
import { namedIn } from './named.ts';
import { tr } from './i18n.ts';
import { deniedTo, inWorkspace, permissionsOf } from './iam-service.ts';
import { noteCorrection } from './learning-service.ts';
import { notify, settleTicketNotices } from './notify-service.ts';
import { accountsMissing, personalAccountOf } from './personal-accounts.ts';
import { opened, projectRepoGraph, type SourceSettings } from './source-service.ts';
import { emitEvent, reposOf } from './plugin-event-service.ts';
import { askedBySteps } from './plugin-run-service.ts';
import {
  eventSubject,
  pickRestart,
  restartRound,
  ticketNo,
  ticketSummary,
} from './ticket-service.ts';
import {
  pluginStepConfig,
  restartChoices,
  roundConditions,
  type RestartAt,
} from './workflow-compile.ts';
import { graphOfVersion } from './workflow-service.ts';
import { tellUsable } from './round-notice.ts';

export type Stage = 'test' | 'retest' | 'main' | 'production' | 'approval' | 'plugin';

/**
 * What a delivery node's frozen config holds: the repo it is about — the target, or in a cross-repo
 * bundle the unit (06 §7.4.3) — and the stage's environment.
 */
export interface DeliveryNodeConfig {
  stage: Stage;
  /**
   * cr_merge: trial (merged in a scratch clone first, 06 §6.5) / open / review / merge; prod_request: request; approval: approve, or upgrade_review (a
   * Bot's dependency upgrade sent to code review, 04 §5 rule 3); a bundle unit's relay (it waits for
   * someone allowed to release it, rule 4); package_publish / dep_upgrade (rules 2, 3)
   */
  step?:
    | 'trial'
    | 'open'
    | 'review'
    | 'merge'
    | 'request'
    | 'approve'
    | 'upgrade_review'
    | 'relay'
    | 'pkg_publish'
    | 'dep_upgrade';
  /** the step of the workflow template the node belongs to */
  template_key: string;
  slot?: 'build' | 'publish' | 'release' | 'verify' | 'notify';
  /** a command release's publish / release / verify: done by a Bot executor (06 §12.5) */
  by_command?: boolean;
  /** cr_merge direction */
  direction?: 'to_env' | 'to_main';
  repo_id: string;
  /** the environment of this stage */
  env_id: string | null;
  /** release steps only: where the repo is released (provider and target, 06 §2.4) */
  release_config_id?: string | null;
  tester_id?: string;
  /** retest: not by who reported the ticket or works on it (06 §5.1a retest_by) */
  other_tester?: true;
  /** approval: who may let it go on (06 §2.4 actor policy); default anyone who may release */
  approvers?: ActorPolicy;
  /** approval: the template step's description, shown on the approval card */
  description?: string;
  /** plugin_step: which tool of which plugin (06 §12.2) */
  plugin_id?: string;
  step_id?: string;
  arguments?: Record<string, unknown>;
  /** a bundle's per-unit node: what the unit does */
  unit?: BundleUnitRole;
  /** a bundle's MR to the test environment: the unit's test branch */
  target_branch?: string;
  /** cr_merge open: the template takes every step by hand, so the MR waits for its reviewers (U9) */
  by_hand?: true;
  /** dep_upgrade: the package units whose published versions the unit is upgraded to */
  bumps?: string[];
}

/** A release unit of a cross-repo bundle as compiled into the plan (dependency order). */
export interface DeliveryUnit {
  repo_id: string;
  repo: string;
  role: BundleUnitRole;
  /** units of the bundle it links to or depends on by version (directly or not): released before it */
  after: string[];
  /** package units it depends on by version: the Bot upgrades them on its fix/ branch (04 §5) */
  bumps: string[];
  /** the unit's release settings; null: only merged */
  release_config_id: string | null;
  test_branch: string;
}

/** A unit's node key (`<step>@<repo id>`); steps of the whole delivery keep the plain key. */
const unitKey = (step: string, u?: DeliveryUnit) => (u ? `${step}@${u.repo_id}` : step);

export const cfgOf = (n: PlanNode | undefined) =>
  (n?.config ?? {}) as unknown as DeliveryNodeConfig;

const RELEASE_SLOTS = ['build', 'publish', 'release', 'verify', 'notify'] as const;

/**
 * The delivery segment of the round's workflow version as a plan (06 §5.1a item 1): the steps after
 * the code review in order, each spelled out into the nodes it runs. A step whose condition does not
 * hold keeps its nodes, compiled as skipped.
 */
export function compileDelivery(o: {
  graph: WorkflowGraph;
  conditions: RunWhenFacts;
  repos: Plan['repos'];
  /** the repo the delivery is about, and its release settings when the delivery releases */
  main: { repo_id: string; release_config_id: string | null };
  testEnvId: string | null;
  prodEnvId: string | null;
  testerId: string | null;
  /** a cross-repo bundle: every unit runs its own MR and release steps, upstream first */
  units?: DeliveryUnit[];
  /** release settings whose releases are the repository's own commands (06 §12.5 command release) */
  byCommand?: ReadonlySet<string>;
}): Plan {
  // one repo: one set of nodes with no unit; a bundle: MRs of the changed units, then releases of
  // the released ones, each unit after the ones it links to (06 §7.4.3: upstream failed, downstream
  // never starts — the flow holds on the failed unit)
  const merging = o.units ? o.units.filter((u) => u.role !== 'rebuild') : [undefined];
  const releasing = o.units
    ? o.units.filter((u) => u.role !== 'library' && u.role !== 'package')
    : [undefined];
  // 04 §5 rules 2, 3: packages are published from their reviewed fix/ head, and the units depending
  // on them by version upgraded on their own fix/ branch, once, before the first MRs
  let upgraded = !o.units?.some((u) => u.role === 'package');
  const chain = workflowChain(o.graph) ?? [];
  const steps = chain.slice(chain.findIndex(isCodeReview) + 1);
  const nodes: PlanNode[] = [];
  // someone asks for the merge back only once a test release has run (05 step 10): without one the
  // passed review did
  let tested = false;
  const eachStep = stepByStep(chain);
  // steps that run in this round, plugin steps aside: is production what the merge leads straight to
  const running = steps.filter(
    (s) => s.node_kind !== 'plugin_step' && runWhenMatches(s.run_when, o.conditions),
  );
  for (const s of steps) {
    const skip: PlanSkip | undefined = runWhenMatches(s.run_when, o.conditions)
      ? undefined
      : { status: 'skipped', reason: 'run_when' };
    const node = (
      key: string,
      kind: 'auto' | 'human',
      nodeKind: string,
      c: Partial<DeliveryNodeConfig> & { stage: Stage },
      u?: DeliveryUnit,
    ): PlanNode => ({
      key,
      kind,
      node_kind: nodeKind,
      title: s.title,
      config: {
        repo_id: u?.repo_id ?? o.main.repo_id,
        ...(nodeKind === 'release_deploy'
          ? { release_config_id: u ? u.release_config_id : o.main.release_config_id }
          : {}),
        env_id:
          c.stage === 'production' || c.stage === 'main'
            ? o.prodEnvId
            : c.stage === 'approval' || c.stage === 'plugin'
              ? null
              : o.testEnvId,
        template_key: s.key,
        ...(u ? { unit: u.role } : {}),
        ...c,
      },
      // every automatic step waits for a person when it fails (06 §3.3)
      ...(kind === 'auto' ? { hold_on_fail: true } : {}),
      ...(skip ? { skip } : {}),
    });
    const upgrade = (prefix: string, stage: Stage): PlanNode[] => {
      if (upgraded) return [];
      // a skipped stage leaves it to the next one
      upgraded = !skip;
      const units = o.units ?? [];
      return [
        ...units
          .filter((u) => u.role === 'package')
          .map((u) =>
            node(
              unitKey(`${prefix}_pkg_publish`, u),
              'auto',
              'package_publish',
              {
                stage,
                step: 'pkg_publish',
              },
              u,
            ),
          ),
        ...units
          .filter((u) => u.bumps.length)
          .flatMap((u) => [
            node(
              unitKey(`${prefix}_dep_upgrade`, u),
              'auto',
              'dep_upgrade',
              {
                stage,
                step: 'dep_upgrade',
                bumps: u.bumps,
              },
              u,
            ),
            // a pure upgrade goes straight to its MR review; a template may send it to code review
            ...(s.config.upgrade_review === 'code_review'
              ? [
                  node(
                    unitKey(`gate_${prefix}_upgrade`, u),
                    'human',
                    'human_gate',
                    {
                      stage: 'approval',
                      step: 'upgrade_review',
                      approvers: { type: 'anyone' },
                    },
                    u,
                  ),
                ]
              : []),
          ]),
      ];
    };
    const mr = (prefix: string, stage: Stage, direction: 'to_env' | 'to_main') =>
      // a package reaches the environment through the registry: merged back to main only
      merging
        .filter((u) => direction === 'to_main' || u?.role !== 'package')
        .flatMap((u) => {
          const c = {
            stage,
            direction,
            ...(u && direction === 'to_env' ? { target_branch: u.test_branch } : {}),
          };
          return [
            node(unitKey(`${prefix}_mr_trial`, u), 'auto', 'cr_merge', { ...c, step: 'trial' }, u),
            node(
              unitKey(`${prefix}_mr_open`, u),
              'auto',
              'cr_merge',
              { ...c, step: 'open', ...(eachStep ? { by_hand: true as const } : {}) },
              u,
            ),
            node(
              unitKey(`${prefix}_mr_review`, u),
              'human',
              'cr_merge',
              { ...c, step: 'review' },
              u,
            ),
            node(unitKey(`${prefix}_mr_merge`, u), 'auto', 'cr_merge', { ...c, step: 'merge' }, u),
          ];
        });
    // the notice goes out once, for the whole bundle
    const release = (prefix: string, stage: Stage) => [
      ...releasing.flatMap((u) => [
        // a unit whoever started the stage may not release waits here for someone who may (rule 4)
        ...(u
          ? [
              node(
                unitKey(`${prefix}_relay`, u),
                'auto',
                'release_deploy',
                { stage, step: 'relay' },
                u,
              ),
            ]
          : []),
        ...RELEASE_SLOTS.filter((slot) => slot !== 'notify').map((slot) =>
          node(
            unitKey(`${prefix}_${slot}`, u),
            'auto',
            'release_deploy',
            {
              stage,
              slot,
              // run on a Bot executor: the environment's deploy command is the repository's code
              ...(slot !== 'build' && o.byCommand?.has((u ?? o.main).release_config_id ?? '')
                ? { by_command: true }
                : {}),
            },
            u,
          ),
        ),
      ]),
      node(`${prefix}_notify`, 'auto', 'release_deploy', { stage, slot: 'notify' }),
    ];
    if (isTestRelease(s)) {
      nodes.push(
        ...upgrade('test', 'test'),
        ...mr('test', 'test', 'to_env'),
        ...release('test', 'test'),
      );
      if (s.config.retest)
        nodes.push(
          node('retest', 'human', 'human_gate', {
            stage: 'retest',
            ...(o.testerId ? { tester_id: o.testerId } : {}),
            ...(needsOtherTester(s) ? { other_tester: true as const } : {}),
          }),
        );
      tested ||= !skip;
    } else if (s.node_kind === 'plugin_step') {
      nodes.push(
        node(`plugin_${s.key}`, 'auto', 'plugin_step', { stage: 'plugin', ...pluginStepConfig(s) }),
      );
    } else if (isApproval(s)) {
      nodes.push(
        node(`gate_${s.key}`, 'human', 'human_gate', {
          stage: 'approval',
          step: 'approve',
          approvers: (s.config.approvers as ActorPolicy | undefined) ?? { type: 'anyone' },
          ...(s.description ? { description: s.description } : {}),
        }),
      );
    } else {
      const merges = isMainMerge(s) || (isProdRelease(s) && !!s.config.merge_main);
      // 「发布到正式环境」 clicked once (06 §16.20.1 U9): it merges to main, builds and releases
      const next = running[running.indexOf(s) + 1];
      const once = tested && !eachStep && !skip && merges && (isProdRelease(s) || isProd(next));
      const askProd = () =>
        node('prod_request', 'human', 'release_deploy', { stage: 'production', step: 'request' });
      if (once) nodes.push(askProd());
      else if (tested && merges)
        nodes.push(node('main_request', 'human', 'cr_merge', { stage: 'main', step: 'request' }));
      if (merges) nodes.push(...upgrade('main', 'main'), ...mr('main', 'main', 'to_main'));
      if (isProdRelease(s)) {
        if (!nodes.some((n) => n.key === 'prod_request')) nodes.push(askProd());
        nodes.push(...release('prod', 'production'));
      }
    }
  }
  return { plan_schema_version: PLAN_SCHEMA_VERSION, repos: o.repos, nodes };
}

const isProd = (n: WorkflowNode | undefined) => !!n && isProdRelease(n);

/** The step that runs after this one (skipped steps passed over). */
const afterNode = (plan: Plan, key: string) =>
  plan.nodes.slice(plan.nodes.findIndex((n) => n.key === key) + 1).find((n) => !n.skip);

/** 「发布到正式环境」 is clicked before the merge back to main, and asks for it too (U9). */
const mergesToo = (plan: Plan) => {
  const at = (step: string) =>
    plan.nodes.findIndex((n) => deliveryStepKey(n.key) === step && !n.skip);
  return at('prod_request') >= 0 && at('prod_request') < at('main_mr_open');
};

/** The first node of this step (a bundle's first unit). */
const firstOf = (plan: Plan, step: string) =>
  plan.nodes.find((n) => deliveryStepKey(n.key) === step);

const isBundle = (plan: Plan) => plan.nodes.some((n) => n.key.includes('@'));

const bundleNo = (seq: number) => `B-${seq}`;

const releaseNo = (seq: number) => `R-${seq}`;

async function nextReleaseNo(tx: Tx, workspaceId: string, counter = 'release'): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    insert into workspace_counters (workspace_id, counter_type, next_val)
    values (${workspaceId}::uuid, ${counter}, 2)
    on conflict (workspace_id, counter_type) do update set next_val = workspace_counters.next_val + 1
    returning (next_val - 1)::int as n`);
  return r.rows[0]!.n;
}

/** The delivery flow of one round of the ticket; null when that round was never released. */
async function flowOfRound(tx: Tx, ticketId: string, roundNo: number) {
  const [x] = await tx
    .select({ f: flowInstances })
    .from(flowInstances)
    .innerJoin(rounds, eq(rounds.id, flowInstances.roundId))
    .where(
      and(
        eq(flowInstances.ticketId, ticketId),
        eq(flowInstances.kind, 'delivery'),
        eq(rounds.roundNo, roundNo),
      ),
    )
    .orderBy(desc(flowInstances.createdAt))
    .limit(1);
  return x?.f ?? null;
}

/** The ticket's latest delivery flow (one per approved round; a send-back cancels it). */
async function latestFlow(tx: Tx, ticketId: string) {
  const [f] = await tx
    .select()
    .from(flowInstances)
    .where(and(eq(flowInstances.ticketId, ticketId), eq(flowInstances.kind, 'delivery')))
    .orderBy(desc(flowInstances.createdAt))
    .limit(1);
  return f ?? null;
}

export async function lockedTicket(tx: Tx, id: string) {
  const [t] = await tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, id), isNull(tickets.deletedAt)))
    .for('update');
  if (!t) throw new ApiFailure(404, 'ticket.not_found');
  return t;
}

/** The waiting human node of the ticket's running delivery flow with this key prefix / key. */
async function waitingNode(tx: Tx, flowId: string, key: (k: string) => boolean) {
  const runs = await tx
    .select()
    .from(nodeRuns)
    .where(and(eq(nodeRuns.flowInstanceId, flowId), eq(nodeRuns.status, 'waiting_human')));
  return runs.find((r) => key(r.nodeKey)) ?? null;
}

/**
 * The unified actor policy (06 §2.4) through ActionGate: assignee, anyone holding `permission`,
 * named people, or the reporter. Never by role name.
 */
export async function allowed(
  tx: Tx,
  userId: string,
  policy: ActorPolicy,
  ticket: typeof tickets.$inferSelect,
  permission: string,
) {
  if (policy.type === 'anyone')
    return grants(await permissionsOf(tx, userId, ticket.projectId), permission);
  // whoever the policy names, a deny rule on the permission still wins (06 §2.3)
  if (await deniedTo(tx, userId, permission, ticket.projectId)) return false;
  if (policy.type === 'users') return (policy.users ?? []).includes(userId);
  if (policy.type === 'reporter') return ticket.createdBy === userId;
  const [a] = await tx
    .select({ id: ticketAssignees.id })
    .from(ticketAssignees)
    .where(and(eq(ticketAssignees.ticketId, ticket.id), eq(ticketAssignees.userId, userId)));
  return !!a;
}

/** 「另一位测试复测」: the test release asks for a retest by somebody else. */
const needsOtherTester = (n: WorkflowNode) =>
  isTestRelease(n) && !!n.config.retest && n.config.retest_by === 'other_tester';

/** Who may not retest a ticket that asks for another tester: its reporter and who works on it. */
export const ownPeople = async (tx: Tx, ticket: { id: string; createdBy: string | null }) => [
  ...new Set([
    ...(ticket.createdBy ? [ticket.createdBy] : []),
    ...(await assigneesOf(tx, ticket.id)),
  ]),
];

/** The project's test environment said by name (a page gives the id). */
export async function testEnvironmentNamed(tx: Tx, projectId: string, said: string) {
  const all = await tx
    .select({ id: environments.id, name: environments.name })
    .from(environments)
    .where(
      and(
        eq(environments.projectId, projectId),
        eq(environments.envTier, 'test_gate'),
        isNull(environments.deletedAt),
      ),
    )
    .orderBy(asc(environments.sortOrder), asc(environments.createdAt));
  return namedIn(all, said, 'delivery.environment').id;
}

/**
 * Who retests when nobody is picked (repo_targets.retest_policy): one person, never "anyone".
 * `barred`: who may not (another tester is asked for); then only the configured testers come up by
 * themselves, anyone else is picked.
 */
async function defaultTester(
  tx: Tx,
  policy: ActorPolicy | undefined,
  ticket: typeof tickets.$inferSelect,
  barred: string[] | null = null,
): Promise<string | null> {
  const users = policy?.type === 'users' ? (policy.users ?? []) : [];
  if (barred) return users.find((u) => !barred.includes(u)) ?? null;
  if (users[0]) return users[0];
  if (policy?.type === 'assignee') {
    const [a] = await tx
      .select({ userId: ticketAssignees.userId })
      .from(ticketAssignees)
      .where(eq(ticketAssignees.ticketId, ticket.id))
      .orderBy(asc(ticketAssignees.createdAt))
      .limit(1);
    if (a) return a.userId;
  }
  // a reporter no longer in the workspace is not asked (02 「停用交接」): whoever sends to test is
  if (!ticket.createdBy) return null;
  const [m] = await tx
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, ticket.createdBy),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    );
  return m ? ticket.createdBy : null;
}

type Target = typeof repoTargets.$inferSelect;

/** The release settings a release step was compiled with (kept when they are taken off later). */
async function releaseConfig(tx: Tx, c: Pick<DeliveryNodeConfig, 'release_config_id' | 'repo_id'>) {
  const [rc] = c.release_config_id
    ? await tx.select().from(releaseConfigs).where(eq(releaseConfigs.id, c.release_config_id))
    : [];
  if (rc) return rc;
  const [r] = await tx.select({ path: repos.path }).from(repos).where(eq(repos.id, c.repo_id));
  throw new ApiFailure(409, 'delivery.no_release_config', { repo: r?.path ?? '' });
}

/** The repo in this project, with who does each step there; one taken out of it since counts too. */
async function targetOf(tx: Tx, projectId: string, repoId: string): Promise<Target> {
  const [t] = await tx
    .select()
    .from(repoTargets)
    .where(and(eq(repoTargets.projectId, projectId), eq(repoTargets.repoId, repoId)))
    .orderBy(sql`${repoTargets.deletedAt} desc nulls first`)
    .limit(1);
  if (!t) throw new ApiFailure(404, 'repo.not_found');
  return t;
}

/** Who reviews an MR of this repo: into main, or into a test branch. */
export const mrReviewers = (t: Target, direction: 'to_env' | 'to_main' | undefined) =>
  direction === 'to_main' ? t.mainReviewers : t.testReviewers;

/** Of these release settings, those whose provider is the core's command release. */
async function commandReleases(tx: Tx, ids: (string | null)[]) {
  const want = ids.filter((x): x is string => !!x);
  if (!want.length) return new Set<string>();
  const rows = await tx
    .select({ id: releaseConfigs.id, pluginId: connectors.pluginId })
    .from(releaseConfigs)
    .innerJoin(connectors, eq(connectors.id, releaseConfigs.providerConnectorId))
    .where(inArray(releaseConfigs.id, want));
  return new Set(rows.filter((r) => r.pluginId === KERNEL_COMMAND).map((r) => r.id));
}

/** 409 with the connectors the caller must add their own account to (01 PC-第一次发布-配账号). */
async function needAccount(tx: Tx, userId: string, connectorIds: (string | null)[]) {
  const missing = await accountsMissing(tx, userId, connectorIds);
  if (missing.length)
    throw new ApiFailure(409, 'delivery.account_missing', { connector_ids: missing });
}

async function touchTicket(tx: Tx, ctx: ActorCtx, t: typeof tickets.$inferSelect) {
  const fresh = await updateRow(tx, ctx, tickets, t.id, {} as never);
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: fresh.id,
    op: 'upsert',
    rev: fresh.rev,
    projectId: fresh.projectId,
    row: ticketSummary(fresh),
  });
}

/** Those of `userIds` no deny rule takes `permission` from in the project: who a policy asks to act. */
async function notDenied(tx: Tx, userIds: string[], permission: string, projectId: string) {
  const out: string[] = [];
  for (const u of new Set(userIds))
    if (!(await deniedTo(tx, u, permission, projectId))) out.push(u);
  return out;
}

async function notifyAll(
  tx: Tx,
  ctx: ActorCtx,
  userIds: string[],
  n: {
    event: string;
    key: string;
    ticket: typeof tickets.$inferSelect;
    title: string;
    body?: string;
    severity?: 'normal' | 'critical';
  },
) {
  for (const u of new Set(userIds))
    await notify(tx, ctx, u, {
      eventType: n.event,
      dedupeKey: `${n.key}:${u}`,
      refType: 'ticket',
      refId: n.ticket.id,
      title: n.title,
      body: n.body ?? n.ticket.title,
      severity: n.severity,
    });
}

async function assigneesOf(tx: Tx, ticketId: string) {
  return (
    await tx
      .select({ u: ticketAssignees.userId })
      .from(ticketAssignees)
      .where(eq(ticketAssignees.ticketId, ticketId))
  ).map((x) => x.u);
}

/** The release task of a flow and stage (test / production). */
export async function stageTask(tx: Tx, flowId: string, envId: string | null, repoId?: string) {
  if (!envId) return null;
  const [rt] = await tx
    .select()
    .from(releaseTasks)
    .where(
      and(
        eq(releaseTasks.flowInstanceId, flowId),
        eq(releaseTasks.environmentId, envId),
        ...(repoId ? [eq(releaseTasks.repoId, repoId)] : []),
      ),
    )
    .orderBy(desc(releaseTasks.createdAt))
    .limit(1);
  return rt ?? null;
}

/** The bundle record of a cross-repo delivery in one environment; null for one repo. */
async function bundleOf(tx: Tx, flowId: string, envId: string | null) {
  if (!envId) return null;
  const [b] = await tx
    .select()
    .from(bundles)
    .where(
      and(
        eq(bundles.flowInstanceId, flowId),
        eq(bundles.environmentId, envId),
        isNull(bundles.deletedAt),
      ),
    );
  return b ?? null;
}

/** The latest release task of each repo the flow releases to this environment (a bundle has several). */
export async function stageTasks(tx: Tx, flowId: string, envId: string | null) {
  if (!envId) return [];
  const all = await tx
    .select()
    .from(releaseTasks)
    .where(and(eq(releaseTasks.flowInstanceId, flowId), eq(releaseTasks.environmentId, envId)))
    .orderBy(desc(releaseTasks.createdAt));
  return all.filter((rt, i) => all.findIndex((x) => x.repoId === rt.repoId) === i);
}

/** What an approved round delivers. */
interface DeliveryScope {
  /** a cross-repo bundle's units; null: one repo */
  units: DeliveryUnit[] | null;
  specs: NonNullable<Plan['repos']>;
  /**
   * the repo whose settings decide for the whole delivery (who starts it, who retests): the last
   * released one, or — nothing released — the last changed one; null: nothing of the project changed
   */
  main: { repo_id: string; release_config_id: string | null } | null;
  /** the repo without the release settings this delivery needs (its path) */
  missing: string | null;
}

/**
 * The units of an approved round (06 §7.4.3; 00 §5.2), in dependency order: each changed repo, and —
 * when the delivery releases — each repo with release settings that links to a changed one (it is
 * built and released again). A changed repo without release settings is then a library: merged, and
 * built into the repos that link to it. A delivery that only merges takes the changed repos alone,
 * whatever their release settings. One changed repo that nothing links to is no bundle (null).
 */
async function deliveryScope(
  tx: Tx,
  projectId: string,
  changed: ReadonlySet<string>,
  releases: boolean,
): Promise<DeliveryScope> {
  const { specs, links, pins } = await projectRepoGraph(tx, projectId);
  const targets = await tx
    .select({ t: repoTargets, rc: releaseConfigs, path: repos.path, access: repos.accessMode })
    .from(repoTargets)
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .leftJoin(
      releaseConfigs,
      and(eq(releaseConfigs.repoTargetId, repoTargets.id), isNull(releaseConfigs.deletedAt)),
    )
    .where(and(eq(repoTargets.projectId, projectId), isNull(repoTargets.deletedAt)));
  const of = (id: string) => targets.find((x) => x.t.repoId === id);
  // everything a repo links to, directly or not (built together from source)
  const reach = (id: string, seen = new Set<string>()): Set<string> => {
    for (const d of links[id] ?? []) if (!seen.has(d)) reach(d, seen.add(d));
    return seen;
  };
  // everything it builds on either way: links, and packages it depends on by version
  const below = (id: string, seen = new Set<string>()): Set<string> => {
    for (const d of [...(links[id] ?? []), ...(pins[id] ?? [])])
      if (!seen.has(d)) below(d, seen.add(d));
    return seen;
  };
  // a package another repo depends on by version: published, and the others upgraded to it
  const pinsChanged = (id: string) => (pins[id] ?? []).filter((d) => changed.has(d));
  const picked = specs.filter(
    (r) =>
      changed.has(r.id) ||
      (releases &&
        !!of(r.id)?.rc &&
        ([...reach(r.id)].some((d) => changed.has(d)) || pinsChanged(r.id).length > 0)),
  );
  const rcOf = (id: string) => (releases ? (of(id)?.rc?.id ?? null) : null);
  const last = picked.findLast((r) => rcOf(r.id)) ?? picked.at(-1);
  const main = last ? { repo_id: last.id, release_config_id: rcOf(last.id) } : null;
  if (!main || (picked.length === 1 && (!releases || main.release_config_id)))
    return { units: null, specs, main, missing: null };
  let missing: string | null = null;
  const units = picked.map((r): DeliveryUnit => {
    const x = of(r.id);
    const after = [...below(r.id)].filter((d) => picked.some((p) => p.id === d));
    const linkedBy = picked.some((p) => reach(p.id).has(r.id));
    const pinnedBy = picked.some((p) => (pins[p.id] ?? []).includes(r.id));
    const role: BundleUnitRole = !changed.has(r.id)
      ? pinsChanged(r.id).length
        ? 'upgrade'
        : 'rebuild'
      : !linkedBy && pinnedBy
        ? 'package'
        : !releases || x?.rc
          ? 'changed'
          : 'library';
    // a changed repo that is neither released nor built into a released one cannot be delivered:
    // the repo building on it lacks its release settings, or it does itself
    if (role === 'library' && !linkedBy) {
      const on = specs.findLast((s) => {
        const o = of(s.id);
        return o?.access === 'read_write' && !o.rc && s.id !== r.id && below(s.id).has(r.id);
      });
      missing ??= of(on?.id ?? r.id)?.path ?? r.name;
    }
    return {
      repo_id: r.id,
      repo: x?.path ?? r.name,
      role,
      after,
      bumps: role === 'package' || role === 'library' ? [] : pinsChanged(r.id),
      release_config_id: role === 'package' ? null : rcOf(r.id),
      test_branch: x?.t.testBranch ?? '',
    };
  });
  // a library has no test branch of its own in the release settings: the bundle's one by name
  const mainUnit = units.find((u) => u.repo_id === main.repo_id)!;
  if (releases && !main.release_config_id) missing ??= mainUnit.repo;
  for (const u of units) u.test_branch ||= mainUnit.test_branch;
  return { units, specs, main, missing };
}

/** The repos the ticket's current round changed. */
async function changedRepos(tx: Tx, roundId: string) {
  const rows = await tx
    .select({ id: roundRepoSlices.repoId })
    .from(roundRepoSlices)
    .where(eq(roundRepoSlices.roundId, roundId));
  return new Set(rows.map((x) => x.id));
}

/**
 * The repo whose settings decide for the ticket's delivery before it starts: as deliveryScope says
 * once the round changed something, until then the project's last released repo, or its last one.
 */
export async function deliveryTarget(
  tx: Tx,
  t: typeof tickets.$inferSelect,
  stages: DeliveryStages,
): Promise<{ target: Target; rc: typeof releaseConfigs.$inferSelect | null } | null> {
  const releases = stages.test || stages.production;
  const rows = await tx
    .select({ target: repoTargets, rc: releaseConfigs })
    .from(repoTargets)
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .leftJoin(
      releaseConfigs,
      and(eq(releaseConfigs.repoTargetId, repoTargets.id), isNull(releaseConfigs.deletedAt)),
    )
    .where(
      and(
        eq(repoTargets.projectId, t.projectId),
        isNull(repoTargets.deletedAt),
        eq(repos.accessMode, 'read_write'),
      ),
    )
    .orderBy(asc(repos.path));
  if (rows.length > 1) {
    const [round] = await tx
      .select({ id: rounds.id })
      .from(rounds)
      .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
    const changed = round ? await changedRepos(tx, round.id) : null;
    if (changed?.size)
      try {
        const { main } = await deliveryScope(tx, t.projectId, changed, releases);
        const hit = rows.find((x) => x.target.repoId === main?.repo_id);
        if (hit) return hit;
      } catch (e) {
        // a repo not read yet: the delivery says so when it is started
        if (!(e instanceof ApiFailure)) throw e;
      }
  }
  return (releases ? rows.findLast((x) => x.rc) : undefined) ?? rows.at(-1) ?? null;
}

/** A release still running in its environment (a stale one too, until it is replaced). */
const LIVE_STATUSES = ['effective', 'effective_pending_retest', 'stale_needs_upgrade'];

// ---------- 跨仓依赖升版（04 §5 rules 2–4, M2j） ----------

/** The structured output of the newest finished run of this node, or null. */
async function doneOutput(tx: Tx, flowId: string, key: string) {
  const [r] = await tx
    .select({ out: nodeRuns.structuredOutput })
    .from(nodeRuns)
    .where(
      and(
        eq(nodeRuns.flowInstanceId, flowId),
        eq(nodeRuns.nodeKey, key),
        eq(nodeRuns.status, 'done'),
      ),
    )
    .orderBy(desc(nodeRuns.attemptNo))
    .limit(1);
  return (r?.out ?? null) as Record<string, unknown> | null;
}

/** The node of this step for this unit in the plan (any stage prefix). */
const unitNode = (plan: Plan, step: string, repoId: string) =>
  plan.nodes.find((n) => n.key.endsWith(`@${repoId}`) && cfgOf(n).step === step && !n.skip);

/** What a package unit published in this delivery: {package, version, from}; null: not yet. */
export async function publishedOf(tx: Tx, flow: typeof flowInstances.$inferSelect, repoId: string) {
  const n = unitNode(flow.plan as Plan, 'pkg_publish', repoId);
  const out = n ? await doneOutput(tx, flow.id, n.key) : null;
  return out?.version
    ? {
        package: String(out.package),
        version: String(out.version),
        from: (out.from as string | null) ?? null,
      }
    : null;
}

/**
 * The head a unit's fix/ branch should be at: the Bot's dependency upgrade of this delivery when
 * there was one (it is what is merged and tested, 04 §5 rule 3), else the reviewed head of the round.
 */
export async function unitHead(tx: Tx, flow: typeof flowInstances.$inferSelect, repoId: string) {
  const n = unitNode(flow.plan as Plan, 'dep_upgrade', repoId);
  const out = n ? await doneOutput(tx, flow.id, n.key) : null;
  if (typeof out?.head_sha === 'string') return out.head_sha;
  return (await reviewedSlice(tx, flow.roundId!, repoId))?.headSha ?? null;
}

/** What the round changed in this repo, as its reviewer read it: startSha..headSha. */
export async function reviewedSlice(tx: Tx, roundId: string, repoId: string) {
  const [slice] = await tx
    .select()
    .from(roundRepoSlices)
    .where(and(eq(roundRepoSlices.roundId, roundId), eq(roundRepoSlices.repoId, repoId)));
  return slice ?? null;
}

/**
 * The unit's fix/ branch: its own slice's, or — a unit only upgraded, with no fix of its own — the
 * ticket's branch name the other repos of the round use.
 */
export async function unitBranch(tx: Tx, roundId: string, repoId: string) {
  const slices = await tx
    .select({ repoId: roundRepoSlices.repoId, branch: roundRepoSlices.branch })
    .from(roundRepoSlices)
    .where(eq(roundRepoSlices.roundId, roundId));
  return (slices.find((x) => x.repoId === repoId) ?? slices[0])?.branch ?? null;
}

/**
 * An upstream unit was released again (a package published, or a library merged into the test
 * branch): the versions of this ticket live in that environment that were built against the old
 * one are stale until upgraded and released again (04 §5 rule 2). `by`: how they depend on it.
 */
export async function markStale(
  tx: Tx,
  ctx: ActorCtx,
  flow: typeof flowInstances.$inferSelect,
  upstreamId: string,
  envId: string | null,
  by: 'link' | 'pin',
) {
  if (!envId || !flow.ticketId) return;
  const { links, pins } = await projectRepoGraph(tx, flow.projectId);
  const reach = (id: string, seen = new Set<string>()): Set<string> => {
    for (const d of links[id] ?? []) if (!seen.has(d)) reach(d, seen.add(d));
    return seen;
  };
  const downstream = Object.keys(by === 'pin' ? pins : links).filter((id) =>
    by === 'pin' ? (pins[id] ?? []).includes(upstreamId) : reach(id).has(upstreamId),
  );
  if (!downstream.length) return;
  const live = await tx
    .select({ id: releaseTasks.id })
    .from(releaseTasks)
    .where(
      and(
        eq(releaseTasks.ticketId, flow.ticketId),
        eq(releaseTasks.environmentId, envId),
        inArray(releaseTasks.repoId, downstream),
        inArray(releaseTasks.status, ['effective_pending_retest', 'effective']),
      ),
    );
  for (const x of live)
    await updateRow(tx, ctx, releaseTasks, x.id, { status: 'stale_needs_upgrade' } as never);
}

/**
 * A bundle unit's relay (04 §5 rule 4): goes on when whoever is to release it — the stage's clicker,
 * or the person who carried it on — may release it; otherwise it waits for someone who may.
 */
async function relayStep(
  tx: Tx,
  ctx: ActorCtx,
  lease: Lease,
  p: RunNodePayload,
  flow: typeof flowInstances.$inferSelect,
  node: PlanNode,
) {
  const c = cfgOf(node);
  const task = await stageTask(tx, flow.id, c.env_id, c.repo_id);
  if (!task) return finish(tx, ctx, lease, p, 'failed', 'release task missing');
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
  const rc = await releaseConfig(tx, c);
  const target = await targetOf(tx, flow.projectId, c.repo_id);
  const stage = c.stage === 'production' ? 'production' : 'test';
  const ok =
    !!task.triggeredBy &&
    (await allowed(tx, task.triggeredBy, deployers(target, stage), t!, 'core:releases:run')) &&
    !!(await personalAccountOf(tx, rc.providerConnectorId, task.triggeredBy));
  if (ok) return finish(tx, ctx, lease, p, 'done');
  const [repo] = await tx.select().from(repos).where(eq(repos.id, c.repo_id));
  return finish(tx, ctx, lease, p, 'failed', `${RELAY}${repo?.path ?? c.repo_id}`);
}

/** The error a unit waiting for someone allowed to release it holds with. */
export const RELAY = 'relay: ';

// ---------- 5 发起发测试 ----------

/**
 * What the project still has to set up before a delivery with these stages can start, in the order
 * the start refuses it. The one rule for both: the start, and the button of the release tab.
 */
function setupGaps(o: {
  stages: DeliveryStages;
  scope: DeliveryScope;
  target: Target;
  testEnv: boolean;
  prodEnv: boolean;
}): DeliverySetupGap[] {
  const { stages, scope } = o;
  return [
    ...(scope.missing ? ['no_release_config' as const] : []),
    ...(stages.test && (!o.target.testBranch || scope.units?.some((u) => !u.test_branch))
      ? ['no_test_branch' as const]
      : []),
    ...(stages.test && !o.testEnv ? ['no_test_environment' as const] : []),
    ...(stages.production && !o.prodEnv ? ['no_production_environment' as const] : []),
  ];
}

/** The same for the ticket's approved round as things stand, before anyone starts it. */
async function gapsNow(
  tx: Tx,
  t: typeof tickets.$inferSelect,
  stages: DeliveryStages,
): Promise<DeliverySetupGap[]> {
  if (!stages.test && !stages.production) return [];
  const [round] = await tx
    .select({ id: rounds.id })
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
  if (!round) return [];
  let scope: DeliveryScope;
  try {
    scope = await deliveryScope(tx, t.projectId, await changedRepos(tx, round.id), true);
  } catch (e) {
    // a repo not read yet: the delivery says so when it is started
    if (e instanceof ApiFailure) return [];
    throw e;
  }
  if (!scope.main) return [];
  const envs = await tx
    .select({ tier: environments.envTier })
    .from(environments)
    .where(and(eq(environments.projectId, t.projectId), isNull(environments.deletedAt)));
  return setupGaps({
    stages,
    scope,
    target: await targetOf(tx, t.projectId, scope.main.repo_id),
    testEnv: envs.some((e) => e.tier === 'test_gate'),
    prodEnv: envs.some((e) => e.tier === 'production'),
  });
}

/** The round `userId` passes goes on by itself, unless its workflow takes every step by hand (U9). */
const goesOn = (graph: WorkflowGraph | null) => {
  const chain = graph && workflowChain(graph);
  return !!chain && !stepByStep(chain);
};

/**
 * 通过以后自动走 (06 §16.20.1 U9): the delivery starts in the name of who passed the review, as if they
 * had clicked it. Who may not, or has no account of their own, or a project not set up: it waits for
 * the click as before, the review itself stands.
 */
export async function startApproved(tx: Tx, ctx: ActorCtx, userId: string, ticketId: string) {
  const [x] = await tx
    .select({ t: tickets, round: rounds })
    .from(tickets)
    .innerJoin(
      rounds,
      and(eq(rounds.ticketId, tickets.id), eq(rounds.roundNo, tickets.currentRound)),
    )
    .where(eq(tickets.id, ticketId));
  if (x?.t.status !== 'approved' || !x.round.workflowTemplateVersionId) return;
  if (!goesOn(await graphOfVersion(tx, x.round.workflowTemplateVersionId))) return;
  try {
    await tx.transaction(async (sp) =>
      startDelivery(
        sp,
        ctx,
        userId,
        await planDelivery(sp, userId, await lockedTicket(sp, ticketId), {
          round_no: x.round.roundNo,
        }),
      ),
    );
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
  }
}

/** What passing the round in review sets off for this reviewer, told before they click (U9). */
export async function afterApprove(
  tx: Tx,
  userId: string,
  t: typeof tickets.$inferSelect,
  round: typeof rounds.$inferSelect,
): Promise<AfterApprove> {
  const click: AfterApprove = { goes: 'click', tester_name: null, releases: false };
  const graph = round.workflowTemplateVersionId
    ? await graphOfVersion(tx, round.workflowTemplateVersionId)
    : null;
  if (!graph || !goesOn(graph)) return click;
  const steps = (workflowChain(graph) ?? []).filter((n) => n.node_kind !== 'plugin_step');
  const after = steps[steps.findIndex(isCodeReview) + 1];
  if (!after) return { ...click, goes: 'done' };
  // a person in charge comes first
  if (isApproval(after)) return click;
  const stages = await stagesOf(tx, t, round);
  let about: Awaited<ReturnType<typeof deliveryTarget>>;
  try {
    about = await deliveryTarget(tx, t, stages);
  } catch (e) {
    if (e instanceof ApiFailure) return click;
    throw e;
  }
  if (
    !about ||
    (await gapsNow(tx, t, stages)).length ||
    !(await allowed(tx, userId, starters(about.target, stages.test), t, 'core:releases:run'))
  )
    return click;
  const releases =
    stages.production &&
    (await allowed(tx, userId, deployers(about.target, 'production'), t, 'core:releases:run'));
  if (!stages.test) {
    // without a test release passing is the click that merges
    const goes = (await reviewsMrs(tx, userId, t, round.id, 'to_main')) ? 'main' : 'main_review';
    return { goes, tester_name: null, releases };
  }
  if (about.rc && (await accountsMissing(tx, userId, [about.rc.providerConnectorId])).length)
    return click;
  const retested = await retestPlanned(tx, t, round);
  const barred = await barredTesters(tx, t);
  const testerId = retested
    ? ((await defaultTester(tx, about.target.retestPolicy, t, barred)) ?? (barred ? null : userId))
    : null;
  // another tester has to be picked first
  if (retested && !testerId) return click;
  const [tester] = testerId
    ? await tx.select({ name: users.displayName }).from(users).where(eq(users.id, testerId))
    : [];
  const goes = (await reviewsMrs(tx, userId, t, round.id, 'to_env')) ? 'test' : 'test_review';
  return { goes, tester_name: tester?.name ?? null, releases };
}

/** Would every MR of this round pass with who passed it: they review each, with their own account. */
async function reviewsMrs(
  tx: Tx,
  userId: string,
  t: typeof tickets.$inferSelect,
  roundId: string,
  direction: 'to_env' | 'to_main',
) {
  for (const id of await changedRepos(tx, roundId)) {
    const [repo] = await tx.select().from(repos).where(eq(repos.id, id));
    const policy = mrReviewers(await targetOf(tx, t.projectId, id), direction);
    if (
      !(await allowed(tx, userId, policy, t, 'core:tickets:review')) ||
      (await accountsMissing(tx, userId, [repo?.connectorId ?? null])).length
    )
      return false;
  }
  return true;
}

/** The delivery of this round that is already going, if there is one. */
export async function deliveryGoing(tx: Tx, ticketId: string, roundNo: number) {
  const f = await latestFlow(tx, ticketId);
  if (f?.status !== 'running') return null;
  const [r] = await tx.select().from(rounds).where(eq(rounds.id, f.roundId!));
  return r?.roundNo === roundNo ? f.id : null;
}

/**
 * Everything the delivery of this round would do, worked out before anything starts: what stands in the
 * way is thrown. The check of 「发测试」, its confirmation card and the start itself all read this one.
 */
export async function planDelivery(
  tx: Tx,
  userId: string,
  t: typeof tickets.$inferSelect,
  req: StartTestReleaseRequest,
) {
  if ((await latestFlow(tx, t.id))?.status === 'running')
    throw new ApiFailure(409, 'delivery.already_running');
  if (t.status !== 'approved' || t.currentRound !== req.round_no)
    throw new ApiFailure(409, 'delivery.not_approved');
  // the report was withdrawn on its platform: a fixer decides first (M2k-1)
  assertNotRecalled(t);
  const [round] = await tx
    .select()
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, req.round_no)));
  const [rv] = round ? await tx.select().from(reviews).where(eq(reviews.roundId, round.id)) : [];
  if (!round || rv?.result !== 'approved') throw new ApiFailure(409, 'delivery.not_approved');
  const graph = round.workflowTemplateVersionId
    ? await graphOfVersion(tx, round.workflowTemplateVersionId)
    : null;
  if (!graph) throw new ApiFailure(409, 'delivery.no_steps');
  // release settings are asked for only when this round's delivery releases (a step its condition
  // skips does not count)
  const stages = await stagesOf(tx, t, round);
  const scope = await deliveryScope(
    tx,
    t.projectId,
    await changedRepos(tx, round.id),
    stages.test || stages.production,
  );
  const { units, specs: repoSpecs, main, missing } = scope;
  if (!main) throw new ApiFailure(409, 'delivery.nothing_changed');
  if (missing) throw new ApiFailure(409, 'delivery.no_release_config', { repo: missing });
  const target = await targetOf(tx, t.projectId, main.repo_id);
  const envs = await tx
    .select()
    .from(environments)
    .where(and(eq(environments.projectId, t.projectId), isNull(environments.deletedAt)))
    .orderBy(asc(environments.sortOrder), asc(environments.createdAt));
  const testEnv = req.environment_id
    ? envs.find((e) => e.id === req.environment_id && e.envTier === 'test_gate')
    : envs.find((e) => e.envTier === 'test_gate');
  const prodEnv = envs.find((e) => e.envTier === 'production') ?? null;
  const barred = workflowChain(graph)?.some(needsOtherTester) ? await ownPeople(tx, t) : null;
  const testerId =
    req.tester_id ??
    (await defaultTester(tx, target.retestPolicy, t, barred)) ??
    (barred ? null : userId);
  const plan = compileDelivery({
    graph,
    conditions: roundConditions(repoSpecs, t, round.cause),
    repos: repoSpecs,
    main,
    testEnvId: testEnv?.id ?? null,
    prodEnvId: prodEnv?.id ?? null,
    testerId,
    // 04 §5 rule 4: the units the clicker may release go first, a held one (and what builds on it)
    // after them, so one unit waiting for someone allowed does not hold up the others
    ...(units ? { units: await clickerFirst(tx, userId, t, units) } : {}),
    byCommand: await commandReleases(tx, [
      main.release_config_id,
      ...(units ?? []).map((u) => u.release_config_id),
    ]),
  });
  // what this template's delivery needs (06 §5.1a: no test stage, no retest, a single trunk)
  const test = inPlan(plan, 'test_build');
  if (!plan.nodes.some((n) => !n.skip)) throw new ApiFailure(409, 'delivery.no_steps');
  if (barred && inPlan(plan, 'retest') && (!testerId || barred.includes(testerId)))
    throw new ApiFailure(409, 'delivery.other_tester');
  const [gap] = setupGaps({
    stages: { test, production: inPlan(plan, 'prod_build') },
    scope,
    target,
    testEnv: !!testEnv,
    prodEnv: !!prodEnv,
  });
  if (gap) throw new ApiFailure(409, `delivery.${gap}`);
  const providers = await providersOf(tx, plan);
  // the release runs with the clicker's own account on the provider (06 §7.4 item 1); a bundle
  // starts when the clicker may release one of its units: the others wait for someone who may
  // (04 §5 rule 4, the `test_relay@` nodes)
  if (units && test) {
    const mine = await releasableUnits(tx, userId, t, plan, 'test');
    if (!mine.length) throw new ApiFailure(403, 'delivery.not_allowed');
    await needAccount(tx, userId, mine);
  } else {
    if (!(await allowed(tx, userId, starters(target, test), t, 'core:releases:run')))
      throw new ApiFailure(403, 'delivery.not_allowed');
    if (test) await needAccount(tx, userId, providers);
  }
  return {
    ticket: t,
    round,
    plan,
    test,
    /** the test environment, and whether there was more than one to pick from */
    testEnv: test ? (testEnv ?? null) : null,
    testEnvs: envs.filter((e) => e.envTier === 'test_gate').length,
    /** who retests; null when this delivery has no retest */
    testerId: inPlan(plan, 'retest') ? testerId : null,
  };
}
export type DeliveryPlan = Awaited<ReturnType<typeof planDelivery>>;

export async function startDelivery(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  { ticket: t, round, plan, test }: DeliveryPlan,
): Promise<StartedTestRelease> {
  const flowId = await pgOrchestrator.startFlow(tx, ctx, {
    projectId: t.projectId,
    kind: 'delivery',
    plan,
  });
  // the delivery goes on with the version the approved round bound (06 §5.1a D1)
  const flow = await updateRow(tx, ctx, flowInstances, flowId, {
    ticketId: t.id,
    roundId: round.id,
    workflowTemplateVersionId: round.workflowTemplateVersionId,
  } as never);
  const tasks = test
    ? await openStageTasks(tx, ctx, t, flow, userId, 'test')
    : // straight to main (single trunk): the production task starts with the delivery
      inPlan(plan, 'prod_build') && !inPlan(plan, 'main_request') && !mergesToo(plan)
      ? await openStageTasks(tx, ctx, t, flow, userId, 'production')
      : [];
  const task = tasks[0];
  await touchTicket(tx, ctx, t);
  return {
    flow_id: flowId,
    ...(task ? { release_task_id: task.id, release_no: releaseNo(task.seqNo) } : {}),
  };
}

/** Who may release this repo to an environment of this tier. */
const deployers = (t: Target, stage: 'test' | 'production'): ActorPolicy =>
  stage === 'production' ? t.prodDeployers : t.testDeployers;

/**
 * The release connectors of the bundle units this person may release in a stage, by their deployers
 * (a missing account is asked for, 01 PC-第一次发布-配账号); empty: none.
 */
async function releasableUnits(
  tx: Tx,
  userId: string,
  t: typeof tickets.$inferSelect,
  plan: Plan,
  stage: 'test' | 'production',
) {
  const out = new Set<string>();
  for (const n of plan.nodes) {
    const c = cfgOf(n);
    if (c.slot !== 'build' || c.stage !== stage || n.skip) continue;
    const target = await targetOf(tx, t.projectId, c.repo_id);
    if (await allowed(tx, userId, deployers(target, stage), t, 'core:releases:run'))
      out.add((await releaseConfig(tx, c)).providerConnectorId);
  }
  return [...out];
}

/** The bundle's units with those the clicker may not release to test, and their dependents, last. */
async function clickerFirst(
  tx: Tx,
  userId: string,
  t: typeof tickets.$inferSelect,
  units: DeliveryUnit[],
) {
  const held = new Set<string>();
  for (const u of units) {
    if (!u.release_config_id || u.role === 'library' || u.role === 'package') continue;
    const target = await targetOf(tx, t.projectId, u.repo_id);
    if (!(await allowed(tx, userId, deployers(target, 'test'), t, 'core:releases:run')))
      held.add(u.repo_id);
  }
  // `after` is transitive: a unit after a held one goes after it too
  const late = (u: DeliveryUnit) => held.has(u.repo_id) || u.after.some((id) => held.has(id));
  return [...units.filter((u) => !late(u)), ...units.filter(late)];
}

/** Who may start the delivery: the test environment's deployers, or the assignee with no test stage. */
export const starters = (target: Target, test: boolean): ActorPolicy =>
  test ? target.testDeployers : { type: 'assignee' };

/**
 * The release tasks of one stage (发测试 05 step 5, 正式发布任务 step 10): one per repo the stage
 * builds — a bundle's released units — each waiting for its MR or the release click, with the fix/
 * head that was reviewed. A bundle also gets its record for that environment (06 §2.6 bundles).
 */
async function openStageTasks(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof tickets.$inferSelect,
  flow: typeof flowInstances.$inferSelect,
  userId: string,
  stage: 'test' | 'production',
) {
  const plan = flow.plan as Plan;
  const builds = plan.nodes.filter(
    (n) => deliveryStepKey(n.key) === (stage === 'test' ? 'test_build' : 'prod_build'),
  );
  const envId = cfgOf(builds[0]).env_id;
  if (!envId)
    throw new ApiFailure(
      409,
      stage === 'test' ? 'delivery.no_test_environment' : 'delivery.no_production_environment',
    );
  const slices = await tx
    .select()
    .from(roundRepoSlices)
    .where(eq(roundRepoSlices.roundId, flow.roundId!));
  const tasks = [];
  for (const b of builds) {
    const c = cfgOf(b);
    const rc = await releaseConfig(tx, c);
    const [repo] = await tx.select().from(repos).where(eq(repos.id, c.repo_id));
    const [target] = await tx
      .select()
      .from(repoTargets)
      .where(and(eq(repoTargets.id, rc.repoTargetId)));
    tasks.push(
      await insertRow(tx, ctx, releaseTasks, {
        projectId: t.projectId,
        seqNo: await nextReleaseNo(tx, ctx.workspaceId),
        ticketId: t.id,
        roundId: flow.roundId!,
        repoId: c.repo_id,
        repoTargetId: target?.id ?? null,
        environmentId: envId,
        flowInstanceId: flow.id,
        targetRef: rc.targetRef,
        sourceBranch: stage === 'test' ? target!.testBranch! : repo!.defaultBranch,
        // a repo released again only for what it links to has no reviewed fix of its own; one the
        // Bot upgraded is tested at the upgrade (04 §5 rule 3)
        testedFixHeadSha:
          (await unitHead(tx, flow, c.repo_id)) ??
          slices.find((x) => x.repoId === c.repo_id)?.headSha ??
          null,
        // waits for the MR review or the release click; takes the serial lock when it builds (06 §7.3)
        status: 'waiting_human',
        triggeredBy: userId,
      }),
    );
  }
  if (isBundle(plan)) {
    const seen = new Map<string, DeliveryUnit>();
    for (const n of plan.nodes) {
      const c = cfgOf(n);
      if (!c.unit || seen.has(c.repo_id)) continue;
      const [repo] = await tx.select().from(repos).where(eq(repos.id, c.repo_id));
      seen.set(c.repo_id, {
        repo_id: c.repo_id,
        repo: repo?.path ?? '',
        role: c.unit,
        after: [],
        bumps: [],
        release_config_id: null,
        test_branch: c.target_branch ?? '',
      });
    }
    const { links, pins } = await projectRepoGraph(tx, flow.projectId);
    const reach = (id: string, acc = new Set<string>()): Set<string> => {
      for (const d of [...(links[id] ?? []), ...(pins[id] ?? [])])
        if (!acc.has(d)) reach(d, acc.add(d));
      return acc;
    };
    await insertRow(tx, ctx, bundles, {
      projectId: flow.projectId,
      seqNo: await nextReleaseNo(tx, ctx.workspaceId, 'bundle'),
      ticketId: t.id,
      flowInstanceId: flow.id,
      environmentId: envId,
      snapshotManifest: [...seen.values()].map((u) => ({
        repo_id: u.repo_id,
        repo: u.repo,
        role: u.role,
        after: [...reach(u.repo_id)].filter((d) => seen.has(d)),
        bumps: (pins[u.repo_id] ?? []).filter((d) => seen.get(d)?.role === 'package'),
        ...(u.test_branch ? { test_branch: u.test_branch } : {}),
      })),
    });
  }
  return tasks;
}

/** The release connectors of every repo the delivery releases (each needs the clicker's account). */
async function providersOf(tx: Tx, plan: Plan) {
  const out = new Set<string>();
  for (const n of plan.nodes)
    if (cfgOf(n).slot === 'build' && !n.skip)
      out.add((await releaseConfig(tx, cfgOf(n))).providerConnectorId);
  return [...out];
}

// ---------- 6 / 10 MR 审核 ----------

type Ticket = typeof tickets.$inferSelect;

/** 这张单正在走的发布；没有就说没有 */
async function goingFlow(tx: Tx, t: Ticket) {
  const flow = await latestFlow(tx, t.id);
  if (flow?.status !== 'running') throw new ApiFailure(409, 'delivery.not_running');
  return { flow, plan: flow.plan as Plan };
}
const commentOf = (said?: string) => maskSecrets(said?.trim() ?? '').text;
const neededComment = (said?: string) => {
  const comment = commentOf(said);
  if (!comment) throw new ApiFailure(400, 'review.comment_required');
  return comment;
};

/** The MR waiting for this person's review; `head`: the one they saw — a newer push means looking again (06 §6.3). */
async function mergeWaiting(tx: Tx, userId: string, t: Ticket, head?: string) {
  const { flow, plan } = await goingFlow(tx, t);
  const gate = await waitingNode(tx, flow.id, (k) => deliveryStepKey(k).endsWith('_mr_review'));
  if (!gate) throw new ApiFailure(409, 'merge.not_waiting');
  const c = cfgOf(plan.nodes.find((n) => n.key === gate.nodeKey));
  const [mr] = await tx
    .select()
    .from(mergeRequests)
    .where(
      and(
        eq(mergeRequests.flowInstanceId, flow.id),
        eq(mergeRequests.repoId, c.repo_id),
        eq(mergeRequests.direction, c.direction!),
        eq(mergeRequests.state, 'open'),
      ),
    );
  if (!mr) throw new ApiFailure(409, 'merge.not_waiting');
  // each repo's MR is reviewed by its own reviewers, in a bundle too
  const policy = mrReviewers(await targetOf(tx, t.projectId, c.repo_id), c.direction);
  if (!(await allowed(tx, userId, policy, t, 'core:tickets:review')))
    throw new ApiFailure(403, 'merge.not_reviewer');
  if (head !== undefined && mr.headSha !== head) throw new ApiFailure(409, 'merge.head_changed');
  return { flow, gate, mr };
}

export async function mergeApprovable(tx: Tx, userId: string, t: Ticket, head?: string) {
  const now = await mergeWaiting(tx, userId, t, head);
  const [repo] = await tx.select().from(repos).where(eq(repos.id, now.mr.repoId));
  // merging uses the reviewer's own code-source account (06 §6.1, Plane B)
  await needAccount(tx, userId, [repo?.connectorId ?? null]);
  return { ...now, repo: repo?.path ?? '' };
}

export async function approveMergeIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  a: { head?: string; comment?: string },
) {
  const { flow, gate, mr } = await mergeApprovable(tx, userId, t, a.head);
  await updateRow(tx, ctx, mergeRequests, mr.id, {
    reviewerId: userId,
    mergedBy: userId,
    comment: commentOf(a.comment) || null,
  } as never);
  // the notice is about the step that opened this MR: a bundle's other MRs still wait
  await settleTicketNotices(tx, ctx, t.id, {
    events: ['merge_review'],
    about: mr.nodeRunId ?? undefined,
  });
  await stepDone(tx, ctx, t, flow.id, gate.id);
}

interface SentBack {
  comment?: string;
  restart_from?: string;
}
export async function mergeRejectable(
  tx: Tx,
  userId: string,
  t: Ticket,
  a: (SentBack & { head?: string }) | null,
) {
  const now = await mergeWaiting(tx, userId, t, a?.head);
  if (!a) return { ...now, comment: '', restartFrom: null };
  const comment = neededComment(a.comment);
  const restartFrom = pickRestart(await choicesOf(tx, now.flow, 'merge_review'), a.restart_from);
  return { ...now, comment, restartFrom };
}

export async function rejectMergeIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  a: SentBack & { head?: string },
) {
  const { flow, mr, comment, restartFrom } = await mergeRejectable(tx, userId, t, a);
  await updateRow(tx, ctx, mergeRequests, mr.id, {
    reviewerId: userId,
    state: 'rejected',
    comment,
  } as never);
  await sendBack(tx, ctx, t, flow, 'mr_rejected', comment, restartFrom);
}

/** 等人的这一步办完了，发布接着往下走 */
async function stepDone(tx: Tx, ctx: ActorCtx, t: Ticket, flowId: string, nodeRunId: string) {
  await pgOrchestrator.signal(tx, ctx, flowId, {
    type: 'node_finished',
    nodeRunId,
    outcome: 'done',
  });
  await touchTicket(tx, ctx, t);
}

/**
 * Where a decision waiting in this delivery may send it back (06 §5.1a): an execution step (a new
 * round), or — from a retest or an approval — the test release that already ran (in place).
 */
async function choicesOf(tx: Tx, flow: typeof flowInstances.$inferSelect, at: RestartAt) {
  if (!flow.workflowTemplateVersionId) return null;
  const graph = await graphOfVersion(tx, flow.workflowTemplateVersionId);
  const plan = flow.plan as Plan;
  const test = firstOf(plan, 'test_build');
  const built = test
    ? await tx
        .select({ id: nodeRuns.id })
        .from(nodeRuns)
        .where(
          and(
            eq(nodeRuns.flowInstanceId, flow.id),
            eq(nodeRuns.nodeKey, test.key),
            eq(nodeRuns.status, 'done'),
          ),
        )
        .limit(1)
    : [];
  const rerunnable = new Set(built.length ? [cfgOf(test).template_key] : []);
  return restartChoices(graph, at, rerunnable);
}

/**
 * MR, retest or approval sent back (06 §3.1 审核通过 → 打回重修, §5.1a). To an execution step: the
 * flow ends, unstarted release tasks are cancelled, and the next round starts on the same fix/
 * branch with the comment, keeping the steps before the chosen one. To the test release: it is
 * built and released again in this flow, the round stays approved.
 */
async function sendBack(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof tickets.$inferSelect,
  flow: typeof flowInstances.$inferSelect,
  cause: 'mr_rejected' | 'test_rejected' | 'main_conflict',
  comment: string,
  restartFrom: string | null,
  /** main_conflict: what the next round merges in first */
  merge?: Record<string, string>,
) {
  const plan = flow.plan as Plan;
  const test = firstOf(plan, 'test_build');
  if (test && restartFrom === cfgOf(test).template_key) return rerunTest(tx, ctx, t, flow, test);
  await pgOrchestrator.signal(tx, ctx, flow.id, { type: 'cancel' });
  // its MRs are done with: open ones superseded, port/ branches deleted (06 §6.5)
  await retireMergeRequests(tx, ctx, flow.id);
  const tasks = await tx
    .select()
    .from(releaseTasks)
    .where(
      and(
        eq(releaseTasks.flowInstanceId, flow.id),
        inArray(releaseTasks.status, [
          'waiting_human',
          'waiting_lock',
          'failed',
          'paused',
          'running',
        ]),
      ),
    );
  for (const rt of tasks)
    await updateRow(tx, ctx, releaseTasks, rt.id, { status: 'cancelled' } as never);
  await restartRound(tx, ctx, t, {
    cause,
    comment,
    roundId: flow.roundId!,
    restartFrom,
    ...(merge ? { merge } : {}),
  });
}

/**
 * 合回主分支有冲突 (06 §6.5 main_conflict), found by the trial merge or by the merge itself: the
 * delivery ends and a new round merges main into fix/ and resolves the conflicts there. That is a code
 * change like any other: machine checks, code review, test release and retest run again.
 */
export async function mainConflict(
  tx: Tx,
  ctx: ActorCtx,
  flow: typeof flowInstances.$inferSelect,
  repoId: string,
  files: string[],
) {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
  const [repo] = await tx.select().from(repos).where(eq(repos.id, repoId));
  // by the name the next round's plan gives it
  const name = (await projectRepoGraph(tx, flow.projectId)).specs.find(
    (r) => r.id === repoId,
  )?.name;
  if (!t || !repo || !name) return;
  const comment = tr('delivery.main_conflict_comment', {
    repo: name,
    branch: repo.defaultBranch,
    files: files.slice(0, 10).join(', ') || '—',
  });
  await sendBack(tx, ctx, t, flow, 'main_conflict', comment, null, {
    [name]: repo.defaultBranch,
  });
}

/**
 * 和测试分支有冲突、合入时才发现 (06 §6.5): the MR is superseded and the trial merge runs again, on
 * the test branch as it is now; the conflict is resolved on a new port/ branch.
 */
export async function retryTrial(
  tx: Tx,
  ctx: ActorCtx,
  flow: typeof flowInstances.$inferSelect,
  mergeKey: string,
) {
  const [mr] = await tx
    .select()
    .from(mergeRequests)
    .where(
      and(
        eq(mergeRequests.flowInstanceId, flow.id),
        eq(
          mergeRequests.repoId,
          cfgOf((flow.plan as Plan).nodes.find((n) => n.key === mergeKey)).repo_id,
        ),
        eq(mergeRequests.direction, 'to_env'),
        eq(mergeRequests.state, 'open'),
      ),
    );
  if (mr) {
    const now = await updateRow(tx, ctx, mergeRequests, mr.id, { state: 'superseded' } as never);
    await queueMrCleanup(tx, ctx, now as typeof mergeRequests.$inferSelect);
  }
  await pgOrchestrator.signal(tx, ctx, flow.id, {
    type: 'rework',
    toNodeKey: mergeKey.replace('_mr_merge', '_mr_trial'),
  });
}

/**
 * 过审后选「发测试」(06 §5.1a): the same tested fix is built, released and handed to the tester
 * again as a new release task of this flow; no new round. The version sent back stays where it is
 * until the new one replaces it.
 */
async function rerunTest(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof tickets.$inferSelect,
  flow: typeof flowInstances.$inferSelect,
  build: PlanNode,
) {
  const envId = cfgOf(build).env_id;
  const olds = await stageTasks(tx, flow.id, envId);
  if (!olds.length) throw new ApiFailure(409, 'delivery.not_running');
  // a bundle releases every unit again, upstream first, and sends one notice once all are live
  for (const old of olds) {
    if (['waiting_human', 'waiting_lock', 'failed', 'paused', 'running'].includes(old.status))
      await updateRow(tx, ctx, releaseTasks, old.id, { status: 'cancelled' } as never);
    await insertRow(tx, ctx, releaseTasks, {
      projectId: t.projectId,
      seqNo: await nextReleaseNo(tx, ctx.workspaceId),
      ticketId: t.id,
      roundId: old.roundId,
      repoId: old.repoId,
      repoTargetId: old.repoTargetId,
      environmentId: old.environmentId,
      flowInstanceId: flow.id,
      targetRef: old.targetRef,
      sourceBranch: old.sourceBranch,
      testedFixHeadSha: old.testedFixHeadSha,
      // the step takes the serial lock again when it runs (06 §7.3)
      status: 'waiting_lock',
      triggeredBy: old.triggeredBy,
    });
  }
  const b = await bundleOf(tx, flow.id, envId);
  if (b) await updateRow(tx, ctx, bundles, b.id, { notifySentAt: null } as never);
  await settleTicketNotices(tx, ctx, t.id);
  await pgOrchestrator.signal(tx, ctx, flow.id, { type: 'rework', toNodeKey: build.key });
  await touchTicket(tx, ctx, t);
}

/**
 * A plugin sends back what waits for an MR review or a retest (06 §12.3 triggerRework). It stands in
 * for no reviewer or tester: an open MR is rejected with no reviewer, a retest nobody decided is
 * withdrawn, and the version waiting for it counts as taken back, not as failed by its tester.
 */
export async function reworkInDelivery(
  tx: Tx,
  ctx: ActorCtx,
  t: typeof tickets.$inferSelect,
  cause: 'mr_rejected' | 'test_rejected',
  comment: string,
) {
  const flow = await latestFlow(tx, t.id);
  const gate =
    flow?.status === 'running'
      ? await waitingNode(tx, flow.id, (k) =>
          cause === 'test_rejected' ? k === 'retest' : deliveryStepKey(k).endsWith('_mr_review'),
        )
      : null;
  if (!flow || !gate) throw new ApiFailure(409, 'host.rework_not_here');
  const at = cause === 'test_rejected' ? 'retest' : 'merge_review';
  const restartFrom = pickRestart(await choicesOf(tx, flow, at), undefined);
  if (cause === 'mr_rejected') {
    const c = cfgOf((flow.plan as Plan).nodes.find((n) => n.key === gate.nodeKey));
    const open = await tx
      .select()
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.flowInstanceId, flow.id),
          eq(mergeRequests.repoId, c.repo_id),
          eq(mergeRequests.direction, c.direction!),
          eq(mergeRequests.state, 'open'),
        ),
      );
    for (const mr of open)
      await updateRow(tx, ctx, mergeRequests, mr.id, { state: 'rejected', comment } as never);
  } else {
    const pending = await tx
      .select({ recId: testRecords.id, taskId: releaseTasks.id })
      .from(testRecords)
      .innerJoin(releaseTasks, eq(releaseTasks.id, testRecords.releaseTaskId))
      .where(
        and(
          eq(releaseTasks.flowInstanceId, flow.id),
          eq(testRecords.result, 'pending'),
          isNull(testRecords.deletedAt),
        ),
      );
    for (const x of pending) {
      await updateRow(
        tx,
        ctx,
        testRecords,
        x.recId,
        { deletedAt: sql`now()` },
        { revertMode: 'non_revertible' },
      );
      await updateRow(tx, ctx, releaseTasks, x.taskId, { status: 'cancelled' } as never);
    }
  }
  await sendBack(tx, ctx, t, flow, cause, comment, restartFrom);
}

// ---------- 9 复测 ----------

interface RetestAnswer extends SentBack {
  decision: 'pass' | 'reject';
  /** the version the tester saw */
  release_task_id?: string;
}

/** 这个人现在能不能填复测结果；`a` 为空是按钮在问 */
export async function retestable(tx: Tx, userId: string, t: Ticket, a: RetestAnswer | null) {
  const { flow, plan } = await goingFlow(tx, t);
  const gate = await waitingNode(tx, flow.id, (k) => k === 'retest');
  if (!gate) throw new ApiFailure(409, 'retest.not_waiting');
  // the records waiting on this retest: one per released repo, decided together — a bundle is
  // tested as the combination of its versions (00 §5.2)
  const pending = await tx
    .select({ rec: testRecords, rt: releaseTasks, env: environments.name })
    .from(testRecords)
    .innerJoin(releaseTasks, eq(releaseTasks.id, testRecords.releaseTaskId))
    .innerJoin(environments, eq(environments.id, releaseTasks.environmentId))
    .where(
      and(
        eq(releaseTasks.flowInstanceId, flow.id),
        eq(testRecords.result, 'pending'),
        isNull(testRecords.deletedAt),
      ),
    );
  const asked = a?.release_task_id
    ? pending.find((x) => x.rt.id === a.release_task_id)
    : (pending.find((x) => x.rec.testerId === userId) ?? pending[0]);
  if (!asked) throw new ApiFailure(409, 'retest.not_waiting');
  // only this version's tester (05 step 9)
  if (asked.rec.testerId !== userId) throw new ApiFailure(403, 'retest.not_tester');
  // a version that was overwritten by another release cannot be passed (06 §3.3)
  if (pending.some((x) => x.rt.status === 'superseded'))
    throw new ApiFailure(409, 'retest.superseded');
  // built against an upstream released again since: it is upgraded and released again first
  if (pending.some((x) => x.rt.status === 'stale_needs_upgrade'))
    throw new ApiFailure(409, 'retest.stale');
  // who was put on the ticket since does not pass their own work
  const own = cfgOf(plan.nodes.find((n) => n.key === 'retest')).other_tester;
  if (a?.decision === 'pass' && own && (await ownPeople(tx, t)).includes(userId))
    throw new ApiFailure(403, 'retest.other_tester');
  const back =
    a?.decision === 'reject'
      ? {
          comment: neededComment(a.comment),
          restartFrom: pickRestart(await choicesOf(tx, flow, 'retest'), a.restart_from),
        }
      : null;
  const version = pending.map((x) => x.rt.version ?? '').join(' · ');
  return { flow, plan, gate, pending, version, rec: asked.rec, env: asked.env, back };
}

export async function retestIn(tx: Tx, ctx: ActorCtx, userId: string, t: Ticket, a: RetestAnswer) {
  const { flow, plan, gate, pending, version, rec, back } = await retestable(tx, userId, t, a);
  if (back) {
    for (const x of pending) {
      await updateRow(tx, ctx, testRecords, x.rec.id, {
        result: 'rejected',
        comment: back.comment,
        decidedAt: sql`now()`,
      } as never);
      await updateRow(tx, ctx, releaseTasks, x.rt.id, { status: 'retest_rejected' } as never);
    }
    await sendBack(tx, ctx, t, flow, 'test_rejected', back.comment, back.restartFrom);
    return noteCorrection(tx, ctx, 'retest', t.projectId, null);
  }
  for (const x of pending) {
    await updateRow(tx, ctx, testRecords, x.rec.id, {
      result: 'passed',
      comment: commentOf(a.comment) || null,
      decidedAt: sql`now()`,
    } as never);
    await updateRow(tx, ctx, releaseTasks, x.rt.id, { status: 'effective' } as never);
  }
  await settleTicketNotices(tx, ctx, t.id, { events: ['retest_ready'] });
  await pgOrchestrator.signal(tx, ctx, flow.id, {
    type: 'node_finished',
    nodeRunId: gate.id,
    outcome: 'done',
  });
  // what it waits on now: an approval, the one click to production, or the merge back
  const next = afterNode(plan, 'retest');
  const prod = next?.key === 'prod_request';
  const releasers = prod
    ? deployers(await targetOf(tx, t.projectId, cfgOf(next).repo_id), 'production')
    : null;
  const who = [
    ...(await assigneesOf(tx, t.id)),
    ...(releasers?.type === 'users'
      ? await notDenied(tx, releasers.users ?? [], 'core:releases:run', t.projectId)
      : []),
  ];
  await notifyAll(tx, ctx, who, {
    event: 'retest_passed',
    key: `retest_passed:${rec.id}`,
    ticket: t,
    title: tr(
      isApprovalKey(next?.key ?? '')
        ? 'notify.retest_passed.title_approval'
        : prod
          ? 'notify.retest_passed.title_prod'
          : 'notify.retest_passed.title',
      {
        no: ticketNo(t.seqNo),
        version: version,
      },
    ),
  });
  const tested = await tx
    .select({ repoId: releaseTasks.repoId, head: releaseTasks.testedFixHeadSha })
    .from(releaseTasks)
    .where(
      inArray(
        releaseTasks.id,
        pending.map((x) => x.rt.id),
      ),
    );
  const planned = plan.repos ?? [];
  const headOf = (name: string) =>
    tested.find((x) => x.repoId === planned.find((r) => r.name === name)?.id)?.head;
  const [round] = await tx.select().from(rounds).where(eq(rounds.id, flow.roundId!));
  await emitEvent(tx, ctx, 'test.passed', {
    ...eventSubject(t),
    round_no: round?.roundNo ?? t.currentRound,
    // the fix branches, at the commit that was tested
    repos: reposOf(round?.deliveryPayload as DeliveryCard | null).map((r) => ({
      ...r,
      commit_sha: headOf(r.repo) ?? r.commit_sha,
    })),
  });
  await touchTicket(tx, ctx, t);
}

// ---------- 人工确认（高合规） ----------

interface ApprovalAnswer extends SentBack {
  decision: 'approve' | 'reject';
}

/**
 * A person in charge lets the delivery go on, or sends it back with a comment (06 §5.1a, preset
 * high_compliance). Sending back works as a failed retest does.
 */
export async function approvalOpen(tx: Tx, userId: string, t: Ticket, a: ApprovalAnswer | null) {
  const { flow, plan } = await goingFlow(tx, t);
  const gate = await waitingNode(tx, flow.id, isApprovalKey);
  if (!gate) throw new ApiFailure(409, 'approval.not_waiting');
  const node = plan.nodes.find((n) => n.key === gate.nodeKey);
  const c = cfgOf(node);
  // a Bot's dependency upgrade sent to code review is looked at by code reviewers (04 §5 rule 3)
  const permission = c.step === 'upgrade_review' ? 'core:tickets:review' : 'core:releases:run';
  if (!(await allowed(tx, userId, c.approvers ?? { type: 'anyone' }, t, permission)))
    throw new ApiFailure(403, 'approval.not_allowed');
  const back =
    a?.decision === 'reject'
      ? {
          comment: neededComment(a.comment),
          restartFrom: pickRestart(await choicesOf(tx, flow, 'approval'), a.restart_from),
        }
      : null;
  return {
    flow,
    gate,
    step: approvalName(node),
    description: c.description ?? null,
    version: await testedVersion(tx, flow.id),
    back,
  };
}

/** 这一步叫什么 */
const approvalName = (n: PlanNode | undefined) =>
  cfgOf(n).step === 'upgrade_review'
    ? tr('rel.approval.upgrade')
    : (n?.title ?? tr('rel.approval.step'));

export async function approvalIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  a: ApprovalAnswer,
) {
  const { flow, gate, back } = await approvalOpen(tx, userId, t, a);
  // who let it go on or sent it back stays with the step (DeliveryView.approval_records)
  const record = (result: ApprovalRecordView['result']) =>
    updateRow(tx, ctx, nodeRuns, gate.id, {
      structuredOutput: {
        approval: { result, user_id: userId, comment: commentOf(a.comment) || null },
      },
    });
  if (back) {
    await record('rejected');
    return sendBack(tx, ctx, t, flow, 'test_rejected', back.comment, back.restartFrom);
  }
  await record('approved');
  await settleTicketNotices(tx, ctx, t.id, { events: ['approval_waiting'], about: gate.id });
  await stepDone(tx, ctx, t, flow.id, gate.id);
}

const isApprovalKey = (k: string) => k.startsWith('gate_');

/**
 * An approval step opened: the people it names hear that it waits on them; a step anyone with the
 * permission may decide tells the ticket's assignees, as an MR review does.
 */
export async function approvalOpened(
  tx: Tx,
  ctx: ActorCtx,
  flow: typeof flowInstances.$inferSelect,
  node: PlanNode,
  nodeRunId: string,
) {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
  if (!t) return;
  const c = cfgOf(node);
  const upgrade = c.step === 'upgrade_review';
  const policy = c.approvers ?? { type: 'anyone' };
  const who = await notDenied(
    tx,
    policy.type === 'users'
      ? (policy.users ?? [])
      : policy.type === 'reporter' && t.createdBy
        ? [t.createdBy]
        : await assigneesOf(tx, t.id),
    upgrade ? 'core:tickets:review' : 'core:releases:run',
    t.projectId,
  );
  await notifyAll(tx, ctx, who, {
    event: 'approval_waiting',
    key: `approval_waiting:${nodeRunId}`,
    ticket: t,
    title: tr('notify.approval_waiting.title', {
      no: ticketNo(t.seqNo),
      step: approvalName(node),
    }),
  });
}

// ---------- 10 合回主分支（修复人点） ----------

export async function mainMergeReady(tx: Tx, userId: string, t: Ticket) {
  const { flow, plan } = await goingFlow(tx, t);
  const gate = await waitingNode(tx, flow.id, (k) => k === 'main_request');
  if (!gate) throw new ApiFailure(409, 'delivery.main_not_ready');
  // the assignee asks for it, never automatic (05 step 10)
  if (!(await allowed(tx, userId, { type: 'assignee' }, t, 'core:tickets:review')))
    throw new ApiFailure(403, 'delivery.not_allowed');
  return { flow, plan, gate, version: await testedVersion(tx, flow.id) };
}

export async function mergeMainIn(tx: Tx, ctx: ActorCtx, userId: string, t: Ticket) {
  const { flow, plan, gate } = await mainMergeReady(tx, userId, t);
  // 正式发布任务从这一步开始 (05 step 10), when the template releases to production at all
  if (inPlan(plan, 'prod_build')) await openStageTasks(tx, ctx, t, flow, userId, 'production');
  await stepDone(tx, ctx, t, flow.id, gate.id);
}

/** 这次发布里复测通过的版本；没有复测的流程是空的 */
async function testedVersion(tx: Tx, flowId: string) {
  const passed = await tx
    .select({ version: releaseTasks.version })
    .from(testRecords)
    .innerJoin(releaseTasks, eq(releaseTasks.id, testRecords.releaseTaskId))
    .where(and(eq(releaseTasks.flowInstanceId, flowId), eq(testRecords.result, 'passed')))
    .orderBy(asc(releaseTasks.createdAt));
  return passed.flatMap((x) => x.version ?? []).join(' · ');
}

/** 要合回主分支、要发出去的仓库 */
export async function reposIn(tx: Tx, plan: Plan, step: 'main_mr_merge' | 'prod_build') {
  const ids = plan.nodes
    .filter((n) => deliveryStepKey(n.key) === step && !n.skip)
    .map((n) => cfgOf(n).repo_id);
  return ids.length
    ? tx
        .select({ path: repos.path, branch: repos.defaultBranch })
        .from(repos)
        .where(inArray(repos.id, ids))
        .orderBy(asc(repos.path))
    : [];
}

// ---------- 11 发布到正式环境 ----------

/**
 * 发正式的前置 (06 §2.6), computed from reviews, test_records and merge_requests every time. A gate
 * the template has no step for (no retest, no merge to main) does not hold production back.
 */
async function prodGates(tx: Tx, flow: typeof flowInstances.$inferSelect) {
  const plan = flow.plan as Plan;
  const [rv] = await tx.select().from(reviews).where(eq(reviews.roundId, flow.roundId!));
  const passed = await tx
    .select({ id: testRecords.id })
    .from(testRecords)
    .innerJoin(releaseTasks, eq(releaseTasks.id, testRecords.releaseTaskId))
    .where(and(eq(releaseTasks.flowInstanceId, flow.id), eq(testRecords.result, 'passed')));
  const merged = await tx
    .select({ repoId: mergeRequests.repoId })
    .from(mergeRequests)
    .where(
      and(
        eq(mergeRequests.flowInstanceId, flow.id),
        eq(mergeRequests.direction, 'to_main'),
        eq(mergeRequests.state, 'merged'),
      ),
    );
  // every repo with an MR back to main (a bundle's changed units) has it merged
  const toMerge = plan.nodes
    .filter((n) => deliveryStepKey(n.key) === 'main_mr_merge' && !n.skip)
    .map((n) => cfgOf(n).repo_id);
  return {
    code_review: rv?.result === 'approved',
    retest: !inPlan(plan, 'retest') || passed.length > 0,
    main_merged: toMerge.every((id) => merged.some((m) => m.repoId === id)),
  };
}

/**
 * May production be asked for: reviewed and retested, and the merge back done — unless the click is
 * what asks for the merge (06 §16.20.1 U9).
 */
const mayRelease = (plan: Plan, g: Awaited<ReturnType<typeof prodGates>>) =>
  g.code_review && g.retest && (g.main_merged || mergesToo(plan));

/** 现在能不能发正式：发起前和点了确认以后都查这一处 */
export async function prodReady(tx: Tx, userId: string, t: Ticket) {
  const { flow, plan } = await goingFlow(tx, t);
  const gates = await prodGates(tx, flow);
  if (!mayRelease(plan, gates)) {
    const missing = PROD_GATES.filter(
      (k) => !gates[k] && !(k === 'main_merged' && mergesToo(plan)),
    );
    throw new ApiFailure(409, 'delivery.prod_gates_open', {
      ...gates,
      missing: missing.map((k) => tr(`delivery.gate.${k}`)).join(tr('ob.list_sep')),
    });
  }
  const gate = await waitingNode(tx, flow.id, (k) => k === 'prod_request');
  if (!gate) throw new ApiFailure(409, 'delivery.prod_not_ready');
  assertNotRecalled(t);
  const c = cfgOf(plan.nodes.find((n) => n.key === 'prod_request'));
  if (isBundle(plan)) {
    // the units the clicker may not release wait for someone who may (04 §5 rule 4)
    const mine = await releasableUnits(tx, userId, t, plan, 'production');
    if (!mine.length) throw new ApiFailure(403, 'delivery.not_allowed');
    await needAccount(tx, userId, mine);
  } else {
    const target = await targetOf(tx, t.projectId, c.repo_id);
    if (!(await allowed(tx, userId, deployers(target, 'production'), t, 'core:releases:run')))
      throw new ApiFailure(403, 'delivery.not_allowed');
    await needAccount(tx, userId, await providersOf(tx, plan));
  }
  const [env] = c.env_id
    ? await tx.select().from(environments).where(eq(environments.id, c.env_id))
    : [];
  return {
    flow,
    plan,
    gate,
    envId: c.env_id,
    env: env?.name ?? '',
    version: await testedVersion(tx, flow.id),
    merges: mergesToo(plan),
  };
}
const PROD_GATES = ['code_review', 'retest', 'main_merged'] as const;

export async function releaseProdIn(tx: Tx, ctx: ActorCtx, userId: string, t: Ticket) {
  const { flow, gate, envId } = await prodReady(tx, userId, t);
  const tasks = await stageTasks(tx, flow.id, envId);
  // this click asks for the merge back too: the production release starts to exist here
  if (!tasks.length) await openStageTasks(tx, ctx, t, flow, userId, 'production');
  for (const task of tasks)
    await updateRow(tx, ctx, releaseTasks, task.id, { triggeredBy: userId } as never);
  await stepDone(tx, ctx, t, flow.id, gate.id);
}

// ---------- 从这一步重试 ----------

/** Why somebody may not run a failed step again; null: they may. The page shows the button by it too. */
async function retryRefusal(tx: Tx, userId: string, t: Ticket, node: PlanNode) {
  const c = cfgOf(node);
  if (node.node_kind === 'cr_merge') {
    const policy = mrReviewers(await targetOf(tx, t.projectId, c.repo_id), c.direction);
    return (await allowed(tx, userId, policy, t, 'core:tickets:review'))
      ? null
      : new ApiFailure(403, 'merge.not_reviewer');
  }
  // what the plugin's tool itself needs is decided when it runs, for the person retrying
  const policy: ActorPolicy =
    node.node_kind === 'plugin_step'
      ? { type: 'anyone' }
      : deployers(
          await targetOf(tx, t.projectId, c.repo_id),
          c.stage === 'production' ? 'production' : 'test',
        );
  return (await allowed(tx, userId, policy, t, 'core:releases:run'))
    ? null
    : new ApiFailure(403, 'delivery.not_allowed');
}

/** 停下来的那一步，这个人能不能让它再来一次；没说哪一步就是最近停下的那一步 */
export async function retryable(tx: Tx, userId: string, t: Ticket, nodeKey?: string) {
  const { flow, plan } = await goingFlow(tx, t);
  const all = await tx
    .select()
    .from(nodeRuns)
    .where(eq(nodeRuns.flowInstanceId, flow.id))
    .orderBy(desc(nodeRuns.attemptNo));
  const last = plan.nodes.flatMap((n) => all.find((r) => r.nodeKey === n.key) ?? []);
  const run = last.findLast((r) => r.status === 'failed' && (!nodeKey || r.nodeKey === nodeKey));
  const node = plan.nodes.find((n) => n.key === run?.nodeKey);
  if (!node || !run) throw new ApiFailure(409, 'delivery.nothing_to_retry');
  const c = cfgOf(node);
  const no = await retryRefusal(tx, userId, t, node);
  if (no) throw no;
  // the retry runs with the retrier's own account (06 §7.4 item 1)
  if (node.node_kind === 'cr_merge') {
    if (c.step === 'merge') {
      const [repo] = await tx.select().from(repos).where(eq(repos.id, c.repo_id));
      await needAccount(tx, userId, [repo?.connectorId ?? null]);
    }
  }
  // publishing a package and upgrading to it are the Bot's own, with no release connector
  else if (node.node_kind === 'release_deploy' && c.slot !== 'build' && c.slot !== 'notify')
    await needAccount(tx, userId, [(await releaseConfig(tx, c)).providerConnectorId]);
  const [repo] = await tx.select().from(repos).where(eq(repos.id, c.repo_id));
  const [env] = c.env_id
    ? await tx.select().from(environments).where(eq(environments.id, c.env_id))
    : [];
  return {
    flow,
    node,
    run,
    step:
      node.node_kind === 'plugin_step' ? (node.title ?? '') : tr(`bundle.step.${STEP_OF(node)}`),
    repo: repo?.path ?? '',
    env: env?.name ?? null,
  };
}

export async function retryIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  nodeKey?: string,
  /** the person looked: the plugin did it, the step is not run again */
  alreadyDone = false,
) {
  const { flow, node, run } = await retryable(tx, userId, t, nodeKey);
  if (alreadyDone) assertUnsure(run);
  const c = cfgOf(node);
  if (node.node_kind === 'cr_merge' && c.step === 'merge') {
    const [mr] = await tx
      .select()
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.flowInstanceId, flow.id),
          eq(mergeRequests.repoId, c.repo_id),
          eq(mergeRequests.direction, c.direction!),
          eq(mergeRequests.state, 'open'),
        ),
      );
    if (mr) await updateRow(tx, ctx, mergeRequests, mr.id, { mergedBy: userId } as never);
  } else if (node.node_kind !== 'plugin_step' && node.node_kind !== 'cr_merge') {
    // the unit retried (a bundle's units before it stay as they are, those after it have not run)
    const tasks =
      c.slot === 'notify'
        ? await stageTasks(tx, flow.id, c.env_id)
        : [await stageTask(tx, flow.id, c.env_id, c.repo_id)].filter((x) => !!x);
    for (const task of tasks)
      await updateRow(tx, ctx, releaseTasks, task.id, {
        triggeredBy: userId,
        // the step takes the serial lock again when it runs (06 §7.3)
        status: 'waiting_lock',
        pausedReason: null,
      } as never);
  }
  await settleTicketNotices(tx, ctx, t.id, { events: ['release_relay'], about: run.id });
  await pgOrchestrator.signal(tx, ctx, flow.id, { type: 'rework', toNodeKey: node.key });
  if (alreadyDone) await settleStep(tx, flow.id, node.key, userId);
  await touchTicket(tx, ctx, t);
}

/** 进行中的发布现在停在哪一步，给 AI 同事读；没在发布的是空的 */
export async function releaseNow(tx: Tx, t: Ticket): Promise<string[]> {
  const flow = await latestFlow(tx, t.id);
  if (flow?.status !== 'running') return [];
  const { nodes } = flow.plan as Plan;
  const runs = await tx
    .select()
    .from(nodeRuns)
    .where(eq(nodeRuns.flowInstanceId, flow.id))
    .orderBy(desc(nodeRuns.attemptNo));
  const version = await testedVersion(tx, flow.id);
  const lines = nodes.flatMap((n) => {
    const run = runs.find((r) => r.nodeKey === n.key);
    const what = `${n.title ?? n.key} (${n.key})`;
    if (run?.status === 'waiting_human') return [`waits for a person: ${what}`];
    if (run?.status === 'failed')
      return [`failed: ${what}${run.errorRaw ? `: ${run.errorRaw.slice(0, 500)}` : ''}`];
    return run && ['pending', 'running'].includes(run.status) ? [`running: ${what}`] : [];
  });
  return version ? [...lines, `passed the retest: ${version}`] : lines;
}

// ---------- cc-sys: opening MRs and notifying (run_node) ----------

interface RunNodePayload {
  flow_instance_id: string;
  node_run_id: string;
}

export async function runDeliveryNodes(db: Db, sources: SourceSettings, owner: string) {
  const leases = await claimWork(db, { kinds: [RUN_NODE], limit: 5, owner, leaseSeconds: 120 });
  for (const lease of leases) {
    try {
      await runOne(db, sources, lease);
    } catch (e) {
      // the step fails with the reason and waits for a person (hold_on_fail)
      await withLeaseTx(db, lease, async (tx, ctx) => {
        const p = await payloadOf(tx, lease);
        await finish(tx, ctx, lease, p, 'failed', (e as Error).message.slice(0, 1000));
      }).catch(() => {});
    }
  }
  await runMrCleanups(db, sources, owner);
}

async function payloadOf(tx: Tx, lease: Lease) {
  const [item] = (
    await tx.execute<{ payload: RunNodePayload }>(
      sql`select payload from work_items where id = ${lease.workItemId}`,
    )
  ).rows;
  return item!.payload;
}

async function finish(
  tx: Tx,
  ctx: ActorCtx,
  lease: Lease,
  p: RunNodePayload,
  outcome: 'done' | 'failed',
  error?: string,
) {
  if (error) await updateRow(tx, ctx, nodeRuns, p.node_run_id, { errorRaw: error } as never);
  await completeWork(tx, lease, outcome === 'done' ? 'done' : 'failed', error);
  await pgOrchestrator.signal(tx, ctx, p.flow_instance_id, {
    type: 'node_finished',
    nodeRunId: p.node_run_id,
    outcome,
  });
  if (outcome === 'failed')
    await stepFailed(tx, ctx, p.flow_instance_id, p.node_run_id, error ?? '');
}

async function runOne(db: Db, sources: SourceSettings, lease: Lease) {
  const ctxRead = await withLeaseTx(db, lease, async (tx) => {
    const p = await payloadOf(tx, lease);
    const [flow] = await tx
      .select()
      .from(flowInstances)
      .where(eq(flowInstances.id, p.flow_instance_id));
    const [run] = await tx.select().from(nodeRuns).where(eq(nodeRuns.id, p.node_run_id));
    const node = (flow!.plan as Plan).nodes.find((n) => n.key === run!.nodeKey)!;
    return { p, flow: flow!, run: run!, node };
  });
  const { p, flow, node } = ctxRead;
  if (node.node_kind === 'cr_merge' && cfgOf(node).step === 'open')
    return openMr(db, sources, lease, p, flow, node);
  if (node.node_kind === 'release_deploy' && cfgOf(node).slot === 'notify')
    return withLeaseTx(db, lease, (tx, ctx) => notifyStep(tx, ctx, lease, p, flow, node));
  if (node.node_kind === 'release_deploy' && cfgOf(node).step === 'relay')
    return withLeaseTx(db, lease, (tx, ctx) => relayStep(tx, ctx, lease, p, flow, node));
  await withLeaseTx(db, lease, (tx, ctx) =>
    finish(tx, ctx, lease, p, 'failed', `no worker for ${node.node_kind}`),
  );
}

/** 6 / 10: Bot opens (or reuses) the MR fix/ → test branch or main with the workspace connector. */
async function openMr(
  db: Db,
  sources: SourceSettings,
  lease: Lease,
  p: RunNodePayload,
  flow: typeof flowInstances.$inferSelect,
  node: PlanNode,
) {
  const c = cfgOf(node);
  const info = await withLeaseTx(db, lease, async (tx) => {
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
    // the reviewed head, or the Bot's dependency upgrade on top of it (04 §5 rule 3)
    const slice = {
      branch: (await unitBranch(tx, flow.roundId!, c.repo_id)) ?? '',
      headSha: await unitHead(tx, flow, c.repo_id),
    };
    const [repo] = await tx.select().from(repos).where(eq(repos.id, c.repo_id));
    const [target] = await tx
      .select()
      .from(repoTargets)
      .where(and(eq(repoTargets.repoId, c.repo_id), eq(repoTargets.projectId, flow.projectId)));
    const prod =
      c.direction === 'to_main' ? await stageTask(tx, flow.id, c.env_id, c.repo_id) : null;
    // what the trial merge before found (06 §6.5): already in, or a port/ branch to merge instead
    const trial = await doneOutput(tx, flow.id, node.key.replace('_mr_open', '_mr_trial'));
    // a Bot's own commit on the branch that merges: its upgrade, or its port/ branch (below)
    const upgrade = unitNode(flow.plan as Plan, 'dep_upgrade', c.repo_id);
    const upgraded = upgrade ? (await doneOutput(tx, flow.id, upgrade.key))?.head_sha : null;
    return { t: t!, slice, repo: repo!, target: target!, prod, trial, upgraded };
  });
  const targetBranch =
    c.direction === 'to_main'
      ? info.repo.defaultBranch
      : (c.target_branch ?? info.target.testBranch ?? '');
  const o = await withLeaseTx(db, lease, (tx) => opened(tx, sources, info.repo.connectorId!));
  const remote = info.repo.remoteRepoId!;
  // 合回主分支前防绕测 (06 §6.4): the fix/ head is still what was reviewed and retested
  const head = await o.plugin.branchHead(o.config, o.credential, remote, info.slice.branch);
  if (head !== info.slice.headSha || (info.prod && info.prod.testedFixHeadSha !== head))
    throw new Error(`fix branch moved after review: ${head ?? 'gone'}`);
  // already_in_main: merged before (by a person, or another MR); the other repos go on (06 §6.5)
  if (c.direction === 'to_main' && info.trial?.already_in === true)
    return withLeaseTx(db, lease, (tx, ctx) =>
      alreadyMerged(tx, ctx, lease, p, flow, node, {
        ticketId: info.t.id,
        source: info.slice.branch,
        target: targetBranch,
        head,
        mergeSha: String(info.trial!.target_head ?? ''),
      }),
    );
  // a conflict with the test branch was resolved on a port/ branch: that is what merges, as the
  // trial merge pushed it
  const port =
    c.direction === 'to_env' && typeof info.trial?.port_branch === 'string'
      ? { branch: info.trial.port_branch, head: String(info.trial.port_head ?? '') }
      : null;
  if (port) {
    const now = await o.plugin.branchHead(o.config, o.credential, remote, port.branch);
    if (now !== port.head) throw new Error(`port branch moved: ${now ?? 'gone'}`);
  }
  // a Bot's commits merge only as the Git proxy passed them (06 §16.13); the fix's own head was
  // checked when it was delivered
  const bot =
    port ??
    (typeof info.upgraded === 'string' ? { branch: info.slice.branch, head: info.upgraded } : null);
  if (
    bot &&
    !(await withLeaseTx(db, lease, (tx) => pushedThroughProxy(tx, c.repo_id, bot.branch, bot.head)))
  )
    throw new Error(`not pushed through the Git proxy: ${bot.branch}`);
  const source = port?.branch ?? info.slice.branch;
  const no = ticketNo(info.t.seqNo);
  const mr = await o.plugin.openMergeRequest(o.config, o.credential, remote, {
    source,
    target: targetBranch,
    title: `${no} ${info.t.title}`,
    description: tr('delivery.mr_description', { no, title: info.t.title }),
  });
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const [existing] = await tx
      .select()
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.ticketId, info.t.id),
          eq(mergeRequests.repoId, c.repo_id),
          eq(mergeRequests.direction, c.direction!),
          eq(mergeRequests.state, 'open'),
        ),
      );
    const values = {
      flowInstanceId: flow.id,
      nodeRunId: p.node_run_id,
      roundId: flow.roundId!,
      externalIid: mr.iid,
      webUrl: mr.web_url,
      headSha: mr.head_sha,
      sourceBranch: source,
    };
    const row = existing
      ? await updateRow(tx, ctx, mergeRequests, existing.id, values as never)
      : await insertRow(tx, ctx, mergeRequests, {
          projectId: flow.projectId,
          ticketId: info.t.id,
          repoId: c.repo_id,
          direction: c.direction!,
          environmentId: c.direction === 'to_env' ? c.env_id : null,
          targetBranch,
          ...values,
        });
    await finish(tx, ctx, lease, p, 'done');
    const policy = mrReviewers(await targetOf(tx, info.t.projectId, c.repo_id), c.direction);
    const by =
      head && !c.by_hand && !port && mr.head_sha === head && info.trial?.same_diff === true
        ? await passedSame(tx, flow, info.t, info.repo, policy, head)
        : null;
    if (by) {
      await updateRow(tx, ctx, mergeRequests, row.id, { reviewerId: by, mergedBy: by } as never);
      return passMrReview(tx, ctx, flow, node);
    }
    const who = await notDenied(
      tx,
      policy.type === 'users' ? (policy.users ?? []) : await assigneesOf(tx, info.t.id),
      'core:tickets:review',
      info.t.projectId,
    );
    await notifyAll(tx, ctx, who, {
      event: 'merge_review',
      key: `merge_review:${p.node_run_id}`,
      ticket: info.t,
      title: tr('notify.merge_review.title', { no, branch: targetBranch }),
    });
  });
}

/**
 * already_in_main (06 §6.5): the fix/ head is in main already. The MR is recorded as merged with no
 * MR on the platform, and its review passes by itself: there is nothing to review or merge.
 */
async function alreadyMerged(
  tx: Tx,
  ctx: ActorCtx,
  lease: Lease,
  p: RunNodePayload,
  flow: typeof flowInstances.$inferSelect,
  node: PlanNode,
  m: { ticketId: string; source: string; target: string; head: string | null; mergeSha: string },
) {
  const c = cfgOf(node);
  await insertRow(tx, ctx, mergeRequests, {
    projectId: flow.projectId,
    ticketId: m.ticketId,
    repoId: c.repo_id,
    direction: 'to_main',
    environmentId: null,
    sourceBranch: m.source,
    targetBranch: m.target,
    flowInstanceId: flow.id,
    nodeRunId: p.node_run_id,
    roundId: flow.roundId!,
    headSha: m.head,
    state: 'merged',
    mergeSha: m.mergeSha,
  });
  await finish(tx, ctx, lease, p, 'done');
  await passMrReview(tx, ctx, flow, node);
  await tellUsable(tx, ctx, m.ticketId);
}

/** Closes the review step of the MR this step opened: nobody has to look at it. */
async function passMrReview(
  tx: Tx,
  ctx: ActorCtx,
  flow: typeof flowInstances.$inferSelect,
  open: PlanNode,
) {
  const reviewKey = open.key.replace('_mr_open', '_mr_review');
  const gate = await waitingNode(tx, flow.id, (k) => k === reviewKey);
  if (gate)
    await pgOrchestrator.signal(tx, ctx, flow.id, {
      type: 'node_finished',
      nodeRunId: gate.id,
      outcome: 'done',
    });
}

/**
 * Who passed this very change in the ticket's review and reviews this MR too (06 §16.20.1 U9): they
 * are not asked again, and it merges with their own account. The caller has checked that the MR's diff
 * is the one they passed. null: someone else reviews here, or they have no account of their own.
 */
async function passedSame(
  tx: Tx,
  flow: typeof flowInstances.$inferSelect,
  t: typeof tickets.$inferSelect,
  repo: typeof repos.$inferSelect,
  policy: ActorPolicy,
  head: string,
): Promise<string | null> {
  const slice = await reviewedSlice(tx, flow.roundId!, repo.id);
  const [rv] = await tx.select().from(reviews).where(eq(reviews.roundId, flow.roundId!));
  if (slice?.headSha !== head || rv?.result !== 'approved' || !rv.reviewerId) return null;
  const [member] = await tx
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, rv.reviewerId),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    );
  if (!member || !(await allowed(tx, rv.reviewerId, policy, t, 'core:tickets:review'))) return null;
  return (await accountsMissing(tx, rv.reviewerId, [repo.connectorId])).length
    ? null
    : rv.reviewerId;
}

/** 8 / 12: 通知 — the test version is ready to retest, or production runs the fix. */
async function notifyStep(
  tx: Tx,
  ctx: ActorCtx,
  lease: Lease,
  p: RunNodePayload,
  flow: typeof flowInstances.$inferSelect,
  node: PlanNode,
) {
  const c = cfgOf(node);
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
  // one notice for every repo the stage released: a bundle's goes out once all units are live
  const tasks = await stageTasks(tx, flow.id, c.env_id);
  const task = tasks[0];
  if (!task) return finish(tx, ctx, lease, p, 'failed', 'release task missing');
  const [run] = await tx.select().from(nodeRuns).where(eq(nodeRuns.id, p.node_run_id));
  for (const x of tasks)
    await insertRow(tx, ctx, releaseSteps, {
      projectId: flow.projectId,
      releaseTaskId: x.id,
      nodeRunId: p.node_run_id,
      slot: 'notify',
      status: 'succeeded',
      attempt: run!.attemptNo,
      finishedAt: sql`now()`,
    });
  const [env] = await tx.select().from(environments).where(eq(environments.id, task.environmentId));
  const no = ticketNo(t!.seqNo);
  const version = tasks.map((x) => x.version ?? '').join(' · ');
  const testerId =
    cfgOf((flow.plan as Plan).nodes.find((n) => n.key === 'retest')).tester_id ?? t!.createdBy!;
  const live = async (status: string) => {
    for (const x of tasks) await updateRow(tx, ctx, releaseTasks, x.id, { status } as never);
  };
  if (c.stage === 'test' && !inPlan(flow.plan as Plan, 'retest')) {
    // the template has no retest: the test version is simply live (06 §5.1a)
    await live('effective');
    await notifyAll(tx, ctx, await assigneesOf(tx, t!.id), {
      event: 'released_to_test',
      key: `released_to_test:${task.id}`,
      ticket: t!,
      title: tr('notify.released_test.title', { no, version }),
      body: tr('notify.retest_ready.body', { title: t!.title, url: env?.entryUrl ?? '' }),
    });
  } else if (c.stage === 'test') {
    // what the reviewer let through although a check turned it down (06 §5.7)
    const [round] = await tx.select().from(rounds).where(eq(rounds.id, flow.roundId!));
    const failed = (round!.deliveryPayload as DeliveryCard | null)?.failed_checks ?? [];
    for (const x of tasks)
      await insertRow(tx, ctx, testRecords, {
        projectId: flow.projectId,
        releaseTaskId: x.id,
        version: x.version,
        testerId,
      });
    await live('effective_pending_retest');
    await notifyAll(tx, ctx, [testerId], {
      event: 'retest_ready',
      key: `retest_ready:${task.id}`,
      ticket: t!,
      title: tr('notify.retest_ready.title', { no, version }),
      body: [
        tr('notify.retest_ready.body', { title: t!.title, url: env?.entryUrl ?? '' }),
        ...(failed.length
          ? [tr('notify.retest_ready.focus', { items: failedCheckText(failed, tr) })]
          : []),
      ].join(' · '),
    });
  } else {
    await live('effective');
    await notifyAll(tx, ctx, [...(await assigneesOf(tx, t!.id)), testerId], {
      event: 'released_to_production',
      key: `released_to_production:${task.id}`,
      ticket: t!,
      title: tr('notify.released.title', { no, version }),
    });
    await tellUsable(tx, ctx, t!.id);
  }
  const b = await bundleOf(tx, flow.id, c.env_id);
  if (b) await updateRow(tx, ctx, bundles, b.id, { notifySentAt: sql`now()` } as never);
  await finish(tx, ctx, lease, p, 'done');
  await touchTicket(tx, ctx, t!);
}

/**
 * A delivery step failed (any executor): the stage's release task fails with it — or is marked
 * superseded when verify found another release without this fix (06 §3.3) — and the people who can
 * retry are told. The flow holds (hold_on_fail).
 */
export async function stepFailed(
  tx: Tx,
  ctx: ActorCtx,
  flowId: string,
  nodeRunId: string,
  error: string,
  /** stopped for an emergency rollback (release-pause.ts): nothing went wrong, the retry goes on */
  o: { paused?: boolean } = {},
) {
  const [flow] = await tx.select().from(flowInstances).where(eq(flowInstances.id, flowId));
  if (flow?.kind !== 'delivery') return;
  const [run] = await tx.select().from(nodeRuns).where(eq(nodeRuns.id, nodeRunId));
  const node = (flow.plan as Plan).nodes.find((n) => n.key === run?.nodeKey);
  const c = cfgOf(node);
  const task = await stageTask(
    tx,
    flow.id,
    c.stage === 'retest' ? null : c.env_id,
    c.slot === 'notify' ? undefined : c.repo_id,
  );
  const relay = error.startsWith(RELAY);
  if (task && !o.paused && !['effective', 'cancelled', 'retest_rejected'].includes(task.status))
    await updateRow(tx, ctx, releaseTasks, task.id, {
      status: relay ? 'waiting_human' : error.startsWith('superseded') ? 'superseded' : 'failed',
    } as never);
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
  if (!t) return;
  if (relay) {
    // nothing went wrong: the people who may release this unit are asked to carry it on (rule 4)
    const policy = deployers(
      await targetOf(tx, t.projectId, c.repo_id),
      c.stage === 'production' ? 'production' : 'test',
    );
    const who = await notDenied(
      tx,
      policy.type === 'users' ? (policy.users ?? []) : await assigneesOf(tx, t.id),
      'core:releases:run',
      t.projectId,
    );
    await notifyAll(tx, ctx, who, {
      event: 'release_relay',
      key: `release_relay:${nodeRunId}`,
      ticket: t,
      title: tr('notify.release_relay.title', {
        no: ticketNo(t.seqNo),
        repo: error.slice(RELAY.length),
      }),
    });
    await touchTicket(tx, ctx, t);
    return;
  }
  // a failed step towards production goes through do-not-disturb (06 §3.7 D10)
  const [env] = c.env_id
    ? await tx.select().from(environments).where(eq(environments.id, c.env_id))
    : [];
  await notifyAll(
    tx,
    ctx,
    [...(await assigneesOf(tx, t.id)), ...(task?.triggeredBy ? [task.triggeredBy] : [])],
    {
      event: 'delivery_failed',
      key: `delivery_failed:${nodeRunId}`,
      ticket: t,
      title: tr(o.paused ? 'notify.release_paused.title' : 'notify.delivery_failed.title', {
        no: ticketNo(t.seqNo),
      }),
      body: reasonText(error, tr).slice(0, 300),
      severity: env?.envTier === 'production' ? 'critical' : 'normal',
    },
  );
  await touchTicket(tx, ctx, t);
}

// ---------- read model ----------

const STEP_OF = (n: PlanNode) => {
  const c = cfgOf(n);
  return c.slot ?? c.step ?? (n.node_kind === 'human_gate' ? 'retest' : '');
};

/** The current round's template asks for another tester: who may not retest; null without the rule. */
async function barredTesters(tx: Tx, t: typeof tickets.$inferSelect) {
  const [round] = await tx
    .select({ version: rounds.workflowTemplateVersionId })
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
  if (!round?.version) return null;
  const chain = workflowChain(await graphOfVersion(tx, round.version)) ?? [];
  return chain.some(needsOtherTester) ? ownPeople(tx, t) : null;
}

/** Every release task and test record of the ticket, whichever round they came from. */
async function releaseHistory(tx: Tx, ticketId: string) {
  const tasks = await tx
    .select({ rt: releaseTasks, env: environments, path: repos.path })
    .from(releaseTasks)
    .innerJoin(environments, eq(environments.id, releaseTasks.environmentId))
    .innerJoin(repos, eq(repos.id, releaseTasks.repoId))
    .where(eq(releaseTasks.ticketId, ticketId))
    .orderBy(asc(releaseTasks.createdAt));
  const taskIds = tasks.map((x) => x.rt.id);
  const steps = taskIds.length
    ? await tx
        .select()
        .from(releaseSteps)
        .where(inArray(releaseSteps.releaseTaskId, taskIds))
        .orderBy(asc(releaseSteps.startedAt))
    : [];
  const recs = taskIds.length
    ? await tx
        .select()
        .from(testRecords)
        .where(and(inArray(testRecords.releaseTaskId, taskIds), isNull(testRecords.deletedAt)))
        .orderBy(desc(testRecords.createdAt))
    : [];
  const gates = await tx
    .select({ r: nodeRuns })
    .from(nodeRuns)
    .innerJoin(flowInstances, eq(flowInstances.id, nodeRuns.flowInstanceId))
    .where(
      and(
        eq(flowInstances.ticketId, ticketId),
        eq(flowInstances.kind, 'delivery'),
        sql`${nodeRuns.structuredOutput} ? 'approval'`,
      ),
    )
    .orderBy(desc(nodeRuns.finishedAt));
  const approvals = gates.map(({ r }): ApprovalRecordView => {
    const a = (
      r.structuredOutput as { approval: Pick<ApprovalRecordView, 'result' | 'user_id' | 'comment'> }
    ).approval;
    return {
      id: r.id,
      flow_id: r.flowInstanceId,
      node_key: r.nodeKey,
      user_id: a.user_id,
      result: a.result,
      comment: a.comment,
      at: (r.finishedAt ?? r.createdAt).toISOString(),
    };
  });
  return {
    userIds: [
      ...tasks.map(({ rt }) => rt.triggeredBy),
      ...recs.map((r) => r.testerId),
      ...approvals.map((a) => a.user_id),
    ],
    approvals,
    tasks: tasks.map(({ rt, env, path }): DeliveryView['release_tasks'][number] => ({
      id: rt.id,
      no: releaseNo(rt.seqNo),
      flow_id: rt.flowInstanceId,
      environment: { id: env.id, env_code: env.envCode, name: env.name, tier: env.envTier },
      repo: path,
      status: rt.status as DeliveryView['release_tasks'][number]['status'],
      source_branch: rt.sourceBranch,
      build_commit: rt.buildCommit,
      version: rt.version,
      verified_revision: rt.verifiedRevision,
      triggered_by: rt.triggeredBy,
      created_at: rt.createdAt.toISOString(),
      steps: steps
        .filter((s) => s.releaseTaskId === rt.id)
        .map((s) => ({
          slot: s.slot as DeliveryView['release_tasks'][number]['steps'][number]['slot'],
          status: s.status as DeliveryView['release_tasks'][number]['steps'][number]['status'],
          command: s.command,
          exit_code: s.exitCode,
          error: s.errorSummary,
          attempt: s.attempt,
          log_tail: s.logTail,
          started_at: s.startedAt.toISOString(),
          finished_at: s.finishedAt?.toISOString() ?? null,
        })),
    })),
    records: recs.map((r): DeliveryView['test_records'][number] => ({
      id: r.id,
      release_task_id: r.releaseTaskId,
      version: r.version,
      tester_id: r.testerId,
      result: r.result as 'pending' | 'passed' | 'rejected',
      comment: r.comment,
      at: (r.decidedAt ?? r.createdAt).toISOString(),
    })),
  };
}

export function deliveryView(
  db: Db,
  userId: string,
  ws: string,
  ticketId: string,
  roundNo?: number,
): Promise<DeliveryView> {
  return inWorkspace(
    db,
    userId,
    ws,
    async (tx) => {
      const [t] = await tx
        .select()
        .from(tickets)
        .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)));
      if (!t) throw new ApiFailure(404, 'ticket.not_found');
      const latestOne = await latestFlow(tx, t.id);
      // a round asked for shows its own release; otherwise the latest one — except that once a later
      // round is approved, what is shown is that round's, which has not been released yet
      const current = await flowOfRound(tx, t.id, t.currentRound);
      const flow =
        roundNo !== undefined
          ? await flowOfRound(tx, t.id, roundNo)
          : t.status === 'approved'
            ? current
            : latestOne;
      const stages = await roundStages(tx, t.id, t.currentRound);
      const facts = await viewFacts(tx, t, stages, flow ? (flow.plan as Plan) : null);
      const history = await releaseHistory(tx, t.id);
      const barred = await barredTesters(tx, t);
      const empty: DeliveryView = {
        ticket_id: t.id,
        flow: null,
        stages,
        nodes: [],
        merge_requests: [],
        release_tasks: history.tasks,
        test_records: history.records,
        approval_records: history.approvals,
        prod_gates: { code_review: false, retest: false, main_merged: false },
        can: {
          start_test: false,
          review_mr: false,
          retest: false,
          request_main: false,
          release_prod: false,
          approve: false,
          retry: null,
        },
        setup_gaps: [],
        restart: null,
        missing_accounts: [],
        environments: facts.environments,
        config: facts.config,
        tester_id: await defaultTester(tx, facts.target?.retestPolicy, t, barred),
        barred_testers: barred,
        bundles: [],
        people: {},
      };
      // what 「发布到测试环境」 would need (computed, 06 §3.3 「发布前」 is not stored)
      const missing: string[] = [];
      const startable =
        t.status === 'approved' &&
        (roundNo === undefined || roundNo === t.currentRound) &&
        latestOne?.status !== 'running';
      if (startable && facts.target) {
        if (facts.rc && stages.test)
          missing.push(...(await accountsMissing(tx, userId, [facts.rc.providerConnectorId])));
        empty.setup_gaps = await gapsNow(tx, t, stages);
        empty.can.start_test =
          !empty.setup_gaps.length &&
          (await allowed(tx, userId, starters(facts.target, stages.test), t, 'core:releases:run'));
      }
      if (!flow)
        return {
          ...empty,
          missing_accounts: missing,
          people: await peopleOf(tx, [...facts.userIds, ...history.userIds, t.createdBy]),
        };
      const plan = flow.plan as Plan;
      const [round] = await tx.select().from(rounds).where(eq(rounds.id, flow.roundId!));
      const runs = await tx
        .select()
        .from(nodeRuns)
        .where(eq(nodeRuns.flowInstanceId, flow.id))
        .orderBy(asc(nodeRuns.createdAt));
      const latest = (key: string) =>
        runs.filter((r) => r.nodeKey === key).sort((a, b) => b.attemptNo - a.attemptNo)[0];
      const unitIds = [...new Set(plan.nodes.map((n) => cfgOf(n).repo_id).filter(Boolean))];
      const unitRepos = new Map(
        (
          await tx
            .select({ id: repos.id, path: repos.path })
            .from(repos)
            .where(inArray(repos.id, unitIds))
        ).map((r) => [r.id, r.path]),
      );
      const releaseExec = await releaseExecutorState(tx);
      const runningIds = runs.filter((r) => r.status === 'running').map((r) => `node_run:${r.id}`);
      const queuedKeys = new Set(
        runningIds.length
          ? (
              await tx
                .select({ key: workItems.singletonKey })
                .from(workItems)
                .where(
                  and(inArray(workItems.singletonKey, runningIds), eq(workItems.status, 'queued')),
                )
            )
              .map((w) => w.key)
              .filter((k): k is string => !!k)
          : [],
      );
      const waitReasonOf = (
        n: PlanNode,
        r: typeof nodeRuns.$inferSelect | undefined,
      ): DeliveryWaitReason | null => {
        if (!r) return null;
        if (r.status === 'running') {
          const kind = workKindFor(n);
          const queued = queuedKeys.has(`node_run:${r.id}`) || !r.executorId;
          if (kind === RELEASE_STEP && queued)
            return releaseExec.online ? 'queue' : 'no_release_runner';
          if (kind === BOT_STEP && queued) return 'queue';
          return null;
        }
        if (r.status === 'waiting_human') {
          const c = cfgOf(n);
          if (c.stage === 'approval') return 'approval';
          if (c.stage === 'retest') return 'retest';
          if (c.step === 'review') return 'review';
          return 'human';
        }
        return null;
      };
      // who reviews each repo's MR: its own reviewers (06 §7.1)
      const targets = await tx
        .select()
        .from(repoTargets)
        .where(and(eq(repoTargets.projectId, t.projectId), inArray(repoTargets.repoId, unitIds)))
        .orderBy(sql`${repoTargets.deletedAt} desc nulls first`);
      const approversOf = (n: PlanNode): ActorPolicy | null => {
        const c = cfgOf(n);
        if (c.stage === 'approval') return c.approvers ?? { type: 'anyone' };
        if (c.step !== 'review') return null;
        const x = targets.find((r) => r.repoId === c.repo_id);
        return x ? mrReviewers(x, c.direction) : null;
      };
      const asked = await askedBySteps(
        tx,
        runs.filter((r) => r.status === 'running').map((r) => r.id),
      );
      const nodes: DeliveryNodeView[] = plan.nodes.map((n) => {
        const r = latest(n.key);
        return {
          repo: cfgOf(n).unit ? (unitRepos.get(cfgOf(n).repo_id) ?? null) : null,
          key: n.key,
          node_kind: n.node_kind ?? '',
          step: STEP_OF(n),
          stage: cfgOf(n).stage,
          template_key: cfgOf(n).template_key ?? null,
          title: n.title ?? null,
          status: (r?.status === 'skipped_inherited'
            ? 'skipped'
            : (r?.status ?? 'pending')) as DeliveryNodeView['status'],
          attempt_no: r?.attemptNo ?? 0,
          started_at: r?.startedAt?.toISOString() ?? null,
          finished_at: r?.finishedAt?.toISOString() ?? null,
          // a running step has one only while it waits for a plugin (plugin-waits.ts)
          error: r?.status === 'failed' || r?.status === 'running' ? (r.errorRaw ?? null) : null,
          conflict: r ? conflictOf(n.key, r.status, r.structuredOutput) : null,
          approvers: approversOf(n),
          description: cfgOf(n).stage === 'approval' ? (cfgOf(n).description ?? null) : null,
          wait_reason: waitReasonOf(n, r),
          asks: (r && asked.get(r.id)) ?? null,
        };
      });
      const mrs = await tx
        .select({ m: mergeRequests, path: repos.path })
        .from(mergeRequests)
        .innerJoin(repos, eq(repos.id, mergeRequests.repoId))
        .where(eq(mergeRequests.flowInstanceId, flow.id))
        .orderBy(asc(mergeRequests.createdAt));
      const running = flow.status === 'running';
      const waiting = (k: (key: string) => boolean) =>
        running && runs.some((r) => k(r.nodeKey) && r.status === 'waiting_human');
      const { target, rc } = facts;
      const gates = await prodGates(tx, flow);
      // a merge refused for a conflict is handled by itself (06 §6.5): nothing to retry
      const failed = running ? nodes.find((n) => n.status === 'failed' && !n.conflict) : undefined;
      const reviewing = nodes.find(
        (n) => n.status === 'waiting_human' && deliveryStepKey(n.key).endsWith('_mr_review'),
      );
      const pendingRec = history.records.find((x) => x.result === 'pending');
      const testerId = cfgOf(plan.nodes.find((n) => n.key === 'retest')).tester_id ?? t.createdBy;
      const can = {
        start_test: false,
        review_mr:
          running &&
          !!reviewing?.approvers &&
          (await allowed(tx, userId, reviewing.approvers, t, 'core:tickets:review')),
        retest: waiting((k) => k === 'retest') && pendingRec?.tester_id === userId,
        request_main:
          waiting((k) => k === 'main_request') &&
          (await allowed(tx, userId, { type: 'assignee' }, t, 'core:tickets:review')),
        release_prod:
          waiting((k) => k === 'prod_request') &&
          mayRelease(plan, gates) &&
          !!target &&
          (await allowed(tx, userId, target.prodDeployers, t, 'core:releases:run')),
        approve:
          waiting(isApprovalKey) &&
          (await (async () => {
            const g = cfgOf(
              plan.nodes.find((n) => isApprovalKey(n.key) && waiting((k) => k === n.key)),
            );
            return allowed(
              tx,
              userId,
              g.approvers ?? { type: 'anyone' },
              t,
              g.step === 'upgrade_review' ? 'core:tickets:review' : 'core:releases:run',
            );
          })()),
        retry:
          failed &&
          !(await retryRefusal(
            tx,
            userId,
            t,
            plan.nodes.find((n) => n.key === failed.key)!,
          ))
            ? failed.key
            : null,
      };
      // the decision waiting here and where sending it back may start again (06 §5.1a)
      const at: RestartAt | null = reviewing
        ? 'merge_review'
        : waiting((k) => k === 'retest')
          ? 'retest'
          : waiting(isApprovalKey)
            ? 'approval'
            : null;
      const restart = at ? await choicesOf(tx, flow, at) : null;
      if (rc && (can.release_prod || failed))
        missing.push(...(await accountsMissing(tx, userId, [rc.providerConnectorId])));
      if (can.review_mr) {
        const unit = cfgOf(plan.nodes.find((n) => n.key === reviewing!.key)).repo_id;
        const [repo] = await tx.select().from(repos).where(eq(repos.id, unit));
        missing.push(...(await accountsMissing(tx, userId, [repo?.connectorId ?? null])));
      }
      return {
        ticket_id: t.id,
        flow: { id: flow.id, round_no: round?.roundNo ?? 0, status: flow.status },
        stages: planStages(plan),
        nodes,
        merge_requests: mrs.map(({ m, path }) => ({
          id: m.id,
          direction: m.direction as 'to_env' | 'to_main',
          repo: path,
          external_iid: m.externalIid,
          web_url: m.webUrl,
          source_branch: m.sourceBranch,
          target_branch: m.targetBranch,
          head_sha: m.headSha,
          merge_sha: m.mergeSha,
          state: m.state as DeliveryView['merge_requests'][number]['state'],
          reviewer_id: m.reviewerId,
          merged_by: m.mergedBy,
          comment: m.comment,
          created_at: m.createdAt.toISOString(),
        })),
        release_tasks: history.tasks,
        test_records: history.records,
        approval_records: history.approvals,
        prod_gates: gates,
        can: { ...can, start_test: empty.can.start_test },
        setup_gaps: empty.setup_gaps,
        restart,
        missing_accounts: [...new Set(missing)],
        environments: facts.environments,
        config: facts.config,
        tester_id: testerId,
        barred_testers: barred,
        bundles: await bundleViews(tx, flow, plan, runs),
        people: await peopleOf(tx, [
          ...facts.userIds,
          testerId,
          t.createdBy,
          ...mrs.flatMap(({ m }) => [m.reviewerId, m.mergedBy]),
          ...history.userIds,
          ...nodes.flatMap((n) => [...(n.approvers?.users ?? []), ...(n.asks?.user_ids ?? [])]),
        ]),
      };
    },
    SNAPSHOT_READ,
  );
}

/**
 * The bundles of a cross-repo delivery (大包明细, 00 §5.2): each unit's standing from the latest runs
 * of its own nodes in that stage, its release task, and what was live before it.
 */
async function bundleViews(
  tx: Tx,
  flow: typeof flowInstances.$inferSelect,
  plan: Plan,
  runs: (typeof nodeRuns.$inferSelect)[],
): Promise<BundleView[]> {
  const rows = await tx
    .select({ b: bundles, env: environments })
    .from(bundles)
    .innerJoin(environments, eq(environments.id, bundles.environmentId))
    .where(and(eq(bundles.flowInstanceId, flow.id), isNull(bundles.deletedAt)))
    .orderBy(asc(bundles.createdAt));
  const out: BundleView[] = [];
  for (const { b, env } of rows) {
    const units = b.snapshotManifest as {
      repo_id: string;
      repo: string;
      role: BundleUnitRole;
      after: string[];
    }[];
    const stages: Stage[] = env.envTier === 'production' ? ['main', 'production'] : ['test'];
    const tasks = await stageTasks(tx, flow.id, env.id);
    const live = await tx
      .select({
        repoId: releaseTasks.repoId,
        version: releaseTasks.version,
        flow: releaseTasks.flowInstanceId,
      })
      .from(releaseTasks)
      .where(
        and(eq(releaseTasks.environmentId, env.id), inArray(releaseTasks.status, LIVE_STATUSES)),
      )
      .orderBy(desc(releaseTasks.updatedAt));
    const stale = await tx
      .select({ repoId: releaseTasks.repoId })
      .from(releaseTasks)
      .where(
        and(
          eq(releaseTasks.ticketId, flow.ticketId!),
          eq(releaseTasks.environmentId, env.id),
          eq(releaseTasks.status, 'stale_needs_upgrade'),
        ),
      );
    // the newest run of each node: a relay that holds, what was published and upgraded
    const last = (key: string) =>
      runs.filter((r) => r.nodeKey === key).sort((x, y) => y.attemptNo - x.attemptNo)[0];
    const outOf = (step: string, repoId: string) => {
      const n = plan.nodes.find(
        (x) => x.key.endsWith(`@${repoId}`) && cfgOf(x).step === step && !x.skip,
      );
      const r = n ? last(n.key) : undefined;
      return r?.status === 'done' ? ((r.structuredOutput ?? {}) as Record<string, unknown>) : null;
    };
    const relayHeld = (repoId: string) =>
      plan.nodes.some((n) => {
        if (!n.key.endsWith(`@${repoId}`) || cfgOf(n).step !== 'relay') return false;
        if (!stages.includes(cfgOf(n).stage)) return false;
        const r = last(n.key);
        return r?.status === 'failed' && !!r.errorRaw?.startsWith(RELAY);
      });
    const standing = (repoId: string): BundleView['units'][number]['status'] => {
      const keys = plan.nodes
        .filter((n) => n.key.endsWith(`@${repoId}`) && stages.includes(cfgOf(n).stage) && !n.skip)
        .map((n) => n.key);
      const st = keys.map(
        (k) =>
          runs.filter((r) => r.nodeKey === k).sort((x, y) => y.attemptNo - x.attemptNo)[0]
            ?.status ?? 'pending',
      );
      for (const s of ['failed', 'waiting_human', 'running', 'cancelled'] as const)
        if (st.includes(s)) return s;
      if (st.every((s) => s === 'done' || s.startsWith('skipped'))) return 'done';
      return st.some((s) => s !== 'pending') ? 'running' : 'pending';
    };
    const status = new Map(
      units.map((u) => [u.repo_id, relayHeld(u.repo_id) ? 'waiting_human' : standing(u.repo_id)]),
    );
    out.push({
      id: b.id,
      no: bundleNo(b.seqNo),
      environment_id: env.id,
      notify_sent_at: b.notifySentAt?.toISOString() ?? null,
      units: units.map((u) => {
        const task = tasks.find((x) => x.repoId === u.repo_id);
        const st = status.get(u.repo_id)!;
        const blocker = units.find(
          (x) => u.after.includes(x.repo_id) && status.get(x.repo_id) !== 'done',
        );
        return {
          repo_id: u.repo_id,
          repo: u.repo,
          role: u.role,
          after: u.after,
          release_task_id: task?.id ?? null,
          status: st,
          waiting_for: st === 'pending' ? (blocker?.repo ?? null) : null,
          version: task?.version ?? null,
          live_version:
            live.find((x) => x.repoId === u.repo_id && x.flow !== flow.id)?.version ?? null,
          live_stale:
            stale.some((x) => x.repoId === u.repo_id) &&
            !['effective', 'effective_pending_retest'].includes(task?.status ?? ''),
          published: (() => {
            const out = u.role === 'package' ? outOf('pkg_publish', u.repo_id) : null;
            return out?.version
              ? { from: (out.from as string | null) ?? null, to: String(out.version) }
              : null;
          })(),
          upgrades: ((outOf('dep_upgrade', u.repo_id)?.bumps ?? []) as UnitUpgrade[]).map((b) => ({
            ...b,
            repo: units.find((x) => x.repo_id === b.repo)?.repo ?? b.repo,
          })),
          upgrade_commit: (() => {
            const out = outOf('dep_upgrade', u.repo_id);
            return out?.changed ? String(out.head_sha) : null;
          })(),
          needs_relay: relayHeld(u.repo_id),
        };
      }),
    });
  }
  return out;
}

/** The repo a started delivery is about, with the release settings it was compiled with. */
async function planTarget(tx: Tx, projectId: string, plan: Plan) {
  // a step of the whole delivery carries it; a bundle that only merges has none: its last unit
  const c = cfgOf(plan.nodes.find((n) => !cfgOf(n).unit) ?? plan.nodes.at(-1));
  const [target] = await tx
    .select()
    .from(repoTargets)
    .where(and(eq(repoTargets.projectId, projectId), eq(repoTargets.repoId, c.repo_id)))
    .orderBy(sql`${repoTargets.deletedAt} desc nulls first`)
    .limit(1);
  if (!target) return null;
  const id = plan.nodes
    .map(cfgOf)
    .find((x) => x.repo_id === c.repo_id && x.release_config_id)?.release_config_id;
  const [rc] = id ? await tx.select().from(releaseConfigs).where(eq(releaseConfigs.id, id)) : [];
  return { target, rc: rc ?? null };
}

/**
 * What the release tab shows before and during a delivery: the project's environments with the
 * version last made live there (from release_tasks, never stored twice) and the settings of the repo
 * the delivery is about, with the people they name.
 */
async function viewFacts(
  tx: Tx,
  t: typeof tickets.$inferSelect,
  stages: DeliveryStages,
  plan: Plan | null,
) {
  const envs = await tx
    .select()
    .from(environments)
    .where(and(eq(environments.projectId, t.projectId), isNull(environments.deletedAt)))
    .orderBy(asc(environments.sortOrder), asc(environments.createdAt));
  const live = envs.length
    ? await tx
        .select({
          env: releaseTasks.environmentId,
          version: releaseTasks.version,
          commit: releaseTasks.buildCommit,
          ticketId: releaseTasks.ticketId,
          at: releaseTasks.updatedAt,
        })
        .from(releaseTasks)
        .where(
          and(
            inArray(
              releaseTasks.environmentId,
              envs.map((e) => e.id),
            ),
            inArray(releaseTasks.status, LIVE_STATUSES),
          ),
        )
        // newest release first by its number: an older one marked superseded is updated later
        .orderBy(desc(releaseTasks.seqNo))
    : [];
  const found = plan
    ? await planTarget(tx, t.projectId, plan)
    : await deliveryTarget(tx, t, stages);
  const target = found?.target ?? null;
  const rc = found?.rc ?? null;
  const [repo] = target ? await tx.select().from(repos).where(eq(repos.id, target.repoId)) : [];
  const policies = target ? policiesOf(target) : null;
  const shown = envs.filter((e) => e.envTier === 'test_gate' || e.envTier === 'production');
  const { rolled, wentBack } = await rollbacksAfter(
    tx,
    t.id,
    shown.map((e) => e.id),
    live,
  );
  return {
    target,
    rc,
    environments: shown.map((e) => {
      const r = rolled.get(e.id) ?? null;
      return {
        id: e.id,
        env_code: e.envCode,
        name: e.name,
        tier: e.envTier,
        entry_url: e.entryUrl,
        live_version: r ? r.to_version : (live.find((x) => x.env === e.id)?.version ?? null),
        previous_version: r
          ? r.from_version
          : (wentBack.get(e.id) ?? live.filter((x) => x.env === e.id)[1]?.version ?? null),
        rolled_back: r,
      };
    }),
    config:
      target && repo && policies
        ? {
            provider_connector_id: rc?.providerConnectorId ?? null,
            code_connector_id: repo.connectorId,
            test_branch: target.testBranch,
            main_branch: repo.defaultBranch,
            test_reviewers: policies.test_reviewers,
            main_reviewers: policies.main_reviewers,
            test_deployers: policies.test_deployers,
            prod_deployers: policies.prod_deployers,
          }
        : null,
    userIds: [
      ...(await assigneesOf(tx, t.id)),
      ...Object.values(policies ?? {}).flatMap((p) => p.users ?? []),
      ...[...rolled.values()].map((r) => r.operator_id),
    ],
  };
}

/**
 * Per environment, the emergency rollback done after its last release (newest first in `live`):
 * what is live now came from it. It covers the ticket when it went back to a version released
 * before the ticket's own (or one released elsewhere), not to the ticket's version or a later one.
 */
async function rollbacksAfter(
  tx: Tx,
  ticketId: string,
  envIds: string[],
  live: {
    env: string;
    version: string | null;
    commit: string | null;
    ticketId: string;
    at: Date;
  }[],
) {
  const out = new Map<string, EnvRollback>();
  // a rollback between the last two releases: what the last release replaced is its target
  const wentBack = new Map<string, string | null>();
  if (!envIds.length) return { rolled: out, wentBack };
  const rows = await tx
    .select()
    .from(rollbacks)
    .where(and(inArray(rollbacks.environmentId, envIds), eq(rollbacks.status, 'done')))
    .orderBy(desc(rollbacks.finishedAt));
  for (const envId of envIds) {
    const r = rows.find((x) => x.environmentId === envId);
    const tasks = live.filter((x) => x.env === envId);
    if (!r?.finishedAt) continue;
    const to = r.targetSnapshot as { version: string | null; commit: string | null };
    const from = r.beforeSnapshot as { version: string | null; commit: string | null };
    if (tasks[0] && tasks[0].at >= r.finishedAt) {
      // it took off the release before the latest one: the latest replaced its target
      if (tasks[1] && from.version && tasks[1].version === from.version)
        wentBack.set(envId, to.version);
      continue;
    }
    const mine = tasks.find((x) => x.ticketId === ticketId);
    const back = tasks.find(
      (x) => (!!to.commit && x.commit === to.commit) || (!!to.version && x.version === to.version),
    );
    const v = r.verification as RollbackVerification | null;
    out.set(envId, {
      id: r.id,
      from_version: from.version,
      to_version: to.version,
      operator_id: r.operatorId!,
      reason: r.reason,
      started_at: (r.startedAt ?? r.finishedAt).toISOString(),
      finished_at: r.finishedAt.toISOString(),
      readback: v?.readback ?? 'pending',
      business: v?.business ?? 'pending',
      covers_ticket: !!mine && (!back || back.at < mine.at),
    });
  }
  return { rolled: out, wentBack };
}

export async function peopleOf(tx: Tx, ids: (string | null | undefined)[]) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (!want.length) return {};
  const rows = await tx
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(inArray(users.id, want));
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}
