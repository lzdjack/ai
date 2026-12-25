// 待原平台确认, the daily reminder (docs/05 step 13; 06 §2.9 work item `digest`, §3.7): once a day, at
// the person's digest hour in their own time zone, whoever still has approved tickets to confirm on
// their source platform gets one notice counting them. Every workspace has one `digest` item; it looks
// on the quarter hour, so zones a half or three-quarter hour off UTC are told on time too.
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { ActorCtx, Db, Lease, Tx } from '../db/client.ts';
import { dbNow, withLeaseTx } from '../db/client.ts';
import {
  connectors,
  platformConfirms,
  ticketAssignees,
  tickets,
  workspaceMembers,
} from '../db/schema/index.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { tr } from './i18n.ts';
import { localDate, localMinutes, notify, prefsOf } from './notify-service.ts';
import { ticketNo, sourceReports } from './ticket-service.ts';
import { reportsOfTickets } from '../repo/request-repo.ts';

export const DIGEST = 'digest';
const EVERY_MS = 15 * 60_000;
/** tickets named in the notice; the rest are in the list's 待原平台确认 group */
const NAMED = 3;

/** One digest item per workspace that has none queued. */
export async function ensureDigests(db: Db) {
  await db.pool.query('select sys_ensure_workspace_item($1)', [DIGEST]);
}

export async function runDigests(db: Db, owner: string) {
  const leases = await claimWork(db, { kinds: [DIGEST], limit: 50, owner, leaseSeconds: 60 });
  for (const lease of leases) await digestWorkspace(db, lease);
}

async function digestWorkspace(db: Db, lease: Lease) {
  await withLeaseTx(db, lease, async (tx, ctx) => {
    // the database's clock: what it is compared with (when the confirm was asked) was written by it
    await remind(tx, ctx, await dbNow(tx));
    await completeWork(tx, lease, 'done');
    await enqueueWork(tx, ctx, {
      kind: DIGEST,
      singletonKey: DIGEST,
      runAfter: new Date((Math.floor(Date.now() / EVERY_MS) + 1) * EVERY_MS),
    });
  });
}

async function remind(tx: Tx, ctx: ActorCtx, now: Date) {
  const rows = await tx
    .select({
      userId: ticketAssignees.userId,
      t: tickets,
      connectorId: platformConfirms.connectorId,
      externalId: platformConfirms.externalId,
      platform: connectors.name,
      since: platformConfirms.createdAt,
    })
    .from(platformConfirms)
    .innerJoin(tickets, eq(tickets.id, platformConfirms.ticketId))
    .innerJoin(connectors, eq(connectors.id, platformConfirms.connectorId))
    .innerJoin(ticketAssignees, eq(ticketAssignees.ticketId, tickets.id))
    .innerJoin(workspaceMembers, eq(workspaceMembers.userId, ticketAssignees.userId))
    .where(
      and(
        eq(platformConfirms.status, 'pending'),
        isNull(platformConfirms.deletedAt),
        // the same tickets the list groups under 待原平台确认
        eq(tickets.status, 'approved'),
        isNull(tickets.deletedAt),
        isNull(ticketAssignees.deletedAt),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    )
    .orderBy(asc(platformConfirms.createdAt));
  const reports = await reportsOfTickets(tx, [...new Set(rows.map((r) => r.t.id))]);
  // each report by its own number on its platform (06 §16.22 第 38 条)
  const keyOf = (r: (typeof rows)[number]) =>
    sourceReports(r.t, reports.get(r.t.id) ?? []).get(`${r.connectorId}:${r.externalId}`)?.key;
  for (const userId of new Set(rows.map((r) => r.userId))) {
    const mine = rows.filter((r) => r.userId === userId);
    const p = await prefsOf(tx, userId);
    if (!p.digestEnabled) continue;
    const late = localMinutes(p.timezone, now) - p.digestHour * 60;
    if (late < 0) continue;
    // approved after today's digest hour: tomorrow's
    const cut = now.getTime() - late * 60_000;
    const due = mine.filter((r) => r.since.getTime() <= cut);
    if (!due.length) continue;
    const named = due.slice(0, NAMED).map((r) =>
      tr('notify.platform_confirm.item', {
        platform: r.platform,
        no: keyOf(r) ?? ticketNo(r.t.seqNo),
        title: r.t.title,
      }),
    );
    const left = due.length - named.length;
    await notify(tx, ctx, userId, {
      eventType: 'platform_confirm',
      dedupeKey: `platform_confirm:${localDate(p.timezone, now)}`,
      title: tr('notify.platform_confirm.title', { count: due.length }),
      body: [
        ...named,
        ...(left > 0 ? [tr('notify.platform_confirm.more', { count: left })] : []),
      ].join(tr('notify.platform_confirm.sep')),
      // opens the one that has waited longest; the others are next to it in the list
      refType: 'ticket',
      refId: due[0]!.t.id,
    });
  }
}
