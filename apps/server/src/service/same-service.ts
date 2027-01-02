// 同一个问题只修一遍 (docs/06 §16.22): what several people said is one ticket. What is put together is what
// they said (the requests), not the tickets, so it comes apart again at any time. `joinTo` is the only way
// in, for the judgement before a ticket is made, a person's 「合到一起」 and the AI that finds out while fixing.
import {
  grants,
  TICKET_PRIORITIES,
  type AiMergeLeft,
  type IntakeItem,
  type SameEvidence,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { withAllProjects, type ActorCtx, type Tx } from '../db/client.ts';
import {
  projects,
  requestFiles,
  ticketRequests,
  tickets,
  triageDecisions,
  triageResults,
} from '../db/schema/index.ts';
import type { StoredSame } from '../db/schema/intake.ts';
import { insertRow, mustBeRev, updateRow } from '../db/write.ts';
import { joinedTo, primaryOf, type RequestRow } from '../repo/request-repo.ts';
import { ApiFailure } from './errors.ts';
import { findAgain } from './find-code-service.ts';
import { permissionsOf } from './iam-service.ts';
import { publishRequest } from './intake-service.ts';
import { settleRequestNotices } from './notify-service.ts';
import { planFirstOn } from './plan-service.ts';
import { mayCreateIn } from './request-places.ts';
import { filesOf, masked, stopMoved, ticketFor, TITLE_MAX } from './request-ticket.ts';
import { isUsable } from './round-notice.ts';
import { publishTicket } from './supplement-service.ts';
import { tellJoined, tellSplit } from './same-tell.ts';
import { releaseFacts, ticketNo } from './ticket-service.ts';
import { hasActiveRelease } from './triage-service.ts';
import { clearRecall } from './source-recall-service.ts';

type Ticket = typeof tickets.$inferSelect;
export const CANCEL = 'core:tickets:cancel';
/** where a ticket may still take another report in (第 5 条); an approved one until it is live */
const OPEN = ['pending', 'fixing', 'needs_help', 'rework', 'in_review'];

const uniq = (ids: string[]) => [...new Set(ids)];

/** Whether what someone says now can still be fixed with this ticket. */
export async function takesReports(tx: Tx, t: Ticket): Promise<boolean> {
  if (t.deletedAt) return false;
  if (OPEN.includes(t.status)) return true;
  if (t.status !== 'approved') return false;
  const { releasing, delivered } = await releaseFacts(tx, t.id);
  return !releasing && !delivered;
}

export interface JoinHow {
  by: NonNullable<StoredSame['by']>;
  userId?: string;
  evidence: SameEvidence[];
  /** not the same problem, done as one (docs/10 §17.13 第 32 条): the AI is told by merge-service.ts */
  together?: true;
  /** … and what was not pushed is still on one of the computers */
  left?: AiMergeLeft;
  /** how urgent whoever said it now finds it */
  priority?: string | null;
  /** how often the round that runs may hear of others (CC_AI_SAME_TELL_MAX) */
  tellMax?: number;
  /** what else changes on its row */
  patch?: Partial<typeof ticketRequests.$inferInsert>;
}

/**
 * Puts a request with the first one of a ticket: no ticket of its own, whatever happens to that one happens
 * to it. Nobody is told. Those that were put with it go along, so there is never more than one level.
 */
export async function joinTo(
  tx: Tx,
  ctx: ActorCtx,
  r: RequestRow,
  into: RequestRow,
  how: JoinHow,
): Promise<RequestRow> {
  const [primary] = await tx
    .select()
    .from(ticketRequests)
    .where(and(eq(ticketRequests.id, into.id), isNull(ticketRequests.deletedAt)))
    .for('update');
  if (!primary?.ticketId || primary.joinedTo || primary.id === r.id)
    throw new ApiFailure(409, 'ticket.merge_closed');
  const at = new Date().toISOString();
  const { not_same, recalled_at } = r.same ?? {};
  const row = await updateRow(tx, ctx, ticketRequests, r.id, {
    question: null,
    askedUserId: null,
    ...how.patch,
    status: 'joined',
    reason: null,
    ticketId: null,
    joinedTo: primary.id,
    same: {
      by: how.by,
      at,
      ...(how.userId ? { user_id: how.userId } : {}),
      evidence: how.evidence,
      ...(how.together ? { together: true as const } : {}),
      // a person who puts them together takes 「不是」 back
      ...(not_same ? { not_same: not_same.filter((x) => x !== primary.id) } : {}),
      ...(recalled_at ? { recalled_at } : {}),
    } satisfies StoredSame,
  } as never);
  for (const q of await joinedTo(tx, [r.id]))
    await publishRequest(
      tx,
      ctx,
      await updateRow(tx, ctx, ticketRequests, q.id, {
        joinedTo: primary.id,
        // they said the same as this one, not as the one it goes to
        ...(how.together ? { same: { ...q.same, together: true } } : {}),
      } as never),
    );
  if (primary.same?.not_same?.includes(r.id))
    await updateRow(tx, ctx, ticketRequests, primary.id, {
      same: { ...primary.same, not_same: primary.same.not_same.filter((x) => x !== r.id) },
    } as never);
  await settleRequestNotices(tx, ctx, r.id);
  await publishRequest(tx, ctx, row);
  await withAllProjects(tx, async () => {
    const [t] = await tx
      .select()
      .from(tickets)
      .where(eq(tickets.id, primary.ticketId!))
      .for('update');
    if (!t) return;
    // someone else waits for it: that the first report was withdrawn stops nothing any more (第 37 条)
    if (t.sourceRecalledAt && !(r.connectorId && recalled_at)) await clearRecall(tx, ctx, t);
    const now = (await moreUrgent(tx, primary, t, how.priority ?? r.fields.priority))
      ? await updateRow(tx, ctx, tickets, t.id, {
          priority: how.priority ?? r.fields.priority,
        } as never)
      : (await tx.select().from(tickets).where(eq(tickets.id, t.id)))[0]!;
    await publishTicket(tx, ctx, now);
    if (!how.together) await tellJoined(tx, ctx, now, row, how.tellMax);
  });
  return row;
}

/** Only more urgent, and never over what a person said of the ticket (第 17 条). */
async function moreUrgent(tx: Tx, primary: RequestRow, t: Ticket, priority?: string | null) {
  const rank = (p: string) => TICKET_PRIORITIES.findIndex((x) => x === p);
  if (!priority || rank(priority) < 0 || rank(priority) >= rank(t.priority)) return false;
  if (primary.fields.priority || (primary.item as IntakeItem | null)?.priority_raw) return false;
  const [said] = await tx
    .select({ action: triageDecisions.action, by: triageDecisions.byUser })
    .from(triageDecisions)
    .innerJoin(triageResults, eq(triageResults.id, triageDecisions.triageResultId))
    .where(
      and(
        eq(triageResults.ticketId, t.id),
        eq(triageDecisions.key, 'severity'),
        isNull(triageDecisions.deletedAt),
      ),
    )
    .orderBy(desc(triageDecisions.createdAt))
    .limit(1);
  return !said?.by;
}

// ---------- 人点「合到一起 / 不是」 ----------

/** Both tickets held, in one order for everyone. One that is not seen is not there. */
export async function heldTickets(tx: Tx, id: string, other: string) {
  const rows = await tx
    .select()
    .from(tickets)
    .where(and(inArray(tickets.id, [id, other]), isNull(tickets.deletedAt)))
    .orderBy(tickets.id)
    .for('update');
  const t = rows.find((x) => x.id === id);
  const o = rows.find((x) => x.id === other);
  if (!t || !o || id === other) throw new ApiFailure(404, 'ticket.not_found');
  return { t, o };
}

export async function needCancel(tx: Tx, userId: string, projectId: string) {
  if (!grants(await permissionsOf(tx, userId, projectId), CANCEL))
    throw new ApiFailure(403, 'auth.forbidden', { permission: CANCEL });
}

/** Whether this one may be put together with another at all, before anybody said which. */
export async function mergeFrom(tx: Tx, userId: string, t: Ticket) {
  await needCancel(tx, userId, t.projectId);
  if (t.status === 'approved' || t.status === 'done' || (await hasActiveRelease(tx, t.id)))
    throw new ApiFailure(409, 'ticket.merge_approved');
}

/** 「合到一起」 (第 18 条) can be done now: both tickets held, and what each was first made of. */
export async function mergeable(tx: Tx, userId: string, id: string, into: string, rev?: number) {
  const { t, o } = await heldTickets(tx, id, into);
  await needCancel(tx, userId, t.projectId);
  if (!(await mayCreateIn(tx, userId, o.projectId))) throw new ApiFailure(404, 'ticket.not_found');
  await mustBeRev(tx, tickets, t, rev);
  if (t.projectId !== o.projectId) throw new ApiFailure(409, 'ticket.merge_other_project');
  if (t.status === 'approved' || t.status === 'done' || (await hasActiveRelease(tx, t.id)))
    throw new ApiFailure(409, 'ticket.merge_approved');
  const [mine, other] = [await primaryOf(tx, t.id), await primaryOf(tx, o.id)];
  if (!mine || !other || !(await takesReports(tx, o)))
    throw new ApiFailure(409, 'ticket.merge_closed');
  return { t, o, mine, other };
}

/** This ticket stops, everything it was made of goes on with the other. */
export async function mergeIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  id: string,
  req: { into: string; rev?: number },
  tellMax?: number,
): Promise<void> {
  const { t, mine, other } = await mergeable(tx, userId, id, req.into, req.rev);
  await mergeTx(tx, ctx, t, mine, other, { by: 'person', userId, evidence: [], tellMax });
}

/** The ticket stops and leaves the list; its requests are put with the other's first one. */
export async function mergeTx(
  tx: Tx,
  ctx: ActorCtx,
  t: Ticket,
  mine: RequestRow,
  into: RequestRow,
  how: JoinHow,
) {
  // the same report handed over several times has a row each: all of them go
  const more = await tx
    .select()
    .from(ticketRequests)
    .where(and(eq(ticketRequests.ticketId, t.id), isNull(ticketRequests.deletedAt)));
  const patch = await stopMoved(tx, ctx, mine, t);
  await withAllProjects(tx, async () => {
    const [gone] = await tx.select().from(tickets).where(eq(tickets.id, t.id));
    await updateRow(tx, ctx, tickets, t.id, {
      contextMeta: {
        ...(gone!.contextMeta as object),
        merged_into: into.ticketId,
        ...(how.together ? { together: true } : {}),
        ...(how.left ? { merge_left: how.left } : {}),
      },
    } as never);
  });
  const row = await joinTo(tx, ctx, mine, into, { ...how, priority: t.priority, patch });
  for (const q of more) if (q.id !== mine.id) await joinTo(tx, ctx, q, into, how);
  // 停掉的那张还没点头的，人合到一起以后留下的那张也要先看计划（docs/10 §17.15 第 21 条）
  if (t.planFirst && how.by === 'person' && into.ticketId)
    await withAllProjects(tx, () => planFirstOn(tx, ctx, into.ticketId!, true));
  return row;
}

/** 「不是」 can be said of the two now: neither has been offered the other since. */
export async function separable(tx: Tx, userId: string, id: string, other: string, rev?: number) {
  const { t, o } = await heldTickets(tx, id, other);
  await needCancel(tx, userId, t.projectId);
  await mustBeRev(tx, tickets, t, rev);
  return { t, o };
}

/** 「不是」: neither is offered the other again. */
export async function notSameIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  id: string,
  req: { ticket_id: string; rev?: number },
): Promise<void> {
  const { t, o } = await separable(tx, userId, id, req.ticket_id, req.rev);
  const [mine, other] = [await primaryOf(tx, t.id), await primaryOf(tx, o.id)];
  if (!mine || !other) return;
  await apart(tx, ctx, mine, other.id, o.id);
  await apart(tx, ctx, other, mine.id, t.id);
  await publishTicket(tx, ctx, t);
}

const apart = (tx: Tx, ctx: ActorCtx, r: RequestRow, requestId: string, ticketId: string) =>
  updateRow(tx, ctx, ticketRequests, r.id, {
    same: {
      ...r.same,
      not_same: uniq([...(r.same?.not_same ?? []), requestId]),
      maybe: (r.same?.maybe ?? []).filter((m) => m.ticket_id !== ticketId),
    },
  } as never);

// ---------- 分开 ----------

/** Its ticket, whoever sees it; none while the first one is being looked for again. */
const ticketOf = (tx: Tx, id: string | null): Promise<Ticket | undefined> =>
  withAllProjects(
    tx,
    async () => id && (await tx.select().from(tickets).where(eq(tickets.id, id)))[0],
  ).then((t) => t || undefined);

/** 现在能不能分开：和别人的合着修的，或者自己那张已经修好、说还没好的 */
export async function splitsFrom(tx: Tx, r: RequestRow) {
  if (r.status === 'joined' || (r.status === 'ticketed' && r.same?.again_id)) return;
  await fixedTicketOf(tx, r);
}

async function fixedTicketOf(tx: Tx, r: RequestRow): Promise<Ticket> {
  const t = r.status === 'ticketed' ? await ticketOf(tx, r.ticketId) : undefined;
  if (!t || !(t.status === 'done' || (await isUsable(tx, t))))
    throw new ApiFailure(409, 'request.not_joined');
  return t;
}

/**
 * 「不是同一个 / 分开 / 还没好 / 单独修我这个」 (第 20、21 条): a ticket of its own, fixed at once, never compared
 * again. Of whoever said it first, once theirs is over: the same words again, as another request.
 */
export async function splitTx(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  r: RequestRow,
): Promise<RequestRow> {
  await splitsFrom(tx, r);
  if (r.status === 'ticketed') return sayAgain(tx, ctx, userId, r);
  const [first] = await tx
    .select()
    .from(ticketRequests)
    .where(eq(ticketRequests.id, r.joinedTo!))
    .for('update');
  const t = await ticketOf(tx, first!.ticketId);
  await updateRow(tx, ctx, ticketRequests, first!.id, {
    same: { ...first!.same, not_same: uniq([...(first!.same?.not_same ?? []), r.id]) },
  } as never);
  const same: StoredSame = {
    not_same: uniq([...(r.same?.not_same ?? []), first!.id]),
    split_at: new Date().toISOString(),
    ...(t ? { split_from: t.id } : {}),
    ...(r.same?.recalled_at ? { recalled_at: r.same.recalled_at } : {}),
  };
  const row = await onItsOwn(tx, ctx, userId, r, t, same);
  if (t) {
    await withAllProjects(tx, () => publishTicket(tx, ctx, t));
    await tellSplit(tx, ctx, t, r);
  }
  return row;
}

/** Its own ticket where the other one is; looked for again when its author may not make one there. */
async function onItsOwn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  r: RequestRow,
  t: Ticket | undefined,
  same: StoredSame,
): Promise<RequestRow> {
  const place = {
    project_id: null as string | null,
    by: null,
    sure: false,
  };
  if (!t || !(await placeOpen(tx, r.scopeUserId, t.projectId)))
    return findAgain(tx, ctx, r, { joinedTo: null, same, place });
  // the requests' check wants its ticket and its status in one write: made first, then written
  const made = await ticketFor(
    tx,
    ctx,
    { ...r, joinedTo: null, ticketId: null, same },
    await filesOf(tx, r.id),
    t.projectId,
    { by: userId },
  );
  const row = await updateRow(tx, ctx, ticketRequests, r.id, {
    status: 'ticketed',
    reason: null,
    joinedTo: null,
    ticketId: made.ticketId,
    same,
    place: { ...place, project_id: made.projectId, by: 'person', sure: true },
  } as never);
  await publishRequest(tx, ctx, row);
  return row;
}

/** Its author may still make a ticket there; a report nobody here wrote goes wherever it was. */
export async function placeOpen(tx: Tx, author: string | null, projectId: string) {
  const [p] = await withAllProjects(tx, () =>
    tx
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(eq(projects.id, projectId), eq(projects.status, 'active'), isNull(projects.deletedAt)),
      ),
  );
  return !!p && (!author || (await mayCreateIn(tx, author, projectId)));
}

/** Whoever said it first: theirs stays with the ticket as it was, the same words are said once more. */
async function sayAgain(tx: Tx, ctx: ActorCtx, userId: string, r: RequestRow): Promise<RequestRow> {
  if (r.same?.again_id) {
    const [again] = await tx
      .select()
      .from(ticketRequests)
      .where(and(eq(ticketRequests.id, r.same.again_id), isNull(ticketRequests.deletedAt)));
    if (again) return again;
  }
  const t = await fixedTicketOf(tx, r);
  const item = r.item as IntakeItem | null;
  const fields = { ...r.fields };
  delete fields.project_id;
  const next = await insertRow(tx, ctx, ticketRequests, {
    origin: r.origin === 'collect' ? 'manual' : r.origin,
    text: r.text || masked(item?.snapshot.body ?? ''),
    fields: item ? { ...fields, title: masked(item.title).slice(0, TITLE_MAX) } : fields,
    createdBy: r.createdBy ?? userId,
    scopeUserId: r.scopeUserId ?? userId,
    planFirst: r.planFirst,
    status: 'finding',
  });
  for (const f of await filesOf(tx, r.id))
    await insertRow(tx, ctx, requestFiles, {
      requestId: next.id,
      name: f.name,
      contentType: f.contentType,
      sizeBytes: f.sizeBytes,
      sha256: f.sha256,
      uploadedBy: f.uploadedBy,
    });
  await publishRequest(
    tx,
    ctx,
    await updateRow(tx, ctx, ticketRequests, r.id, {
      same: {
        ...r.same,
        again_id: next.id,
        not_same: uniq([...(r.same?.not_same ?? []), next.id]),
      },
    } as never),
  );
  return onItsOwn(tx, ctx, userId, next, t, {
    not_same: [r.id],
    split_at: new Date().toISOString(),
    split_from: t.id,
  });
}

/** 不修了 of the first one before it has a ticket again: the next goes on in its place, with the others. */
export async function handOnTo(tx: Tx, ctx: ActorCtx, r: RequestRow) {
  const [next, ...rest] = await joinedTo(tx, [r.id]);
  if (!next) return;
  await findAgain(tx, ctx, next, {
    joinedTo: null,
    same: { ...(next.same?.not_same ? { not_same: next.same.not_same } : {}) },
    place: r.place ? { ...r.place, project_id: null, by: null, sure: false } : null,
    movedFromTicketId: next.movedFromTicketId ?? r.movedFromTicketId,
  });
  for (const q of rest)
    await updateRow(tx, ctx, ticketRequests, q.id, { joinedTo: next.id } as never);
}

/** 「以前合在 M-128，那边改了 …」 (第 22 条): the number, for whoever reads the new ticket. */
export const splitFrom = async (tx: Tx, r: RequestRow, projectId: string) => {
  const t = r.same?.split_from ? await ticketOf(tx, r.same.split_from) : undefined;
  return t && t.projectId === projectId ? { ticket: t, no: ticketNo(t) } : null;
};
