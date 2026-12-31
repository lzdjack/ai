// Emergency rollback (docs/06 §7.4 item 4): the core's half. A rollback plugin decides nothing about
// the provider, the account or the release queue; it asks here (Host API) and the release executor
// works with the acting person's own account. What makes it safe is here: only a person's own call
// carrying the environment's code starts one, releases to the same place wait or are paused, and the
// environment must still run what the person saw.
import {
  isReleaseProvider,
  extKey,
  pluginEventType,
  ROLLBACK_OPEN,
  type RollbackDiffRow,
  type RollbackFailure,
  type RollbackHistory,
  type RollbackHistoryEntry,
  type RollbackPreview,
  type RollbackQuery,
  type RollbackRead,
  type RollbackRow,
  type RollbackStatus,
  type RollbackTarget,
  type RollbackVerification,
  type ReleaseRecord,
  type StartRollbackReadRequest,
  type StartRollbackRequest,
  type VerifyRollbackRequest,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import {
  connectors,
  effects,
  environments,
  flowInstances,
  nodeRuns,
  releaseConfigs,
  releaseTasks,
  repos,
  repoTargets,
  roleBindings,
  rollbacks,
  roles,
  tickets,
  users,
} from '../db/schema/index.ts';
import { insertRow, recordEvent, updateRow } from '../db/write.ts';
import { PLAN_SCHEMA_VERSION, type Plan, type PlanNode } from '../orchestrator/advance.ts';
import { pgOrchestrator } from '../orchestrator/flow.ts';
import { cancelWork, registerEffect } from '../orchestrator/queue.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { permissionsOf, rolePermissions } from './iam-service.ts';
import { keyGate, manifestOf, moduleRows, type ModuleEntity } from './module-keys.ts';
import { notify } from './notify-service.ts';
import { personalAccountOf } from './personal-accounts.ts';
import { connectorsIn, type ConnectorSources } from './workspace-connectors.ts';
import { lockReleases, openReleaseStep, pauseRelease, type ReleaseTask } from './release-pause.ts';
import { ticketNo } from './ticket-service.ts';
import { membersSeeing } from '../repo/module-repo.ts';
import { releaseExecutorState } from '../repo/runner-repo.ts';

type Rollback = typeof rollbacks.$inferSelect;
type Flow = typeof flowInstances.$inferSelect;
type Run = typeof nodeRuns.$inferSelect;

/** Who a plugin's call is for: a person's own click or command, with what they sent. */
export interface Caller {
  userId: string;
  arguments: Record<string, unknown>;
}

const HISTORY = 'rollback_history';
const PREVIEW = 'rollback_preview';
const RUN = 'rollback_run';

interface StepConfig {
  action: string;
  slot: 'rollback';
  repo_id: string;
  environment_id: string;
  connector_id: string;
  /** whose account it runs with */
  user_id: string;
  target: Record<string, unknown>;
  provider_env: string;
  target_revision?: string;
  live_revision?: string;
  title?: string;
  reason?: string;
  /** the plugin it was asked through and the kind of notice its result is */
  notify?: { module_id: string; kind: string };
}
const stepOf = (flow: Flow) => (flow.plan as Plan).nodes[0]!.config as unknown as StepConfig;

export const isRollbackStep = (flow: Flow) => flow.kind === 'rollback';

// ---------- what can be rolled back ----------

/** Release settings whose provider can roll back, with where each target's version lives. */
async function rollable(tx: Tx, reg: ConnectorSources, projectId: string) {
  const rows = await tx
    .select({ rc: releaseConfigs, repo: repos, conn: connectors })
    .from(releaseConfigs)
    .innerJoin(repoTargets, eq(repoTargets.id, releaseConfigs.repoTargetId))
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .innerJoin(connectors, eq(connectors.id, releaseConfigs.providerConnectorId))
    .where(
      and(
        eq(releaseConfigs.projectId, projectId),
        isNull(releaseConfigs.deletedAt),
        isNull(repoTargets.deletedAt),
        isNull(repos.deletedAt),
        isNull(connectors.deletedAt),
        eq(connectors.status, 'enabled'),
      ),
    )
    .orderBy(asc(repos.path));
  const here = await connectorsIn(tx, reg);
  return rows.flatMap((r) => {
    const plugin = here.get(r.conn.pluginId);
    if (!plugin || !isReleaseProvider(plugin) || !plugin.rollback) return [];
    const where = plugin.rollback.scopeOf(r.rc.targetRef as Record<string, unknown>);
    const labels = where.labels ?? [];
    return [{ ...r, scope: `${r.conn.id}:${where.scope}`, keys: where.keys, labels }];
  });
}

async function targetOf(
  tx: Tx,
  reg: ConnectorSources,
  projectId: string,
  repoId: string,
  environmentId: string,
) {
  const all = await rollable(tx, reg, projectId);
  const it = all.find((x) => x.repo.id === repoId);
  const [env] = await tx
    .select()
    .from(environments)
    .where(
      and(
        eq(environments.id, environmentId),
        eq(environments.projectId, projectId),
        isNull(environments.deletedAt),
      ),
    );
  if (!env) throw new ApiFailure(404, 'environment.not_found');
  if (!it) throw new ApiFailure(409, 'rollback.not_supported');
  const envMap = (it.rc.targetRef as { env_map?: Record<string, string> }).env_map ?? {};
  return {
    ...it,
    env,
    providerEnv: envMap[env.envCode] ?? env.envCode.toUpperCase(),
    /** every target whose version lives in the same place, this one included */
    together: all.filter((x) => x.scope === it.scope),
  };
}

const needAccount = async (tx: Tx, connectorId: string, userId: string) => {
  if (!(await personalAccountOf(tx, connectorId, userId)))
    throw new ApiFailure(409, 'delivery.account_missing', { connector_ids: [connectorId] });
};

export async function rollbackTargets(
  tx: Tx,
  reg: ConnectorSources,
  projectId: string,
  userId: string,
): Promise<RollbackTarget[]> {
  const all = await rollable(tx, reg, projectId);
  const envs = await tx
    .select()
    .from(environments)
    .where(and(eq(environments.projectId, projectId), isNull(environments.deletedAt)))
    .orderBy(asc(environments.sortOrder), asc(environments.createdAt));
  const open = await tx
    .select()
    .from(rollbacks)
    .where(and(eq(rollbacks.projectId, projectId), inArray(rollbacks.status, ROLLBACK_OPEN)));
  const accounts = new Map<string, Awaited<ReturnType<typeof personalAccountOf>>>();
  for (const id of new Set(all.map((x) => x.conn.id)))
    accounts.set(id, await personalAccountOf(tx, id, userId));
  return all.flatMap((x) =>
    envs.map((e) => ({
      repo_id: x.repo.id,
      repo_path: x.repo.path,
      environment_id: e.id,
      environment_name: e.name,
      env_tier: e.envTier,
      env_code: e.envCode,
      connector_id: x.conn.id,
      connector_name: x.conn.name,
      labels: x.labels,
      account_ready: !!accounts.get(x.conn.id),
      account_name:
        (accounts.get(x.conn.id)?.c.config as { identity?: string } | undefined)?.identity ?? null,
      running_rollback_id:
        open.find((o) => o.environmentId === e.id && o.scopeRepoIds.includes(x.repo.id))?.id ??
        null,
    })),
  );
}

// ---------- reading the provider ----------

function startStep(tx: Tx, ctx: ActorCtx, projectId: string, config: StepConfig) {
  const node: PlanNode = {
    key: config.action,
    kind: 'auto',
    node_kind: 'release_deploy',
    config: config as unknown as Record<string, unknown>,
  };
  return pgOrchestrator.startFlow(tx, ctx, {
    projectId,
    kind: 'rollback',
    plan: { plan_schema_version: PLAN_SCHEMA_VERSION, nodes: [node] },
  });
}

export async function startRollbackRead(
  tx: Tx,
  ctx: ActorCtx,
  reg: ConnectorSources,
  projectId: string,
  who: Caller,
  req: StartRollbackReadRequest,
): Promise<{ id: string }> {
  const t = await targetOf(tx, reg, projectId, req.repo_id, req.environment_id);
  await needAccount(tx, t.conn.id, who.userId);
  // nobody would pick the reading up: say so now rather than leave the caller waiting
  const ex = await releaseExecutorState(tx);
  if (!ex.online)
    throw new ApiFailure(409, 'rollback.no_executor', {
      last_name: ex.last_name,
      last_seen_at: ex.last_seen_at,
    });
  const id = await startStep(tx, ctx, projectId, {
    action: req.target_revision ? PREVIEW : HISTORY,
    slot: 'rollback',
    repo_id: t.repo.id,
    environment_id: t.env.id,
    connector_id: t.conn.id,
    user_id: who.userId,
    target: t.rc.targetRef as Record<string, unknown>,
    provider_env: t.providerEnv,
    ...(req.target_revision ? { target_revision: req.target_revision } : {}),
  });
  return { id };
}

/** A reading this person started; its step as it stands. */
async function readOf(tx: Tx, projectId: string, who: Caller, id: string) {
  const [flow] = await tx
    .select()
    .from(flowInstances)
    .where(
      and(
        eq(flowInstances.id, id),
        eq(flowInstances.projectId, projectId),
        eq(flowInstances.kind, 'rollback'),
      ),
    );
  if (!flow || stepOf(flow).user_id !== who.userId || stepOf(flow).action === RUN)
    throw new ApiFailure(404, 'rollback.not_found');
  const [run] = await tx
    .select()
    .from(nodeRuns)
    .where(eq(nodeRuns.flowInstanceId, flow.id))
    .orderBy(desc(nodeRuns.createdAt))
    .limit(1);
  return { flow, run: run!, c: stepOf(flow) };
}

export async function rollbackRead(
  tx: Tx,
  reg: ConnectorSources,
  projectId: string,
  who: Caller,
  id: string,
): Promise<RollbackRead> {
  const { run, c } = await readOf(tx, projectId, who, id);
  const out = (run.structuredOutput ?? {}) as Record<string, unknown>;
  const base: RollbackRead = {
    id,
    state: run.status === 'done' ? 'done' : run.status === 'failed' ? 'failed' : 'pending',
    error: run.status === 'failed' ? (run.errorRaw ?? 'failed') : null,
    history: null,
    preview: null,
  };
  if (base.state !== 'done') return base;
  if (c.action === HISTORY)
    return { ...base, history: await historyOf(tx, c, (out.items ?? []) as ReleaseRecord[]) };
  return { ...base, preview: await previewOf(tx, reg, projectId, c, out) };
}

/** The provider's history next to what this workspace knows of each version. */
async function historyOf(
  tx: Tx,
  c: StepConfig,
  records: ReleaseRecord[],
): Promise<RollbackHistory> {
  const tasks = await tx
    .select({ rt: releaseTasks, ticketSeq: tickets.seqNo })
    .from(releaseTasks)
    .innerJoin(tickets, eq(tickets.id, releaseTasks.ticketId))
    .where(
      and(
        eq(releaseTasks.repoId, c.repo_id),
        eq(releaseTasks.environmentId, c.environment_id),
        sql`${releaseTasks.buildCommit} is not null`,
      ),
    )
    .orderBy(desc(releaseTasks.createdAt));
  const flows = tasks.flatMap((x) => (x.rt.flowInstanceId ? [x.rt.flowInstanceId] : []));
  const together = flows.length
    ? await tx
        .selectDistinct({ flow: releaseTasks.flowInstanceId, path: repos.path })
        .from(releaseTasks)
        .innerJoin(repos, eq(repos.id, releaseTasks.repoId))
        .where(
          and(
            inArray(releaseTasks.flowInstanceId, flows),
            eq(releaseTasks.environmentId, c.environment_id),
          ),
        )
    : [];
  // put back by publishing again, the provider does not know that a version was taken off
  const takenOff = await tx
    .select({ revision: sql<string | null>`${rollbacks.beforeSnapshot}->>'revision'` })
    .from(rollbacks)
    .where(
      and(
        eq(rollbacks.environmentId, c.environment_id),
        eq(rollbacks.status, 'done'),
        sql`${c.repo_id}::uuid = any(${rollbacks.scopeRepoIds})`,
      ),
    );
  const items = records.map((r): RollbackHistoryEntry => {
    const mine = tasks.filter((x) => x.rt.version === r.version && x.rt.buildCommit === r.commit);
    const task = mine.find((x) => x.rt.status === 'effective') ?? mine[0];
    const bundle = task
      ? together.filter((x) => x.flow === task.rt.flowInstanceId).map((x) => x.path)
      : [];
    return {
      ...r,
      withdrawn: !r.active && (r.withdrawn || takenOff.some((x) => x.revision === r.revision)),
      release_no: task ? `R-${task.rt.seqNo}` : null,
      ticket_no: task ? ticketNo(task.ticketSeq) : null,
      verified: task?.rt.status === 'effective',
      bundle_repos: bundle.length > 1 ? bundle.sort() : [],
    };
  });
  const rank = (e: RollbackHistoryEntry) => (e.active ? 0 : e.withdrawn ? 3 : e.verified ? 1 : 2);
  return {
    items: items.sort((a, b) => rank(a) - rank(b)),
    empty_reason: !items.length
      ? 'never_released'
      : items.every((e) => e.active)
        ? 'only_one'
        : null,
  };
}

/** The targets in the same place whose own items change. */
async function affected(
  tx: Tx,
  reg: ConnectorSources,
  projectId: string,
  c: StepConfig,
  changed: string[],
) {
  const t = await targetOf(tx, reg, projectId, c.repo_id, c.environment_id);
  const hit = t.together.filter((x) => x.keys.some((k) => changed.includes(k)));
  return { t, paths: hit.map((x) => x.repo.path) };
}

async function previewOf(
  tx: Tx,
  reg: ConnectorSources,
  projectId: string,
  c: StepConfig,
  out: Record<string, unknown>,
): Promise<RollbackPreview> {
  return {
    live: out.live as RollbackPreview['live'],
    target: out.target as RollbackPreview['target'],
    rows: out.rows as RollbackDiffRow[],
    more: Number(out.more ?? 0),
    unpublished: (out.unpublished ?? []) as string[],
    affected_repos: (await affected(tx, reg, projectId, c, (out.changed_keys ?? []) as string[]))
      .paths,
  };
}

// ---------- rolling back ----------

/** Releases to the same place that are queued or running, each flow locked before it is looked at. */
async function releasesIn(tx: Tx, repoIds: string[], environmentId: string) {
  const list = await tx
    .select()
    .from(releaseTasks)
    .where(
      and(
        inArray(releaseTasks.repoId, repoIds),
        eq(releaseTasks.environmentId, environmentId),
        // asked for and not handed to an executor yet still says waiting_human (06 §7.3)
        inArray(releaseTasks.status, ['waiting_human', 'running', 'waiting_lock']),
      ),
    )
    .orderBy(asc(releaseTasks.flowInstanceId));
  for (const id of new Set(list.map((x) => x.flowInstanceId)))
    if (id)
      await tx
        .select({ id: flowInstances.id })
        .from(flowInstances)
        .where(eq(flowInstances.id, id))
        .for('update');
  return list;
}

export async function startRollback(
  tx: Tx,
  ctx: ActorCtx,
  reg: ConnectorSources,
  projectId: string,
  who: Caller,
  req: StartRollbackRequest,
  m: ModuleEntity,
): Promise<RollbackRow> {
  const same = and(eq(rollbacks.operatorId, who.userId), eq(rollbacks.requestKey, req.request_key));
  const [again] = await tx.select().from(rollbacks).where(same);
  if (again) return wire(tx, again);
  const kind = req.notify_kind;
  if (kind && !manifestOf(m).notify_kinds?.some((k) => k.key === kind))
    throw new ApiFailure(400, 'notify.unknown_kind', { key: kind });
  const reason = req.reason.trim();
  if (!reason) throw new ApiFailure(400, 'rollback.reason_required');

  const { run, c } = await readOf(tx, projectId, who, req.preview_id).catch(() => {
    throw new ApiFailure(409, 'rollback.preview_missing');
  });
  if (c.action !== PREVIEW || run.status !== 'done')
    throw new ApiFailure(409, 'rollback.preview_missing');
  const out = run.structuredOutput as Record<string, unknown>;
  const changed = (out.changed_keys ?? []) as string[];
  const { t, paths } = await affected(tx, reg, projectId, c, changed);
  await needAccount(tx, t.conn.id, who.userId);
  // what the person typed, as their call carried it — not what the plugin passes on
  if (who.arguments.env_code !== t.env.envCode)
    throw new ApiFailure(409, 'rollback.env_code_mismatch');
  if (!changed.length) throw new ApiFailure(409, 'rollback.nothing_to_change');
  if (req.ticket_id) {
    const [tk] = await tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(and(eq(tickets.id, req.ticket_id), isNull(tickets.deletedAt)));
    if (!tk) throw new ApiFailure(404, 'ticket.not_found');
  }

  // it goes before every release that is queued, and the running one stops after its step
  const scope = t.together.map((x) => x.repo.id).sort();
  const paused: ReleaseTask[] = [];
  for (const task of await releasesIn(tx, scope, t.env.id))
    if (await pauseRelease(tx, ctx, task)) paused.push(task);
  await lockReleases(tx, scope, t.env.id);
  const [busy] = await tx
    .select({ id: rollbacks.id })
    .from(rollbacks)
    .where(
      and(
        eq(rollbacks.environmentId, t.env.id),
        inArray(rollbacks.status, ROLLBACK_OPEN),
        sql`${rollbacks.scopeRepoIds} && ${sql.param(`{${scope.join(',')}}`)}::uuid[]`,
      ),
    );
  if (busy) throw new ApiFailure(409, 'rollback.already_running', { rollback_id: busy.id });

  const live = out.live as RollbackPreview['live'];
  const target = out.target as RollbackPreview['target'];
  const title = tr('rollback.title', { to: target.version ?? target.revision });
  const flowId = await startStep(tx, ctx, projectId, {
    action: RUN,
    slot: 'rollback',
    repo_id: t.repo.id,
    environment_id: t.env.id,
    connector_id: t.conn.id,
    user_id: who.userId,
    target: t.rc.targetRef as Record<string, unknown>,
    provider_env: t.providerEnv,
    target_revision: target.revision,
    live_revision: live.revision,
    title,
    reason,
    ...(kind ? { notify: { module_id: m.moduleId, kind } } : {}),
  });
  const changes = (out.rows as RollbackDiffRow[]).filter((r) => r.kind !== 'same');
  const row = await insertRow(tx, ctx, rollbacks, {
    projectId,
    repoId: t.repo.id,
    environmentId: t.env.id,
    targetRef: t.rc.targetRef,
    beforeSnapshot: live,
    targetSnapshot: { ...target, changes, affected_repos: paths },
    rolledBackCommit: live.commit,
    operatorId: who.userId,
    confirmEnvCode: t.env.envCode,
    reason,
    requestKey: req.request_key,
    flowInstanceId: flowId,
    scopeRepoIds: scope,
    pausedReleases: paused.map((x) => `R-${x.seqNo}`),
    verification: { readback: 'pending', business: 'pending' } satisfies RollbackVerification,
    ticketId: req.ticket_id ?? null,
    textSnapshot: `${t.repo.path} · ${t.env.name} · ${live.version ?? live.revision} → ${target.version ?? target.revision}`,
  });
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: 'create',
    entityType: 'rollbacks',
    entityId: row.id,
    projectId,
    display: row.textSnapshot,
    after: { module_id: ctx.moduleId ?? null, reason, paused: row.pausedReleases },
  });
  return wire(tx, row);
}

async function byFlow(tx: Tx, flowId: string) {
  const [row] = await tx.select().from(rollbacks).where(eq(rollbacks.flowInstanceId, flowId));
  return row ?? null;
}

/** A rollback under way in the place this release goes to. */
export async function rollbackOpenFor(tx: Tx, task: ReleaseTask) {
  const [r] = await tx
    .select({ id: rollbacks.id })
    .from(rollbacks)
    .where(
      and(
        eq(rollbacks.environmentId, task.environmentId),
        inArray(rollbacks.status, ROLLBACK_OPEN),
        sql`${task.repoId}::uuid = any(${rollbacks.scopeRepoIds})`,
      ),
    );
  return r ?? null;
}

/**
 * A rollback's step is handed to the release executor: false when a release is changing the
 * environment right now (it finishes that step first).
 */
export async function prepareRollbackStep(tx: Tx, ctx: ActorCtx, run: Run, flow: Flow) {
  const c = stepOf(flow);
  if (c.action !== RUN) return true;
  const row = await byFlow(tx, flow.id);
  if (!row) throw new ApiFailure(404, 'rollback.not_found');
  await lockReleases(tx, row.scopeRepoIds, row.environmentId);
  const running = await tx
    .select()
    .from(releaseTasks)
    .where(
      and(
        inArray(releaseTasks.repoId, row.scopeRepoIds),
        eq(releaseTasks.environmentId, row.environmentId),
        eq(releaseTasks.status, 'running'),
      ),
    );
  for (const task of running) {
    const s = await openReleaseStep(tx, task);
    if (s?.leased && s.slot === 'release') return false;
  }
  await updateRow(tx, ctx, rollbacks, row.id, {
    status: 'running',
    startedAt: sql`now()`,
  } as never);
  // an executor that dies from here on leaves it 「执行中断」, never run again by itself
  await registerEffect(tx, ctx, {
    key: `rollback:${row.id}`,
    kind: 'rollback',
    request: { target_revision: c.target_revision, provider_env: c.provider_env },
    nodeRunId: run.id,
  });
  return true;
}

/** Whose account the step runs with, and on which connector. */
/** Where a rollback step's target lives and its environment there, as it was asked (not as told). */
export const rollbackPlace = (flow: Flow) => ({
  target: stepOf(flow).target,
  env: stepOf(flow).provider_env,
});

export const rollbackAccount = (flow: Flow) => ({
  connectorId: stepOf(flow).connector_id,
  userId: stepOf(flow).user_id,
});

/** Write-back of a rollback, in the same transaction as advance(). */
export async function rollbackStepFinished(
  tx: Tx,
  ctx: ActorCtx,
  flowId: string,
  nodeRunId: string,
  outcome: 'done' | 'failed',
  output: Record<string, unknown>,
  error: string | undefined,
) {
  const row = await byFlow(tx, flowId);
  if (!row) return;
  await tx
    .update(effects)
    .set({
      status: outcome === 'done' ? 'succeeded' : 'failed',
      result: output,
      verifiedAt: output.readback === 'matched' ? sql`now()` : null,
      updatedAt: sql`now()`,
    })
    .where(and(eq(effects.nodeRunId, nodeRunId), eq(effects.status, 'pending')));
  const readback = (output.readback ?? 'unknown') as RollbackVerification['readback'];
  const after = await updateRow(tx, ctx, rollbacks, row.id, {
    finishedAt: sql`now()`,
    ...(outcome === 'done'
      ? {
          status: 'done',
          method: output.method ?? null,
          command: output.command ?? null,
          errorRaw: (output.readback_error as string | undefined) ?? null,
          verification: {
            readback,
            ...(Array.isArray(output.readback_keys) && output.readback_keys.length
              ? { readback_keys: output.readback_keys as string[] }
              : {}),
            business: 'pending',
          } satisfies RollbackVerification,
        }
      : {
          status: 'failed',
          failure: (output.failure as RollbackFailure | undefined) ?? 'other',
          errorRaw: error ?? 'failed',
        }),
  } as never);
  await tellResult(tx, ctx, flowId, after);
}

/** The executor died while it was rolling back: nobody knows how far it got. */
export async function rollbackInterrupted(tx: Tx, ctx: ActorCtx, flowId: string) {
  const row = await byFlow(tx, flowId);
  if (!row) return;
  const after = await updateRow(tx, ctx, rollbacks, row.id, {
    status: 'interrupted',
    errorRaw: 'interrupted',
    finishedAt: sql`now()`,
    verification: { readback: 'unknown', business: 'pending' } satisfies RollbackVerification,
  } as never);
  await tellResult(tx, ctx, flowId, after);
  await pgOrchestrator.signal(tx, ctx, flowId, { type: 'cancel' });
}

/** Who can roll back in this project through that plugin, as its keys were given to people. */
async function operatorsOf(tx: Tx, m: ModuleEntity, projectId: string) {
  const action = manifestOf(m).contributes?.capabilities?.find((c) =>
    c.craft?.includes('rollback'),
  )?.required_permission;
  if (!action) return [];
  const key = extKey(m.moduleId, action);
  const holding = await tx
    .selectDistinct({ userId: roleBindings.userId })
    .from(roleBindings)
    .leftJoin(roles, and(eq(roles.id, roleBindings.roleId), isNull(roles.deletedAt)))
    .where(
      and(
        isNull(roleBindings.deletedAt),
        sql`(${roleBindings.permissionKey} = ${key} or ${key} = any(${rolePermissions}))`,
      ),
    );
  const out: string[] = [];
  for (const { userId } of holding)
    if (keyGate('enabled', m, key, await permissionsOf(tx, userId, projectId)).allowed)
      out.push(userId);
  return out;
}

/**
 * The result, told to who did it and to everyone who can roll back there: under the plugin's own
 * kind, and one that did not work goes through do-not-disturb like a failed release (06 §3.7 D10).
 */
async function tellResult(tx: Tx, ctx: ActorCtx, flowId: string, row: Rollback) {
  const [flow] = await tx.select().from(flowInstances).where(eq(flowInstances.id, flowId));
  const by = stepOf(flow!).notify;
  if (!by) return;
  const m = (await moduleRows(tx)).find((x) => x.moduleId === by.module_id);
  if (!m) return;
  const r = await wire(tx, row);
  const ok = r.status === 'done' && r.verification.readback === 'matched';
  const what = ok ? 'done' : r.status === 'done' ? 'unmatched' : r.status;
  const people = await membersSeeing(
    tx,
    [...new Set([r.operator_id, ...(await operatorsOf(tx, m, row.projectId))])],
    row.projectId,
  );
  for (const u of people)
    await notify(tx, ctx, u, {
      eventType: pluginEventType(by.module_id, by.kind),
      dedupeKey: `rollback:${row.id}:${u}`,
      title: tr(`notify.rollback_${what}.title`, {
        repo: r.repo_path,
        env: r.environment_name,
        to: r.to.version ?? r.to.revision,
      }),
      body: tr('notify.rollback.body', {
        by: r.operator_name,
        from: r.from.version ?? r.from.revision,
        to: r.to.version ?? r.to.revision,
        reason: r.reason,
      }),
      refType: 'rollback',
      refId: row.id,
      severity: ok ? 'normal' : 'critical',
      plugin: {
        desktop: manifestOf(m).notify_kinds?.find((k) => k.key === by.kind)?.desktop ?? true,
      },
    });
}

// ---------- after it ----------

async function ownRow(tx: Tx, projectId: string, id: string, lock = false) {
  const q = tx
    .select()
    .from(rollbacks)
    .where(and(eq(rollbacks.id, id), eq(rollbacks.projectId, projectId)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new ApiFailure(404, 'rollback.not_found');
  return row;
}

export const rollbackRow = async (tx: Tx, projectId: string, id: string) =>
  wire(tx, await ownRow(tx, projectId, id));

export async function rollbackRows(tx: Tx, projectId: string, q: RollbackQuery) {
  const rows = await tx
    .select()
    .from(rollbacks)
    .where(
      and(
        eq(rollbacks.projectId, projectId),
        q.environment_id ? eq(rollbacks.environmentId, q.environment_id) : undefined,
        q.repo_id ? eq(rollbacks.repoId, q.repo_id) : undefined,
      ),
    )
    .orderBy(desc(rollbacks.createdAt))
    .limit(q.limit ?? 20);
  const items: RollbackRow[] = [];
  for (const r of rows) items.push(await wire(tx, r));
  return items;
}

/** Not handed to the executor yet (none is up, say): taken back, releases may go on. */
export async function cancelRollback(tx: Tx, ctx: ActorCtx, projectId: string, id: string) {
  const { flowInstanceId } = await ownRow(tx, projectId, id);
  // the flow before its work item, like everything else that stops a step (flow.ts)
  const [flow] = await tx
    .select()
    .from(flowInstances)
    .where(eq(flowInstances.id, flowInstanceId!))
    .for('update');
  const [run] = await tx.select().from(nodeRuns).where(eq(nodeRuns.flowInstanceId, flow!.id));
  await cancelWork(tx, { singletonKey: `node_run:${run!.id}`, queuedOnly: true });
  const row = await ownRow(tx, projectId, id, true);
  if (row.status !== 'queued') throw new ApiFailure(409, 'rollback.already_started');
  await pgOrchestrator.signal(tx, ctx, flow!.id, { type: 'cancel' });
  return wire(
    tx,
    await updateRow(tx, ctx, rollbacks, id, {
      status: 'cancelled',
      finishedAt: sql`now()`,
    } as never),
  );
}

/** 业务验证: whether what it was for works again, as a person found it. */
export async function verifyRollback(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  who: Caller,
  id: string,
  req: VerifyRollbackRequest,
) {
  const row = await ownRow(tx, projectId, id, true);
  if (row.status !== 'done') throw new ApiFailure(409, 'rollback.not_finished');
  const verification: RollbackVerification = {
    ...(row.verification as RollbackVerification),
    business: req.result,
    business_by: who.userId,
    business_at: new Date().toISOString(),
    ...(req.note ? { business_note: req.note } : {}),
  };
  return wire(tx, await updateRow(tx, ctx, rollbacks, id, { verification } as never));
}

/** The ticket whose release brought the version a rollback took off. */
async function undoneTicket(tx: Tx, r: Rollback) {
  const from = r.beforeSnapshot as RollbackRow['from'];
  if (!from.version || !from.commit) return null;
  const [t] = await tx
    .select({ id: tickets.id, seq: tickets.seqNo })
    .from(releaseTasks)
    .innerJoin(tickets, eq(tickets.id, releaseTasks.ticketId))
    .where(
      and(
        eq(releaseTasks.repoId, r.repoId),
        eq(releaseTasks.environmentId, r.environmentId),
        eq(releaseTasks.version, from.version),
        eq(releaseTasks.buildCommit, from.commit),
        eq(tickets.projectId, r.projectId!),
        isNull(tickets.deletedAt),
      ),
    )
    .orderBy(desc(sql`${releaseTasks.status} = 'effective'`), desc(releaseTasks.createdAt))
    .limit(1);
  return t ? { id: t.id, no: ticketNo(t.seq) } : null;
}

async function wire(tx: Tx, r: Rollback): Promise<RollbackRow> {
  const [repo] = await tx.select().from(repos).where(eq(repos.id, r.repoId));
  const [env] = await tx.select().from(environments).where(eq(environments.id, r.environmentId));
  const [by] = await tx
    .select({ name: users.displayName })
    .from(users)
    .where(eq(users.id, r.operatorId!));
  const to = r.targetSnapshot as RollbackRow['to'] & {
    changes: RollbackDiffRow[];
    affected_repos: string[];
  };
  return {
    id: r.id,
    repo_id: r.repoId,
    repo_path: repo?.path ?? '',
    environment_id: r.environmentId,
    environment_name: env?.name ?? '',
    status: r.status as RollbackStatus,
    failure: r.failure as RollbackFailure | null,
    error: r.errorRaw,
    method: r.method as RollbackRow['method'],
    command: r.command,
    from: r.beforeSnapshot as RollbackRow['from'],
    to: { revision: to.revision, version: to.version, commit: to.commit },
    changes: to.changes,
    affected_repos: to.affected_repos,
    verification: r.verification as RollbackVerification,
    reason: r.reason,
    operator_id: r.operatorId!,
    operator_name: by?.name ?? '',
    ticket_id: r.ticketId,
    undone_ticket: await undoneTicket(tx, r),
    paused_releases: r.pausedReleases,
    created_at: r.createdAt.toISOString(),
    finished_at: r.finishedAt?.toISOString() ?? null,
  };
}
