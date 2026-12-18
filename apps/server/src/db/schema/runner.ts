// Executors and their keys (docs/06 §2.3, §2.10, §5.3a). M1 builds both tables in full; the one
// built-in executor enrolls with a one-time token and gets a long-term secret. Key rotation,
// revocation and remote runners come with M3 and only add logic.
import { sql } from 'drizzle-orm';
import {
  boolean,
  foreignKey,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { enumCheck, users, workspaceTable } from './tenant.ts';

const ts = () => timestamp({ withTimezone: true });

export const RUNNER_ROLES = ['bot', 'release', 'computer'] as const;

export const runners = workspaceTable(
  'runners',
  {
    name: text().notNull(),
    /** required for personal runners (M3) */
    ownerUserId: uuid().references(() => users.id),
    scope: text().notNull().default('team'),
    networkZone: text(),
    networkProfileId: uuid(),
    /** which work it takes: bot (code sandbox) / release (release executor) */
    runnerRoles: text()
      .array()
      .notNull()
      .default(sql`'{bot}'::text[]`),
    priority: integer().notNull().default(0),
    /** finish what is running, take nothing new (06 §13.5 upgrades) */
    drainMode: boolean().notNull().default(false),
    /** pending: token issued, not enrolled yet. Online / offline is read from last_heartbeat_at */
    status: text().notNull().default('pending'),
    lastHeartbeatAt: ts(),
    /** the machine as its last heartbeat described it (runner-transport RunnerHost) */
    host: jsonb(),
    /** 管理员设的 AI 同事电脑并发容量覆盖（{ personal, task }）；null 按执行器心跳默认值（AC8c） */
    computerSlots: jsonb(),
    /** sha256 of the one-time enrollment token (cc_run_live_*), valid 15 minutes */
    enrollTokenHash: text(),
    enrollExpiresAt: ts(),
    /** sha256 of the long-term secret the runner signs in with after enrolling */
    authTokenHash: text(),
  },
  () => [
    uniqueIndex('runners_enroll_token_key')
      .on(sql`enroll_token_hash`)
      .where(sql`enroll_token_hash is not null`),
    enumCheck('runners_scope_check', 'scope', ['personal', 'team', 'cloud']),
    enumCheck('runners_status_check', 'status', ['pending', 'online', 'revoked']),
  ],
  // the heartbeat column changes every few seconds, so no leak probe; enrolling and revoking still
  // go through updateRow and leave events
  { definerAccess: true, audit: false },
);

/**
 * A runner's public keys; the private halves never leave the executor host (06 §2.10): its key domain
 * (X25519, bot_exec or release_exec) and the Ed25519 key it signs its results with (attest). Rotation
 * revokes both and adds the next epoch.
 */
export const runnerKeys = workspaceTable(
  'runner_keys',
  {
    runnerId: uuid().notNull(),
    keyRole: text().notNull(),
    publicKey: text().notNull(),
    keyFingerprint: text().notNull(),
    epoch: integer().notNull().default(1),
    status: text().notNull().default('active'),
    revokedAt: ts(),
    revokedReason: text(),
    /**
     * End-to-end tier (06 §2.10, M3r): the workspace private key sealed to this key by a holder who
     * checked its fingerprint, or by the executor itself when it rotated from a key that had it
     */
    workspaceKeyId: uuid(),
    workspaceKeyEnvelope: jsonb(),
    /** the workspace key's mark on this key (core-protocol e2e `vouch`) */
    workspaceKeyVouch: text(),
    workspaceKeyGrantedBy: uuid().references(() => users.id),
    workspaceKeyGrantedAt: ts(),
  },
  (t) => [
    foreignKey({
      name: 'runner_keys_runner_fk',
      columns: [t.workspaceId, t.runnerId],
      foreignColumns: [runners.workspaceId, runners.id],
    }),
    uniqueIndex('runner_keys_active_key')
      .on(t.runnerId, t.keyRole)
      .where(sql`status = 'active'`),
    enumCheck('runner_keys_role_check', 'key_role', ['bot_exec', 'release_exec', 'attest']),
    enumCheck('runner_keys_status_check', 'status', ['active', 'draining', 'revoked']),
  ],
  { definerAccess: true },
);
