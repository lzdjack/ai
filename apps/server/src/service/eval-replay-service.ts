// Replaying frozen eval cases by hand (docs/06 §8 item 6, P10e): `pnpm eval:cases` reads the cases of
// one workspace through its own transaction (RLS: nothing of another workspace shows) and replays each
// as a new ticket of the eval's own workspace (AC6-7b2), as if the Bot saw it for the first time. No
// route, no page, no permission: choosing a route by results is M2 (02 M1 收尾).
import type {
  DeliveryRepoFacts,
  NodeSkills,
  RepoSettings,
  RoundLesson,
} from '@cloudcraft/core-protocol';
import { isAiTaskNode } from '@cloudcraft/core-protocol';
import { and, desc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { evalCases, flowInstances, projects, rounds } from '../db/schema/index.ts';
import { fixLessonsOf } from '../repo/lessons-repo.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { roundLessons } from './lesson-service.ts';
import { roundSkills } from './skill-service.ts';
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

/** What replaying a case as a ticket needs (AC6-7b2), read from the round it froze. */
export interface CaseReplay {
  /** the ticket as it was first written: no review, no answers, no notes */
  ticket: { title: string; body: string; repro_steps: string[]; priority: string };
  /** each repository the round ran on, where it was cloned from, and the settings it ran with */
  repos: { name: string; clone_url: string; ref: string; settings: Partial<RepoSettings> }[];
  /** the test environment the round's machine check opened; null: none */
  env_url: string | null;
  /** the Skills the round's AI steps got, by node key */
  skills: Record<string, NodeSkills>;
  /** what the team had written down that the round started with; what it looked up later is left out */
  lessons: ReplayLesson[];
}

export type ReplayLesson = Pick<RoundLesson, 'id' | 'text' | 'scope'>;

/** The Skills the project's AI steps would get now (an eval run with skills 'current'). */
export async function currentSkillsOf(tx: Tx, ctx: ActorCtx, projectId: string) {
  const workflow = await currentWorkflow(tx, ctx, projectId);
  return (await roundSkills(tx, ctx, projectId, workflow.graph)).byNode;
}

/**
 * A case replayed as a ticket of the eval's own workspace: the report as a first round reads it, the
 * repositories with the settings they ran with (never their credential), the round's test
 * environment and its Skills. The workflow, gates and model are the eval workspace's own.
 */
export function replayOf(c: FrozenCase): CaseReplay {
  if (!c.plan) throw new Error('the round this case froze has no plan any more');
  const repos = (c.plan.repos ?? []).map((spec) => ({
    name: spec.name,
    clone_url: spec.clone_url,
    ref: spec.ref,
    settings: Object.fromEntries(
      (
        [
          'build_command',
          'test_command',
          'typecheck_command',
          'verify_strategy',
          'dist_dir',
          'asset_url_patterns',
        ] as const
      ).flatMap((k) => (spec[k] === undefined ? [] : [[k, spec[k]]])),
    ) as Partial<RepoSettings>,
  }));
  const skills: Record<string, NodeSkills> = {};
  for (const n of c.plan.nodes)
    if (isAiTaskNode(n.node_kind) && (n.config as { skills?: NodeSkills } | undefined)?.skills)
      skills[n.key] = (n.config as { skills: NodeSkills }).skills;
  return {
    ticket: {
      title: c.ticket.title,
      body: c.ticket.body,
      repro_steps: c.ticket.repro_steps ?? [],
      priority: c.ticket.priority,
    },
    repos,
    env_url:
      c.plan.nodes
        .map((n) => (n.config as { env_url?: string } | undefined)?.env_url)
        .find(Boolean) ?? null,
    skills,
    lessons: (
      c.plan.nodes
        .map((n) => (n.config as { lessons?: RoundLesson[] } | undefined)?.lessons)
        .find(Boolean) ?? []
    )
      .filter((l) => l.via === 'start')
      .map(({ id, text, scope }) => ({ id, text, scope })),
  };
}

/**
 * What a replay with the lessons on has (06 §16.20.1 第 16b 条): those its round starts with, and the rest of
 * the project's and the team's, which it finds only by looking. 'frozen': as the round started, and what was
 * in force when the case was frozen; 'current': as a round would start now. What was learnt from the case's own
 * ticket stays out: it would give the answer away.
 */
export async function replayLessons(
  tx: Tx,
  c: FrozenCase,
  use: 'frozen' | 'current',
): Promise<{ start: ReplayLesson[]; more: ReplayLesson[] }> {
  const now = await fixLessonsOf(tx, c.project_id);
  const own = new Set(
    now
      .filter((l) => l.sourceTicketId === c.ticket_id || l.ticketIds.includes(c.ticket_id))
      .map((l) => l.id),
  );
  const all = now.filter(
    (l) =>
      !own.has(l.id) &&
      (use === 'current' || (l.decidedAt ?? l.createdAt) <= new Date(c.frozen_at)),
  );
  const { ticket, lessons } = replayOf(c);
  const start = (use === 'frozen' ? lessons : await roundLessons(tx, c.project_id, ticket)).filter(
    (l) => !own.has(l.id),
  );
  return {
    start,
    more: all
      .filter((l) => !start.some((x) => x.id === l.id))
      .map((l) => ({ id: l.id, text: l.text, scope: l.projectId ? 'project' : 'team' })),
  };
}
