// Events for plugins (docs/06 §12.3). A business write queues, in its own transaction, one outbox row
// and one `outbox_deliver` work item per subscriber; nothing of a plugin runs there. cc-sys delivers
// them apart from everything else it does: each attempt is one thread (plugin-worker.ts) with a time
// limit, under a lease that is at the same time the plugin's credential for the Host API. A failed or
// late attempt is tried again later, a limited number of times; the ticket never waits for it.
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  subscribedEvents,
  type DeliveryCard,
  type HostAccess,
  type HostEvent,
  type HostEventTopic,
  type PluginCall,
  type PluginResourceRequest,
  type PluginViewRequest,
} from '@cloudcraft/core-protocol';
import { eq, sql } from 'drizzle-orm';
import { withLeaseTx, type ActorCtx, type Db, type Lease, type Tx } from '../db/client.ts';
import { outbox, workItems, workspaceModules } from '../db/schema/index.ts';
import { redact } from '../db/write.ts';
import { claimWork, completeWork, enqueueOutbox, enqueueWork } from '../orchestrator/queue.ts';
import type { ModuleCode } from './custom-plugins.ts';
import { manifestOf, moduleRows, scopesOf, type ModuleEntity } from './module-keys.ts';
import { runServed } from './served-modules.ts';
import { settingsFor } from './plugin-settings-service.ts';
import type { SourceSettings } from './source-service.ts';

export const OUTBOX_DELIVER = 'outbox_deliver';

export interface PluginSettings {
  /** where a plugin reaches the Host API, e.g. http://127.0.0.1:4710/v1/host */
  hostUrl: string;
  /**
   * the same as a company's MCP service reaches it, from its own machine (CC_HOST_PUBLIC_URL, M2t-2);
   * hostUrl when left out
   */
  hostPublicUrl?: string;
  /** one attempt, loading the plugin included */
  timeoutMs: number;
  /** attempts per event and subscriber */
  attempts: number;
  /** wait before the second attempt; doubled for each one after */
  retrySeconds: number;
  /** attempts running at the same time */
  concurrency: number;
  memoryMb: number;
  /** a step of a flow or a craft slot */
  stepTimeoutMs: number;
  /** times such a step is handed over, the first included */
  stepAttempts: number;
}

// ---------- queueing ----------

interface StoredEvent {
  module_id: string;
  event: Omit<HostEvent, 'id'>;
}

/** The delivered commits of a round, as events carry them. */
export const reposOf = (card: DeliveryCard | null): HostEvent['repos'] =>
  (card?.repos ?? []).map((r) => ({ repo: r.repo, branch: r.branch, commit_sha: r.head_sha }));

const subscribes = (m: ModuleEntity, topic: string) =>
  m.status === 'enabled' &&
  subscribedEvents(manifestOf(m)).includes(topic) &&
  scopesOf(m).includes('tickets:read');

/** Queues the event for every plugin subscribed to it, with the write it tells about. */
export async function emitEvent(
  tx: Tx,
  ctx: ActorCtx,
  topic: HostEventTopic,
  e: Pick<
    HostEvent,
    'project_id' | 'ticket_id' | 'ticket_no' | 'round_no' | 'repos' | 'reason_code'
  >,
): Promise<void> {
  for (const m of await moduleRows(tx)) {
    // a plugin is not told about what it did itself
    if (m.moduleId === ctx.moduleId || !subscribes(m, topic)) continue;
    const stored: StoredEvent = {
      module_id: m.moduleId,
      event: {
        ...e,
        topic,
        occurred_at: new Date().toISOString(),
        workspace_id: ctx.workspaceId,
        actor: { user_id: ctx.actorUserId, module_id: ctx.moduleId ?? null },
      },
    };
    const id = await enqueueOutbox(tx, ctx, topic, { ...stored });
    await enqueueWork(tx, ctx, deliverySpec(id));
  }
}

const deliverySpec = (id: string, runAfter?: Date) => ({
  kind: OUTBOX_DELIVER,
  singletonKey: `outbox:${id}`,
  payload: { outbox_id: id },
  runAfter,
});

/** The event a held `outbox_deliver` lease is about, with its subscriber; null when there is none. */
export async function eventOfLease(tx: Tx, workItemId: string) {
  const [row] = await tx
    .select({ event: outbox, kind: workItems.kind })
    .from(workItems)
    .innerJoin(outbox, sql`${outbox.id} = (${workItems.payload}->>'outbox_id')::uuid`)
    .where(eq(workItems.id, workItemId));
  if (row?.kind !== OUTBOX_DELIVER) return null;
  const stored = row.event.payload as StoredEvent;
  const [m] = await tx
    .select()
    .from(workspaceModules)
    .where(eq(workspaceModules.moduleId, stored.module_id));
  return m ? { row: row.event, event: stored.event, module: m } : null;
}

// ---------- the credential of one delivery ----------

export const tokenOf = (l: Lease) => `${l.workItemId}.${l.leaseToken}`;

/** The lease a Host API credential stands for; whether it still holds is app_enter_lease's to say. */
export function leaseOfToken(token: string): Lease | null {
  const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
  const m = new RegExp(`^(${uuid})\\.(${uuid})$`).exec(token);
  return m ? { workspaceId: '', workItemId: m[1]!, leaseToken: m[2]!, fence: 0 } : null;
}

// ---------- delivering (cc-sys) ----------

/** Runs the handler of an event or a call in a thread. Never throws, always in time. */
/** A plugin's own code at work, wherever it runs: as runPlugin answers. */
export const runCode = (
  o: { timeoutMs: number; memoryMb: number },
  code: ModuleCode,
  work: { call: PluginCall } | { view: PluginViewRequest } | { resource: PluginResourceRequest },
  host: HostAccess,
) =>
  code.kind === 'thread'
    ? runPlugin(o, code.entry, work, host)
    : runServed({ ...code.served, timeoutMs: o.timeoutMs }, work, host);

export function runPlugin(
  o: { timeoutMs: number; memoryMb: number },
  specifier: string,
  work:
    | { event: HostEvent }
    | { call: PluginCall }
    | { view: PluginViewRequest }
    | { resource: PluginResourceRequest },
  host: HostAccess,
): Promise<{ error: string | null; result?: unknown }> {
  return new Promise((resolve) => {
    const w = new Worker(path.join(import.meta.dirname, 'plugin-worker.ts'), {
      workerData: { specifier, ...work, host },
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: o.memoryMb },
    });
    const done = (error: string | null, result?: unknown) => {
      clearTimeout(timer);
      resolve({ error, result });
      void w.terminate();
    };
    const timer = setTimeout(() => done(`no answer within ${o.timeoutMs} ms`), o.timeoutMs);
    // what a plugin prints is not the server's log
    w.stdout.resume();
    w.stderr.resume();
    w.on('message', (m: { ok: boolean; error?: string; result?: unknown }) =>
      done(m.ok ? null : (m.error ?? '?'), m.result),
    );
    w.on('error', (e: unknown) => done(e instanceof Error ? e.message : String(e)));
    w.on('exit', (code) => done(`the plugin's thread exited with ${code}`));
  });
}

async function deliverOne(db: Db, s: SourceSettings, o: PluginSettings, lease: Lease) {
  const job = await withLeaseTx(db, lease, async (tx) => {
    const x = await eventOfLease(tx, lease.workItemId);
    const entry = x && s.moduleEntries?.get(x.module.moduleId);
    // disabled, uninstalled or no longer subscribed since: the event is not for it any more
    if (!x || !entry || x.row.deliveredAt || !subscribes(x.module, x.row.topic)) {
      await completeWork(tx, lease, 'failed', 'the plugin does not take this event any more');
      return null;
    }
    const settings = await settingsFor(tx, s.masterKey, x.module, x.event.project_id, null);
    return { event: { ...x.event, id: x.row.id }, entry, settings };
  });
  if (!job) return;
  const { error } = await runPlugin(
    o,
    job.entry,
    { event: job.event },
    { url: o.hostUrl, token: tokenOf(lease), settings: job.settings },
  );
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const [row] = await tx
      .update(outbox)
      .set({
        attempts: sql`${outbox.attempts} + 1`,
        deliveredAt: error === null ? sql`now()` : null,
        updatedAt: sql`now()`,
      })
      .where(eq(outbox.id, job.event.id))
      .returning({ attempts: outbox.attempts });
    if (error === null) return completeWork(tx, lease, 'done');
    await completeWork(tx, lease, 'failed', (redact(error) as string).slice(0, 500));
    const n = row!.attempts;
    if (n < o.attempts)
      await enqueueWork(
        tx,
        ctx,
        deliverySpec(job.event.id, new Date(Date.now() + o.retrySeconds * 1000 * 2 ** (n - 1))),
      );
  });
}

/**
 * Takes up to `free` due deliveries and starts them; returns them running. A slow plugin keeps only
 * the places of its own attempts, the caller goes on.
 */
export async function startOutboxDeliveries(
  db: Db,
  s: SourceSettings,
  o: PluginSettings,
  owner: string,
  free: number,
): Promise<Promise<void>[]> {
  if (free <= 0) return [];
  const leases = await claimWork(db, {
    kinds: [OUTBOX_DELIVER],
    limit: free,
    owner,
    // the plugin's time and writing down the outcome
    leaseSeconds: Math.ceil(o.timeoutMs / 1000) + 30,
  });
  return leases.map((l) => deliverOne(db, s, o, l));
}
