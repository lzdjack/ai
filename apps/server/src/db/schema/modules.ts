// Plugin data (docs/06 §2.4 module_configs, §12.2「capabilities + configuration」, §13.6 item 5).
// M2a only reserves the table; reading and writing it, the「插件设置」drawer and the other plugin
// tables (workspace_modules, module_records) come with M2b.
import { sql } from 'drizzle-orm';
import { jsonb, text, uuid } from 'drizzle-orm/pg-core';
import { deletion, enumCheck, workspaceTable } from './tenant.ts';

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
  () => [enumCheck('module_configs_scope_check', 'scope', ['workspace', 'project', 'user'])],
);
