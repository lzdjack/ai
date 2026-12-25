// 原单撤回提醒 (M2k-1, docs/06 §3.1, §4.2): a report withdrawn or closed on its platform while the
// ticket is still open. Each collection asks the ticket-source plugin where the open tickets' reports
// stand (plugin.states, outside any transaction) and writes what changed here:
//   withdrawn / closed: tickets.source_recalled_at + kind, the fixers are told once. The running Bot
//                       is never stopped; releases not started yet are refused (assertNotRecalled),
//                       a round still waiting to start stays put.
//   open again:         the warning goes away by itself.
// A fixer decides: 仍然继续修 (kept_*: the warning folds, releases may start) or 取消这张单.
// Tickets already live in production are not watched: closing the report then is the normal end.
import type { SourceRecallRequest, SourceRecallView, SourceState } from '@cloudcraft/core-protocol';
import { and, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  connectors,
  environments,
  releaseTasks,
  ticketAssignees,
  ticketRequests,
  tickets,
  triageResults,
  users,
} from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { reportsOf } from '../repo/request-repo.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { notify } from './notify-service.ts';
import {
  cancelTicket,
  dropWaitingDelivery,
  releaseFacts,
  releaseWaitingTriageRound,
  startWaitingOwnerRound,
  ticketSummary,
} from './ticket-service.ts';

type Ticket = typeof tickets.$inferSelect;

/** Not live in production yet: closing the report then is the normal end. */
const notLive = sql`not exists (
  select 1 from ${releaseTasks}
  join ${environments} on ${environments.id} = ${releaseTasks.environmentId}
  where ${releaseTasks.ticketId} = ${tickets.id}
    and ${releaseTasks.deletedAt} is null
    and ${environments.envTier} = 'production'
    and ${releaseTasks.status} = 'effective')`;
const stillOpen = and(ne(tickets.status, 'done'), isNull(tickets.deletedAt), notLive);

export interface WatchedReport {
  /** the ticket */
  id: string;
  externalId: string;
  /** a report put with a ticket somebody else said first (06 §16.22 第 37 条) */
  joinedId?: string;
}

/** Reports of this connector whose open ticket still depends on them. */
export async function watchedReports(tx: Tx, connectorId: string): Promise<WatchedReport[]> {
  const own = await tx
    .select({ id: tickets.id, externalId: tickets.externalId })
    .from(tickets)
    .where(and(eq(tickets.connectorId, connectorId), isNotNull(tickets.externalId), stillOpen));
  const first = alias(ticketRequests, 'first');
  const joined = await tx
    .select({ id: tickets.id, externalId: ticketRequests.externalId, joinedId: ticketRequests.id })
    .from(ticketRequests)
    .innerJoin(first, eq(first.id, ticketRequests.joinedTo))
    .innerJoin(tickets, eq(tickets.id, first.ticketId))
    .where(
      and(
        eq(ticketRequests.connectorId, connectorId),
        eq(ticketRequests.status, 'joined'),
        isNull(ticketRequests.deletedAt),
        stillOpen,
      ),
    );
  return [...own, ...joined] as WatchedReport[];
}

/**
 * What the plugin said, written onto the reports it was asked about. A ticket is withdrawn when everything
 * it is about was: with a person who said it, or another report still open, it goes on (第 37 条).
 */
export async function applySourceStates(
  tx: Tx,
  ctx: ActorCtx,
  watched: WatchedReport[],
  states: SourceState[],
) {
  const said = new Map(states.map((s) => [s.external_id, s.state]));
  const now = new Date();
  for (const id of new Set(watched.map((w) => w.id))) {
    const asked = new Map(
      watched
        .filter((w) => w.id === id)
        .map((w) => [w.externalId, said.get(w.externalId) ?? 'open'] as const),
    );
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, id)).for('update');
    // done or gone between the pull and now
    if (!t || t.status === 'done' || t.deletedAt) continue;
    const reports = await reportsOf(tx, id);
    let gone = !reports.length || reports.every((r) => !!r.connectorId);
    for (const r of reports) {
      const mine = watched.some((w) => w.joinedId === r.id) || r.connectorId === t.connectorId;
      const state = mine && r.externalId ? asked.get(r.externalId) : undefined;
      const { recalled_at: had, ...same } = r.same ?? {};
      const at =
        state === undefined ? had : state === 'open' ? undefined : (had ?? now.toISOString());
      if (at !== had)
        await updateRow(tx, ctx, ticketRequests, r.id, {
          same: at ? { ...same, recalled_at: at } : same,
        } as never);
      gone &&= !!at;
    }
    const state = [...asked.values()].find((s) => s !== 'open') ?? t.sourceRecallKind;
    if (!gone || !state || (!reports.length && ![...asked.values()].some((s) => s !== 'open'))) {
      // back on the platform: nothing to decide any more
      if (t.sourceRecalledAt) await publishTicket(tx, ctx, await clear(tx, ctx, t));
      continue;
    }
    if (t.sourceRecalledAt && t.sourceRecallKind === state) continue;
    const first = !t.sourceRecalledAt;
    const next = await updateRow(tx, ctx, tickets, t.id, {
      sourceRecalledAt: first ? now : t.sourceRecalledAt,
      sourceRecallKind: state,
      ...(first ? { sourceRecallKeptAt: null, sourceRecallKeptBy: null } : {}),
    } as never);
    await publishTicket(tx, ctx, next);
    if (first) await tellFixers(tx, ctx, next, state as 'recalled' | 'closed', now);
  }
}

const publishTicket = (tx: Tx, ctx: ActorCtx, t: Ticket) =>
  publish(tx, ctx, {
    entity: 'ticket',
    entityId: t.id,
    op: 'upsert',
    rev: t.rev,
    projectId: t.projectId,
    row: ticketSummary(t),
  });

const clear = (tx: Tx, ctx: ActorCtx, t: Ticket) =>
  updateRow(tx, ctx, tickets, t.id, {
    sourceRecalledAt: null,
    sourceRecallKind: null,
    sourceRecallKeptAt: null,
    sourceRecallKeptBy: null,
  } as never);

/** A report handed over again (intake 「原单重新交给 AI」): the earlier warning no longer holds. */
export function clearRecall(tx: Tx, ctx: ActorCtx, t: Ticket) {
  return t.sourceRecalledAt ? clear(tx, ctx, t) : Promise.resolve(t);
}

async function tellFixers(tx: Tx, ctx: ActorCtx, t: Ticket, kind: 'recalled' | 'closed', at: Date) {
  const platform = await platformOf(tx, t);
  const fixers = await tx
    .select({ id: ticketAssignees.userId })
    .from(ticketAssignees)
    .where(eq(ticketAssignees.ticketId, t.id));
  for (const f of fixers)
    await notify(tx, ctx, f.id, {
      eventType: 'source_recalled',
      dedupeKey: `source_recalled:${t.id}:${at.getTime()}`,
      refType: 'ticket',
      refId: t.id,
      title: tr(`notify.source_${kind}.title`, {
        platform,
        no: t.externalKey ?? '',
        title: t.title,
      }),
      body: tr('notify.source_recalled.body'),
    });
}

async function platformOf(tx: Tx, t: Pick<Ticket, 'connectorId'>) {
  if (!t.connectorId) return '';
  const [c] = await tx
    .select({ name: connectors.name })
    .from(connectors)
    .where(eq(connectors.id, t.connectorId));
  return c?.name ?? '';
}

/** A release that has not started yet waits while the warning stands (06 §3.1). */
export function assertNotRecalled(t: Ticket) {
  if (t.sourceRecalledAt && !t.sourceRecallKeptAt)
    throw new ApiFailure(409, 'ticket.source_recalled', {
      kind: t.sourceRecallKind,
      at: t.sourceRecalledAt.toISOString(),
    });
}

/** What the ticket page shows of it. */
export async function sourceRecallOf(tx: Tx, t: Ticket): Promise<SourceRecallView | null> {
  if (!t.sourceRecalledAt) return null;
  const [kept] = t.sourceRecallKeptBy
    ? await tx
        .select({ name: users.displayName })
        .from(users)
        .where(eq(users.id, t.sourceRecallKeptBy))
    : [];
  return {
    kind: t.sourceRecallKind as SourceRecallView['kind'],
    at: t.sourceRecalledAt.toISOString(),
    kept_by_name: kept?.name ?? null,
    kept_at: t.sourceRecallKeptAt?.toISOString() ?? null,
    platform: await platformOf(tx, t),
  };
}

/**
 * 仍然继续修 / 取消这张单: only a fixer of the ticket, only while the warning stands. Cancelling does
 * what giving a ticket back does (the running round stops, the ticket closes as cancelled) and, like
 * 修复完成, stops a delivery that waits for someone; a release on its way has to end first.
 */
export function decideSourceRecall(
  db: Db,
  userId: string,
  ws: string,
  ticketId: string,
  req: SourceRecallRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const [t] = await tx
      .select()
      .from(tickets)
      .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)))
      .for('update');
    if (!t) throw new ApiFailure(404, 'ticket.not_found');
    const [mine] = await tx
      .select({ id: ticketAssignees.id })
      .from(ticketAssignees)
      .where(and(eq(ticketAssignees.ticketId, t.id), eq(ticketAssignees.userId, userId)));
    if (!mine) throw new ApiFailure(403, 'review.not_assignee');
    if (!t.sourceRecalledAt || t.status === 'done')
      throw new ApiFailure(409, 'ticket.source_recall_none');
    if (req.decision === 'keep') {
      // the same click from another device
      if (t.sourceRecallKeptAt) return;
      const next = await updateRow(tx, ctx, tickets, t.id, {
        sourceRecallKeptAt: new Date(),
        sourceRecallKeptBy: userId,
      } as never);
      let started = await startWaitingOwnerRound(tx, ctx, t.id);
      if (!started) {
        const [activeTriage] = await tx
          .select({ id: triageResults.id })
          .from(triageResults)
          .where(
            and(
              eq(triageResults.ticketId, t.id),
              sql`${triageResults.status} in ('queued', 'running')`,
              isNull(triageResults.deletedAt),
            ),
          )
          .limit(1);
        if (!activeTriage) started = await releaseWaitingTriageRound(tx, ctx, t.id);
      }
      if (!started) await publishTicket(tx, ctx, next);
      return;
    }
    if ((await releaseFacts(tx, t.id)).releasing)
      throw new ApiFailure(409, 'ticket.cancel_releasing');
    await dropWaitingDelivery(tx, ctx, t.id);
    await cancelTicket(tx, ctx, t, {
      said: {
        by: userId,
        reason: tr(`notify.request_dropped.recall_${t.sourceRecallKind ?? 'closed'}`),
      },
    });
  });
}
