// 设置 → 全局 AI → 按单选模型 (docs/06 §8 第 6 项, §2.13 engine_routes; 01 §10.5): which engine and
// model a project's tickets are fixed with, by repository and by whether the round is the first or a
// rework. Top to bottom, the first route that matches wins; none: the main model of 全局 AI. A route is
// saved only with a recent eval score of that engine and model in that project (M2f-2).
import { Type, type Static } from 'typebox';

const closed = { additionalProperties: false } as const;

/** any: every round; new: the first round of a ticket; rework: round 2 on (sent back and fixed again) */
export const ENGINE_ROUTE_CAUSES = ['any', 'new', 'rework'] as const;
export type EngineRouteCause = (typeof ENGINE_ROUTE_CAUSES)[number];

/** default: the engine's own; low and high are passed on as the engine's thinking level */
export const ENGINE_THINKING = ['default', 'low', 'high'] as const;
export type EngineThinking = (typeof ENGINE_THINKING)[number];

/** One eval run's result in one project (or everywhere): approved cases fixed of those that ran. */
export interface EngineScore {
  run_id: string;
  name: string;
  finished_at: string;
  fixed: number;
  of: number;
  avg_ms: number | null;
  /** null when no case had a price */
  cost_usd: number | null;
  /** older than the score days: shown, but does not let a route be saved */
  stale: boolean;
}

export interface EngineRouteView {
  id: string;
  rev: number;
  /** 1-based, the order routes are tried in */
  position: number;
  project: { id: string; name: string };
  /** null: every repository of the project */
  repo: { id: string; path: string } | null;
  cause: EngineRouteCause;
  engine: string;
  model: string;
  thinking: EngineThinking;
  /** the latest score of this engine and model in this project */
  score: EngineScore | null;
}

/** An eval run, as the 跑分 card lists it. */
export interface EngineRunView {
  id: string;
  name: string;
  engine: string | null;
  model: string | null;
  /** project names its cases came from */
  projects: string[];
  fixed: number;
  of: number;
  avg_ms: number | null;
  cost_usd: number | null;
  finished_at: string;
}

export interface EngineRouteList {
  can_edit: boolean;
  score_days: number;
  items: EngineRouteView[];
  /** what the tickets no route matches use */
  fallback: { engine: string | null; model: string | null; score: EngineScore | null };
  runs: EngineRunView[];
  /** the command that runs a batch of eval cases on the machine the executor is on */
  command: string;
}

export const SaveEngineRouteRequest = Type.Object(
  {
    /** 0 when adding */
    rev: Type.Integer({ minimum: 0 }),
    project_id: Type.String(),
    // null first: the validator would otherwise read it as ""
    repo_id: Type.Union([Type.Null(), Type.String()]),
    cause: Type.Enum(ENGINE_ROUTE_CAUSES),
    engine: Type.String({ minLength: 1, maxLength: 100 }),
    model: Type.String({ minLength: 1, maxLength: 200 }),
    thinking: Type.Enum(ENGINE_THINKING),
  },
  closed,
);
export type SaveEngineRouteRequest = Static<typeof SaveEngineRouteRequest>;

export const EngineScoreQuery = Type.Object(
  {
    project_id: Type.String(),
    engine: Type.String({ minLength: 1, maxLength: 100 }),
    model: Type.String({ minLength: 1, maxLength: 200 }),
  },
  closed,
);
export type EngineScoreQuery = Static<typeof EngineScoreQuery>;

/** The two scores the dialog puts side by side before saving. */
export interface EngineScoreCompare {
  score_days: number;
  /** what the project's tickets use now (the route that matches every ticket of it, else the main model) */
  current: { engine: string | null; model: string | null; score: EngineScore | null };
  chosen: EngineScore | null;
  /** the command that runs a batch of this project's cases with the chosen engine and model */
  command: string;
}

/**
 * What a round's AI steps carry when a route chose their model (frozen when the round starts): the
 * engine they must run on, the model, and which route it was, for the step log.
 */
export interface RoundRoute {
  no: number;
  project: string;
  repo: string | null;
  cause: EngineRouteCause;
}
