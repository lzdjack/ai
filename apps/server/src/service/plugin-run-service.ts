// Runs of a workspace's YAML plugins (docs/06 §12.1 L1): each is a flow of its own, its commands run in
// the code sandbox of the Bot executors without any credential, its stops wait for a holder of the named
// role, asked in the bell. Started by a button, a craft slot, the assistant or a step of a ticket's
// flow; that step stays open until the run ends and is told by a work item, so the two flows are never
// locked together. Also the question a flow asks before a step changes something through an MCP service.
import {
  CONFIRM_ENTITY,
  type ConfirmState,
  type McpToolResult,
  type RepoSpec,
  type StepAssignment,
  type YamlSpec,
  type YamlVar,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import {
  effects,
  environments,
  flowInstances,
  moduleRecords,
  nodeRuns,
  repoTargets,
  roleBindings,
  tickets,
  workspaceModules,
} from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { PLAN_SCHEMA_VERSION, type Plan, type PlanNode } from '../orchestrator/advance.ts';
import { PLUGIN_STEP, pgOrchestrator } from '../orchestrator/flow.ts';
import { enqueueWork, registerEffect } from '../orchestrator/queue.ts';
import { membersSeeing } from '../repo/module-repo.ts';
import { rolesByName } from './custom-plugin-service.ts';
import { fillVars, plainWord } from './custom-yaml.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import {
  CONFIRM_REF,
  confirmEventType,
  putCard,
  putRecord,
  recordOf,
  type ConfirmData,
} from './module-records.ts';
import { manifestOf } from './module-keys.ts';
import { notify } from './notify-service.ts';
import { projectRepoSpecs } from './source-service.ts';

type Flow = typeof flowInstances.$inferSelect;
type Run = typeof nodeRuns.$inferSelect;

export const PLUGIN_RUN = 'plugin_run';
export const isPluginRun = (f: Pick<Flow, 'kind'>) => f.kind === PLUGIN_RUN;
const COMMAND = 'plugin_command';
const WAIT = 'plugin_wait';

/** What a run was started for, frozen into its plan. */
interface RunPlan extends Plan {
  plugin: {
    module_id: string;
    name: string;
    actor_user_id: string;
    ticket_id: string | null;
    env: string | null;
  };
}
const planOf = (f: Flow) => f.plan as RunPlan;

// ---------- starting ----------

export interface RunStart {
  moduleId: string;
  spec: YamlSpec;
  arguments: Record<string, unknown>;
  projectId: string;
  ticketId: string | null;
  actor: string;
  /** the step of a ticket's flow this is, and the repos that flow is about */
  parent?: { nodeRunId: string; repoIds: string[] };
}

const word = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

async function envOf(tx: Tx, p: RunStart) {
  const asked = word(p.arguments.env);
  const id = word(p.arguments.env_id);
  const all = await tx
    .select()
    .from(environments)
    .where(and(eq(environments.projectId, p.projectId), isNull(environments.deletedAt)))
    .orderBy(asc(environments.sortOrder));
  const found = asked
    ? all.find((e) => e.envCode === asked || e.name === asked)
    : id
      ? all.find((e) => e.id === id)
      : p.spec.vars.includes('env')
        ? all.find((e) => e.envTier === 'test_gate')
        : undefined;
  if (found) return found;
  if (asked || id) throw new ApiFailure(400, 'custom.env_unknown', { env: asked ?? id });
  if (p.spec.vars.includes('env')) throw new ApiFailure(400, 'custom.env_required');
  return null;
}

/** The repos a run is for, each on the branch that goes with the environment. */
async function reposOf(tx: Tx, p: RunStart, tier: string | null): Promise<RepoSpec[]> {
  const all = await projectRepoSpecs(tx, p.projectId);
  if (!all.length) throw new ApiFailure(409, 'project.no_repos');
  const asked = word(p.arguments.app);
  const id = word(p.arguments.repo_id);
  const fits =
    asked || id
      ? all.filter((r) => (asked ? r.name === asked : r.id === id))
      : p.parent?.repoIds.length
        ? all.filter((r) => p.parent!.repoIds.includes(r.id))
        : all;
  if (!fits.length) throw new ApiFailure(400, 'custom.app_unknown', { app: asked ?? id });
  // a person says which one; a flow's step is for every repo of its flow
  if (fits.length > 1 && !p.parent) throw new ApiFailure(400, 'custom.app_required');
  if (tier !== 'test_gate') return fits;
  const targets = await tx
    .select({ repoId: repoTargets.repoId, branch: repoTargets.testBranch })
    .from(repoTargets)
    .where(
      and(
        eq(repoTargets.projectId, p.projectId),
        inArray(
          repoTargets.repoId,
          fits.map((r) => r.id),
        ),
        isNull(repoTargets.deletedAt),
      ),
    );
  return fits.map((r) => ({
    ...r,
    ref: targets.find((t) => t.repoId === r.id && t.branch)?.branch ?? r.ref,
  }));
}

/** Who holds a role where the project is. */
async function holdersOf(tx: Tx, roleId: string, projectId: string): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ id: roleBindings.userId })
    .from(roleBindings)
    .where(
      and(
        eq(roleBindings.roleId, roleId),
        eq(roleBindings.effect, 'allow'),
        isNull(roleBindings.deletedAt),
        sql`(${roleBindings.expiresAt} is null or ${roleBindings.expiresAt} > now())`,
        sql`(${roleBindings.scopeType} <> 'project' or ${roleBindings.scopeId} = ${projectId}::uuid)`,
      ),
    );
  return [
    ...(await membersSeeing(
      tx,
      rows.map((r) => r.id),
      projectId,
    )),
  ];
}

/** Starts a run in the caller's transaction; returns its flow. */
export async function startRun(tx: Tx, ctx: ActorCtx, p: RunStart): Promise<string> {
  const env = await envOf(tx, p);
  const repos = await reposOf(tx, p, env?.envTier ?? null);
  // what goes into a command line is one plain word each
  const odd = [...repos.map((r) => r.name), ...(env ? [env.envCode] : [])].find(
    (v) => !plainWord(v),
  );
  if (odd) throw new ApiFailure(409, 'custom.value_refused', { value: odd });
  const roleIds = await rolesByName(tx);
  const nodes: PlanNode[] = [];
  for (const [i, x] of p.spec.steps.entries()) {
    const key = `step_${i + 1}`;
    if (x.kind === 'run') {
      nodes.push({
        key,
        kind: 'auto',
        node_kind: COMMAND,
        title: x.title,
        per_repo: true,
        config: { script: x.script },
      });
      continue;
    }
    const roleId = roleIds.get(x.role);
    if (!roleId) throw new ApiFailure(409, 'custom.role_gone', { role: x.role });
    if (!(await holdersOf(tx, roleId, p.projectId)).length)
      throw new ApiFailure(409, 'custom.role_empty', { role: x.role });
    nodes.push({
      key,
      kind: 'human',
      node_kind: WAIT,
      title: x.title,
      config: { role_id: roleId, role: x.role },
    });
  }
  const plan: RunPlan = {
    plan_schema_version: PLAN_SCHEMA_VERSION,
    repos,
    nodes,
    plugin: {
      module_id: p.moduleId,
      name: p.spec.name,
      actor_user_id: p.actor,
      ticket_id: p.ticketId,
      env: env?.envCode ?? null,
    },
  };
  const flowId = await pgOrchestrator.startFlow(tx, ctx, {
    projectId: p.projectId,
    kind: PLUGIN_RUN,
    plan,
    ...(p.parent ? { parent: { type: 'node_run', id: p.parent.nodeRunId } } : {}),
  });
  await runMoved(tx, ctx, flowId);
  return flowId;
}

export const startedText = (spec: YamlSpec): McpToolResult => ({
  content: [{ type: 'text', text: tr('yp.started', { name: spec.name, n: spec.steps.length }) }],
});

// ---------- how it goes ----------

async function flowOf(tx: Tx, id: string) {
  const [f] = await tx.select().from(flowInstances).where(eq(flowInstances.id, id));
  return f ?? null;
}
const runsOf = (tx: Tx, flowId: string) =>
  tx
    .select()
    .from(nodeRuns)
    .where(eq(nodeRuns.flowInstanceId, flowId))
    .orderBy(asc(nodeRuns.createdAt));

const STATES: Record<string, string> = {
  running: 'running',
  waiting_human: 'waiting',
  done: 'done',
  failed: 'failed',
  cancelled: 'stopped',
};

/** The run step by step, as its card on the ticket and its end say it. */
function linesOf(flow: Flow, runs: Run[]): string[] {
  return planOf(flow).nodes.map((n, i) => {
    const mine = runs.filter((r) => r.nodeKey === n.key);
    const of = (s: string) => mine.some((r) => r.status === s);
    const state = ['failed', 'waiting_human', 'running', 'cancelled', 'done'].find(of);
    return tr('yp.line', {
      n: i + 1,
      title: n.title ?? n.key,
      state: tr(
        `yp.state.${state ? STATES[state] : flow.status === 'running' ? 'todo' : 'skipped'}`,
      ),
    });
  });
}

/** Why a run did not get to its end, as its parent step and the card give it. */
function reasonOf(flow: Flow, runs: Run[]): string {
  const bad = runs.findLast((r) => r.status === 'failed');
  const title = planOf(flow).nodes.find((n) => n.key === bad?.nodeKey)?.title;
  if (!bad || !title) return tr('yp.stopped');
  const why =
    bad.errorRaw === 'declined'
      ? tr('yp.declined')
      : bad.errorRaw === 'interrupted'
        ? tr('yp.interrupted')
        : (bad.errorRaw ?? '').slice(-300);
  return tr('yp.failed_at', { title, why });
}

/** How a run that ended went, for the step it was. */
export async function runEnd(
  tx: Tx,
  flowId: string,
): Promise<{ result: McpToolResult; error: string | null }> {
  const flow = (await flowOf(tx, flowId))!;
  const runs = await runsOf(tx, flowId);
  return {
    result: { content: [{ type: 'text', text: linesOf(flow, runs).join('\n') }] },
    error: flow.status === 'done' ? null : reasonOf(flow, runs),
  };
}

const askKey = (nodeRunId: string) => `run:${nodeRunId}`;

/**
 * After anything moved a run: asks whoever a stop waits for, tells the ticket how far it is, and at
 * its end hands the result to the step it was started as.
 */
export async function runMoved(tx: Tx, ctx: ActorCtx, flowId: string): Promise<void> {
  const flow = await flowOf(tx, flowId);
  if (!flow || !isPluginRun(flow)) return;
  const p = planOf(flow).plugin;
  const runs = await runsOf(tx, flowId);
  const [t] = p.ticket_id ? await tx.select().from(tickets).where(eq(tickets.id, p.ticket_id)) : [];
  for (const r of runs) {
    if (r.status !== 'waiting_human') continue;
    const ref = {
      moduleId: p.module_id,
      entityType: CONFIRM_ENTITY,
      key: askKey(r.id),
      ticketId: t?.id ?? null,
    };
    if (await recordOf(tx, ref)) continue;
    const node = planOf(flow).nodes.find((n) => n.key === r.nodeKey)!;
    const c = node.config as { role_id: string; role: string };
    const who = await holdersOf(tx, c.role_id, flow.projectId);
    await askPeople(tx, ctx, { ...ref, projectId: flow.projectId }, who, {
      title: tr('yp.ask.title', { plugin: p.name, step: node.title ?? c.role }),
      body: t?.title ?? null,
      tool: '',
      arguments: {},
      confirm_label: tr('yp.ask.go_on'),
      node_run_id: r.id,
      role_id: c.role_id,
    });
  }
  if (t) {
    const lines = linesOf(flow, runs);
    const bad = flow.status === 'failed' || flow.status === 'cancelled';
    await putCard(tx, ctx, p.module_id, t, {
      key: `run:${flow.id}`,
      title: tr(`yp.card.${flow.status}`, {
        name: p.name,
        n: new Set(runs.filter((r) => r.status === 'done').map((r) => r.nodeKey)).size,
        all: lines.length,
      }),
      body: [...lines, ...(bad ? [reasonOf(flow, runs)] : [])].join('\n').slice(0, 4000),
    });
  }
  if (flow.status !== 'running' && flow.parentRefId)
    await tellStep(tx, ctx, flow.parentRefId, { ended_run: flow.id });
}

/** A card for these people about something a plugin wants done. */
export async function askPeople(
  tx: Tx,
  ctx: ActorCtx,
  ref: Parameters<typeof putRecord>[2],
  who: string[],
  d: Omit<ConfirmData, 'user_ids' | 'state' | 'decided_by'>,
) {
  const data: ConfirmData = { ...d, user_ids: who, state: 'pending', decided_by: null };
  const row = await putRecord(tx, ctx, ref, data);
  for (const u of who)
    await notify(tx, ctx, u, {
      eventType: confirmEventType(ref.moduleId),
      dedupeKey: `${confirmEventType(ref.moduleId)}:${row.id}:${row.rev}:${u}`,
      title: d.title,
      body: d.body ?? '',
      refType: CONFIRM_REF,
      refId: row.id,
      plugin: { desktop: true },
    });
}

/** What a step of a ticket's flow is told, by a work item of that step. */
export interface StepNews {
  /** the run that was this step ended */
  ended_run?: string;
  /** the question before it was answered */
  confirmed_by?: string;
  declined_by?: string;
  /** started without asking: written before the call, so one cut off is not taken for a new one */
  no_confirm?: true;
  /** times it was tried and the plugin could not be reached, so nothing was done yet */
  tries?: number;
  /** somebody looked and says it was done although the plugin never answered */
  settled_by?: string;
}

async function tellStep(tx: Tx, ctx: ActorCtx, nodeRunId: string, news: StepNews) {
  const [r] = await tx.select().from(nodeRuns).where(eq(nodeRuns.id, nodeRunId));
  if (r?.status !== 'running') return;
  await enqueueWork(tx, ctx, {
    kind: PLUGIN_STEP,
    singletonKey: `node_run:${nodeRunId}`,
    payload: { flow_instance_id: r.flowInstanceId, node_run_id: nodeRunId, ...news },
  });
}

/** The step a run belongs to was stopped: the run stops with it (called with the step's flow locked). */
export async function stopRunsOf(tx: Tx, ctx: ActorCtx, nodeRunId: string): Promise<void> {
  const rows = await tx
    .select({ id: flowInstances.id })
    .from(flowInstances)
    .where(
      and(
        eq(flowInstances.kind, PLUGIN_RUN),
        eq(flowInstances.parentRefType, 'node_run'),
        eq(flowInstances.parentRefId, nodeRunId),
        eq(flowInstances.status, 'running'),
      ),
    );
  for (const f of rows) {
    await pgOrchestrator.signal(tx, ctx, f.id, { type: 'cancel' });
    await runMoved(tx, ctx, f.id);
  }
}

// ---------- commands on the executors ----------

/**
 * A command as the executor gets it: its repo only, its values filled in. Noted before it is handed
 * out, so one whose executor went down is never run a second time by itself.
 */
export async function prepareCommand(
  tx: Tx,
  ctx: ActorCtx,
  run: Run,
  flow: Flow,
  node: PlanNode,
): Promise<Pick<StepAssignment, 'config' | 'repos'>> {
  const plan = planOf(flow);
  const repo = plan.repos!.find((r) => r.id === run.repoId)!;
  const values: Partial<Record<YamlVar, string>> = {
    app: repo.name,
    ...(plan.plugin.env ? { env: plan.plugin.env } : {}),
  };
  const script = fillVars(String(node.config?.script ?? ''), values);
  await registerEffect(tx, ctx, {
    key: `${COMMAND}:${run.id}`,
    kind: COMMAND,
    request: { script, repo: repo.name },
    nodeRunId: run.id,
  });
  return { config: { script }, repos: [repo] };
}

/** A command's executor wrote back (the flow has moved on already). */
export async function commandFinished(
  tx: Tx,
  ctx: ActorCtx,
  flowId: string,
  nodeRunId: string,
  ok: boolean,
) {
  const flow = await flowOf(tx, flowId);
  if (!flow || !isPluginRun(flow)) return;
  await tx
    .update(effects)
    .set({ status: ok ? 'succeeded' : 'failed', updatedAt: sql`now()` })
    .where(eq(effects.effectKey, `${COMMAND}:${nodeRunId}`));
  await runMoved(tx, ctx, flowId);
}

/** Its executor went down in the middle: what the command did is not known, so the run ends there. */
export async function commandInterrupted(tx: Tx, ctx: ActorCtx, flowId: string) {
  await pgOrchestrator.signal(tx, ctx, flowId, { type: 'cancel' });
  await runMoved(tx, ctx, flowId);
}

// ---------- people ----------

/** A step of a flow that would change something through a service: asked of whom it is done for. */
export async function askBeforeCall(
  tx: Tx,
  ctx: ActorCtx,
  p: {
    moduleId: string;
    pluginName: string;
    tool: string;
    title: string;
    arguments: Record<string, unknown>;
    nodeRunId: string;
    projectId: string;
    ticket: { id: string; title: string } | null;
    actor: string;
  },
) {
  const ref = {
    moduleId: p.moduleId,
    entityType: CONFIRM_ENTITY,
    key: askKey(p.nodeRunId),
    ticketId: p.ticket?.id ?? null,
  };
  // handed out again after a crash: it is asked already
  if (await recordOf(tx, ref)) return;
  await askPeople(tx, ctx, { ...ref, projectId: p.projectId }, [p.actor], {
    title: tr('mcp.ask.title', { plugin: p.pluginName, title: p.title }),
    body: p.ticket?.title ?? null,
    tool: p.tool,
    arguments: p.arguments,
    confirm_label: null,
    node_run_id: p.nodeRunId,
  });
}

/** Steps that wait for somebody to answer a card, by their run: which plugin, to do what, asked of whom. */
export async function askedBySteps(tx: Tx, nodeRunIds: string[]) {
  const keys = nodeRunIds.map(askKey);
  const rows = keys.length
    ? await tx
        .select({ key: moduleRecords.recordKey, data: moduleRecords.data, m: workspaceModules })
        .from(moduleRecords)
        .innerJoin(workspaceModules, eq(workspaceModules.moduleId, moduleRecords.moduleId))
        .where(
          and(
            eq(moduleRecords.entityType, CONFIRM_ENTITY),
            inArray(moduleRecords.recordKey, keys),
            isNull(moduleRecords.deletedAt),
          ),
        )
    : [];
  return new Map(
    rows.flatMap(({ data, m }) => {
      const d = data as ConfirmData;
      if (d.state !== 'pending' || !d.node_run_id) return [];
      const man = manifestOf(m);
      const cap = man.contributes?.capabilities?.find((c) => c.name === d.tool);
      return [
        [d.node_run_id, { plugin: man.name, title: cap?.title ?? d.tool, user_ids: d.user_ids }],
      ];
    }),
  );
}

/** The flow a card's answer moves, locked first like everything that moves one. */
export async function lockAsked(tx: Tx, d: ConfirmData): Promise<void> {
  await tx.execute(sql`
    select f.id from flow_instances f join node_runs n on n.flow_instance_id = f.id
     where n.id = ${d.node_run_id}::uuid for update of f`);
}

/** Answers a card of a run or of a step that waits; the card itself is already written. */
export async function answerAsked(
  tx: Tx,
  ctx: ActorCtx,
  row: typeof moduleRecords.$inferSelect,
  userId: string,
  approve: boolean,
): Promise<{ state: ConfirmState; result: McpToolResult | null }> {
  const d = row.data as ConfirmData;
  const [run] = await tx.select().from(nodeRuns).where(eq(nodeRuns.id, d.node_run_id!));
  const state: ConfirmState = approve ? 'approved' : 'declined';
  if (d.role_id) {
    if (run?.status !== 'waiting_human') throw new ApiFailure(409, 'custom.run_over');
    if (!(await holdersOf(tx, d.role_id, run.projectId)).includes(userId))
      throw new ApiFailure(403, 'custom.not_role');
    if (!approve) await updateRow(tx, ctx, nodeRuns, run.id, { errorRaw: 'declined' } as never);
    await pgOrchestrator.signal(tx, ctx, run.flowInstanceId, {
      type: 'node_finished',
      nodeRunId: run.id,
      outcome: approve ? 'done' : 'failed',
    });
    await runMoved(tx, ctx, run.flowInstanceId);
  } else {
    if (run?.status !== 'running') throw new ApiFailure(409, 'custom.run_over');
    await tellStep(tx, ctx, run.id, approve ? { confirmed_by: userId } : { declined_by: userId });
  }
  return { state, result: null };
}
