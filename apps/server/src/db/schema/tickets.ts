// Tickets, rounds and what a round delivered (docs/06 §2.5, §2.4 environments, §3.1, §3.2, §5.7).
// P4 keeps the columns the first delivery round uses; later steps add columns, not rewrites.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { enumCheck, projectTable, users, deletion, workspaceTable } from './tenant.ts';
import { connectors, repos, secretItems } from './sources.ts';
import {
  DATA_PERMISSIONS,
  ENV_CREDENTIAL_TYPES,
  ENV_LOGIN_STATES,
  ROUND_QUEUE_REASONS,
  ROUND_STATUSES,
  type ItemFieldValues,
  type ReproEnv,
  type RoundLesson,
  type SecondReview,
  type SourceFieldValue,
  TICKET_STATUSES,
  type SupplementStatus,
  type TicketFile,
} from '@cloudcraft/core-protocol';

export const environments = projectTable(
  'environments',
  {
    ...deletion(),
    envCode: text().notNull(),
    envTier: text().notNull(),
    name: text().notNull(),
    entryUrl: text().notNull(),
    sortOrder: integer().notNull().default(0),
  },
  (t) => [
    uniqueIndex('environments_code_key')
      .on(t.projectId, t.envCode)
      .where(sql`deleted_at is null`),
    enumCheck('environments_tier_check', 'env_tier', ['dev', 'test_gate', 'production']),
  ],
);

/**
 * Who the Bot signs in as on an environment (06 §2.4, 01 §11 step 3): a password or a browser cookie
 * sealed in secret_items (bot_exec domain, 06 §2.10), and the data permission people granted it. The
 * last sign-in the Bot tried is written back here when its env_login step ends.
 */
export const envAccounts = projectTable(
  'env_accounts',
  {
    ...deletion(),
    environmentId: uuid().notNull(),
    roleName: text().notNull(),
    /** null for a cookie until the Bot recognises who it is */
    accountName: text(),
    credentialType: text().notNull(),
    secretId: uuid().notNull(),
    dataPermission: text().notNull().default('read_only'),
    loginState: text().notNull().default('unchecked'),
    loginAt: timestamp({ withTimezone: true }),
    loginError: text(),
    identity: text(),
    expiresAt: timestamp({ withTimezone: true }),
    sortOrder: integer().notNull().default(0),
  },
  (t) => [
    foreignKey({
      name: 'env_accounts_env_fk',
      columns: [t.workspaceId, t.environmentId],
      foreignColumns: [environments.workspaceId, environments.id],
    }),
    foreignKey({
      name: 'env_accounts_secret_fk',
      columns: [t.workspaceId, t.secretId],
      foreignColumns: [secretItems.workspaceId, secretItems.id],
    }),
    index('env_accounts_env_idx').on(t.environmentId),
    enumCheck('env_accounts_type_check', 'credential_type', [...ENV_CREDENTIAL_TYPES]),
    enumCheck('env_accounts_permission_check', 'data_permission', [...DATA_PERMISSIONS]),
    enumCheck('env_accounts_login_check', 'login_state', [...ENV_LOGIN_STATES]),
  ],
);

export const tickets = projectTable(
  'tickets',
  {
    sourceType: text().notNull().default('manual'),
    connectorId: uuid(),
    externalId: text(),
    deliveryKey: text().notNull().default(''),
    /** collected tickets (06 §4.3): what people call it on the source (OKR-412), its link, and the
     * report as collected — untrusted material, compared by hash on later collections */
    externalKey: text(),
    sourceUrl: text(),
    sourceSnapshot: jsonb(),
    snapshotHash: text(),
    /** the environment rounds reproduce on (06 §4.3 env_field_mapping); null: the first test one */
    reproEnvCode: text(),
    /** its maker chose no environment: rounds open no browser and reproduce by tests only */
    reproWithoutEnv: boolean().notNull().default(false),
    /** the files it was made with (TicketFile[]), kept as evidences of round 1 */
    attachments: jsonb().$type<TicketFile[]>().notNull().default([]),
    /** the trigger that collected it, and how many earlier tickets the same report already had
     * (06 §4.2: handed over again after closing → 「第 N 次交给 AI」, N = reopen_seq + 1) */
    triggerId: uuid(),
    reopenSeq: integer().notNull().default(0),
    /**
     * The report was withdrawn or closed on its platform while the ticket was still open (06 §3.1,
     * M2k-1): when a collection saw it, and which. The Bot is never stopped for it; releases not yet
     * started wait until a fixer keeps it going (kept_*) or cancels the ticket.
     */
    sourceRecalledAt: timestamp({ withTimezone: true }),
    sourceRecallKind: text(),
    sourceRecallKeptAt: timestamp({ withTimezone: true }),
    sourceRecallKeptBy: uuid().references(() => users.id),
    /** the custom fields its report had (06 §4.8), and when they last changed; shown and read only while
     * the connector still has them picked */
    sourceFields: jsonb().$type<SourceFieldValue[]>().notNull().default([]),
    sourceFieldsAt: timestamp({ withTimezone: true }),
    /** 团队自己加的字段填了什么，按字段的编号（core-protocol/item-fields.ts）；别的种类的、去掉了的也留着 */
    itemFields: jsonb().$type<ItemFieldValues>().notNull().default({}),
    /** 全空间连着排的数字，来自 workspace_counters */
    seqNo: integer(),
    /** 建单时那种事项的编号开头字母；以后种类换了、字母改了，这张的编号都不变 */
    noPrefix: text().notNull().default('M'),
    /** 给人看的编号，例如 M-12；找一张单也按它找 */
    no: text().generatedAlwaysAs(sql`no_prefix || '-' || seq_no::text`),
    title: text().notNull(),
    body: text().notNull().default(''),
    priority: text().notNull().default('P2'),
    reproSteps: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: text().notNull().default('pending'),
    closeReason: text(),
    /** when status became done; the keeping time of its screenshots and videos counts from it */
    closedAt: timestamp({ withTimezone: true }),
    currentRound: integer().notNull().default(0),
    createdBy: uuid().references(() => users.id),
    /**
     * Reserved for phase 2 (06 §14.6 items 1-2, M4): what kind of work it is, the change set slice it
     * was derived from, and context such as origin_ticket_id. M1 tickets are bugs with no parent.
     */
    /** 空间配置里的分诊标签（06 §16.18.2、§16.18.3） */
    labels: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    kind: text().notNull().default('bug'),
    contextMeta: jsonb().notNull().default({}),
    parentRefType: varchar({ length: 32 }),
    parentRefId: uuid(),
  },
  (t) => [
    uniqueIndex('tickets_seq_key')
      .on(t.workspaceId, t.seqNo)
      .where(sql`seq_no is not null`),
    index('tickets_no_idx').on(t.workspaceId, t.no),
    uniqueIndex('tickets_external_key')
      .on(t.workspaceId, t.connectorId, t.externalId, t.deliveryKey)
      .where(sql`external_id is not null`),
    index('tickets_source_fields_idx').using('gin', t.sourceFields.op('jsonb_path_ops')),
    index('tickets_item_fields_idx').using('gin', t.itemFields.op('jsonb_path_ops')),
    index('tickets_kind_idx').on(t.workspaceId, t.kind, t.updatedAt),
    index('tickets_parent_idx')
      .on(t.workspaceId, t.parentRefType, t.parentRefId)
      .where(sql`parent_ref_id is not null`),
    enumCheck('tickets_source_check', 'source_type', ['connector', 'manual', 'system']),
    enumCheck('tickets_status_check', 'status', TICKET_STATUSES),
    enumCheck('tickets_recall_kind_check', 'source_recall_kind', ['recalled', 'closed']),
    check('tickets_repro_env_check', sql`not (repro_without_env and repro_env_code is not null)`),
  ],
  // definer: sys_purge_project_evidence reads closed_at to find screenshots past their keeping time
  { definerAccess: true },
);

export const ticketAssignees = projectTable(
  'ticket_assignees',
  {
    ticketId: uuid().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    source: text().notNull().default('manual'),
  },
  (t) => [
    foreignKey({
      name: 'ticket_assignees_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    unique('ticket_assignees_key').on(t.ticketId, t.userId),
    enumCheck('ticket_assignees_source_check', 'source', [
      'auto',
      'manual',
      'temp_override',
      'triage',
      // 没负责人时系统算给最像的人（docs/06 §16.20.1 U5），单子上写「算你的，不对就转给别人」
      'likely',
    ]),
  ],
);

/** A person's note to the Bot while the round runs (06 §5.5), and what it said about it. */
export interface StoredSupplement {
  id: string;
  text: string;
  /** null: a report of nobody here */
  by: string | null;
  at: string;
  status: SupplementStatus;
  note: string | null;
  /** what somebody else said of the same problem, their request put with the ticket meanwhile (06 §16.22) */
  report?: string;
  /** … and by whom, as it was told */
  name?: string;
  /** that request was taken off the ticket again */
  split?: boolean;
}

export const rounds = projectTable(
  'rounds',
  {
    ticketId: uuid().notNull(),
    roundNo: integer().notNull(),
    cause: text().notNull().default('new'),
    status: text().notNull().default('queued'),
    executorType: text().notNull().default('bot'),
    /** goes up when a person takes the round over: what was queued or leased before is refused */
    fenceToken: integer().notNull().default(1),
    origin: text().notNull().default('auto'),
    /** 「我来接手」(06 §3.1): who, when, and the branch they work on */
    takenOverBy: uuid().references(() => users.id),
    takenOverAt: timestamp({ withTimezone: true }),
    takeoverBranch: text(),
    flowInstanceId: uuid(),
    /** the workflow version this round runs, its delivery included (06 §5.1a D1) */
    workflowTemplateVersionId: uuid(),
    /** the Skill versions each AI step of this round loads, frozen at its start (06 §5.9) */
    skillsSnapshot: jsonb().notNull().default({}),
    /** what the AI had learnt that this round took along, and what it looked up later (06 §16.20 13, 16a) */
    lessonsSnapshot: jsonb().$type<RoundLesson[]>().notNull().default([]),
    /** where it reproduces the problem, as it was when the round started */
    reproEnv: jsonb().$type<ReproEnv>(),
    queueReason: text(),
    /** why the round needs help (machine gate, fact mismatch, engine stop …) */
    helpReason: text(),
    /** notes people gave with 「补充后让 Bot 重试」: [{node_key, reason, note, by, at}] (06 §3.1) */
    retryNotes: jsonb().notNull().default([]),
    /** notes people sent to the Bot while the round ran (06 §5.5), and what it said about each */
    supplements: jsonb().$type<StoredSupplement[]>().notNull().default([]),
    deliveryMode: text(),
    deliveryPayload: jsonb(),
    deliveryDigest: text(),
    riskLevel: text(),
    reviewRev: integer().notNull().default(0),
    /** why an older delivery can no longer be reviewed (contract_updated, phase 2; 06 §14.2) */
    staleReason: text(),
    /** the language the Bot wrote this round's cards in (06 §9.3, from projects.default_locale; M2n) */
    sourceLang: varchar({ length: 16 }),
    /** the contracts this round was built against (06 §14.6 item 2, M4) */
    contractSnapshot: jsonb(),
  },
  (t) => [
    foreignKey({
      name: 'rounds_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    unique('rounds_no_key').on(t.ticketId, t.roundNo),
    uniqueIndex('rounds_active_key')
      .on(t.ticketId)
      .where(sql`status in ('queued', 'fixing', 'needs_help') and deleted_at is null`),
    index('rounds_flow_idx').on(t.flowInstanceId),
    enumCheck('rounds_status_check', 'status', ROUND_STATUSES),
    enumCheck('rounds_queue_reason_check', 'queue_reason', ROUND_QUEUE_REASONS),
    enumCheck('rounds_cause_check', 'cause', [
      'new',
      'code_rejected',
      'test_rejected',
      'mr_rejected',
      'main_conflict',
      'manual_restart',
      'contract_updated',
    ]),
    enumCheck('rounds_executor_check', 'executor_type', ['bot', 'human']),
    enumCheck('rounds_origin_check', 'origin', ['auto', 'human_takeover']),
    enumCheck('rounds_risk_check', 'risk_level', ['L0', 'L1', 'L2']),
  ],
  // definer: sys_purge_project_evidence goes from a screenshot's round to its ticket
  { unaudited: ['lessons_snapshot'], definerAccess: true },
);

export const roundRepoSlices = projectTable(
  'round_repo_slices',
  {
    roundId: uuid().notNull(),
    repoId: uuid().notNull(),
    branch: text().notNull(),
    startSha: text().notNull(),
    headSha: text().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'round_repo_slices_round_fk',
      columns: [t.workspaceId, t.roundId],
      foreignColumns: [rounds.workspaceId, rounds.id],
    }),
    foreignKey({
      name: 'round_repo_slices_repo_fk',
      columns: [t.workspaceId, t.repoId],
      foreignColumns: [repos.workspaceId, repos.id],
    }),
    unique('round_repo_slices_key').on(t.roundId, t.repoId),
  ],
);

/** One host replay verdict (06 §5.7); the fingerprints decide later whether the bot touched them. */
export const verifyRuns = projectTable(
  'verify_runs',
  {
    roundId: uuid().notNull(),
    nodeRunId: uuid(),
    verdict: jsonb().notNull(),
    digests: jsonb().notNull().default({}),
    passed: boolean().notNull(),
    /** how isolated the sandbox that replayed it was (06 §5.3; set once there is more than one tier, M3) */
    isolationTier: text(),
    /** another model's doubts about the delivery (06 §5.7 item 6); null: none was asked for */
    secondReview: jsonb().$type<SecondReview>(),
    /** the remote executor's signature over the verdict, checked before it is accepted (06 §5.7, M3) */
    attestation: jsonb(),
  },
  (t) => [
    foreignKey({
      name: 'verify_runs_round_fk',
      columns: [t.workspaceId, t.roundId],
      foreignColumns: [rounds.workspaceId, rounds.id],
    }),
  ],
  { unaudited: ['second_review'] },
);

/**
 * The review of a round (06 §2.5): one per round — PC and phone, or two assignees, at the same time:
 * whoever writes first wins. The text shown to the reviewer is kept as it was (06 §13.6 item 1).
 */
export const reviews = projectTable(
  'reviews',
  {
    roundId: uuid().notNull(),
    deliveryDigest: text().notNull(),
    reviewRev: integer().notNull(),
    result: text().notNull(),
    reviewerId: uuid()
      .notNull()
      .references(() => users.id),
    selfDelivery: boolean().notNull().default(false),
    comment: text(),
    rejectCategory: text(),
    riskLevel: text(),
    location: jsonb(),
    /** pictures sent back with the comment (M3d-3): [{id, name}] of evidences */
    attachments: jsonb().notNull().default([]),
    textSnapshot: text(),
    /** the check runner's verdict the reviewer saw (gate_verdicts, 06 §16.12 step 9); a person's hand-over has none */
    gateVerdictId: uuid(),
  },
  (t) => [
    foreignKey({
      name: 'reviews_round_fk',
      columns: [t.workspaceId, t.roundId],
      foreignColumns: [rounds.workspaceId, rounds.id],
    }),
    unique('reviews_round_key').on(t.roundId),
    enumCheck('reviews_result_check', 'result', ['approved', 'rejected']),
  ],
);

/**
 * Evidence files of a node run (06 §2.5, §6.2): replay screenshots, the diff snapshots of the
 * delivery and the step's log. M1 keeps the file on the server's disk under the workspace; the row
 * says where and whether it is still there. A person's picture for a send-back or the ticket's AI
 * (M3d-3) is an `attachment`: no node run, uploaded_by says whose, round_id the round it was added in; none
 * while it waits for the ticket its uploader is about to make.
 */
export const evidences = projectTable(
  'evidences',
  {
    roundId: uuid(),
    nodeRunId: uuid(),
    uploadedBy: uuid().references(() => users.id),
    kind: text().notNull().default('screenshot'),
    name: text().notNull(),
    sha256: text().notNull(),
    contentType: text().notNull(),
    sizeBytes: integer().notNull(),
    storageState: text().notNull().default('active'),
    visibilityScope: text().notNull().default('project_only'),
  },
  (t) => [
    unique('evidences_run_name_key').on(t.nodeRunId, t.name),
    index('evidences_round_idx').on(t.roundId),
    enumCheck('evidences_storage_check', 'storage_state', ['active', 'purged_by_ttl']),
    enumCheck('evidences_kind_check', 'kind', [
      'screenshot',
      'diff',
      'log',
      'video',
      'replay',
      'trace',
      'attachment',
    ]),
    check(
      'evidences_attachment_check',
      sql`(kind = 'attachment') = (node_run_id is null) and (kind = 'attachment') = (uploaded_by is not null)`,
    ),
  ],
  // definer: sys_purge_evidence marks expired files across workspaces, never reads their content
  { unaudited: ['storage_state'], definerAccess: true },
);

/**
 * What a reviewer has looked at in a round (06 §6.2): a file of the change or a screenshot. Personal
 * notes behind the 已看 / 已查阅 ticks, never a gate; unticking sets deleted_at.
 */
export const reviewMarks = projectTable(
  'review_marks',
  {
    roundId: uuid().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    kind: text().notNull(),
    /** file: "<repo>/<path>"; evidence: the screenshot's name */
    key: text().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'review_marks_round_fk',
      columns: [t.workspaceId, t.roundId],
      foreignColumns: [rounds.workspaceId, rounds.id],
    }),
    unique('review_marks_key').on(t.roundId, t.userId, t.kind, t.key),
    enumCheck('review_marks_kind_check', 'kind', ['file', 'evidence']),
  ],
  { audit: false, ownerColumn: 'user_id' },
);

/**
 * One eval case (06 §2.13, §8 item 6): a reviewed round frozen for later replays. An approved round
 * whose ticket is done is a pass; a round sent back (code review, retest or MR review) is a negative
 * sample. Frozen once per round and never changed: the report, the repositories at base_sha, what the
 * host replayed, and the final change as base_sha..head_sha per repository (the commits stay in git).
 */
export const evalCases = projectTable(
  'eval_cases',
  {
    ticketId: uuid().notNull(),
    roundId: uuid().notNull(),
    roundNo: integer().notNull(),
    label: text().notNull(),
    /** why a negative sample was sent back; null for a pass */
    rejectCause: text(),
    /** the report as the Bot saw it: title, body, repro steps, priority, collected source */
    ticketSnapshot: jsonb().notNull(),
    /** DeliveryRepoFacts[] of the round: branch, base_sha, head_sha, files, lines */
    repos: jsonb().notNull(),
    /** repro tests, the acceptance check (tests and the commits they are on), whether a browser repro
     * ran, and the host's verdict and fingerprints */
    repro: jsonb().notNull(),
    /** the reviewer's words for a negative sample (comment, category, where) */
    review: jsonb(),
    riskLevel: text(),
    model: text(),
    skillsSnapshot: jsonb().notNull().default({}),
  },
  (t) => [
    foreignKey({
      name: 'eval_cases_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    foreignKey({
      name: 'eval_cases_round_fk',
      columns: [t.workspaceId, t.roundId],
      foreignColumns: [rounds.workspaceId, rounds.id],
    }),
    unique('eval_cases_round_key').on(t.roundId),
    index('eval_cases_project_idx').on(t.projectId, t.createdAt),
    enumCheck('eval_cases_label_check', 'label', ['approved', 'rejected']),
    enumCheck('eval_cases_cause_check', 'reject_cause', [
      'code_rejected',
      'test_rejected',
      'mr_rejected',
    ]),
  ],
);

/** where a replayed case stopped (tools/eval/cases-lib.ts CaseStage) */
export const EVAL_STAGES = [
  'no_plan',
  'no_base',
  'prepare',
  'fix',
  'verify',
  'timeout',
  'interrupted',
  'done',
  'hidden',
  'unchecked',
] as const;

/**
 * One batch of eval replays under one configuration (06 §8 第 6 项, M2f-1): engine, model, thinking
 * and which Skills. Its scores are its eval_results; the comparison sums them in SQL, nothing here.
 */
export const evalRuns = workspaceTable(
  'eval_runs',
  {
    /** what people call this configuration in a comparison */
    name: text().notNull(),
    /** engine, model, api, thinking, skills ('frozen' | 'current'), lessons ('on' | 'off') */
    config: jsonb().notNull(),
    /** which cases were picked (ids, project, label, limit) */
    selection: jsonb().notNull().default({}),
    status: text().notNull().default('running'),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('eval_runs_created_idx').on(t.workspaceId, t.createdAt),
    enumCheck('eval_runs_status_check', 'status', ['running', 'done', 'stopped', 'failed']),
  ],
);

/** One case of an eval run: where it stopped, how long, what it used and cost. Written once. */
export const evalResults = projectTable(
  'eval_results',
  {
    runId: uuid().notNull(),
    caseId: uuid().notNull(),
    stage: text().notNull(),
    reason: text(),
    ms: integer().notNull(),
    requests: integer(),
    inputTokens: integer(),
    outputTokens: integer(),
    cacheReadTokens: integer(),
    /** null when the model has no price */
    costUsd: doublePrecision(),
    /** how often the machine check turned the delivery down; null: no round ran */
    rejections: integer(),
    /** how often the AI looked up what the team had written down; null: no round ran */
    recalls: integer(),
    /** files the Bot changed, as repo/path */
    botFiles: jsonb().notNull().default([]),
    notes: jsonb().notNull().default([]),
  },
  (t) => [
    foreignKey({
      name: 'eval_results_run_fk',
      columns: [t.workspaceId, t.runId],
      foreignColumns: [evalRuns.workspaceId, evalRuns.id],
    }),
    foreignKey({
      name: 'eval_results_case_fk',
      columns: [t.workspaceId, t.caseId],
      foreignColumns: [evalCases.workspaceId, evalCases.id],
    }),
    unique('eval_results_run_case_key').on(t.runId, t.caseId),
    enumCheck('eval_results_stage_check', 'stage', [...EVAL_STAGES]),
  ],
  // scores a batch writes as it runs; what people did is in eval_runs
  { audit: false },
);

/**
 * A collected ticket that must also be closed on the platform it came from (06 §2.7, §3.4): made in
 * the transaction that approves it, only when the source connector's plugin declares
 * capabilities.requires_external_confirm. One for each report the ticket was made of; the fixer's or that
 * report's own handler's 「我已在原单确认」 confirms it — opening the link does not. Runs alongside the release and never blocks it.
 */
export const platformConfirms = projectTable(
  'platform_confirms',
  {
    ticketId: uuid().notNull(),
    connectorId: uuid().notNull(),
    /** which report: the ticket's own, or that of another request put with it */
    externalId: text().notNull(),
    status: text().notNull().default('pending'),
    confirmedBy: uuid().references(() => users.id),
    confirmedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'platform_confirms_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    foreignKey({
      name: 'platform_confirms_connector_fk',
      columns: [t.workspaceId, t.connectorId],
      foreignColumns: [connectors.workspaceId, connectors.id],
    }),
    unique('platform_confirms_ticket_key').on(t.ticketId, t.connectorId, t.externalId),
    enumCheck('platform_confirms_status_check', 'status', ['pending', 'confirmed']),
  ],
);
