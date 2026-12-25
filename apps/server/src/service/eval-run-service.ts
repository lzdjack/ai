// Eval runs and their scores (docs/06 §8 第 6 项, M2f-1): a replay batch under one configuration keeps
// one row per case; comparing batches sums those rows in SQL, by the same rules as the replay report
// (tools/eval/cases-lib.ts tally): passes with hidden tests, passes without, and rejected cases apart.
import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { EVAL_STAGES, evalCases, evalResults, evalRuns, projects } from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';

export type EvalStage = (typeof EVAL_STAGES)[number];

export interface EvalRunConfig {
  engine: string;
  model: string | null;
  api: string | null;
  thinking: string | null;
  /** 'frozen': the Skills the case's round had; 'current': the project's Skills now */
  skills: 'frozen' | 'current';
  /** 'off': a round starts with none of what the team had written down, and cannot look it up (06 §16.20.1 第 16b 条) */
  lessons: 'on' | 'off';
}

export interface EvalCaseScore {
  case_id: string;
  stage: EvalStage;
  reason: string | null;
  ms: number;
  usage: { requests: number; input: number; output: number; cacheRead: number } | null;
  cost_usd: number | null;
  /** how often the machine check turned the delivery down, and the AI looked up what was written down; null: no round */
  rejections: number | null;
  recalls: number | null;
  bot_files: string[];
  notes: string[];
}

export async function startEvalRun(
  tx: Tx,
  ctx: ActorCtx,
  o: { name: string; config: EvalRunConfig; selection: Record<string, unknown> },
) {
  const row = await insertRow(tx, ctx, evalRuns, {
    name: o.name,
    config: o.config,
    selection: o.selection,
  });
  return row.id;
}

/** A case's score, written once (a case runs once per batch). */
export async function recordEvalResult(tx: Tx, ctx: ActorCtx, runId: string, s: EvalCaseScore) {
  const [c] = await tx
    .select({ projectId: evalCases.projectId })
    .from(evalCases)
    .where(eq(evalCases.id, s.case_id));
  if (!c) throw new Error(`no eval case ${s.case_id}`);
  await tx.insert(evalResults).values({
    workspaceId: ctx.workspaceId,
    projectId: c.projectId,
    runId,
    caseId: s.case_id,
    stage: s.stage,
    reason: s.reason,
    ms: s.ms,
    requests: s.usage?.requests ?? null,
    inputTokens: s.usage?.input ?? null,
    outputTokens: s.usage?.output ?? null,
    cacheReadTokens: s.usage?.cacheRead ?? null,
    costUsd: s.cost_usd,
    rejections: s.rejections,
    recalls: s.recalls,
    botFiles: s.bot_files,
    notes: s.notes,
  });
}

export async function finishEvalRun(
  tx: Tx,
  ctx: ActorCtx,
  id: string,
  status: 'done' | 'stopped' | 'failed',
) {
  await updateRow(tx, ctx, evalRuns, id, { status, finishedAt: sql`now()` });
}

export interface EvalRunRow {
  id: string;
  name: string;
  config: EvalRunConfig;
  status: string;
  created_at: string;
  cases: number;
}

/**
 * Runs of the workspace, newest first. `refs` picks some: an id prefix, or a name (its newest run).
 */
export async function findEvalRuns(
  tx: Tx,
  o: { refs?: string[]; limit?: number } = {},
): Promise<EvalRunRow[]> {
  // spelled out: in a one-table select the columns lose their table name, and run_id = id would
  // compare inside eval_results
  const n = sql<number>`(select count(*)::int from eval_results r where r.run_id = eval_runs.id)`;
  const rows = await tx
    .select({ r: evalRuns, cases: n })
    .from(evalRuns)
    .where(
      o.refs?.length
        ? or(
            ...o.refs.map((p) => sql`${evalRuns.id}::text like ${`${p.toLowerCase()}%`}`),
            inArray(evalRuns.name, o.refs),
          )
        : undefined,
    )
    .orderBy(desc(evalRuns.createdAt))
    .limit(o.limit ?? 50);
  const all = rows.map(({ r, cases }) => ({
    id: r.id,
    name: r.name,
    config: r.config as EvalRunConfig,
    status: r.status,
    created_at: r.createdAt.toISOString(),
    cases,
  }));
  if (!o.refs?.length) return all;
  // each ref once, in the order given: an id prefix, else the newest run of that name
  return o.refs.flatMap((p) => {
    const hit = all.find((r) => r.id.startsWith(p.toLowerCase())) ?? all.find((r) => r.name === p);
    return hit ? [hit] : [];
  });
}

export interface EvalScore {
  run_id: string;
  cases: number;
  /** could not run (plan gone, base commit gone): not a failure, not counted */
  skipped: number;
  /** approved cases with hidden tests: platform check and hidden tests both passed */
  verified: { fixed: number; of: number };
  /** approved cases without hidden tests: the platform check alone */
  platform_only: { passed: number; of: number };
  /** rejected cases: the platform check only, for reference; by the cause they were sent back for */
  rejected: {
    passed: number;
    of: number;
    by_cause: Record<string, { passed: number; of: number }>;
  };
  avg_ms: number | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  /** null when no case had a round */
  rejections: number | null;
  recalls: number | null;
  /** null when no case had a price */
  cost_usd: number | null;
  /** cases with a price */
  priced: number;
}

/** Scores of some runs, summed in SQL; one row per run, in the order asked. */
export async function scoreEvalRuns(tx: Tx, runIds: string[]): Promise<EvalScore[]> {
  if (!runIds.length) return [];
  const ran = sql`${evalResults.stage} not in ('no_plan', 'no_base')`;
  const passed = sql`${evalResults.stage} in ('done', 'hidden', 'unchecked')`;
  const tested = sql`jsonb_array_length(coalesce(${evalCases.repro}->'tests', '[]'::jsonb)) > 0`;
  const approved = sql`${evalCases.label} = 'approved'`;
  const rejected = sql`${evalCases.label} = 'rejected'`;
  const count = (cond: ReturnType<typeof sql>) =>
    sql<number>`(count(*) filter (where ${cond}))::int`;
  const rows = await tx
    .select({
      run_id: evalResults.runId,
      cases: sql<number>`count(*)::int`,
      skipped: count(sql`not (${ran})`),
      verified_of: count(sql`${ran} and ${approved} and ${tested}`),
      verified_fixed: count(
        sql`${ran} and ${approved} and ${tested} and ${evalResults.stage} = 'done'`,
      ),
      platform_of: count(sql`${ran} and ${approved} and not (${tested})`),
      platform_passed: count(sql`${ran} and ${approved} and not (${tested}) and ${passed}`),
      rejected_of: count(sql`${ran} and ${rejected}`),
      rejected_passed: count(sql`${ran} and ${rejected} and ${passed}`),
      avg_ms: sql<number | null>`(avg(${evalResults.ms}) filter (where ${ran}))::float8`,
      input_tokens: sql<number>`coalesce(sum(${evalResults.inputTokens}), 0)::int`,
      output_tokens: sql<number>`coalesce(sum(${evalResults.outputTokens}), 0)::int`,
      cache_read_tokens: sql<number>`coalesce(sum(${evalResults.cacheReadTokens}), 0)::int`,
      rejections: sql<number | null>`sum(${evalResults.rejections})::int`,
      recalls: sql<number | null>`sum(${evalResults.recalls})::int`,
      cost_usd: sql<number | null>`sum(${evalResults.costUsd})::float8`,
      priced: count(sql`${evalResults.costUsd} is not null`),
    })
    .from(evalResults)
    .innerJoin(evalCases, eq(evalCases.id, evalResults.caseId))
    .where(inArray(evalResults.runId, runIds))
    .groupBy(evalResults.runId);
  const causes = await tx
    .select({
      run_id: evalResults.runId,
      cause: sql<string>`coalesce(${evalCases.rejectCause}, 'unknown')`,
      of: sql<number>`count(*)::int`,
      passed: count(passed),
    })
    .from(evalResults)
    .innerJoin(evalCases, eq(evalCases.id, evalResults.caseId))
    .where(and(inArray(evalResults.runId, runIds), rejected, ran))
    .groupBy(evalResults.runId, evalCases.rejectCause);
  return runIds.flatMap((id) => {
    const r = rows.find((x) => x.run_id === id);
    if (!r) return [];
    const by_cause = Object.fromEntries(
      causes.filter((x) => x.run_id === id).map((x) => [x.cause, { passed: x.passed, of: x.of }]),
    );
    return [
      {
        run_id: id,
        cases: r.cases,
        skipped: r.skipped,
        verified: { fixed: r.verified_fixed, of: r.verified_of },
        platform_only: { passed: r.platform_passed, of: r.platform_of },
        rejected: { passed: r.rejected_passed, of: r.rejected_of, by_cause },
        avg_ms: r.avg_ms,
        input_tokens: r.input_tokens,
        output_tokens: r.output_tokens,
        cache_read_tokens: r.cache_read_tokens,
        rejections: r.rejections,
        recalls: r.recalls,
        cost_usd: r.priced ? r.cost_usd : null,
        priced: r.priced,
      },
    ];
  });
}

export interface EvalCaseRow {
  case_id: string;
  label: string;
  reject_cause: string | null;
  ticket: string;
  /** by run id; a run that did not have the case has none */
  by_run: Record<string, { stage: EvalStage; ms: number; cost_usd: number | null }>;
}

/** Each case of some runs side by side, to see where they differ. */
export async function evalCasesOfRuns(tx: Tx, runIds: string[]): Promise<EvalCaseRow[]> {
  if (!runIds.length) return [];
  const rows = await tx
    .select({
      run_id: evalResults.runId,
      case_id: evalResults.caseId,
      stage: sql<EvalStage>`${evalResults.stage}`,
      ms: evalResults.ms,
      cost_usd: evalResults.costUsd,
      label: evalCases.label,
      reject_cause: evalCases.rejectCause,
      ticket: sql<string>`coalesce(${evalCases.ticketSnapshot}->>'external_key', ${evalCases.ticketSnapshot}->>'title')`,
    })
    .from(evalResults)
    .innerJoin(evalCases, eq(evalCases.id, evalResults.caseId))
    .where(inArray(evalResults.runId, runIds))
    .orderBy(evalCases.createdAt);
  const out = new Map<string, EvalCaseRow>();
  for (const r of rows) {
    const row = out.get(r.case_id) ?? {
      case_id: r.case_id,
      label: r.label,
      reject_cause: r.reject_cause,
      ticket: r.ticket,
      by_run: {},
    };
    row.by_run[r.run_id] = { stage: r.stage, ms: r.ms, cost_usd: r.cost_usd };
    out.set(r.case_id, row);
  }
  return [...out.values()];
}

export interface EvalRunBrief {
  id: string;
  name: string;
  model: string | null;
  /** names of the projects the scored cases came from */
  projects: string[];
  /** approved cases fixed (hidden tests passed, or the platform check where there are none) */
  fixed: number;
  /** approved cases that ran */
  of: number;
  avg_ms: number | null;
  cost_usd: number | null;
  finished_at: Date;
}

/**
 * Finished runs with their score, newest first (按单选模型, M2f-2): optionally only one model, and
 * only the cases of one project, which is what a route is judged by. Runs without the lessons are left
 * out: they tell what the lessons are worth, not how good a model is.
 */
export async function latestEvalScores(
  tx: Tx,
  o: { model?: string; projectId?: string; limit: number },
): Promise<EvalRunBrief[]> {
  const ran = sql`${evalResults.stage} not in ('no_plan', 'no_base')`;
  const tested = sql`jsonb_array_length(coalesce(${evalCases.repro}->'tests', '[]'::jsonb)) > 0`;
  const approved = sql`${evalCases.label} = 'approved'`;
  const fixed = sql`(case when ${tested} then ${evalResults.stage} = 'done'
    else ${evalResults.stage} in ('done', 'hidden', 'unchecked') end)`;
  const rows = await tx
    .select({
      id: evalRuns.id,
      name: evalRuns.name,
      config: evalRuns.config,
      finished_at: evalRuns.finishedAt,
      projects: sql<string[]>`array_agg(distinct ${projects.name})`,
      of: sql<number>`(count(*) filter (where ${ran} and ${approved}))::int`,
      fixed: sql<number>`(count(*) filter (where ${ran} and ${approved} and ${fixed}))::int`,
      avg_ms: sql<number | null>`(avg(${evalResults.ms}) filter (where ${ran}))::float8`,
      cost_usd: sql<number | null>`sum(${evalResults.costUsd})::float8`,
    })
    .from(evalRuns)
    .innerJoin(evalResults, eq(evalResults.runId, evalRuns.id))
    .innerJoin(evalCases, eq(evalCases.id, evalResults.caseId))
    .innerJoin(projects, eq(projects.id, evalResults.projectId))
    .where(
      and(
        eq(evalRuns.status, 'done'),
        isNotNull(evalRuns.finishedAt),
        sql`${evalRuns.config}->>'lessons' = 'on'`,
        o.model ? sql`${evalRuns.config}->>'model' = ${o.model}` : undefined,
        o.projectId ? eq(evalResults.projectId, o.projectId) : undefined,
      ),
    )
    .groupBy(evalRuns.id)
    .orderBy(desc(evalRuns.finishedAt))
    .limit(o.limit);
  return rows.map((r) => {
    const c = r.config as Partial<EvalRunConfig>;
    return {
      id: r.id,
      name: r.name,
      model: c.model ?? null,
      projects: r.projects,
      fixed: r.fixed,
      of: r.of,
      avg_ms: r.avg_ms === null ? null : Math.round(r.avg_ms),
      cost_usd: r.cost_usd,
      finished_at: r.finished_at!,
    };
  });
}
