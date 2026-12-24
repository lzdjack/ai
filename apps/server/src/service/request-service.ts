// 说一句就行 (docs/06 §16.20.1 第 29～32、46～48 条): a problem is kept as it was said, and becomes a ticket
// as soon as its place is known — named by the person, by a collection rule, or the only one there is.
// Until then it waits for someone to say where. Its author reads it, whoever was asked, and those who
// manage projects; to anyone else it does not exist.
import {
  grants,
  maskSecrets,
  SECRET_MASK,
  type AnswerRequest,
  type CreateRequest,
  type DeleteResult,
  type IntakeItem,
  type RequestFields,
  type RequestList,
  type RequestListQuery,
  type RequestPlace,
  type RequestView,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { connectors, projects, requestFiles, ticketRequests, tickets } from '../db/schema/index.ts';
import { insertRow, softDelete, updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { filesForRequest } from './evidence-service.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { hintsOf, publishRequest, ticketOfCollected } from './intake-service.ts';
import { deleteEventOf } from './oplog-service.ts';
import { assertMayRequest, mayCreateIn, onlyPlace } from './request-places.ts';
import { createTicket, startWaitingOwnerRound, ticketSummary } from './ticket-service.ts';

type Row = typeof ticketRequests.$inferSelect;
type FileRow = typeof requestFiles.$inferSelect;

const PAGE = 50;
const TITLE_MAX = 120;
const masked = (s: string) => maskSecrets(s).text;

/** Those this person may read; the rest do not exist for them. */
async function readable(tx: Tx, userId: string) {
  const live = isNull(ticketRequests.deletedAt);
  if (grants(await permissionsOf(tx, userId), 'core:projects:manage')) return live;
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

/** The first line of what was said; of only files, the name of the first. */
function titleOf(text: string, files: FileRow[]) {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  return (line ?? tr('request.title_of_file', { name: files[0]?.name ?? '' })).slice(0, TITLE_MAX);
}

/** Its ticket in that place, for what a person said. */
async function ticketOf(
  tx: Tx,
  ctx: ActorCtx,
  r: { createdBy: string; text: string; fields: RequestFields },
  files: FileRow[],
  place: RequestPlace,
  /** the person filled in the rest knowing this was the place */
  named: boolean,
) {
  const { ticket } = await createTicket(tx, ctx, {
    projectId: place.project_id,
    createdBy: r.createdBy,
    title: r.fields.title ?? titleOf(r.text, files),
    body: r.text,
    kind: r.fields.kind,
    priority: r.fields.priority,
    assigneeId: r.fields.assignee_user_id,
    reproEnvCode: r.fields.repro_env_code,
    files,
    lenient: !named,
  });
  // nobody named to fix it: the project may pick one now (§16.20.1 U5)
  await startWaitingOwnerRound(tx, ctx, ticket.id);
  return ticket.id;
}

/**
 * A request, kept once however often it is sent under the same id. With a place it is a ticket within the
 * same transaction; without one it waits.
 */
export function createRequest(
  db: Db,
  userId: string,
  ws: string,
  req: CreateRequest,
): Promise<RequestView> {
  const text = masked((req.text ?? '').trim());
  if (!text && !req.file_ids?.length) throw new ApiFailure(422, 'request.empty');
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const id = req.id ?? crypto.randomUUID();
    if (req.id) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:request'), hashtext(${id}))`);
      const [had] = await tx.select().from(ticketRequests).where(eq(ticketRequests.id, id));
      if (had) {
        if (had.createdBy !== userId || had.deletedAt)
          throw new ApiFailure(404, 'request.not_found');
        return (await views(tx, userId, [had]))[0]!;
      }
    }
    await assertMayRequest(tx, userId);
    const { project_id: asked, ...rest } = req.fields ?? {};
    const fields: RequestFields = {
      ...rest,
      ...(rest.title ? { title: masked(rest.title) } : {}),
    };
    let place: RequestPlace | null = null;
    if (asked) {
      if (!(await placeable(tx, userId, asked)))
        throw new ApiFailure(404, 'request.place_unavailable');
      place = { project_id: asked, by: 'person' };
    } else {
      const only = await onlyPlace(tx, userId);
      if (only) place = { project_id: only, by: 'only' };
    }
    const files = await filesForRequest(tx, userId, req.file_ids ?? []);
    const ticketId = place
      ? await ticketOf(tx, ctx, { createdBy: userId, text, fields }, files, place, !!asked)
      : null;
    const row = await insertRow(tx, ctx, ticketRequests, {
      id,
      origin: 'manual',
      text,
      fields,
      createdBy: userId,
      scopeUserId: userId,
      status: ticketId ? 'ticketed' : 'waiting',
      reason: ticketId ? null : 'not_found',
      place,
      ticketId,
      decidedBy: asked ? userId : null,
    });
    for (const f of files)
      await updateRow(tx, ctx, requestFiles, f.id, { requestId: row.id } as never);
    await publishRequest(tx, ctx, row);
    return (await views(tx, userId, [row]))[0]!;
  });
}

/** A place this person may send a request to. One they do not see and one that is not there are the same. */
async function placeable(tx: Tx, userId: string, projectId: string) {
  const [p] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)));
  return !!p && (await mayCreateIn(tx, userId, projectId));
}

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
          await readable(tx, userId),
          q.status ? eq(ticketRequests.status, q.status) : undefined,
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
      items: await views(tx, userId, page),
      next_cursor: more ? page.at(-1)!.id : null,
      has_more: more,
    };
  });
}

export function getRequest(db: Db, userId: string, ws: string, id: string): Promise<RequestView> {
  return inWorkspace(
    db,
    userId,
    ws,
    async (tx) => (await views(tx, userId, [await requestRow(tx, userId, id)]))[0]!,
  );
}

/** Where its code is, said by a person: the ticket is made there at once. */
export function answerRequest(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: AnswerRequest,
): Promise<RequestView> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const r = await held(tx, userId, id);
    if (r.status !== 'waiting' && r.status !== 'asking')
      throw new ApiFailure(409, 'request.not_asking');
    if (!(await placeable(tx, userId, req.place)))
      throw new ApiFailure(404, 'request.place_unavailable');
    let place: RequestPlace = { project_id: req.place, by: 'person' };
    let ticketId: string;
    if (r.origin === 'collect') {
      const out = await ticketOfCollected(tx, ctx, r, req.place);
      // handed over again while an earlier ticket of it was open: it went on there
      place = { ...place, project_id: out.project_id! };
      ticketId = out.ticket_id!;
      await startWaitingOwnerRound(tx, ctx, ticketId);
    } else {
      const files = await tx
        .select()
        .from(requestFiles)
        .where(and(eq(requestFiles.requestId, r.id), isNull(requestFiles.deletedAt)))
        .orderBy(asc(requestFiles.createdAt));
      ticketId = await ticketOf(
        tx,
        ctx,
        { createdBy: r.createdBy ?? userId, text: r.text, fields: r.fields },
        files,
        place,
        false,
      );
    }
    const row = await updateRow(
      tx,
      ctx,
      ticketRequests,
      r.id,
      { status: 'ticketed', reason: null, place, ticketId, decidedBy: userId } as never,
      { expectedRev: req.rev },
    );
    await publishRequest(tx, ctx, row);
    return (await views(tx, userId, [row]))[0]!;
  });
}

/** 不修了: off the list, back from 操作记录. */
export function deleteRequest(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  rev: number,
): Promise<DeleteResult> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const r = await held(tx, userId, id);
    const row = await softDelete(tx, ctx, ticketRequests, r.id, {
      expectedRev: rev,
      patch: { status: 'archived' },
    });
    await publishRequest(tx, ctx, row);
    return { ok: true as const, event_id: await deleteEventOf(tx, r.id) };
  });
}

/** The row, held for a change; 409 once it is a ticket. The connector first, as a pull does. */
async function held(tx: Tx, userId: string, id: string): Promise<Row> {
  const { connectorId } = await requestRow(tx, userId, id);
  if (connectorId)
    await tx
      .select({ id: connectors.id })
      .from(connectors)
      .where(eq(connectors.id, connectorId))
      .for('no key update');
  await tx
    .select({ id: ticketRequests.id })
    .from(ticketRequests)
    .where(eq(ticketRequests.id, id))
    .for('update');
  const r = await requestRow(tx, userId, id);
  if (r.status === 'ticketed') throw new ApiFailure(409, 'request.already_ticketed');
  return r;
}

/** As this reader sees them: no project, ticket or value of a place they do not see. */
async function views(tx: Tx, userId: string, rows: Row[]): Promise<RequestView[]> {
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
  const ticketIds = rows.flatMap((r) => r.ticketId ?? []);
  const seenTickets = ticketIds.length
    ? await tx
        .select()
        .from(tickets)
        .where(and(inArray(tickets.id, ticketIds), isNull(tickets.deletedAt)))
    : [];
  const hints = await hintsOf(
    tx,
    rows.filter((r) => r.connectorId && r.status !== 'ticketed'),
  );
  const seenProjects = new Set(
    (await tx.select({ id: projects.id }).from(projects).where(isNull(projects.deletedAt))).map(
      (p) => p.id,
    ),
  );
  return rows.map((r) => {
    const own = files.filter((f) => f.requestId === r.id);
    const item = r.item as IntakeItem | null;
    const title = item
      ? masked(item.title).slice(0, TITLE_MAX)
      : (r.fields.title ?? titleOf(r.text, own));
    const ticket = seenTickets.find((t) => t.id === r.ticketId);
    const hint = hints.get(r.id);
    return {
      id: r.id,
      origin: r.origin as RequestView['origin'],
      status: r.status as RequestView['status'],
      reason: r.reason as RequestView['reason'],
      title,
      text: r.text,
      masked: r.text.includes(SECRET_MASK) || title.includes(SECRET_MASK),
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
      place: r.place && seenProjects.has(r.place.project_id) ? r.place : null,
      candidate_project_ids: hint?.projectIds.filter((id) => seenProjects.has(id)) ?? [],
      uncovered: hint?.uncovered ?? [],
      ticket: ticket ? ticketView(ticket) : null,
      created_by: r.createdBy,
      created_at: r.createdAt.toISOString(),
      rev: r.rev,
    };
  });
}

function ticketView(t: typeof tickets.$inferSelect): NonNullable<RequestView['ticket']> {
  const { id, no, title, status } = ticketSummary(t);
  return { id, no, title, status: status as NonNullable<RequestView['ticket']>['status'] };
}
