// The task doing a round's AI step (06 §16.2 D6), played in scenario tests in place of a model: the
// task pushes through the Git proxy (a git_pushes row) and asks for the checks (requestCheck).
import crypto from 'node:crypto';
import type { DiagnosisCategory } from '@cloudcraft/core-protocol';
import type pg from 'pg';
import { withWorkspaceTx, type Db } from '../src/db/client.ts';
import type { Plan } from '../src/orchestrator/advance.ts';
import { requestCheck } from '../src/service/ai-node-service.ts';

/** What the AI colleague's task did for a round's AI step. */
export interface TaskPlay {
  delivery?: Record<string, unknown>;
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
}

const sha = () => crypto.randomBytes(20).toString('hex');

/** The task cc-sys opened for the flow's running AI step, as the owner's. */
export async function nodeTask(su: pg.Client, flowId: string) {
  for (let i = 0; i < 100; i++) {
    const r = await su.query<{
      id: string;
      branch: string;
      owner_user_id: string;
      session_id: string;
      node_run_id: string;
      workspace_id: string;
    }>(
      `select t.id, t.branch, t.owner_user_id, t.session_id, t.node_run_id, t.workspace_id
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
  return r.rows.some((x) => x.plan.nodes.find((n) => n.key === x.key)?.node_kind === 'ai_agent');
}

/** The task pushes what `fix` changed to its branch through the Git proxy and asks for the checks. */
export async function playTask(su: pg.Client, db: Db, flowId: string, fix: TaskPlay) {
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
    await su.query(
      `insert into git_pushes (workspace_id, project_id, repo_id, task_id, ref, old_sha, new_sha, outcome, via)
       select workspace_id, project_id, $1, $2, $3, $4, $5, 'pushed', 'proxy' from node_runs where id = $6`,
      [
        repos.find((r) => r.name === name)!.id,
        task.id,
        `refs/heads/${task.branch}`,
        '0'.repeat(40),
        head,
        task.node_run_id,
      ],
    );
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
