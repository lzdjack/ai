// Accounts, sessions, roles, invitations and notifications (docs/06 §2.3, §2.8, §2.9, §10.1).
// Class A (global, authorised by user id): user_auth_tokens, refresh_tokens, ws_tickets, admin_sessions,
// auth_rate_limits, and the reserved user_auth_methods (SSO, M3) and devices (phone push, M3). Class B/C (workspace, FORCE RLS): roles, role_bindings, workspace_invitations,
// notifications.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { LOGIN_CLIENTS, type LoginClient } from '../events.ts';
import { enumCheck, organizations, users, workspaces, workspaceTable } from './tenant.ts';

const ts = () => timestamp({ withTimezone: true });

/**
 * An outside identity of an account (06 §2.3, §13.6 item 8). provider is an open name (oidc / saml /
 * scim:<plugin>), never a fixed list of vendors. 单点登录 (M3p): tenant_key is the identity provider
 * (workspace_sso_providers.id), subject its stable id for the person (OIDC sub, SAML NameID); once
 * linked, the person is known by it, not by the address.
 */
export const userAuthMethods = pgTable(
  'user_auth_methods',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    provider: varchar({ length: 64 }).notNull(),
    subject: text().notNull(),
    tenantKey: text(),
    createdAt: ts().notNull().defaultNow(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('user_auth_methods_subject_key').on(t.provider, t.tenantKey, t.subject),
    index('user_auth_methods_user_idx').on(t.userId),
  ],
);

/**
 * Reserved for phone push (06 §2.8, §13.6 item 4; M3): one device of a person and how it is pushed
 * to. Empty until the phone client; desktop notices go over the WebSocket.
 */
export const devices = pgTable(
  'devices',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    platform: text().notNull(),
    pushChannel: text(),
    pushToken: text(),
    lastSeenAt: ts(),
    createdAt: ts().notNull().defaultNow(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    index('devices_user_idx').on(t.userId),
    enumCheck('devices_platform_check', 'platform', ['mac', 'windows', 'ios', 'android']),
    enumCheck('devices_push_channel_check', 'push_channel', [
      'apns',
      'fcm',
      'vendor_push_proxy',
      'webhook',
    ]),
  ],
);

/**
 * 单点登录 (M3p): one sign-in or admin test started in the browser, until it is traded or lapses
 * (SSO_ATTEMPT_MINUTES). The state given to the identity provider and the one-time code given to
 * the client are stored hashed. A test keeps the settings tried, sealed, and creates nobody.
 */
export const ssoLoginAttempts = pgTable(
  'sso_login_attempts',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    providerId: uuid().notNull(),
    kind: text().notNull(),
    client: text(),
    stateHash: text().notNull(),
    /** OIDC, between us and the identity provider */
    nonce: text(),
    codeVerifier: text(),
    /** SAML: the request id; cleared when the answer comes, so an answer is taken once */
    samlRequestId: text(),
    /** the client's PKCE challenge (S256) */
    clientChallenge: text(),
    /** a test: the settings tried, sealed, their hash, who tests */
    draftCiphertext: text(),
    draftWrappedDek: text(),
    draftHash: text(),
    testerId: uuid().references(() => users.id),
    status: text().notNull().default('pending'),
    userId: uuid().references(() => users.id),
    email: text(),
    error: text(),
    codeHash: text(),
    createdAt: ts().notNull().defaultNow(),
    expiresAt: ts().notNull(),
    finishedAt: ts(),
    usedAt: ts(),
  },
  (t) => [
    uniqueIndex('sso_login_attempts_state_key').on(t.stateHash),
    uniqueIndex('sso_login_attempts_code_key').on(t.codeHash),
    enumCheck('sso_login_attempts_kind_check', 'kind', ['login', 'test']),
    enumCheck('sso_login_attempts_client_check', 'client', ['desktop', 'mobile', 'web']),
    enumCheck('sso_login_attempts_status_check', 'status', ['pending', 'passed', 'failed']),
  ],
);

/** One-time codes by e-mail (06 §2.9): never stored in clear, at most 5 tries. */
export const userAuthTokens = pgTable(
  'user_auth_tokens',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** null for register codes: the account does not exist yet */
    userId: uuid().references(() => users.id),
    purpose: text().notNull(),
    salt: text().notNull(),
    emailHmac: text().notNull(),
    tokenHash: text().notNull(),
    attempts: integer().notNull().default(0),
    expiresAt: ts().notNull(),
    usedAt: ts(),
    revokedAt: ts(),
    createdAt: ts().notNull().defaultNow(),
  },
  (t) => [
    index('user_auth_tokens_lookup_idx').on(t.emailHmac, t.purpose, t.createdAt),
    enumCheck('user_auth_tokens_purpose_check', 'purpose', [
      'register_otp',
      'self_password_reset_otp',
      'admin_reset_link',
    ]),
  ],
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    /** one sign-in: the tokens it is refreshed into keep it, so signing out ends all of them */
    sessionId: uuid().notNull().defaultRandom(),
    deviceId: text(),
    /** 在哪种客户端上登录的：换新令牌时照旧，之后的操作都按它记从哪来 */
    client: text().$type<LoginClient>().notNull().default('pc'),
    tokenHash: text().notNull().unique(),
    expiresAt: ts().notNull(),
    revokedAt: ts(),
    /**
     * why it stopped working. rotated: refreshed into a new one; signed_out; ended: password reset or
     * change, member deactivated; replayed: ended with all others after a rotated one came back
     */
    endReason: text(),
    createdAt: ts().notNull().defaultNow(),
  },
  (t) => [
    index('refresh_tokens_user_idx').on(t.userId),
    enumCheck('refresh_tokens_client_check', 'client', LOGIN_CLIENTS),
    enumCheck('refresh_tokens_end_reason_check', 'end_reason', [
      'rotated',
      'signed_out',
      'ended',
      'replayed',
    ]),
  ],
);

/**
 * One-time tickets bound to (user, workspace, channel); long tokens never go in URLs. `client` and
 * `admin` open the workbench's and /admin's WebSocket (15 seconds, 06 §3.7); `admin_handoff` is the
 * 60-second code the desktop hands to /admin in the URL fragment (06 §10.1).
 */
export const wsTickets = pgTable(
  'ws_tickets',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    workspaceId: uuid().notNull(),
    channel: text().notNull().default('client'),
    /** group_handoff: the group whose 集团管理后台 it opens (workspace_id: the admin's own workspace in it) */
    organizationId: uuid().references(() => organizations.id),
    /** 拿登录钥匙换的票：连上以后只看得到这把钥匙自己的对话 */
    accessKeyId: uuid(),
    /** cli_login（10 §9.5）：来换钥匙的要拿得出这串的原文；和是哪台电脑 */
    challenge: text(),
    device: text(),
    tokenHash: text().notNull().unique(),
    expiresAt: ts().notNull(),
    usedAt: ts(),
  },
  () => [
    enumCheck('ws_tickets_channel_check', 'channel', [
      'client',
      'admin',
      'admin_handoff',
      'group_handoff',
      'cli_login',
    ]),
    check(
      'ws_tickets_cli_login_check',
      sql`channel <> 'cli_login' or (challenge is not null and device is not null)`,
    ),
  ],
);

/**
 * A signed-in /admin (06 §10.1): the browser holds only an HttpOnly cookie whose sha256 is stored
 * here, bound to one workspace. Signing out, a password reset or change ends it; the permission to
 * manage the workspace is checked again on every request.
 */
export const adminSessions = pgTable(
  'admin_sessions',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    workspaceId: uuid().notNull(),
    /**
     * set: a 集团管理后台 session of this group (M3q), which opens only the group's pages; workspace_id
     * is then the admin's own workspace in the group. Null: the workspace's own /admin.
     */
    organizationId: uuid().references(() => organizations.id),
    tokenHash: text().notNull().unique(),
    expiresAt: ts().notNull(),
    revokedAt: ts(),
    createdAt: ts().notNull().defaultNow(),
  },
  (t) => [index('admin_sessions_user_idx').on(t.userId)],
);

/**
 * 集团管理员 (M3q, 06 §10.1): people who look after a group — its summary, invitations and admins.
 * Chosen from members of the group's workspaces (from_workspace_id: where they came from); a new one
 * counts once they accept. Being one gives nothing inside any workspace. Global, authorised in the
 * service by the group the /admin session is for.
 */
export const organizationAdmins = pgTable(
  'organization_admins',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    fromWorkspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    /** pending: asked, not accepted yet · active · declined · removed */
    status: text().notNull(),
    invitedBy: uuid().references(() => users.id),
    acceptedAt: ts(),
    endedAt: ts(),
    rev: integer().notNull().default(0),
    createdAt: ts().notNull().defaultNow(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('organization_admins_live_key')
      .on(t.organizationId, t.userId)
      .where(sql`status in ('pending', 'active')`),
    index('organization_admins_user_idx').on(t.userId),
    enumCheck('organization_admins_status_check', 'status', [
      'pending',
      'active',
      'declined',
      'removed',
    ]),
  ],
);

/**
 * 邀请空间加入集团 (M3q): the workspace's own admin agrees or refuses in its /admin 所属集团; it lapses
 * after CC_GROUP_INVITE_DAYS. One waiting invitation per group and workspace.
 */
export const organizationInvites = pgTable(
  'organization_invites',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    /** pending · accepted · rejected · withdrawn (by the group) · expired is read from expires_at */
    status: text().notNull(),
    invitedBy: uuid()
      .notNull()
      .references(() => users.id),
    expiresAt: ts().notNull(),
    decidedBy: uuid().references(() => users.id),
    decidedAt: ts(),
    rev: integer().notNull().default(0),
    createdAt: ts().notNull().defaultNow(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('organization_invites_pending_key')
      .on(t.organizationId, t.workspaceId)
      .where(sql`status = 'pending'`),
    index('organization_invites_ws_idx').on(t.workspaceId),
    enumCheck('organization_invites_status_check', 'status', [
      'pending',
      'accepted',
      'rejected',
      'withdrawn',
    ]),
  ],
);

/** Per hour and per key (IP, e-mail, account): login, codes, invitation codes (06 §2.9). */
export const authRateLimits = pgTable(
  'auth_rate_limits',
  {
    keyHash: text().notNull(),
    windowStart: ts().notNull(),
    count: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.keyHash, t.windowStart] })],
);

/**
 * Wrong passwords in a row per address (sha256, whether or not it has an account) and the lock they
 * set (CC_LOGIN_LOCK_*): DP10. A right or new password deletes the row.
 */
export const authLoginFailures = pgTable('auth_login_failures', {
  keyHash: text().primaryKey(),
  failures: integer().notNull().default(0),
  lastFailedAt: ts().notNull(),
  lockedUntil: ts(),
});

export const roles = workspaceTable(
  'roles',
  {
    /** built-in key (ws_owner …) or a custom key */
    key: text().notNull(),
    name: text(),
    isBuiltin: boolean().notNull().default(false),
    isOwner: boolean().notNull().default(false),
    /**
     * custom role: every key it grants; built-in role: only keys granted on top of its definition
     * (plugin keys). Read it through app_role_permissions (iam-service rolePermissions), never directly.
     */
    permissions: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** the role a custom role was copied from; null for built-in roles and those made before */
    copiedFromId: uuid(),
  },
  (t) => [
    foreignKey({
      name: 'roles_copied_from_fk',
      columns: [t.workspaceId, t.copiedFromId],
      foreignColumns: [t.workspaceId, t.id],
    }),
    uniqueIndex('roles_key')
      .on(t.workspaceId, t.key)
      .where(sql`deleted_at is null`),
  ],
  { definerAccess: true },
);

export const roleBindings = workspaceTable(
  'role_bindings',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    roleId: uuid(),
    permissionKey: text(),
    scopeType: text().notNull().default('workspace'),
    scopeId: uuid(),
    effect: text().notNull().default('allow'),
    expiresAt: ts(),
  },
  (t) => [
    index('role_bindings_user_idx').on(t.workspaceId, t.userId),
    enumCheck('role_bindings_scope_check', 'scope_type', [
      'workspace',
      'org_unit',
      'project',
      'ticket',
    ]),
    enumCheck('role_bindings_effect_check', 'effect', ['allow', 'deny']),
    sqlCheck('role_bindings_role_xor_key', '(role_id is null) <> (permission_key is null)'),
  ],
  { definerAccess: true },
);

/**
 * The department tree (06 §2.3), edited by hand in M1 (source 'manual'; organisation sync plugins
 * write their own source). Tree writes take the advisory lock cc:org_tree for the workspace.
 * default_package: what members get from the department — M1 applies `projects`
 * ([{project_id, access: 'read' | 'write' | 'none'}]); never personal credentials.
 */
export const orgUnits = workspaceTable(
  'org_units',
  {
    parentId: uuid(),
    name: text().notNull(),
    leadUserId: uuid().references(() => users.id),
    source: text().notNull().default('manual'),
    externalDeptId: text(),
    sortOrder: integer().notNull().default(0),
    defaultPackage: jsonb().notNull().default({}),
  },
  (t) => [
    foreignKey({
      name: 'org_units_parent_fk',
      columns: [t.workspaceId, t.parentId],
      foreignColumns: [t.workspaceId, t.id],
    }),
    index('org_units_parent_idx').on(t.workspaceId, t.parentId),
    uniqueIndex('org_units_name_key')
      .on(
        t.workspaceId,
        sql`coalesce(${t.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        t.name,
      )
      .where(sql`deleted_at is null`),
  ],
  { definerAccess: true },
);

/** Who is in a department: one primary department per member, others as secondments until expires_at. */
export const orgUnitMembers = workspaceTable(
  'org_unit_members',
  {
    orgUnitId: uuid().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    isPrimary: boolean().notNull().default(false),
    expiresAt: ts(),
    source: text().notNull().default('manual'),
  },
  (t) => [
    foreignKey({
      name: 'org_unit_members_unit_fk',
      columns: [t.workspaceId, t.orgUnitId],
      foreignColumns: [orgUnits.workspaceId, orgUnits.id],
    }),
    uniqueIndex('org_unit_members_key')
      .on(t.orgUnitId, t.userId)
      .where(sql`deleted_at is null`),
    uniqueIndex('org_unit_members_primary_key')
      .on(t.workspaceId, t.userId)
      .where(sql`is_primary and deleted_at is null`),
    index('org_unit_members_user_idx').on(t.workspaceId, t.userId),
  ],
  { definerAccess: true },
);

export const workspaceInvitations = workspaceTable(
  'workspace_invitations',
  {
    invitedEmail: text(),
    tokenHash: text().notNull(),
    shortCodeHash: text().notNull(),
    presetRoleId: uuid().notNull(),
    /** a department invitation link (01 §10.7 「生成本部门邀请链接」): joins that department as primary */
    presetOrgUnitId: uuid(),
    presetProjectIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    expiresAt: ts().notNull(),
    acceptedAt: ts(),
    acceptedBy: uuid(),
    revokedAt: ts(),
  },
  (t) => [
    foreignKey({
      name: 'workspace_invitations_unit_fk',
      columns: [t.workspaceId, t.presetOrgUnitId],
      foreignColumns: [orgUnits.workspaceId, orgUnits.id],
    }),
    unique('workspace_invitations_token_key').on(t.tokenHash),
    unique('workspace_invitations_code_key').on(t.shortCodeHash),
    uniqueIndex('workspace_invitations_pending_email_key')
      .on(t.workspaceId, sql`lower(${t.invitedEmail})`)
      .where(sql`accepted_at is null and revoked_at is null and invited_email is not null`),
  ],
  { definerAccess: true },
);

export const notifications = workspaceTable(
  'notifications',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    eventType: text().notNull(),
    refType: text(),
    refId: uuid(),
    dedupeKey: text().notNull(),
    title: text().notNull(),
    body: text().notNull().default(''),
    link: text(),
    /** core: always pushed; plugin rules register their own */
    rule: text().notNull().default('core'),
    readAt: ts(),
    /** critical goes through do-not-disturb (06 §3.7 D10) */
    severity: text().notNull().default('normal'),
    /** pops up outside the app; decided once when written (switches, do-not-disturb, bursts) */
    push: boolean().notNull().default(true),
    /**
     * the burst it belongs to (same kind, same thing, same window): the drawer shows one entry per
     * burst; only its first notice (burst_head) may pop up
     */
    burstKey: text(),
    burstHead: boolean().notNull().default(false),
  },
  (t) => [
    unique('notifications_dedupe_key').on(t.workspaceId, t.userId, t.dedupeKey),
    index('notifications_unread_idx')
      .on(t.workspaceId, t.userId)
      .where(sql`read_at is null`),
    uniqueIndex('notifications_burst_head_key')
      .on(t.workspaceId, t.userId, t.burstKey)
      .where(sql`burst_head`),
    enumCheck('notifications_severity_check', 'severity', ['normal', 'critical']),
  ],
  { ownerColumn: 'user_id', definerAccess: true },
);

/**
 * A person's notification settings in one workspace (06 §2.8 notify_settings; 01 §10.8). Readable by
 * the workspace (whoever writes a notice reads the recipient's switches and quiet hours in the same
 * transaction); only the person changes it, through the service. No row = the recommended defaults.
 */
export const notifySettings = workspaceTable(
  'notify_settings',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    /** null: the account's time zone */
    timezone: text(),
    dndEnabled: boolean().notNull().default(false),
    dndStart: text().notNull().default('22:00'),
    dndEnd: text().notNull().default('08:00'),
    digestHour: integer().notNull().default(18),
    digestEnabled: boolean().notNull().default(true),
    burstWindowSec: integer().notNull().default(300),
    /** switches changed from the kind's defaults: {kind: {desktop?, mobile?}} */
    kinds: jsonb().notNull().default({}),
  },
  (t) => [
    unique('notify_settings_user_key').on(t.workspaceId, t.userId),
    sqlCheck('notify_settings_digest_hour_check', 'digest_hour between 0 and 23'),
    sqlCheck('notify_settings_burst_window_check', 'burst_window_sec between 60 and 3600'),
  ],
);

function sqlCheck(name: string, expr: string) {
  return check(name, sql.raw(expr));
}
