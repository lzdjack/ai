// Replaying frozen eval cases by hand (docs/06 §8 item 6, P10e): `pnpm eval:cases` reads the cases of
// one workspace through its own transaction (RLS: nothing of another workspace shows) and replays each
// on the plan its round ran, as if the Bot saw the ticket for the first time. No route, no page, no
// permission: the full replayer and choosing a route by results are M2 (02 M1 收尾).
import type { DeliveryRepoFacts, NodeSkills, RepoSpec } from '@cloudcraft/core-protocol';
import { and, desc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { evalCases, flowInstances, projects, rounds } from '../db/schema/index.ts';
import type { Plan, PlanNode } from '../orchestrator/advance.ts';
import { roundSkills } from './skill-service.ts';
import { reportOf } from './ticket-service.ts';
import { currentWorkflow } from './workflow-service.ts';

export interface FrozenTicket {
  title: string;
  body: string;
  repro_steps: string[];
  priority: string;
  external_key: string | null;
  source_snapshot: unknown;
}

/** One eval case with what a replay needs: the plan its round ran (null when that flow is gone). */
export interface FrozenCase {
  id: string;
  project: string;
  project_id: string;
  ticket_id: string;
  round_no: number;
  label: 'approved' | 'rejected';
  reject_cause: string | null;
  ticket: FrozenTicket;
  repos: DeliveryRepoFacts[];
  repro: {
    tests: string[];
    browser: boolean;
    /** the round's acceptance check (06 §16.12): its tests (repo/path) on the blind task's commits */
    acceptance?: { heads: Record<string, string>; tests: string[] } | null;
    verdict: unknown;
  };
  /** the reviewer's words of a negative sample: for people reading the report, never for the Bot */
  review: { comment?: string; category?: string | null } | null;
  risk_level: string | null;
  model: string | null;
  frozen_at: string;
  plan: Plan | null;
}

export interface CaseFilter {
  /** id prefixes; any of them */
  ids?: string[];
  /** project name or slug */
  project?: string;
  label?: 'approved' | 'rejected';
  limit?: number;
}

/** Eval cases of the transaction's workspace, newest first. */
export async function readEvalCases(tx: Tx, f: CaseFilter = {}): Promise<FrozenCase[]> {
  const where: SQL[] = [];
  if (f.ids?.length)
    where.push(or(...f.ids.map((p) => sql`${evalCases.id}::text like ${`${p}%`}`))!);
  if (f.project) where.push(or(eq(projects.name, f.project), eq(projects.slug, f.project))!);
  if (f.label) where.push(eq(evalCases.label, f.label));
  const rows = await tx
    .select({ c: evalCases, project: projects.name, plan: flowInstances.plan })
    .from(evalCases)
    .innerJoin(projects, eq(projects.id, evalCases.projectId))
    .innerJoin(rounds, eq(rounds.id, evalCases.roundId))
    .leftJoin(flowInstances, eq(flowInstances.id, rounds.flowInstanceId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(evalCases.createdAt))
    .limit(f.limit ?? 200);
  return rows.map(({ c, project, plan }) => ({
    id: c.id,
    project,
    project_id: c.projectId,
    ticket_id: c.ticketId,
    round_no: c.roundNo,
    label: c.label as FrozenCase['label'],
    reject_cause: c.rejectCause,
    ticket: c.ticketSnapshot as FrozenTicket,
    repos: c.repos as DeliveryRepoFacts[],
    repro: c.repro as FrozenCase['repro'],
    review: c.review as FrozenCase['review'],
    risk_level: c.riskLevel,
    model: c.model,
    frozen_at: c.createdAt.toISOString(),
    plan: (plan as Plan | null) ?? null,
  }));
}

export interface ReplayTarget {
  /** where each repository of the plan is cloned from in the replay, by repository name */
  repo: (spec: RepoSpec) => Pick<RepoSpec, 'clone_url' | 'ref'>;
  /** the fix branch the replay pushes (in the replay's own repositories only) */
  branch: string;
  /** the test environment for a browser repro; null: none reachable */
  envUrl: string | null;
  /** extra settings of every AI step (the drill engine's patches) */
  engine?: Record<string, unknown>;
  /** the Skills of each AI step by node key, in place of the frozen ones (a step not named has none) */
  skills?: Record<string, NodeSkills>;
}

/** The Skills the project's AI steps would get now (an eval run with skills 'current'). */
export async function currentSkillsOf(tx: Tx, ctx: ActorCtx, projectId: string) {
  const workflow = await currentWorkflow(tx, ctx, projectId);
  return (await roundSkills(tx, ctx, projectId, workflow.graph)).byNode;
}

const RUNS = new Set(['host_prepare', 'ai_agent', 'deterministic_verify']);

const omit = <T extends object>(o: T, ...keys: string[]) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k))) as T;

/**
 * The plan of a replay: the frozen round's preparing, AI and machine-check steps on the replay's own
 * repositories, ending at a person. The material is the report alone, as a first round reads it:
 * no review, no answers, no notes. No automatic retries (they would pay twice), no delivery steps.
 * The machine check always stops the replay, also where the template only reminds (06 §5.7): a score
 * counts what held, and nobody reviews a replay.
 */
export function replayPlanOf(c: FrozenCase, t: ReplayTarget): Plan {
  if (!c.plan) throw new Error('the round this case froze has no plan any more');
  const repos = (c.plan.repos ?? []).map((spec) => ({
    ...omit(spec, 'credential_ref'),
    ...t.repo(spec),
  }));
  const end = c.plan.nodes.findIndex((n) => n.kind === 'human');
  const exec = (end < 0 ? c.plan.nodes : c.plan.nodes.slice(0, end)).filter(
    (n) => n.kind === 'auto' && RUNS.has(n.node_kind ?? ''),
  );
  const material = {
    title: c.ticket.title,
    body: reportOf({ body: c.ticket.body, reproSteps: c.ticket.repro_steps ?? [] }),
  };
  const nodes = exec.map((n): PlanNode => {
    // a step skipped by its condition stays skipped; one kept from an earlier round runs now
    const skip = n.skip?.status === 'skipped' ? { skip: n.skip } : {};
    const base = { key: n.key, kind: n.kind, node_kind: n.node_kind, title: n.title, ...skip };
    const cfg = n.config ?? {};
    switch (n.node_kind) {
      case 'host_prepare':
        return { ...base, config: { branch: t.branch, fresh: true } };
      case 'ai_agent': {
        // the batch's own engine and model, not what a route chose for the round back then (M2f-2)
        const rest = omit(
          cfg,
          'material',
          'ratchet',
          'engine_id',
          'model',
          'route',
          'engine',
          ...(t.skills ? ['skills'] : []),
        );
        const skills = t.skills?.[n.key];
        return {
          ...base,
          config: {
            ...rest,
            ...(skills ? { skills } : {}),
            branch: t.branch,
            material,
            ...(t.engine ? { engine: t.engine } : {}),
          },
        };
      }
      default: {
        const rest = omit(cfg, 'env_url', 'prev_heads', 'ratchet', 'gate');
        return { ...base, config: { ...rest, ...(t.envUrl ? { env_url: t.envUrl } : {}) } };
      }
    }
  });
  return {
    plan_schema_version: c.plan.plan_schema_version,
    repos,
    nodes: [...nodes, { key: c.plan.nodes[end]?.key ?? 'review', kind: 'human' }],
  };
}
