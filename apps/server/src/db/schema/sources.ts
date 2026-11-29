// Connectors, secrets and repositories (docs/06 §2.3 secret tables, §2.4, §2.10, §10.3).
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
 * One secret, encrypted with its own data key; the data key is wrapped by the deployment's master key
 * (standard managed tier, 06 §2.10). `ciphertext` is cleared when the secret is revoked and purged.
 */
export const secretItems = workspaceTable(
  'secret_items',
  {
    credentialClass: text().notNull(),
    ownerUserId: uuid().references(() => users.id),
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
 * Reserved for zero-knowledge recovery (06 §2.3, §2.10 high-sensitivity tier, §13.6 item 2; M3): a
 * recovery public key and its private half wrapped by a key only the client can derive. A user's own
 * key (user_recovery) is seen only by its owner; the workspace's (workspace_recovery, no owner) by the
 * workspace. The multi-copy escrow of the workspace key is not built yet: its columns are not settled
 * (docs/02 「M2a 预留对账」). Empty until M3.
 */
export const recoveryKeys = workspaceTable(
  'recovery_keys',
  {
    scope: text().notNull(),
    ownerUserId: uuid().references(() => users.id),
    publicKey: text().notNull(),
    encryptedPrivateKey: text(),
  },
  () => [enumCheck('recovery_keys_scope_check', 'scope', ['user_recovery', 'workspace_recovery'])],
  { ownerColumn: 'owner_user_id', ownerNullable: true },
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
    // a local code folder is added once per workspace (06 §2.9; local folders come with M3)
    uniqueIndex('repos_local_path_key')
      .on(t.workspaceId, t.localPath)
      .where(sql`source_type = 'local' and deleted_at is null`),
    enumCheck('repos_source_check', 'source_type', ['connector', 'local']),
    enumCheck('repos_access_check', 'access_mode', ['read_write', 'read_only']),
  ],
);

/**
 * A buildable target of a repository inside a project (06 §2.4). The probe's guess lives in
 * auto_detected_meta; values a person set live in manual_overrides (field → value) and win; the
 * effective settings are merged on read, never stored twice.
 */
export const repoTargets = projectTable(
  'repo_targets',
  {
    ...deletion(),
    repoId: uuid().notNull(),
    packageDir: text().notNull().default('.'),
    /** the environment branch merged into before releasing to test (06 §2.4); null: single trunk */
    testBranch: text(),
    autoDetectedMeta: jsonb(),
    manualOverrides: jsonb().notNull().default({}),
    probeState: text().notNull().default('pending'),
    probedAt: ts(),
    probeNotes: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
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
