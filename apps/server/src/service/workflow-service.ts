// 设置 → 项目 → 流程模板 (docs/06 §2.4, §5.1, §5.1a, §5.9; 01 §12.6). A project has one template:
// edits go to a draft, publishing writes an immutable version (nodes and edges as rows) and points the
// template at it. New rounds bind the version current when they start; running ones keep theirs.
// A project without a template gets the standard frontend preset the first time it is needed.
import {
  WORKFLOW_PRESETS,
  grants,
  pluginStepKey,
  validateWorkflow,
  workflowChain,
  type ActivateWorkflowVersionRequest,
  type PublishWorkflowRequest,
  type SaveWorkflowDraftRequest,
  type UseWorkflowPresetRequest,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowPreset,
  type WorkflowTemplateView,
  type WorkflowVersionDetail,
  type WorkflowVersionList,
  type WorkflowVersionView,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Orm, Tx } from '../db/client.ts';
import {
  projects,
  workflowEdges,
  workflowNodes,
  workflowTemplateVersions,
  workflowTemplates,
} from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { pluginSteps } from './plugin-call-service.ts';
import { skillIssues } from './skill-service.ts';
import { DEFAULT_PRESET, presetGraph } from './workflow-presets.ts';

const MANAGE = 'core:projects:manage';
type Template = typeof workflowTemplates.$inferSelect;
type Version = typeof workflowTemplateVersions.$inferSelect;

export const workflowIssues = (g: WorkflowGraph, plugins: ReadonlySet<string> = new Set()) =>
  validateWorkflow(g, { plugins });

/** The graph's own issues and the Skills its steps mount (06 §5.9). */
const draftIssues = async (tx: Tx, projectId: string, g: WorkflowGraph) => [
  ...workflowIssues(
    g,
    new Set((await pluginSteps(tx)).map((x) => pluginStepKey(x.plugin_id, x.step_id))),
  ),
  ...(await skillIssues(tx, projectId, g)),
];

async function writeVersion(
  tx: Tx,
  ctx: ActorCtx,
  t: Template,
  g: WorkflowGraph,
  o: { presetKey: WorkflowPreset | null; note?: string | null },
): Promise<Version> {
  const [{ max }] = (
    await tx.execute<{ max: number | null }>(
      sql`select max(version_no) as max from workflow_template_versions where template_id = ${t.id}`,
    )
  ).rows as [{ max: number | null }];
  const version = await insertRow(tx, ctx, workflowTemplateVersions, {
    projectId: t.projectId,
    templateId: t.id,
    versionNo: (max ?? 0) + 1,
    presetKey: o.presetKey,
    retryRouting: g.retry_routing,
    upstreamEvidencePolicy: g.upstream_evidence_policy,
    note: o.note ?? null,
    publishedBy: ctx.actorUserId,
  });
  // rows in chain order, so seq_no is the number people see on the canvas (#1 … #N)
  const ordered = workflowChain(g) ?? g.nodes;
  const ids = new Map<string, string>();
  for (const [i, n] of ordered.entries()) {
    const row = await insertRow(tx, ctx, workflowNodes, {
      projectId: t.projectId,
      versionId: version.id,
      seqNo: i + 1,
      nodeKey: n.key,
      phase: n.phase,
      nodeKind: n.node_kind,
      title: n.title,
      description: n.description,
      stageMode: n.stage_mode,
      fanoutMode: n.fanout_mode,
      config: n.config,
      skillBindings: n.skill_bindings,
      retryPolicy: n.retry_policy,
      runWhen: n.run_when,
      position: n.position,
    });
    ids.set(n.key, row.id);
  }
  for (const e of g.edges)
    await insertRow(tx, ctx, workflowEdges, {
      projectId: t.projectId,
      versionId: version.id,
      fromNodeId: ids.get(e.from)!,
      toNodeId: ids.get(e.to)!,
      kind: e.kind,
      condition: e.condition,
    });
  return version;
}

/** A published version as a graph, nodes in seq_no order. */
export async function versionGraph(tx: Tx | Orm, v: Version): Promise<WorkflowGraph> {
  const nodes = await tx
    .select()
    .from(workflowNodes)
    .where(eq(workflowNodes.versionId, v.id))
    .orderBy(asc(workflowNodes.seqNo));
  const edges = await tx
    .select()
    .from(workflowEdges)
    .where(eq(workflowEdges.versionId, v.id))
    .orderBy(asc(workflowEdges.createdAt));
  const keyOf = new Map(nodes.map((n) => [n.id, n.nodeKey]));
  return {
    nodes: nodes.map((n): WorkflowNode => ({
      key: n.nodeKey,
      title: n.title,
      description: n.description,
      phase: n.phase as WorkflowNode['phase'],
      node_kind: n.nodeKind as WorkflowNode['node_kind'],
      stage_mode: n.stageMode as WorkflowNode['stage_mode'],
      fanout_mode: n.fanoutMode as WorkflowNode['fanout_mode'],
      config: n.config as WorkflowNode['config'],
      skill_bindings: n.skillBindings as WorkflowNode['skill_bindings'],
      retry_policy: n.retryPolicy as WorkflowNode['retry_policy'],
      run_when: n.runWhen as WorkflowNode['run_when'],
      position: n.position as WorkflowNode['position'],
    })),
    edges: edges.map((e) => ({
      from: keyOf.get(e.fromNodeId)!,
      to: keyOf.get(e.toNodeId)!,
      kind: e.kind as WorkflowGraph['edges'][number]['kind'],
      condition: e.condition as WorkflowGraph['edges'][number]['condition'],
    })),
    retry_routing: v.retryRouting as WorkflowGraph['retry_routing'],
    upstream_evidence_policy: v.upstreamEvidencePolicy as WorkflowGraph['upstream_evidence_policy'],
  };
}

const findTemplate = async (tx: Tx, projectId: string) =>
  (
    await tx
      .select()
      .from(workflowTemplates)
      .where(and(eq(workflowTemplates.projectId, projectId), isNull(workflowTemplates.deletedAt)))
  )[0];

/** The project's template, created from the default preset the first time (old projects too). */
export async function ensureTemplate(tx: Tx, ctx: ActorCtx, projectId: string): Promise<Template> {
  const found = await findTemplate(tx, projectId);
  if (found) return found;
  // two first uses at once: the second waits here and then finds the first one's template
  await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for('update');
  const again = await findTemplate(tx, projectId);
  if (again) return again;
  const t = await insertRow(tx, ctx, workflowTemplates, {
    projectId,
    name: tr(`workflow.preset.${DEFAULT_PRESET}`),
  });
  const v = await writeVersion(tx, ctx, t, presetGraph(DEFAULT_PRESET), {
    presetKey: DEFAULT_PRESET,
  });
  return updateRow(tx, ctx, workflowTemplates, t.id, { currentVersionId: v.id } as never);
}

/**
 * The graph a new round would bind, read-only: the current version, or the default preset the
 * project gets on first use (ensureTemplate) when it has no template yet.
 */
export const currentGraph = async (tx: Tx, projectId: string): Promise<WorkflowGraph> =>
  (await currentVersion(tx, projectId)).graph;

/** The same with the version's id; null while the project has no template yet. */
export async function currentVersion(
  tx: Tx,
  projectId: string,
): Promise<{ versionId: string | null; graph: WorkflowGraph }> {
  const versionId = (await findTemplate(tx, projectId))?.currentVersionId ?? null;
  return {
    versionId,
    graph: versionId ? await graphOfVersion(tx, versionId) : presetGraph(DEFAULT_PRESET),
  };
}

/** What a new round binds: the template's current version (06 §5.9 next_round). */
export async function currentWorkflow(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
): Promise<{ versionId: string; graph: WorkflowGraph }> {
  const t = await ensureTemplate(tx, ctx, projectId);
  return { versionId: t.currentVersionId!, graph: await graphOfVersion(tx, t.currentVersionId!) };
}

export async function graphOfVersion(tx: Tx | Orm, versionId: string): Promise<WorkflowGraph> {
  const [v] = await tx
    .select()
    .from(workflowTemplateVersions)
    .where(eq(workflowTemplateVersions.id, versionId));
  if (!v) throw new ApiFailure(404, 'workflow.version_not_found');
  return versionGraph(tx, v);
}

const versionView = (v: Version): WorkflowVersionView => ({
  id: v.id,
  version_no: v.versionNo,
  published_at: v.createdAt.toISOString(),
  published_by: v.publishedBy,
  note: v.note,
  preset_key: v.presetKey,
});

async function project(tx: Tx, projectId: string) {
  // RLS hides projects the caller cannot see
  const [p] = await tx.select().from(projects).where(eq(projects.id, projectId));
  if (!p || p.deletedAt) throw new ApiFailure(404, 'project.not_found');
  return p;
}

async function canEdit(tx: Tx, userId: string) {
  return grants(await permissionsOf(tx, userId), MANAGE);
}

async function mustEdit(tx: Tx, userId: string) {
  if (!(await canEdit(tx, userId)))
    throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
}

/** Edits carry the rev they were made on; someone else's save in between is a conflict. */
async function lockedTemplate(tx: Tx, ctx: ActorCtx, projectId: string, rev: number) {
  const t = await ensureTemplate(tx, ctx, projectId);
  const [locked] = await tx
    .select()
    .from(workflowTemplates)
    .where(eq(workflowTemplates.id, t.id))
    .for('update');
  if (locked!.rev !== rev) throw new ApiFailure(409, 'workflow.stale', { rev: locked!.rev });
  return locked!;
}

async function view(tx: Tx, ctx: ActorCtx, userId: string, projectId: string) {
  const t = await ensureTemplate(tx, ctx, projectId);
  const [v] = await tx
    .select()
    .from(workflowTemplateVersions)
    .where(eq(workflowTemplateVersions.id, t.currentVersionId!));
  const draft = (t.draft as WorkflowGraph | null) ?? null;
  const [{ n }] = (
    await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from tickets tk
      join rounds r on r.ticket_id = tk.id and r.round_no = tk.current_round
      where tk.project_id = ${projectId} and tk.deleted_at is null and tk.status <> 'done'
        and r.workflow_template_version_id is not null
        and r.workflow_template_version_id <> ${t.currentVersionId}`)
  ).rows as [{ n: number }];
  return {
    id: t.id,
    project_id: projectId,
    name: t.name,
    current: versionView(v!),
    graph: await versionGraph(tx, v!),
    draft,
    draft_issues: draft ? await draftIssues(tx, projectId, draft) : [],
    plugin_steps: await pluginSteps(tx),
    rev: t.rev,
    tickets_on_older: n,
    can_edit: await canEdit(tx, userId),
  } satisfies WorkflowTemplateView;
}

export function workflowTemplate(db: Db, userId: string, ws: string, projectId: string) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await project(tx, projectId);
    return view(tx, ctx, userId, projectId);
  });
}

export function saveWorkflowDraft(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  req: SaveWorkflowDraftRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await project(tx, projectId);
    await mustEdit(tx, userId);
    const t = await lockedTemplate(tx, ctx, projectId, req.rev);
    await updateRow(tx, ctx, workflowTemplates, t.id, { draft: req.graph } as never);
    return view(tx, ctx, userId, projectId);
  });
}

/** 换模板: the preset becomes the draft; nothing changes for rounds until it is published. */
export function useWorkflowPreset(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  req: UseWorkflowPresetRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await project(tx, projectId);
    await mustEdit(tx, userId);
    if (!WORKFLOW_PRESETS.includes(req.preset_key))
      throw new ApiFailure(400, 'common.invalid_request');
    const t = await lockedTemplate(tx, ctx, projectId, req.rev);
    await updateRow(tx, ctx, workflowTemplates, t.id, {
      draft: presetGraph(req.preset_key),
      name: tr(`workflow.preset.${req.preset_key}`),
    } as never);
    return view(tx, ctx, userId, projectId);
  });
}

/** 发布 vN: the draft becomes a version; the next round of every ticket binds it. */
export function publishWorkflow(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  req: PublishWorkflowRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await project(tx, projectId);
    await mustEdit(tx, userId);
    const t = await lockedTemplate(tx, ctx, projectId, req.rev);
    const draft = t.draft as WorkflowGraph | null;
    if (!draft) throw new ApiFailure(409, 'workflow.no_draft');
    const issues = await draftIssues(tx, projectId, draft);
    if (issues.length) throw new ApiFailure(422, 'workflow.invalid', { issues });
    const v = await writeVersion(tx, ctx, t, draft, { presetKey: null, note: req.note });
    await updateRow(tx, ctx, workflowTemplates, t.id, {
      currentVersionId: v.id,
      draft: null,
    } as never);
    return view(tx, ctx, userId, projectId);
  });
}

export function workflowVersions(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
): Promise<WorkflowVersionList> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await project(tx, projectId);
    const t = await ensureTemplate(tx, ctx, projectId);
    const rows = await tx
      .select()
      .from(workflowTemplateVersions)
      .where(eq(workflowTemplateVersions.templateId, t.id))
      .orderBy(desc(workflowTemplateVersions.versionNo));
    return { items: rows.map(versionView), next_cursor: null, has_more: false };
  });
}

export function workflowVersion(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  versionId: string,
): Promise<WorkflowVersionDetail> {
  return inWorkspace(db, userId, ws, async (tx) => {
    await project(tx, projectId);
    const [v] = await tx
      .select()
      .from(workflowTemplateVersions)
      .where(
        and(
          eq(workflowTemplateVersions.id, versionId),
          eq(workflowTemplateVersions.projectId, projectId),
        ),
      );
    if (!v) throw new ApiFailure(404, 'workflow.version_not_found');
    return { version: versionView(v), graph: await versionGraph(tx, v) };
  });
}

/**
 * 切回旧版本: the template points at an earlier version again (06 §2.11 version pointer). The draft,
 * if any, stays; rounds already running keep the version they bound.
 */
export function activateWorkflowVersion(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  versionId: string,
  req: ActivateWorkflowVersionRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await project(tx, projectId);
    await mustEdit(tx, userId);
    const t = await lockedTemplate(tx, ctx, projectId, req.rev);
    const [v] = await tx
      .select()
      .from(workflowTemplateVersions)
      .where(
        and(
          eq(workflowTemplateVersions.id, versionId),
          eq(workflowTemplateVersions.templateId, t.id),
        ),
      );
    if (!v) throw new ApiFailure(404, 'workflow.version_not_found');
    if (v.id === t.currentVersionId) throw new ApiFailure(409, 'workflow.version_is_current');
    await updateRow(tx, ctx, workflowTemplates, t.id, { currentVersionId: v.id } as never, {
      action: 'version_switch',
    });
    return view(tx, ctx, userId, projectId);
  });
}
