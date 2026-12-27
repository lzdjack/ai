// Connectors, secrets and repositories (docs/06 §2.3 secret tables, §2.4, §2.10, §10.3).
import {
  FIELD_UNMATCHED,
  type AiAccess,
  type FieldUnmatched,
  type ProbeNote,
  type TicketField,
} from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import {
  check,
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
import { runnerKeys, runners } from './runner.ts';
import { enumCheck, projectTable, users, workspaceTable, deletion } from './tenant.ts';

const ts = () => timestamp({ withTimezone: true });

/**
 * One secret (06 §2.10). `platform`: encrypted with its own data key, the data key wrapped by the
 * deployment's master key (standard managed tier). `workspace` (end-to-end tier): `ciphertext` is an
 * envelope sealed on the client to the workspace key `recovery_key_id`; the platform can't open it.
 * `runner`: a personal account sealed on the client to release executors its owner checked, one
 * envelope each in credential_envelopes; nothing here. `ciphertext` is cleared when the secret is
 * revoked and purged.
 */
export const secretItems = workspaceTable(
  'secret_items',
  {
    credentialClass: text().notNull(),
    ownerUserId: uuid().references(() => users.id),
    protection: text().notNull().default('platform'),
    recoveryKeyId: uuid(),
    ciphertext: text(),
    wrappedDek: text(),
    keyEpoch: integer().notNull().default(1),
    rotationState: text().notNull().default('clean'),
    /** last characters for display (•••• 91d0); never enough to use */
    hint: text().notNull().default(''),
  },
  () => [
    enumCheck('secret_items_class_check', 'credential_class', [
      'shared_readonly',
      'workspace_secret',
      'personal_exec',
      'llm_gateway',
    ]),
    enumCheck('secret_items_rotation_check', 'rotation_state', [
      'clean',
      'pending_dek_rotation',
      'exposed_needs_reissue',
      'revoked_purged',
    ]),
    enumCheck('secret_items_protection_check', 'protection', ['platform', 'workspace', 'runner']),
    check(
      'secret_items_workspace_key_check',
      sql`(protection = 'workspace') = (recovery_key_id is not null)`,
    ),
  ],
);

/** A secret sealed to one executor key; personal_exec can never be sealed to a bot_exec key. */
export const credentialEnvelopes = workspaceTable(
  'credential_envelopes',
  {
    secretId: uuid().notNull(),
    runnerKeyId: uuid().notNull(),
    secretClassSnap: text().notNull(),
    targetKeyRole: text().notNull(),
    envelope: jsonb().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'credential_envelopes_secret_fk',
      columns: [t.workspaceId, t.secretId],
      foreignColumns: [secretItems.workspaceId, secretItems.id],
    }),
    foreignKey({
      name: 'credential_envelopes_key_fk',
      columns: [t.workspaceId, t.runnerKeyId],
      foreignColumns: [runnerKeys.workspaceId, runnerKeys.id],
    }),
    unique('credential_envelopes_key').on(t.workspaceId, t.secretId, t.runnerKeyId),
    checkNot(
      'credential_envelopes_no_personal_to_bot',
      "secret_class_snap = 'personal_exec' and target_key_role = 'bot_exec'",
    ),
  ],
  { audit: false },
);

/** Every executor that ever received a secret (06 §2.10): what to re-issue when one is stolen. */
export const secretDeliveries = workspaceTable(
  'secret_deliveries',
  {
    secretId: uuid().notNull(),
    runnerId: uuid().notNull(),
    keyEpoch: integer().notNull(),
    lastDeliveredAt: ts().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'secret_deliveries_runner_fk',
      columns: [t.workspaceId, t.runnerId],
      foreignColumns: [runners.workspaceId, runners.id],
    }),
    unique('secret_deliveries_key').on(t.workspaceId, t.secretId, t.runnerId),
  ],
  { audit: false },
);

/**
 * Zero-knowledge recovery keys (06 §2.10 end-to-end tier, §13.6 item 2; M3r). `workspace_recovery`: the
 * workspace key's public half; its private half exists only sealed, in escrows and on executor keys.
 * `user_recovery`: a holder's own key, its private half wrapped by a key derived from their recovery
 * code (the platform can't unwrap it). A replaced key is `retired_at`; at most one live of each.
 */
export const recoveryKeys = workspaceTable(
  'recovery_keys',
  {
    scope: text().notNull(),
    ownerUserId: uuid().references(() => users.id),
    publicKey: text().notNull(),
    encryptedPrivateKey: text(),
    retiredAt: ts(),
  },
  (t) => [
    enumCheck('recovery_keys_scope_check', 'scope', ['user_recovery', 'workspace_recovery']),
    check(
      'recovery_keys_owner_check',
      sql`(scope = 'user_recovery') = (owner_user_id is not null and encrypted_private_key is not null)`,
    ),
    uniqueIndex('recovery_keys_live_workspace')
      .on(t.workspaceId)
      .where(sql`scope = 'workspace_recovery' and retired_at is null`),
    uniqueIndex('recovery_keys_live_user')
      .on(t.workspaceId, t.ownerUserId)
      .where(sql`scope = 'user_recovery' and retired_at is null`),
  ],
);

/**
 * One copy of the workspace private key for one holder (M3r, user 12-07): sealed on a holder's client
 * to `holder_user_id`'s live user_recovery key. Without `encrypted_private_key` the holder is invited
 * and waits for a holder to confirm them; `lost_at`: their client found no key on the device it runs on.
 */
export const workspaceRecoveryEscrows = workspaceTable(
  'workspace_recovery_escrows',
  {
    recoveryKeyId: uuid().notNull(),
    holderUserId: uuid()
      .notNull()
      .references(() => users.id),
    encryptedPrivateKey: jsonb(),
    invitedBy: uuid().references(() => users.id),
    lostAt: ts(),
  },
  (t) => [
    foreignKey({
      name: 'workspace_recovery_escrows_key_fk',
      columns: [t.workspaceId, t.recoveryKeyId],
      foreignColumns: [recoveryKeys.workspaceId, recoveryKeys.id],
    }),
    unique('workspace_recovery_escrows_holder_key').on(
      t.workspaceId,
      t.recoveryKeyId,
      t.holderUserId,
    ),
  ],
);

export const connectors = workspaceTable(
  'connectors',
  {
    ...deletion(),
    name: text().notNull(),
    pluginId: text().notNull(),
    category: text().notNull(),
    /** non-secret settings (base URL …), validated against the plugin's configSchema */
    config: jsonb().notNull().default({}),
    credentialClass: text().notNull().default('shared_readonly'),
    scope: text().notNull().default('workspace'),
    ownerUserId: uuid().references(() => users.id),
    status: text().notNull().default('enabled'),
    healthState: text().notNull().default('ok'),
    secretId: uuid(),
    /**
     * A person's own account (scope 'user', personal_exec) hangs under the shared connector it is an
     * account on: merging with your GitLab token, releasing with your Apollo account (06 §2.3 Plane B).
     */
    parentConnectorId: uuid(),
    /** ticket sources: the platform's custom fields brought with its reports, and what becomes of a
     * report no rule's field conditions hold for (06 §4.8) */
    ticketFields: jsonb().$type<TicketField[]>().notNull().default([]),
    fieldUnmatched: text().$type<FieldUnmatched>().notNull().default('queue'),
    /** code sources: which repositories the AI may look in (06 §16.20.1 第 39 条) */
    aiAccess: jsonb().$type<AiAccess>().notNull().default({ mode: 'attached', groups: [] }),
  },
  (t) => [
    foreignKey({
      name: 'connectors_parent_fk',
      columns: [t.workspaceId, t.parentConnectorId],
      foreignColumns: [t.workspaceId, t.id],
    }),
    uniqueIndex('connectors_personal_key')
      .on(t.parentConnectorId, t.ownerUserId)
      .where(sql`parent_connector_id is not null and deleted_at is null`),
    foreignKey({
      name: 'connectors_secret_fk',
      columns: [t.workspaceId, t.secretId],
      foreignColumns: [secretItems.workspaceId, secretItems.id],
    }),
    enumCheck('connectors_scope_check', 'scope', ['workspace', 'user']),
    enumCheck('connectors_status_check', 'status', ['enabled', 'disabled']),
    enumCheck('connectors_field_unmatched_check', 'field_unmatched', FIELD_UNMATCHED),
    checkNot(
      'connectors_personal_only_user',
      "credential_class = 'personal_exec' and scope <> 'user'",
    ),
  ],
);

export const repos = workspaceTable(
  'repos',
  {
    ...deletion(),
    sourceType: text().notNull().default('connector'),
    connectorId: uuid(),
    remoteRepoId: text(),
    localPath: text(),
    /** group/name as the platform shows it */
    path: text().notNull(),
    cloneUrl: text().notNull(),
    accessMode: text().notNull().default('read_only'),
    defaultBranch: text().notNull(),
    /** where the Repo Atlas of a repo@sha is cached (06 §5.7 item 4; filled from M2i-3) */
    atlasSnapshotKey: text(),
  },
  (t) => [
    foreignKey({
      name: 'repos_connector_fk',
      columns: [t.workspaceId, t.connectorId],
      foreignColumns: [connectors.workspaceId, connectors.id],
    }),
    uniqueIndex('repos_remote_key')
      .on(t.workspaceId, t.connectorId, t.remoteRepoId)
      .where(sql`connector_id is not null and deleted_at is null`),
    // a repository is in the list once: attaching the same path again reuses the row, and
    // restoring a removed one while it was added back is refused as a key conflict
    uniqueIndex('repos_path_key')
      .on(t.workspaceId, t.connectorId, t.path)
      .where(sql`connector_id is not null and deleted_at is null`),
    // a local code folder is added once per workspace (06 §2.9; local folders come with M3)
    uniqueIndex('repos_local_path_key')
      .on(t.workspaceId, t.localPath)
      .where(sql`source_type = 'local' and deleted_at is null`),
    enumCheck('repos_source_check', 'source_type', ['connector', 'local']),
    enumCheck('repos_access_check', 'access_mode', ['read_write', 'read_only']),
  ],
  { unaudited: ['atlas_snapshot_key'] },
);

/**
 * Who may do a delivery action (06 §2.4 unified policy): the ticket's assignee, anyone holding the
 * permission in scope, named people, or the reporter (retest default). Stored as JSON, checked by
 * the delivery service through ActionGate, never by role name.
 */
export interface ActorPolicy {
  type: 'assignee' | 'anyone' | 'users' | 'reporter';
  users?: string[];
}

/**
 * A buildable target of a repository inside a project (06 §2.4). The probe's guess lives in
 * auto_detected_meta; values a person set live in manual_overrides (field → value) and win; the
 * effective settings are merged on read, never stored twice. Who does each delivery step is set here,
 * released or not; a new target starts from the workspace's values (scoped_configs).
 */
export const repoTargets = projectTable(
  'repo_targets',
  {
    ...deletion(),
    repoId: uuid().notNull(),
    packageDir: text().notNull().default('.'),
    /** the environment branch merged into before releasing to test (06 §2.4); null: single trunk */
    testBranch: text(),
    testReviewers: jsonb().$type<ActorPolicy>().notNull().default({ type: 'assignee' }),
    mainReviewers: jsonb().$type<ActorPolicy>().notNull().default({ type: 'assignee' }),
    testDeployers: jsonb().$type<ActorPolicy>().notNull().default({ type: 'assignee' }),
    prodDeployers: jsonb().$type<ActorPolicy>().notNull().default({ type: 'anyone' }),
    /** who retests by default: one person, never "anyone" */
    retestPolicy: jsonb().$type<ActorPolicy>().notNull().default({ type: 'reporter' }),
    autoDetectedMeta: jsonb(),
    manualOverrides: jsonb().notNull().default({}),
    probeState: text().notNull().default('pending'),
    probedAt: ts(),
    probeNotes: jsonb().$type<ProbeNote[]>().notNull().default([]),
  },
  (t) => [
    foreignKey({
      name: 'repo_targets_repo_fk',
      columns: [t.workspaceId, t.repoId],
      foreignColumns: [repos.workspaceId, repos.id],
    }),
    uniqueIndex('repo_targets_key')
      .on(t.projectId, t.repoId, t.packageDir)
      .where(sql`deleted_at is null`),
    index('repo_targets_repo_idx').on(t.repoId),
    enumCheck('repo_targets_probe_check', 'probe_state', ['pending', 'done', 'failed']),
  ],
);

function checkNot(name: string, forbidden: string) {
  return check(name, sql.raw(`not (${forbidden})`));
}
