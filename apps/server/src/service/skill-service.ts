// Skills (docs/06 §5.9; 01 §12.6, §13). What an AI step loads comes in five layers, the higher one
// winning: P1 workspace defaults, P2 project rules, P3 the step's own mounts and words, P4 this
// round's human input, P5 the platform's safety limits. Skills fill P1–P3; P4 is the round's
// material and P5 the executor's base prompt. A round freezes the versions each step uses
// (rounds.skills_snapshot), so editing a Skill reaches the next round only.
import {
  SKILL_ALWAYS_ON_CAP,
  SKILL_BUDGET_TOKENS,
  estimateTokens,
  grants,
  type CreateSkillRequest,
  type NodeSkills,
  type ProjectSkillList,
  type ProjectSkillView,
  type SetProjectSkillRequest,
  type SkillDetail,
  type SkillKind,
  type SkillLayer,
  type SkillLoadMode,
  type SkillMountMode,
  type SkillSnapshotEntry,
  type SkillVersionRequest,
  type SkillVersionView,
  type SkillView,
  type SkillsSnapshot,
  type UsedSkill,
  type WorkflowGraph,
  type WorkflowIssue,
  type WorkflowNode,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { projectSkills, projects, skillVersions, skills } from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';

const MANAGE = 'core:projects:manage';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Skill = typeof skills.$inferSelect;
type Version = typeof skillVersions.$inferSelect;

// ---------- the platform's own Skills ----------

/**
 * The four official Skills every workspace has (T0, read-only: people copy them to change them).
 * Their text is in i18n under skill.builtin.<text>; raising `version` adds that version to every
 * workspace the next time Skills are read there, and rounds after that use it.
 */
const BUILTINS: {
  key: string;
  text: string;
  kind: SkillKind;
  loadMode: SkillLoadMode;
  defaultOn: boolean;
  version: number;
}[] = [
  {
    key: 'minimal-fix',
    text: 'minimal_fix',
    kind: 'coding',
    loadMode: 'always_on',
    defaultOn: true,
    version: 1,
  },
  {
    key: 'component-upgrade',
    text: 'component_upgrade',
    kind: 'coding',
    loadMode: 'on_demand',
    defaultOn: false,
    version: 1,
  },
  {
    key: 'page-regression',
    text: 'page_regression',
    kind: 'verify',
    loadMode: 'on_demand',
    defaultOn: false,
    version: 1,
  },
  {
    key: 'api-regression',
    text: 'api_regression',
    kind: 'verify',
    loadMode: 'on_demand',
    defaultOn: false,
    version: 1,
  },
];

async function officialSkills(tx: Tx) {
  const rows = await tx
    .select({ skill: skills, versionNo: sql<number>`max(${skillVersions.versionNo})::int` })
    .from(skills)
    .leftJoin(skillVersions, eq(skillVersions.skillId, skills.id))
    .where(
      and(eq(skills.provenance, 'official'), isNull(skills.projectId), isNull(skills.deletedAt)),
    )
    .groupBy(skills.id);
  return new Map(rows.map((r) => [r.skill.skillKey, r]));
}

/** The official Skills of this workspace, written or brought up to date the first time needed. */
export async function ensureBuiltinSkills(tx: Tx, ctx: ActorCtx): Promise<void> {
  const fresh = (m: Awaited<ReturnType<typeof officialSkills>>) =>
    BUILTINS.every((b) => (m.get(b.key)?.versionNo ?? 0) >= b.version);
  if (fresh(await officialSkills(tx))) return;
  // two first uses at once: the second waits here and then finds what the first one wrote
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:skills'), hashtext(${ctx.workspaceId}))`,
  );
  const have = await officialSkills(tx);
  for (const b of BUILTINS) {
    const t = (k: string) => tr(`skill.builtin.${b.text}.${k}`);
    const found = have.get(b.key);
    const skill =
      found?.skill ??
      (await insertRow(tx, ctx, skills, {
        skillKey: b.key,
        name: t('name'),
        kind: b.kind,
        description: t('desc'),
        loadMode: b.loadMode,
        provenance: 'official',
        trustTier: 'T0',
        status: 'active',
        defaultOn: b.defaultOn,
      }));
    if ((found?.versionNo ?? 0) < b.version)
      await insertRow(tx, ctx, skillVersions, {
        skillId: skill.id,
        versionNo: b.version,
        body: t('body'),
        summary: t('summary'),
        tokenEstimate: estimateTokens(t('body')),
      });
  }
}

// ---------- what applies in a project ----------

/** A Skill usable in a project, with the version a new round there uses. */
interface PoolEntry {
  skill: Skill;
  version: Version;
  latest: Version;
  pinnedVersionId: string | null;
  /** P1 / P2 here, null: only when a step mounts it */
  layer: Exclude<SkillLayer, 'node'> | null;
}

async function skillPool(tx: Tx, ctx: ActorCtx, projectId: string): Promise<PoolEntry[]> {
  await ensureBuiltinSkills(tx, ctx);
  const rows = await tx
    .select()
    .from(skills)
    .where(
      and(isNull(skills.deletedAt), or(isNull(skills.projectId), eq(skills.projectId, projectId))),
    )
    .orderBy(skills.createdAt, skills.skillKey);
  if (!rows.length) return [];
  const ids = rows.map((s) => s.id);
  const settings = await tx
    .select()
    .from(projectSkills)
    .where(
      and(
        eq(projectSkills.projectId, projectId),
        isNull(projectSkills.deletedAt),
        inArray(projectSkills.skillId, ids),
      ),
    );
  const setting = new Map(settings.map((s) => [s.skillId, s]));
  const latest = new Map(
    (
      await tx
        .selectDistinctOn([skillVersions.skillId])
        .from(skillVersions)
        .where(inArray(skillVersions.skillId, ids))
        .orderBy(skillVersions.skillId, desc(skillVersions.versionNo))
    ).map((v) => [v.skillId, v]),
  );
  const pinnedIds = settings.flatMap((s) => (s.versionId ? [s.versionId] : []));
  const pinned = new Map(
    (pinnedIds.length
      ? await tx.select().from(skillVersions).where(inArray(skillVersions.id, pinnedIds))
      : []
    ).map((v) => [v.id, v]),
  );
  return rows.flatMap((skill): PoolEntry[] => {
    const last = latest.get(skill.id);
    if (!last) return [];
    const ps = setting.get(skill.id);
    const version = (ps?.versionId && pinned.get(ps.versionId)) || last;
    const layer =
      skill.status !== 'active'
        ? null
        : skill.projectId || ps?.enabled
          ? 'project'
          : skill.defaultOn && !ps
            ? 'workspace'
            : null;
    return [{ skill, version, latest: last, pinnedVersionId: ps?.versionId ?? null, layer }];
  });
}

// ---------- assembling one step ----------

interface Picked {
  e: PoolEntry;
  layer: SkillLayer;
  mode: SkillMountMode | null;
  loaded: boolean;
  folded: boolean;
}

/**
 * What one AI step loads (06 §5.9). P2 replaces a P1 Skill of the same key; a mount adds its Skill
 * (`merge`) or also drops outer ones of its key (`override`). P3 is always loaded, P1 / P2 when they
 * are always-on; T2 (imported, not reviewed) is never loaded, only listed. Over budget, P1 and then
 * P2 bodies fold into the catalog, largest first; P3 never does.
 */
function assembleStep(pool: PoolEntry[], node: WorkflowNode) {
  const byId = new Map(pool.map((e) => [e.skill.id, e]));
  let outer: Picked[] = [];
  for (const layer of ['workspace', 'project'] as const)
    for (const e of pool.filter((x) => x.layer === layer)) {
      if (layer === 'project') outer = outer.filter((p) => p.e.skill.skillKey !== e.skill.skillKey);
      outer.push({ e, layer, mode: null, loaded: e.skill.loadMode === 'always_on', folded: false });
    }
  const mounted: Picked[] = [];
  for (const m of node.skill_bindings.skills) {
    const e = byId.get(m.skill_id);
    // archived since publishing: the step goes on without it
    if (!e || e.skill.status !== 'active' || mounted.some((p) => p.e === e)) continue;
    outer = outer.filter(
      (p) => p.e !== e && (m.mode !== 'override' || p.e.skill.skillKey !== e.skill.skillKey),
    );
    mounted.push({ e, layer: 'node', mode: m.mode, loaded: true, folded: false });
  }
  const picked = [
    ...mounted,
    ...outer.filter((p) => p.layer === 'project'),
    ...outer.filter((p) => p.layer === 'workspace'),
  ];
  for (const p of picked) if (p.e.skill.trustTier === 'T2') p.loaded = false;
  const budget = Number(node.config.skill_budget_tokens) || SKILL_BUDGET_TOKENS;
  const size = (ps: Picked[]) =>
    ps.filter((p) => p.loaded).reduce((n, p) => n + p.e.version.tokenEstimate, 0);
  for (const layer of ['workspace', 'project'] as const)
    for (const p of picked
      .filter((x) => x.layer === layer && x.loaded)
      .sort((a, b) => b.e.version.tokenEstimate - a.e.version.tokenEstimate)) {
      const outerSize = size(picked.filter((x) => x.layer !== 'node'));
      if (size(picked) <= budget && outerSize <= SKILL_ALWAYS_ON_CAP) break;
      p.loaded = false;
      p.folded = true;
    }
  const plan: NodeSkills = {
    rules: picked
      .filter((p) => p.loaded)
      .map((p) => ({
        ref: p.e.version.id,
        name: p.e.skill.name,
        layer: p.layer,
        body: p.e.version.body,
      })),
    catalog: picked
      .filter((p) => !p.loaded)
      .map((p) => ({
        ref: p.e.version.id,
        name: p.e.skill.name,
        summary: p.e.version.summary,
        body: p.e.version.body,
      })),
  };
  const snapshot = picked.map((p): SkillSnapshotEntry => ({
    skill_id: p.e.skill.id,
    version_id: p.e.version.id,
    version_no: p.e.version.versionNo,
    name: p.e.skill.name,
    layer: p.layer,
    mode: p.mode,
    tokens: p.e.version.tokenEstimate,
    loaded: p.loaded,
    folded: p.folded,
  }));
  return { plan, snapshot };
}

/** The Skills of every AI step of a round, as of now: what its plan carries and what it freezes. */
export async function roundSkills(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  g: WorkflowGraph,
): Promise<{ byNode: Record<string, NodeSkills>; snapshot: SkillsSnapshot }> {
  const pool = await skillPool(tx, ctx, projectId);
  const byNode: Record<string, NodeSkills> = {};
  const snapshot: SkillsSnapshot = {};
  for (const n of g.nodes.filter((x) => x.node_kind === 'ai_agent')) {
    const s = assembleStep(pool, n);
    byNode[n.key] = s.plan;
    snapshot[n.key] = s.snapshot;
  }
  return { byNode, snapshot };
}

/**
 * What a finished step used: the versions it loaded and those of its catalog it read. `read` comes
 * from the executor; only versions the round handed the step count.
 */
export function usedSkills(entries: SkillSnapshotEntry[] | undefined, read: unknown): UsedSkill[] {
  const asked = new Set(Array.isArray(read) ? read.filter((r) => typeof r === 'string') : []);
  return (entries ?? [])
    .filter((e) => e.loaded || asked.has(e.version_id))
    .map((e) => ({ version_id: e.version_id, name: e.name, version_no: e.version_no }));
}

/** A step may mount only active Skills of the workspace or of this project (06 §5.9). */
export async function skillIssues(
  tx: Tx,
  projectId: string,
  g: WorkflowGraph,
): Promise<WorkflowIssue[]> {
  const ids = [
    ...new Set(g.nodes.flatMap((n) => n.skill_bindings.skills.map((m) => m.skill_id))),
  ].filter((id) => UUID.test(id));
  const ok = new Set(
    (ids.length
      ? await tx
          .select({ id: skills.id })
          .from(skills)
          .where(
            and(
              inArray(skills.id, ids),
              eq(skills.status, 'active'),
              isNull(skills.deletedAt),
              or(isNull(skills.projectId), eq(skills.projectId, projectId)),
            ),
          )
      : []
    ).map((r) => r.id),
  );
  return g.nodes.flatMap((n) =>
    n.skill_bindings.skills.some((m) => !ok.has(m.skill_id))
      ? [{ code: 'skill_unavailable', node_key: n.key }]
      : [],
  );
}

// ---------- API ----------

const versionView = (v: Version): SkillVersionView => ({
  id: v.id,
  version_no: v.versionNo,
  summary: v.summary,
  body: v.body,
  token_estimate: v.tokenEstimate,
  note: v.note,
  created_at: v.createdAt.toISOString(),
});

const skillView = (s: Skill, latest: Version, manage: boolean): SkillView => ({
  id: s.id,
  skill_key: s.skillKey,
  name: s.name,
  kind: s.kind as SkillView['kind'],
  description: s.description,
  project_id: s.projectId,
  load_mode: s.loadMode as SkillView['load_mode'],
  provenance: s.provenance as SkillView['provenance'],
  trust_tier: s.trustTier as SkillView['trust_tier'],
  status: s.status as SkillView['status'],
  default_on: s.defaultOn,
  latest: versionView(latest),
  editable: manage && s.provenance !== 'official',
});

async function project(tx: Tx, projectId: string) {
  // RLS hides projects the caller cannot see
  const [p] = await tx.select().from(projects).where(eq(projects.id, projectId));
  if (!p || p.deletedAt) throw new ApiFailure(404, 'project.not_found');
  return p;
}

const canManage = async (tx: Tx, userId: string) => grants(await permissionsOf(tx, userId), MANAGE);

async function mustManage(tx: Tx, userId: string) {
  if (!(await canManage(tx, userId)))
    throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
}

/** The Skills a project may use: the workspace's and its own, as a new round there would see them. */
export function projectSkillList(db: Db, userId: string, ws: string, projectId: string) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await project(tx, projectId);
    const manage = await canManage(tx, userId);
    const items = (await skillPool(tx, ctx, projectId))
      .filter((e) => e.skill.status !== 'archived')
      .map((e): ProjectSkillView => ({
        ...skillView(e.skill, e.latest, manage),
        applies: e.layer !== null,
        pinned_version_id: e.pinnedVersionId,
        version: versionView(e.version),
      }));
    return { items, next_cursor: null, has_more: false } satisfies ProjectSkillList;
  });
}

async function skillOf(tx: Tx, skillId: string) {
  // RLS hides another project's own rules
  const [s] = await tx.select().from(skills).where(eq(skills.id, skillId));
  if (!s || s.deletedAt) throw new ApiFailure(404, 'skill.not_found');
  return s;
}

async function detail(tx: Tx, s: Skill, manage: boolean): Promise<SkillDetail> {
  const versions = await tx
    .select()
    .from(skillVersions)
    .where(eq(skillVersions.skillId, s.id))
    .orderBy(desc(skillVersions.versionNo));
  return { ...skillView(s, versions[0]!, manage), versions: versions.map(versionView) };
}

export function skillDetail(db: Db, userId: string, ws: string, skillId: string) {
  return inWorkspace(db, userId, ws, async (tx) =>
    detail(tx, await skillOf(tx, skillId), await canManage(tx, userId)),
  );
}

const summaryOf = (body: string, summary?: string) =>
  (summary?.trim() || body.trim().split('\n')[0]!).slice(0, 120);

/** A Skill written by a person (T1, active): the workspace's or one project's own rule. */
export function createSkill(db: Db, userId: string, ws: string, req: CreateSkillRequest) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await mustManage(tx, userId);
    if (req.project_id) await project(tx, req.project_id);
    await ensureBuiltinSkills(tx, ctx);
    const key = (req.skill_key ?? req.name).trim().toLowerCase();
    const [taken] = await tx
      .select({ id: skills.id })
      .from(skills)
      .where(
        and(
          eq(skills.skillKey, key),
          isNull(skills.deletedAt),
          req.project_id ? eq(skills.projectId, req.project_id) : isNull(skills.projectId),
        ),
      );
    if (taken) throw new ApiFailure(409, 'skill.key_taken');
    const s = await insertRow(tx, ctx, skills, {
      projectId: req.project_id ?? null,
      skillKey: key,
      name: req.name.trim(),
      kind: req.kind,
      description: req.description?.trim() ?? '',
      loadMode: req.load_mode,
      provenance: 'manual',
      trustTier: 'T1',
      status: 'active',
      defaultOn: !req.project_id && (req.default_on ?? false),
      createdBy: userId,
    });
    await insertRow(tx, ctx, skillVersions, {
      projectId: s.projectId,
      skillId: s.id,
      versionNo: 1,
      body: req.body,
      summary: summaryOf(req.body, req.summary),
      tokenEstimate: estimateTokens(req.body),
      createdBy: userId,
    });
    return detail(tx, s, true);
  });
}

/** 改 Skill: a new version. Running rounds keep theirs; the next round of every ticket uses it. */
export function addSkillVersion(
  db: Db,
  userId: string,
  ws: string,
  skillId: string,
  req: SkillVersionRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await mustManage(tx, userId);
    const [s] = await tx.select().from(skills).where(eq(skills.id, skillId)).for('update');
    if (!s || s.deletedAt) throw new ApiFailure(404, 'skill.not_found');
    if (s.provenance === 'official') throw new ApiFailure(409, 'skill.official_read_only');
    const [{ max }] = (
      await tx.execute<{ max: number }>(
        sql`select max(version_no)::int as max from skill_versions where skill_id = ${s.id}`,
      )
    ).rows as [{ max: number }];
    await insertRow(tx, ctx, skillVersions, {
      projectId: s.projectId,
      skillId: s.id,
      versionNo: max + 1,
      body: req.body,
      summary: summaryOf(req.body, req.summary),
      tokenEstimate: estimateTokens(req.body),
      note: req.note ?? null,
      createdBy: userId,
    });
    return detail(tx, s, true);
  });
}

/** 启用到项目: a workspace Skill on or off for one project, optionally pinned to a version. */
export function setProjectSkill(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  skillId: string,
  req: SetProjectSkillRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await project(tx, projectId);
    await mustManage(tx, userId);
    const s = await skillOf(tx, skillId);
    if (s.projectId) throw new ApiFailure(409, 'skill.project_owned');
    if (req.version_id) {
      const [v] = await tx
        .select({ id: skillVersions.id })
        .from(skillVersions)
        .where(and(eq(skillVersions.id, req.version_id), eq(skillVersions.skillId, s.id)));
      if (!v) throw new ApiFailure(404, 'skill.version_not_found');
    }
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('cc:project_skill'), hashtext(${`${projectId}:${s.id}`}))`,
    );
    const [found] = await tx
      .select()
      .from(projectSkills)
      .where(
        and(
          eq(projectSkills.projectId, projectId),
          eq(projectSkills.skillId, s.id),
          isNull(projectSkills.deletedAt),
        ),
      );
    const values = { enabled: req.enabled, versionId: req.version_id ?? null };
    if (found) await updateRow(tx, ctx, projectSkills, found.id, values as never);
    else await insertRow(tx, ctx, projectSkills, { projectId, skillId: s.id, ...values });
    const entry = (await skillPool(tx, ctx, projectId)).find((e) => e.skill.id === s.id)!;
    return {
      ...skillView(entry.skill, entry.latest, true),
      applies: entry.layer !== null,
      pinned_version_id: entry.pinnedVersionId,
      version: versionView(entry.version),
    } satisfies ProjectSkillView;
  });
}
