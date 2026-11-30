// Plugin data (docs/06 §2.4 module_configs, §12.2, §12.3, §13.6 item 5). workspace_modules is what a
// workspace installed and in which lifecycle state; module_records is each plugin's own documents;
// module_configs its settings (the 「插件设置」 drawer reads and writes them, M2b-4).
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { deletion, enumCheck, projects, users, workspaceTable } from './tenant.ts';
import { repos } from './sources.ts';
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
    /** the manifest as installed, and its pinned hash (06 §12.2 manifest_sha256) */
    manifestJson: jsonb().notNull(),
    manifestSha256: text().notNull(),
    /** registered keys a role may be given, with the risk level that was reviewed: {key: risk} */
    approvedPermissions: jsonb().notNull().default({}),
    /** Host API scopes approved at install or in an upgrade's review (06 §12.3) */
    approvedHostScopes: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** tools the global assistant runs without a confirm card, for this manifest only (06 §11.3) */
    assistantReads: jsonb().$type<{ manifest_sha256: string; tools: string[] }>(),
    installedBy: uuid().references(() => users.id),
    uninstalledAt: timestamp({ withTimezone: true }),
    /** at uninstall: which roles held its keys and the single-key bindings, deny ones included */
    grantsSnapshot: jsonb(),
  },
  (t) => [
    uniqueIndex('workspace_modules_module_key').on(t.workspaceId, t.moduleId),
    enumCheck('workspace_modules_status_check', 'status', ['enabled', 'disabled', 'uninstalled']),
  ],
);

/**
 * A plugin a workspace made itself (06 §12.1 L1, L2): what it was made from and the manifest it gives,
 * which workspace_modules takes like a loaded plugin's. Versions go up with every change; what is kept
 * here is the newest one. Soft-deleted when its makers remove it.
 */
export const customPlugins = workspaceTable(
  'custom_plugins',
  {
    ...deletion(),
    moduleId: text().notNull(),
    kind: text().notNull(),
    /** yaml: the file as it was written */
    source: text(),
    /** yaml: the checked steps; mcp: address, sign-in and the capabilities taken over */
    spec: jsonb().notNull(),
    place: text().notNull().default('both'),
    manifestJson: jsonb().notNull(),
  },
  (t) => [
    uniqueIndex('custom_plugins_module_key').on(t.workspaceId, t.moduleId),
    enumCheck('custom_plugins_kind_check', 'kind', ['mcp', 'yaml']),
    enumCheck('custom_plugins_place_check', 'place', ['both', 'flow', 'ticket']),
    check('custom_plugins_source_check', sql`(kind = 'yaml') = (source is not null)`),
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
