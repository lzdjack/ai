// The task doing a round's AI step (06 §16.2 D6), or resolving a trial merge's conflict (§6.5), played
// in scenario tests in place of a model: the task pushes through the Git proxy (a git_pushes row) and
// asks for the checks (requestCheck).
import crypto from 'node:crypto';
import {
  isAiTaskNode,
  type AiClaim,
  type DiagnosisCategory,
  type TaskPageRepro,
} from '@cloudcraft/core-protocol';
import type pg from 'pg';
import { withWorkspaceTx, type Db } from '../src/db/client.ts';
import type { Plan } from '../src/orchestrator/advance.ts';
import {
  requestCheck,
  submitAcceptance,
  type AcceptanceSubmission,
} from '../src/service/ai-node-service.ts';

/** What the AI colleague's task did for a round's AI step. */
export interface TaskPlay {
  /**
   * What the task of the step that writes the acceptance tests handed in, when the ticket had none yet
   * (06 §16.12 第 2 步): its test files, pushed to its own branch; by default it could not write one.
   */
  acceptance?: AcceptanceSubmission;
  delivery?: Record<string, unknown>;
  /** the explanation, each sentence with the checks it cites; by default one sentence citing the repro */
  claims?: AiClaim[];
  changes?: { repo: string; head_sha: string; [k: string]: unknown }[];
  touched_tests?: string[];
  /** no code has to change (06 §5.7 no_code_fix) */
  diagnosis?: {
    category: DiagnosisCategory;
    root_cause: string;
    summary: string;
    attempts: string[];
    repro_tests?: string[];
    next_step?: string;
  };
  /** steps that show the bug on a page (06 §16.21); by default it says why it gave none */
  browser_repro?: TaskPageRepro;
  no_browser_repro?: string;
}

const sha = () => crypto.randomBytes(20).toString('hex');

/** The task cc-sys opened for the flow's running AI step, as the owner's. */
export async function nodeTask(su: pg.Client, flowId: string) {
  for (let i = 0; i < 100; i++) {
    const r = await su.query<{
      id: string;
      kind: 'code' | 'acceptance';
      branch: string;
      owner_user_id: string;
      session_id: string;
      node_run_id: string;
      workspace_id: string;
    }>(
      `select t.id, t.kind, t.branch, t.owner_user_id, t.session_id, t.node_run_id, t.workspace_id
         from ai_tasks t join node_runs n on n.id = t.node_run_id
        where n.flow_instance_id = $1 and n.status = 'running' and t.status = 'active'`,
      [flowId],
    );
    if (r.rows[0]) return r.rows[0];
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error('no task opened for the AI step');
}

/** What the flow's AI step gave its task when it started, as the task read it. */
export async function nodeMaterial(su: pg.Client, flowId: string, nodeKey = 'fix') {
  const r = await su.query<{ text: string }>(
    `select i.payload->>'text' as text from ai_inbox i
       join node_runs n on i.client_msg_id = 'node:' || n.id
      where n.flow_instance_id = $1 and n.node_key = $2
      order by n.attempt_no desc limit 1`,
    [flowId, nodeKey],
  );
  const text = r.rows[0]?.text;
  if (!text) return {} as Record<string, unknown>;
  const at = text.indexOf('\n{');
  return (at < 0 ? {} : JSON.parse(text.slice(at + 1))) as Record<string, unknown>;
}

/** Whether the flow waits on its AI step, which no executor takes. */
export async function aiStepRunning(su: pg.Client, flowId: string) {
  const r = await su.query<{ plan: Plan; key: string }>(
    `select f.plan, n.node_key as key from node_runs n join flow_instances f on f.id = n.flow_instance_id
      where f.id = $1 and n.status = 'running'`,
    [flowId],
  );
  return r.rows.some((x) => isAiTaskNode(x.plan.nodes.find((n) => n.key === x.key)?.node_kind));
}

/** A push of the task's branch through the Git proxy. */
export async function pushed(
  su: pg.Client,
  task: Awaited<ReturnType<typeof nodeTask>>,
  repoId: string,
  head: string,
) {
  await su.query(
    `insert into git_pushes (workspace_id, project_id, repo_id, task_id, ref, old_sha, new_sha, outcome, via)
     select workspace_id, project_id, $1, $2, $3, $4, $5, 'pushed', 'proxy' from node_runs where id = $6`,
    [repoId, task.id, `refs/heads/${task.branch}`, '0'.repeat(40), head, task.node_run_id],
  );
}

/**
 * The task of the step that writes the acceptance tests, if the flow is on it: it hands in `play` (its
 * test files pushed to its branch), and the flow goes on to the step that changes code.
 * Returns the acceptance check's commits.
 */
export async function playBlindTask(
  su: pg.Client,
  db: Db,
  flowId: string,
  play: AcceptanceSubmission = { cannot: 'played without a check' },
) {
  const task = await nodeTask(su, flowId);
  if (task.kind !== 'acceptance') return null;
  const plan = (await su.query('select plan from flow_instances where id = $1', [flowId])).rows[0]
    .plan as Plan;
  const repos = plan.repos ?? [];
  if ('tests' in play)
    for (const name of new Set(play.tests.map((t) => t.split('/')[0]!)))
      await pushed(su, task, repos.find((r) => r.name === name)!.id, sha());
  return withWorkspaceTx(
    db,
    { userId: task.owner_user_id, workspaceId: task.workspace_id },
    (tx, ctx) => submitAcceptance(tx, ctx, task.id, play),
  );
}

/** The task pushes what `fix` changed to its branch through the Git proxy and asks for the checks. */
export async function playTask(su: pg.Client, db: Db, flowId: string, fix: TaskPlay) {
  await playBlindTask(su, db, flowId, fix.acceptance);
  const task = await nodeTask(su, flowId);
  const plan = (await su.query('select plan from flow_instances where id = $1', [flowId])).rows[0]
    .plan as Plan;
  const repos = plan.repos ?? [];
  const d = fix.diagnosis;
  const pushes: [string, string][] = fix.changes?.length
    ? fix.changes.map((c) => [c.repo, c.head_sha])
    : d?.repro_tests?.length
      ? [[repos[0]!.name, sha()]]
      : [];
  for (const [name, head] of pushes)
    await pushed(su, task, repos.find((r) => r.name === name)!.id, head);
  const w = (fix.delivery ?? {}) as Record<string, string | string[] | undefined>;
  return withWorkspaceTx(
    db,
    { userId: task.owner_user_id, workspaceId: task.workspace_id },
    (tx, ctx) =>
      requestCheck(tx, ctx, task.id, {
        root_cause: d?.root_cause ?? String(w.root_cause ?? ''),
        summary: d?.summary ?? String(w.summary ?? ''),
        verification: String(w.verification ?? ''),
        repro_tests: d?.repro_tests ?? (w.repro_tests as string[] | undefined) ?? [],
        claims: fix.claims ?? [
          { text: String(w.root_cause ?? 'fixed'), cites: ['before', 'after'] },
        ],
        ...(fix.browser_repro
          ? { browser_repro: fix.browser_repro }
          : { no_browser_repro: fix.no_browser_repro ?? 'played without a page' }),
        ...(d
          ? {
              diagnosis: {
                category: d.category,
                attempts: d.attempts,
                ...(d.next_step ? { next_step: d.next_step } : {}),
              },
            }
          : {}),
      }),
  );
}

/**
 * The ticket's task resolving a trial merge's conflict on the port/ branch it was moved to: it pushes
 * `head` there and hands it in. Returns the task as it was then.
 */
export async function playPort(su: pg.Client, db: Db, flowId: string, head: string) {
  const task = await nodeTask(su, flowId);
  const plan = (await su.query('select plan from flow_instances where id = $1', [flowId])).rows[0]
    .plan as Plan;
  await pushed(su, task, plan.repos![0]!.id, head);
  await withWorkspaceTx(
    db,
    { userId: task.owner_user_id, workspaceId: task.workspace_id },
    (tx, ctx) =>
      requestCheck(tx, ctx, task.id, {
        root_cause: 'the test branch changed the same line',
        summary: 'kept the filter from the fix and the sort from the test branch',
        verification: 'built it',
        repro_tests: [],
        claims: [{ text: 'it builds', cites: ['build'] }],
      }),
  );
  return task;
}
