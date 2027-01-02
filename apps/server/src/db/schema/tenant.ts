// Table helper (docs/06 §2.1, §2.3, §13.4 step 1). Every tenant table is created through
// workspaceTable() / projectTable(), which add in one go:
//   id, workspace_id (+ project_id), rev, created_at, updated_at, deleted_at,
//   UNIQUE(workspace_id, id) as the target of composite foreign keys,
//   FK workspace_id → workspaces, composite FK (workspace_id, project_id) → projects,
// and register the table in TENANT_TABLES, from which the RLS policies, FORCE RLS, grants and
// audit probes are generated (security.ts). Tables not made here must be listed in GLOBAL_TABLES.
import {
  AI_INSTRUCTIONS_MAX,
  DEFAULT_LOG_SETTINGS,
  PROJECT_NO_OWNER_POLICIES,
  type LogSettings,
} from '@cloudcraft/core-protocol';
import { sql, type BuildExtraConfigColumns } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
  type PgColumnBuilderBase,
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core';

/**
 * workspace: rows belong to one workspace.
 * project:   rows also belong to one project; visible only if the project is visible.
 * mixed:     project_id is optional; rows with a project follow project visibility.
 */
export type TenantScope = 'workspace' | 'project' | 'mixed';

export interface TenantTableMeta {
  name: string;
  scope: TenantScope;
  /** column holding the workspace id (only `workspaces` itself differs: `id`) */
  workspaceColumn: string;
  /** business table: writes go through write.ts and must leave an event (audit probe trigger) */
  audit: boolean;
  /**
   * columns the system keeps for itself (caches, when something was last read, what a purge marks):
   * a write that changes nothing else leaves no event and no probe
   */
  unaudited: string[];
  /** the SECURITY DEFINER functions (owned by cc_migrator) need to read/write it across workspaces */
  definerAccess: boolean;
  /** append-only for the runtime account */
  appendOnly: boolean;
  /** the runtime account only reads it; every write goes through a SECURITY DEFINER function */
  readOnly: boolean;
  /** the runtime account only reads it; only the check runner's account adds rows (06 §16.12) */
  checkerWrites: boolean;
  /**
   * rows belong to one user as well (e.g. notifications): visible only to that user. With
   * ownerNullable a null owner means "everyone allowed in the workspace / project".
   */
  ownerColumn?: string;
  ownerNullable?: boolean;
  /**
   * a column holding a project id that must be visible to read the row (`projects` itself: `id`).
   * Writes only check the workspace; a new project joins its creator's visible set (functions.sql).
   */
  visibleColumn?: string;
  /**
   * rows sit at one level named by the columns scope / scope_id (module_configs): a project's are for
   * who sees the project, a person's for that person only, the workspace's for everyone in it
   */
  levelled?: boolean;
  /**
   * rows that belong to a row of another table (an AI session's messages, its records; 06 §16.3):
   * readable and writable only while that row is readable, so whoever may read the parent decides
   */
  within?: { table: string; column: string };
  /**
   * mixed tables of the AI colleague: the worker holding a session still reads and writes that
   * session's own row (and its task's) after its owner left the project, to stop it and put it
   * away. Names the column saying which session the row belongs to.
   */
  heldBy?: 'durable_session_id' | 'session_id';
}

export const TENANT_TABLES: TenantTableMeta[] = [];

/** Tables without workspace_id, checked by the tenancy test so nothing slips through unlisted. */
export const GLOBAL_TABLES = [
  'users',
  'user_auth_tokens',
  'refresh_tokens',
  'ws_tickets',
  'admin_sessions',
  'auth_rate_limits',
  'auth_login_failures',
  'organizations',
  'organization_admins',
  'organization_invites',
  'user_auth_methods',
  'sso_login_attempts',
  'devices',
  'plugin_packages',
  'plugin_versions',
] as const;

export interface TenantOptions {
  audit?: boolean;
  unaudited?: string[];
  definerAccess?: boolean;
  appendOnly?: boolean;
  readOnly?: boolean;
  checkerWrites?: boolean;
  ownerColumn?: string;
  ownerNullable?: boolean;
  visibleColumn?: string;
  levelled?: boolean;
  within?: { table: string; column: string };
  heldBy?: TenantTableMeta['heldBy'];
}

const ts = () => timestamp({ withTimezone: true });
const enumCheck = (name: string, column: string, values: readonly string[]) =>
  check(name, sql.raw(`${column} in (${values.map((v) => `'${v}'`).join(', ')})`));
export { enumCheck };

export function registerTenantTable(
  name: string,
  scope: TenantScope,
  o: TenantOptions,
  workspaceColumn = 'workspace_id',
) {
  TENANT_TABLES.push({
    name,
    scope,
    workspaceColumn,
    audit: o.audit ?? true,
    unaudited: o.unaudited ?? [],
    definerAccess: o.definerAccess ?? false,
    appendOnly: o.appendOnly ?? false,
    readOnly: o.readOnly ?? false,
    checkerWrites: o.checkerWrites ?? false,
    ownerColumn: o.ownerColumn,
    ownerNullable: o.ownerNullable,
    visibleColumn: o.visibleColumn,
    levelled: o.levelled,
    within: o.within,
    heldBy: o.heldBy,
  });
}

// Column builders are mutable, so every table gets fresh ones.
const audited = () => ({
  rev: integer().notNull().default(0),
  createdAt: ts().notNull().defaultNow(),
  updatedAt: ts().notNull().defaultNow(),
});

// ---------- global and root tables ----------

/** A global account (class A in 06 §2.3): no workspace, authorised by user id. */
export const users = pgTable(
  'users',
  {
    id: uuid().primaryKey().defaultRandom(),
    email: text().notNull(),
    displayName: text().notNull(),
    status: text().notNull().default('active'),
    /** 'system' follows the device (06 §9.1) */
    locale: varchar({ length: 16 }).notNull().default('zh-CN'),
    /** a plugin skin `<module_id>/<theme id>` chosen in 「我的账号」; null: the default look */
    themeId: text(),
    /** 「个性化」 (06 §16.20.1 第 18 条): how the AI colleague is to talk to them; only they read it */
    aiInstructions: text(),
    timezone: text().notNull().default('Asia/Shanghai'),
    isInstanceAdmin: boolean().notNull().default(false),
    /** Argon2id (06 §10.1); null for accounts that have not set one (seeded demo users) */
    passwordHash: text(),
    emailVerifiedAt: ts(),
    /** first admin of an empty self-hosted instance (06 §10.1): signs in only to set a new password */
    systemBootstrapState: text(),
    ...audited(),
  },
  (t) => [
    uniqueIndex('users_email_lower_key').on(sql`lower(${t.email})`),
    enumCheck('users_status_check', 'status', ['active', 'disabled']),
    enumCheck('users_locale_check', 'locale', ['system', 'zh-CN', 'en-US']),
    check(
      'users_ai_instructions_check',
      sql.raw(`char_length(ai_instructions) between 1 and ${AI_INSTRUCTIONS_MAX}`),
    ),
    enumCheck('users_bootstrap_state_check', 'system_bootstrap_state', [
      'password_change_required',
    ]),
  ],
);

/**
 * A group above several workspaces (06 §2.3, §13.6 item 8): reserved for the group view (M3/M4),
 * empty until then. Workspaces only point at it, so RLS stays per workspace.
 */
export const organizations = pgTable('organizations', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  /** who made it (M3q): a workspace admin, from that workspace's 所属集团 */
  createdBy: uuid().references(() => users.id),
  ...audited(),
});

/** The isolation boundary itself; its own id is the workspace id. */
export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: text().notNull(),
    slug: text().notNull().unique(),
    name: text().notNull(),
    timezone: text().notNull().default('Asia/Shanghai'),
    organizationId: uuid().references(() => organizations.id),
    /** 执行器连的地址 (01 §14.5): what enrollment commands point executors at; null = the deployment's */
    runnerServerUrl: text(),
    ...audited(),
  },
  () => [enumCheck('workspaces_kind_check', 'kind', ['personal', 'organization'])],
);
registerTenantTable('workspaces', 'workspace', { definerAccess: true }, 'id');

// ---------- helper ----------

/**
 * Who deleted a configuration row, why, and which delete took it (a parent's delete gives its live
 * children the same batch, so restoring the parent brings back only those; 06 §2.11 track A).
 */
export const deletion = () => ({
  deletedBy: uuid().references(() => users.id),
  deleteReason: text(),
  deleteBatchId: uuid(),
});

const tail = () => ({ ...audited(), deletedAt: ts() });
const wsBase = () => ({
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id),
});
const projectBase = () => ({ ...wsBase(), projectId: uuid().notNull() });
type Cols<B extends () => object, C> = ReturnType<B> & C & ReturnType<typeof tail>;
type ExtraFn<N extends string, C extends Record<string, PgColumnBuilderBase>> = (
  t: BuildExtraConfigColumns<N, C, 'pg'>,
) => PgTableExtraConfigValue[];

export function workspaceTable<
  TName extends string,
  TCols extends Record<string, PgColumnBuilderBase>,
>(
  name: TName,
  columns: TCols,
  extra: ExtraFn<TName, Cols<typeof wsBase, TCols>> = () => [],
  o: TenantOptions & { mixedProject?: boolean } = {},
) {
  registerTenantTable(name, o.mixedProject ? 'mixed' : 'workspace', o);
  const cols = { ...wsBase(), ...columns, ...tail() } as Cols<typeof wsBase, TCols>;
  return pgTable(name, cols, (t) => [
    unique(`${name}_ws_id_key`).on(t.workspaceId, t.id),
    ...extra(t),
  ]);
}

export const projects = workspaceTable(
  'projects',
  {
    ...deletion(),
    name: text().notNull(),
    slug: text().notNull(),
    status: text().notNull().default('active'),
    defaultLocale: varchar({ length: 16 }).notNull().default('zh-CN'),
    riskRules: jsonb().notNull().default({}),
    /**
     * Bot screenshots, videos and browser replays deleted after a while (06 §2.10, 设置 → 项目 →
     * 截图和录像保留): off by default, nothing is deleted until turned on. keep_from: counted from the
     * day the ticket ended (open tickets keep everything) or from the day it was captured; purge_hour
     * is in the workspace's timezone.
     */
    evidencePurge: boolean().notNull().default(false),
    evidenceKeepDays: integer().notNull().default(90),
    evidenceKeepFrom: text().notNull().default('ticket_end'),
    evidencePurgeHour: integer().notNull().default(3),
    /**
     * 没负责人的单怎么处理（06 §16.18.2、§16.18.9、§16.20.1 U5）：auto 算给最像的人，wait 排队等认领，
     * fallback 先交给兜底人
     */
    noOwnerPolicy: text().notNull().default('auto'),
    /** no_owner_policy = 'fallback' 时必填，必须是项目成员 */
    fallbackOwnerUserId: uuid().references(() => users.id),
    /** 服务器日志谁能看原文、另外打码哪些字段（06 §16.23.1 第 2 条） */
    logSettings: jsonb().$type<LogSettings>().notNull().default(DEFAULT_LOG_SETTINGS),
  },
  (t) => [
    enumCheck('projects_evidence_keep_from_check', 'evidence_keep_from', [
      'ticket_end',
      'captured',
    ]),
    check('projects_evidence_keep_days_check', sql`evidence_keep_days between 1 and 3650`),
    check('projects_evidence_purge_hour_check', sql`evidence_purge_hour between 0 and 23`),
    enumCheck('projects_no_owner_policy_check', 'no_owner_policy', PROJECT_NO_OWNER_POLICIES),
    check(
      'projects_fallback_owner_check',
      sql`no_owner_policy <> 'fallback' or fallback_owner_user_id is not null`,
    ),
    uniqueIndex('projects_slug_key')
      .on(t.workspaceId, t.slug)
      .where(sql`deleted_at is null`),
    enumCheck('projects_status_check', 'status', ['active', 'archived']),
  ],
  // members read only the projects app_resolve_visibility gives them (06 §2.3 项目级 RLS)
  { definerAccess: true, visibleColumn: 'id' },
);

export function projectTable<
  TName extends string,
  TCols extends Record<string, PgColumnBuilderBase>,
>(
  name: TName,
  columns: TCols,
  extra: ExtraFn<TName, Cols<typeof projectBase, TCols>> = () => [],
  o: TenantOptions = {},
) {
  registerTenantTable(name, 'project', o);
  const cols = { ...projectBase(), ...columns, ...tail() } as Cols<typeof projectBase, TCols>;
  return pgTable(name, cols, (t) => [
    unique(`${name}_ws_id_key`).on(t.workspaceId, t.id),
    foreignKey({
      name: `${name}_project_fk`,
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    ...extra(t),
  ]);
}
