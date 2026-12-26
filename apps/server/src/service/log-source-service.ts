// The server logs of a project (docs/06 §16.23.1 第 1～4、23、25～28 条; 01 §10.25): which there are and
// whether the AI may look in them, trying one, and what was looked for. Whoever sees the project sees which
// logs it has; where they are and changing them takes core:projects:manage. What a log says leaves in one
// answer alone (lookupEntries), to those raw_viewers names.
import crypto from 'node:crypto';
import {
  KERNEL_LOGS,
  LOG_SLOTS,
  cutLog,
  grants,
  type CheckLogSourceRequest,
  type CreateLogSourceRequest,
  type DeleteResult,
  type LogCheck,
  type LogLocation,
  type LogLookup,
  type LogLookupEntries,
  type LogLookupList,
  type LogLookupQuery,
  type LogSettings,
  type LogSourceList,
  type LogSourceRow,
  type SaveLogSettingsRequest,
  type UpdateLogSourceRequest,
} from '@cloudcraft/core-protocol';
import type { AiItem } from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import type { Db, Orm, Tx } from '../db/client.ts';
import {
  environments,
  logSources,
  projects,
  tickets,
  type LastLogCheck,
} from '../db/schema/index.ts';
import { insertRow, RevConflictError, softDelete, updateRow } from '../db/write.ts';
import {
  lastChangedBy,
  lastLookups,
  logRunners,
  logSourcesOf,
  lookupResult,
  lookupsWhere,
  recentLookups,
  type LogSource,
  type LogSourceIn,
  type LookupIn,
} from '../repo/log-repo.ts';
import { inPersonalSpace } from '../repo/runner-repo.ts';
import { servicesFilling } from './code-slots.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { tr, type Locale } from './i18n.ts';
import { inWorkspace, permissionsOf, projectMembersWith } from './iam-service.ts';
import { readEntries } from './log-entries.ts';
import { checkFiles, checkService, logServiceOf } from './log-search.ts';
import { deleteEventOf } from './oplog-service.ts';
import { readClaims, signClaims } from './signed-claims.ts';
import type { SourceSettings } from './source-service.ts';
import { ticketName } from './ticket-action.ts';
import { canSeeProject } from './ticket-owner.ts';
import { scrub } from './vault.ts';

const MANAGE = 'core:projects:manage';
const VIEW = 'core:tickets:view';
const SEARCH = LOG_SLOTS[0];
const PAGE = 20;
/** how long a try stands for saving what was tried */
const CHECKED_MS = 60 * 60_000;
/** the one line of its last record that is kept with a log */
const LINE_CHARS = 200;

type Project = typeof projects.$inferSelect;

async function projectOf(tx: Tx, projectId: string): Promise<Project> {
  const [p] = await tx.select().from(projects).where(eq(projects.id, projectId));
  if (!p || p.deletedAt) throw new ApiFailure(404, 'project.not_found');
  return p;
}

const manages = async (tx: Tx, userId: string, projectId: string) =>
  (await canSeeProject(tx, userId, projectId)) &&
  grants(await permissionsOf(tx, userId, projectId), MANAGE);

/** The project, for who may change its logs. */
async function managed(tx: Tx, userId: string, projectId: string) {
  const p = await projectOf(tx, projectId);
  if (!(await manages(tx, userId, projectId)))
    throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
  return p;
}

/** Someone else's change since, by name; a name already taken. */
async function saving<T>(tx: Tx, type: string, id: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof RevConflictError)
      throw new ApiFailure(409, 'log_source.changed', {
        rev: e.currentRev,
        by_name: (await lastChangedBy(tx, type, id)) ?? tr('logs.someone'),
      });
    throw taken(e);
  }
}
const taken = (e: unknown) =>
  pgCode(e) === '23505' ? new ApiFailure(409, 'log_source.name_taken') : e;

// ---------- where a log is ----------

const locationOf = (s: LogSource): LogLocation => ({
  kind: s.kind as LogLocation['kind'],
  runner_id: s.runnerId,
  paths: s.paths,
  module_id: s.moduleId,
  remote_source: s.remoteSource,
});

const Bad = () => new ApiFailure(400, 'log_source.path_invalid');

/** Only what its kind has, the same place always written the same way. */
function placed(l: LogLocation): LogLocation {
  if (l.kind === 'files') {
    if (!l.runner_id || !l.paths?.length) throw Bad();
    const paths = [...new Set(l.paths.map((p) => p.trim()))];
    return { kind: 'files', runner_id: l.runner_id, paths, module_id: null, remote_source: null };
  }
  const source = l.remote_source?.trim();
  if (!l.module_id || !source) throw Bad();
  return {
    kind: 'service',
    runner_id: null,
    paths: null,
    module_id: l.module_id,
    remote_source: source,
  };
}

const columnsOf = (l: LogLocation) => ({
  kind: l.kind,
  runnerId: l.runner_id,
  paths: l.paths,
  moduleId: l.module_id,
  remoteSource: l.remote_source,
});

// ---------- 试一下 ----------

/** What LogCheck.checked says: this place could be read, by the server's own word. */
interface Checked {
  exp: number;
  ws: string;
  project: string;
  /** of the location */
  hash: string;
  last: LastLogCheck;
}

const hashOf = (l: LogLocation) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify([l.kind, l.runner_id, l.paths, l.module_id, l.remote_source]))
    .digest('base64url');

function tried(
  s: SourceSettings,
  ws: string,
  projectId: string,
  l: LogLocation,
  token: string | undefined,
): LastLogCheck {
  const c = token ? readClaims<Checked>(s.masterKey, KERNEL_LOGS, token) : null;
  if (!c || c.ws !== ws || c.project !== projectId || c.hash !== hashOf(l))
    throw new ApiFailure(409, 'log_source.not_checked');
  return c.last;
}

/** Looks at the place now, saved or not; what is wrong with a location stands next to it. */
export async function checkLogSource(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  projectId: string,
  req: CheckLogSourceRequest,
  locale: Locale,
): Promise<LogCheck> {
  const l = placed(req.location);
  const at = await inWorkspace(db, userId, ws, async (tx) => {
    const p = await managed(tx, userId, projectId);
    const fields = p.logSettings.mask_fields;
    if (l.kind === 'files') {
      const r = (await logRunners(tx, userId, await inPersonalSpace(tx))).find(
        (x) => x.id === l.runner_id,
      );
      if (!r) throw new ApiFailure(404, 'runner.not_found');
      if (!r.online) throw new ApiFailure(409, 'log_source.runner_offline');
      return { fields };
    }
    const svc = await logServiceOf(tx, s.masterKey, ws, l.module_id!).catch(unavailable(locale));
    return { fields, svc };
  });
  const seen = at.svc
    ? await checkService(at.svc, l.remote_source!, at.fields).then(
        (last) => ({ paths: [], last, timed: !!last?.at }),
        unavailable(locale),
      )
    : await checkFiles(l.runner_id!, {
        paths: l.paths!,
        timezone: req.timezone,
        mask_fields: at.fields,
      });
  const last = scrub(seen.last, at.svc?.reach.token ? [at.svc.reach.token] : []);
  const ok = seen.paths.every((p) => p.problem === null);
  const claims: Checked = {
    exp: Date.now() + CHECKED_MS,
    ws,
    project: projectId,
    hash: hashOf(l),
    last: {
      at: new Date().toISOString(),
      timed: seen.timed,
      line: last && cutLine(last.text),
    },
  };
  return {
    ok,
    paths: seen.paths.map((p) => {
      const code = p.problem && `log_source.${p.problem}`;
      return {
        ...p,
        problem: code ? { code, message: tr(`error.${code}`, { path: p.path }, locale) } : null,
      };
    }),
    last: last && { ...last, text: cutLog(last.text) },
    timed: seen.timed,
    checked: ok ? signClaims(s.masterKey, KERNEL_LOGS, claims) : null,
  };
}

const cutLine = (text: string) => {
  const line = text.split('\n', 1)[0]!;
  return line.length > LINE_CHARS
    ? `${line.slice(0, LINE_CHARS - 1)}…`.replace(/\p{Cs}/gu, '')
    : line;
};

/** Whatever keeps a service from answering is one thing to the person adding a log. */
const unavailable =
  (locale: Locale) =>
  (e: unknown): never => {
    if (!(e instanceof ApiFailure)) throw e;
    const said = (e.data as { error?: string } | undefined)?.error;
    throw new ApiFailure(409, 'log_source.service_unavailable', {
      error:
        said ??
        tr(
          e.code === 'code_slot.service_gone' ? 'logs.gone.service' : `error.${e.code}`,
          undefined,
          locale,
        ),
    });
  };

// ---------- the list ----------

export function listLogSources(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
): Promise<LogSourceList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const p = await projectOf(tx, projectId);
    const manage = await manages(tx, userId, projectId);
    const services = await servicesFilling(tx, LOG_SLOTS, SEARCH);
    const rows = await logSourcesOf(tx, projectId);
    const looked = await lastLookups(tx, projectId);
    const row = (x: LogSourceIn): LogSourceRow => {
      const l = looked.get(x.s.id);
      const check = x.s.lastCheck;
      return {
        id: x.s.id,
        name: x.s.name,
        environment_id: x.s.environmentId,
        environment_name: x.environmentName,
        env_tier: x.envTier,
        kind: x.s.kind as LogSourceRow['kind'],
        enabled: x.s.enabled,
        timezone: x.s.timezone,
        place: placeOf(x, services),
        location: manage ? locationOf(x.s) : null,
        last_check: check && { ...check, line: manage ? check.line : null },
        last_lookup: l
          ? { at: new Date(l.created_at).toISOString(), outcome: l.outcome, found: l.found }
          : null,
        rev: x.s.rev,
      };
    };
    return {
      items: rows.map(row),
      settings: p.logSettings,
      rev: p.rev,
      can_manage: manage,
      managers: (
        await projectMembersWith(tx, MANAGE, projectId, (u) => manages(tx, u, projectId))
      ).map((m) => m.name),
      runners: manage ? await logRunners(tx, userId, await inPersonalSpace(tx)) : [],
      services: manage ? services.map((x) => ({ module_id: x.moduleId, name: x.name })) : [],
      recent_lookups: await recentLookups(tx, projectId),
    };
  });
}

type Services = Awaited<ReturnType<typeof servicesFilling>>;

function placeOf(x: LogSourceIn, services: Services): LogSourceRow['place'] {
  if (x.s.kind === 'files')
    return {
      name: x.runner?.name ?? tr('logs.gone.runner'),
      online: !!x.runner?.online,
      paths: x.s.paths?.length ?? 0,
    };
  const svc = services.find((v) => v.moduleId === x.s.moduleId);
  return { name: svc?.name ?? tr('logs.gone.service'), online: !!svc, paths: 0 };
}

// ---------- changing them ----------

async function environmentIn(tx: Tx, projectId: string, id: string) {
  const [e] = await tx
    .select({ id: environments.id })
    .from(environments)
    .where(
      and(
        eq(environments.id, id),
        eq(environments.projectId, projectId),
        isNull(environments.deletedAt),
      ),
    );
  if (!e) throw new ApiFailure(404, 'environment.not_found');
}

function zone(timezone: string | null): string | null {
  if (timezone === null) return null;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone;
  } catch {
    throw new ApiFailure(400, 'log_source.timezone_invalid');
  }
}

export function createLogSource(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  projectId: string,
  req: CreateLogSourceRequest,
): Promise<LogSourceList> {
  const l = placed(req.location);
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await managed(tx, userId, projectId);
    await environmentIn(tx, projectId, req.environment_id);
    const lastCheck = tried(s, ws, projectId, l, req.checked);
    await insertRow(tx, ctx, logSources, {
      projectId,
      name: req.name.trim(),
      environmentId: req.environment_id,
      ...columnsOf(l),
      timezone: zone(req.timezone),
      lastCheck,
      enabled: false,
    }).catch((e: unknown) => {
      throw taken(e);
    });
  }).then(() => listLogSources(db, userId, ws, projectId));
}

async function sourceIn(tx: Tx, projectId: string, id: string): Promise<LogSource> {
  const [x] = await logSourcesOf(tx, projectId, eq(logSources.id, id));
  if (!x) throw new ApiFailure(404, 'log_source.not_found');
  return x.s;
}

/** Turning on and off is saveLogSettings's; one that is on stays on when it is changed here. */
export function updateLogSource(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  projectId: string,
  id: string,
  req: UpdateLogSourceRequest,
): Promise<LogSourceList> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await managed(tx, userId, projectId);
    const now = await sourceIn(tx, projectId, id);
    if (req.environment_id) await environmentIn(tx, projectId, req.environment_id);
    const l = placed(req.location ?? locationOf(now));
    const moved = hashOf(l) !== hashOf(locationOf(now));
    await saving(tx, 'log_sources', id, () =>
      updateRow(
        tx,
        ctx,
        logSources,
        id,
        {
          ...(req.name === undefined ? {} : { name: req.name.trim() }),
          ...(req.environment_id ? { environmentId: req.environment_id } : {}),
          ...(req.timezone === undefined ? {} : { timezone: zone(req.timezone) }),
          ...(moved || req.checked
            ? { ...columnsOf(l), lastCheck: tried(s, ws, projectId, l, req.checked) }
            : {}),
        },
        { expectedRev: req.rev },
      ),
    );
  }).then(() => listLogSources(db, userId, ws, projectId));
}

export function deleteLogSource(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  id: string,
  rev: number,
): Promise<DeleteResult> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await managed(tx, userId, projectId);
    await sourceIn(tx, projectId, id);
    await saving(tx, 'log_sources', id, () =>
      softDelete(tx, ctx, logSources, id, { expectedRev: rev }),
    );
    return { ok: true as const, event_id: await deleteEventOf(tx, id) };
  });
}

/** Who may read what is found, what else is masked, and which logs are on: all of it or none. */
export function saveLogSettings(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  req: SaveLogSettingsRequest,
): Promise<LogSourceList> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await managed(tx, userId, projectId);
    const settings: LogSettings = {
      raw_viewers: req.raw_viewers,
      mask_fields: [...new Set(req.mask_fields)],
    };
    await saving(tx, 'projects', projectId, () =>
      updateRow(tx, ctx, projects, projectId, { logSettings: settings }, { expectedRev: req.rev }),
    );
    const rows = new Map((await logSourcesOf(tx, projectId)).map((x) => [x.s.id, x.s]));
    for (const [id, enabled] of Object.entries(req.enabled)) {
      const row = rows.get(id);
      if (!row) throw new ApiFailure(404, 'log_source.not_found');
      if (row.enabled !== enabled) await updateRow(tx, ctx, logSources, id, { enabled });
    }
  }).then(() => listLogSources(db, userId, ws, projectId));
}

// ---------- what was looked for ----------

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
