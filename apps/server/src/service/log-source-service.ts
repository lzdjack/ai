// The server logs of a project (docs/06 §16.23.1 第 1～4、25～28 条; 01 §10.25): which there are and
// whether the AI may look in them, and trying one. Whoever sees the project sees which logs it has; where
// they are and changing them takes core:projects:manage. What was looked for: log-lookup-service.ts.
import crypto from 'node:crypto';
import {
  DEFAULT_LOG_SETTINGS,
  KERNEL_LOGS,
  LOG_SLOTS,
  cutLog,
  type CheckLogSourceRequest,
  type DeleteResult,
  type LogCheck,
  type LogLocation,
  type LogSettings,
  type LogSourceList,
  type LogSourceRow,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { environments, logSources, projects, type LastLogCheck } from '../db/schema/index.ts';
import { insertRow, RevConflictError, softDelete, updateRow } from '../db/write.ts';
import { namedIn } from './named.ts';
import {
  lastChangedBy,
  lastLookups,
  logRunners,
  logSourcesOf,
  recentLookups,
  type LogSource,
  type LogSourceIn,
} from '../repo/log-repo.ts';
import { inPersonalSpace } from '../repo/runner-repo.ts';
import { servicesFilling } from './code-slots.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { tr, type Locale } from './i18n.ts';
import { inWorkspace, projectMembersWith } from './iam-service.ts';
import { MANAGE, managed, manages, projectOf } from './log-lookup-service.ts';
import { checkFiles, checkService, logServiceOf } from './log-search.ts';
import { deleteEventOf } from './oplog-service.ts';
import { readClaims, signClaims } from './signed-claims.ts';
import type { SourceSettings } from './source-service.ts';
import { scrub } from './vault.ts';

const SEARCH = LOG_SLOTS[0];
/** how long a try stands for saving what was tried */
const CHECKED_MS = 60 * 60_000;
/** the one line of its last record that is kept with a log */
const LINE_CHARS = 200;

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

export const locationOf = (s: LogSource): LogLocation => ({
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

/** A place that could be read, and what its last record said then. */
export interface TriedPlace {
  location: LogLocation;
  last: LastLogCheck;
}

/** What is saved of a place: what the page's try found, or what one now does. */
export async function logPlace(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  req: { project_id: string; location: LogLocation; timezone: string | null; checked?: string },
): Promise<TriedPlace> {
  const location = placed(req.location);
  if (req.checked) return { location, last: tried(s, ws, req.project_id, location, req.checked) };
  const c = await checkLogSource(db, s, userId, ws, req.project_id, req, 'zh-CN');
  const bad = c.paths.find((p) => p.problem);
  if (bad) throw new ApiFailure(409, bad.problem!.code, { path: bad.path });
  return { location, last: tried(s, ws, req.project_id, location, c.checked ?? undefined) };
}

/** A place as somebody says it: whose computer and which files, or which service and its log. */
export interface SaidPlace {
  location?: LogLocation;
  runner?: string;
  paths?: string[];
  service?: string;
  service_log?: string;
}

export async function placeSaid(tx: Tx, userId: string, a: SaidPlace): Promise<LogLocation | null> {
  if (a.location) return placed(a.location);
  if (!a.runner && !a.paths && !a.service && !a.service_log) return null;
  const none = { runner_id: null, paths: null, module_id: null, remote_source: null };
  if (a.runner && a.paths && !a.service && !a.service_log) {
    const all = await logRunners(tx, userId, await inPersonalSpace(tx));
    const { id } = namedIn(all, a.runner, 'runner.named');
    return placed({ ...none, kind: 'files', runner_id: id, paths: a.paths });
  }
  if (a.service && a.service_log && !a.runner && !a.paths) {
    const all = (await servicesFilling(tx, LOG_SLOTS, SEARCH)).map((x) => ({
      id: x.moduleId,
      name: x.name,
    }));
    const { id } = namedIn(all, a.service, 'log_source.service');
    return placed({ ...none, kind: 'service', module_id: id, remote_source: a.service_log });
  }
  throw new ApiFailure(400, 'log_source.place_unclear');
}

/** The place in words, for the card. */
export async function placeText(tx: Tx, userId: string, l: LogLocation): Promise<string> {
  if (l.kind === 'files') {
    const all = await logRunners(tx, userId, await inPersonalSpace(tx));
    const name = all.find((x) => x.id === l.runner_id)?.name ?? tr('logs.gone.runner');
    return tr('ai.card.log_place.files', { name, paths: l.paths!.join(tr('ob.list_sep')) });
  }
  const all = await servicesFilling(tx, LOG_SLOTS, SEARCH);
  const name = all.find((x) => x.moduleId === l.module_id)?.name ?? tr('logs.gone.service');
  return tr('ai.card.log_place.service', { name, log: l.remote_source! });
}

export const samePlace = (a: LogLocation, b: LogLocation) =>
  hashOf(placed(a)) === hashOf(placed(b));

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

/** The environment somebody named, or the page's id of it. */
export async function environmentIn(tx: Tx, projectId: string, said: string) {
  const all = await tx
    .select({ id: environments.id, name: environments.name })
    .from(environments)
    .where(and(eq(environments.projectId, projectId), isNull(environments.deletedAt)))
    .orderBy(asc(environments.sortOrder));
  return namedIn(all, said, 'environment.named');
}

function zone(timezone: string | null): string | null {
  if (timezone === null) return null;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone;
  } catch {
    throw new ApiFailure(400, 'log_source.timezone_invalid');
  }
}

export interface NewLog {
  name: string;
  /** a name or an id */
  environment: string;
  timezone?: string | null;
}

/** Where it is was tried (logPlace); a new one is off until somebody lets the AI look in it. */
export async function addLogSource(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  req: NewLog,
  at: TriedPlace,
): Promise<LogSource> {
  const env = await environmentIn(tx, projectId, req.environment);
  return insertRow(tx, ctx, logSources, {
    projectId,
    name: req.name.trim(),
    environmentId: env.id,
    ...columnsOf(at.location),
    timezone: zone(req.timezone ?? null),
    lastCheck: at.last,
    enabled: false,
  }).catch((e: unknown) => {
    throw taken(e);
  });
}

export type LogEdit = Partial<NewLog>;

/** What an edit comes to: names for the card, columns for the row. */
export async function plannedLogEdit(tx: Tx, now: LogSource, req: LogEdit) {
  const env = await environmentIn(tx, now.projectId, req.environment ?? now.environmentId);
  const was = await environmentIn(tx, now.projectId, now.environmentId);
  const next = {
    name: req.name?.trim() ?? now.name,
    environmentId: env.id,
    timezone: req.timezone === undefined ? now.timezone : zone(req.timezone),
  };
  return { next, environment: { now: was.name, after: env.name } };
}

/** One of a project's logs, as the caller sees it. */
export const logIn = (db: Db, userId: string, ws: string, projectId: string, id: string) =>
  inWorkspace(db, userId, ws, async (tx) => {
    const [x] = await logSourcesOf(tx, projectId, eq(logSources.id, id));
    if (!x) throw new ApiFailure(404, 'log_source.not_found');
    return x.s;
  });

/** One of a project's logs, by its name or its id. */
export async function logNamed(tx: Tx, projectId: string, said: string): Promise<LogSource> {
  const all = (await logSourcesOf(tx, projectId)).map((x) => x.s);
  return namedIn(all, said, 'log_source.named');
}

/** Turning on and off is saveLogSettings's; one that is on stays on when it is changed here. */
export async function saveLogSource(
  tx: Tx,
  ctx: ActorCtx,
  now: LogSource,
  req: LogEdit,
  at: TriedPlace | null,
  rev?: number,
): Promise<void> {
  const { next } = await plannedLogEdit(tx, now, req);
  await saving(tx, 'log_sources', now.id, () =>
    updateRow(
      tx,
      ctx,
      logSources,
      now.id,
      { ...next, ...(at ? { ...columnsOf(at.location), lastCheck: at.last } : {}) },
      { expectedRev: rev, merge: true },
    ),
  );
}

export async function deleteLogSource(
  tx: Tx,
  ctx: ActorCtx,
  id: string,
  rev?: number,
): Promise<DeleteResult> {
  await saving(tx, 'log_sources', id, () =>
    softDelete(tx, ctx, logSources, id, { expectedRev: rev }),
  );
  return { ok: true as const, event_id: await deleteEventOf(tx, id) };
}

/** What changes: the page sends everything it shows, somebody talking only what is to be different. */
export interface LogChange {
  raw_viewers?: LogSettings['raw_viewers'];
  mask_fields?: string[];
  mask_more?: string[];
  mask_less?: string[];
  /** log id → on or off */
  enabled?: Record<string, boolean>;
  /** by name */
  on?: string[];
  off?: string[];
}

/** The settings as they are and as they would be; `opens`: the AI gets to see more than it does now. */
export async function plannedLogSettings(tx: Tx, p: typeof projects.$inferSelect, c: LogChange) {
  const now = p.logSettings ?? DEFAULT_LOG_SETTINGS;
  const all = (await logSourcesOf(tx, p.id)).map((x) => x.s);
  const less = new Set(c.mask_less);
  const mask = [...(c.mask_fields ?? now.mask_fields), ...(c.mask_more ?? [])];
  const enabled = new Map(all.map((s) => [s.id, s.enabled]));
  for (const [id, on] of Object.entries(c.enabled ?? {})) {
    if (!enabled.has(id)) throw new ApiFailure(404, 'log_source.not_found');
    enabled.set(id, on);
  }
  for (const [names, on] of [
    [c.on, true],
    [c.off, false],
  ] as const)
    for (const said of names ?? []) enabled.set(namedIn(all, said, 'log_source.named').id, on);
  const next: LogSettings = {
    raw_viewers: c.raw_viewers ?? now.raw_viewers,
    mask_fields: [...new Set(mask)].filter((f) => !less.has(f)),
  };
  const switched = all
    .filter((s) => enabled.get(s.id) !== s.enabled)
    .map((s) => ({ id: s.id, name: s.name, on: !s.enabled }));
  const unmasked = now.mask_fields.filter((f) => !next.mask_fields.includes(f));
  return { now, next, all, switched, opens: switched.some((x) => x.on) || unmasked.length > 0 };
}

/** Whether what the page is about to save lets the AI see more. */
export const opensLogs = (db: Db, userId: string, ws: string, projectId: string, c: LogChange) =>
  inWorkspace(
    db,
    userId,
    ws,
    async (tx) => (await plannedLogSettings(tx, await projectOf(tx, projectId), c)).opens,
  );

export async function saveLogSettings(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  plan: Awaited<ReturnType<typeof plannedLogSettings>>,
  rev?: number,
): Promise<void> {
  await saving(tx, 'projects', projectId, () =>
    updateRow(
      tx,
      ctx,
      projects,
      projectId,
      { logSettings: plan.next },
      { expectedRev: rev, merge: true },
    ),
  );
  for (const { id, on } of plan.switched) await updateRow(tx, ctx, logSources, id, { enabled: on });
}
