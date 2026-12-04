// 设置 → 全局 AI → 按单选模型 (docs/06 §8 第 6 项, §2.13 engine_routes; M2f-2): which engine and model
// a project's tickets are fixed with. Routes are tried by position and the first that matches a round
// wins; none: the main model. Saving one needs a recent eval score of its engine and model in its
// project; a round freezes the route it took when it starts, so a change applies from the next round.
import {
  type EngineRouteCause,
  type EngineRouteList,
  type EngineRouteView,
  type EngineScore,
  type EngineScoreCompare,
  type EngineScoreQuery,
  type EngineThinking,
  type RoundRoute,
  type RunnerHost,
  type SaveEngineRouteRequest,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import {
  engineRoutes,
  evalCases,
  projects,
  repoTargets,
  repos,
  workspaces,
} from '../db/schema/index.ts';
import { insertRow, RevConflictError, updateRow } from '../db/write.ts';
import { listRunnerRows } from '../repo/runner-repo.ts';
import { canEdit, infoOf, mainModel, need, scoreDays } from './ai-settings-service.ts';
import { ApiFailure } from './errors.ts';
import { latestEvalScores, type EvalRunBrief } from './eval-run-service.ts';
import { inWorkspace } from './iam-service.ts';
import type { ModelProxy } from './model-proxy.ts';

const RUNS_SHOWN = 8;
const DAY_MS = 86_400_000;

const scoreOf = (r: EvalRunBrief | undefined, days: number): EngineScore | null =>
  r
    ? {
        run_id: r.id,
        name: r.name,
        finished_at: r.finished_at.toISOString(),
        fixed: r.fixed,
        of: r.of,
        avg_ms: r.avg_ms,
        cost_usd: r.cost_usd,
        stale: Date.now() - r.finished_at.getTime() > days * DAY_MS,
      }
    : null;

/** The latest score of an engine and model in one project (or of a model anywhere). */
async function latest(
  tx: Tx,
  o: { engine?: string; model: string | null; projectId?: string },
  days: number,
): Promise<EngineScore | null> {
  if (!o.model) return null;
  const [r] = await latestEvalScores(tx, {
    model: o.model,
    ...(o.engine ? { engine: o.engine } : {}),
    ...(o.projectId ? { projectId: o.projectId } : {}),
    limit: 1,
  });
  return scoreOf(r, days);
}

/** Engines that executors online now reported, by id. */
async function onlineEngines(tx: Tx): Promise<Set<string>> {
  const rows = await listRunnerRows(tx);
  return new Set(
    rows
      .filter((x) => x.online && x.status === 'online' && x.runner_roles.includes('bot'))
      .flatMap((x) => {
        const e = (x.host as RunnerHost | null)?.engine;
        return e ? [e.id] : [];
      }),
  );
}

async function routeRows(tx: Tx) {
  return tx
    .select({ r: engineRoutes, project: projects.name, repo: repos.path })
    .from(engineRoutes)
    .innerJoin(projects, eq(projects.id, engineRoutes.projectId))
    .leftJoin(repos, eq(repos.id, engineRoutes.repoId))
    .where(isNull(engineRoutes.deletedAt))
    .orderBy(asc(engineRoutes.position), asc(engineRoutes.createdAt));
}

/** The command that runs a batch of a project's cases with an engine and model (no --yes: it costs). */
function evalCommand(space: string, o: { project?: string; model?: string | null } = {}) {
  const q = (v: string) => (/^[\w./:@-]+$/.test(v) ? v : `'${v.replaceAll("'", "'\\''")}'`);
  return [
    'pnpm eval:cases',
    `--space ${q(space)}`,
    ...(o.project ? [`--project ${q(o.project)}`] : []),
    ...(o.model ? [`--model ${q(o.model)}`] : []),
    '--skills current',
  ].join(' ');
}

const spaceSlug = async (tx: Tx, ws: string) =>
  (await tx.select({ slug: workspaces.slug }).from(workspaces).where(eq(workspaces.id, ws)))[0]
    ?.slug ?? ws;

export function listEngineRoutes(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
): Promise<EngineRouteList> {
  return infoOf(proxy).then((info) =>
    inWorkspace(db, userId, ws, async (tx) => {
      const days = await scoreDays(tx);
      const items: EngineRouteView[] = [];
      for (const [i, { r, project, repo }] of (await routeRows(tx)).entries())
        items.push({
          id: r.id,
          rev: r.rev,
          position: i + 1,
          project: { id: r.projectId, name: project },
          repo: r.repoId ? { id: r.repoId, path: repo ?? '' } : null,
          cause: r.cause as EngineRouteCause,
          engine: r.engine,
          model: r.model,
          thinking: r.thinking as EngineThinking,
          score: await latest(
            tx,
            { engine: r.engine, model: r.model, projectId: r.projectId },
            days,
          ),
        });
      const model = await mainModel(tx, info);
      const runs = await latestEvalScores(tx, { limit: RUNS_SHOWN });
      return {
        can_edit: await canEdit(tx, userId),
        score_days: days,
        items,
        fallback: { engine: null, model, score: await latest(tx, { model }, days) },
        command: evalCommand(await spaceSlug(tx, ws)),
        runs: runs.map((x) => ({
          id: x.id,
          name: x.name,
          engine: x.engine,
          model: x.model,
          projects: x.projects,
          fixed: x.fixed,
          of: x.of,
          avg_ms: x.avg_ms,
          cost_usd: x.cost_usd,
          finished_at: x.finished_at.toISOString(),
        })),
      };
    }),
  );
}

/** The dialog's two scores: what the project uses now and the engine and model chosen. */
export function compareEngineScores(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
  q: EngineScoreQuery,
): Promise<EngineScoreCompare> {
  return infoOf(proxy).then((info) =>
    inWorkspace(db, userId, ws, async (tx) => {
      const p = await projectOf(tx, q.project_id);
      const days = await scoreDays(tx);
      // a route that takes every ticket of the project is what it uses now
      const all = (await routeRows(tx)).find(
        (x) => x.r.projectId === p.id && !x.r.repoId && x.r.cause === 'any',
      );
      const current = all
        ? { engine: all.r.engine, model: all.r.model }
        : { engine: null, model: await mainModel(tx, info) };
      return {
        score_days: days,
        current: {
          ...current,
          score: await latest(
            tx,
            {
              ...(current.engine ? { engine: current.engine } : {}),
              model: current.model,
              projectId: p.id,
            },
            days,
          ),
        },
        chosen: await latest(tx, { engine: q.engine, model: q.model, projectId: p.id }, days),
        command: evalCommand(await spaceSlug(tx, ws), { project: p.slug, model: q.model }),
      };
    }),
  );
}

async function projectOf(tx: Tx, id: string) {
  const [p] = await tx
    .select({ id: projects.id, name: projects.name, slug: projects.slug })
    .from(projects)
    .where(and(eq(projects.id, id), isNull(projects.deletedAt)));
  if (!p) throw new ApiFailure(404, 'project.not_found');
  return p;
}

/** Everything a route must satisfy before it is saved; returns the run that lets it. */
async function checked(tx: Tx, req: SaveEngineRouteRequest): Promise<string> {
  await projectOf(tx, req.project_id);
  if (req.repo_id) {
    const [t] = await tx
      .select({ id: repoTargets.id })
      .from(repoTargets)
      .where(
        and(
          eq(repoTargets.projectId, req.project_id),
          eq(repoTargets.repoId, req.repo_id),
          isNull(repoTargets.deletedAt),
        ),
      );
    if (!t) throw new ApiFailure(404, 'engine_route.repo_not_in_project');
  }
  if (!(await onlineEngines(tx)).has(req.engine))
    throw new ApiFailure(409, 'engine_route.engine_offline', { engine: req.engine });
  const days = await scoreDays(tx);
  const s = await latest(
    tx,
    { engine: req.engine, model: req.model, projectId: req.project_id },
    days,
  );
  if (!s || s.stale) throw new ApiFailure(409, 'engine_route.no_score', { days });
  return s.run_id;
}

const values = (req: SaveEngineRouteRequest, basisRunId: string) => ({
  projectId: req.project_id,
  repoId: req.repo_id,
  cause: req.cause,
  engine: req.engine.trim(),
  model: req.model.trim(),
  thinking: req.thinking,
  basisRunId,
});

export function createEngineRoute(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
  req: SaveEngineRouteRequest,
): Promise<EngineRouteList> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    const basis = await checked(tx, req);
    const [m] = await tx
      .select({ n: sql<number>`coalesce(max(${engineRoutes.position}), 0)::int` })
      .from(engineRoutes)
      .where(isNull(engineRoutes.deletedAt));
    await insertRow(tx, ctx, engineRoutes, { ...values(req, basis), position: (m?.n ?? 0) + 1 });
  }).then(() => listEngineRoutes(db, proxy, userId, ws));
}

async function locked(tx: Tx, id: string, rev: number) {
  const [r] = await tx.select().from(engineRoutes).where(eq(engineRoutes.id, id)).for('update');
  if (!r || r.deletedAt) throw new ApiFailure(404, 'engine_route.not_found');
  if (r.rev !== rev) throw new RevConflictError(r.rev);
  return r;
}

export function updateEngineRoute(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
  id: string,
  req: SaveEngineRouteRequest,
): Promise<EngineRouteList> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    await locked(tx, id, req.rev);
    const basis = await checked(tx, req);
    await updateRow(tx, ctx, engineRoutes, id, values(req, basis), { expectedRev: req.rev });
  }).then(() => listEngineRoutes(db, proxy, userId, ws));
}

export function deleteEngineRoute(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
  id: string,
  rev: number,
): Promise<EngineRouteList> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    await locked(tx, id, rev);
    // not one of the kinds the recycle list brings back: a route back from there would skip the score
    await updateRow(tx, ctx, engineRoutes, id, { deletedAt: sql`now()` } as never, {
      expectedRev: rev,
      action: 'soft_delete',
      revertMode: 'non_revertible',
    });
  }).then(() => listEngineRoutes(db, proxy, userId, ws));
}

/**
 * What a round's AI steps carry from the route that matches it (frozen when the round starts): the
 * engine they must run on, the model, the engine's thinking level and which route it was. Empty when
 * no route matches: the main model, on whichever engine the executor runs.
 */
export async function routeStepConfig(
  tx: Tx,
  o: { projectId: string; repoIds: string[]; roundNo: number },
): Promise<Record<string, unknown>> {
  const cause: EngineRouteCause = o.roundNo > 1 ? 'rework' : 'new';
  const rows = await routeRows(tx);
  const i = rows.findIndex(
    ({ r }) =>
      r.projectId === o.projectId &&
      (!r.repoId || o.repoIds.includes(r.repoId)) &&
      (r.cause === 'any' || r.cause === cause),
  );
  if (i < 0) return {};
  const { r, project, repo } = rows[i]!;
  const route: RoundRoute = {
    no: i + 1,
    project,
    repo: r.repoId ? (repo ?? null) : null,
    cause: r.cause as EngineRouteCause,
  };
  return {
    engine_id: r.engine,
    model: r.model,
    ...(r.thinking === 'default' ? {} : { engine: { thinking: r.thinking } }),
    route,
  };
}

/**
 * Making a Skill always on in some projects needs a recent eval run of each (06 §5.9 「升为常驻规则前，
 * 评测集成绩不能下降」); null projects: the workspace's default, which needs one anywhere. A project
 * with no eval case yet has nothing to score against, and is not held up.
 */
export async function needRecentScore(tx: Tx, projectIds: string[] | null): Promise<void> {
  const days = await scoreDays(tx);
  const since = new Date(Date.now() - days * DAY_MS);
  const recent = async (projectId?: string) => {
    const [c] = await tx
      .select({ id: evalCases.id })
      .from(evalCases)
      .where(
        and(
          isNull(evalCases.deletedAt),
          projectId ? eq(evalCases.projectId, projectId) : undefined,
        ),
      )
      .limit(1);
    if (!c) return true;
    return (await latestEvalScores(tx, { ...(projectId ? { projectId } : {}), limit: 1 })).some(
      (r) => r.finished_at >= since,
    );
  };
  const missing: string[] = [];
  if (projectIds === null) {
    if (!(await recent())) missing.push('');
  } else for (const p of projectIds) if (!(await recent(p))) missing.push(p);
  if (!missing.length) return;
  const names = missing.filter(Boolean).length
    ? (
        await tx
          .select({ name: projects.name })
          .from(projects)
          .where(inArray(projects.id, missing.filter(Boolean)))
      ).map((x) => x.name)
    : [];
  throw new ApiFailure(409, 'skill.needs_score', { days, projects: names.join(', ') });
}
