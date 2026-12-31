// Plugin data (docs/06 §2.4 module_configs, §12.2, §12.3, §13.6 item 5). workspace_modules is what a
// workspace installed and in which lifecycle state; module_records is each plugin's own documents;
// module_configs its settings (the 「插件设置」 drawer reads and writes them, M2b-4).
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  json,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AiPluginToolMode, LinkArgs } from '@cloudcraft/core-protocol';
import { deletion, enumCheck, projects, users, workspaces, workspaceTable } from './tenant.ts';
import { repos, secretItems } from './sources.ts';
import { runners } from './runner.ts';
import { environments, tickets } from './tickets.ts';

/**
 * A plugin installed in a workspace (06 §12.2 四态生命周期). Not installed has no row; a connector
 * plugin whose connectors the workspace already uses counts as installed without one (the built-in
 * provider projects it, module-service.ts). Uninstalled keeps the row and the grants snapshot for
 * CC_MODULE_SNAPSHOT_DAYS so a reinstall can put the deny rules back.
 */
export const workspaceModules = workspaceTable(
  'workspace_modules',
  {
    moduleId: text().notNull(),
    version: text().notNull(),
    status: text().notNull(),
    /**
     * the manifest as installed, and its pinned hash (06 §12.2 manifest_sha256); json, not jsonb: its
     * fields keep the order the author wrote them in (the settings drawer draws them so)
     */
    manifestJson: json().notNull(),
    manifestSha256: text().notNull(),
    /** registered keys a role may be given, with the risk level that was reviewed: {key: risk} */
    approvedPermissions: jsonb().notNull().default({}),
    /** Host API scopes approved at install or in an upgrade's review (06 §12.3) */
    approvedHostScopes: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** secret fields agreed at install or in a review to be sent to the author's service (06 §12.7 第 8 条) */
    approvedSecrets: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * what the AI colleague may do with each tool (06 §16.13), by tool name; a tool not in it is off.
     * `known`: the tools there were when somebody last looked, so an upgrade's new ones are marked
     */
    aiTools: jsonb().$type<{ tools: Record<string, AiPluginToolMode>; known: string[] }>(),
    /**
     * the tools a flow's step runs without a confirm card (06 §12.7 第 4 条), by tool name; one not in it
     * is asked about. `changed`: it was on and an upgrade changed the tool, so it is asked about again
     */
    noConfirm: jsonb().$type<Record<string, 'on' | 'changed'>>().notNull().default({}),
    installedBy: uuid().references(() => users.id),
    uninstalledAt: timestamp({ withTimezone: true }),
    /** at uninstall: which roles held its keys and the single-key bindings, deny ones included */
    grantsSnapshot: jsonb(),
    /**
     * 谁能用上 (06 §12.6 第 3 条): auto — on for the roles and departments named, everybody when none is;
     * self — those may install it for themselves in the market (module_user_installs)
     */
    installPolicy: jsonb()
      .$type<{ mode: 'auto' | 'self'; role_ids: string[]; department_ids: string[] }>()
      .notNull()
      .default({ mode: 'auto', role_ids: [], department_ids: [] }),
    /**
     * 由谁运行 (06 §12.6 第 4 条), for a remote package made elsewhere: author — the author's service;
     * self — the workspace's own, at service_url; executor — started by runner_id after the author's
     * deployment notes (M3t), with the environment in deploy_secret_id (workspace_secret)
     */
    runBy: text().notNull().default('author'),
    serviceUrl: text(),
    runnerId: uuid(),
    deploySecretId: uuid(),
    /**
     * run_by executor: the addresses the installer added to the author's hosts (AC4d-3c) — a service
     * the workspace runs itself (a self-hosted Sentry) the author could not name
     */
    deployHosts: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 调用配额 (06 §12.6 第 5 条); null: the defaults (CALL_LIMIT_DEFAULTS) */
    callLimits: jsonb().$type<{
      timeout_seconds: number;
      concurrency: number;
      per_minute: number;
    }>(),
  },
  (t) => [
    uniqueIndex('workspace_modules_module_key').on(t.workspaceId, t.moduleId),
    enumCheck('workspace_modules_status_check', 'status', ['enabled', 'disabled', 'uninstalled']),
    enumCheck('workspace_modules_run_by_check', 'run_by', ['author', 'self', 'executor']),
    check(
      'workspace_modules_service_url_check',
      sql`(run_by = 'self') = (service_url is not null)`,
    ),
    check(
      'workspace_modules_runner_check',
      sql`(run_by = 'executor') = (runner_id is not null) and (deploy_secret_id is null or run_by = 'executor')`,
    ),
    foreignKey({
      name: 'workspace_modules_runner_fk',
      columns: [t.workspaceId, t.runnerId],
      foreignColumns: [runners.workspaceId, runners.id],
    }),
    foreignKey({
      name: 'workspace_modules_deploy_secret_fk',
      columns: [t.workspaceId, t.deploySecretId],
      foreignColumns: [secretItems.workspaceId, secretItems.id],
    }),
  ],
);

/**
 * A member who installed a plugin for themselves (06 §12.6 第 3 条, install policy self): the plugin is on
 * for them only. Each sees their own rows; uninstalling for oneself deletes the row.
 */
export const moduleUserInstalls = workspaceTable(
  'module_user_installs',
  {
    moduleId: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    uniqueIndex('module_user_installs_key')
      .on(t.workspaceId, t.moduleId, t.userId)
      .where(sql`deleted_at is null`),
  ],
  { ownerColumn: 'user_id' },
);

/**
 * An external market a workspace takes plugins from (06 §12.6 第 2 条, M2v-5): a git repository with
 * `cloudcraft-market.json`, read when added and then once a day (the plugin_market.sync work item).
 * Its plugins are packages of this workspace (plugin_packages.market_id) shown to all of it.
 */
export const pluginMarkets = workspaceTable(
  'plugin_markets',
  {
    /** the market file's name; the address until it was first read */
    name: text().notNull(),
    url: text().notNull(),
    /** null: the repository's default branch */
    branch: text(),
    /** the token it is read with (workspace_secret); null: a public repository */
    secretId: uuid(),
    syncedAt: timestamp({ withTimezone: true }),
    syncedSha: text(),
    /** what went wrong the last time it was read: [{id, code, params}] */
    problems: jsonb().notNull().default([]),
    /** who added it: its plugins are recorded as theirs */
    createdBy: uuid().references(() => users.id),
  },
  (t) => [
    uniqueIndex('plugin_markets_url_key')
      .on(t.workspaceId, t.url, sql`coalesce(branch, '')`)
      .where(sql`deleted_at is null`),
    foreignKey({
      name: 'plugin_markets_secret_fk',
      columns: [t.workspaceId, t.secretId],
      foreignColumns: [secretItems.workspaceId, secretItems.id],
    }),
  ],
  { unaudited: ['name', 'synced_at', 'synced_sha', 'problems'] },
);

/**
 * A plugin as a package (06 §12.6 第 1、2 条, M2v-2): platform-wide, no workspace's data in it. Made in
 * one workspace (owner_*), seen by whom `visibility` says: self (the author), people (the named members
 * and departments of the owner workspace), workspace (all of it), public (every tenant). Installing it
 * is still the installing workspace's workspace_modules row. Writes go through the owner workspace's
 * service, which records them in its operation log; tenants only read.
 */
export const pluginPackages = pgTable(
  'plugin_packages',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** `own-…`, unique on the platform: plugin keys are `ext:<module_id>:*` */
    moduleId: text().notNull(),
    kind: text().notNull(),
    /**
     * the workspace it was made in; null: the deployment's market brought it (06 §12.7 第 5 条) —
     * public, certified, kept by that market's syncs only
     */
    ownerWorkspaceId: uuid().references(() => workspaces.id),
    /** who made it; null for packages made before M2v-2 whose maker was not recorded */
    ownerUserId: uuid().references(() => users.id),
    visibility: text().notNull().default('self'),
    /** visibility people: members and departments of the owner workspace */
    shareUserIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    shareDepartmentIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** the newest version, the one on offer */
    version: text().notNull(),
    rev: integer().notNull().default(0),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** removed by its makers: off the market; workspaces that installed it keep their version */
    deletedAt: timestamp({ withTimezone: true }),
    /**
     * 「官方认证」 (06 §12.6 第 2 条): when the platform's operators marked it (`pnpm plugins:verify`);
     * null: not marked, 「社区」 once public
     */
    verifiedAt: timestamp({ withTimezone: true }),
    /**
     * taken from an external market of the owner workspace (plugin_markets): only its syncs write it,
     * nobody edits or shares it; `marketEntry` is the plugin's id in the market file
     */
    marketId: uuid(),
    marketEntry: text(),
  },
  (t) => [
    uniqueIndex('plugin_packages_module_key').on(t.moduleId),
    uniqueIndex('plugin_packages_market_entry_key')
      .on(t.marketId, t.marketEntry)
      .where(sql`market_id is not null`),
    check(
      'plugin_packages_market_check',
      sql`(market_id is null) = (market_entry is null) and (market_id is null or visibility = 'workspace')`,
    ),
    index('plugin_packages_owner_idx').on(t.ownerWorkspaceId),
    index('plugin_packages_public_idx')
      .on(t.visibility)
      .where(sql`visibility = 'public' and deleted_at is null`),
    check(
      'plugin_packages_preset_check',
      sql`owner_workspace_id is not null or (visibility = 'public' and market_id is null)`,
    ),
    enumCheck('plugin_packages_kind_check', 'kind', ['mcp', 'yaml', 'declarative']),
    enumCheck('plugin_packages_visibility_check', 'visibility', [
      'self',
      'people',
      'workspace',
      'public',
    ]),
  ],
);

/**
 * Every version of a package as its makers saved it: the manifest and what it was made from (yaml: the
 * file and its checked steps; mcp: the address, how it signs in and the capabilities taken over).
 * Never a token or a setting: those stay in the installing workspace's module_configs. A workspace
 * calls the version it installed, so a new one waits for its upgrade.
 */
export const pluginVersions = pgTable(
  'plugin_versions',
  {
    id: uuid().primaryKey().defaultRandom(),
    packageId: uuid()
      .notNull()
      .references(() => pluginPackages.id),
    version: text().notNull(),
    source: text(),
    spec: jsonb().notNull(),
    place: text().notNull().default('both'),
    /** json, not jsonb: the author's order of fields is kept */
    manifestJson: json().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('plugin_versions_key').on(t.packageId, t.version),
    enumCheck('plugin_versions_place_check', 'place', ['both', 'flow', 'ticket']),
  ],
);

/**
 * A plugin's own document (06 §12.3 module_records): only that plugin reads and writes its rows.
 * Rows about a ticket carry its project and follow project visibility. Plugin data, not a setting:
 * no operation-log events (like conversations).
 */
export const moduleRecords = workspaceTable(
  'module_records',
  {
    moduleId: text().notNull(),
    projectId: uuid(),
    ticketId: uuid(),
    entityType: text().notNull(),
    /** the plugin's handle: at most one live row per (type, ticket, key) (06 §12.3 storage.put) */
    recordKey: text(),
    data: jsonb().notNull().default({}),
    createdBy: uuid().references(() => users.id),
  },
  (t) => [
    foreignKey({
      name: 'module_records_project_fk',
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    foreignKey({
      name: 'module_records_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    uniqueIndex('module_records_key')
      .on(
        t.workspaceId,
        t.moduleId,
        t.entityType,
        sql`coalesce(${t.ticketId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        t.recordKey,
      )
      .where(sql`${t.recordKey} is not null and ${t.deletedAt} is null`),
    index('module_records_module_idx').on(t.workspaceId, t.moduleId, t.ticketId, t.createdAt),
  ],
  { audit: false, mixedProject: true },
);

/**
 * Which plugin capability a craft slot runs (06 §7.1), at three levels: the workspace (nothing set), a
 * project, a repository in an environment. The closest one counts.
 */
export const craftMappings = workspaceTable(
  'craft_mappings',
  {
    slot: text().notNull(),
    projectId: uuid(),
    repoId: uuid(),
    envId: uuid(),
    moduleId: text().notNull(),
    tool: text().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'craft_mappings_project_fk',
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    foreignKey({
      name: 'craft_mappings_repo_fk',
      columns: [t.workspaceId, t.repoId],
      foreignColumns: [repos.workspaceId, repos.id],
    }),
    foreignKey({
      name: 'craft_mappings_env_fk',
      columns: [t.workspaceId, t.envId],
      foreignColumns: [environments.workspaceId, environments.id],
    }),
    check(
      'craft_mappings_level_check',
      sql`(repo_id is null) = (env_id is null) and (repo_id is null or project_id is not null)`,
    ),
    uniqueIndex('craft_mappings_level_key')
      .on(
        t.workspaceId,
        t.slot,
        sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`coalesce(${t.repoId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`coalesce(${t.envId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      )
      .where(sql`${t.deletedAt} is null`),
  ],
  { mixedProject: true },
);

/**
 * Who does what a plugin needs (docs/10 §7.5), as an admin agreed: `need` is a key of module_id's
 * manifest, `target` a capability of to_module_id or a key of its data. At two levels, the project's
 * counts before the workspace's. Whether it still fits is worked out from both manifests when asked.
 */
export const pluginLinks = workspaceTable(
  'plugin_links',
  {
    moduleId: text().notNull(),
    need: text().notNull(),
    projectId: uuid(),
    toModuleId: text().notNull(),
    target: text().notNull(),
    args: jsonb().$type<LinkArgs>().notNull().default({}),
    agreedBy: uuid().references(() => users.id),
  },
  (t) => [
    foreignKey({
      name: 'plugin_links_project_fk',
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    uniqueIndex('plugin_links_level_key')
      .on(
        t.workspaceId,
        t.moduleId,
        t.need,
        sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      )
      .where(sql`${t.deletedAt} is null`),
  ],
  { mixedProject: true },
);

/**
 * A plugin's settings at one level (configuration schema fields by their `scope`): the workspace, a
 * project or one person. Secret fields are never stored here, only the secret_items they went to.
 * A configuration resource, so it is soft-deleted like the others (06 §2.11 track A).
 */
export const moduleConfigs = workspaceTable(
  'module_configs',
  {
    ...deletion(),
    moduleId: text().notNull(),
    scope: text().notNull(),
    /** the project or the person for those scopes; null for the workspace */
    scopeId: uuid(),
    configJson: jsonb().notNull().default({}),
    secretIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
  },
  (t) => [
    enumCheck('module_configs_scope_check', 'scope', ['workspace', 'project', 'user']),
    check('module_configs_scope_id_check', sql`(scope = 'workspace') = (scope_id is null)`),
    uniqueIndex('module_configs_level_key')
      .on(
        t.workspaceId,
        t.moduleId,
        t.scope,
        sql`coalesce(${t.scopeId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      )
      .where(sql`${t.deletedAt} is null`),
  ],
  { levelled: true },
);
