// The delivery segment of a ticket (docs/06 §3.3, §2.6; 05 steps 5–12): merge to the test branch,
// release to test, retest, merge back to main, release to production. One delivery flow per approved
// round; its node runs are the progress, merge_requests / release_tasks / test_records the records.
import { Type, type Static } from 'typebox';
import { RELEASE_CONFIG_FIELDS } from './api-admin.ts';
import { RollbackVerification } from './api-rollback.ts';
import {
  DELIVERY_WAIT_REASONS,
  RestartChoices,
  RestartFrom,
  type ReleaseAsk,
} from './api-tickets.ts';
import { Nullable } from './schema-kit.ts';
import { DeliveryStages } from './workflow.ts';

/** release_tasks.status (06 §3.3) */
export const RELEASE_STATUSES = [
  'waiting_lock',
  'waiting_human',
  'running',
  'paused',
  'failed',
  'effective_pending_retest',
  'effective',
  'retest_rejected',
  'superseded',
  /**
   * live, but built against an upstream unit of its bundle that was released again since (04 §5
   * rule 2): it has to be upgraded and released again from its own fix/ branch
   */
  'stale_needs_upgrade',
  'cancelled',
] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];
/** a release not over yet: queued for the lock, waiting for someone's click, running or paused */
export const RELEASE_UNFINISHED: readonly ReleaseStatus[] = [
  'waiting_lock',
  'waiting_human',
  'running',
  'paused',
];

/** release_steps.slot (06 §7.1 craft slots + notify) */
/** An emergency rollback as the release tab shows it (M2q-2). */
export const EnvRollback = Type.Object({
  id: Type.String(),
  from_version: Nullable(Type.String()),
  to_version: Nullable(Type.String()),
  operator_id: Type.String(),
  reason: Type.String(),
  started_at: Type.String(),
  finished_at: Type.String(),
  readback: RollbackVerification.properties.readback,
  business: RollbackVerification.properties.business,
  /** it went back to before this ticket's release: the ticket's change is no longer live */
  covers_ticket: Type.Boolean(),
});
export type EnvRollback = Static<typeof EnvRollback>;

export const RELEASE_SLOTS = ['build', 'publish', 'release', 'verify', 'notify'] as const;
export type ReleaseSlot = (typeof RELEASE_SLOTS)[number];

export const MR_STATES = ['open', 'merged', 'rejected', 'superseded', 'closed'] as const;
export type MrState = (typeof MR_STATES)[number];

export const ReleaseStage = Type.Union([Type.Literal('test'), Type.Literal('production')]);
export type ReleaseStage = Static<typeof ReleaseStage>;

/**
 * The five steps a release shows for each environment (01 §12.2), as the delivery node keys behind
 * each one: merge (to the test branch / back to main) → build and upload → release → verify →
 * notify.
 */
export const DELIVERY_STEPS: Record<ReleaseStage, readonly (readonly string[])[]> = {
  test: [
    ['test_mr_trial', 'test_mr_open', 'test_mr_review', 'test_mr_merge'],
    ['test_build', 'test_publish'],
    ['test_release'],
    ['test_verify'],
    ['test_notify'],
  ],
  production: [
    ['main_mr_trial', 'main_mr_open', 'main_mr_review', 'main_mr_merge'],
    ['prod_build', 'prod_publish'],
    ['prod_release'],
    ['prod_verify'],
    ['prod_notify'],
  ],
};

/**
 * The steps the release list counts for one stage. A flow that ends at the merge into main has only
 * the merge, so its four parts are the steps (01 §10.18).
 */
export const releaseSteps = (
  stage: ReleaseStage,
  stages: DeliveryStages,
): readonly (readonly string[])[] =>
  stages.test || stages.production
    ? DELIVERY_STEPS[stage]
    : DELIVERY_STEPS.production[0]!.map((k) => [k]);

/**
 * A cross-repo bundle's delivery node key carries its release unit: `<step>@<repo id>` (06 §7.4.3).
 * The step part is what the single-repo key would be; steps done once for the whole bundle (notify,
 * retest, the main and production requests) keep the plain key.
 */
export const deliveryStepKey = (key: string) => key.split('@')[0]!;

/**
 * Which environment an approval step (人工确认) holds up, from the plan's node keys in order: after
 * every test step it stands before production (06 §5.1a).
 */
export function approvalStage(keys: readonly string[], gate: string): ReleaseStage {
  const test = new Set([...DELIVERY_STEPS.test.flat(), 'retest']);
  return keys.indexOf(gate) > keys.findLastIndex((k) => test.has(deliveryStepKey(k)))
    ? 'production'
    : 'test';
}

/**
 * What a release unit of a bundle does (00 §5.2, 04 §5): changed business code and is released;
 * changed a library the others link to (`link:` / `file:`), which is merged and built into them;
 * changed nothing but links to a changed library, so it is built and released again; changed a
 * package the others depend on by version, which is published to the package registry; or changed
 * nothing but depends on a changed package by version, so the Bot upgrades it on its fix/ branch and
 * it is released again.
 */
export const BUNDLE_UNIT_ROLES = ['changed', 'library', 'rebuild', 'package', 'upgrade'] as const;
export type BundleUnitRole = (typeof BUNDLE_UNIT_ROLES)[number];

/** A dependency a unit was upgraded to on its fix/ branch (04 §5 rule 3). */
export const UnitUpgrade = Type.Object({
  /** the package unit's repo */
  repo: Type.String(),
  package: Type.String(),
  from: Nullable(Type.String()),
  to: Type.String(),
});
export type UnitUpgrade = Static<typeof UnitUpgrade>;

export const BundleUnitView = Type.Object({
  repo_id: Type.String(),
  repo: Type.String(),
  role: Type.Enum(BUNDLE_UNIT_ROLES),
  /** repos of the bundle this one links to; it is released only after them */
  after: Type.Array(Type.String()),
  /** the unit's release task in this environment; null for a library (nothing to release) */
  release_task_id: Nullable(Type.String()),
  /** where the unit stands: pending (waits for an earlier unit) / running / waiting_human / done / failed */
  status: Type.Enum(['pending', 'running', 'waiting_human', 'done', 'failed', 'cancelled']),
  /** failed / waiting units hold the units after them: the first unfinished one it waits for */
  waiting_for: Nullable(Type.String()),
  version: Nullable(Type.String()),
  /** the version live in the environment before this bundle (from release_tasks) */
  live_version: Nullable(Type.String()),
  /**
   * the live version was built against an upstream unit released again since: it is upgraded and
   * released again in this bundle (04 §5 rule 2)
   */
  live_stale: Type.Boolean(),
  /** a package unit: the version it published to the registry in this bundle (null: not yet) */
  published: Nullable(Type.Object({ from: Nullable(Type.String()), to: Type.String() })),
  /** what the Bot upgraded on the unit's fix/ branch in this bundle, with the commit */
  upgrades: Type.Array(UnitUpgrade),
  upgrade_commit: Nullable(Type.String()),
  /**
   * waiting_human because whoever started the stage may not release this unit (04 §5 rule 4): it
   * waits for someone who may to carry it on (DeliveryView.can.retry names the node)
   */
  needs_relay: Type.Boolean(),
});
export type BundleUnitView = Static<typeof BundleUnitView>;

export const BundleView = Type.Object({
  id: Type.String(),
  no: Type.String(),
  environment_id: Type.String(),
  units: Type.Array(BundleUnitView),
  /** the whole-package notice went out (every unit released and verified) */
  notify_sent_at: Nullable(Type.String()),
});
export type BundleView = Static<typeof BundleView>;

/** 「发布到测试环境」(05 step 5): the latest approved round of the ticket goes to the test environment. */
export const StartTestReleaseRequest = Type.Object({
  round_no: Type.Integer({ minimum: 1 }),
  /** a test_gate environment of the project; default the first one */
  environment_id: Type.Optional(Type.String({ format: 'uuid' })),
  /** who retests (05 step 5: default the reporter) */
  tester_id: Type.Optional(Type.String({ format: 'uuid' })),
});
export type StartTestReleaseRequest = Static<typeof StartTestReleaseRequest>;
/** the delivery flow started; a single-repo release names its release task */
export const StartedTestRelease = Type.Object({
  flow_id: Type.String(),
  release_task_id: Type.Optional(Type.String()),
  release_no: Type.Optional(Type.String()),
});
export type StartedTestRelease = Static<typeof StartedTestRelease>;

/** The MR reviewer approves and merges, or sends the ticket back (05 steps 6, 10). */
export const MergeReviewRequest = Type.Object({
  decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]),
  /** the source head the reviewer saw; a newer push makes this 409 (06 §6.3) */
  expected_head_sha: Type.String({ pattern: '^[0-9a-f]{40}$' }),
  comment: Type.Optional(Type.String({ maxLength: 5000 })),
  /** sending back: where to start again (DeliveryView.restart); default retry_routing.on_review_reject */
  restart_from: Type.Optional(RestartFrom),
});
export type MergeReviewRequest = Static<typeof MergeReviewRequest>;

/** The tester passes or sends back the version on the test environment (05 step 9). */
export const RetestRequest = Type.Object({
  decision: Type.Union([Type.Literal('pass'), Type.Literal('reject')]),
  release_task_id: Type.String({ format: 'uuid' }),
  comment: Type.Optional(Type.String({ maxLength: 5000 })),
  /** sending back: where to start again (DeliveryView.restart); default retry_routing.on_retest_fail */
  restart_from: Type.Optional(RestartFrom),
});
export type RetestRequest = Static<typeof RetestRequest>;

/** A person in charge approves the release before the steps after it (high-compliance preset). */
export const ApprovalRequest = Type.Object({
  decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]),
  comment: Type.Optional(Type.String({ maxLength: 5000 })),
  /** sending back: where to start again (DeliveryView.restart); default retry_routing.on_retest_fail */
  restart_from: Type.Optional(RestartFrom),
});
export type ApprovalRequest = Static<typeof ApprovalRequest>;

/**
 * 「从这一步重试」(06 §3.3): the failed step runs again with the account of whoever clicked. A
 * bundle unit waiting for someone allowed to release it (`<stage>_relay@<repo>`, 04 §5 rule 4) is
 * carried on the same way: the clicker's account releases that unit.
 */
export const RetryDeliveryRequest = Type.Object({
  node_key: Type.String({ minLength: 1, maxLength: 64 }),
  /** only after `plugin_unsure`: somebody looked and it was done, so the step is not run again */
  already_done: Type.Optional(Type.Boolean()),
});
export type RetryDeliveryRequest = Static<typeof RetryDeliveryRequest>;

/** A person's own account on a shared connector (设置 → 我的账号, 01 PC-第一次发布-配账号). */
export const SavePersonalAccountRequest = Type.Object({
  credential: Type.Record(Type.String(), Type.Unknown()),
});
export type SavePersonalAccountRequest = Static<typeof SavePersonalAccountRequest>;

/** Who may do a delivery action (06 §2.4 unified policy); names of `users` are in DeliveryView.people. */
export const ActorPolicyView = Type.Object({
  type: Type.Enum(['assignee', 'anyone', 'users', 'reporter']),
  users: Type.Optional(Type.Array(Type.String())),
});
export type ActorPolicyView = Static<typeof ActorPolicyView>;

export const ActorPolicy = Type.Object({
  type: Type.Union([
    Type.Literal('assignee'),
    Type.Literal('anyone'),
    Type.Literal('users'),
    Type.Literal('reporter'),
  ]),
  users: Type.Optional(Type.Array(Type.String({ format: 'uuid' }), { maxItems: 50 })),
});

/**
 * 设置 → 项目 → 发布配置 (01 PC-设置-项目-发布配置), one repository of the project. `target_ref` is
 * what the release connector's `targetSchema` asks for, plus `env_map` (project env_code → the
 * provider's environment). No provider: the repository is not released, only merged. Policies belong
 * to the repository, released or not; those left out keep what is stored.
 */
export const ReleaseConfigRequest = Type.Object({
  repo_id: Type.String({ format: 'uuid' }),
  /** null: not released, only merged (its release settings are taken off); left out: as it is */
  provider_connector_id: Type.Optional(Nullable(Type.String({ format: 'uuid' }))),
  target_ref: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  test_branch: Type.Optional(Nullable(Type.String({ minLength: 1, maxLength: 200 }))),
  test_reviewers: Type.Optional(ActorPolicy),
  main_reviewers: Type.Optional(ActorPolicy),
  test_deployers: Type.Optional(ActorPolicy),
  prod_deployers: Type.Optional(ActorPolicy),
  /** who retests by default (one person: the reporter, an assignee or the named person) */
  retest_policy: Type.Optional(ActorPolicy),
  /** 打开时看到的：别人在这之后改过同一处，先不改（docs/10 §13.4） */
  was: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});
export type ReleaseConfigRequest = Static<typeof ReleaseConfigRequest>;

/** GET …/projects/:id/release-config: the project's modifiable repositories and their settings. */
export const ReleaseSettingsView = Type.Object({
  items: Type.Array(
    Type.Object({
      repo_id: Type.String(),
      repo_path: Type.String(),
      connector_name: Nullable(Type.String()),
      main_branch: Type.String(),
      test_branch: Nullable(Type.String()),
      /** the repository's build command (a command release builds with it) */
      build_command: Nullable(Type.String()),
      /** who does each step of a delivery, released or not */
      policies: Type.Object({
        test_reviewers: ActorPolicyView,
        test_deployers: ActorPolicyView,
        retest_policy: ActorPolicyView,
        main_reviewers: ActorPolicyView,
        prod_deployers: ActorPolicyView,
      }),
      /** where it is released; null: not released, only merged */
      config: Nullable(
        Type.Object({
          id: Type.String(),
          provider_connector_id: Type.String(),
          target_ref: Type.Record(Type.String(), Type.Unknown()),
        }),
      ),
      /**
       * no release settings although the workflow releases and no other repository of the project
       * builds on this one: a ticket changing it cannot be delivered
       */
      release_missing: Type.Boolean(),
    }),
  ),
  /** what the project's workflow releases to: with neither, only the merge settings matter */
  stages: DeliveryStages,
  /** the caller may change them (core:projects:manage) */
  can_manage: Type.Boolean(),
  /** set by the workspace for every project: shown, not changed */
  locked: Type.Array(Type.Enum(Object.values(RELEASE_CONFIG_FIELDS))),
});
export type ReleaseSettingsView = Static<typeof ReleaseSettingsView>;

export const PersonalAccountRow = Type.Object({
  connector_id: Type.String(),
  connector_name: Type.String(),
  plugin_id: Type.String(),
  category: Type.String(),
  /** the plugin's form for one person's account (a JSON schema) */
  personal_auth_schema: Type.Unknown(),
  /** null: not set up yet */
  account: Nullable(
    Type.Object({
      identity: Nullable(Type.String()),
      hint: Type.String(),
      updated_at: Type.String(),
    }),
  ),
});
export type PersonalAccountRow = Static<typeof PersonalAccountRow>;
export const PersonalAccountList = Type.Object({ items: Type.Array(PersonalAccountRow) });
/** PUT …/me/accounts/:id: who the platform says the account is, after its test login. */
export const SavedPersonalAccount = Type.Object({
  connector_id: Type.String(),
  identity: Nullable(Type.String()),
});

/**
 * A merge that ran into its target branch (06 §6.5): found by the trial merge before the MR, or the
 * platform refused the merge (no files known then). Into a test branch it is resolved on port_branch
 * and `resolution` is what resolving changed against git's own merge (a remerge diff).
 */
export const DeliveryConflict = Type.Object({
  files: Type.Array(Type.String()),
  port_branch: Nullable(Type.String()),
  resolution: Nullable(Type.String()),
});
export type DeliveryConflict = Static<typeof DeliveryConflict>;

export const DeliveryNodeView = Type.Object({
  key: Type.String(),
  /** cr_merge / release_deploy / human_gate */
  node_kind: Type.String(),
  /** open / review / merge / request (cr_merge, release_deploy) or the craft slot */
  step: Type.String(),
  /** environment the node is about (test / production stage) */
  /** plugin: a plugin's tool as a step of the delivery (06 §12.2) */
  stage: Type.Enum(['test', 'retest', 'main', 'production', 'approval', 'plugin']),
  /** the step of the workflow template this node belongs to */
  template_key: Nullable(Type.String()),
  /** the step's title in the template version */
  title: Nullable(Type.String()),
  status: Type.Enum([
    'pending',
    'running',
    'waiting_human',
    'done',
    'failed',
    'cancelled',
    'skipped',
  ]),
  attempt_no: Type.Integer(),
  started_at: Nullable(Type.String()),
  finished_at: Nullable(Type.String()),
  /** failed: the reason; "interrupted" when the executor died with an outside change in flight */
  error: Nullable(Type.String()),
  /** a bundle's per-unit node: the unit's repo path; null for steps of the whole delivery */
  repo: Nullable(Type.String()),
  /** an MR's trial merge or merge that ran into the target branch */
  conflict: Nullable(DeliveryConflict),
  /**
   * who may decide an approval step (stage approval), or review an MR (step review): its own
   * repository's reviewers; names of `users` are in DeliveryView.people
   */
  approvers: Nullable(ActorPolicyView),
  /** approval steps: the template step's description */
  description: Nullable(Type.String()),
  /** why a running or waiting_human node is waiting (e.g. no_release_runner, queue, approval) */
  wait_reason: Nullable(Type.Enum([...DELIVERY_WAIT_REASONS])),
  /** a plugin's step that waits for a confirmation card: which plugin, to do what, and whom it asked */
  asks: Nullable(
    Type.Object({
      plugin: Type.String(),
      title: Type.String(),
      /** names are in DeliveryView.people */
      user_ids: Type.Array(Type.String()),
    }),
  ),
});
export type DeliveryNodeView = Static<typeof DeliveryNodeView>;

export const MergeRequestView = Type.Object({
  id: Type.String(),
  direction: Type.Union([Type.Literal('to_env'), Type.Literal('to_main')]),
  repo: Type.String(),
  external_iid: Nullable(Type.String()),
  web_url: Nullable(Type.String()),
  source_branch: Type.String(),
  target_branch: Type.String(),
  head_sha: Nullable(Type.String()),
  merge_sha: Nullable(Type.String()),
  state: Type.Enum(MR_STATES),
  reviewer_id: Nullable(Type.String()),
  merged_by: Nullable(Type.String()),
  comment: Nullable(Type.String()),
  created_at: Type.String(),
});
export type MergeRequestView = Static<typeof MergeRequestView>;

export const ReleaseStepView = Type.Object({
  slot: Type.Enum(RELEASE_SLOTS),
  status: Type.Enum(['running', 'succeeded', 'failed', 'skipped']),
  command: Nullable(Type.String()),
  exit_code: Nullable(Type.Integer()),
  error: Nullable(Type.String()),
  attempt: Type.Integer(),
  /** the step's last log lines, credentials replaced */
  log_tail: Nullable(Type.String()),
  started_at: Type.String(),
  finished_at: Nullable(Type.String()),
});
export type ReleaseStepView = Static<typeof ReleaseStepView>;

export const ReleaseTaskView = Type.Object({
  id: Type.String(),
  no: Type.String(),
  /** the delivery flow it belongs to (a ticket has one per approved round) */
  flow_id: Nullable(Type.String()),
  environment: Type.Object({
    id: Type.String(),
    env_code: Type.String(),
    name: Type.String(),
    tier: Type.String(),
  }),
  repo: Type.String(),
  status: Type.Enum(RELEASE_STATUSES),
  source_branch: Type.String(),
  build_commit: Nullable(Type.String()),
  version: Nullable(Type.String()),
  verified_revision: Nullable(Type.String()),
  triggered_by: Nullable(Type.String()),
  created_at: Type.String(),
  steps: Type.Array(ReleaseStepView),
});
export type ReleaseTaskView = Static<typeof ReleaseTaskView>;

export const TestRecordView = Type.Object({
  id: Type.String(),
  release_task_id: Type.String(),
  version: Nullable(Type.String()),
  tester_id: Type.String(),
  result: Type.Enum(['pending', 'passed', 'rejected']),
  comment: Nullable(Type.String()),
  at: Type.String(),
});
export type TestRecordView = Static<typeof TestRecordView>;

/** What an approver decided at an approval step (人工确认), in any round of the ticket. */
export const ApprovalRecordView = Type.Object({
  /** the node run decided */
  id: Type.String(),
  flow_id: Type.String(),
  node_key: Type.String(),
  user_id: Type.String(),
  result: Type.Enum(['approved', 'rejected']),
  comment: Nullable(Type.String()),
  at: Type.String(),
});
export type ApprovalRecordView = Static<typeof ApprovalRecordView>;

/** GET /v1/workspaces/:ws/tickets/:id/delivery?round_no= */
export const DeliveryQuery = Type.Object({
  /** the release of this round; default the latest one */
  round_no: Type.Optional(Type.Integer({ minimum: 1 })),
});
export type DeliveryQuery = Static<typeof DeliveryQuery>;

/** Project settings a delivery cannot start without: the start refuses with `delivery.<code>`. */
export const DELIVERY_SETUP_GAPS = [
  'no_release_config',
  'no_test_branch',
  'no_test_environment',
  'no_production_environment',
] as const;
export type DeliverySetupGap = (typeof DELIVERY_SETUP_GAPS)[number];

export const DeliveryView = Type.Object({
  ticket_id: Type.String(),
  /** null until someone starts delivering the approved round */
  flow: Nullable(
    Type.Object({ id: Type.String(), round_no: Type.Integer(), status: Type.String() }),
  ),
  stages: DeliveryStages,
  nodes: Type.Array(DeliveryNodeView),
  merge_requests: Type.Array(MergeRequestView),
  release_tasks: Type.Array(ReleaseTaskView),
  test_records: Type.Array(TestRecordView),
  /** newest first */
  approval_records: Type.Array(ApprovalRecordView),
  /** 发正式的三项前置, computed on every read (06 §2.6) */
  prod_gates: Type.Object({
    code_review: Type.Boolean(),
    retest: Type.Boolean(),
    main_merged: Type.Boolean(),
  }),
  /** what the caller may do now (ActionGate) */
  can: Type.Object({
    start_test: Type.Boolean(),
    review_mr: Type.Boolean(),
    retest: Type.Boolean(),
    request_main: Type.Boolean(),
    release_prod: Type.Boolean(),
    /** an approval step waits on the caller */
    approve: Type.Boolean(),
    retry: Nullable(Type.String()),
  }),
  /**
   * what the project has not set up yet for the approved round's delivery to start (then
   * can.start_test is false); empty when nothing is missing or nothing can be started now
   */
  setup_gaps: Type.Array(Type.Enum([...DELIVERY_SETUP_GAPS])),
  /** where sending back the waiting step may start again; null when nothing waits on a decision */
  restart: Nullable(RestartChoices),
  /** personal accounts the next action needs but the caller has not set up (connector ids) */
  missing_accounts: Type.Array(Type.String()),
  /**
   * The project's environments with the version last made live there by a release of this
   * workspace (computed from release_tasks; null when nothing was released yet).
   */
  environments: Type.Array(
    Type.Object({
      id: Type.String(),
      env_code: Type.String(),
      name: Type.String(),
      tier: Type.String(),
      entry_url: Type.String(),
      live_version: Nullable(Type.String()),
      /** the version live before that one */
      previous_version: Nullable(Type.String()),
      /**
       * an emergency rollback done after the last release here (then live_version is the version it
       * went back to); null when a release came after it or there was none
       */
      rolled_back: Nullable(EnvRollback),
    }),
  ),
  /**
   * the settings of the repository the delivery is about: the last released one, or — nothing
   * released — the last changed one; null when the project has no repository to change
   */
  config: Nullable(
    Type.Object({
      /** null: it has no release settings */
      provider_connector_id: Nullable(Type.String()),
      /** the code source the MRs go through (the reviewer's own account merges) */
      code_connector_id: Nullable(Type.String()),
      test_branch: Nullable(Type.String()),
      main_branch: Type.String(),
      test_reviewers: ActorPolicyView,
      main_reviewers: ActorPolicyView,
      test_deployers: ActorPolicyView,
      prod_deployers: ActorPolicyView,
    }),
  ),
  /** who retests: the flow's tester, or before it starts the default (the reporter) */
  tester_id: Nullable(Type.String()),
  /**
   * the template asks for another tester: who may not be picked (the reporter and who works on the
   * ticket). Null without that rule.
   */
  barred_testers: Nullable(Type.Array(Type.String())),
  /** a cross-repo delivery: its bundles (test, then production), each with its units in order */
  bundles: Type.Array(BundleView),
  /** display names of everyone the view refers to */
  people: Type.Record(Type.String(), Type.String()),
});
export type DeliveryView = Static<typeof DeliveryView>;

/**
 * Where one release stands: a ticket's approved round going to one environment. Computed on every
 * read from the delivery flow's node runs, MRs, release tasks and test records.
 *
 * before: approved, nobody has started its delivery yet; stale: an upstream package or library moved
 * on, this version must be upgraded before its retest; main_request: retest passed, waiting for
 * someone to ask for the merge back to main; release_ready: waiting for the production click, which
 * merges it back to main first unless that was done before; review_rejected / retest_rejected: sent back by the merge reviewer or the tester,
 * the next round started; main_conflict: the merge back ran into main, the next round resolves it;
 * approval: a person-in-charge step of the template (人工确认) waits on its approvers.
 */
export const RELEASE_ROW_STATES = [
  'before',
  'merge_review',
  'releasing',
  'failed',
  'pending_retest',
  'stale',
  'retest_passed',
  'main_request',
  'release_ready',
  'effective',
  'review_rejected',
  'retest_rejected',
  'main_conflict',
  'approval',
  'cancelled',
] as const;
export type ReleaseRowState = (typeof RELEASE_ROW_STATES)[number];

/** What a row waits for; null: nothing a person does. With no test stage the first click merges into main. */
export function releaseAsk(x: Pick<ReleaseRow, 'state' | 'stages'>): ReleaseAsk | null {
  switch (x.state) {
    case 'before':
      return x.stages.test ? 'test_request' : 'main_request';
    case 'pending_retest':
      return 'retest';
    case 'release_ready':
      return 'prod_request';
    case 'merge_review':
    case 'main_request':
    case 'approval':
      return x.state;
    default:
      return null;
  }
}

export const ReleaseRow = Type.Object({
  /** stable while the release moves on: ticket, round and stage */
  key: Type.String(),
  ticket_id: Type.String(),
  ticket_no: Type.String(),
  ticket_title: Type.String(),
  round_no: Type.Integer(),
  /** production also stands for the merge into main of a flow with no release at all */
  stage: ReleaseStage,
  /** the stages this round's flow runs; both false: it ends at the merge into main */
  stages: DeliveryStages,
  /** null before the project has such an environment, and for a flow with no release */
  environment_name: Nullable(Type.String()),
  repo: Nullable(Type.String()),
  version: Nullable(Type.String()),
  /** a cross-repo bundle in this environment (B-<n>); the row then names the package */
  bundle_no: Nullable(Type.String()),
  /** the list's groups (docs/02): in progress, waiting for the caller, finished */
  group: Type.Enum(['running', 'waiting', 'done']),
  state: Type.Enum(RELEASE_ROW_STATES),
  /** index into releaseSteps(stage, stages) for merge_review / releasing / failed */
  step: Nullable(Type.Integer()),
  /** steps of this stage already done, of releaseSteps(stage, stages) */
  steps_done: Type.Integer(),
  /** the caller's own releases: theirs to fix, started, retest or act on */
  mine: Type.Boolean(),
  /** this stage's merge ran into its target branch (06 §6.5) */
  conflict: Type.Boolean(),
  /** whose avatar the row shows */
  person_id: Nullable(Type.String()),
  /** the ticket's (first) assignee, shown as 修复人 in the release detail */
  assignee_id: Nullable(Type.String()),
  /** merge_review: who may review */
  reviewers: Nullable(ActorPolicyView),
  /** pending_retest / retest_passed / retest_rejected: the tester */
  tester_id: Nullable(Type.String()),
  /** when it started (running) or last moved (finished) */
  at: Type.String(),
  /**
   * effective on production, and an emergency rollback took it off since (the ticket list's 「正式已
   * 回滚」): the version it went back to, who did it and when; null otherwise
   */
  rolled_back: Nullable(
    Type.Object({
      version: Nullable(Type.String()),
      operator_id: Nullable(Type.String()),
      at: Type.String(),
    }),
  ),
});
export type ReleaseRow = Static<typeof ReleaseRow>;

/** GET /v1/workspaces/:ws/releases */
export const ReleaseList = Type.Object({
  items: Type.Array(ReleaseRow),
  next_cursor: Nullable(Type.String()),
  has_more: Type.Boolean(),
  /** display names of everyone the rows refer to */
  people: Type.Record(Type.String(), Type.String()),
});
export type ReleaseList = Static<typeof ReleaseList>;
