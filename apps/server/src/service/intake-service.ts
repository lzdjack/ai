// Intake (docs/06 §4): triggers, collection, dedup, finding people, reports waiting for a place.
//   collection: one `intake_collect` work item per ticket-source connector. cc-sys claims it, reads
//     the triggers and opens the credential (transaction 1), asks the plugin for every project's
//     condition in one call with retries — no transaction open — then writes what happened to each
//     report, finishes the item and queues the next one (transaction 2). The next pull starts from
//     the last successful run, so an outage is caught up when it ends (06 §4.1).
//   dedup (06 §4.2): (connector, external_id, delivery_key) seen → skipped, or 「原单有更新」 when
//     the report changed; same report handed over again while its ticket is still open → that ticket
//     goes on; its ticket closed → a new ticket.
//   people (06 §4.4): external user id → identities → active member; whoever is missing becomes an
//     identity_issue, resolved by binding, a ticket-only fixer, or giving the ticket back.
//   custom fields (06 §4.8): the platform's condition finds a report, the rules' field conditions decide
//     its project here (source-fields.ts). One no rule takes waits for a person or, if the connector says
//     so, is left out.
//   place (06 §16.20.1): a rule may name no project. Every report collected is a row of ticket_requests:
//     ticketed at once when its project is known, waiting otherwise (request-service.ts takes it on).
import { isDeepStrictEqual } from 'node:util';
import {
  DEFAULT_ENV_MAPPING,
  DEFAULT_PRIORITY_MAPPING,
  TRIGGER_DEFAULTS,
  grants,
  type BindIdentityRequest,
  type CollectRunItem,
  type CollectStatus,
  type EnvFieldMapping,
  type ExternalPerson,
  type FieldCondition,
  type IdentityIssueRow,
  type IdentityRow,
  type IntakeItem,
  type PriorityMapping,
  type RecentIntake,
  type ResolveIdentityIssueRequest,
  type PreviewTriggerRequest,
  SOURCE_FIELD_LIMITS,
  type SaveTriggerRequest,
  type SourceState,
  type TicketField,
  type TicketSourceConnector,
  type TriggerPreview,
  type TriggerRow,
  type RequestPlace,
  type RequestReason,
  type TicketKind,
  type UncoveredValue,
  type DeleteConfigQuery,
  type DeleteResult,
  isTicketSource,
  maskSecrets,
  withSchemaDefaults,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { Value } from 'typebox/value';
import {
  withAllProjects,
  withLeaseTx,
  type ActorCtx,
  type Db,
  type Lease,
  type Tx,
} from '../db/client.ts';
import {
  collectRuns,
  connectors,
  identities,
  identityIssues,
  projects,
  ticketAssignees,
  ticketRequests,
  tickets,
  triggers,
  workItems,
  workspaceMembers,
} from '../db/schema/index.ts';
import { insertRow, recordEvent, softDelete, updateRow } from '../db/write.ts';
import { claimWork, completeWork, enqueueWork, renewLease } from '../orchestrator/queue.ts';
import { queueFind } from '../repo/find-code-repo.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, membersWith, permissionsOf } from './iam-service.ts';
import { notify } from './notify-service.ts';
import { handleSourceCommentsReplyTx } from './info-request-service.ts';
import { deleteEventOf } from './oplog-service.ts';
import { ticketSourceOf } from './plugins.ts';
import { checkedConditions, markMissing } from './source-field-service.ts';
import { keepValues, mergeValues, rulesTaking, uncovered, withTexts } from './source-fields.ts';
import { onlyPlace } from './request-places.ts';
import { openConnector, type SourceSettings } from './source-service.ts';
import {
  applySourceStates,
  clearRecall,
  watchedReports,
  type WatchedReport,
} from './source-recall-service.ts';
import {
  cancelTicket,
  createCollectedTicket,
  notifyNewTicket,
  snapshotHash,
  startWaitingOwnerRound,
  startWaitingRounds,
  ticketNo,
  ticketSummary,
  type TicketExtras,
} from './ticket-service.ts';
import { connectorsIn } from './workspace-connectors.ts';
import { lockSame, masked } from './request-ticket.ts';
import { compareFirst, type SameGate } from './same-judge.ts';

export const INTAKE_COLLECT = 'intake_collect';
const singletonOf = (connectorId: string) => `collect:${connectorId}`;
/** reports one pull handles at most; the rest come with the next pull */
const PULL_LIMIT = 200;
/** reports one states() call asks about at most */
const STATES_CHUNK = 50;
const PREVIEW_LIMIT = 5;
const LEASE_SECONDS = 120;

async function need(tx: Tx, userId: string, key: string) {
  if (!grants(await permissionsOf(tx, userId), key))
    throw new ApiFailure(403, 'auth.forbidden', { permission: key });
}

async function sourceConnector(tx: Tx, s: SourceSettings, connectorId: string) {
  const [c] = await tx
    .select()
    .from(connectors)
    .where(
      and(
        eq(connectors.id, connectorId),
        eq(connectors.scope, 'workspace'),
        isNull(connectors.deletedAt),
      ),
    );
  if (!c) throw new ApiFailure(404, 'connector.not_found');
  return { connector: c, plugin: ticketSourceOf(await connectorsIn(tx, s), c.pluginId) };
}

const mappingOf = <T>(v: unknown, d: T): T =>
  v && typeof v === 'object' && 'default' in v ? (v as T) : d;

/** A trigger as listed; its query is asked of the plugin outside the transaction (a service may answer). */
async function triggerRow(
  t: typeof triggers.$inferSelect,
  plugin: TicketSourceConnector,
  picked: TicketField[],
): Promise<TriggerRow> {
  const condition = t.condition as Record<string, unknown>;
  return {
    id: t.id,
    project_id: t.projectId,
    connector_id: t.connectorId,
    mode: t.mode as TriggerRow['mode'],
    poll_interval_sec: t.pollIntervalSec,
    retry_count: t.retryCount,
    stale_after_sec: t.staleAfterSec,
    condition,
    query_text: await plugin.queryText(condition),
    priority_mapping: mappingOf(t.priorityMapping, DEFAULT_PRIORITY_MAPPING),
    env_field_mapping: mappingOf(t.envFieldMapping, DEFAULT_ENV_MAPPING),
    field_conditions: withTexts(t.fieldConditions, picked),
    collect_since: t.collectSince.toISOString(),
    rev: t.rev,
  };
}

/** The condition with the plugin's defaults filled in; 400 naming the fields that are wrong. */
export function checkedCondition(plugin: TicketSourceConnector, raw: Record<string, unknown>) {
  const v = withSchemaDefaults(plugin.manifest.triggerSchema, structuredClone(raw)) as Record<
    string,
    unknown
  >;
  const bad = [...Value.Errors(plugin.manifest.triggerSchema, v)].flatMap((e) => {
    const at = e.instancePath.split('/')[1];
    if (at) return [at];
    return (e.params as { requiredProperties?: string[] }).requiredProperties ?? [];
  });
  if (bad.length)
    throw new ApiFailure(400, 'trigger.condition_invalid', { fields: [...new Set(bad)] });
  return v;
}

// ---------- triggers (who manages projects) ----------

export async function listTriggers(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  connectorId: string,
) {
  const got = await inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:projects:manage');
    const { connector, plugin } = await sourceConnector(tx, s, connectorId);
    const rows = await tx
      .select()
      .from(triggers)
      .where(and(eq(triggers.connectorId, connectorId), isNull(triggers.deletedAt)))
      .orderBy(asc(triggers.createdAt));
    return { rows, plugin, picked: connector.ticketFields };
  });
  return {
    items: await Promise.all(got.rows.map((t) => triggerRow(t, got.plugin, got.picked))),
    next_cursor: null,
    has_more: false,
  };
}

/** 这个连接器上，一个项目的那条采集规则；`null`：不分项目的那条 */
export async function savedRule(tx: Tx, connectorId: string, projectId: string | null) {
  const [t] = await tx
    .select()
    .from(triggers)
    .where(
      and(
        projectId ? eq(triggers.projectId, projectId) : isNull(triggers.projectId),
        eq(triggers.connectorId, connectorId),
        isNull(triggers.deletedAt),
      ),
    );
  return t ?? null;
}

/** 存着的那条的写法，和页面送来的一样 */
export const ruleAsSaved = (t: Rule): SaveTriggerRequest => ({
  project_id: t.projectId,
  mode: t.mode as TriggerRow['mode'],
  poll_interval_sec: t.pollIntervalSec,
  retry_count: t.retryCount,
  stale_after_sec: t.staleAfterSec,
  condition: t.condition as Record<string, unknown>,
  priority_mapping: mappingOf(t.priorityMapping, DEFAULT_PRIORITY_MAPPING),
  env_field_mapping: mappingOf(t.envFieldMapping, DEFAULT_ENV_MAPPING),
  field_conditions: t.fieldConditions,
});

/** 这种平台的采集条件有哪几项 */
export const conditionKeys = (plugin: TicketSourceConnector) =>
  Object.keys((plugin.manifest.triggerSchema as { properties?: object }).properties ?? {});

/**
 * A project's trigger on this connector, or the one that names no project, created or changed (06 §4.1).
 * A new trigger only takes reports that enter the target state from now on. Collection is queued at once.
 * `condition`: from checkedCondition.
 */
export async function saveTrigger(
  tx: Tx,
  ctx: ActorCtx,
  connector: Pick<typeof connectors.$inferSelect, 'id' | 'ticketFields'>,
  req: SaveTriggerRequest,
  condition: Record<string, unknown>,
): Promise<string> {
  if (req.project_id) {
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, req.project_id), isNull(projects.deletedAt)));
    if (!project) throw new ApiFailure(404, 'project.not_found');
  }
  const values = {
    mode: req.mode ?? 'poll',
    pollIntervalSec: req.poll_interval_sec ?? TRIGGER_DEFAULTS.poll_interval_sec,
    retryCount: req.retry_count ?? TRIGGER_DEFAULTS.retry_count,
    staleAfterSec: req.stale_after_sec ?? TRIGGER_DEFAULTS.stale_after_sec,
    condition,
    priorityMapping: req.priority_mapping ?? DEFAULT_PRIORITY_MAPPING,
    envFieldMapping: req.env_field_mapping ?? DEFAULT_ENV_MAPPING,
    ...(req.field_conditions
      ? { fieldConditions: checkedConditions(req.field_conditions, connector.ticketFields) }
      : {}),
  };
  const connectorId = connector.id;
  const existing = await savedRule(tx, connectorId, req.project_id);
  const row = existing
    ? await updateRow(tx, ctx, triggers, existing.id, values as never, {
        expectedRev: req.rev,
        merge: true,
      })
    : await insertRow(tx, ctx, triggers, { projectId: req.project_id, connectorId, ...values });
  await enqueueWork(tx, ctx, {
    kind: INTAKE_COLLECT,
    singletonKey: singletonOf(connectorId),
    payload: { connector_id: connectorId },
  });
  return row.id;
}

/** Soft delete (06 §2.11); a restore collects from then on, never the reports it missed. */
export async function deleteTrigger(
  tx: Tx,
  ctx: ActorCtx,
  triggerId: string,
  q: Pick<DeleteConfigQuery, 'reason'> = {},
): Promise<DeleteResult> {
  await softDelete(tx, ctx, triggers, triggerId, { reason: q.reason?.trim() || null });
  return { ok: true as const, event_id: await deleteEventOf(tx, triggerId) };
}

/** The credential, opened for one call outside any transaction. */
async function openedSource(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string,
  key: string,
) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, key);
    const { connector, plugin } = await sourceConnector(tx, s, id);
    const o = await openConnector(tx, s, id);
    if (o.connector.status !== 'enabled') throw new ApiFailure(409, 'connector.disabled');
    const rules = await withAllProjects(tx, () => rulesOf(tx, id));
    return {
      plugin,
      config: o.config,
      credential: o.credential,
      picked: connector.ticketFields,
      rules,
    };
  });
}

/** The connector's rules. Which project a report goes to is decided over all of them (withAllProjects). */
export const rulesOf = (tx: Tx, connectorId: string) =>
  tx
    .select()
    .from(triggers)
    .where(and(eq(triggers.connectorId, connectorId), isNull(triggers.deletedAt)))
    .orderBy(asc(triggers.createdAt));

/** The fields asked for with a pull: those picked, also the missing ones, so they are seen coming back. */
const askedFields = (plugin: TicketSourceConnector, picked: TicketField[]) =>
  plugin.fields && picked.length ? picked.map((f) => f.key) : undefined;

/** A report with its fields as kept (06 §4.8 item 5). */
const withFields = (item: IntakeItem, picked: TicketField[]): IntakeItem =>
  item.fields ? { ...item, fields: keepValues(item.fields, picked) } : item;

/** 试采预览 (06 §10.3): the query runs, nothing is created. */
export async function previewTrigger(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  connectorId: string,
  req: PreviewTriggerRequest,
): Promise<TriggerPreview> {
  const o = await openedSource(db, s, userId, ws, connectorId, 'core:projects:manage');
  const condition = checkedCondition(o.plugin, req.condition);
  const saved = o.rules.find((t) => t.projectId === req.project_id);
  const draft = {
    id: 'preview',
    projectId: req.project_id === null ? null : 'preview',
    condition,
    fieldConditions: req.field_conditions
      ? checkedConditions(req.field_conditions, o.picked)
      : (saved?.fieldConditions ?? []),
  };
  const fields = askedFields(o.plugin, o.picked);
  const rules = [draft, ...o.rules.filter((t) => t !== saved)];
  // with field conditions which rule takes a report is decided over all of them, on the latest reports
  const byField = !!fields && rules.some((t) => t.fieldConditions.length > 0);
  try {
    const r = await o.plugin.collect(o.config, o.credential, {
      conditions: (byField ? rules : [draft]).map((t) => ({
        id: t.id,
        condition: t.condition as Record<string, unknown>,
      })),
      since: null,
      limit: byField ? SOURCE_FIELD_LIMITS.preview : PREVIEW_LIMIT,
      ...(fields ? { fields } : {}),
    });
    const items = r.items.map((i) => withFields(i, o.picked));
    const found = byField ? byRule(items, rules, draft, o.picked) : { taken: items, unmatched: [] };
    return {
      total: byField ? found.taken.length : r.total,
      query_text: await o.plugin.queryText(condition),
      items: found.taken.slice(0, PREVIEW_LIMIT).map((i) => ({
        fields: i.fields ?? [],
        key: i.key,
        title: i.title,
        url: i.url,
        fixers: i.fixers.map((p) => p.display),
        testers: i.testers.map((p) => p.display),
      })),
      unmatched: found.unmatched,
    };
  } catch (e) {
    throw new ApiFailure(502, 'trigger.preview_failed', { error_raw: (e as Error).message });
  }
}

/** Of the latest reports: those the draft takes, and the values no rule takes (06 §4.8 item 13). */
function byRule<
  R extends { id: string; projectId: string | null; fieldConditions: FieldCondition[] },
>(items: IntakeItem[], rules: R[], draft: R, picked: TicketField[]) {
  const taken: IntakeItem[] = [];
  const by = new Map<string, TriggerPreview['unmatched'][number]>();
  for (const item of items) {
    const hit = rules.filter((t) => item.matched.includes(t.id));
    if (!hit.length) continue;
    const takers = rulesTaking(hit, item, picked);
    // a rule that names a project goes before the one that names none
    if (takers.includes(draft) && (draft.projectId || takers.every((t) => !t.projectId)))
      taken.push(item);
    if (takers.length) continue;
    for (const v of uncovered(hit, item, picked)) {
      const k = JSON.stringify([v.key, v.id]);
      by.set(k, { ...v, count: (by.get(k)?.count ?? 0) + 1 });
    }
  }
  return { taken, unmatched: [...by.values()].sort((a, b) => b.count - a.count) };
}

/** Projects / queues the connector's account can see, for the trigger's multi-select. */
export async function remoteProjects(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  connectorId: string,
) {
  const o = await openedSource(db, s, userId, ws, connectorId, 'core:projects:manage');
  try {
    const items = await o.plugin.listRemoteProjects(o.config, o.credential);
    return { items, next_cursor: null, has_more: false };
  } catch (e) {
    throw new ApiFailure(502, 'connector.remote_failed', { error_raw: (e as Error).message });
  }
}

/**
 * 立即采集 / 立即重试: the queued collection becomes due now. One that is running may have read the platform
 * already: it is followed by another at once (`askedMeanwhile`).
 */
export async function collectNow(
  tx: Tx,
  ctx: ActorCtx,
  { id: connectorId, name }: { id: string; name: string },
) {
  // in one statement: a pull that ends meanwhile has either seen this or queued the next one, moved here
  await tx
    .insert(workItems)
    .values({
      workspaceId: ctx.workspaceId,
      kind: INTAKE_COLLECT,
      singletonKey: singletonOf(connectorId),
      payload: { connector_id: connectorId },
    })
    .onConflictDoUpdate({
      target: [workItems.workspaceId, workItems.singletonKey],
      targetWhere: sql`status in ('queued', 'leased')`,
      set: { runAfter: sql`now()`, updatedAt: sql`now()` },
    });
  await recordEvent(tx, ctx, {
    action: 'create',
    entityType: INTAKE_COLLECT,
    entityId: connectorId,
    display: name,
  });
}

/** Only one that takes reports, and is on, is asked for them. */
export function collectable(c: Pick<typeof connectors.$inferSelect, 'category' | 'status'>) {
  if (c.category !== 'ticket_source') throw new ApiFailure(404, 'connector.not_found');
  if (c.status === 'disabled') throw new ApiFailure(409, 'connector.disabled');
}

// ---------- reads (设置 → 来源采集) ----------

const AUTH_FAILED = /^(401|403)\b/;

export function collectStatus(db: Db, userId: string, ws: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:tickets:view');
    const cs = await tx
      .select()
      .from(connectors)
      .where(
        and(
          eq(connectors.category, 'ticket_source'),
          eq(connectors.scope, 'workspace'),
          isNull(connectors.deletedAt),
        ),
      )
      .orderBy(asc(connectors.createdAt));
    const items: CollectStatus[] = [];
    for (const c of cs) {
      const ts = await tx
        .select()
        .from(triggers)
        .where(and(eq(triggers.connectorId, c.id), isNull(triggers.deletedAt)));
      const [last] = await tx
        .select()
        .from(collectRuns)
        .where(and(eq(collectRuns.connectorId, c.id), sql`${collectRuns.finishedAt} is not null`))
        .orderBy(desc(collectRuns.startedAt))
        .limit(1);
      const [lastOk] = await tx
        .select({ at: collectRuns.finishedAt })
        .from(collectRuns)
        .where(and(eq(collectRuns.connectorId, c.id), eq(collectRuns.ok, true)))
        .orderBy(desc(collectRuns.startedAt))
        .limit(1);
      const [next] = await tx
        .select({ at: workItems.runAfter })
        .from(workItems)
        .where(and(eq(workItems.singletonKey, singletonOf(c.id)), eq(workItems.status, 'queued')));
      const interval = ts.length
        ? Math.min(...ts.map((t) => t.pollIntervalSec))
        : TRIGGER_DEFAULTS.poll_interval_sec;
      const staleSec = ts.length
        ? Math.min(...ts.map((t) => t.staleAfterSec))
        : TRIGGER_DEFAULTS.stale_after_sec;
      const okAt = lastOk?.at ?? null;
      items.push({
        connector_id: c.id,
        name: c.name,
        plugin_id: c.pluginId,
        config: c.config as Record<string, unknown>,
        poll_interval_sec: interval,
        last_run: last
          ? {
              started_at: last.startedAt.toISOString(),
              finished_at: last.finishedAt?.toISOString() ?? null,
              ok: last.ok === true,
              attempts: last.attempts,
              error: last.error,
              fetched: last.fetched,
              created: last.created,
            }
          : null,
        last_ok_at: okAt?.toISOString() ?? null,
        next_run_at: next?.at.toISOString() ?? null,
        stale: !!last && (!okAt || Date.now() - okAt.getTime() > staleSec * 1000),
        auth_failed: !!last && last.ok === false && AUTH_FAILED.test(last.error ?? ''),
      });
    }
    return { items };
  });
}

/** 最近收单 (01 §10.6): what happened to each collected report, newest first. */
export function recentIntake(db: Db, userId: string, ws: string, limit = 50) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:tickets:view');
    const r = await tx.execute<{ connector_id: string; at: Date; item: CollectRunItem }>(sql`
      select r.connector_id, r.started_at as at, x.item
      from ${collectRuns} r, jsonb_array_elements(r.items) as x(item)
      where jsonb_array_length(r.items) > 0
      order by r.started_at desc
      limit ${limit}`);
    // one that waited says what became of it, as far as the reader sees the ticket
    const waited = r.rows.flatMap((x) => (x.item.result === 'waiting' && x.item.request_id) || []);
    const made = waited.length
      ? await tx
          .select({ id: ticketRequests.id, ticketId: tickets.id, projectId: tickets.projectId })
          .from(ticketRequests)
          .innerJoin(
            tickets,
            // put with another ticket: that one
            sql`${tickets.id} = coalesce(${ticketRequests.ticketId},
              (select f.ticket_id from ticket_requests f where f.id = ${ticketRequests.joinedTo}))`,
          )
          .where(inArray(ticketRequests.id, waited))
      : [];
    const items: RecentIntake[] = r.rows.map((x) => {
      const m = made.find((y) => y.id === x.item.request_id);
      return {
        ...x.item,
        ...(x.item.result === 'waiting' && m
          ? { result: 'created' as const, ticket_id: m.ticketId, project_id: m.projectId }
          : {}),
        connector_id: x.connector_id,
        at: new Date(x.at).toISOString(),
      };
    });
    return { items, next_cursor: null, has_more: false };
  });
}

type Rule = typeof triggers.$inferSelect;
type Request = typeof ticketRequests.$inferSelect;

/**
 * A report as kept while it waits: with the platform conditions that found it, so it can be told which
 * rules it is about. A rule found it when its platform condition is one of these.
 */
type WaitingItem = IntakeItem & { found_by?: unknown[] };
const foundBy = <R extends { condition: unknown }>(item: WaitingItem, rules: R[]) =>
  rules.filter((t) => item.found_by?.some((c) => isDeepStrictEqual(c, t.condition)));

/**
 * What the rules, as they are now, say of the waiting reports: the projects they name, and the values no
 * rule takes (06 §4.8). Over all projects: the caller drops those the reader does not see.
 */
export async function hintsOf(tx: Tx, rows: Request[]) {
  const out = new Map<string, { projectIds: string[]; uncovered: UncoveredValue[] }>();
  const ids = [...new Set(rows.flatMap((r) => r.connectorId ?? []))];
  if (!ids.length) return out;
  await withAllProjects(tx, async () => {
    for (const c of await tx.select().from(connectors).where(inArray(connectors.id, ids))) {
      const rules = await rulesOf(tx, c.id);
      for (const r of rows.filter((x) => x.connectorId === c.id)) {
        const item = r.item as WaitingItem;
        const found = foundBy(item, rules);
        const taking = rulesTaking(found, item, c.ticketFields);
        out.set(r.id, {
          projectIds: named(taking.length ? taking : found),
          uncovered: r.reason === 'field_unmatched' ? uncovered(found, item, c.ticketFields) : [],
        });
      }
    }
  });
  return out;
}

const named = (rules: Rule[]) => [...new Set(rules.flatMap((t) => t.projectId ?? []))];

/** A waiting report whose place a person chose: the ticket collection would have made there (06 §4.5). */
export function ticketOfCollected(
  tx: Tx,
  ctx: ActorCtx,
  r: Request,
  projectId: string,
  x?: CollectedExtras,
) {
  // its earlier tickets count wherever they are, also where this person does not see them
  return withAllProjects(tx, async () => {
    const item = r.item as WaitingItem;
    const rule = await ruleOf(tx, r, projectId);
    return intakeOne(tx, ctx, r.connectorId!, item, projectId, rule, x);
  });
}

/** The rule whose mappings a report gets in this project: the one that found it, if it is one of those. */
async function ruleOf(tx: Tx, r: Request, projectId: string) {
  const rules = await rulesOf(tx, r.connectorId!);
  const found = foundBy(r.item as WaitingItem, rules);
  return (
    found.find((t) => t.projectId === projectId) ??
    rules.find((t) => t.projectId === projectId) ??
    found.find((t) => !t.projectId)
  );
}

/** How urgent the platform says it is, by that rule; nothing when it does not say (06 §16.22 第 17 条). */
export const collectedPriority = (tx: Tx, r: Request, projectId: string) =>
  withAllProjects(tx, async () => {
    const raw = (r.item as WaitingItem).priority_raw;
    if (!raw) return null;
    const rule = await ruleOf(tx, r, projectId);
    return (
      mappingOf<PriorityMapping>(rule?.priorityMapping, DEFAULT_PRIORITY_MAPPING).values[raw] ??
      null
    );
  });

// ---------- cc-sys: collection ----------

export async function runCollections(
  db: Db,
  s: SourceSettings,
  owner: string,
  sameGate?: () => Promise<SameGate>,
) {
  const leases = await claimWork(db, {
    kinds: [INTAKE_COLLECT],
    limit: 5,
    owner,
    leaseSeconds: LEASE_SECONDS,
  });
  const gate = leases.length ? await sameGate?.() : undefined;
  for (const lease of leases) await collectOne(db, s, lease, gate);
}

interface Plan {
  connectorId: string;
  runId: string;
  plugin: TicketSourceConnector;
  config: Record<string, unknown>;
  credential: Record<string, unknown>;
  triggers: (typeof triggers.$inferSelect)[];
  /** the custom fields asked for with it (06 §4.8) */
  fields: string[] | undefined;
  since: string | null;
  retries: number;
  /** open tickets of this connector whose report may have been withdrawn or closed (M2k-1) */
  watched: WatchedReport[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether 立即采集 was asked for after this pull began: only that makes a running item due again. */
async function askedMeanwhile(tx: Tx, lease: Lease, runId: string) {
  const rows = await tx
    .select({ id: workItems.id })
    .from(workItems)
    .innerJoin(collectRuns, eq(collectRuns.id, runId))
    .where(and(eq(workItems.id, lease.workItemId), gt(workItems.runAfter, collectRuns.startedAt)));
  return rows.length > 0;
}

/** The connector's next pull, at the shortest poll interval of its triggers, or `now`. */
function enqueueNext(
  tx: Tx,
  ctx: ActorCtx,
  connectorId: string,
  ts: { pollIntervalSec: number }[],
  now = false,
) {
  const interval = Math.min(...ts.map((t) => t.pollIntervalSec));
  return enqueueWork(tx, ctx, {
    kind: INTAKE_COLLECT,
    singletonKey: singletonOf(connectorId),
    payload: { connector_id: connectorId },
    runAfter: now ? undefined : new Date(Date.now() + interval * 1000),
  });
}

async function collectOne(db: Db, s: SourceSettings, lease: Lease, gate?: SameGate) {
  // 1. what to pull, and the run row (committed: a pull in progress shows)
  const plan = await withLeaseTx(db, lease, async (tx, ctx): Promise<Plan | null> => {
    const [w] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
    const connectorId = String((w!.payload as { connector_id: string }).connector_id);
    const [c] = await tx.select().from(connectors).where(eq(connectors.id, connectorId));
    const ts = c
      ? await tx
          .select()
          .from(triggers)
          .where(and(eq(triggers.connectorId, connectorId), isNull(triggers.deletedAt)))
      : [];
    // nothing to collect any more: the chain stops here, saving a trigger starts it again
    if (!c || c.deletedAt || c.status !== 'enabled' || !ts.length) {
      await completeWork(tx, lease);
      return null;
    }
    const plugin = (await connectorsIn(tx, s)).get(c.pluginId);
    // its plugin taken away in the market (uninstalled, disabled): a failed run, the chain goes on
    // and picks up once it is back; thrown here it would hold the lease and the batch behind it
    if (!plugin || !isTicketSource(plugin)) {
      const [run] = await tx
        .insert(collectRuns)
        .values({
          workspaceId: ctx.workspaceId,
          connectorId,
          finishedAt: sql`now()`,
          ok: false,
          attempts: 0,
          error: `connector plugin ${c.pluginId} is not installed`,
        })
        .returning();
      await completeWork(tx, lease);
      await enqueueNext(tx, ctx, connectorId, ts);
      await publish(tx, ctx, {
        entity: 'collect_run',
        entityId: run!.id,
        op: 'upsert',
        rev: 0,
        row: { connector_id: connectorId, ok: false, created: 0 },
      });
      return null;
    }
    const o = await openConnector(tx, s, connectorId);
    const [lastOk] = await tx
      .select({ at: collectRuns.startedAt })
      .from(collectRuns)
      .where(and(eq(collectRuns.connectorId, connectorId), eq(collectRuns.ok, true)))
      .orderBy(desc(collectRuns.startedAt))
      .limit(1);
    const [run] = await tx
      .insert(collectRuns)
      .values({ workspaceId: ctx.workspaceId, connectorId })
      .returning();
    // the first pull of a new trigger looks back to when it was saved
    const earliest = new Date(Math.min(...ts.map((t) => t.collectSince.getTime())));
    return {
      connectorId,
      runId: run!.id,
      plugin,
      config: o.config,
      credential: o.credential,
      triggers: ts,
      fields: askedFields(plugin, c.ticketFields),
      since: (lastOk?.at ?? earliest).toISOString(),
      retries: Math.max(...ts.map((t) => t.retryCount)),
      watched: plugin.states ? await watchedReports(tx, connectorId) : [],
    };
  });
  let next: Plan | null = plan;
  while (next) next = await pull(db, lease, next, gate);
}

/** One pull and what it brought; the plan to pull again with, when a rule was saved meanwhile. */
async function pull(db: Db, lease: Lease, plan: Plan, gate?: SameGate): Promise<Plan | null> {
  // 2. the pull, retried with backoff inside this run (06 §4.1 T-07); no transaction open
  let items: IntakeItem[] = [];
  let missing: string[] = [];
  let error: string | null = null;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    try {
      const got = await plan.plugin.collect(plan.config, plan.credential, {
        conditions: plan.triggers.map((t) => ({
          id: t.id,
          condition: t.condition as Record<string, unknown>,
        })),
        since: plan.since,
        limit: PULL_LIMIT,
        ...(plan.fields ? { fields: plan.fields } : {}),
      });
      items = got.items;
      missing = got.missing_fields ?? [];
      error = null;
      break;
    } catch (e) {
      error = (e as Error).message.slice(0, 2000);
      // a dead credential does not come back by asking again
      if (AUTH_FAILED.test(error) || attempts > plan.retries) break;
      await sleep(Math.min(500 * 2 ** (attempts - 1), 8000));
    }
  }

  // where the reports still worked on stand (M2k-1); not knowing changes nothing, next pull asks again
  let states: SourceState[] | null = null;
  if (!error && plan.watched.length && plan.plugin.states)
    try {
      states = [];
      const ids = [...new Set(plan.watched.map((w) => w.externalId!))];
      for (let i = 0; i < ids.length; i += STATES_CHUNK)
        states.push(
          ...(await plan.plugin.states(
            plan.config,
            plan.credential,
            ids.slice(i, i + STATES_CHUNK),
            plan.fields,
          )),
        );
    } catch {
      states = null;
    }

  // 3. what happened to each report, the run closed, the next one queued
  const again = await withLeaseTx(db, lease, async (tx, ctx): Promise<Plan | null> => {
    const results: CollectRunItem[] = [];
    if (!error) {
      const [c] = await tx
        .select()
        .from(connectors)
        .where(eq(connectors.id, plan.connectorId))
        .for('no key update');
      const current = await rulesOf(tx, plan.connectorId);
      // a rule saved while the platform was answering: it was not asked which reports are that rule's, so
      // whose they are cannot be told yet. Asked again at once, within this run
      const asked = new Map(plan.triggers.map((t) => [t.id, t]));
      if (current.some((t) => !isDeepStrictEqual(t.condition, asked.get(t.id)?.condition)))
        return {
          ...plan,
          triggers: current,
          fields: askedFields(plan.plugin, c!.ticketFields),
          retries: Math.max(...current.map((t) => t.retryCount)),
        };
      const picked = plan.fields
        ? await markMissing(tx, ctx, c!, plan.fields, missing)
        : c!.ticketFields;
      const at = {
        connectorId: plan.connectorId,
        // as they are now: field conditions changed or a rule taken away meanwhile already count
        rules: current,
        picked,
        skip: c!.fieldUnmatched === 'skip',
        gate,
      };
      // several tickets may be made here: every place first, in one order for everyone, then the numbers
      if (items.length) {
        const only = current.some((t) => !t.projectId) ? await onlyPlace(tx, null) : null;
        for (const id of [...new Set([...named(current), ...(only ? [only] : [])])].sort())
          await lockSame(tx, id);
      }
      for (const item of items) {
        const r = await collectItem(tx, ctx, at, withFields(item, picked));
        if (r) results.push(r);
      }
      if (states) {
        await applySourceStates(tx, ctx, plan.watched, states);
        for (const r of await applySourceFields(tx, ctx, plan.watched, states, picked))
          if (!results.some((x) => x.ticket_id === r.ticket_id)) results.push(r);
      }
    }
    await tx
      .update(collectRuns)
      .set({
        finishedAt: sql`now()`,
        ok: !error,
        attempts,
        error,
        fetched: items.length,
        created: results.filter((r) => r.result === 'created' || r.result === 'waiting_onboard')
          .length,
        items: results,
        updatedAt: sql`now()`,
      })
      .where(eq(collectRuns.id, plan.runId));
    // a dead credential stops collection until someone updates it: the people who manage
    // connectors are told once per failure streak, through do-not-disturb (06 §3.7 D10)
    if (error && AUTH_FAILED.test(error)) await tellAuthFailed(tx, ctx, plan);
    // a project that got ready since: its waiting tickets start now (06 §4.5)
    await startWaitingRounds(tx, ctx);
    await completeWork(tx, lease);
    // read after the item is closed: from there on 立即采集 waits for the next one and moves that
    const now = await askedMeanwhile(tx, lease, plan.runId);
    await enqueueNext(tx, ctx, plan.connectorId, plan.triggers, now);
    await publish(tx, ctx, {
      entity: 'collect_run',
      entityId: plan.runId,
      op: 'upsert',
      rev: 0,
      row: { connector_id: plan.connectorId, ok: !error, created: results.length },
    });
    return null;
  });
  return again && (await renewLease(db, lease, LEASE_SECONDS)) ? again : null;
}

async function tellAuthFailed(tx: Tx, ctx: ActorCtx, plan: Plan) {
  const [c] = await tx.select().from(connectors).where(eq(connectors.id, plan.connectorId));
  for (const u of await membersWith(tx, 'core:connectors:manage'))
    await notify(tx, ctx, u, {
      eventType: 'collect_auth_failed',
      // the streak starts after the last successful pull
      dedupeKey: `collect_auth_failed:${plan.connectorId}:${plan.since}`,
      refType: 'connector',
      refId: plan.connectorId,
      title: tr('notify.collect_auth_failed.title', { name: c?.name ?? '' }),
      body: tr('notify.collect_auth_failed.body'),
      severity: 'critical',
    });
}

/** The rules and fields one pull's reports are decided with. */
interface Deciding {
  connectorId: string;
  rules: Rule[];
  picked: TicketField[];
  /** a report no rule's fields take is left out instead of waiting for a person */
  skip: boolean;
  gate?: SameGate;
}

/**
 * Which project takes a report (06 §4.5, §4.8 item 6): of the rules whose platform condition found it,
 * those its fields fit. One project named: that one. None named: the only one there is, if so (§16.20.1
 * 第 32 条). Anything else waits.
 */
async function collectItem(
  tx: Tx,
  ctx: ActorCtx,
  at: Deciding,
  item: IntakeItem,
): Promise<CollectRunItem | null> {
  const entered = Date.parse(item.entered_at);
  const hit = at.rules.filter(
    (t) => item.matched.includes(t.id) && entered >= t.collectSince.getTime() - 60_000,
  );
  if (!hit.length) return null;
  const went = await joinedReport(tx, ctx, at.connectorId, item);
  if (went) return went;
  const taking = rulesTaking(hit, item, at.picked);
  // a report already collected stays where it is, whatever its fields say now (06 §4.8 item 12)
  if (hit.some((t) => t.fieldConditions.length || !t.projectId)) {
    const [known] = await tx
      .select({ projectId: tickets.projectId })
      .from(tickets)
      .where(
        and(
          eq(tickets.connectorId, at.connectorId),
          eq(tickets.externalId, item.external_id),
          isNull(tickets.deletedAt),
          or(eq(tickets.deliveryKey, item.delivery_key), ne(tickets.status, 'done')),
        ),
      )
      .limit(1);
    if (known)
      return take(tx, ctx, at.connectorId, item, {
        place: { project_id: known.projectId, by: 'rule', sure: true },
        rule: undefined,
      });
  }
  if (!taking.length && at.skip) return resultOf(item, 'no_rule', null);
  const to = item.still_in_target ? await placeOf(tx, taking) : null;
  const asFound: WaitingItem = { ...item, found_by: hit.map((t) => t.condition) };
  if (to) return take(tx, ctx, at.connectorId, asFound, to, at.gate);
  return wait(
    tx,
    ctx,
    at.connectorId,
    asFound,
    !item.still_in_target ? 'skipped_transient' : taking.length ? 'not_found' : 'field_unmatched',
  );
}

interface Placed {
  place: RequestPlace;
  /** whose priority and environment mapping the ticket gets */
  rule: Rule | undefined;
}

async function placeOf(tx: Tx, taking: Rule[]): Promise<Placed | null> {
  const ids = named(taking);
  if (ids.length > 1 || !taking.length) return null;
  if (ids.length)
    return {
      place: { project_id: ids[0]!, by: 'rule', sure: true },
      rule: taking.find((t) => t.projectId === ids[0]),
    };
  const only = await onlyPlace(tx, null);
  return only ? { place: { project_id: only, by: 'only', sure: true }, rule: taking[0] } : null;
}

/** The row of this hand-over; also one a person took off the list. The connector is locked by now. */
async function requestOf(tx: Tx, connectorId: string, item: IntakeItem) {
  const [row] = await tx
    .select()
    .from(ticketRequests)
    .where(
      and(
        eq(ticketRequests.connectorId, connectorId),
        eq(ticketRequests.externalId, item.external_id),
        eq(ticketRequests.deliveryKey, item.delivery_key),
      ),
    );
  return row;
}
const dropped = (r: Request | undefined) => !!r && (!!r.deletedAt || r.status === 'archived');

/** What a request keeps of a report: the report itself, and its words with passwords masked (第 48 条). */
const kept = (connectorId: string, item: WaitingItem) => ({
  origin: 'collect',
  connectorId,
  externalId: item.external_id,
  deliveryKey: item.delivery_key,
  item,
  text: maskSecrets(item.snapshot.body).text,
});

/**
 * A report that was put with another ticket (06 §16.22 第 34 条): only what it says itself is renewed, as long
 * as that ticket is worked on. Handed over again after that it is a report of its own, compared with nothing.
 */
async function joinedReport(
  tx: Tx,
  ctx: ActorCtx,
  connectorId: string,
  item: IntakeItem,
): Promise<CollectRunItem | null> {
  const [had] = await tx
    .select()
    .from(ticketRequests)
    .where(
      and(
        eq(ticketRequests.connectorId, connectorId),
        eq(ticketRequests.externalId, item.external_id),
        eq(ticketRequests.status, 'joined'),
        isNull(ticketRequests.deletedAt),
      ),
    )
    .orderBy(desc(ticketRequests.createdAt), desc(ticketRequests.id))
    .limit(1);
  if (!had) return null;
  const known = await requestOf(tx, connectorId, item);
  if (known && known.id !== had.id) return null;
  const again = had.deliveryKey !== item.delivery_key;
  const [first] = await tx
    .select({ ticketId: ticketRequests.ticketId })
    .from(ticketRequests)
    .where(eq(ticketRequests.id, had.joinedTo!));
  const [t] = first?.ticketId
    ? await tx.select().from(tickets).where(eq(tickets.id, first.ticketId))
    : [];
  if (t?.status === 'done' && again) return null;
  const out = (result: CollectRunItem['result']): CollectRunItem => ({
    external_id: item.external_id,
    key: item.key,
    title: item.title,
    project_id: t?.projectId ?? null,
    result,
    ticket_id: t?.id ?? null,
    request_id: t ? null : had.id,
    missing_people: false,
  });
  const before = had.item as WaitingItem;
  const { found_by } = before;
  const now = JSON.parse(JSON.stringify({ ...item, ...(found_by ? { found_by } : {}) }));
  const changed =
    snapshotHash(before) !== snapshotHash(item) ||
    !isDeepStrictEqual(before.fields ?? [], item.fields ?? []);
  if (t?.status === 'done' || (!again && !changed)) return out('duplicate');
  const { recalled_at, ...same } = had.same ?? {};
  const row = await updateRow(tx, ctx, ticketRequests, had.id, {
    ...kept(connectorId, now),
    ...(again && recalled_at ? { same } : {}),
  } as never);
  await publishRequest(tx, ctx, row);
  if (t) {
    if (again && t.sourceRecalledAt) await publishTicket(tx, ctx, await clearRecall(tx, ctx, t));
    await handleSourceCommentsReplyTx(tx, ctx, t, item.snapshot);
  }
  return out(again ? 'reentered' : 'updated');
}

/** Never collected before: someone may have said the same (第 35 条). */
async function firstTime(tx: Tx, connectorId: string, externalId: string) {
  const [t] = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where(
      and(
        eq(tickets.connectorId, connectorId),
        eq(tickets.externalId, externalId),
        isNull(tickets.deletedAt),
      ),
    )
    .limit(1);
  return !t;
}

/** A report with a place: its ticket, and the hand-over no longer waits. */
async function take(
  tx: Tx,
  ctx: ActorCtx,
  connectorId: string,
  item: WaitingItem,
  to: Placed,
  gate?: SameGate,
): Promise<CollectRunItem | null> {
  let had = await requestOf(tx, connectorId, item);
  // moved away from where it was and looked for again: the ticket comes from there (第 37 条)
  if (dropped(had) || (had?.movedFromTicketId && !had.ticketId)) return null;
  // being compared with what others said: its ticket comes from there, with what the report says now
  if (had?.status === 'finding' && had.place?.project_id) {
    if (!isDeepStrictEqual(had.item, JSON.parse(JSON.stringify(item))))
      await publishRequest(
        tx,
        ctx,
        await updateRow(tx, ctx, ticketRequests, had.id, kept(connectorId, item) as never),
      );
    return null;
  }
  if (gate?.info && !had?.ticketId && (await firstTime(tx, connectorId, item.external_id))) {
    had = had
      ? await updateRow(tx, ctx, ticketRequests, had.id, kept(connectorId, item) as never)
      : await insertRow(tx, ctx, ticketRequests, { ...kept(connectorId, item), status: 'finding' });
    if (await compareFirst(tx, ctx, had, to.place, gate)) return resultOf(item, 'waiting', had.id);
  }
  const out = await intakeOne(tx, ctx, connectorId, item, to.place.project_id, to.rule);
  const made = out.result === 'created' || out.result === 'waiting_onboard';
  // a request already ticketed keeps what was said of its place (「不是这里」, how it was found)
  const place = had?.place?.project_id === out.project_id ? had.place : null;
  const done = {
    status: 'ticketed',
    reason: null,
    place: place ?? { ...to.place, project_id: out.project_id! },
    ticketId: out.ticket_id,
  };
  if (had && (made || had.status !== 'ticketed'))
    await publishRequest(
      tx,
      ctx,
      await updateRow(tx, ctx, ticketRequests, had.id, { item, ...done } as never),
    );
  else if (!had && made)
    await insertRow(tx, ctx, ticketRequests, { ...kept(connectorId, item), ...done });
  return out;
}

const resultOf = (
  item: IntakeItem,
  result: 'waiting' | 'no_rule',
  requestId: string | null,
): CollectRunItem => ({
  external_id: item.external_id,
  key: item.key,
  title: item.title,
  project_id: null,
  result,
  ticket_id: null,
  request_id: requestId,
  missing_people: false,
});

/**
 * The fields of tickets still worked on follow the platform (06 §4.8 item 12): no other project, no
 * running round interrupted. Answers the tickets on which a value became another (原单有更新).
 */
async function applySourceFields(
  tx: Tx,
  ctx: ActorCtx,
  watched: Plan['watched'],
  states: SourceState[],
  picked: TicketField[],
): Promise<CollectRunItem[]> {
  const said = new Map(states.map((s) => [s.external_id, s.fields]));
  const out: CollectRunItem[] = [];
  for (const w of watched) {
    const fields = said.get(w.externalId);
    if (!fields?.length) continue;
    // put with another ticket: kept with the report, the ticket has its own (06 §16.22 第 34 条)
    if (w.joinedId) {
      const [r] = await tx.select().from(ticketRequests).where(eq(ticketRequests.id, w.joinedId));
      const item = r?.item as WaitingItem | undefined;
      const now = keepValues(fields, picked);
      if (item && r!.status === 'joined' && !isDeepStrictEqual(item.fields ?? [], now))
        await updateRow(tx, ctx, ticketRequests, r!.id, {
          item: { ...item, fields: now },
        } as never);
      continue;
    }
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, w.id)).for('update');
    if (!t || t.status === 'done' || t.deletedAt) continue;
    const m = mergeValues(t.sourceFields, keepValues(fields, picked));
    if (!m.dirty) continue;
    const next = await updateRow(tx, ctx, tickets, t.id, {
      sourceFields: m.next,
      sourceFieldsAt: new Date(),
    } as never);
    await publishTicket(tx, ctx, next);
    if (m.changed)
      out.push({
        external_id: t.externalId!,
        key: t.externalKey ?? '',
        title: t.title,
        project_id: t.projectId,
        result: 'updated',
        ticket_id: t.id,
        request_id: null,
        missing_people: false,
      });
  }
  return out;
}

/** A report whose place nobody knows yet: one row a hand-over, judged by what the report says now. */
async function wait(
  tx: Tx,
  ctx: ActorCtx,
  connectorId: string,
  item: WaitingItem,
  reason: RequestReason,
): Promise<CollectRunItem | null> {
  // a ticket made for it already means nothing to do
  const [ticket] = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where(
      and(
        eq(tickets.connectorId, connectorId),
        eq(tickets.externalId, item.external_id),
        eq(tickets.deliveryKey, item.delivery_key),
      ),
    );
  if (ticket) return null;
  const had = await requestOf(tx, connectorId, item);
  // a report the rules take but name no place for: the AI looks for the code (第 32、33 条)
  const state =
    reason === 'not_found' ? { status: 'finding', reason: null } : { status: 'waiting', reason };
  if (!had) {
    const row = await insertRow(tx, ctx, ticketRequests, { ...kept(connectorId, item), ...state });
    if (state.status === 'finding') await queueFind(tx, ctx, row.id);
    await publishRequest(tx, ctx, row);
    return resultOf(item, 'waiting', row.id);
  }
  if (dropped(had)) return null;
  // looked for already, or being looked for, or a person was asked: only what the report says is renewed
  if (had.status !== 'waiting' || !WAITS_FOR_RULE.has(had.reason ?? '')) {
    if (had.status !== 'ticketed' && !isDeepStrictEqual(had.item, JSON.parse(JSON.stringify(item))))
      await publishRequest(
        tx,
        ctx,
        await updateRow(tx, ctx, ticketRequests, had.id, kept(connectorId, item) as never),
      );
    return null;
  }
  const same =
    had.reason === reason && isDeepStrictEqual(had.item, JSON.parse(JSON.stringify(item)));
  if (same) return null;
  const row = await updateRow(tx, ctx, ticketRequests, had.id, {
    ...kept(connectorId, item),
    ...state,
  } as never);
  if (state.status === 'finding') await queueFind(tx, ctx, row.id);
  await publishRequest(tx, ctx, row);
  return null;
}

/** why a report waits for its rules (or for itself), not for a place */
const WAITS_FOR_RULE = new Set<string>(['field_unmatched', 'skipped_transient']);

/** Everybody hears that a request changed; what it says is read by those who may (request-service.ts). */
export function publishRequest(tx: Tx, ctx: ActorCtx, r: Request) {
  return publish(tx, ctx, {
    entity: 'ticket_request',
    entityId: r.id,
    op: r.deletedAt ? 'tombstone' : 'upsert',
    rev: r.rev,
    row: { id: r.id, status: r.status },
  });
}

/** Active members bound to these external people, and who is missing (06 §4.4). */
export async function peopleOf(tx: Tx, connectorId: string, persons: ExternalPerson[]) {
  if (!persons.length) return { found: [] as string[], missing: [] as ExternalPerson[] };
  const rows = await tx
    .select({ userId: identities.userId, externalId: identities.externalId })
    .from(identities)
    .innerJoin(
      workspaceMembers,
      and(eq(workspaceMembers.userId, identities.userId), eq(workspaceMembers.status, 'active')),
    )
    .where(
      and(
        eq(identities.connectorId, connectorId),
        inArray(
          identities.externalId,
          persons.map((p) => p.external_id),
        ),
      ),
    );
  const by = new Map(rows.map((r) => [r.externalId, r.userId]));
  return {
    found: [
      ...new Set(persons.flatMap((p) => (by.has(p.external_id) ? [by.get(p.external_id)!] : []))),
    ],
    missing: persons.filter((p) => !by.has(p.external_id)),
  };
}

/** What was found out while its code was looked for, or was so on the ticket it replaces (第 33、37 条). */
export interface CollectedExtras extends TicketExtras {
  kind?: TicketKind;
  /** where the report itself says nothing the rules can map */
  priority?: string;
  envCode?: string;
  /** the replaced ticket's own, whatever the rules say */
  was?: { priority: string; reopenSeq: number; triggerId: string | null };
}

/** How often this report was put with somebody else's ticket: those were its turns too. */
const joinedBefore = (tx: Tx, connectorId: string, item: IntakeItem) =>
  tx.$count(
    ticketRequests,
    and(
      eq(ticketRequests.connectorId, connectorId),
      eq(ticketRequests.externalId, item.external_id),
      ne(ticketRequests.deliveryKey, item.delivery_key),
      eq(ticketRequests.status, 'joined'),
      isNull(ticketRequests.deletedAt),
    ),
  );

/** One report for one project: dedup, then a ticket (06 §4.2–§4.4). */
async function intakeOne(
  tx: Tx,
  ctx: ActorCtx,
  connectorId: string,
  item: IntakeItem,
  projectId: string,
  trigger: typeof triggers.$inferSelect | undefined,
  x: CollectedExtras = {},
): Promise<CollectRunItem> {
  const base = {
    external_id: item.external_id,
    key: item.key,
    title: item.title,
    project_id: projectId,
  };
  const earlier = await tx
    .select()
    .from(tickets)
    .where(
      and(
        eq(tickets.connectorId, connectorId),
        eq(tickets.externalId, item.external_id),
        isNull(tickets.deletedAt),
      ),
    )
    .orderBy(desc(tickets.createdAt));
  // the custom fields it has now (06 §4.8 item 12); a closed ticket keeps what it had
  const fieldsOf = (t: typeof tickets.$inferSelect) => {
    const m = mergeValues(t.sourceFields, item.fields ?? []);
    const write = m.dirty && t.status !== 'done';
    return {
      patch: write ? { sourceFields: m.next, sourceFieldsAt: new Date() } : {},
      write,
      changed: write && m.changed,
    };
  };
  const same = earlier.find((t) => t.deliveryKey === item.delivery_key);
  if (same) {
    const f = fieldsOf(same);
    if (same.snapshotHash === snapshotHash(item) && !f.changed) {
      if (f.write)
        await publishTicket(tx, ctx, await updateRow(tx, ctx, tickets, same.id, f.patch as never));
      return {
        ...base,
        project_id: same.projectId,
        result: 'duplicate',
        ticket_id: same.id,
        request_id: null,
        missing_people: false,
      };
    }
    // 原单有更新: the running round is not interrupted, the next one reads the new report
    const t = await updateRow(tx, ctx, tickets, same.id, {
      sourceSnapshot: item.snapshot,
      snapshotHash: snapshotHash(item),
      title: item.title.slice(0, 120),
      body: item.snapshot.body,
      ...f.patch,
    } as never);
    await handleSourceCommentsReplyTx(tx, ctx, t, item.snapshot);
    await publishTicket(tx, ctx, t);
    return {
      ...base,
      project_id: t.projectId,
      result: 'updated',
      ticket_id: t.id,
      request_id: null,
      missing_people: false,
    };
  }
  const open = earlier.find((t) => t.status !== 'done');
  if (open) {
    // handed over again while still being worked on: the same ticket goes on, nobody is notified
    // again, and a warning that it had been withdrawn no longer holds
    const t = await updateRow(tx, ctx, tickets, (await clearRecall(tx, ctx, open)).id, {
      deliveryKey: item.delivery_key,
      sourceSnapshot: item.snapshot,
      snapshotHash: snapshotHash(item),
      ...fieldsOf(open).patch,
    } as never);
    await handleSourceCommentsReplyTx(tx, ctx, t, item.snapshot);
    await publishTicket(tx, ctx, t);
    return {
      ...base,
      project_id: t.projectId,
      result: 'reentered',
      ticket_id: t.id,
      request_id: null,
      missing_people: false,
    };
  }
  const pm = mappingOf<PriorityMapping>(trigger?.priorityMapping, DEFAULT_PRIORITY_MAPPING);
  const em = mappingOf<EnvFieldMapping>(trigger?.envFieldMapping, DEFAULT_ENV_MAPPING);
  const fixers = await peopleOf(tx, connectorId, item.fixers);
  const testers = await peopleOf(tx, connectorId, item.testers);
  const { was, priority, envCode, ...extras } = x;
  const { ticket, waiting } = await createCollectedTicket(tx, ctx, {
    ...extras,
    projectId,
    connectorId,
    triggerId: was ? was.triggerId : (trigger?.id ?? null),
    reopenSeq: was?.reopenSeq ?? earlier.length + (await joinedBefore(tx, connectorId, item)),
    item,
    priority:
      was?.priority ??
      ((item.priority_raw && pm.values[item.priority_raw]) || priority || pm.default),
    envCode: (item.env_raw && em.values[item.env_raw]) || envCode || em.default,
    assignees: fixers.found,
    reporterId: testers.found[0] ?? null,
  });
  // whoever we could not find, or nobody at all, waits for a person (06 §4.4)
  const missing: (ExternalPerson | null)[] =
    fixers.found.length || fixers.missing.length ? fixers.missing : [null];
  for (const p of missing)
    await insertRow(tx, ctx, identityIssues, {
      projectId,
      ticketId: ticket.id,
      connectorId,
      externalId: p?.external_id ?? null,
      externalDisplay: p?.display ?? null,
    });
  return {
    ...base,
    result: waiting ? 'waiting_onboard' : 'created',
    ticket_id: ticket.id,
    request_id: null,
    missing_people: missing.length > 0,
  };
}

function publishTicket(tx: Tx, ctx: ActorCtx, t: typeof tickets.$inferSelect) {
  return publish(tx, ctx, {
    entity: 'ticket',
    entityId: t.id,
    op: 'upsert',
    rev: t.rev,
    projectId: t.projectId,
    row: ticketSummary(t),
  });
}

// ---------- people (成员与身份) ----------

const identityRow = (i: typeof identities.$inferSelect): IdentityRow => ({
  id: i.id,
  user_id: i.userId,
  connector_id: i.connectorId,
  external_id: i.externalId,
  external_display: i.externalDisplay,
});

export function listIdentities(db: Db, userId: string, ws: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:members:view');
    const rows = await tx.select().from(identities).orderBy(asc(identities.createdAt));
    return { items: rows.map(identityRow), next_cursor: null, has_more: false };
  });
}

const activePerson = async (tx: Tx, userId: string) => {
  const [m] = await tx
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.status, 'active')));
  if (!m) throw new ApiFailure(404, 'member.not_found');
};

/** Whether the external person may be bound to the member; the binding, when it is there already. */
export async function bindable(
  tx: Tx,
  req: Omit<BindIdentityRequest, 'external_display'>,
): Promise<typeof identities.$inferSelect | undefined> {
  await activePerson(tx, req.user_id);
  const [c] = await tx
    .select()
    .from(connectors)
    .where(and(eq(connectors.id, req.connector_id), isNull(connectors.deletedAt)));
  if (!c || c.scope !== 'workspace') throw new ApiFailure(404, 'connector.not_found');
  const [taken] = await tx
    .select()
    .from(identities)
    .where(
      and(eq(identities.connectorId, req.connector_id), eq(identities.externalId, req.external_id)),
    );
  if (taken && taken.userId !== req.user_id)
    throw new ApiFailure(409, 'identity.taken', { user_id: taken.userId });
  return taken;
}

/**
 * Binds an external person to a member (06 §4.4 way out ①). Every open issue about that person is
 * settled with it: the member becomes a fixer of those tickets and gets 「接到新单」.
 */
export async function bindIdentity(tx: Tx, ctx: ActorCtx, req: BindIdentityRequest) {
  const taken = await bindable(tx, req);
  const row =
    taken ??
    (await insertRow(tx, ctx, identities, {
      userId: req.user_id,
      connectorId: req.connector_id,
      externalId: req.external_id,
      externalDisplay: req.external_display,
    }));
  const open = await tx
    .select()
    .from(identityIssues)
    .where(
      and(
        eq(identityIssues.connectorId, req.connector_id),
        eq(identityIssues.externalId, req.external_id),
        eq(identityIssues.status, 'open'),
      ),
    );
  for (const issue of open) await settle(tx, ctx, issue, req.user_id, 'auto', 'identity');
  return identityRow(row);
}

/** Unbinding takes effect at once; the event keeps what it was (06 §2.11: identities have no deleted_at). */
export async function unbindIdentity(tx: Tx, ctx: ActorCtx, id: string) {
  const [row] = await tx.delete(identities).where(eq(identities.id, id)).returning();
  if (!row) throw new ApiFailure(404, 'identity.not_found');
  await recordEvent(tx, ctx, {
    action: 'bind_change',
    entityType: 'identities',
    entityId: row.id,
    display: row.externalDisplay,
    before: identityRow(row) as unknown as Record<string, unknown>,
    after: null,
  });
}

/** One binding as the settings page shows it. */
export function readIdentity(db: Db, userId: string, ws: string, id: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    const [row] = await tx.select().from(identities).where(eq(identities.id, id));
    if (!row) throw new ApiFailure(404, 'identity.not_found');
    return identityRow(row);
  });
}

/** The fixer is added (unless already there), told, and the issue closed. */
async function settle(
  tx: Tx,
  ctx: ActorCtx,
  issue: typeof identityIssues.$inferSelect,
  userId: string,
  source: 'auto' | 'temp_override',
  resolution: 'identity' | 'temp_override',
) {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, issue.ticketId));
  const [added] = await tx
    .insert(ticketAssignees)
    .values({
      workspaceId: ctx.workspaceId,
      projectId: issue.projectId,
      ticketId: issue.ticketId,
      userId,
      source,
    })
    .onConflictDoNothing()
    .returning({ id: ticketAssignees.id });
  // the event names the row written, so the leak probe on ticket_assignees finds it (06 §2.1)
  if (added)
    await recordEvent(tx, ctx, {
      action: 'bind_change',
      entityType: 'ticket_assignees',
      entityId: added.id,
      projectId: issue.projectId,
      after: { ticket_id: issue.ticketId, user_id: userId, source },
    });
  await notifyNewTicket(tx, ctx, t!, userId);
  await updateRow(tx, ctx, identityIssues, issue.id, {
    status: 'resolved',
    resolution,
    resolvedBy: ctx.actorUserId,
  } as never);
  // 若该单第 1 轮在 waiting_owner 排队，补上修复人后马上开修（06 §16.18.9）
  const started = await startWaitingOwnerRound(tx, ctx, issue.ticketId);
  if (!started) await publishTicket(tx, ctx, t!);
}

async function issueRows(
  tx: Tx,
  where = eq(identityIssues.status, 'open'),
): Promise<IdentityIssueRow[]> {
  const rows = await tx
    .select({ i: identityIssues, t: tickets })
    .from(identityIssues)
    .innerJoin(tickets, eq(tickets.id, identityIssues.ticketId))
    .where(and(where, isNull(identityIssues.deletedAt)))
    .orderBy(desc(identityIssues.createdAt));
  return rows.map(({ i, t }) => ({
    id: i.id,
    project_id: i.projectId,
    ticket_id: i.ticketId,
    ticket_no: t.externalKey ?? ticketNo(t.seqNo),
    ticket_title: t.title,
    connector_id: i.connectorId,
    external_id: i.externalId,
    external_display: i.externalDisplay,
    status: i.status as IdentityIssueRow['status'],
    resolution: i.resolution as IdentityIssueRow['resolution'],
    created_at: i.createdAt.toISOString(),
    rev: i.rev,
  }));
}

export function listIdentityIssues(db: Db, userId: string, ws: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:tickets:view');
    return { items: await issueRows(tx), next_cursor: null, has_more: false };
  });
}

export function readIdentityIssue(db: Db, userId: string, ws: string, id: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    const [row] = await issueRows(tx, eq(identityIssues.id, id));
    if (!row) throw new ApiFailure(404, 'identity_issue.not_found');
    return row;
  });
}

type Issue = typeof identityIssues.$inferSelect;
/** Each way out of an identity issue has its own permission; `req` null: any of them will do. */
export async function issueSettleable(
  tx: Tx,
  userId: string,
  issue: Issue,
  req: ResolveIdentityIssueRequest | null,
) {
  if (issue.deletedAt) throw new ApiFailure(404, 'identity_issue.not_found');
  if (issue.status !== 'open') throw new ApiFailure(409, 'identity_issue.closed');
  if (!req) return;
  const key = {
    bind: 'core:members:manage',
    temp_override: 'core:tickets:assign',
    cancel: 'core:tickets:cancel',
  }[req.action];
  // giving this ticket somebody counts inside the project; the other two are the workspace's
  const at = req.action === 'temp_override' ? issue.projectId : undefined;
  if (!grants(await permissionsOf(tx, userId, at), key))
    throw new ApiFailure(403, 'auth.forbidden', { permission: key });
  if (req.action === 'temp_override') await activePerson(tx, req.user_id);
  if (req.action !== 'bind') return;
  if (!issue.externalId) throw new ApiFailure(409, 'identity_issue.nobody_to_bind');
  await bindable(tx, {
    user_id: req.user_id,
    connector_id: issue.connectorId,
    external_id: issue.externalId,
  });
}

/** The three ways out of an identity issue (06 §4.4). */
export async function resolveIdentityIssue(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  issue: Issue,
  req: ResolveIdentityIssueRequest,
) {
  if (req.action === 'bind')
    await bindIdentity(tx, ctx, {
      user_id: req.user_id,
      connector_id: issue.connectorId,
      external_id: issue.externalId!,
      external_display: issue.externalDisplay ?? issue.externalId!,
    });
  else if (req.action === 'temp_override')
    await settle(tx, ctx, issue, req.user_id, 'temp_override', 'temp_override');
  else {
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, issue.ticketId));
    if (t!.status !== 'done')
      await cancelTicket(tx, ctx, t!, {
        said: { by: userId, reason: masked(req.reason?.trim() ?? '') || null },
      });
    // every open issue of the ticket goes with it
    const all = await tx
      .select()
      .from(identityIssues)
      .where(and(eq(identityIssues.ticketId, issue.ticketId), eq(identityIssues.status, 'open')));
    for (const i of all)
      await updateRow(tx, ctx, identityIssues, i.id, {
        status: 'cancelled',
        resolution: 'cancelled',
        resolvedBy: userId,
      } as never);
  }
}
