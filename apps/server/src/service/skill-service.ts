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
  maskSecrets,
  type CreateSkillRequest,
  type SaveSkillDraftRequest,
  type SkillDraftView,
  type SkillList,
  type SkillListItem,
  type SkillOriginView,
  type SkillProjectUse,
  type SkillRolloutRequest,
  type SkillRoundUse,
  type NodeSkills,
  type ProjectSkillList,
  type ProjectSkillView,
  type SetProjectSkillRequest,
  type SkillDetail,
  type SkillLayer,
  type SkillLoadMode,
  type SkillMountMode,
  type SkillSnapshotEntry,
  type SkillVersionRequest,
  type SkillVersionView,
  type SkillUsedIn,
  type SkillView,
  type SkillsSnapshot,
  type UsedSkill,
  type WorkflowGraph,
  type WorkflowIssue,
  type WorkflowNode,
  isAiTaskNode,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNull, max, or, sql } from 'drizzle-orm';
import { withAllProjects, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import {
  projectSkills,
  projects,
  sharedLessons,
  skillVersions,
  skills,
  users,
} from '../db/schema/index.ts';
import { RevConflictError, insertRow, updateRow } from '../db/write.ts';
import { placeRules } from '../repo/lessons-repo.ts';
import { skillLastUsed, skillUseCounts } from '../repo/skill-use-repo.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { ticketNo } from './ticket-service.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { namedIn } from './named.ts';
import { needRecentScore } from './engine-route-service.ts';
import { stagesInUse } from './skill-stages.ts';

const MANAGE = 'core:projects:manage';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Skill = typeof skills.$inferSelect;
type Version = typeof skillVersions.$inferSelect;

let catalogMax = 30;
let staleDays = 60;

/** 这之前用过的都算「很久没用过」 */
const staleBefore = () => new Date(Date.now() - staleDays * 86_400_000);
/** When each Skill was last used within the last `staleDays`, over every project. */
const lastUsedOf = (tx: Tx, ids: string[]) =>
  withAllProjects(tx, () => skillLastUsed(tx, ids, staleBefore()));

/** 启动时按 CC_AI_SKILL_CATALOG_MAX、CC_LEARNING_STALE_DAYS 定一次 */
export function configureSkills(o: { catalogMax: number; staleDays: number }) {
  catalogMax = o.catalogMax;
  staleDays = o.staleDays;
}

// ---------- the platform's own Skills ----------

/**
 * The official Skills every workspace has (T0, read-only: people copy them to change them).
 * Their text is in i18n under skill.builtin.<text>; raising `version` adds that version to every
 * workspace the next time Skills are read there, and rounds after that use it.
 */
/** 内置的早报 Skill：定时引用它时按这个键找 */
export const MORNING_BRIEFING = 'morning-briefing';
/** 内置的主动检查 Skill：主动检查那条定时有新发现时照它出卡 */
export const PROACTIVE_CHECK = 'proactive-check';

const BUILTINS: {
  key: string;
  text: string;
  loadMode: SkillLoadMode;
  defaultOn: boolean;
  version: number;
}[] = [
  {
    key: 'minimal-fix',
    text: 'minimal_fix',
    loadMode: 'always_on',
    defaultOn: true,
    version: 1,
  },
  {
    key: 'component-upgrade',
    text: 'component_upgrade',
    loadMode: 'on_demand',
    defaultOn: false,
    version: 1,
  },
  {
    key: 'page-regression',
    text: 'page_regression',
    loadMode: 'on_demand',
    defaultOn: false,
    version: 1,
  },
  {
    key: 'api-regression',
    text: 'api_regression',
    loadMode: 'on_demand',
    defaultOn: false,
    version: 1,
  },
  {
    key: 'layout',
    text: 'layout',
    loadMode: 'on_demand',
    defaultOn: false,
    version: 1,
  },
  // 早报（AC7b）：定时照它查三样、交一张卡
  {
    key: MORNING_BRIEFING,
    text: 'morning_briefing',
    loadMode: 'on_demand',
    defaultOn: false,
    version: 1,
  },
  // 主动检查（AC7d）：代码查到新发现后，AI 照它用 find_attention 看一遍、交一张卡
  {
    key: PROACTIVE_CHECK,
    text: 'proactive_check',
    loadMode: 'on_demand',
    defaultOn: false,
    version: 1,
  },
  // 收单分诊（AC9b，06 §16.18.5；SE3b 加「找代码」一节，06 §16.20.1 第 33 条）
  {
    key: 'intake-triage',
    text: 'intake_triage',
    loadMode: 'on_demand',
    defaultOn: false,
    version: 4,
  },
  // 下面几份是各个 AI 岗位「怎么做」的默认写法（06 §16.26），固定规则在 ai/role-rules.ts
  ...(['colleague', 'routine', 'same_problem', 'second_review', 'learning'] as const).map(
    (text) => ({
      key: text.replaceAll('_', '-'),
      text,
      loadMode: 'on_demand' as const,
      defaultOn: false,
      version: 1,
    }),
  ),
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
  // nobody asked for these: they don't belong to whoever happened to come first (06 §2.11, item 5)
  const bySystem: ActorCtx = { ...ctx, actorUserId: null, clientSource: 'system_sync' };
  const have = await officialSkills(tx);
  for (const b of BUILTINS) {
    const t = (k: string) => tr(`skill.builtin.${b.text}.${k}`);
    const found = have.get(b.key);
    const skill =
      found?.skill ??
      (await insertRow(tx, bySystem, skills, {
        skillKey: b.key,
        name: t('name'),
        description: t('desc'),
        loadMode: b.loadMode,
        provenance: 'official',
        trustTier: 'T0',
        status: 'active',
        publishedAt: sql`now()`,
        defaultOn: b.defaultOn,
      }));
    if ((found?.versionNo ?? 0) < b.version)
      await insertRow(tx, bySystem, skillVersions, {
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
 * P2 bodies fold into the catalog, largest first; P3 never does. The catalog lists at most
 * `catalogMax` (06 §16.20.1 第 5 条): the step's mounts first, then the project's, then the defaults,
 * the last used first within each; the step gets nothing of the others.
 */
function assembleStep(pool: PoolEntry[], node: WorkflowNode, lastUsed: Map<string, Date>) {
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
  let picked = [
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
  const listed = picked.filter((p) => !p.loaded);
  if (listed.length > catalogMax) {
    const at = (p: Picked) => lastUsed.get(p.e.skill.id)?.getTime() ?? 0;
    // `picked` is already in layer order and the sort keeps it for equals
    const kept = new Set(
      (['node', 'project', 'workspace'] as const)
        .flatMap((l) => listed.filter((p) => p.layer === l).sort((a, b) => at(b) - at(a)))
        .slice(0, catalogMax),
    );
    picked = picked.filter((p) => p.loaded || kept.has(p));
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
  // only a pool that can overflow a step's catalog needs to know what was used last
  const lastUsed =
    pool.length > catalogMax
      ? await lastUsedOf(
          tx,
          pool.map((e) => e.skill.id),
        )
      : new Map<string, Date>();
  const byNode: Record<string, NodeSkills> = {};
  const snapshot: SkillsSnapshot = {};
  for (const n of g.nodes.filter((x) => isAiTaskNode(x.node_kind))) {
    const s = assembleStep(pool, n, lastUsed);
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
  created_by: v.createdBy,
  created_at: v.createdAt.toISOString(),
});

/** Where each Skill is in use, counted over every project (06 §16.20.1 第 8 条). */
async function usesOf(tx: Tx, ctx: ActorCtx, ids: string[]): Promise<(id: string) => SkillUsedIn> {
  const stages = await stagesInUse(tx, ctx);
  const counts = await withAllProjects(tx, () => skillUseCounts(tx, ids));
  return (id) => {
    const c = counts.get(id);
    return {
      projects: c?.projects ?? 0,
      stages: stages.get(id) ?? [],
      schedules: c?.schedules ?? 0,
      workflows: c?.workflows ?? 0,
    };
  };
}

const skillView = (s: Skill, latest: Version, manage: boolean, usedIn: SkillUsedIn): SkillView => ({
  id: s.id,
  skill_key: s.skillKey,
  name: s.name,
  description: s.description,
  project_id: s.projectId,
  load_mode: s.loadMode as SkillView['load_mode'],
  provenance: s.provenance as SkillView['provenance'],
  trust_tier: s.trustTier as SkillView['trust_tier'],
  status: s.status as SkillView['status'],
  default_on: s.defaultOn,
  latest: versionView(latest),
  editable: manage && s.provenance !== 'official',
  used_in: usedIn,
});

const draftOf = (s: Skill) => (s.draft as SkillDraftView | null) ?? null;
const originOf = (s: Skill) => (s.origin as SkillOriginView | null) ?? null;

async function project(tx: Tx, projectId: string) {
  // RLS hides projects the caller cannot see
  const [p] = await tx.select().from(projects).where(eq(projects.id, projectId));
  if (!p || p.deletedAt) throw new ApiFailure(404, 'project.not_found');
  return p;
}

const canManage = async (tx: Tx, userId: string, projectId?: string) =>
  grants(await permissionsOf(tx, userId, projectId), MANAGE);
export { canManage as canManageSkills };

async function mustManage(tx: Tx, userId: string, projectId?: string) {
  if (!(await canManage(tx, userId, projectId)))
    throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
}

async function peopleOf(tx: Tx, ids: (string | null | undefined)[]) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (!want.length) return {};
  const rows = await tx
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(inArray(users.id, want));
  return Object.fromEntries(rows.map((r) => [r.id, r.name])) as Record<string, string>;
}

/** The Skills a project may use: the workspace's and its own, as a new round there would see them. */
export function projectSkillList(db: Db, userId: string, ws: string, projectId: string) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await project(tx, projectId);
    const manage = await canManage(tx, userId);
    // a draft Skill applies nowhere and cannot be mounted yet
    const pool = (await skillPool(tx, ctx, projectId)).filter((e) => e.skill.status === 'active');
    const uses = await usesOf(
      tx,
      ctx,
      pool.map((e) => e.skill.id),
    );
    const items = pool.map((e): ProjectSkillView => ({
      ...skillView(e.skill, e.latest, manage, uses(e.skill.id)),
      applies: e.layer !== null,
      pinned_version_id: e.pinnedVersionId,
      version: versionView(e.version),
    }));
    return { items, next_cursor: null, has_more: false } satisfies ProjectSkillList;
  });
}

/** Where Skills apply: per project, the version a new round uses (null: not loaded there). */
async function usageMap(tx: Tx, list: Skill[]) {
  const ids = list.map((s) => s.id);
  const [ps, rows, versions] = await Promise.all([
    tx
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(isNull(projects.deletedAt))
      .orderBy(projects.createdAt),
    ids.length
      ? tx
          .select()
          .from(projectSkills)
          .where(and(isNull(projectSkills.deletedAt), inArray(projectSkills.skillId, ids)))
      : [],
    ids.length
      ? tx
          .select({
            id: skillVersions.id,
            skillId: skillVersions.skillId,
            no: skillVersions.versionNo,
          })
          .from(skillVersions)
          .where(inArray(skillVersions.skillId, ids))
      : [],
  ]);
  const noOf = new Map(versions.map((v) => [v.id, v.no]));
  const latest = new Map<string, { id: string; no: number }>();
  for (const v of versions)
    if ((latest.get(v.skillId)?.no ?? 0) < v.no) latest.set(v.skillId, { id: v.id, no: v.no });
  const row = new Map(rows.map((r) => [`${r.projectId}:${r.skillId}`, r]));
  /** the version of `s` a new round in project `pid` uses, null: none */
  const useIn = (s: Skill, pid: string) => {
    if (s.status !== 'active' || (s.projectId && s.projectId !== pid)) return null;
    const r = row.get(`${pid}:${s.id}`);
    const on = s.projectId ? true : r ? r.enabled : s.defaultOn;
    const last = latest.get(s.id);
    if (!on || !last) return null;
    const id = r?.versionId ?? last.id;
    return { id, no: noOf.get(id) ?? last.no };
  };
  return { projects: ps, useIn, latest };
}

/**
 * How many Skills a step's catalog in a project would list before the cap, without the step's own mounts:
 * those read on demand, and a project's rule in place of the default of the same key.
 */
function listedIn(list: Skill[], applies: (s: Skill) => boolean) {
  const on = list.filter(applies);
  const own = new Set(on.filter((s) => s.projectId || !s.defaultOn).map((s) => s.skillKey));
  return on.filter(
    (s) =>
      (s.projectId || !s.defaultOn || !own.has(s.skillKey)) &&
      (s.loadMode !== 'always_on' || s.trustTier === 'T2'),
  ).length;
}

/** The Skills page (Dock「Skills」, 01 §13): every Skill of the workspace and where it is used. */
export function workspaceSkillList(
  db: Db,
  userId: string,
  ws: string,
  linkSources: (tx: Tx) => Promise<string[]>,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await ensureBuiltinSkills(tx, ctx);
    const manage = await canManage(tx, userId);
    const list = await tx
      .select()
      .from(skills)
      .where(and(isNull(skills.deletedAt), sql`${skills.status} <> 'archived'`))
      .orderBy(skills.createdAt, skills.skillKey);
    const ids = list.map((s) => s.id);
    const latest = new Map(
      (ids.length
        ? await tx
            .selectDistinctOn([skillVersions.skillId])
            .from(skillVersions)
            .where(inArray(skillVersions.skillId, ids))
            .orderBy(skillVersions.skillId, desc(skillVersions.versionNo))
        : []
      ).map((v) => [v.skillId, v]),
    );
    const u = await usageMap(tx, list);
    const uses = await usesOf(tx, ctx, ids);
    const lastUsed = await lastUsedOf(tx, ids);
    const before = staleBefore().getTime();
    /** nobody loaded or read it for `staleDays`, counted from when it was published at the earliest */
    const stale = (s: Skill, last: Date | undefined) =>
      s.status === 'active' &&
      s.provenance !== 'official' &&
      Math.max(last?.getTime() ?? 0, (s.publishedAt ?? s.createdAt).getTime()) < before;
    const items = list.flatMap((s): SkillListItem[] => {
      const last = latest.get(s.id);
      if (!last) return [];
      return [
        {
          ...skillView(s, last, manage, uses(s.id)),
          draft: draftOf(s),
          origin: originOf(s),
          usage: u.projects.flatMap((p) => {
            const v = u.useIn(s, p.id);
            const viaDefault = !s.projectId && s.defaultOn && v && v.id === last.id;
            return v && !viaDefault
              ? [{ project_id: p.id, project_name: p.name, version_no: v.no }]
              : [];
          }),
          everywhere: s.status === 'active' && !s.projectId && s.defaultOn,
          last_used_at: lastUsed.get(s.id)?.toISOString() ?? null,
          stale: stale(s, lastUsed.get(s.id)),
        },
      ];
    });
    const people = await peopleOf(tx, [
      ...items.map((i) => i.draft?.saved_by),
      ...items.map((i) => i.latest.created_by),
    ]);
    return {
      items,
      next_cursor: null,
      has_more: false,
      people,
      link_sources: await linkSources(tx),
      stale_days: staleDays,
      catalog: {
        max: catalogMax,
        over: u.projects.flatMap((p) => {
          const count = listedIn(list, (s) => !!u.useIn(s, p.id));
          return count > catalogMax ? [{ project_id: p.id, project_name: p.name, count }] : [];
        }),
      },
    } satisfies SkillList;
  });
}

async function skillOf(tx: Tx, skillId: string) {
  // RLS hides another project's own rules
  const [s] = await tx.select().from(skills).where(eq(skills.id, skillId));
  if (!s || s.deletedAt) throw new ApiFailure(404, 'skill.not_found');
  return s;
}

const RUNNING = ['queued', 'fixing', 'needs_help'];

/** Rounds that froze this Skill, newest first: the history table of 01 §13.1. */
async function roundsUsing(tx: Tx, skillId: string): Promise<SkillRoundUse[]> {
  const r = await tx.execute<{
    ticket_id: string;
    seq_no: number | null;
    round_no: number;
    status: string;
    created_at: string | Date;
    version_id: string;
    version_no: number;
  }>(sql`
    select * from (
      select distinct on (r.id) r.ticket_id, t.seq_no, r.round_no, r.status, r.created_at,
        x->>'version_id' as version_id, (x->>'version_no')::int as version_no
      from rounds r
      join tickets t on t.id = r.ticket_id and t.deleted_at is null
      cross join lateral jsonb_each(r.skills_snapshot) n
      cross join lateral jsonb_array_elements(n.value) x
      where r.deleted_at is null and x->>'skill_id' = ${skillId}
      order by r.id
    ) u order by created_at desc limit 20`);
  return r.rows.map((x) => ({
    ticket_id: x.ticket_id,
    ticket_no: ticketNo(x.seq_no),
    round_no: x.round_no,
    version_id: x.version_id,
    version_no: x.version_no,
    at: new Date(x.created_at).toISOString(),
    running: RUNNING.includes(x.status),
  }));
}

async function detail(tx: Tx, ctx: ActorCtx, userId: string, s: Skill): Promise<SkillDetail> {
  const manage = await canManage(tx, userId);
  const versions = await tx
    .select()
    .from(skillVersions)
    .where(eq(skillVersions.skillId, s.id))
    .orderBy(desc(skillVersions.versionNo));
  const origin = originOf(s);
  const source =
    origin?.via === 'copy' && origin.from_skill_id
      ? ((await tx.select().from(skills).where(eq(skills.id, origin.from_skill_id)))[0] ?? null)
      : null;
  const u = await usageMap(tx, source && !source.deletedAt ? [s, source] : [s]);
  const projectsOut: SkillProjectUse[] = [];
  for (const p of u.projects) {
    if (s.projectId && s.projectId !== p.id) continue;
    const v = u.useIn(s, p.id);
    const r = source && !source.deletedAt ? u.useIn(source, p.id) : null;
    projectsOut.push({
      project_id: p.id,
      name: p.name,
      applies: !!v,
      version_id: v?.id ?? null,
      version_no: v?.no ?? null,
      can_manage: await canManage(tx, userId, p.id),
      replaces: r && source ? { name: source.name, version_no: r.no } : null,
    });
  }
  const draft = draftOf(s);
  return {
    ...skillView(s, versions[0]!, manage, (await usesOf(tx, ctx, [s.id]))(s.id)),
    rev: s.rev,
    versions: versions.map(versionView),
    draft,
    origin,
    projects: projectsOut,
    rounds: await roundsUsing(tx, s.id),
    people: await peopleOf(tx, [draft?.saved_by, ...versions.map((v) => v.createdBy)]),
  };
}

export function skillDetail(db: Db, userId: string, ws: string, skillId: string) {
  return inWorkspace(db, userId, ws, async (tx, ctx) =>
    detail(tx, ctx, userId, await skillOf(tx, skillId)),
  );
}

const summaryOf = (body: string, summary?: string) =>
  (summary?.trim() || body.trim().split('\n')[0]!).slice(0, 120);

/** A key not taken yet in the same scope: `base`, then `base-2`, `base-3` … */
export async function freeKey(tx: Tx, base: string, projectId: string | null) {
  const taken = new Set(
    (
      await tx
        .select({ key: skills.skillKey })
        .from(skills)
        .where(
          and(
            isNull(skills.deletedAt),
            projectId ? eq(skills.projectId, projectId) : isNull(skills.projectId),
            sql`${skills.skillKey} like ${`${base}%`}`,
          ),
        )
    ).map((r) => r.key),
  );
  for (let i = 1; ; i++) {
    const k = i === 1 ? base : `${base}-${i}`;
    if (!taken.has(k)) return k;
  }
}

/**
 * A Skill written by a person (T1), drafted by AI and taken by a person (T1), or imported from a file,
 * a file link or pasted text (T2). `draft`: it applies
 * nowhere and cannot be mounted until it is enabled to a project (01 §13.2). Lines that look like
 * credentials never reach it.
 */
export function createSkill(db: Db, userId: string, ws: string, req: CreateSkillRequest) {
  return inWorkspace(db, userId, ws, async (tx, ctx) =>
    detail(tx, ctx, userId, await createSkillTx(tx, ctx, userId, req)),
  );
}

/**
 * 把一个项目记住的整理成 Skill（06 §16.20.1 第 27 条）：先建一份空的草稿，是这个项目自己的，看不到项目的人也看不到它；
 * 正文由 AI 在它的话题里写，人点「用这一版」才进来
 */
export async function createSkillFromLessons(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  place: { id: string; name: string },
) {
  await mustManage(tx, userId, place.id);
  const name = tr('offer.skill.name', { place: place.name }).slice(0, 40);
  return createSkillTx(tx, ctx, userId, {
    name,
    skill_key: await freeKey(tx, name.toLowerCase(), place.id),
    project_id: place.id,
    body: `# ${name}\n`,
    load_mode: 'on_demand',
    draft: true,
    origin: { via: 'ai' },
  });
}

export async function createSkillTx(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  req: CreateSkillRequest,
): Promise<Skill> {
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
  // an always-on rule that applies at once needs a recent eval score (06 §5.9, M2f-2)
  if (req.load_mode === 'always_on' && !req.draft && (req.project_id || req.default_on))
    await needRecentScore(tx, req.project_id ? [req.project_id] : null);
  const via = req.origin?.via;
  const imported = via === 'file' || via === 'link' || via === 'paste';
  const body = maskSecrets(req.body).text;
  const s = await insertRow(tx, ctx, skills, {
    projectId: req.project_id ?? null,
    skillKey: key,
    name: req.name.trim(),
    description: req.description?.trim() ?? '',
    loadMode: req.load_mode,
    provenance: imported ? 'imported' : via === 'ai' ? 'ai_draft' : 'manual',
    trustTier: imported ? 'T2' : 'T1',
    status: req.draft ? 'draft' : 'active',
    publishedAt: req.draft ? null : sql`now()`,
    defaultOn: !req.project_id && !req.draft && (req.default_on ?? false),
    origin: req.origin ?? null,
    createdBy: userId,
  });
  await insertRow(tx, ctx, skillVersions, {
    projectId: s.projectId,
    skillId: s.id,
    versionNo: 1,
    body,
    summary: summaryOf(body, req.summary),
    tokenEstimate: estimateTokens(body),
    createdBy: userId,
  });
  return s;
}

/** 复制一份来改: a draft copy of a Skill (an official one included) starting from its latest text. */
export function copySkill(db: Db, userId: string, ws: string, skillId: string) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await mustManage(tx, userId);
    const src = await skillOf(tx, skillId);
    const [v] = await tx
      .select()
      .from(skillVersions)
      .where(eq(skillVersions.skillId, src.id))
      .orderBy(desc(skillVersions.versionNo))
      .limit(1);
    const s = await insertRow(tx, ctx, skills, {
      projectId: src.projectId,
      skillKey: await freeKey(tx, `${src.skillKey}-copy`, src.projectId),
      name: tr('skill.copy_name', { name: src.name }).slice(0, 40),
      description: src.description,
      loadMode: src.loadMode,
      provenance: 'manual',
      trustTier: 'T1',
      status: 'draft',
      defaultOn: false,
      origin: {
        via: 'copy',
        from_skill_id: src.id,
        from_name: src.name,
        from_version_no: v!.versionNo,
      } satisfies SkillOriginView,
      createdBy: userId,
    });
    await insertRow(tx, ctx, skillVersions, {
      projectId: s.projectId,
      skillId: s.id,
      versionNo: 1,
      body: v!.body,
      summary: v!.summary,
      tokenEstimate: v!.tokenEstimate,
      note: null,
      createdBy: userId,
    });
    return detail(tx, ctx, userId, s);
  });
}

async function editable(tx: Tx, skillId: string) {
  const [s] = await tx.select().from(skills).where(eq(skills.id, skillId)).for('update');
  if (!s || s.deletedAt) throw new ApiFailure(404, 'skill.not_found');
  if (s.provenance === 'official') throw new ApiFailure(409, 'skill.official_read_only');
  return s;
}

/** 保存草稿: the editor's fields, kept on the Skill until enabled to a project. No round sees them. */
export function saveSkillDraft(
  db: Db,
  userId: string,
  ws: string,
  skillId: string,
  req: SaveSkillDraftRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await mustManage(tx, userId);
    const s = await editable(tx, skillId);
    const draft: SkillDraftView = {
      name: req.name.trim(),
      description: req.description.trim(),
      body: maskSecrets(req.body).text,
      saved_at: new Date().toISOString(),
      saved_by: userId,
      lesson_ids: req.lesson_ids ?? draftOf(s)?.lesson_ids ?? [],
    };
    const next = await updateRow(tx, ctx, skills, s.id, { draft }, { expectedRev: req.rev });
    return detail(tx, ctx, userId, next);
  });
}

/**
 * Projects enabled with "the latest" keep the version they use now: a new version reaches a project
 * only when it is enabled there (01 §13「每个项目可以用不同版本」).
 */
async function freezeUnpinned(tx: Tx, ctx: ActorCtx, skillId: string, versionId: string) {
  const rows = await tx
    .select({ id: projectSkills.id })
    .from(projectSkills)
    .where(
      and(
        eq(projectSkills.skillId, skillId),
        eq(projectSkills.enabled, true),
        isNull(projectSkills.versionId),
        isNull(projectSkills.deletedAt),
      ),
    );
  for (const r of rows) await updateRow(tx, ctx, projectSkills, r.id, { versionId });
}

async function newVersion(
  tx: Tx,
  ctx: ActorCtx,
  s: Skill,
  v: { body: string; summary?: string; note?: string | null },
) {
  const [last] = await tx
    .select()
    .from(skillVersions)
    .where(eq(skillVersions.skillId, s.id))
    .orderBy(desc(skillVersions.versionNo))
    .limit(1);
  await freezeUnpinned(tx, ctx, s.id, last!.id);
  const body = maskSecrets(v.body).text;
  return insertRow(tx, ctx, skillVersions, {
    projectId: s.projectId,
    skillId: s.id,
    versionNo: last!.versionNo + 1,
    body,
    summary: summaryOf(body, v.summary),
    tokenEstimate: estimateTokens(body),
    note: v.note ?? null,
    createdBy: ctx.actorUserId,
  });
}

/** 改 Skill: a new version. Running rounds keep theirs; projects pinned to a version keep theirs. */
export function addSkillVersion(
  db: Db,
  userId: string,
  ws: string,
  skillId: string,
  req: SkillVersionRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await mustManage(tx, userId);
    return detail(tx, ctx, userId, (await addVersionTx(tx, ctx, skillId, req)).skill);
  });
}

export async function addVersionTx(
  tx: Tx,
  ctx: ActorCtx,
  skillId: string,
  req: SkillVersionRequest,
) {
  const s = await editable(tx, skillId);
  const version = await newVersion(tx, ctx, s, req);
  const skill =
    s.status === 'active' ? await updateRow(tx, ctx, skills, s.id, { publishedAt: sql`now()` }) : s;
  return { skill, version };
}

async function upsertProjectSkill(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  skillId: string,
  values: { enabled: boolean; versionId: string | null },
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:project_skill'), hashtext(${`${projectId}:${skillId}`}))`,
  );
  const [found] = await tx
    .select()
    .from(projectSkills)
    .where(
      and(
        eq(projectSkills.projectId, projectId),
        eq(projectSkills.skillId, skillId),
        isNull(projectSkills.deletedAt),
      ),
    );
  if (found) await updateRow(tx, ctx, projectSkills, found.id, values as never);
  else await insertRow(tx, ctx, projectSkills, { projectId, skillId, ...values });
}

/**
 * 启用到项目 (01 §13): publish the draft as the next version (or take a chosen one, default the
 * latest) and turn the Skill on or off in each listed project; each project needs its own manage
 * permission. A copy turned on in a project turns off what it was copied from there. A draft Skill
 * published or turned on anywhere becomes active; with no project listed it is only published. Rounds
 * running now keep the versions they froze.
 */
export function rolloutSkill(
  db: Db,
  userId: string,
  ws: string,
  skillId: string,
  req: SkillRolloutRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const [locked] = await tx.select().from(skills).where(eq(skills.id, skillId)).for('update');
    if (!locked || locked.deletedAt) throw new ApiFailure(404, 'skill.not_found');
    let s = locked;
    if (s.rev !== req.rev) throw new RevConflictError(s.rev);
    let versionId = req.version_id ?? null;
    let picked: Version | null = null;
    let written: string[] = [];
    if (req.publish_draft) {
      await mustManage(tx, userId);
      const d = draftOf(await editable(tx, s.id));
      if (!d) throw new ApiFailure(409, 'skill.no_draft');
      const v = await newVersion(tx, ctx, s, {
        body: d.body,
        summary: d.description,
        note: req.note ?? null,
      });
      versionId = v.id;
      written = d.lesson_ids;
      s = await updateRow(tx, ctx, skills, s.id, {
        name: d.name,
        description: d.description,
        draft: null,
      });
    } else if (versionId) {
      const [v] = await tx
        .select()
        .from(skillVersions)
        .where(and(eq(skillVersions.id, versionId), eq(skillVersions.skillId, s.id)));
      if (!v) throw new ApiFailure(404, 'skill.version_not_found');
      picked = v;
    } else {
      const [v] = await tx
        .select({ id: skillVersions.id })
        .from(skillVersions)
        .where(eq(skillVersions.skillId, s.id))
        .orderBy(desc(skillVersions.versionNo))
        .limit(1);
      versionId = v!.id;
    }
    const origin = originOf(s);
    const source =
      origin?.via === 'copy' && origin.from_skill_id
        ? ((await tx.select().from(skills).where(eq(skills.id, origin.from_skill_id)))[0] ?? null)
        : null;
    if (s.loadMode === 'always_on' && s.provenance !== 'official')
      await needRecentScore(
        tx,
        req.projects.filter((p) => p.enabled).map((p) => p.project_id),
      );
    // 不挑项目就是只发布：给固定环节、定时、流程节点用。选了旧版就把旧版正文发成新的一版（和可搭界面「退回」一样）
    const publishOnly = !req.projects.length;
    let published = !!req.publish_draft;
    if (publishOnly) {
      await mustManage(tx, userId);
      const [last] = await tx
        .select({ no: max(skillVersions.versionNo) })
        .from(skillVersions)
        .where(eq(skillVersions.skillId, s.id));
      if (picked && picked.versionNo !== last!.no) {
        await newVersion(tx, ctx, await editable(tx, s.id), {
          body: picked.body,
          summary: picked.summary,
          note: req.note ?? null,
        });
        published = true;
      }
    }
    let any = publishOnly;
    for (const p of req.projects) {
      await project(tx, p.project_id);
      await mustManage(tx, userId, p.project_id);
      if (s.projectId && (s.projectId !== p.project_id || !p.enabled))
        throw new ApiFailure(409, 'skill.project_owned');
      await upsertProjectSkill(tx, ctx, p.project_id, s.id, {
        enabled: p.enabled,
        versionId: p.enabled ? versionId : null,
      });
      if (p.enabled && source && !source.deletedAt && !source.projectId)
        await upsertProjectSkill(tx, ctx, p.project_id, source.id, {
          enabled: false,
          versionId: null,
        });
      any ||= p.enabled;
    }
    // 写进去的那几条从这时起由这份 Skill 管（06 §16.20.1 第 27 条）；只停用这次启用了它的项目里的，别处还没有这份 Skill
    const on = new Set(req.projects.filter((p) => p.enabled).map((p) => p.project_id));
    for (const l of await placeRules(tx, written))
      if (on.has(l.projectId))
        await updateRow(tx, ctx, sharedLessons, l.id, { status: 'disabled' });
    if (published || (any && s.status === 'draft'))
      s = await updateRow(tx, ctx, skills, s.id, {
        ...(s.status === 'draft' ? { status: 'active' } : {}),
        publishedAt: sql`now()`,
      });
    return detail(tx, ctx, userId, s);
  });
}

/** 启用到项目: a workspace Skill on or off for one project, optionally pinned to a version. */
/** A Skill of the workspace said by name, and whether it applies in this project now. */
export async function skillNamed(tx: Tx, projectId: string, said: string) {
  if (UUID.test(said)) await skillOf(tx, said);
  const all = await tx
    .select({
      id: skills.id,
      name: skills.name,
      defaultOn: skills.defaultOn,
      on: projectSkills.enabled,
    })
    .from(skills)
    .leftJoin(
      projectSkills,
      and(
        eq(projectSkills.skillId, skills.id),
        eq(projectSkills.projectId, projectId),
        isNull(projectSkills.deletedAt),
      ),
    )
    .where(
      and(
        isNull(skills.deletedAt),
        eq(skills.status, 'active'),
        or(isNull(skills.projectId), eq(skills.projectId, projectId)),
      ),
    )
    .orderBy(skills.name);
  const s = UUID.test(said)
    ? (all.find((x) => x.id === said) ?? { ...(await skillOf(tx, said)), on: null })
    : namedIn(all, said, 'skill.named');
  return { id: s.id, name: s.name, on: s.on ?? s.defaultOn };
}

/** Whether it may be turned on or off here. */
export async function projectSkillSettable(
  tx: Tx,
  projectId: string,
  skillId: string,
  req: SetProjectSkillRequest,
) {
  const s = await skillOf(tx, skillId);
  if (s.projectId) throw new ApiFailure(409, 'skill.project_owned');
  if (req.enabled && s.loadMode === 'always_on' && s.provenance !== 'official') {
    // only when it starts applying here; pinning another version of one already on does not
    const [on] = await tx
      .select({ id: projectSkills.id })
      .from(projectSkills)
      .where(
        and(
          eq(projectSkills.projectId, projectId),
          eq(projectSkills.skillId, s.id),
          eq(projectSkills.enabled, true),
          isNull(projectSkills.deletedAt),
        ),
      );
    if (!on) await needRecentScore(tx, [projectId]);
  }
  if (req.version_id) {
    const [v] = await tx
      .select({ id: skillVersions.id })
      .from(skillVersions)
      .where(and(eq(skillVersions.id, req.version_id), eq(skillVersions.skillId, s.id)));
    if (!v) throw new ApiFailure(404, 'skill.version_not_found');
  }
}

export const setProjectSkill = (
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  skillId: string,
  req: SetProjectSkillRequest,
) =>
  upsertProjectSkill(tx, ctx, projectId, skillId, {
    enabled: req.enabled,
    versionId: req.version_id ?? null,
  });

/** One Skill as the project has it, after it was turned on or off there. */
export function projectSkill(db: Db, userId: string, ws: string, projectId: string, id: string) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await project(tx, projectId);
    const entry = (await skillPool(tx, ctx, projectId)).find((e) => e.skill.id === id)!;
    return {
      ...skillView(entry.skill, entry.latest, true, (await usesOf(tx, ctx, [id]))(id)),
      applies: entry.layer !== null,
      pinned_version_id: entry.pinnedVersionId,
      version: versionView(entry.version),
    } satisfies ProjectSkillView;
  });
}
