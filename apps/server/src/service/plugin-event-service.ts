// Events for plugins (docs/06 §12.3). A business write queues, in its own transaction, one outbox row
// and one `outbox_deliver` work item per subscriber; nothing of a plugin runs there. cc-sys delivers
// them apart from everything else it does: each attempt is one call of the plugin's event tool at its
// MCP service (served-modules.ts, the same for every remote plugin) with a time limit, under a lease that is at the same time
// the plugin's credential for the Host API. A failed or late attempt is tried again later, a limited
// number of times; the ticket never waits for it.
import {
  subscribedEvents,
  type NEED_EVENTS,
  type DeliveryCard,
  type HostEvent,
  type HostEventTopic,
} from '@cloudcraft/core-protocol';
import { eq, sql } from 'drizzle-orm';
import { withLeaseTx, type ActorCtx, type Db, type Lease, type Tx } from '../db/client.ts';
import { outbox, tickets, workItems, workspaceModules } from '../db/schema/index.ts';
import { redact } from '../db/write.ts';
import { claimWork, completeWork, enqueueOutbox, enqueueWork } from '../orchestrator/queue.ts';
import { isRemote, reachFor, targetsOf } from './custom-plugins.ts';
import { ApiFailure } from './errors.ts';
import { manifestOf, moduleRows, scopesOf, type ModuleEntity } from './module-keys.ts';
import type { Hop } from './plugin-links.ts';
import { runServed } from './served-modules.ts';
import { settingsFor } from './plugin-settings-service.ts';
import type { SourceSettings } from './source-service.ts';
import { ticketNo } from './ticket-service.ts';

export const OUTBOX_DELIVER = 'outbox_deliver';

export interface PluginSettings {
  /** where a plugin reaches the Host API, e.g. http://127.0.0.1:4710/v1/host */
  hostUrl: string;
  /**
   * the same as a company's MCP service reaches it, from its own machine (CC_HOST_PUBLIC_URL, M2t-2);
   * hostUrl when left out
   */
  hostPublicUrl?: string;
  /** one attempt */
  timeoutMs: number;
  /** attempts per event and subscriber */
  attempts: number;
  /** wait before the second attempt; doubled for each one after */
  retrySeconds: number;
  /** attempts running at the same time */
  concurrency: number;
  /** a step of a flow or a craft slot */
  stepTimeoutMs: number;
  /** times such a step is handed over, the first included */
  stepAttempts: number;
  /** how long a chat waits for a call before it goes on in the background (docs/10 §12.6) */
  chatWaitMs?: number;
}

// ---------- queueing ----------

interface StoredEvent {
  module_id: string;
  event: Omit<HostEvent, 'id'>;
  /** what led to it, when plugins did (docs/10 §7.5): what its receiver does goes on from there */
  chain?: Hop[];
}

/** The delivered commits of a round, as events carry them. */
export const reposOf = (card: DeliveryCard | null): HostEvent['repos'] =>
  (card?.repos ?? []).map((r) => ({ repo: r.repo, branch: r.branch, commit_sha: r.head_sha }));

const subscribes = (m: ModuleEntity, e: Omit<HostEvent, 'id'>) =>
  m.status === 'enabled' &&
  // about its own need: it still has it, nothing is subscribed to
  (e.need
    ? !!manifestOf(m).needs?.some((n) => n.key === e.need)
    : subscribedEvents(manifestOf(m)).includes(e.topic) && scopesOf(m).includes('tickets:read'));

const queueEvent = async (tx: Tx, ctx: ActorCtx, stored: StoredEvent) => {
  const id = await enqueueOutbox(tx, ctx, stored.event.topic, { ...stored });
  await enqueueWork(tx, ctx, deliverySpec(id));
};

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
  const event = {
    ...e,
    topic,
    occurred_at: new Date().toISOString(),
    workspace_id: ctx.workspaceId,
    actor: { user_id: ctx.actorUserId, module_id: ctx.moduleId ?? null },
  };
  for (const m of await moduleRows(tx))
    // a plugin is not told about what it did itself
    if (m.moduleId !== ctx.moduleId && subscribes(m, event))
      await queueEvent(tx, ctx, { module_id: m.moduleId, event });
}

/**
 * Tells one plugin about its own need (docs/10 §7.5). Whose plugin it came from is not said: a plugin
 * never knows who does what it needs.
 */
export async function emitNeed(
  tx: Tx,
  ctx: ActorCtx,
  moduleId: string,
  e: {
    topic: (typeof NEED_EVENTS)[number];
    need: string;
    projectId: string;
    ticketId: string | null;
    userId: string | null;
    chain: Hop[];
    request?: HostEvent['request'];
  },
): Promise<void> {
  const target = (await targetsOf(tx))(moduleId);
  if (!isRemote(target) || !target.module.event) return;
  const [t] = e.ticketId ? await tx.select().from(tickets).where(eq(tickets.id, e.ticketId)) : [];
  await queueEvent(tx, ctx, {
    module_id: moduleId,
    chain: e.chain,
    event: {
      topic: e.topic,
      occurred_at: new Date().toISOString(),
      workspace_id: ctx.workspaceId,
      project_id: e.projectId,
      ticket_id: t?.id ?? '',
      ticket_no: t ? ticketNo(t.seqNo) : '',
      round_no: t?.currentRound ?? 0,
      repos: [],
      actor: { user_id: e.userId, module_id: null },
      need: e.need,
      ...(e.request ? { request: e.request } : {}),
    },
  });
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
  return m ? { row: row.event, event: stored.event, module: m, chain: stored.chain ?? [] } : null;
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

async function deliverOne(db: Db, s: SourceSettings, o: PluginSettings, lease: Lease) {
  const job = await withLeaseTx(db, lease, async (tx) => {
    const x = await eventOfLease(tx, lease.workItemId);
    const code = x && (await targetsOf(tx))(x.module.moduleId);
    // disabled, uninstalled, no longer subscribed or reached since: the event is not for it any more
    if (!x || !isRemote(code) || x.row.deliveredAt || !subscribes(x.module, x.event)) {
      await completeWork(tx, lease, 'failed', 'the plugin does not take this event any more');
      return null;
    }
    const settings = await settingsFor(tx, s.masterKey, x.module, x.event.project_id, null);
    try {
      // in the name of who did what the event tells about (a service that signs for a person)
      const reach = await reachFor(
        tx,
        s.masterKey,
        x.event.workspace_id,
        x.module.moduleId,
        code,
        settings,
        x.event.actor.user_id,
      );
      return { event: { ...x.event, id: x.row.id }, module: code.module, reach, settings };
    } catch (e) {
      if (!(e instanceof ApiFailure)) throw e;
      await completeWork(tx, lease, 'failed', `plugin_refused:${e.code}`);
      return null;
    }
  });
  if (!job) return;
  const { error } = await runServed(
    { target: job.reach, timeoutMs: o.timeoutMs, module: job.module },
    { event: job.event },
    { url: o.hostPublicUrl ?? o.hostUrl, token: tokenOf(lease), settings: job.settings },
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
