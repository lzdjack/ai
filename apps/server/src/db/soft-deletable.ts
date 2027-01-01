// The tables of revert-policy.ts SOFT_DELETABLE, by entity_type (= table name): what a delete puts in
// the recycle list and 操作记录 brings back (06 §2.11 track A).
import { getTableColumns } from 'drizzle-orm';
import type { SoftDeletable } from './revert-policy.ts';
import {
  connectors,
  envAccounts,
  environments,
  itemKinds,
  logSources,
  moduleConfigs,
  projects,
  releaseConfigs,
  repoTargets,
  repos,
  sharedLessons,
  skills,
  ticketRequests,
  triggers,
  uiLayouts,
  workflowTemplates,
} from './schema/index.ts';
import type { TenantTable } from './write.ts';

export const SOFT_DELETABLE_TABLES: Readonly<Record<SoftDeletable, TenantTable>> = {
  projects,
  repos,
  repo_targets: repoTargets,
  release_configs: releaseConfigs,
  environments,
  env_accounts: envAccounts,
  log_sources: logSources,
  connectors,
  triggers,
  ticket_requests: ticketRequests,
  workflow_templates: workflowTemplates,
  skills,
  ui_layouts: uiLayouts,
  item_kinds: itemKinds,
  module_configs: moduleConfigs,
  shared_lessons: sharedLessons,
};

/**
 * The soft-deletable tables whose rows belong to one project (a project_id column): deleting the
 * project takes their live rows with it in one batch (06 §17.1 item 11). A table added to
 * SOFT_DELETABLE with a project_id is included without touching the delete.
 */
export const PROJECT_CHILD_TABLES: readonly TenantTable[] = Object.entries(SOFT_DELETABLE_TABLES)
  .filter(([name, t]) => name !== 'projects' && 'projectId' in getTableColumns(t))
  .map(([, t]) => t);
