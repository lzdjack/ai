// 设置 → 项目 → 流程模板 (docs/06 §2.4, §5.1, §5.1a, §5.9; 01 §12.6). A project has one template:
// edits go to a draft, publishing writes an immutable version (nodes and edges as rows) and points the
// template at it. New rounds bind the version current when they start; running ones keep theirs.
// A project without a template gets the standard frontend preset the first time it is needed.
import {
  canonicalJson,
  NODE_INSTRUCTIONS_MAX,
  grants,
  pluginStepKey,
  snakePosition,
  validateWorkflow,
  workflowChain,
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
import { namedIn } from './named.ts';
import { DEFAULT_PRESET, presetGraph } from './workflow-presets.ts';

const MANAGE = 'core:projects:manage';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Template = typeof workflowTemplates.$inferSelect;
type Version = typeof workflowTemplateVersions.$inferSelect;

export const workflowIssues = (g: WorkflowGraph, plugins: ReadonlySet<string> = new Set()) =>
  validateWorkflow(g, { plugins });

/** The graph's own issues and the Skills its steps mount (06 §5.9). */
export const draftIssues = async (tx: Tx, projectId: string, g: WorkflowGraph) => [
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
  const edges = await tx.select().from(workflowEdges).where(eq(workflowEdges.versionId, v.id));
  // written in one go, so they share one time: the steps' own order keeps two reads the same
  const at = new Map(nodes.map((n, i) => [n.id, i]));
  edges.sort(
    (x, y) =>
      at.get(x.fromNodeId)! - at.get(y.fromNodeId)! ||
      at.get(x.toNodeId)! - at.get(y.toNodeId)! ||
      x.kind.localeCompare(y.kind),
  );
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

/** Edits carry the rev they were made on; someone else's save in between is a conflict. */
async function lockedTemplate(tx: Tx, ctx: ActorCtx, projectId: string, rev?: number) {
  const t = await ensureTemplate(tx, ctx, projectId);
  const [locked] = await tx
    .select()
    .from(workflowTemplates)
    .where(eq(workflowTemplates.id, t.id))
    .for('update');
  if (rev !== undefined && locked!.rev !== rev)
    throw new ApiFailure(409, 'workflow.stale', { rev: locked!.rev });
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

export async function saveWorkflowDraft(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  graph: WorkflowGraph,
  rev?: number,
): Promise<void> {
  const t = await lockedTemplate(tx, ctx, projectId, rev);
  await updateRow(tx, ctx, workflowTemplates, t.id, { draft: graph } as never);
}

/** 换模板: the preset becomes the draft; nothing changes for rounds until it is published. */
export async function useWorkflowPreset(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  preset: WorkflowPreset,
  rev?: number,
): Promise<void> {
  const t = await lockedTemplate(tx, ctx, projectId, rev);
  await updateRow(tx, ctx, workflowTemplates, t.id, {
    draft: presetGraph(preset),
    name: tr(`workflow.preset.${preset}`),
  } as never);
}

/** 发布 vN: the draft becomes a version; the next round of every ticket binds it. */
/** The draft, when it may be published; its problems otherwise. */
export async function publishableDraft(tx: Tx, projectId: string): Promise<WorkflowGraph> {
  const draft = (await findTemplate(tx, projectId))?.draft as WorkflowGraph | null | undefined;
  if (!draft) throw new ApiFailure(409, 'workflow.no_draft');
  const issues = await draftIssues(tx, projectId, draft);
  if (issues.length)
    throw new ApiFailure(422, 'workflow.invalid', {
      issues,
      list: issueTexts(issues).join(tr('ob.list_sep')),
    });
  return draft;
}

export async function publishWorkflow(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  note?: string,
  rev?: number,
): Promise<number> {
  const t = await lockedTemplate(tx, ctx, projectId, rev);
  const draft = await publishableDraft(tx, projectId);
  const v = await writeVersion(tx, ctx, t, draft, { presetKey: null, note });
  await updateRow(tx, ctx, workflowTemplates, t.id, {
    currentVersionId: v.id,
    draft: null,
  } as never);
  return v.versionNo;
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

/** An older version said by its number (or its id), never the one in use. */
export async function olderVersion(tx: Tx, projectId: string, said: string): Promise<Version> {
  const t = await findTemplate(tx, projectId);
  const no = /\d+/.exec(said)?.[0];
  const [v] = t
    ? await tx
        .select()
        .from(workflowTemplateVersions)
        .where(
          and(
            eq(workflowTemplateVersions.templateId, t.id),
            UUID.test(said)
              ? eq(workflowTemplateVersions.id, said)
              : eq(workflowTemplateVersions.versionNo, Math.min(Number(no ?? 0), 1e9)),
          ),
        )
    : [];
  if (!v) throw new ApiFailure(404, 'workflow.version_not_found');
  if (v.id === t!.currentVersionId) throw new ApiFailure(409, 'workflow.version_is_current');
  return v;
}

/**
 * 切回旧版本: the template points at an earlier version again (06 §2.11 version pointer). The draft,
 * if any, stays; rounds already running keep the version they bound.
 */
export async function activateWorkflowVersion(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  v: Version,
  rev?: number,
): Promise<void> {
  const t = await lockedTemplate(tx, ctx, projectId, rev);
  await updateRow(tx, ctx, workflowTemplates, t.id, { currentVersionId: v.id } as never, {
    action: 'version_switch',
  });
}

/** What is being edited: the draft, or the version in use while there is none. */
export const editedGraph = async (tx: Tx, projectId: string): Promise<WorkflowGraph> =>
  ((await findTemplate(tx, projectId))?.draft as WorkflowGraph | null | undefined) ??
  currentGraph(tx, projectId);

export interface StepEdit {
  /** its name or key */
  step: string;
  remove?: boolean;
  title?: string;
  description?: string;
  instructions?: string;
  /** put after what is there */
  instructions_more?: string;
  max_attempts?: number;
}

/** The graph with steps changed or taken out; what stood around a step taken out is joined up. */
export function withStepEdits(g: WorkflowGraph, edits: StepEdit[]): WorkflowGraph {
  const out = structuredClone(g);
  for (const e of edits) {
    const { id: key } = namedIn(
      out.nodes.map((n) => ({ id: n.key, name: n.title })),
      e.step,
      'workflow.step',
    );
    const n = out.nodes.find((x) => x.key === key)!;
    if (e.title !== undefined) n.title = e.title;
    if (e.description !== undefined) n.description = e.description;
    if (e.instructions !== undefined) n.skill_bindings.node_instructions = e.instructions;
    if (e.instructions_more !== undefined) {
      const all = [n.skill_bindings.node_instructions, e.instructions_more]
        .filter(Boolean)
        .join('\n');
      if (all.length > NODE_INSTRUCTIONS_MAX)
        throw new ApiFailure(422, 'workflow.instructions_too_long', { n: NODE_INSTRUCTIONS_MAX });
      n.skill_bindings.node_instructions = all;
    }
    if (e.max_attempts !== undefined) n.retry_policy.max_attempts = e.max_attempts;
    if (!e.remove) continue;
    const before = out.edges.find((x) => x.to === key && x.kind === 'next');
    const after = out.edges.find((x) => x.from === key && x.kind === 'next');
    out.edges = out.edges.filter((x) => x.from !== key && x.to !== key);
    if (before && after)
      out.edges.push({ from: before.from, to: after.to, kind: 'next', condition: null });
    out.nodes = out.nodes.filter((x) => x.key !== key);
    const back = out.retry_routing;
    for (const k of [
      'on_gate_fail',
      'on_review_reject',
      'on_retest_fail',
      'on_human_takeover_submit',
    ] as const)
      if (back[k] === key) back[k] = null;
    for (const [i, x] of (workflowChain(out) ?? []).entries()) x.position = snakePosition(i);
  }
  return out;
}

/** What is different between two graphs, a line each; where a step is drawn is no difference. */
export function graphChanges(from: WorkflowGraph, to: WorkflowGraph): string[] {
  const bare = (n: WorkflowNode) => canonicalJson({ ...n, position: null });
  const was = new Map(from.nodes.map((n) => [n.key, n]));
  const is = new Set(to.nodes.map((n) => n.key));
  const names = (kind: string, ns: WorkflowNode[]) =>
    ns.length
      ? [tr(`workflow.change.${kind}`, { steps: ns.map((n) => n.title).join(tr('ob.list_sep')) })]
      : [];
  const lines = [
    ...names(
      'added',
      to.nodes.filter((n) => !was.has(n.key)),
    ),
    ...names(
      'removed',
      from.nodes.filter((n) => !is.has(n.key)),
    ),
    ...names(
      'changed',
      to.nodes.filter((n) => was.has(n.key) && bare(was.get(n.key)!) !== bare(n)),
    ),
  ];
  const rest = (g: WorkflowGraph) => canonicalJson({ ...g, nodes: null });
  if (rest(from) !== rest(to) && from.nodes.length === to.nodes.length && !lines.length)
    lines.push(tr('workflow.change.order'));
  return lines;
}

/** The steps in order, for a card. */
export const stepNames = (g: WorkflowGraph) =>
  (workflowChain(g) ?? g.nodes).map((n) => n.title).join(' → ');

export const issueTexts = (issues: { code: string }[]) => [
  ...new Set(issues.map((x) => tr(`workflow.issue.${x.code}`))),
];
