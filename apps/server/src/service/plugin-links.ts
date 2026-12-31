// Who does what a plugin needs (docs/10 §7.4, §7.5): what an admin agreed (plugin_links), whether it
// still fits both manifests — worked out when asked, never stored — and what became of each request.
// A plugin only ever names its own need; whose plugin does it is known here and to who manages plugins.
import {
  argsFault,
  CORE_ENTITY,
  type LinkArgs,
  type LinkOption,
  type LinkPlaces,
  type LinkState,
  type NeedAnswer,
  type PluginBreak,
  type PluginLink,
  type PluginLinks,
  type PluginManifest,
  type PluginNeed,
  type PluginUsedBy,
  type SetPluginLinkRequest,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { moduleRecords, pluginLinks, projects, users } from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { isRemote, targetsOf } from './custom-plugins.ts';
import { ApiFailure } from './errors.ts';
import { gate, inWorkspace, permissionsOf } from './iam-service.ts';
import { manifestOf, moduleRows, type ModuleEntity } from './module-keys.ts';
import { putRecord, recordOf } from './module-records.ts';
import { emitNeed } from './plugin-event-service.ts';

export type LinkRow = typeof pluginLinks.$inferSelect;
type Cap = NonNullable<NonNullable<PluginManifest['contributes']>['capabilities']>[number];
type Schema = {
  properties?: Record<
    string,
    { title?: string; description?: string; type?: unknown; enum?: unknown }
  >;
  required?: string[];
};

export const needOf = (m: PluginManifest, key: string): PluginNeed | undefined =>
  m.needs?.find((n) => n.key === key);
const isData = (n: PluginNeed): n is Extract<PluginNeed, { kind: 'data' }> => n.kind === 'data';
/** Only what the plugin's own page may call is offered to nobody else. */
const doable = (m: PluginManifest): Cap[] =>
  (m.contributes?.capabilities ?? []).filter((c) => c.kind !== 'event' && !c.app_only);
const schemaOf = (c: Cap) => (c.input_schema ?? {}) as Schema;
const titleOf = (c: Cap, arg: string) => schemaOf(c).properties?.[arg]?.title ?? arg;
/** What people call these inputs, where the capability names them. */
export const inputNames = (c: Cap, args: string[]) => args.map((a) => titleOf(c, a));

/**
 * What of a link does not fit the two manifests: null when it does; [] when the target is not there at
 * all, else the inputs that are missing or are given something they do not take.
 */
export function linkFault(
  need: PluginNeed,
  to: PluginManifest,
  link: { target: string; args: LinkArgs },
): string[] | null {
  if (isData(need)) {
    const d = to.item_data?.find((x) => x.key === link.target);
    return d?.type === need.type ? null : [];
  }
  const cap = doable(to).find((c) => c.name === link.target);
  if (!cap) return [];
  const { properties = {}, required = [] } = schemaOf(cap);
  const fixed = Object.fromEntries(
    Object.entries(link.args).flatMap(([k, a]) => ('value' in a ? [[k, a.value]] : [])),
  );
  const wrong = new Set([
    ...required.filter((k) => !link.args[k]),
    ...Object.entries(link.args)
      .filter(([k, a]) => !properties[k] || ('from' in a && !need.gives?.[a.from]))
      .map(([k]) => k),
    ...(argsFault({ properties }, fixed)?.wrong ?? []),
  ]);
  return wrong.size ? inputNames(cap, [...wrong]) : null;
}

// ---------- reading ----------

const liveLinks = (tx: Tx) => tx.select().from(pluginLinks).where(isNull(pluginLinks.deletedAt));

/** Uninstalled: who did its things is chosen anew when it comes back. What others chose it for stays. */
export async function dropLinks(tx: Tx, ctx: ActorCtx, moduleId: string) {
  for (const r of await liveLinks(tx))
    if (r.moduleId === moduleId)
      await updateRow(tx, ctx, pluginLinks, r.id, { deletedAt: sql`now()` } as never);
}

/** The one that counts in a project: its own, else the workspace's. */
export async function linkFor(tx: Tx, moduleId: string, need: string, projectId: string | null) {
  const rows = await tx
    .select()
    .from(pluginLinks)
    .where(
      and(
        eq(pluginLinks.moduleId, moduleId),
        eq(pluginLinks.need, need),
        isNull(pluginLinks.deletedAt),
      ),
    );
  return (
    rows.find((r) => r.projectId && r.projectId === projectId) ??
    rows.find((r) => !r.projectId) ??
    null
  );
}

const here = (m: ModuleEntity | undefined): m is ModuleEntity => !!m && m.status !== 'uninstalled';

/** Whether a link can be used now, and what is wrong with it. */
export function linkState(
  need: PluginNeed,
  row: LinkRow,
  to: ModuleEntity | undefined,
): { state: LinkState; names: string[] } {
  if (!here(to)) return { state: 'gone', names: [] };
  const names = linkFault(need, manifestOf(to), row);
  if (names) return { state: 'broken', names };
  return { state: to.status === 'enabled' ? 'ok' : 'off', names: [] };
}

const targetTitle = (need: PluginNeed, to: ModuleEntity | undefined, target: string) => {
  const man = to && manifestOf(to);
  const t =
    man &&
    (isData(need)
      ? man.item_data?.find((d) => d.key === target)?.title
      : doable(man).find((c) => c.name === target)?.title);
  return t ?? target;
};

/** Requests of the last seven days that did not work, by link. */
async function failuresOf(tx: Tx, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const link = sql<string>`${moduleRecords.data}->>'link_id'`;
  const rows = await tx
    .select({ link, n: sql<number>`count(*)::int` })
    .from(moduleRecords)
    .where(
      and(
        eq(moduleRecords.entityType, REQUEST_ENTITY),
        isNull(moduleRecords.deletedAt),
        sql`${moduleRecords.data}->>'state' in ('failed', 'unsure')`,
        sql`${moduleRecords.updatedAt} > now() - interval '7 days'`,
        inArray(link, ids),
      ),
    )
    .groupBy(link);
  return new Map(rows.map((r) => [r.link, r.n]));
}

/** Other plugins here that have this one do something, or read its data. */
export async function usedBy(tx: Tx, id: string): Promise<PluginUsedBy[]> {
  const mods = new Map((await moduleRows(tx)).map((m) => [m.moduleId, m]));
  const seen = new Set<string>();
  return (await liveLinks(tx)).flatMap((r) => {
    const from = mods.get(r.moduleId);
    const need = here(from) && needOf(manifestOf(from), r.need);
    if (r.toModuleId !== id || !here(from) || !need || seen.has(`${r.moduleId}:${r.need}`))
      return [];
    seen.add(`${r.moduleId}:${r.need}`);
    return [
      {
        module_id: r.moduleId,
        module_name: manifestOf(from).name,
        need: r.need,
        what: need.what,
        target_title: targetTitle(need, mods.get(id), r.target),
      },
    ];
  });
}

const projectNames = async (tx: Tx) =>
  new Map(
    (await tx.select({ id: projects.id, name: projects.name }).from(projects)).map((p) => [
      p.id,
      p.name,
    ]),
  );

/** The links that fit now and would not with this version of the plugin, on either side of it. */
export async function breaksOf(tx: Tx, next: PluginManifest): Promise<PluginBreak[]> {
  const mods = new Map((await moduleRows(tx)).map((m) => [m.moduleId, m]));
  const now = (id: string) => (here(mods.get(id)) ? manifestOf(mods.get(id)!) : undefined);
  const then = (id: string) => (id === next.id ? next : now(id));
  const names = await projectNames(tx);
  return (await liveLinks(tx)).flatMap((r): PluginBreak[] => {
    if (r.moduleId !== next.id && r.toModuleId !== next.id) return [];
    const [from, to] = [now(r.moduleId), now(r.toModuleId)];
    const need = from && needOf(from, r.need);
    if (!from || !to || !need || linkFault(need, to, r)) return [];
    const kept = needOf(then(r.moduleId)!, r.need);
    // the plugin does not need it any more: nothing stops working
    if (!kept) return [];
    const fault = linkFault(kept, then(r.toModuleId)!, r);
    return fault
      ? [
          {
            link_id: r.id,
            module_id: r.moduleId,
            module_name: from.name,
            need: r.need,
            what: need.what,
            project_id: r.projectId,
            project_name: r.projectId ? (names.get(r.projectId) ?? null) : null,
            names: fault,
          },
        ]
      : [];
  });
}

const MANAGE_PLUGINS = 'core:plugins:manage';
const MANAGE_PROJECT = 'core:projects:manage';

/** Who may choose at this level: the workspace's are for who manages plugins, a project's for its own. */
async function mayAt(tx: Tx, userId: string, projectId: string | null) {
  const perms = await permissionsOf(tx, userId, projectId ?? undefined);
  return (
    gate(perms, MANAGE_PLUGINS).allowed || (!!projectId && gate(perms, MANAGE_PROJECT).allowed)
  );
}
export async function assertMay(tx: Tx, userId: string, projectId: string | null) {
  if (!(await mayAt(tx, userId, projectId)))
    throw new ApiFailure(403, 'auth.forbidden', {
      permission: projectId ? MANAGE_PROJECT : MANAGE_PLUGINS,
    });
}

/** The levels the caller may choose at. Refused when there is none: the rest is not theirs to read. */
export async function placesOf(tx: Tx, userId: string): Promise<LinkPlaces> {
  const everywhere = await mayAt(tx, userId, null);
  const all = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(isNull(projects.deletedAt))
    .orderBy(asc(projects.createdAt));
  const mine: typeof all = [];
  for (const p of all) if (everywhere || (await mayAt(tx, userId, p.id))) mine.push(p);
  if (!everywhere && !mine.length)
    throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE_PLUGINS });
  return { everywhere, projects: mine };
}

export async function installedModule(tx: Tx, id: string): Promise<ModuleEntity> {
  const m = (await moduleRows(tx)).find((x) => x.moduleId === id);
  if (!here(m)) throw new ApiFailure(409, 'module.not_installed');
  return m;
}

/**
 * 「和谁配合」 of a plugin's page: what holds everywhere, and what was chosen for the caller's own
 * projects. `next`: the version on offer, when an upgrade waits.
 */
export async function linksOf(
  tx: Tx,
  id: string,
  next: PluginManifest | null,
  places: LinkPlaces,
): Promise<PluginLinks> {
  const m = await installedModule(tx, id);
  const mods = new Map((await moduleRows(tx)).map((x) => [x.moduleId, x]));
  const own = new Set(places.projects.map((p) => p.id));
  const rows = (await liveLinks(tx)).filter(
    (r) => r.moduleId === id && (places.everywhere || !r.projectId || own.has(r.projectId)),
  );
  const failures = await failuresOf(
    tx,
    rows.map((r) => r.id),
  );
  const names = await projectNames(tx);
  const byIds = rows.flatMap((r) => r.agreedBy ?? []);
  const people = new Map(
    byIds.length
      ? (
          await tx
            .select({ id: users.id, name: users.displayName })
            .from(users)
            .where(inArray(users.id, byIds))
        ).map((u) => [u.id, u.name])
      : [],
  );
  const wire = (need: PluginNeed, r: LinkRow): PluginLink => {
    const to = mods.get(r.toModuleId);
    return {
      id: r.id,
      project_id: r.projectId,
      project_name: r.projectId ? (names.get(r.projectId) ?? null) : null,
      module_id: r.toModuleId,
      module_name: to ? manifestOf(to).name : r.toModuleId,
      target: r.target,
      target_title: targetTitle(need, to, r.target),
      args: r.args,
      agreed_by: r.agreedBy ? (people.get(r.agreedBy) ?? null) : null,
      agreed_at: r.updatedAt.toISOString(),
      ...linkState(need, r, to),
      failures: failures.get(r.id) ?? 0,
    };
  };
  return {
    places,
    needs: (manifestOf(m).needs ?? []).map((n) => ({
      key: n.key,
      kind: isData(n) ? 'data' : 'action',
      what: n.what,
      gives: isData(n) ? [] : Object.entries(n.gives ?? {}).map(([key, means]) => ({ key, means })),
      type: isData(n) ? n.type : null,
      on_change: isData(n) && !!n.on_change,
      links: rows
        .filter((r) => r.need === n.key)
        .sort((a, b) => Number(!!a.projectId) - Number(!!b.projectId))
        .map((r) => wire(n, r)),
    })),
    used_by: await usedBy(tx, id),
    breaks: next ? await breaksOf(tx, next) : [],
  };
}

const INPUT_TYPES = { string: 'string', number: 'number', integer: 'number', boolean: 'boolean' };

/**
 * What could do it here: every other plugin that is on, with what it takes. The page picks the first
 * one, so what takes most of what the need gives comes first.
 */
export async function optionsFor(tx: Tx, id: string, needKey: string): Promise<LinkOption[]> {
  const need = needOf(manifestOf(await installedModule(tx, id)), needKey);
  if (!need) throw new ApiFailure(404, 'need.not_found');
  const target = await targetsOf(tx);
  return (await moduleRows(tx))
    .filter((m) => m.status === 'enabled' && m.moduleId !== id && isRemote(target(m.moduleId)))
    .flatMap((m): LinkOption[] => {
      const man = manifestOf(m);
      const of = { module_id: m.moduleId, module_name: man.name };
      if (isData(need))
        return (man.item_data ?? [])
          .filter((d) => d.type === need.type)
          .map((d) => ({
            ...of,
            target: d.key,
            target_title: d.title,
            about: d.means,
            inputs: [],
            args: {},
          }));
      return doable(man).map((c) => {
        const { properties = {}, required = [] } = schemaOf(c);
        return {
          ...of,
          target: c.name,
          target_title: c.title ?? c.name,
          about: c.description ?? '',
          inputs: Object.entries(properties).map(([key, p]) => ({
            key,
            title: p.title ?? p.description ?? key,
            type: (INPUT_TYPES[p.type as keyof typeof INPUT_TYPES] ??
              'other') as LinkOption['inputs'][number]['type'],
            required: required.includes(key),
            choices: Array.isArray(p.enum) ? p.enum.map(String) : [],
          })),
          args: Object.fromEntries(
            Object.keys(properties)
              .filter((k) => need.gives?.[k])
              .map((k) => [k, { from: k }]),
          ),
        };
      });
    })
    .sort(
      (a, b) =>
        Object.keys(b.args).length - Object.keys(a.args).length ||
        a.module_name.localeCompare(b.module_name),
    );
}

// ---------- choosing ----------

const atLevel = (moduleId: string, need: string, projectId: string | null) =>
  and(
    eq(pluginLinks.moduleId, moduleId),
    eq(pluginLinks.need, need),
    projectId ? eq(pluginLinks.projectId, projectId) : isNull(pluginLinks.projectId),
    isNull(pluginLinks.deletedAt),
  );

export type LinkChoice = NonNullable<SetPluginLinkRequest['to']>;
/** Who does it at exactly this level; null: nobody was chosen there. */
export async function linkAt(
  tx: Tx,
  moduleId: string,
  need: string,
  projectId: string | null,
): Promise<LinkChoice | null> {
  const [r] = await tx
    .select()
    .from(pluginLinks)
    .where(atLevel(moduleId, need, projectId));
  return r ? { module_id: r.toModuleId, target: r.target, args: r.args } : null;
}

/**
 * Chooses who does it at one level, or nobody. Refused when it would not work: what it takes and is not
 * given is named. Without `args`, those of the one chosen before are kept when it is the same, else
 * what goes by the same name on both sides.
 */
export async function setLink(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  moduleId: string,
  needKey: string,
  projectId: string | null,
  to: LinkChoice | null,
): Promise<LinkChoice | null> {
  await assertMay(tx, userId, projectId);
  const need = needOf(manifestOf(await installedModule(tx, moduleId)), needKey);
  if (!need) throw new ApiFailure(404, 'need.not_found');
  const [old] = await tx
    .select()
    .from(pluginLinks)
    .where(atLevel(moduleId, needKey, projectId));
  if (!to) {
    if (old) await updateRow(tx, ctx, pluginLinks, old.id, { deletedAt: sql`now()` } as never);
    return null;
  }
  const option = (await optionsFor(tx, moduleId, needKey)).find(
    (o) => o.module_id === to.module_id && o.target === to.target,
  );
  if (!option) throw new ApiFailure(404, 'need.no_such_option');
  const same = old?.toModuleId === to.module_id && old.target === to.target;
  const args = to.args ?? (same ? old.args : option.args);
  const target = manifestOf(await installedModule(tx, to.module_id));
  const fault = linkFault(need, target, { target: to.target, args });
  if (fault) throw new ApiFailure(400, 'need.not_fitting', { names: fault.join(', ') });
  const values = { toModuleId: to.module_id, target: to.target, args, agreedBy: userId };
  if (old) await updateRow(tx, ctx, pluginLinks, old.id, values);
  else await insertRow(tx, ctx, pluginLinks, { moduleId, need: needKey, projectId, ...values });
  return { module_id: to.module_id, target: to.target, args };
}

/** What could do it, for whoever may choose at some level. */
export const listOptions = (db: Db, userId: string, ws: string, id: string, need: string) =>
  inWorkspace(db, userId, ws, async (tx) => {
    await placesOf(tx, userId);
    return { items: await optionsFor(tx, id, need) };
  });

// ---------- requests ----------

/** One request of a plugin for one of its needs, kept as its own document by the number it gave it. */
export const REQUEST_ENTITY = `${CORE_ENTITY}need`;

/** One thing done on the way to a call: which plugin, what, with what, about which ticket. */
export interface Hop {
  module_id: string;
  what: string;
  /** a digest of the arguments and the ticket */
  with: string;
}

/** What a call made for another plugin's need is about; it goes with its work item. */
export interface Via {
  module_id: string;
  need: string;
  request_id: string;
}

export interface NeedRequest extends Omit<NeedAnswer, 'state'> {
  state: NeedAnswer['state'] | 'running';
  link_id: string;
  /** a person was asked first: how it ends is told, nobody waits for it */
  asked: boolean;
}

const requestRef = (v: Via) => ({
  moduleId: v.module_id,
  entityType: REQUEST_ENTITY,
  key: `${v.need}:${v.request_id}`,
  ticketId: null,
});

export const requestOf = async (tx: Tx, v: Via) => {
  const r = await recordOf(tx, requestRef(v));
  return r && { ...(r.data as NeedRequest), projectId: r.projectId };
};

export const putRequest = (
  tx: Tx,
  ctx: ActorCtx,
  v: Via,
  projectId: string | null,
  data: NeedRequest,
) => putRecord(tx, ctx, { ...requestRef(v), projectId }, data);

/** a longer answer than this is cut: the request is kept as a document of the plugin's */
const RESULT_BYTES = 48 * 1024;

export function kept(result: NeedAnswer['result']): NeedAnswer['result'] {
  if (!result) return null;
  const data = Buffer.byteLength(JSON.stringify(result.data)) > RESULT_BYTES ? null : result.data;
  return { text: result.text.slice(0, 8_000), data };
}

/**
 * A request ended: written down, and told to the plugin when it had to wait for a person. One that ended
 * `unsure` can end once more, when somebody looked and had it run again or said it was done.
 */
export async function settleRequest(
  tx: Tx,
  ctx: ActorCtx,
  v: Via,
  end: NeedAnswer & { state: 'done' | 'declined' | 'failed' | 'unsure' },
  about: { ticketId: string | null; userId: string | null },
): Promise<void> {
  const was = await requestOf(tx, v);
  if (!was || !['running', 'waiting', 'unsure'].includes(was.state)) return;
  const { projectId, ...data } = was;
  await putRequest(tx, ctx, v, projectId, { ...data, ...end, result: kept(end.result) });
  if (was.asked && projectId)
    await emitNeed(tx, ctx, v.module_id, {
      topic: 'need.settled',
      need: v.need,
      projectId,
      ticketId: about.ticketId,
      userId: about.userId,
      chain: [],
      request: { id: v.request_id, state: end.state, reason: end.reason },
    });
}
