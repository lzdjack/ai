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
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  connectors,
  environments,
  releaseTasks,
  ticketAssignees,
  tickets,
  triageResults,
  users,
} from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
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

/** Open tickets of this connector whose report still matters: not done, not live in production. */
export function watchedTickets(tx: Tx, connectorId: string) {
  return tx
    .select()
    .from(tickets)
    .where(
      and(
        eq(tickets.connectorId, connectorId),
        isNotNull(tickets.externalId),
        ne(tickets.status, 'done'),
        isNull(tickets.deletedAt),
        sql`not exists (
          select 1 from ${releaseTasks}
          join ${environments} on ${environments.id} = ${releaseTasks.environmentId}
          where ${releaseTasks.ticketId} = ${tickets.id}
            and ${releaseTasks.deletedAt} is null
            and ${environments.envTier} = 'production'
            and ${releaseTasks.status} = 'effective')`,
      ),
    );
}

/** What the plugin said, written onto the tickets it was asked about. */
export async function applySourceStates(
  tx: Tx,
  ctx: ActorCtx,
  watched: Pick<Ticket, 'id' | 'externalId'>[],
  states: SourceState[],
) {
  const said = new Map(states.map((s) => [s.external_id, s.state]));
  for (const w of watched) {
    const state = said.get(w.externalId!) ?? 'open';
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, w.id)).for('update');
    // done or gone between the pull and now
    if (!t || t.status === 'done' || t.deletedAt) continue;
    if (state === 'open') {
      if (!t.sourceRecalledAt) continue;
      // back on the platform: nothing to decide any more
      await publishTicket(tx, ctx, await clear(tx, ctx, t));
      continue;
    }
    if (t.sourceRecalledAt && t.sourceRecallKind === state) continue;
    const first = !t.sourceRecalledAt;
    const at = new Date();
    const next = await updateRow(tx, ctx, tickets, t.id, {
      sourceRecalledAt: first ? at : t.sourceRecalledAt,
      sourceRecallKind: state,
      ...(first ? { sourceRecallKeptAt: null, sourceRecallKeptBy: null } : {}),
    } as never);
    await publishTicket(tx, ctx, next);
    if (first) await tellFixers(tx, ctx, next, state, at);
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
    await cancelTicket(tx, ctx, t);
  });
}
