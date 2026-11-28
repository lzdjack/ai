// Workflow templates stored as graphs (docs/06 §2.4, §5.1, §5.1a). A project has one template; each
// publish writes an immutable version with its nodes and edges. Unpublished edits live in `draft`.
import { sql } from 'drizzle-orm';
import {
  foreignKey,
  integer,
  jsonb,
  text,
  unique,
  uniqueIndex,
  uuid,
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core';
import {
  WORKFLOW_EDGE_KINDS,
  WORKFLOW_NODE_KINDS,
  WORKFLOW_PHASES,
} from '@cloudcraft/core-protocol';
import { enumCheck, projectTable, users, deletion } from './tenant.ts';

export const workflowTemplates = projectTable(
  'workflow_templates',
  {
    ...deletion(),
    name: text().notNull(),
    /** the version new rounds bind (06 §5.9: edits reach the next round only) */
    currentVersionId: uuid(),
    /** unpublished edits: a whole WorkflowGraph, null when none */
    draft: jsonb(),
  },
  // the two tables point at each other; annotations break the inference cycle
  (t): PgTableExtraConfigValue[] => [
    uniqueIndex('workflow_templates_project_key')
      .on(t.projectId)
      .where(sql`deleted_at is null`),
    foreignKey({
      name: 'workflow_templates_current_version_fk',
      columns: [t.workspaceId, t.currentVersionId],
      foreignColumns: [workflowTemplateVersions.workspaceId, workflowTemplateVersions.id],
    }),
  ],
);

export const workflowTemplateVersions = projectTable(
  'workflow_template_versions',
  {
    templateId: uuid().notNull(),
    versionNo: integer().notNull(),
    /** the factory preset it started from, null for edits */
    presetKey: text(),
    retryRouting: jsonb().notNull(),
    upstreamEvidencePolicy: text().notNull().default('carry_forward_if_git_unchanged'),
    note: text(),
    publishedBy: uuid().references(() => users.id),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'workflow_template_versions_template_fk',
      columns: [t.workspaceId, t.templateId],
      foreignColumns: [workflowTemplates.workspaceId, workflowTemplates.id],
    }),
    unique('workflow_template_versions_no_key').on(t.templateId, t.versionNo),
    enumCheck('workflow_template_versions_evidence_check', 'upstream_evidence_policy', [
      'carry_forward_if_git_unchanged',
      'always_carry_forward',
      'fresh_run',
    ]),
  ],
);

export const workflowNodes = projectTable(
  'workflow_nodes',
  {
    versionId: uuid().notNull(),
    seqNo: integer().notNull(),
    nodeKey: text().notNull(),
    phase: text().notNull(),
    nodeKind: text().notNull(),
    title: text().notNull(),
    description: text().notNull().default(''),
    stageMode: text(),
    fanoutMode: text().notNull().default('per_ticket'),
    config: jsonb().notNull().default({}),
    skillBindings: jsonb().notNull(),
    retryPolicy: jsonb().notNull(),
    runWhen: jsonb(),
    position: jsonb().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'workflow_nodes_version_fk',
      columns: [t.workspaceId, t.versionId],
      foreignColumns: [workflowTemplateVersions.workspaceId, workflowTemplateVersions.id],
    }),
    unique('workflow_nodes_key').on(t.versionId, t.nodeKey),
    enumCheck('workflow_nodes_phase_check', 'phase', WORKFLOW_PHASES),
    enumCheck('workflow_nodes_kind_check', 'node_kind', WORKFLOW_NODE_KINDS),
    enumCheck('workflow_nodes_stage_mode_check', 'stage_mode', ['ai_phase', 'isolated_checkpoint']),
    enumCheck('workflow_nodes_fanout_check', 'fanout_mode', ['per_ticket', 'per_repo']),
  ],
);

export const workflowEdges = projectTable(
  'workflow_edges',
  {
    versionId: uuid().notNull(),
    fromNodeId: uuid().notNull(),
    toNodeId: uuid().notNull(),
    kind: text().notNull(),
    condition: jsonb(),
  },
  (t) => [
    foreignKey({
      name: 'workflow_edges_version_fk',
      columns: [t.workspaceId, t.versionId],
      foreignColumns: [workflowTemplateVersions.workspaceId, workflowTemplateVersions.id],
    }),
    foreignKey({
      name: 'workflow_edges_from_fk',
      columns: [t.workspaceId, t.fromNodeId],
      foreignColumns: [workflowNodes.workspaceId, workflowNodes.id],
    }),
    foreignKey({
      name: 'workflow_edges_to_fk',
      columns: [t.workspaceId, t.toNodeId],
      foreignColumns: [workflowNodes.workspaceId, workflowNodes.id],
    }),
    enumCheck('workflow_edges_kind_check', 'kind', WORKFLOW_EDGE_KINDS),
  ],
);
