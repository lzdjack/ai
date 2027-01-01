// 说一句就行 (docs/06 §16.20.1 第 29～38、44、46～48 条): a problem is kept as it was said, and becomes a ticket
// as soon as its place is known — named by the person, by a collection rule, the only one there is, or found
// by the AI (find-code-service.ts). 「不是这里」 makes it a request again. Its author reads it, whoever was
// asked, and those who manage projects; to anyone else it does not exist. Handed to someone else to look
// into, its author is told how far it is and nothing more.
import {
  grants,
  SECRET_MASK,
  type CreateRequest,
  type IntakeItem,
  type RequestFields,
  type RequestList,
  type RequestListQuery,
  type RequestProgress,
  type RequestStats,
  type RequestStatus,
  type RequestView,
} from '@cloudcraft/core-protocol';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { withAllProjects, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import {
  rounds,
  projects,
  requestFiles,
  ticketAssignees,
  ticketRequests,
  tickets,
  users,
} from '../db/schema/index.ts';
import type { StoredPlace } from '../db/schema/intake.ts';
import { insertRow, mustBeRev, softDelete, updateRow } from '../db/write.ts';
import {
  lookingAt,
  PERM_MANAGE,
  queueFind,
  reportText,
  taughtBy,
  type RequestRow as Row,
} from '../repo/find-code-repo.ts';
import { placesLearnedFrom } from '../repo/lessons-repo.ts';
import { inTicket, reporterNames } from '../repo/request-repo.ts';
import { flowsOutOfCredit } from './ai-task-resume.ts';
import { ApiFailure } from './errors.ts';
import { filesForRequest } from './evidence-service.ts';
import { goOnAttaching, notThatOne } from './find-code-attach.ts';
import { findAgain, lockRequest } from './find-code-service.ts';
import { tr } from './i18n.ts';
import { inWorkspace, membersWith, permissionsOf } from './iam-service.ts';
import { hintsOf, publishRequest } from './intake-service.ts';
import { canDecide, learnPlace } from './lesson-service.ts';
import { notify, settleRequestNotices } from './notify-service.ts';
import { namedIn, projectNamed } from './named.ts';
import { deleteEventOf } from './oplog-service.ts';
import { assertMayRequest, mayCreateIn, onlyPlace } from './request-places.ts';
import {
  assertMovable,
  filesOf,
  masked,
  requestTitle,
  stopMoved,
  ticketFor,
} from './request-ticket.ts';
import { isUsable } from './round-notice.ts';
import { handOnTo, splitsFrom, splitTx } from './same-service.ts';
import { ticketSummary } from './ticket-service.ts';
import { canChangeProjectTx, moveTicketProjectTx } from './triage-service.ts';
import { compareFirst, type SameGate } from './same-judge.ts';
import {
  assertCreates,
  assertCreatesAny,
  assertEdits,
  holdKinds,
  mayEdit,
} from './item-kind-service.ts';

const PAGE = 50;
const STATS_DAYS = 30;

/** Those this person may read; the rest do not exist for them. */
async function readable(tx: Tx, userId: string) {
  const live = isNull(ticketRequests.deletedAt);
  if (await managesProjects(tx, userId)) return live;
  return and(
    live,
    or(
      eq(ticketRequests.askedUserId, userId),
      and(eq(ticketRequests.createdBy, userId), ne(ticketRequests.origin, 'collect')),
    ),
  );
}

async function requestRow(tx: Tx, userId: string, id: string): Promise<Row> {
  const [r] = await tx
    .select()
    .from(ticketRequests)
    .where(and(eq(ticketRequests.id, id), await readable(tx, userId)));
  if (!r) throw new ApiFailure(404, 'request.not_found');
  return r;
}

/** 现在能不能提：写了什么、能在哪提 */
export async function requestable(tx: Tx, userId: string, req: CreateRequest) {
  const text = masked((req.text ?? '').trim());
  if (!text && !req.file_ids?.length) throw new ApiFailure(422, 'request.empty');
  await assertMayRequest(tx, userId);
  const asked = req.fields?.project_id;
  const projectId = asked && (await placeIn(tx, userId, asked));
  // 选了哪一种就要能建那一种；没选的，总要有一种能建
  if (req.fields?.kind) await assertCreates(tx, userId, req.fields.kind, projectId);
  else await assertCreatesAny(tx, userId, projectId);
  return text;
}

/**
 * A request, kept once however often it is sent under the same id. With a place it is a ticket within the
 * same transaction; without one its code is looked for.
 */
export async function createRequestTx(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  req: CreateRequest,
  origin: 'manual' | 'chat',
  gate?: SameGate,
): Promise<RequestView> {
  const id = req.id ?? crypto.randomUUID();
  if (req.id) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:request'), hashtext(${id}))`);
    const [had] = await tx.select().from(ticketRequests).where(eq(ticketRequests.id, id));
    if (had) {
      if (had.createdBy !== userId || had.deletedAt) throw new ApiFailure(404, 'request.not_found');
      return (await requestViews(tx, userId, [had]))[0]!;
    }
  }
  // 他选好的那一种，提的这会儿不会被停用、删掉
  if (req.fields?.kind) await holdKinds(tx, ctx.workspaceId);
  const text = await requestable(tx, userId, req);
  const { project_id: asked, ...rest } = req.fields ?? {};
  const fields: RequestFields = {
    ...rest,
    ...(rest.title ? { title: masked(rest.title) } : {}),
  };
  let place: (StoredPlace & { project_id: string }) | null = null;
  if (asked) {
    place = { project_id: asked, by: 'person', sure: true };
  } else {
    const only = await onlyPlace(tx, userId);
    if (only) place = { project_id: only, by: 'only', sure: true };
  }
  const files = await filesForRequest(tx, userId, req.file_ids ?? []);
  const row = await insertRow(tx, ctx, ticketRequests, {
    id,
    origin,
    text,
    fields,
    createdBy: userId,
    scopeUserId: userId,
    status: 'finding',
    decidedBy: asked ? userId : null,
  });
  for (const f of files)
    await updateRow(tx, ctx, requestFiles, f.id, { requestId: row.id } as never);
  if (!place) {
    await queueFind(tx, ctx, row.id);
    await publishRequest(tx, ctx, row);
    return (await requestViews(tx, userId, [row]))[0]!;
  }
  // someone may have said the same already: made a little later then (第 1、3 条)
  const waits = await compareFirst(tx, ctx, row, place, gate);
  if (waits) return (await requestViews(tx, userId, [waits]))[0]!;
  const { ticketId } = await ticketFor(tx, ctx, row, files, place.project_id, {
    named: !!asked,
    by: userId,
  });
  const now = await updateRow(tx, ctx, ticketRequests, row.id, {
    status: 'ticketed',
    place,
    ticketId,
  } as never);
  await publishRequest(tx, ctx, now);
  return (await requestViews(tx, userId, [now]))[0]!;
}

/** A place this person may send a request to. One they do not see and one that is not there are the same. */
/** 说的是哪个项目（编号或者名字），而且他能在那里建单 */
async function placeIn(tx: Tx, userId: string, said: string): Promise<string> {
  const id = isId(said) ? said : await projectNamed(tx, said, 'triage.project');
  const [p] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, id), isNull(projects.deletedAt)));
  if (!p || !(await mayCreateIn(tx, userId, id)))
    throw new ApiFailure(404, 'request.place_unavailable');
  return id;
}
export const isId = (x: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);

export function listRequests(
  db: Db,
  userId: string,
  ws: string,
  q: RequestListQuery,
): Promise<RequestList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const limit = q.limit ?? PAGE;
    const rows = await tx
      .select()
      .from(ticketRequests)
      .where(
        and(
          // on a ticket's own page: whoever reads the ticket
          q.ticket_id
            ? and(isNull(ticketRequests.deletedAt), ofTicket(q.ticket_id))
            : await readable(tx, userId),
          q.status ? await inStatuses(tx, userId, q.status) : undefined,
          q.cursor
            ? sql`(${ticketRequests.createdAt}, ${ticketRequests.id}) <
                  (select c.created_at, c.id from ticket_requests c where c.id = ${q.cursor}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(ticketRequests.createdAt), desc(ticketRequests.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const more = rows.length > limit;
    return {
      items: await requestViews(tx, userId, page),
      next_cursor: more ? page.at(-1)!.id : null,
      has_more: more,
    };
  });
}

/** in any of these at one moment: one that moves on between two of them is not missed */
async function inStatuses(tx: Tx, userId: string, statuses: RequestStatus[]) {
  const each = [];
  for (const s of new Set(statuses)) each.push(await inStatus(tx, userId, s));
  return or(...each);
}

/** by status as the reader is told it: one that someone else looks into only waits, until that is over */
async function inStatus(tx: Tx, userId: string, status: RequestStatus) {
  const away = and(
    ne(ticketRequests.origin, 'collect'),
    eq(ticketRequests.createdBy, userId),
    ne(ticketRequests.scopeUserId, userId),
  )!;
  const own = and(eq(ticketRequests.status, status), sql`${away} is not true`);
  if (status !== 'waiting') return own;
  const rows = await tx.select().from(ticketRequests).where(away);
  const far = await progressOf(tx, rows, await ticketsOf(tx, rows));
  const over = rows.filter((r) => ['done', 'dropped'].includes(far.get(r.id)!)).map((r) => r.id);
  return or(own, and(away, over.length ? notInArray(ticketRequests.id, over) : undefined));
}

/** The ticket each of these is fixed with: its own, or that of whoever said it first (06 §16.22). */
async function ticketsOf(tx: Tx, rows: Row[]) {
  const ids = [...new Set(rows.flatMap((r) => r.joinedTo ?? []))];
  const firsts = new Map(
    ids.length
      ? (await tx.select().from(ticketRequests).where(inArray(ticketRequests.id, ids))).map((r) => [
          r.id,
          r,
        ])
      : [],
  );
  return {
    first: (r: Row) => (r.joinedTo ? firsts.get(r.joinedTo) : undefined),
    id: (r: Row) => r.ticketId ?? (r.joinedTo ? firsts.get(r.joinedTo)?.ticketId : null) ?? null,
  };
}
type TicketsOf = Awaited<ReturnType<typeof ticketsOf>>;

/** the requests of a ticket the reader sees */
const ofTicket = (ticketId: string) =>
  and(
    inTicket(ticketId),
    sql`exists (select 1 from ${tickets} where ${tickets.id} = ${ticketId}::uuid
      and ${tickets.deletedAt} is null)`,
  );

export function getRequest(db: Db, userId: string, ws: string, id: string): Promise<RequestView> {
  return inWorkspace(db, userId, ws, async (tx) => {
    // whoever was asked to look may have dropped it: its author still reads that much
    const [own] = await tx
      .select()
      .from(ticketRequests)
      .where(
        and(
          eq(ticketRequests.id, id),
          eq(ticketRequests.createdBy, userId),
          isNotNull(ticketRequests.deletedAt),
        ),
      );
    const r = own && handedOver(own, userId) ? own : await requestRow(tx, userId, id);
    return (await requestViews(tx, userId, [r]))[0]!;
  });
}

/** what a person says of a request; `rev`: the version they saw */
interface Said {
  place?: string;
  text?: string;
  rev?: number;
}
const wordsOf = (req: Said | null) => masked((req?.text ?? '').trim());

export async function answerable(tx: Tx, userId: string, r: Row, req: Said) {
  const text = wordsOf(req);
  if (!req.place && !text) throw new ApiFailure(422, 'request.empty');
  await assertMine(tx, userId, r);
  // two people were asked, the first answer counts
  if (r.status !== 'waiting' && r.status !== 'asking')
    throw new ApiFailure(
      409,
      r.status === 'joined' || (r.status === 'ticketed' && !r.askedCount)
        ? 'request.already_ticketed'
        : 'request.not_asking',
    );
  await mustBeRev(tx, ticketRequests, r, req.rev);
  const place = req.place && (await placeIn(tx, userId, req.place));
  // 提的时候不知道放哪，在这个项目里不一定有能建的
  if (place) await assertCreatesAny(tx, userId, place);
  return { text, place };
}

/** Where its code is, said by a person: the ticket is made there at once; or a few words to look again with. */
export async function answerIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  r: Row,
  req: Said,
  gate?: SameGate,
): Promise<Row> {
  const { text, place: to } = await answerable(tx, userId, r, req);
  if (!to) return findAgain(tx, ctx, r, { text: withWords(r, text) });
  const place = { ...r.place, project_id: to, by: 'person' as const, sure: true };
  const waits = await compareFirst(tx, ctx, r, place, gate, { decidedBy: userId });
  if (waits) {
    await learned(tx, ctx, userId, r, to, null);
    return waits;
  }
  const made = await ticketFor(tx, ctx, r, await filesOf(tx, r.id), to, { by: userId });
  const row = await updateRow(tx, ctx, ticketRequests, r.id, {
    status: 'ticketed',
    reason: null,
    question: null,
    askedUserId: null,
    // a report handed over again while an earlier ticket of it was open went on there
    place: { ...place, project_id: made.projectId },
    ticketId: made.ticketId,
    decidedBy: userId,
  } as never);
  if (made.projectId === to) await learned(tx, ctx, userId, r, to, made.ticketId);
  await settleRequestNotices(tx, ctx, r.id);
  await publishRequest(tx, ctx, row);
  return row;
}

/** 人指了地方：报告里那段话记下来，下次直接去（第 37 条「当场记」） */
const learned = (
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  r: Row,
  projectId: string,
  /** none yet: whether someone said it already is looked at first */
  ticketId: string | null,
) =>
  learnPlace(tx, ctx, userId, {
    phrase: r.leads?.phrase,
    report: reportText(r),
    projectId,
    ticketId,
  });

/** 「不是这里」 now: its ticket, held for the change when `lock` */
export async function movable(tx: Tx, userId: string, r: Row, req: Said, lock = false) {
  if (handedOver(r, userId)) throw new ApiFailure(404, 'request.not_found');
  const q = tx
    .select()
    .from(tickets)
    .where(eq(tickets.id, r.ticketId ?? r.id));
  const [t] = await (lock ? q.for('update') : q);
  if (!t) {
    await requestRow(tx, userId, r.id);
    throw r.ticketId
      ? new ApiFailure(404, 'request.not_found')
      : new ApiFailure(409, 'request.not_asking');
  }
  if (r.createdBy !== userId && !(await mayCreateIn(tx, userId, t.projectId)))
    throw new ApiFailure(404, 'request.not_found');
  // 提的人自己也一样：换地方改的是这张单
  await assertEdits(tx, userId, t);
  await mustBeRev(tx, ticketRequests, r, req.rev);
  await assertMovable(tx, t);
  return { t, place: req.place && (await placeIn(tx, userId, req.place)) };
}

/**
 * 「不是这里」 (第 37 条): with the right place, the ticket goes there — as it is while its fix has not begun,
 * as a new one with the same number once it has; without one it is looked for again, and not there.
 */
export async function notHereIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  r: Row,
  req: Said,
): Promise<Row> {
  const { place } = await movable(tx, userId, r, req, true);
  const now = await moveIn(tx, ctx, userId, r, { ...req, place });
  // 没指明去哪、本来就在那儿的不记。对话里教的和它的撤销只走 notHereTx，记不记由那边定
  if (!place || now.place?.project_id !== place || now.rev === r.rev) return now;
  await learned(tx, ctx, userId, r, place, now.ticketId);
  return requestRow(tx, userId, r.id);
}

export async function notHereTx(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  id: string,
  req: Said,
): Promise<RequestView> {
  const r = await lockRequest(tx, id);
  if (!r) throw new ApiFailure(404, 'request.not_found');
  return (await requestViews(tx, userId, [await moveIn(tx, ctx, userId, r, req)]))[0]!;
}

async function moveIn(tx: Tx, ctx: ActorCtx, userId: string, r: Row, req: Said): Promise<Row> {
  const text = wordsOf(req);
  const { t, place: to } = await movable(tx, userId, r, req, true);
  if (to === t.projectId) return r;
  const from = t.projectId;
  const clues = [...(r.leads?.clues ?? []), ...(text ? [text] : [])].slice(-3);
  const phrase = r.leads?.phrase;
  const leads =
    clues.length || phrase
      ? {
          evidence: [],
          others: [],
          ...(clues.length ? { clues } : {}),
          ...(phrase ? { phrase } : {}),
        }
      : null;
  if (to && (await canChangeProjectTx(tx, t.id))) {
    await moveTicketProjectTx(tx, ctx, t, to, {
      actor: userId,
      auto: false,
      allowed: true,
    });
    const row = await updateRow(tx, ctx, ticketRequests, r.id, { leads } as never);
    await publishRequest(tx, ctx, row);
    return row;
  }
  const stopped = await stopMoved(tx, ctx, r, t);
  const place: StoredPlace = {
    ...r.place,
    project_id: to ?? null,
    by: to ? 'person' : null,
    sure: !!to,
    excluded: [...new Set([...(r.place?.excluded ?? []), from])].filter((p) => p !== to),
    moved: { by: 'person', at: new Date().toISOString() },
  };
  if (!to)
    return findAgain(tx, ctx, r, {
      ...stopped,
      place,
      leads,
      ...(text ? { text: withWords(r, text) } : {}),
    });
  const made = await ticketFor(tx, ctx, { ...r, ...stopped } as Row, await filesOf(tx, r.id), to, {
    by: userId,
  });
  const row = await updateRow(tx, ctx, ticketRequests, r.id, {
    ...stopped,
    status: 'ticketed',
    place: { ...place, project_id: made.projectId },
    leads,
    ticketId: made.ticketId,
    decidedBy: userId,
  } as never);
  await publishRequest(tx, ctx, row);
  return row;
}

export async function restartable(tx: Tx, userId: string, r: Row, rev?: number) {
  await assertMine(tx, userId, r);
  if (!mayRestart(r, userId)) throw new ApiFailure(409, 'request.not_asking');
  await mustBeRev(tx, ticketRequests, r, rev);
}

/** 重新找, and 找一找 of whoever was asked to look (第 38 条): as that person. */
export async function restartIn(tx: Tx, ctx: ActorCtx, userId: string, r: Row, rev?: number) {
  await restartable(tx, userId, r, rev);
  // its repository could not be connected: on from the step that failed, not all over
  const again = r.reason === 'failed' && r.place?.attach ? goOnAttaching : findAgain;
  return again(tx, ctx, r);
}

/** its author, or whoever may make one there */
export async function splittable(tx: Tx, userId: string, r: Row, rev?: number) {
  if (handedOver(r, userId)) throw new ApiFailure(404, 'request.not_found');
  if (r.createdBy !== userId || r.origin === 'collect') {
    const ticketId = (await ticketsOf(tx, [r])).id(r);
    const [t] = ticketId ? await tx.select().from(tickets).where(eq(tickets.id, ticketId)) : [];
    if (!t || !(await mayCreateIn(tx, userId, t.projectId)))
      throw new ApiFailure(404, 'request.not_found');
  }
  // 「还没好」 clicked twice makes one
  if (!r.same?.again_id) await mustBeRev(tx, ticketRequests, r, rev);
  await splitsFrom(tx, r);
}

/** 「不是同一个 / 分开 / 还没好 / 单独修我这个」 (06 §16.22 第 20 条) */
export async function splitIn(tx: Tx, ctx: ActorCtx, userId: string, r: Row, rev?: number) {
  await splittable(tx, userId, r, rev);
  return splitTx(tx, ctx, userId, r);
}

export async function attachable(tx: Tx, userId: string, r: Row, rev?: number) {
  await assertMine(tx, userId, r);
  // to anyone else there is no such repository (第 38 条)
  if (r.reason !== 'not_connected' || !(await managesProjects(tx, userId)))
    throw new ApiFailure(409, 'request.not_asking');
  await mustBeRev(tx, ticketRequests, r, rev);
}

/** 「加进来，开始修 / 不是这个」 (第 40 条), of whoever manages projects: the first answer counts. */
export async function attachIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  r: Row,
  req: { accept: boolean; rev?: number },
) {
  await attachable(tx, userId, r, req.rev);
  return req.accept ? goOnAttaching(tx, ctx, r, userId) : notThatOne(tx, ctx, r);
}

const managesProjects = async (tx: Tx, userId: string) =>
  grants(await permissionsOf(tx, userId), PERM_MANAGE);

/** 能不能请人来看，请的是谁 */
export async function handsOver(tx: Tx, userId: string, r: Row, rev?: number) {
  await assertMine(tx, userId, r);
  if (!mayHandOver(r, userId)) throw new ApiFailure(409, 'request.not_asking');
  await mustBeRev(tx, ticketRequests, r, rev);
  const to = await helperFor(tx, userId);
  if (!to) throw new ApiFailure(404, 'request.no_helper');
  return to;
}

/** 请人来看 (第 38 条): from now on it is looked into as that person; the author hears only how far it is. */
export async function handOverIn(tx: Tx, ctx: ActorCtx, userId: string, r: Row, rev?: number) {
  const to = await handsOver(tx, userId, r, rev);
  await settleRequestNotices(tx, ctx, r.id);
  const row = await updateRow(tx, ctx, ticketRequests, r.id, {
    status: 'waiting',
    reason: 'handed_over',
    scopeUserId: to.user_id,
    askedUserId: to.user_id,
    question: null,
    leads: null,
    place: {
      project_id: null,
      by: null,
      sure: false,
      ...r.place,
      said: r.text.length,
    } satisfies StoredPlace,
  } as never);
  const [me] = await tx.select({ name: users.displayName }).from(users).where(eq(users.id, userId));
  await notify(tx, ctx, to.user_id, {
    eventType: 'request_handed_over',
    dedupeKey: `request_handed_over:${r.id}`,
    refType: 'request',
    refId: r.id,
    title: tr('notify.request_handed_over.title', { name: me?.name ?? '' }),
    body: requestTitle(row, await filesOf(tx, r.id)),
  });
  await publishRequest(tx, ctx, row);
  return row;
}

/** 第 44 条: how often the AI was right at once, and how often a ticket stopped for a person. */
export function requestStats(
  db: Db,
  userId: string,
  ws: string,
  days = STATS_DAYS,
): Promise<RequestStats> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const { rows } = await withAllProjects(tx, () =>
      tx.execute<Record<'total' | 'first_right' | 'asked' | 'stops' | 'joined' | 'split', string>>(
        sql`select * from app_request_stats(now() - make_interval(days => ${days}))`,
      ),
    );
    const n = rows[0]!;
    const total = Number(n.total);
    return {
      total,
      first_right: Number(n.first_right),
      asked: Number(n.asked),
      stops_per_ticket: total ? Number(n.stops) / total : 0,
      joined: Number(n.joined),
      split: Number(n.split),
    };
  });
}

const withWords = (r: Row, text: string) => [r.text, text].filter(Boolean).join('\n');

/** Someone else looks into it now (第 38 条): what they find is not its author's to read. */
const handedOver = (r: Row, userId: string) =>
  r.origin !== 'collect' && r.createdBy === userId && !!r.scopeUserId && r.scopeUserId !== userId;

/** who it is looked for as; a collected one belongs to nobody, so whoever reads it may */
const mayRestart = (r: Row, userId: string) =>
  r.status === 'waiting' && (r.scopeUserId ?? userId) === userId;

const mayHandOver = (r: Row, userId: string) =>
  r.origin !== 'collect' &&
  r.createdBy === userId &&
  r.scopeUserId === userId &&
  (r.status === 'asking' || (r.status === 'waiting' && r.reason === 'not_found'));

/** 「请王敏看看」: of those who manage projects, the one who last had a ticket. Offered whatever was found. */
async function helperFor(
  tx: Tx,
  userId: string,
): Promise<{ user_id: string; name: string } | null> {
  const ids = (await membersWith(tx, PERM_MANAGE)).filter((id) => id !== userId);
  if (!ids.length) return null;
  const [p] = await withAllProjects(tx, () =>
    tx
      .select({ user_id: users.id, name: users.displayName })
      .from(users)
      .where(inArray(users.id, ids))
      .orderBy(
        sql`(select max(a.created_at) from ticket_assignees a
          where a.user_id = ${users.id} and a.deleted_at is null) desc nulls last`,
        asc(users.createdAt),
      )
      .limit(1),
  );
  return p ?? null;
}

export async function droppable(tx: Tx, userId: string, r: Row, rev?: number) {
  await assertMine(tx, userId, r);
  if (r.status === 'ticketed' || r.status === 'joined')
    throw new ApiFailure(409, 'request.already_ticketed');
  await mustBeRev(tx, ticketRequests, r, rev);
}

/** 不修了: off the list, back from 操作记录. */
export async function dropIn(tx: Tx, ctx: ActorCtx, userId: string, r: Row, rev?: number) {
  await droppable(tx, userId, r, rev);
  // others said the same: theirs goes on
  await handOnTo(tx, ctx, r);
  const row = await softDelete(tx, ctx, ticketRequests, r.id, {
    expectedRev: r.rev,
    patch: { status: 'archived' },
  });
  await settleRequestNotices(tx, ctx, r.id);
  await publishRequest(tx, ctx, row);
  return deleteEventOf(tx, r.id);
}

/** This person's to change; not its author's once someone else looks into it. */
async function assertMine(tx: Tx, userId: string, r: Row) {
  await requestRow(tx, userId, r.id);
  if (handedOver(r, userId)) throw new ApiFailure(404, 'request.not_found');
}

/** 对一个问题做完一件事以后给他看的：能不能做，那件事已经查过 */
export function requestAfter(db: Db, userId: string, ws: string, id: string): Promise<RequestView> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const [r] = await tx.select().from(ticketRequests).where(eq(ticketRequests.id, id));
    if (!r) throw new ApiFailure(404, 'request.not_found');
    return (await requestViews(tx, userId, [r]))[0]!;
  });
}

/** 还没建成工单的 */
const OPEN = ['finding', 'asking', 'waiting'] as const;

/** 本人提的、问到他的，还没建成工单，新的在前 */
export async function requestsOpen(tx: Tx, userId: string, limit: number): Promise<RequestView[]> {
  const rows = await tx
    .select()
    .from(ticketRequests)
    .where(
      and(isNull(ticketRequests.deletedAt), ofHis(userId), inArray(ticketRequests.status, OPEN)),
    )
    .orderBy(desc(ticketRequests.createdAt), desc(ticketRequests.id))
    .limit(limit);
  return requestViews(tx, userId, rows);
}

const ofHis = (userId: string) =>
  or(eq(ticketRequests.createdBy, userId), eq(ticketRequests.askedUserId, userId));

/** 一次最多在这么多个里按标题找 */
const NAMED_AMONG = 200;

/**
 * 人说的是哪个问题：它建成的那张单（`ticketId`）、标题里的几个字；什么都没说就是本人最近一个到了 `statuses` 这几步的。
 * 只在本人看得见的里面找
 */
export async function requestNamed(
  tx: Tx,
  userId: string,
  said: { ticketId?: string; words?: string },
  statuses: readonly RequestStatus[],
): Promise<string> {
  const one = (rows: Row[]) => {
    if (!rows[0]) throw new ApiFailure(404, 'request.not_found');
    return rows[0].id;
  };
  if (said.ticketId) {
    const all = await tx.select().from(ticketRequests).where(ofTicket(said.ticketId));
    // 几个人说的是同一个问题：先看本人提的那个，再看这张单最早的那个
    const rank = (r: Row) => (r.createdBy === userId ? 0 : r.ticketId ? 1 : 2);
    return one(
      all.sort((a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime()),
    );
  }
  const newest = tx
    .select()
    .from(ticketRequests)
    .where(
      and(
        said.words ? await readable(tx, userId) : ofHis(userId),
        isNull(ticketRequests.deletedAt),
        inArray(ticketRequests.status, statuses),
      ),
    )
    .orderBy(desc(ticketRequests.createdAt), desc(ticketRequests.id))
    .limit(said.words ? NAMED_AMONG : 1);
  if (!said.words) return one(await newest);
  const views = await requestViews(tx, userId, await newest);
  return namedIn(
    views.map((v) => ({ id: v.id, name: v.title || v.text })),
    said.words,
    'request.named',
  ).id;
}

/** 做完一件事以后告诉人和 AI 的：哪个问题、现在到哪一步、建成了哪张单 */
export async function requestNow(tx: Tx, userId: string, r: Row) {
  const [v] = await requestViews(tx, userId, [r]);
  return seenNow(v!);
}
export const seenNow = (v: RequestView) => ({
  request_id: v.id,
  title: v.title,
  status: v.status,
  ...(v.ticket ? { item: v.ticket.no } : {}),
});

/** As this reader sees them: no project, ticket or value of a place they do not see. */
export async function requestViews(tx: Tx, userId: string, rows: Row[]): Promise<RequestView[]> {
  if (!rows.length) return [];
  const files = await tx
    .select()
    .from(requestFiles)
    .where(
      and(
        inArray(
          requestFiles.requestId,
          rows.map((r) => r.id),
        ),
        isNull(requestFiles.deletedAt),
      ),
    )
    .orderBy(asc(requestFiles.createdAt));
  const at = await ticketsOf(tx, rows);
  const ticketIds = rows.flatMap((r) => at.id(r) ?? []);
  const seenTickets = ticketIds.length
    ? await tx
        .select()
        .from(tickets)
        .where(and(inArray(tickets.id, ticketIds), isNull(tickets.deletedAt)))
    : [];
  const unpaid = await outOfCreditOf(tx, seenTickets);
  const mine = new Set(
    seenTickets.length
      ? (
          await tx
            .select({ id: ticketAssignees.ticketId })
            .from(ticketAssignees)
            .where(
              and(
                eq(ticketAssignees.userId, userId),
                inArray(
                  ticketAssignees.ticketId,
                  seenTickets.map((x) => x.id),
                ),
              ),
            )
        ).map((x) => x.id)
      : [],
  );
  const hints = await hintsOf(
    tx,
    rows.filter(
      (r) => r.connectorId && !['ticketed', 'joined'].includes(r.status) && !handedOver(r, userId),
    ),
  );
  const seenProjects = new Set(
    (await tx.select({ id: projects.id }).from(projects).where(isNull(projects.deletedAt))).map(
      (p) => p.id,
    ),
  );
  const away = rows.filter(
    (r) =>
      handedOver(r, userId) ||
      // put with a ticket this reader does not see any more: only how far it is (06 §16.22 第 32 条)
      (!!r.joinedTo && !!at.id(r) && !seenTickets.some((t) => t.id === at.id(r))),
  );
  const progress = await progressOf(tx, away, at);
  const said = await reporterNames(tx, [...rows, ...rows.flatMap((r) => at.first(r) ?? [])]);
  const over = new Set<string>();
  for (const t of seenTickets) if (t.status === 'done' || (await isUsable(tx, t))) over.add(t.id);
  const names = await namesOf(
    tx,
    rows.flatMap((r) => [
      ...(r.scopeUserId && r.createdBy !== r.scopeUserId ? [r.scopeUserId] : []),
      ...(r.place?.attach?.granted_by ? [r.place.attach.granted_by] : []),
      ...(r.same?.user_id ? [r.same.user_id] : []),
    ]),
  );
  const manages = rows.some((r) => r.place?.attach) && (await managesProjects(tx, userId));
  const looking = await lookingAt(
    tx,
    rows.flatMap((r) => (r.status === 'finding' && !away.includes(r) ? r.id : [])),
  );
  const taught = await taughtBy(
    tx,
    rows
      .flatMap((r) => (r.leads?.evidence ?? []).filter((e) => e.kind === 'lesson'))
      .map((e) => e.ref!),
  );
  // 「不是这里」: its author, or whoever may make a ticket where it is
  const mayMove = new Set<string>();
  for (const id of new Set(seenTickets.map((x) => x.projectId)))
    if (await mayCreateIn(tx, userId, id)) mayMove.add(id);
  // and only who may change that kind of ticket there
  const kindAt = (x: { kind: string; projectId: string }) => `${x.kind} ${x.projectId}`;
  const mayChange = new Map<string, boolean>();
  for (const x of seenTickets)
    if (!mayChange.has(kindAt(x))) mayChange.set(kindAt(x), await mayEdit(tx, userId, x));
  const learnt = await placesLearnedFrom(
    tx,
    seenTickets.map((x) => x.id),
  );
  const mayForget = new Set<string>();
  for (const id of new Set(learnt.flatMap((l) => l.projectId ?? [])))
    if (await canDecide(tx, userId, id)) mayForget.add(id);
  const helper = rows.some((r) => mayHandOver(r, userId)) ? await helperFor(tx, userId) : null;
  const sees = (x: { project_id: string }) => seenProjects.has(x.project_id);
  return rows.map((r) => {
    const own = files.filter((f) => f.requestId === r.id);
    const item = r.item as IntakeItem | null;
    const hidden = away.includes(r);
    // what whoever looks into it added is theirs
    const text = hidden ? r.text.slice(0, r.place?.said) : r.text;
    const ticket = hidden ? undefined : seenTickets.find((t) => t.id === at.id(r));
    const first = hidden ? undefined : at.first(r);
    const title = (r.ticketId && ticket?.title) || requestTitle({ ...r, text }, own);
    const hint = hints.get(r.id);
    const taughtHere =
      r.ticketId &&
      ticket &&
      learnt.find((l) => l.sourceTicketId === ticket.id && l.projectId === ticket.projectId);
    const { project_id, by, sure, moved, took_sec } = r.place ?? {};
    const open = r.status === 'waiting' || r.status === 'asking';
    const attach = manages && !hidden ? attachOf(r, names) : null;
    return {
      id: r.id,
      origin: r.origin as RequestView['origin'],
      status: hidden ? 'waiting' : (r.status as RequestView['status']),
      // a repository not connected yet does not exist for whoever does not manage projects (第 39 条)
      reason: hidden
        ? 'handed_over'
        : r.reason === 'not_connected' && !manages
          ? 'not_found'
          : (r.reason as RequestView['reason']),
      title,
      text,
      masked: text.includes(SECRET_MASK) || title.includes(SECRET_MASK),
      files: own.map((f) => ({
        id: f.id,
        name: f.name,
        content_type: f.contentType,
        size_bytes: f.sizeBytes,
      })),
      source: item
        ? {
            connector_id: r.connectorId!,
            external_id: r.externalId!,
            key: item.key,
            url: item.url,
          }
        : null,
      place:
        !hidden && project_id && by && seenProjects.has(project_id)
          ? {
              project_id,
              by,
              sure: sure === true,
              ...(by === 'ai' && took_sec ? { took_sec } : {}),
            }
          : null,
      evidence: hidden
        ? []
        : (r.leads?.evidence ?? [])
            // 等人点头加进来的还没有项目：找到的那行给点头的人看
            .filter((e) => sees(e) || (attach?.state === 'ask' && e.kind === 'code'))
            .map((e) => {
              const name = e.kind === 'lesson' && taught.get(e.ref ?? '');
              return name ? { ...e, by: name } : e;
            }),
      others: hidden ? [] : (r.leads?.others ?? []).filter(sees),
      looking:
        r.status === 'finding' && !hidden
          ? {
              similar: 0,
              query: null,
              ...looking.get(r.id),
              // where it goes is known: only whether someone said it before is looked at
              for: r.place?.project_id ? ('same' as const) : ('place' as const),
            }
          : null,
      question:
        r.question && !hidden
          ? {
              ...r.question,
              looked: r.question.looked.filter(sees),
              candidates: r.question.candidates.filter(sees),
            }
          : null,
      moved: hidden ? null : (moved ?? null),
      remembered: taughtHere
        ? {
            id: taughtHere.id,
            match: taughtHere.match!,
            can_undo: mayForget.has(taughtHere.projectId!),
            rev: taughtHere.rev,
          }
        : null,
      helper: mayHandOver(r, userId) ? helper : null,
      handed_to: helpedBy(r, names),
      attach,
      progress: progress.get(r.id) ?? null,
      can: {
        answer: open && !hidden,
        restart: mayRestart(r, userId),
        move:
          r.status === 'ticketed' &&
          !!ticket &&
          (r.createdBy === userId || mayMove.has(ticket.projectId)) &&
          !!mayChange.get(kindAt(ticket)) &&
          !['approved', 'done'].includes(ticket.status),
        attach: r.reason === 'not_connected' && manages && !hidden,
        split:
          !hidden &&
          (r.createdBy === userId || (!!ticket && mayMove.has(ticket.projectId))) &&
          // whoever said it first: once theirs is over, and once only
          (r.status === 'joined' || (!!r.ticketId && over.has(r.ticketId) && !r.same?.again_id)),
      },
      joined: first
        ? {
            by: r.same!.by!,
            by_name: names.get(r.same!.user_id ?? '')?.name ?? null,
            at: r.same!.at!,
            first: {
              name: said.get(first.id) ?? null,
              at: first.createdAt.toISOString(),
              me: first.origin !== 'collect' && first.createdBy === userId,
            },
            evidence: r.same!.evidence ?? [],
            filled: r.same!.filled ?? [],
          }
        : null,
      candidate_project_ids: hint?.projectIds.filter((id) => seenProjects.has(id)) ?? [],
      uncovered: hint?.uncovered ?? [],
      ticket: ticket
        ? { ...ticketView(ticket), mine: mine.has(ticket.id), no_credit: unpaid.has(ticket.id) }
        : null,
      created_by: r.createdBy,
      said_by: said.get(r.id) ?? null,
      created_at: r.createdAt.toISOString(),
      rev: r.rev,
    };
  });
}

function attachOf(r: Row, names: Awaited<ReturnType<typeof namesOf>>): RequestView['attach'] {
  const a = r.place?.attach;
  if (!a) return null;
  const repo = a.path.split('/').pop()!;
  if (r.reason === 'not_connected') return { repo, state: 'ask', granted_by: null };
  if (r.status === 'waiting' && r.reason === 'failed' && a.no_build)
    return { repo, state: 'no_build', granted_by: null };
  // moved somewhere else since: that place was connected before
  return r.status === 'ticketed' && a.project_id === r.place?.project_id
    ? { repo, state: 'added', granted_by: names.get(a.granted_by ?? '') ?? null }
    : null;
}

function helpedBy(r: Row, names: Awaited<ReturnType<typeof namesOf>>): RequestView['handed_to'] {
  const who = r.origin === 'collect' ? undefined : names.get(r.scopeUserId ?? '');
  const seen = r.status === 'ticketed' || r.status === 'joined';
  return who ? { ...who, at: seen ? r.updatedAt.toISOString() : null } : null;
}

/** How far those are that someone else looks into: five words, whatever was found (第 38 条). */
async function progressOf(tx: Tx, rows: Row[], at: TicketsOf) {
  const ids = [...new Set(rows.flatMap((r) => at.id(r) ?? []))];
  const far = new Map<string, RequestProgress>();
  if (ids.length)
    await withAllProjects(tx, async () => {
      for (const t of await tx.select().from(tickets).where(inArray(tickets.id, ids)))
        far.set(
          t.id,
          t.deletedAt || t.closeReason === 'cancelled'
            ? 'dropped'
            : (await isUsable(tx, t))
              ? 'done'
              : // approved is not live yet (06 §16.22 第 27 条)
                ['in_review', 'approved'].includes(t.status)
                ? 'review'
                : 'fixing',
        );
    });
  return new Map(
    rows.map((r): [string, RequestProgress] => {
      const s = far.get(at.id(r) ?? '');
      return [r.id, r.deletedAt || s === 'dropped' ? 'dropped' : (s ?? 'looking')];
    }),
  );
}

async function namesOf(tx: Tx, ids: string[]) {
  if (!ids.length) return new Map<string, { user_id: string; name: string }>();
  const rows = await tx
    .select({ user_id: users.id, name: users.displayName })
    .from(users)
    .where(inArray(users.id, ids));
  return new Map(rows.map((u) => [u.user_id, u]));
}

/** Those being fixed whose round waits for the model account to be topped up. */
async function outOfCreditOf(tx: Tx, ts: (typeof tickets.$inferSelect)[]): Promise<Set<string>> {
  const ids = ts.filter((x) => x.status === 'fixing').map((x) => x.id);
  if (!ids.length) return new Set();
  const now = await tx
    .select({ id: tickets.id, flow: rounds.flowInstanceId })
    .from(rounds)
    .innerJoin(
      tickets,
      and(eq(tickets.id, rounds.ticketId), eq(tickets.currentRound, rounds.roundNo)),
    )
    .where(and(inArray(rounds.ticketId, ids), eq(rounds.status, 'fixing')));
  const flows = await flowsOutOfCredit(
    tx,
    now.flatMap((x) => x.flow ?? []),
  );
  return new Set(now.flatMap((x) => (x.flow && flows.has(x.flow) ? x.id : [])));
}

function ticketView(
  t: typeof tickets.$inferSelect,
): Omit<NonNullable<RequestView['ticket']>, 'mine' | 'no_credit'> {
  const { id, no, title, status } = ticketSummary(t);
  return { id, no, title, status: status as NonNullable<RequestView['ticket']>['status'] };
}
