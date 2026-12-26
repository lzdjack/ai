// What the AI looked for in a project's server logs, and who may read what it found (docs/06 §16.23.1
// 第 21～23 条). Kept apart from the logs' own settings: a conversation shows these too, and it must not
// pull in the services and executors behind a log. What a log says leaves in one answer alone
// (lookupEntries), to those raw_viewers names.
import {
  LOG_SLOTS,
  grants,
  type AiItem,
  type LogLookup,
  type LogLookupEntries,
  type LogLookupList,
  type LogLookupQuery,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import type { Db, Orm, Tx } from '../db/client.ts';
import { projects, tickets } from '../db/schema/index.ts';
import { lookupResult, lookupsWhere, type LookupIn } from '../repo/log-repo.ts';
import { servicesFilling } from './code-slots.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { readEntries } from './log-entries.ts';
import { ticketName } from './ticket-action.ts';
import { canSeeProject } from './ticket-owner.ts';

export const MANAGE = 'core:projects:manage';
const VIEW = 'core:tickets:view';
const SEARCH = LOG_SLOTS[0];
const PAGE = 20;

type Project = typeof projects.$inferSelect;

export async function projectOf(tx: Tx, projectId: string): Promise<Project> {
  const [p] = await tx.select().from(projects).where(eq(projects.id, projectId));
  if (!p || p.deletedAt) throw new ApiFailure(404, 'project.not_found');
  return p;
}

/** Who may change the logs of a project. */
export const manages = async (tx: Tx, userId: string, projectId: string) =>
  (await canSeeProject(tx, userId, projectId)) &&
  grants(await permissionsOf(tx, userId, projectId), MANAGE);

/** The project, for who may change its logs. */
export async function managed(tx: Tx, userId: string, projectId: string) {
  const p = await projectOf(tx, projectId);
  if (!(await manages(tx, userId, projectId)))
    throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
  return p;
}

/** Whether the caller may read what was found, per project. */
function rawReader(tx: Tx, userId: string) {
  const known = new Map<string, Promise<boolean>>();
  const ask = async (projectId: string) => {
    if (!(await canSeeProject(tx, userId, projectId))) return false;
    const [p] = await tx
      .select({ settings: projects.logSettings })
      .from(projects)
      .where(eq(projects.id, projectId));
    const permissions = await permissionsOf(tx, userId, projectId);
    return (
      grants(permissions, MANAGE) ||
      (p?.settings.raw_viewers === 'ticket_viewers' && grants(permissions, VIEW))
    );
  };
  return (projectId: string) => {
    if (!known.has(projectId)) known.set(projectId, ask(projectId));
    return known.get(projectId)!;
  };
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

async function viewsOf(tx: Tx, userId: string, rows: LookupIn[]): Promise<LogLookup[]> {
  const canRead = rawReader(tx, userId);
  const services = rows.some((r) => r.moduleId) ? await servicesFilling(tx, LOG_SLOTS, SEARCH) : [];
  const out: LogLookup[] = [];
  for (const r of rows)
    out.push({
      id: r.l.id,
      at: r.l.createdAt.toISOString(),
      ticket_id: r.l.ticketId,
      ticket_no: ticketName(r),
      source_name: r.l.sourceName,
      environment_name: r.l.environmentName,
      env_tier: r.envTier,
      place_name: r.runnerName ?? services.find((s) => s.moduleId === r.moduleId)?.name ?? null,
      query: r.l.query,
      time_from: iso(r.l.timeFrom),
      time_to: iso(r.l.timeTo),
      first_at: iso(r.l.firstAt),
      found: r.l.found,
      truncated: r.l.truncated,
      outcome: r.l.outcome as LogLookup['outcome'],
      can_see_raw: await canRead(r.l.projectId),
    });
  return out;
}

const CURSOR = /^(\d{4}-\d\d-\d\d[ T][\d:.+-]+)~([0-9a-f-]{36})$/;

async function pageOf(
  tx: Tx,
  userId: string,
  where: { projectId: string } | { ticketId: string },
  q: LogLookupQuery,
): Promise<LogLookupList> {
  const [, at, id] = CURSOR.exec(q.cursor ?? '') ?? [];
  const limit = q.limit ?? PAGE;
  const rows = await lookupsWhere(tx, where, limit + 1, at && id ? { at, id } : null);
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  const more = rows.length > limit;
  return {
    items: await viewsOf(tx, userId, shown),
    next_cursor: more && last ? `${last.at}~${last.l.id}` : null,
    has_more: more,
  };
}

/** 最近查过: every time the AI looked in a log of the project. */
export const projectLookups = (
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  q: LogLookupQuery,
): Promise<LogLookupList> =>
  inWorkspace(db, userId, ws, async (tx) => {
    await managed(tx, userId, projectId);
    return pageOf(tx, userId, { projectId }, q);
  });

export const ticketLookups = (
  db: Db,
  userId: string,
  ws: string,
  ticketId: string,
  q: LogLookupQuery,
): Promise<LogLookupList> =>
  inWorkspace(db, userId, ws, async (tx) => {
    const [t] = await tx
      .select({ projectId: tickets.projectId })
      .from(tickets)
      .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)));
    if (!t) throw new ApiFailure(404, 'ticket.not_found');
    if (!grants(await permissionsOf(tx, userId, t.projectId), VIEW))
      throw new ApiFailure(403, 'auth.forbidden', { permission: VIEW });
    return pageOf(tx, userId, { ticketId }, q);
  });

/** 看原文: the only answer of the whole server with what a log says in it, as the AI was given it. */
export const lookupEntries = (
  db: Db,
  userId: string,
  ws: string,
  id: string,
): Promise<LogLookupEntries> =>
  inWorkspace(db, userId, ws, async (tx) => {
    const [r] = await lookupsWhere(tx, { ids: [id] }, 1, null);
    if (!r || !(await canSeeProject(tx, userId, r.l.projectId)))
      throw new ApiFailure(404, 'log_lookup.not_found');
    if (!(await rawReader(tx, userId)(r.l.projectId)))
      throw new ApiFailure(403, 'log_lookup.raw_hidden');
    if (!r.l.found) return { items: [], truncated: r.l.truncated };
    const text = await lookupResult(tx, id);
    if (text === null) throw new ApiFailure(404, 'log_lookup.not_found');
    return { items: readEntries(text), truncated: r.l.truncated };
  });

/** The lookups a page of a conversation speaks of, as its reader may see them now. */
export async function fillLookups(
  tx: Tx | Orm,
  userId: string,
  t: { items: AiItem[]; lookups: Map<number, string> },
) {
  if (!t.lookups.size) return;
  const rows = await lookupsWhere(tx as Tx, { ids: [...t.lookups.values()] }, t.lookups.size, null);
  const views = new Map((await viewsOf(tx as Tx, userId, rows)).map((v) => [v.id, v]));
  for (const item of t.items) {
    const v = views.get(t.lookups.get(item.id) ?? '');
    if (v) item.log_lookup = v;
  }
}
