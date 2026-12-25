// Which tickets a report may be the same problem as (docs/06 §16.22 第 5、6、8 条). What its author may not
// see is not in the query's reach, so it cannot be told from what is not there. Everything read here holds
// for the reader the transaction is of; the caller has the author's places from `codePlaces`.
import { isRecording, type RequestEvidence } from '@cloudcraft/core-protocol';
import { inArray, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { requestFiles, tickets } from '../db/schema/index.ts';
import { codePlaces, reportText, type RequestRow } from './find-code-repo.ts';
import { reportsOfTickets } from './request-repo.ts';

type Ticket = typeof tickets.$inferSelect;

export interface SameCandidate {
  ticket: Ticket;
  primary: RequestRow;
  /** the first one and those put with it */
  reports: RequestRow[];
}

export interface SameLimits {
  days: number;
  max: number;
}

/** What is compared when tickets are put in order: the start of the report. */
const QUERY_CHARS = 600;
/** Something a screenshot or a recording may be the same as; a log file is not. */
const PICTURES = sql`(f.content_type like 'image/%' or f.content_type like 'video/%')`;
export const isPicture = (contentType: string) =>
  contentType.startsWith('image/') || isRecording(contentType);

/**
 * The tickets still worked on that the author may make tickets next to, likeliest first: named in the
 * report or with the same picture, then by likeness, then the latest. `open` drops the approved ones that
 * are on their way out already.
 */
export async function sameCandidates(
  tx: Tx,
  r: RequestRow,
  o: SameLimits & {
    projectId?: string;
    /** only those made since, but for the ones shown already */
    since?: Date;
    seen?: string[];
    /** only this one, by its id or number; the limit does not count then */
    ref?: string;
    open: (t: Ticket) => Promise<boolean>;
  },
): Promise<SameCandidate[]> {
  const places = await codePlaces(tx, r.scopeUserId, { excluded: r.place?.excluded });
  const projectIds = [...new Set(places.map((p) => p.projectId))].filter(
    (id) => !o.projectId || id === o.projectId,
  );
  if (!projectIds.length) return [];
  const said = reportText(r);
  const q = said.slice(0, QUERY_CHARS);
  const { rows } = await tx.execute<{ id: string }>(sql`
    select t.id from tickets t
      join lateral (select p.id, p.same, p.text from ticket_requests p
        where p.ticket_id = t.id and p.deleted_at is null
        order by p.created_at, p.id limit 1) p on true
     where t.deleted_at is null
       and t.project_id = any(${sql.param(projectIds)}::uuid[])
       and t.status in ('pending', 'fixing', 'needs_help', 'rework', 'in_review', 'approved')
       and t.created_at > now() - make_interval(days => ${o.days})
       and ${o.since ? sql`t.created_at > ${o.since.toISOString()}::timestamptz` : sql`true`}
       and t.id::text <> all(${sql.param(o.seen ?? [])}::text[])
       and ${o.ref ? sql`(t.id::text = lower(${o.ref}) or 'M-' || t.seq_no = upper(${o.ref}))` : sql`true`}
       and p.id <> ${r.id}::uuid
       and p.id::text <> all(${sql.param(r.same?.not_same ?? [])}::text[])
       and not coalesce(p.same->'not_same', '[]'::jsonb) ? ${r.id}
     order by (
         position('m-' || t.seq_no in lower(${said})) > 0
         or position(t.id::text in lower(${said})) > 0
         or (t.external_key <> '' and position(lower(t.external_key) in lower(${said})) > 0)
         or exists (select 1 from request_files f
              join request_files g on g.sha256 = f.sha256 and g.workspace_id = f.workspace_id
              join ticket_requests x on x.id = g.request_id and x.deleted_at is null
             where f.request_id = ${r.id}::uuid and f.deleted_at is null and g.deleted_at is null
               and ${PICTURES} and (x.id = p.id or x.joined_to = p.id))
       ) desc nulls last,
       greatest(
         bigm_similarity(t.title, ${q}),
         bigm_similarity(t.title || ' ' || left(coalesce(nullif(p.text, ''), t.body), 500), ${q})
       ) desc,
       t.created_at desc
     limit ${o.max * 2}`);
  if (!rows.length) return [];
  const ids = rows.map((x) => x.id);
  const found = new Map(
    (await tx.select().from(tickets).where(inArray(tickets.id, ids))).map((t) => [t.id, t]),
  );
  const reports = await reportsOfTickets(tx, ids);
  const out: SameCandidate[] = [];
  for (const id of ids) {
    const t = found.get(id);
    const said = reports.get(id) ?? [];
    if (!t || !said[0] || !(await o.open(t))) continue;
    out.push({ ticket: t, primary: said[0], reports: said });
    if (out.length >= o.max) break;
  }
  return out;
}

/** The pictures of these requests, by what is in them. */
export async function picturesOf(tx: Tx, requestIds: string[]) {
  if (!requestIds.length) return [];
  const rows = await tx
    .select({
      requestId: requestFiles.requestId,
      name: requestFiles.name,
      contentType: requestFiles.contentType,
      sha256: requestFiles.sha256,
    })
    .from(requestFiles)
    .where(
      sql`${inArray(requestFiles.requestId, requestIds)} and ${requestFiles.deletedAt} is null`,
    );
  return rows.filter((f) => isPicture(f.contentType));
}

/** How far back something must have been seen to be what everybody has. */
const COMMON_DAYS = 180;
const COMMON_READ = 1_000;

export interface OtherTicket {
  /** what was said and what was found, as one text */
  words: string;
  pictures: Set<string>;
  code: RequestEvidence[];
}

/** The project's other tickets of the last half year: what several of them have tells nothing (第 8 条). */
export async function othersIn(tx: Tx, t: Ticket): Promise<OtherTicket[]> {
  const { rows } = await tx.execute<{ id: string; title: string; body: string }>(sql`
    select t.id, t.title, left(t.body, 4000) as body from tickets t
     where t.deleted_at is null and t.project_id = ${t.projectId}::uuid and t.id <> ${t.id}::uuid
       and t.created_at > now() - make_interval(days => ${COMMON_DAYS})
     order by t.created_at desc limit ${COMMON_READ}`);
  const reports = await reportsOfTickets(
    tx,
    rows.map((x) => x.id),
  );
  const pictures = new Map<string, Set<string>>();
  for (const f of await picturesOf(
    tx,
    [...reports.values()].flat().map((r) => r.id),
  ))
    pictures.set(f.requestId!, (pictures.get(f.requestId!) ?? new Set()).add(f.sha256));
  return rows.map((x) => {
    const said = reports.get(x.id) ?? [];
    return {
      words: [x.title, x.body, ...said.flatMap(wordsIn)].join('\n'),
      pictures: new Set(said.flatMap((r) => [...(pictures.get(r.id) ?? [])])),
      code: said.flatMap(codeIn),
    };
  });
}

/** Everything a request says in words, what was read in its pictures included. */
export const wordsIn = (r: RequestRow): string[] => [
  reportText(r),
  ...(r.leads?.phrase ? [r.leads.phrase] : []),
  ...(r.leads?.evidence ?? []).flatMap((e) => (e.kind === 'code' && e.quote ? [e.quote] : [])),
];

export const codeIn = (r: RequestRow): RequestEvidence[] =>
  (r.leads?.evidence ?? []).filter((e) => e.kind === 'code' && e.path && e.line);
