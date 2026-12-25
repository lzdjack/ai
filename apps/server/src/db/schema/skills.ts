// Skills (docs/06 §2.4, §5.9). A Skill belongs to the workspace (project_id null) or is one project's
// own rule; its text lives in immutable versions. project_skills says, per project, which workspace
// Skills apply there (P2), which defaults are turned off (P1) and which version is pinned.
import { sql } from 'drizzle-orm';
import {
  boolean,
  foreignKey,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core';
import {
  SKILL_LOAD_MODES,
  SKILL_PROVENANCES,
  SKILL_STATUSES,
  SKILL_TRUST_TIERS,
} from '@cloudcraft/core-protocol';
import { enumCheck, projectTable, projects, users, workspaceTable, deletion } from './tenant.ts';

export const skills = workspaceTable(
  'skills',
  {
    ...deletion(),
    /** null: the workspace's; set: that project's own rule */
    projectId: uuid(),
    /** a department's defaults (P1), reserved for departments (07 §9 P10) */
    orgUnitId: uuid(),
    /** the same-name slot a step's `override` mount matches on */
    skillKey: text().notNull(),
    name: text().notNull(),
    description: text().notNull().default(''),
    loadMode: text().notNull(),
    provenance: text().notNull(),
    trustTier: text().notNull(),
    status: text().notNull().default('active'),
    /** loaded by every project unless the project turns it off (P1) */
    defaultOn: boolean().notNull().default(false),
    /** edits not yet published as a version (01 §13「保存草稿」): {name, description, body,
     *  saved_at, saved_by}; reaches no round until enabled to a project */
    draft: jsonb(),
    /** how it came in: {via: online | file | paste | copy, file_name?, from_skill_id?, from_name?,
     *  from_version_no?} */
    origin: jsonb(),
    /** when it was first published or last got a new version; null: never published */
    publishedAt: timestamp({ withTimezone: true }),
    createdBy: uuid().references(() => users.id),
  },
  (t) => [
    foreignKey({
      name: 'skills_project_fk',
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    uniqueIndex('skills_key')
      .on(t.workspaceId, sql`coalesce(project_id, workspace_id)`, t.skillKey)
      .where(sql`deleted_at is null`),
    enumCheck('skills_load_mode_check', 'load_mode', SKILL_LOAD_MODES),
    enumCheck('skills_provenance_check', 'provenance', SKILL_PROVENANCES),
    enumCheck('skills_trust_tier_check', 'trust_tier', SKILL_TRUST_TIERS),
    enumCheck('skills_status_check', 'status', SKILL_STATUSES),
  ],
  { mixedProject: true },
);

export const skillVersions = workspaceTable(
  'skill_versions',
  {
    /** the Skill's, so a project's own rule follows that project's visibility */
    projectId: uuid(),
    skillId: uuid().notNull(),
    versionNo: integer().notNull(),
    body: text().notNull(),
    /** the one line an on-demand catalog shows */
    summary: text().notNull(),
    tokenEstimate: integer().notNull(),
    note: text(),
    createdBy: uuid().references(() => users.id),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'skill_versions_skill_fk',
      columns: [t.workspaceId, t.skillId],
      foreignColumns: [skills.workspaceId, skills.id],
    }),
    unique('skill_versions_no_key').on(t.skillId, t.versionNo),
  ],
  { mixedProject: true },
);

export const projectSkills = projectTable(
  'project_skills',
  {
    skillId: uuid().notNull(),
    /** pinned version, null: the latest */
    versionId: uuid(),
    /** true: a project rule here (P2); false: a workspace default turned off (P1) */
    enabled: boolean().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'project_skills_skill_fk',
      columns: [t.workspaceId, t.skillId],
      foreignColumns: [skills.workspaceId, skills.id],
    }),
    foreignKey({
      name: 'project_skills_version_fk',
      columns: [t.workspaceId, t.versionId],
      foreignColumns: [skillVersions.workspaceId, skillVersions.id],
    }),
    uniqueIndex('project_skills_key')
      .on(t.projectId, t.skillId)
      .where(sql`deleted_at is null`),
  ],
);

/**
 * 固定环节照哪份 Skill（06 §16.20.1 第 2 条）。环节登记在 service/skill-stages.ts，`stage` 不加枚举约束，
 * 登记里没有的不读。没有行或 skill_id 为空 = 跟平台内置的最新版；version_no 为空 = 跟选中那份的最新版。
 */
export const skillStageBindings = workspaceTable(
  'skill_stage_bindings',
  {
    ...deletion(),
    stage: text().notNull(),
    skillId: uuid(),
    versionNo: integer(),
  },
  (t) => [
    foreignKey({
      name: 'skill_stage_bindings_skill_fk',
      columns: [t.workspaceId, t.skillId],
      foreignColumns: [skills.workspaceId, skills.id],
    }),
    uniqueIndex('skill_stage_bindings_stage_key')
      .on(t.workspaceId, t.stage)
      .where(sql`deleted_at is null`),
  ],
);
