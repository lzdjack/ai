// SQL for executors and their leases (docs/06 §2.12, §5.3a). Every function runs inside a runner
// transaction (withRunnerTx / withEnrollTx), so RLS keeps it to the runner's workspace.
import crypto from 'node:crypto';
import type {
  ModuleService,
  RunnerComputerSlots,
  RunnerHost,
  RunnerPluginState,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { flowInstances, nodeRuns, runners, workItems } from '../db/schema/index.ts';

export const leaseOwner = (runnerId: string) => `runner:${runnerId}`;

/** an executor counts as online while its last heartbeat is this fresh */
export const HEARTBEAT_FRESH = sql`r.last_heartbeat_at > now() - interval '1 minute'`;

type ExecutorPlugin = NonNullable<ModuleService['executor']>;

/**
 * What an executor starts a plugin's service with, named (M3t): the installed version, the notes' run
 * and port, and the sealed environment with its key epoch. A new one restarts the service.
 */
export const pluginRevision = (
  moduleId: string,
  version: string,
  deploy: { run: string; port: number; hosts: string[] },
  secret: { id: string; keyEpoch: number } | null,
) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify([moduleId, version, deploy, secret?.id ?? null, secret?.keyEpoch]))
    .digest('hex')
    .slice(0, 32);

/**
 * How the plugin services some executors run are doing (M3t): each executor's name, whether it is
 * connected, and the services as its last heartbeat reported them. A report on another revision than
 * the one now asked for is old: starting until the executor reports the new one.
 */
export async function executorsSeen(
  tx: Tx,
  mods: { runnerId: string; moduleId: string; revision: string | null }[],
) {
  const ids = mods.map((m) => m.runnerId);
  const wanted = new Map(mods.map((m) => [`${m.runnerId}/${m.moduleId}`, m.revision]));
  const rows = ids.length
    ? await tx
        .select({
          id: runners.id,
          name: runners.name,
          online: sql<boolean>`coalesce(${runners.status} = 'online'
            and ${runners.lastHeartbeatAt} > now() - interval '1 minute', false)`,
          plugins: sql<RunnerPluginState[] | null>`${runners.host}->'plugins'`,
          seen: runners.lastHeartbeatAt,
        })
        .from(runners)
        .where(and(inArray(runners.id, [...new Set(ids)]), sql`${runners.deletedAt} is null`))
    : [];
  const by = new Map(rows.map((r) => [r.id, r]));
  /** a plugin's service on one of them: offline while it is not connected, starting until reported */
  return (runnerId: string, moduleId: string): ExecutorPlugin => {
    const r = by.get(runnerId);
    const last_seen_at = r?.seen ? new Date(r.seen).toISOString() : null;
    if (!r?.online)
      return { id: runnerId, name: r?.name ?? '', state: 'offline', error: null, last_seen_at };
    const revision = wanted.get(`${runnerId}/${moduleId}`) ?? null;
    const p = (r.plugins ?? []).find(
      (x) => x.module_id === moduleId && (revision === null || x.revision === revision),
    );
    return {
      id: r.id,
      name: r.name,
      state: p?.state ?? 'starting',
      error: p?.error ?? null,
      last_seen_at,
    };
  };
}

/** The executors a plugin's service may be run on (M3t): code executors that are not unbound. */
export async function pluginExecutors(tx: Tx) {
  return tx
    .select({
      id: runners.id,
      name: runners.name,
      online: sql<boolean>`coalesce(${runners.status} = 'online'
        and ${runners.lastHeartbeatAt} > now() - interval '1 minute', false)`,
    })
    .from(runners)
    .where(
      and(
        sql`${runners.deletedAt} is null`,
        sql`${runners.status} <> 'revoked'`,
        sql`'bot' = any(${runners.runnerRoles})`,
      ),
    )
    .orderBy(runners.name);
}

/** How one plugin service an executor runs is doing (M3t). */
export const executorPluginState = async (
  tx: Tx,
  runnerId: string,
  moduleId: string,
  revision: string | null,
) => (await executorsSeen(tx, [{ runnerId, moduleId, revision }]))(runnerId, moduleId);

/**
 * Whether a release executor would take a step now (online, not draining) and, either way, the one
 * seen last: what a page shows instead of waiting for nobody.
 */
export async function releaseExecutorState(tx: Tx) {
  const r = await tx.execute<{ name: string; last_heartbeat_at: Date | null; ready: boolean }>(sql`
    select r.name, r.last_heartbeat_at,
           coalesce(r.status = 'online' and not r.drain_mode and ${HEARTBEAT_FRESH}, false) as ready
      from runners r
     where r.deleted_at is null and r.status <> 'revoked' and 'release' = any(r.runner_roles)
     order by 3 desc, r.last_heartbeat_at desc nulls last
     limit 1`);
  const x = r.rows[0];
  return {
    online: x?.ready ?? false,
    last_name: x?.name ?? null,
    last_seen_at: x?.last_heartbeat_at ? new Date(x.last_heartbeat_at).toISOString() : null,
  };
}

export async function getRunner(tx: Tx, runnerId: string) {
  const [r] = await tx.select().from(runners).where(eq(runners.id, runnerId));
  return r!;
}

/** Whether the transaction's workspace is a personal space (a personal executor works only there, M3j). */
export async function inPersonalSpace(tx: Tx) {
  const r = await tx.execute<{ personal: boolean }>(sql`
    select kind = 'personal' as personal from workspaces
     where id = current_setting('app.current_workspace_id', true)::uuid`);
  return r.rows[0]?.personal === true;
}

/** Heartbeat: not an event-worthy change (runners has no leak probe). */
export async function touchRunner(tx: Tx, runnerId: string, host?: RunnerHost) {
  await tx
    .update(runners)
    .set({ lastHeartbeatAt: sql`now()`, ...(host ? { host } : {}) })
    .where(eq(runners.id, runnerId));
}

/** Extends the given leases held by this runner; returns the ids that were extended. */
export async function renewLeases(
  tx: Tx,
  runnerId: string,
  leases: { work_item_id: string; lease_token: string }[],
  seconds: number,
): Promise<Set<string>> {
  const renewed = new Set<string>();
  for (const l of leases) {
    const rows = await tx
      .update(workItems)
      .set({
        leaseExpiresAt: sql`now() + make_interval(secs => ${seconds})`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(workItems.id, l.work_item_id),
          eq(workItems.leaseToken, l.lease_token),
          eq(workItems.leaseOwner, leaseOwner(runnerId)),
          eq(workItems.status, 'leased'),
          sql`${workItems.leaseExpiresAt} > now()`,
        ),
      )
      .returning({ id: workItems.id });
    if (rows[0]) renewed.add(rows[0].id);
  }
  return renewed;
}

/**
 * Leases due items of one kind to this runner; committed when the request's transaction ends.
 * With flowId, only that flow's items (the next step of a segment the runner is working on).
 */
export async function claimForRunner(
  tx: Tx,
  o: { runnerId: string; kind: string; limit: number; seconds: number; flowId?: string },
) {
  if (o.limit <= 0) return [];
  const r = await tx.execute<{ id: string }>(sql`
    with due as (
      select id from work_items
      where status = 'queued' and run_after <= now() and kind = ${o.kind}
        ${o.flowId ? sql`and payload->>'flow_instance_id' = ${o.flowId}` : sql``}
      order by run_after
      limit ${o.limit}
      for update skip locked
    )
    update work_items w
    set status = 'leased', lease_token = gen_random_uuid(), lease_owner = ${leaseOwner(o.runnerId)},
        lease_expires_at = now() + make_interval(secs => ${o.seconds}),
        fence = w.fence + 1, attempts = w.attempts + 1, updated_at = now()
    from due where w.id = due.id
    returning w.id`);
  if (r.rows.length === 0) return [];
  return tx
    .select()
    .from(workItems)
    .where(
      inArray(
        workItems.id,
        r.rows.map((x) => x.id),
      ),
    );
}

export async function getNodeRunWithFlow(tx: Tx, nodeRunId: string) {
  const [row] = await tx
    .select({ run: nodeRuns, flow: flowInstances })
    .from(nodeRuns)
    .innerJoin(flowInstances, eq(flowInstances.id, nodeRuns.flowInstanceId))
    .where(eq(nodeRuns.id, nodeRunId));
  return row!;
}

/** Locks the flow a work item belongs to. */
export async function lockFlowOfWork(tx: Tx, workItemId: string) {
  await tx.execute(sql`
    select f.id from flow_instances f
      join work_items w on f.id = (w.payload->>'flow_instance_id')::uuid
     where w.id = ${workItemId}
       for update of f`);
}

/** The work item behind a write-back, locked; null unless this runner still holds that lease. */
export async function lockHeldLease(
  tx: Tx,
  runnerId: string,
  l: { work_item_id: string; lease_token: string; fence: number },
) {
  const [w] = await tx
    .select({ item: workItems, live: sql<boolean>`${workItems.leaseExpiresAt} > now()` })
    .from(workItems)
    .where(eq(workItems.id, l.work_item_id))
    .for('update');
  const ok =
    w &&
    w.live &&
    w.item.status === 'leased' &&
    w.item.leaseToken === l.lease_token &&
    w.item.leaseOwner === leaseOwner(runnerId) &&
    w.item.fence === l.fence;
  return ok ? w.item : null;
}

/** The workspace's executors (not revoked first, newest first) with their live leases counted. */
export async function listRunnerRows(tx: Tx) {
  const r = await tx.execute<{
    id: string;
    name: string;
    scope: 'personal' | 'team' | 'cloud';
    runner_roles: string[];
    status: 'pending' | 'online' | 'revoked';
    drain_mode: boolean;
    last_heartbeat_at: Date | null;
    online: boolean;
    running_steps: number;
    running_tickets: string[];
    running: {
      no: string | null;
      node_key: string;
      node_kind: string;
      nodes: { key: string; title?: string }[] | null;
    }[];
    drain: { by: string | null; at: string } | null;
    host: RunnerHost | null;
    computer_slots: RunnerComputerSlots | null;
    running_computers: RunnerComputerSlots;
    enroll_expires_at: Date | null;
    rev: number;
  }>(sql`
    with comp as (
      select runner_id, personal, task
        from sys_runner_computer_counts(current_setting('app.current_workspace_id', true)::uuid)
    )
    select r.id, r.name, r.scope, r.runner_roles, r.status, r.drain_mode, r.last_heartbeat_at, r.rev,
           r.host, r.computer_slots, r.enroll_expires_at,
           json_build_object(
             'personal', coalesce(comp.personal, 0),
             'task', coalesce(comp.task, 0)
           ) as running_computers,
           (select coalesce(array_agg(distinct t.no) filter (where t.no is not null), '{}') from work_items w
              join flow_instances f on f.id = (w.payload->>'flow_instance_id')::uuid
              join tickets t on t.id = f.ticket_id
             where w.status = 'leased' and w.lease_expires_at > now()
               and w.lease_owner = ${leaseOwner('')} || r.id::text) as running_tickets,
           (select coalesce(json_agg(json_build_object(
                     'no', t.no, 'node_key', n.node_key, 'node_kind', n.node_kind,
                     'nodes', f.plan->'nodes') order by n.started_at), '[]') from work_items w
              join node_runs n on n.id = (w.payload->>'node_run_id')::uuid
              join flow_instances f on f.id = n.flow_instance_id
              left join tickets t on t.id = f.ticket_id
             where w.status = 'leased' and w.lease_expires_at > now()
               and w.lease_owner = ${leaseOwner('')} || r.id::text) as running,
           case when r.drain_mode then
             (select json_build_object('by', u.display_name, 'at', e.created_at) from events e
                left join users u on u.id = e.actor_user_id
               where e.entity_type = 'runners' and e.entity_id = r.id
                 and 'drain_mode' = any(e.changed_fields)
               order by e.seq desc limit 1) end as drain,
           coalesce(${HEARTBEAT_FRESH}, false) as online,
           (select count(*)::int from work_items w
             where w.status = 'leased' and w.lease_expires_at > now()
               and w.lease_owner = ${leaseOwner('')} || r.id::text) as running_steps
      from runners r
      left join comp on comp.runner_id = r.id
     where r.deleted_at is null
     order by r.status = 'revoked', r.created_at desc`);
  return r.rows;
}

/** The steps an executor ran lately, newest first. */
export async function listRunnerSteps(tx: Tx, runnerId: string, limit: number) {
  const r = await tx.execute<{
    id: string;
    no: string | null;
    ticket_id: string | null;
    node_key: string;
    node_kind: string;
    plan: { nodes?: { key: string; title?: string }[] };
    status: string;
    started_at: Date | null;
    finished_at: Date | null;
    error_raw: string | null;
  }>(sql`
    select n.id, t.no, t.id as ticket_id, n.node_key, n.node_kind, f.plan, n.status,
           n.started_at, n.finished_at, n.error_raw
      from node_runs n
      join flow_instances f on f.id = n.flow_instance_id
      left join tickets t on t.id = f.ticket_id
     where n.executor_id = ${runnerId}
     order by n.created_at desc
     limit ${limit}`);
  return r.rows;
}
