// A plugin asks for what it needs (docs/10 §7.4, §7.5): the core finds who does it here, checks the
// person's keys and what is handed over, runs it in time for the one who asked to answer, and stops a
// chain that goes on too long or comes round again. Also the data plugins put on tickets for all to see.
import crypto from 'node:crypto';
import {
  argsFault,
  canonicalJson,
  CONFIRM_ENTITY,
  DATA_ENTITY,
  isItemValue,
  pluginEventType,
  type HostItemDataRequest,
  type HostNeedRequest,
  type NeedAnswer,
  type NeedData,
  type NeedState,
  type PluginNeed,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { tickets } from '../db/schema/index.ts';
import { recordEvent } from '../db/write.ts';
import { lockModuleRecords } from '../repo/module-repo.ts';
import { aiSettingsNow } from './ai-settings-service.ts';
import { quotaOf, timeoutOf } from './call-quota.ts';
import { isRemote, targetsOf } from './custom-plugins.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { flowToolsOf, manifestOf, moduleRows, type ModuleEntity } from './module-keys.ts';
import { publishRecord, putRecord, recordOf, type StoredData } from './module-records.ts';
import { notify } from './notify-service.ts';
import {
  answerOf,
  prepare,
  runCall,
  UNASKED_CALL,
  usable,
  type accessOfLease,
  type Cap,
  type Prepared,
} from './plugin-call-service.ts';
import { emitNeed, type PluginSettings } from './plugin-event-service.ts';
import {
  inputNames,
  linkFor,
  linkState,
  needOf,
  putRequest,
  requestOf,
  type Hop,
  type LinkRow,
  type NeedRequest,
  type Via,
} from './plugin-links.ts';
import { askPeople } from './plugin-run-service.ts';
import type { SourceSettings } from './source-service.ts';
import { ticketNo } from './ticket-service.ts';

export type Access = NonNullable<Awaited<ReturnType<typeof accessOfLease>>>;
type Ticket = typeof tickets.$inferSelect;

const digest = (x: unknown) => crypto.createHash('sha256').update(canonicalJson(x)).digest('hex');
/** One step of a chain, as it is told from another: the same thing with the same content on one ticket. */
export const hopOf = (
  moduleId: string,
  what: string,
  content: unknown,
  ticketId: string | null,
): Hop => ({ module_id: moduleId, what, with: digest([content, ticketId]) });

/** How many times the chain went from one plugin to another once it is this one's turn. */
const hands = (chain: Hop[], next: string) =>
  [...chain.map((h) => h.module_id), next].filter((id, i, all) => i > 0 && all[i - 1] !== id)
    .length;
const sameHop = (a: Hop, b: Hop) =>
  a.module_id === b.module_id && a.what === b.what && a.with === b.with;

const maxHops = async (tx: Tx) => (await aiSettingsNow(tx)).limits.max_hops!;

/** The chain must not go on: too long, or it came back to something it did already; null: it may. */
async function stopOf(tx: Tx, chain: Hop[], next: Hop): Promise<string | null> {
  if (chain.some((h) => sameHop(h, next))) return tr('need.stop.loop');
  const most = await maxHops(tx);
  return hands(chain, next.module_id) > most ? tr('need.stop.hops', { n: most }) : null;
}

/** Tells the person whose click it began with where it stopped. */
async function tellStopped(
  tx: Tx,
  ctx: ActorCtx,
  x: Access,
  t: Ticket | null,
  at: { what: string; why: string },
) {
  if (!x.began) return;
  const eventType = pluginEventType(x.module.moduleId, 'core:stopped');
  await notify(tx, ctx, x.began, {
    eventType,
    dedupeKey: `${eventType}:${x.itemId}:${at.what}`,
    title: tr('need.stop.title', { plugin: manifestOf(x.module).name, what: at.what }),
    body: at.why,
    ...(t ? { refType: 'ticket', refId: t.id } : {}),
    plugin: { desktop: true },
  });
}

/** The ticket named, or the one the call is about; its project is one the credential reaches. */
async function ticketFor(tx: Tx, id: string | null | undefined): Promise<Ticket | null> {
  if (!id) return null;
  const [t] = await tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, id), isNull(tickets.deletedAt)));
  if (!t) throw new ApiFailure(404, 'ticket.not_found');
  return t;
}

interface Resolved {
  need: PluginNeed;
  ticket: Ticket | null;
  projectId: string;
  /** null with `why` */
  link: LinkRow | null;
  to: ModuleEntity | null;
  /** null: it can be used */
  why: string | null;
}

async function resolve(tx: Tx, x: Access, key: string, ticketId?: string): Promise<Resolved> {
  const need = needOf(manifestOf(x.module), key);
  if (!need) throw new ApiFailure(404, 'need.not_found');
  const ticket = await ticketFor(tx, ticketId ?? x.ticketId);
  const projectId = ticket?.projectId ?? x.project;
  if (!projectId) throw new ApiFailure(400, 'capability.project_required');
  const link = await linkFor(tx, x.module.moduleId, key, projectId);
  const to = link && (await moduleRows(tx)).find((m) => m.moduleId === link.toModuleId);
  const state = link ? linkState(need, link, to ?? undefined).state : 'none';
  return {
    need,
    ticket,
    projectId,
    link,
    to: to ?? null,
    why: state === 'ok' ? null : tr(`need.why.${state}`),
  };
}

/** The capability a need is met by, if the one acting may have it done; else why not, in words. */
async function doer(tx: Tx, x: Access, r: Resolved): Promise<{ cap: Cap } | { why: string }> {
  if (r.why || !r.link) return { why: r.why ?? tr('need.why.none') };
  if (!x.acting) return { why: tr('need.why.nobody') };
  try {
    const { c } = await usable(tx, r.link.toModuleId, r.link.target, x.acting, r.projectId, false);
    // reading was let through without asking: it may not become a change on the way
    if (x.reads === true && !c.read_only) return { why: tr('need.why.reading_only') };
    return { cap: c };
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    return {
      why:
        e.code === 'auth.forbidden'
          ? tr('need.why.forbidden', { what: r.need.what })
          : tr(`error.${e.code}`, e.data as Record<string, string>),
    };
  }
}

/** Whether a need can be met now for the person acting: what a button is greyed out by. */
export async function needState(
  tx: Tx,
  x: Access,
  key: string,
  ticketId?: string,
): Promise<NeedState> {
  const r = await resolve(tx, x, key, ticketId);
  if (r.need.kind === 'data') return { can: !r.why, reason: r.why };
  // asked while a page is read: whether the reading itself may change something is not the question
  const d = await doer(tx, { ...x, reads: false }, r);
  return 'cap' in d ? { can: true, reason: null } : { can: false, reason: d.why };
}

const notDone = (reason: string): NeedAnswer => ({ state: 'failed', reason, result: null });

export type Started = { answer: NeedAnswer } | { job: Prepared; via: Via; mostMs: number };

/** the time the one asked is given less than the one asking has left, to write its own answer down */
const SPARE_MS = 2_000;
const LEAST_MS = 1_000;

/** How long the one asking still has: its lease outlives its own time by a fixed half minute. */
const leftOf = (o: PluginSettings, x: Access) => {
  const mine = timeoutOf(quotaOf(x.module.workspaceId, x.module), o.stepTimeoutMs);
  return x.until.getTime() - 30_000 - (o.stepTimeoutMs - mine) - Date.now() - SPARE_MS;
};

/**
 * Asks for a need, in one transaction: what is known already for this number, a refusal, a card for the
 * person to confirm, or a call made ready. Nothing is sent to a plugin here.
 */
export async function startNeed(
  tx: Tx,
  ctx: ActorCtx,
  s: SourceSettings,
  o: PluginSettings,
  x: Access,
  key: string,
  req: HostNeedRequest,
): Promise<Started> {
  const r = await resolve(tx, x, key, req.ticket_id);
  if (r.need.kind === 'data') throw new ApiFailure(400, 'need.is_data');
  const given = req.arguments ?? {};
  const gives = r.need.gives ?? {};
  const stray = Object.keys(given).filter((k) => !Object.hasOwn(gives, k));
  if (stray.length) throw new ApiFailure(400, 'need.gives_unknown', { names: stray.join(', ') });

  const via: Via = { module_id: x.module.moduleId, need: key, request_id: req.id };
  // one at a time by number: the second one sees what the first began
  await lockModuleRecords(tx, ctx.workspaceId, via.module_id);
  const was = await requestOf(tx, via);
  if (was?.state === 'running') throw new ApiFailure(409, 'need.running');
  // only what surely was not done is done again
  if (was && was.state !== 'failed')
    return { answer: { state: was.state, reason: was.reason, result: was.result } };

  const d = await doer(tx, x, r);
  if ('why' in d) return { answer: notDone(d.why) };
  const { cap } = d;
  const [link, to] = [r.link!, r.to!];
  const args = Object.fromEntries(
    Object.entries(link.args).flatMap(([k, a]) => {
      const v = 'value' in a ? a.value : given[a.from];
      return v === undefined || v === null ? [] : [[k, v]];
    }),
  );
  const fault = argsFault(cap.input_schema, args);
  if (fault)
    return {
      answer: notDone(
        tr('need.why.args', {
          names: inputNames(cap, [...fault.missing, ...fault.wrong]).join(tr('rv.log.sep')),
        }),
      ),
    };
  const stop = await stopOf(tx, x.chain, hopOf(to.moduleId, cap.name, args, r.ticket?.id ?? null));
  if (stop) {
    await tellStopped(tx, ctx, x, r.ticket, { what: r.need.what, why: stop });
    return { answer: notDone(stop) };
  }

  const target = (await targetsOf(tx))(to.moduleId);
  const declared = isRemote(target) && target.spec.declared === true;
  const request: NeedRequest = {
    state: 'running',
    reason: null,
    result: null,
    link_id: link.id,
    asked: false,
  };
  const ask = flowToolsOf(to, declared).find((f) => f.name === cap.name)?.always_asked;
  if (ask) {
    await putRequest(tx, ctx, via, r.projectId, { ...request, state: 'waiting', asked: true });
    const plugin = manifestOf(x.module).name;
    await askPeople(
      tx,
      ctx,
      {
        moduleId: to.moduleId,
        entityType: CONFIRM_ENTITY,
        key: `need:${via.module_id}:${key}:${digest(req.id)}`,
        ticketId: r.ticket?.id ?? null,
        projectId: r.projectId,
      },
      [x.acting!],
      {
        title: tr('need.ask.title', {
          plugin,
          by: manifestOf(to).name,
          title: cap.title ?? cap.name,
        }),
        body: Object.entries(args)
          .map(([k, v]) =>
            tr('ai.card.plugin.set', {
              name: inputNames(cap, [k])[0]!,
              value: typeof v === 'object' ? JSON.stringify(v) : String(v),
            }),
          )
          .join('\n'),
        tool: cap.name,
        arguments: args,
        confirm_label: null,
        asked_by: { via, chain: x.chain },
      },
    );
    return { answer: { state: 'waiting', reason: tr('need.waiting'), result: null } };
  }

  const mostMs = leftOf(o, x);
  if (mostMs < LEAST_MS) return { answer: notDone(tr('need.why.no_time')) };
  const person: ActorCtx = { ...ctx, actorUserId: x.acting, moduleId: undefined };
  const job = await prepare(
    tx,
    person,
    s,
    o,
    x.acting!,
    { moduleId: to.moduleId, tool: cap.name },
    'plugin',
    {
      ...(r.ticket ? { ticket_id: r.ticket.id } : { project_id: r.projectId }),
      arguments: args,
      via,
      chain: x.chain,
    },
  );
  await putRequest(tx, ctx, via, r.projectId, request);
  if (!cap.read_only)
    await recordEvent(tx, person, {
      action: 'create',
      entityType: UNASKED_CALL,
      entityId: job.lease.workItemId,
      display: tr('need.log', {
        by: manifestOf(to).name,
        title: cap.title ?? cap.name,
        plugin: manifestOf(x.module).name,
      }),
      projectId: r.projectId,
      after: {
        module_id: to.moduleId,
        version: to.version,
        tool: cap.name,
        asked_by: manifestOf(x.module).name,
        need: r.need.what,
        ticket_no: r.ticket ? ticketNo(r.ticket.seqNo) : null,
      },
    });
  return { job, via, mostMs };
}

/** Carries out what startNeed made ready, outside any transaction; its end is written with the call's. */
export async function finishNeed(db: Db, o: PluginSettings, s: Started): Promise<NeedAnswer> {
  if ('answer' in s) return s.answer;
  return answerOf(await runCall(db, o, s.job, s.mostMs), s.job.secrets);
}

// ---------- data on a ticket ----------

const dataRef = (moduleId: string, key: string, ticketId: string) => ({
  moduleId,
  entityType: DATA_ENTITY,
  key,
  ticketId,
});

/** Data read for a need, as it is now; nothing chosen or nothing there: null. */
export async function needData(
  tx: Tx,
  x: Access,
  key: string,
  ticketId?: string,
): Promise<NeedData> {
  const r = await resolve(tx, x, key, ticketId);
  if (r.need.kind !== 'data') throw new ApiFailure(400, 'need.is_action');
  if (!r.ticket) throw new ApiFailure(400, 'need.ticket_required');
  // turned off, it stays as it was; not fitting any more, it is not what was agreed to
  const off = r.link && r.to && linkState(r.need, r.link, r.to).state === 'off';
  const row =
    r.link && (!r.why || off)
      ? await recordOf(tx, dataRef(r.link.toModuleId, r.link.target, r.ticket.id))
      : null;
  const d = row?.data as StoredData | null | undefined;
  return {
    value: d?.value ?? null,
    updated_at: d ? row!.updatedAt.toISOString() : null,
    live: !r.why,
  };
}

/**
 * Puts one of the plugin's own `item_data` on a ticket, or takes it off (null), and tells the plugins
 * that were chosen to read it and want to know. The same value again changes and tells nothing.
 */
export async function putItemData(
  tx: Tx,
  ctx: ActorCtx,
  x: Access,
  ticketId: string,
  key: string,
  { value }: HostItemDataRequest,
): Promise<void> {
  const me = x.module.moduleId;
  const def = manifestOf(x.module).item_data?.find((d) => d.key === key);
  if (!def) throw new ApiFailure(404, 'item_data.not_declared');
  if (value !== null && !isItemValue(def.type, value))
    throw new ApiFailure(400, 'item_data.wrong_type', { name: def.title });
  if (x.reads === true) throw new ApiFailure(403, 'host.read_only');
  const t = (await ticketFor(tx, ticketId))!;
  const ref = dataRef(me, key, t.id);
  const was = await recordOf(tx, ref);
  if (((was?.data as StoredData | null)?.value ?? null) === value) return;
  const data: StoredData | null = value === null ? null : { value, by: x.acting };
  const row = await putRecord(tx, ctx, { ...ref, projectId: t.projectId }, data);
  await publishRecord(tx, ctx, t, row);

  const wrote = hopOf(me, `data:${key}`, null, t.id);
  const again = x.chain.some((h) => sameHop(h, wrote));
  const chain = [...x.chain, wrote];
  const most = await maxHops(tx);
  for (const m of await moduleRows(tx)) {
    if (m.status !== 'enabled' || m.moduleId === me) continue;
    for (const need of manifestOf(m).needs ?? []) {
      if (need.kind !== 'data' || !need.on_change) continue;
      const link = await linkFor(tx, m.moduleId, need.key, t.projectId);
      if (link?.toModuleId !== me || link.target !== key) continue;
      if (linkState(need, link, x.module).state !== 'ok') continue;
      if (again || hands(chain, m.moduleId) > most) {
        const why = again ? tr('need.stop.loop') : tr('need.stop.hops', { n: most });
        await tellStopped(tx, ctx, x, t, { what: need.what, why });
        continue;
      }
      await emitNeed(tx, ctx, m.moduleId, {
        topic: 'need.changed',
        need: need.key,
        projectId: t.projectId,
        ticketId: t.id,
        userId: x.began,
        chain,
      });
    }
  }
}
