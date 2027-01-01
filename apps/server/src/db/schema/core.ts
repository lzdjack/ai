// Membership, counters, orchestration and side-effect tables (docs/06 §2.3, §2.5, §2.13).
// P1 keeps only the columns the platform skeleton uses; later steps add columns, not rewrites.
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { enumCheck, projectTable, users, workspaceTable } from './tenant.ts';
import { orgUnits, roles } from './iam.ts';

const ts = () => timestamp({ withTimezone: true });
/** PostgreSQL xid8 (64-bit transaction id), read as a decimal string */
const xid8 = customType<{ data: string }>({ dataType: () => 'xid8' });

export const workspaceMembers = workspaceTable(
  'workspace_members',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    accountType: text().notNull().default('human'),
    status: text().notNull().default('active'),
    expiresAt: ts(),
    authzEpoch: integer().notNull().default(0),
  },
  (t) => [
    unique('workspace_members_user_key').on(t.workspaceId, t.userId),
    enumCheck('workspace_members_account_type_check', 'account_type', ['human', 'service']),
    enumCheck('workspace_members_status_check', 'status', ['active', 'disabled']),
  ],
  { definerAccess: true },
);

/** Per-workspace number dispenser (M-<seq>, R-<seq>): UPDATE … RETURNING, no gaps from races. */
export const workspaceCounters = workspaceTable(
  'workspace_counters',
  {
    counterType: text().notNull(),
    nextVal: bigint({ mode: 'number' }).notNull().default(1),
  },
  (t) => [unique('workspace_counters_type_key').on(t.workspaceId, t.counterType)],
  { audit: false },
);

export const FLOW_STATUSES = ['running', 'done', 'failed', 'cancelled'] as const;
export const NODE_STATUSES = [
  'pending',
  'running',
  'waiting_human',
  'done',
  'failed',
  'skipped',
  'skipped_inherited',
  'cancelled',
] as const;

export const flowInstances = projectTable(
  'flow_instances',
  {
    kind: text().notNull(),
    ticketId: uuid(),
    roundId: uuid(),
    parentRefType: text(),
    parentRefId: uuid(),
    workflowTemplateVersionId: uuid(),
    plan: jsonb().notNull(),
    planSchemaVersion: integer().notNull(),
    status: text().notNull().default('running'),
  },
  (t) => [
    enumCheck('flow_instances_kind_check', 'kind', [
      'round',
      'delivery',
      'bundle',
      'eval',
      'trial_build',
      'health_check',
      'rollback',
      'plugin_run',
    ]),
    enumCheck('flow_instances_status_check', 'status', FLOW_STATUSES),
    // 大类（ticket-repo.ts 的 phaseSql）给每张通过的单都查一次在跑的发布
    index('flow_instances_ticket_idx').on(t.ticketId),
  ],
);

export const nodeRuns = projectTable(
  'node_runs',
  {
    flowInstanceId: uuid().notNull(),
    nodeKey: text().notNull(),
    nodeKind: text().notNull(),
    attemptNo: integer().notNull().default(1),
    /** above 0: run again by itself (06 §5.8), counted since a person last sent the flow on */
    autoRetryNo: integer().notNull().default(0),
    /** above 0: after a check sent the work back to the AI by itself (06 §5.7), counted the same way */
    autoReturnNo: integer().notNull().default(0),
    /** per_repo fan-out (06 §5.1a); the repos table and its FK come with P3 */
    repoId: uuid(),
    /** the person whose action opened this run, null when the flow went on by itself */
    actorUserId: uuid(),
    runMode: text().notNull().default('full'),
    status: text().notNull().default('pending'),
    skipReason: text(),
    /** the runner that holds / held this run (06 §2.5 executor_id) */
    executorId: uuid(),
    /**
     * Reserved from 06 §2.5 bot_runs, which M1 keeps here (one node run is one executor attempt): the
     * part an attempt plays and the group of candidates it competes in (independent verifier / critic,
     * 06 §14.6 item 6), and how isolated its sandbox was (06 §5.3, M3).
     */
    role: text(),
    candidateGroupId: uuid(),
    isolationTier: text(),
    structuredOutput: jsonb(),
    /** the Skill versions this run loaded or read (06 §5.9), shown on the delivery card */
    usedSkillVersions: jsonb().notNull().default([]),
    errorRaw: text(),
    startedAt: ts(),
    finishedAt: ts(),
  },
  (t) => [
    // composite FK keeps a node run inside its flow instance's workspace
    foreignKey({
      name: 'node_runs_flow_instance_fk',
      columns: [t.workspaceId, t.flowInstanceId],
      foreignColumns: [flowInstances.workspaceId, flowInstances.id],
    }),
    unique('node_runs_attempt_key')
      .on(t.flowInstanceId, t.nodeKey, t.attemptNo, t.repoId)
      .nullsNotDistinct(),
    // 每份 Skill 最近一次用是什么时候（06 §16.20.1 第 8 条）
    index('node_runs_used_skills_idx')
      .on(t.workspaceId, t.finishedAt)
      .where(sql`used_skill_versions <> '[]'::jsonb`),
    enumCheck('node_runs_run_mode_check', 'run_mode', ['full', 'verify_only']),
    enumCheck('node_runs_status_check', 'status', NODE_STATUSES),
  ],
);

export const WORK_STATUSES = ['queued', 'leased', 'done', 'failed', 'cancelled'] as const;

/** The only task queue: timers and jobs for executors and background workers (06 §2.12). */
export const workItems = workspaceTable(
  'work_items',
  {
    kind: text().notNull(),
    singletonKey: text(),
    payload: jsonb().notNull().default({}),
    runAfter: ts().notNull().defaultNow(),
    attempts: integer().notNull().default(0),
    leaseToken: uuid(),
    leaseOwner: text(),
    leaseExpiresAt: ts(),
    fence: integer().notNull().default(0),
    status: text().notNull().default('queued'),
    lastError: text(),
  },
  (t) => [
    uniqueIndex('work_items_singleton_key')
      .on(t.workspaceId, t.singletonKey)
      .where(sql`status in ('queued', 'leased')`),
    index('work_items_due_idx')
      .on(t.runAfter)
      .where(sql`status = 'queued'`),
    // 从打回里学当天用了多少（06 §16.20.1 第 26 条）
    index('work_items_lesson_draft_idx')
      .on(t.workspaceId, t.updatedAt)
      .where(sql`kind = 'lesson_draft'`),
    // 这个任务上一次为什么停下、等着自己接（06 §16.20.1 U11）
    index('work_items_task_resume_idx')
      .on(sql`(payload->'resume'->>'task_id')`, t.createdAt)
      .where(sql`payload->'resume' is not null`),
    enumCheck('work_items_status_check', 'status', WORK_STATUSES),
  ],
  { audit: false, definerAccess: true },
);

/** One external side effect, registered with an idempotency key before it runs (06 §3.6). */
export const effects = workspaceTable(
  'effects',
  {
    effectKey: text().notNull(),
    nodeRunId: uuid(),
    kind: text().notNull(),
    request: jsonb().notNull(),
    result: jsonb(),
    status: text().notNull().default('pending'),
    verifiedAt: ts(),
  },
  (t) => [
    unique('effects_key').on(t.workspaceId, t.effectKey),
    enumCheck('effects_status_check', 'status', ['pending', 'succeeded', 'failed', 'interrupted']),
  ],
  { audit: false },
);

/**
 * Messages written in the same transaction and delivered after commit. dedupe_key (06 §16.3): the
 * same push, mail or webhook is written once however often the writer retries.
 */
export const outbox = workspaceTable(
  'outbox',
  {
    topic: text().notNull(),
    payload: jsonb().notNull(),
    dedupeKey: text(),
    attempts: integer().notNull().default(0),
    deliveredAt: ts(),
  },
  (t) => [
    index('outbox_pending_idx')
      .on(t.createdAt)
      .where(sql`delivered_at is null`),
    uniqueIndex('outbox_dedupe_key')
      .on(t.workspaceId, t.dedupeKey)
      .where(sql`dedupe_key is not null`),
  ],
  { audit: false },
);

/** Ordered changes pushed to clients; stream_seq is assigned after commit by the relay (06 §3.7). */
export const changeStream = workspaceTable(
  'change_stream',
  {
    streamSeq: bigint({ mode: 'number' }),
    entity: text().notNull(),
    entityId: uuid().notNull(),
    projectId: uuid(),
    op: text().notNull(),
    entityRev: integer().notNull(),
    row: jsonb(),
    /** changed by the AI colleague: a page someone is writing on says so */
    byAi: boolean().notNull().default(false),
    authzEpoch: integer().notNull().default(0),
    /** set for rows only one user may see (their notifications); RLS filters on it */
    recipientUserId: uuid(),
  },
  (t) => [
    unique('change_stream_seq_key').on(t.workspaceId, t.streamSeq),
    index('change_stream_pending_idx')
      .on(t.createdAt)
      .where(sql`stream_seq is null`),
    enumCheck('change_stream_op_check', 'op', ['upsert', 'tombstone']),
  ],
  {
    audit: false,
    mixedProject: true,
    definerAccess: true,
    ownerColumn: 'recipient_user_id',
    ownerNullable: true,
  },
);

/** Written by a trigger on every audited table; each probe must have a matching event (06 §2.8). */
export const auditProbe = workspaceTable(
  'audit_probe',
  {
    tableName: text().notNull(),
    rowId: uuid().notNull(),
    actorUserId: uuid(),
    txid: xid8()
      .notNull()
      .default(sql`pg_current_xact_id()`),
  },
  (t) => [index('audit_probe_tx_idx').on(t.txid)],
  { audit: false, appendOnly: true, definerAccess: true },
);

/**
 * One restore of one recorded change (06 §2.11): the unique key on the target event stops the same
 * change being restored twice, also by two people at once. `events` itself is never updated.
 */
export const operationReverts = workspaceTable(
  'operation_reverts',
  {
    targetEventId: uuid().notNull(),
    /** the restore's own event */
    revertEventId: uuid().notNull(),
    revertedBy: uuid().references(() => users.id),
    /** the client's Idempotency-Key: the same key gets the same answer */
    idempotencyKey: text().notNull(),
  },
  (t) => [
    uniqueIndex('operation_reverts_target_key').on(t.workspaceId, t.targetEventId),
    unique('operation_reverts_revert_key').on(t.revertEventId),
  ],
  { audit: false, appendOnly: true },
);

/**
 * 配置下发与锁定 (06 §2.3 scoped_configs): non-secret settings handed down. `values` ({key: value}) is
 * what projects follow, `locked_keys` what they may not change; `saved` keeps, per locked key, the
 * values repositories had of their own ({key: {repo_target_id: value}}), written back once the key is
 * unlocked. Only the workspace level is used; the department level is kept for later. Secrets
 * (ai_settings, credentials) never live here.
 */
export const scopedConfigs = workspaceTable(
  'scoped_configs',
  {
    scopeType: text().notNull().default('workspace'),
    scopeId: uuid(),
    values: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    lockedKeys: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    saved: jsonb().$type<Record<string, Record<string, unknown>>>().notNull().default({}),
  },
  (t) => [
    uniqueIndex('scoped_configs_scope_key')
      .on(
        t.workspaceId,
        t.scopeType,
        sql`coalesce(${t.scopeId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      )
      .where(sql`deleted_at is null`),
    enumCheck('scoped_configs_scope_check', 'scope_type', ['workspace', 'org_unit', 'project']),
  ],
);

/**
 * 域名验证 (06 §10.1, M2p-4): a domain the workspace claims, proved by a DNS TXT record. Pending
 * claims of one domain may sit in several workspaces; only one may hold it verified (the index is
 * across workspaces, outside RLS). Joining by domain reads `status = 'verified'` (M3).
 */
export const workspaceDomains = workspaceTable(
  'workspace_domains',
  {
    domain: text().notNull(),
    status: text().notNull().default('pending'),
    /** the value of the TXT record, random per claim */
    token: text().notNull(),
    verifiedAt: ts(),
    checkedAt: ts(),
    lastError: text(),
    /**
     * 同域同事自动加入 (M3o): someone signing up with a proven address at this domain joins. Works only
     * while the domain stays verified; a failed daily recheck pauses it until verified again.
     */
    autoJoin: boolean().notNull().default(false),
    /** direct: joins at once; approve: asks, an admin agrees */
    joinMode: text().notNull().default('direct'),
    /** the role a newcomer gets; null: the built-in member role (the workspace default) */
    joinRoleId: uuid(),
    /** the department a newcomer is put in; null: none yet (待分配) */
    joinOrgUnitId: uuid(),
  },
  (t) => [
    foreignKey({
      name: 'workspace_domains_join_role_fk',
      columns: [t.workspaceId, t.joinRoleId],
      foreignColumns: [roles.workspaceId, roles.id],
    }),
    foreignKey({
      name: 'workspace_domains_join_org_unit_fk',
      columns: [t.workspaceId, t.joinOrgUnitId],
      foreignColumns: [orgUnits.workspaceId, orgUnits.id],
    }),
    enumCheck('workspace_domains_join_mode_check', 'join_mode', ['direct', 'approve']),
    uniqueIndex('workspace_domains_ws_domain_key')
      .on(t.workspaceId, t.domain)
      .where(sql`deleted_at is null`),
    uniqueIndex('workspace_domains_verified_key')
      .on(t.domain)
      .where(sql`deleted_at is null and status = 'verified'`),
    enumCheck('workspace_domains_status_check', 'status', ['pending', 'verified', 'failed']),
    enumCheck('workspace_domains_error_check', 'last_error', [
      'not_found',
      'mismatch',
      'dns_error',
    ]),
  ],
  // the sign-up join (app_domain_join) finds the workspace by the domain, across workspaces
  { definerAccess: true },
);

/**
 * 同域加入记录 (M3o): one per person per attempt. Direct joins are written `joined`; with approval
 * they wait `pending` until an admin agrees (`joined`) or refuses (`rejected`), the person withdraws,
 * or they run past CC_DOMAIN_JOIN_REQUEST_DAYS (read as expired, written `expired` when asked again).
 * A refusal keeps the person from asking this workspace again for CC_DOMAIN_JOIN_RETRY_DAYS.
 * Written by the definer functions (the person is not a member yet).
 */
export const workspaceDomainJoins = workspaceTable(
  'workspace_domain_joins',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    domainId: uuid().notNull(),
    status: text().notNull(),
    decidedBy: uuid().references(() => users.id),
    decidedAt: ts(),
  },
  (t) => [
    foreignKey({
      name: 'workspace_domain_joins_domain_fk',
      columns: [t.workspaceId, t.domainId],
      foreignColumns: [workspaceDomains.workspaceId, workspaceDomains.id],
    }),
    uniqueIndex('workspace_domain_joins_pending_key')
      .on(t.workspaceId, t.userId)
      .where(sql`status = 'pending' and deleted_at is null`),
    index('workspace_domain_joins_user_idx').on(t.userId, t.createdAt),
    enumCheck('workspace_domain_joins_status_check', 'status', [
      'joined',
      'pending',
      'rejected',
      'withdrawn',
      'expired',
    ]),
  ],
  { definerAccess: true },
);

/**
 * 单点登录 (M3p): the identity provider for one verified domain of the workspace (OIDC or SAML). Off
 * until a test sign-in passed with its connection settings; changing those while on needs another.
 * Its addresses are /sso/<slug>/… (random, never reused). Sign-in finds it by the mail domain across
 * workspaces, through the definer functions.
 */
export const workspaceSsoProviders = workspaceTable(
  'workspace_sso_providers',
  {
    name: text().notNull(),
    protocol: text().notNull(),
    domainId: uuid().notNull(),
    slug: text().notNull(),
    enabled: boolean().notNull().default(false),
    /** 必须用单点登录: addresses at the domain cannot sign in with a password; owners still can */
    enforced: boolean().notNull().default(false),
    autoJoin: boolean().notNull().default(true),
    /** null: the built-in member role */
    joinRoleId: uuid(),
    /** null: no department yet */
    joinOrgUnitId: uuid(),
    oidcIssuer: text(),
    oidcClientId: text(),
    /** the client secret, sealed (service/secrets.ts) */
    oidcSecretCiphertext: text(),
    oidcSecretWrappedDek: text(),
    samlMetadataUrl: text(),
    samlMetadataXml: text(),
    /** the connection settings a test sign-in passed with (their hash), when and as whom */
    testedHash: text(),
    testedAt: ts(),
    testedEmail: text(),
    lastLoginAt: ts(),
  },
  (t) => [
    foreignKey({
      name: 'workspace_sso_providers_domain_fk',
      columns: [t.workspaceId, t.domainId],
      foreignColumns: [workspaceDomains.workspaceId, workspaceDomains.id],
    }),
    foreignKey({
      name: 'workspace_sso_providers_join_role_fk',
      columns: [t.workspaceId, t.joinRoleId],
      foreignColumns: [roles.workspaceId, roles.id],
    }),
    foreignKey({
      name: 'workspace_sso_providers_join_org_unit_fk',
      columns: [t.workspaceId, t.joinOrgUnitId],
      foreignColumns: [orgUnits.workspaceId, orgUnits.id],
    }),
    uniqueIndex('workspace_sso_providers_slug_key').on(t.slug),
    uniqueIndex('workspace_sso_providers_domain_key')
      .on(t.workspaceId, t.domainId)
      .where(sql`deleted_at is null`),
    enumCheck('workspace_sso_providers_protocol_check', 'protocol', ['oidc', 'saml']),
  ],
  { unaudited: ['last_login_at'], definerAccess: true },
);
