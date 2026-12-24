// Intake (docs/06 §4): triggers, collection, dedup, finding people, unmatched reports.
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
//     its project here (source-fields.ts). One no rule takes waits in 需处理 or, if the connector says so,
//     is left out; a rule saved later takes the waiting ones it fits.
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
  type ResolveUnmatchedRequest,
  type PreviewTriggerRequest,
  SOURCE_FIELD_LIMITS,
  type SaveTriggerRequest,
  type SourceState,
  type TicketField,
  type TicketSourceConnector,
  type TriggerPreview,
  type TriggerRow,
  type UnmatchedItemRow,
  type DeleteConfigQuery,
  type DeleteResult,
  isTicketSource,
  withSchemaDefaults,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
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
  collectUnmatchedItems,
  connectors,
  identities,
  identityIssues,
  projects,
  ticketAssignees,
  tickets,
  triggers,
  workItems,
  workspaceMembers,
} from '../db/schema/index.ts';
import { insertRow, recordEvent, softDelete, updateRow } from '../db/write.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, membersWith, permissionsOf } from './iam-service.ts';
import { notify } from './notify-service.ts';
import { handleSourceCommentsReplyTx } from './info-request-service.ts';
import { deleteEventOf } from './oplog-service.ts';
import { ticketSourceOf } from './plugins.ts';
import { checkedConditions, lockConnector, markMissing } from './source-field-service.ts';
import { keepValues, mergeValues, rulesTaking, uncovered, withTexts } from './source-fields.ts';
import { openConnector, type SourceSettings } from './source-service.ts';
import { applySourceStates, clearRecall, watchedTickets } from './source-recall-service.ts';
import {
  cancelTicket,
  createCollectedTicket,
  notifyNewTicket,
  snapshotHash,
  startWaitingOwnerRound,
  startWaitingRounds,
  ticketNo,
  ticketSummary,
} from './ticket-service.ts';
import { connectorsIn } from './workspace-connectors.ts';

export const INTAKE_COLLECT = 'intake_collect';
const singletonOf = (connectorId: string) => `collect:${connectorId}`;
/** reports one pull handles at most; the rest come with the next pull */
const PULL_LIMIT = 200;
/** reports one states() call asks about at most */
const STATES_CHUNK = 50;
const PREVIEW_LIMIT = 5;
/** waiting reports a saved rule is tried on at most, the newest first (06 §4.8 item 9) */
const REPLAY_LIMIT = 200;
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
function checkedCondition(plugin: TicketSourceConnector, raw: Record<string, unknown>) {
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

/**
 * One project's trigger on this connector, created or changed (06 §4.1). A new trigger only takes
 * reports that enter the target state from now on. Collection is queued at once, and the reports
 * waiting because no rule took their fields are tried again.
 */
export async function saveTrigger(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  connectorId: string,
  req: SaveTriggerRequest,
) {
  const got = await inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, 'core:projects:manage');
    const { plugin } = await sourceConnector(tx, s, connectorId);
    const connector = await lockConnector(tx, connectorId);
    if (connector.status !== 'enabled') throw new ApiFailure(409, 'connector.disabled');
    const [project] = await tx
      .select()
      .from(projects)
      .where(and(eq(projects.id, req.project_id), isNull(projects.deletedAt)));
    if (!project) throw new ApiFailure(404, 'project.not_found');
    const values = {
      mode: req.mode ?? 'poll',
      pollIntervalSec: req.poll_interval_sec ?? TRIGGER_DEFAULTS.poll_interval_sec,
      retryCount: req.retry_count ?? TRIGGER_DEFAULTS.retry_count,
      staleAfterSec: req.stale_after_sec ?? TRIGGER_DEFAULTS.stale_after_sec,
      condition: checkedCondition(plugin, req.condition),
      priorityMapping: req.priority_mapping ?? DEFAULT_PRIORITY_MAPPING,
      envFieldMapping: req.env_field_mapping ?? DEFAULT_ENV_MAPPING,
      ...(req.field_conditions
        ? { fieldConditions: checkedConditions(req.field_conditions, connector.ticketFields) }
        : {}),
    };
    const [existing] = await tx
      .select()
      .from(triggers)
      .where(
        and(
          eq(triggers.projectId, project.id),
          eq(triggers.connectorId, connectorId),
          isNull(triggers.deletedAt),
        ),
      );
    const row = existing
      ? await updateRow(tx, ctx, triggers, existing.id, values as never, {
          expectedRev: req.rev,
        })
      : await insertRow(tx, ctx, triggers, { projectId: project.id, connectorId, ...values });
    await enqueueWork(tx, ctx, {
      kind: INTAKE_COLLECT,
      singletonKey: singletonOf(connectorId),
      payload: { connector_id: connectorId },
    });
    await replayUnmatched(tx, ctx, connector);
    return { row, plugin, picked: connector.ticketFields };
  });
  return triggerRow(got.row, got.plugin, got.picked);
}

/** Soft delete (06 §2.11); a restore collects from then on, never the reports it missed. */
export function deleteTrigger(
  db: Db,
  userId: string,
  ws: string,
  triggerId: string,
  q: DeleteConfigQuery = {},
): Promise<DeleteResult> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, 'core:projects:manage');
    await softDelete(tx, ctx, triggers, triggerId, { reason: q.reason?.trim() || null });
    return { ok: true as const, event_id: await deleteEventOf(tx, triggerId) };
  });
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
const rulesOf = (tx: Tx, connectorId: string) =>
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
    projectId: 'preview',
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
function byRule<R extends { id: string; projectId: string; fieldConditions: FieldCondition[] }>(
  items: IntakeItem[],
  rules: R[],
  draft: R,
  picked: TicketField[],
) {
  const taken: IntakeItem[] = [];
  const by = new Map<string, TriggerPreview['unmatched'][number]>();
  for (const item of items) {
    const hit = rules.filter((t) => item.matched.includes(t.id));
    if (!hit.length) continue;
    const takers = rulesTaking(hit, item, picked);
    if (takers.includes(draft)) taken.push(item);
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

/** 立即采集 / 立即重试: the queued collection becomes due now. */
export function collectNow(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  connectorId: string,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, 'core:connectors:manage');
    await sourceConnector(tx, s, connectorId);
    const moved = await tx
      .update(workItems)
      .set({ runAfter: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(eq(workItems.singletonKey, singletonOf(connectorId)), eq(workItems.status, 'queued')),
      )
      .returning({ id: workItems.id });
    if (!moved.length)
      await enqueueWork(tx, ctx, {
        kind: INTAKE_COLLECT,
        singletonKey: singletonOf(connectorId),
        payload: { connector_id: connectorId },
      });
    return { ok: true };
  });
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
    const items: RecentIntake[] = r.rows.map((x) => ({
      ...x.item,
      connector_id: x.connector_id,
      at: new Date(x.at).toISOString(),
    }));
    return { items, next_cursor: null, has_more: false };
  });
}

/**
 * A report as kept in the unmatched list: with the platform conditions that found it, so that a rule
 * saved later can be tried on it. A rule finds it when its platform condition is one of these.
 */
type WaitingItem = IntakeItem & { found_by?: unknown[] };
const foundBy = <R extends { condition: unknown }>(item: WaitingItem, rules: R[]) =>
  rules.filter((t) => item.found_by?.some((c) => isDeepStrictEqual(c, t.condition)));

type Rule = typeof triggers.$inferSelect;
const unmatchedRow = (
  u: typeof collectUnmatchedItems.$inferSelect,
  /** the connector's rules and picked fields, for a report whose fields no rule takes */
  of?: { rules: Rule[]; picked: TicketField[] },
): UnmatchedItemRow => {
  const item = u.item as WaitingItem;
  return {
    id: u.id,
    connector_id: u.connectorId,
    external_id: u.externalId,
    key: item.key,
    title: item.title,
    url: item.url,
    status: u.status as UnmatchedItemRow['status'],
    candidate_project_ids: u.candidateProjectIds,
    uncovered:
      of && u.status === 'field_unmatched'
        ? uncovered(foundBy(item, of.rules), item, of.picked)
        : [],
    ticket_id: u.ticketId,
    created_at: u.createdAt.toISOString(),
    rev: u.rev,
  };
};

export function listUnmatched(db: Db, userId: string, ws: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:tickets:view');
    const rows = await tx
      .select()
      .from(collectUnmatchedItems)
      .where(
        and(
          inArray(collectUnmatchedItems.status, [
            'unassigned',
            'multi_matched',
            'field_unmatched',
            'skipped_transient',
          ]),
          isNull(collectUnmatchedItems.deletedAt),
        ),
      )
      .orderBy(desc(collectUnmatchedItems.createdAt));
    const of = new Map<string, { rules: Rule[]; picked: TicketField[] }>();
    const waiting = rows.filter((u) => u.status === 'field_unmatched').map((u) => u.connectorId);
    if (waiting.length)
      await withAllProjects(tx, async () => {
        for (const c of await tx.select().from(connectors).where(inArray(connectors.id, waiting)))
          of.set(c.id, { rules: await rulesOf(tx, c.id), picked: c.ticketFields });
      });
    return {
      items: rows.map((u) => unmatchedRow(u, of.get(u.connectorId))),
      next_cursor: null,
      has_more: false,
    };
  });
}

/**
 * 去指定项目 (06 §4.5): the ticket is created in that project, as collection would have; or archived.
 * 以后都收进这个项目 (`remember`, 06 §4.8 item 8): the value joins that project's condition too.
 */
export function resolveUnmatched(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: ResolveUnmatchedRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, 'core:tickets:create');
    const [at] = await tx
      .select({ connectorId: collectUnmatchedItems.connectorId })
      .from(collectUnmatchedItems)
      .where(eq(collectUnmatchedItems.id, id));
    if (!at) throw new ApiFailure(404, 'intake.unmatched_not_found');
    // the connector first, then its reports, as a pull and a saved rule do
    const [connector] = await tx
      .select()
      .from(connectors)
      .where(eq(connectors.id, at.connectorId))
      .for('no key update');
    const [u] = await tx
      .select()
      .from(collectUnmatchedItems)
      .where(eq(collectUnmatchedItems.id, id))
      .for('update');
    if (!u || u.deletedAt) throw new ApiFailure(404, 'intake.unmatched_not_found');
    if (u.status === 'resolved' || u.status === 'archived')
      throw new ApiFailure(409, 'intake.unmatched_closed');
    if (req.action === 'archive') {
      const row = await updateRow(tx, ctx, collectUnmatchedItems, u.id, {
        status: 'archived',
        resolvedBy: userId,
      } as never);
      return unmatchedRow(row);
    }
    const [trigger] = await tx
      .select()
      .from(triggers)
      .where(
        and(
          eq(triggers.projectId, req.project_id),
          eq(triggers.connectorId, u.connectorId),
          isNull(triggers.deletedAt),
        ),
      );
    if (req.remember)
      await rememberValue(
        tx,
        ctx,
        trigger,
        connector!.ticketFields,
        u.item as IntakeItem,
        req.remember,
      );
    const out = await intakeOne(
      tx,
      ctx,
      u.connectorId,
      u.item as IntakeItem,
      req.project_id,
      trigger,
    );
    if (out.ticket_id) await startWaitingOwnerRound(tx, ctx, out.ticket_id);
    const row = await updateRow(tx, ctx, collectUnmatchedItems, u.id, {
      status: 'resolved',
      ticketId: out.ticket_id,
      resolvedBy: userId,
    } as never);
    if (req.remember) await replayUnmatched(tx, ctx, connector!);
    return unmatchedRow(row);
  });
}

/** Adds a value this report has to the rule's own condition on that field; a rule without one says no. */
async function rememberValue(
  tx: Tx,
  ctx: ActorCtx,
  rule: Rule | undefined,
  picked: TicketField[],
  item: IntakeItem,
  v: { key: string; id: string },
) {
  await need(tx, ctx.actorUserId!, 'core:projects:manage');
  const field = item.fields?.find((f) => f.key === v.key);
  const value = v.id
    ? field?.values.find((x) => x.id === v.id)
    : field && !field.values.length && { id: '', text: '' };
  if (!value || !rule?.fieldConditions.some((c) => c.key === v.key))
    throw new ApiFailure(400, 'trigger.field_unknown', { key: v.key });
  await updateRow(tx, ctx, triggers, rule.id, {
    fieldConditions: checkedConditions(
      rule.fieldConditions.map((c) =>
        c.key === v.key ? { ...c, values: [...c.values, { id: value.id, text: value.text }] } : c,
      ),
      picked,
    ),
  } as never);
}

/**
 * The connector's reports no rule took, tried on its rules as they are now, in the transaction that
 * changed one (06 §4.8 item 9): taken when one project is left, for a person to choose when several are.
 */
async function replayUnmatched(
  tx: Tx,
  ctx: ActorCtx,
  connector: Pick<typeof connectors.$inferSelect, 'id' | 'ticketFields'>,
) {
  await withAllProjects(tx, async () => {
    const rows = await tx
      .select()
      .from(collectUnmatchedItems)
      .where(
        and(
          eq(collectUnmatchedItems.connectorId, connector.id),
          eq(collectUnmatchedItems.status, 'field_unmatched'),
          isNull(collectUnmatchedItems.deletedAt),
        ),
      )
      .orderBy(desc(collectUnmatchedItems.createdAt))
      .limit(REPLAY_LIMIT)
      .for('update');
    if (!rows.length) return;
    const rules = await rulesOf(tx, connector.id);
    for (const u of rows) {
      const item = u.item as WaitingItem;
      const taking = rulesTaking(foundBy(item, rules), item, connector.ticketFields);
      const projectIds = [...new Set(taking.map((t) => t.projectId))];
      if (!projectIds.length) continue;
      if (projectIds.length > 1) {
        await updateRow(tx, ctx, collectUnmatchedItems, u.id, {
          status: 'multi_matched',
          candidateProjectIds: projectIds,
        } as never);
        continue;
      }
      const out = await intakeOne(tx, ctx, connector.id, item, projectIds[0]!, taking[0]!);
      if (out.ticket_id) await startWaitingOwnerRound(tx, ctx, out.ticket_id);
      await updateRow(tx, ctx, collectUnmatchedItems, u.id, {
        status: 'resolved',
        ticketId: out.ticket_id,
        resolvedBy: ctx.actorUserId,
      } as never);
    }
  });
}

// ---------- cc-sys: collection ----------

export async function runCollections(db: Db, s: SourceSettings, owner: string) {
  const leases = await claimWork(db, {
    kinds: [INTAKE_COLLECT],
    limit: 5,
    owner,
    leaseSeconds: LEASE_SECONDS,
  });
  for (const lease of leases) await collectOne(db, s, lease);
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
  watched: { id: string; externalId: string | null }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The connector's next pull, at the shortest poll interval of its triggers. */
function enqueueNext(
  tx: Tx,
  ctx: ActorCtx,
  connectorId: string,
  ts: { pollIntervalSec: number }[],
) {
  const interval = Math.min(...ts.map((t) => t.pollIntervalSec));
  return enqueueWork(tx, ctx, {
    kind: INTAKE_COLLECT,
    singletonKey: singletonOf(connectorId),
    payload: { connector_id: connectorId },
    runAfter: new Date(Date.now() + interval * 1000),
  });
}

async function collectOne(db: Db, s: SourceSettings, lease: Lease) {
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
      watched: plugin.states
        ? (await watchedTickets(tx, connectorId)).map((t) => ({
            id: t.id,
            externalId: t.externalId,
          }))
        : [],
    };
  });
  if (!plan) return;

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
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const results: CollectRunItem[] = [];
    if (!error) {
      const [c] = await tx
        .select()
        .from(connectors)
        .where(eq(connectors.id, plan.connectorId))
        .for('no key update');
      const picked = plan.fields
        ? await markMissing(tx, ctx, c!, plan.fields, missing)
        : c!.ticketFields;
      // the rules asked with, their field conditions as they are now: one saved or taken away while
      // the platform was answering already counts
      const now = new Map((await rulesOf(tx, plan.connectorId)).map((t) => [t.id, t]));
      const rules = plan.triggers.flatMap((t) => {
        const cur = now.get(t.id);
        return cur ? [{ ...cur, condition: t.condition }] : [];
      });
      const at = {
        connectorId: plan.connectorId,
        rules,
        picked,
        skip: c!.fieldUnmatched === 'skip',
      };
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
    await enqueueNext(tx, ctx, plan.connectorId, plan.triggers);
    await publish(tx, ctx, {
      entity: 'collect_run',
      entityId: plan.runId,
      op: 'upsert',
      rev: 0,
      row: { connector_id: plan.connectorId, ok: !error, created: results.length },
    });
  });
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
}

/**
 * Which project takes a report (06 §4.5, §4.8 item 6): of the rules whose platform condition found it,
 * those its fields fit. Anything but exactly one project goes to the unmatched list.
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
  const taking = rulesTaking(hit, item, at.picked);
  const projectIds = [...new Set(taking.map((t) => t.projectId))];
  // a report already collected stays where it is, whatever its fields say now (06 §4.8 item 12)
  if (hit.some((t) => t.fieldConditions.length)) {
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
    if (known) return take(tx, ctx, at.connectorId, item, known.projectId, undefined);
  }
  if (!projectIds.length && at.skip) return resultOf(item, 'no_rule');
  if (!item.still_in_target || projectIds.length !== 1) {
    const found: WaitingItem = { ...item, found_by: hit.map((t) => t.condition) };
    return unmatched(
      tx,
      ctx,
      at.connectorId,
      found,
      !item.still_in_target
        ? 'skipped_transient'
        : projectIds.length
          ? 'multi_matched'
          : 'field_unmatched',
      projectIds.length ? projectIds : [...new Set(hit.map((t) => t.projectId))],
    );
  }
  return take(tx, ctx, at.connectorId, item, projectIds[0]!, taking[0]!);
}

/** A report with a project; the same hand-over no longer waits for a person because of its fields. */
async function take(
  tx: Tx,
  ctx: ActorCtx,
  connectorId: string,
  item: IntakeItem,
  projectId: string,
  rule: Rule | undefined,
) {
  const out = await intakeOne(tx, ctx, connectorId, item, projectId, rule);
  const old = await waitingRow(tx, connectorId, item);
  if (old)
    await updateRow(tx, ctx, collectUnmatchedItems, old.id, {
      status: 'resolved',
      ticketId: out.ticket_id,
    } as never);
  return out;
}

async function waitingRow(tx: Tx, connectorId: string, item: IntakeItem) {
  const [row] = await tx
    .select()
    .from(collectUnmatchedItems)
    .where(
      and(
        eq(collectUnmatchedItems.connectorId, connectorId),
        eq(collectUnmatchedItems.externalId, item.external_id),
        eq(collectUnmatchedItems.deliveryKey, item.delivery_key),
        eq(collectUnmatchedItems.status, 'field_unmatched'),
        isNull(collectUnmatchedItems.deletedAt),
      ),
    );
  return row;
}

const resultOf = (item: IntakeItem, result: 'unmatched' | 'no_rule'): CollectRunItem => ({
  external_id: item.external_id,
  key: item.key,
  title: item.title,
  project_id: null,
  result,
  ticket_id: null,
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
    const fields = said.get(w.externalId!);
    if (!fields?.length) continue;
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
        missing_people: false,
      });
  }
  return out;
}

async function unmatched(
  tx: Tx,
  ctx: ActorCtx,
  connectorId: string,
  item: WaitingItem,
  status: 'unassigned' | 'multi_matched' | 'field_unmatched' | 'skipped_transient',
  projectIds: string[],
): Promise<CollectRunItem | null> {
  // the same hand-over twice is one row; a ticket made for it already means nothing to do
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
  const inserted = await tx
    .insert(collectUnmatchedItems)
    .values({
      workspaceId: ctx.workspaceId,
      connectorId,
      externalId: item.external_id,
      deliveryKey: item.delivery_key,
      status,
      candidateProjectIds: projectIds,
      item,
    })
    .onConflictDoNothing()
    .returning();
  const row = inserted[0];
  if (!row) {
    // one still waiting is judged by what the report says now
    const old = await waitingRow(tx, connectorId, item);
    if (old && !isDeepStrictEqual(old.item, JSON.parse(JSON.stringify(item))))
      await updateRow(tx, ctx, collectUnmatchedItems, old.id, {
        item,
        status,
        candidateProjectIds: projectIds,
      } as never);
    return null;
  }
  await recordEvent(tx, ctx, {
    action: 'create',
    entityType: 'collect_unmatched_items',
    entityId: row.id,
    display: item.key,
    after: { status, external_id: item.external_id, key: item.key },
  });
  return resultOf(item, 'unmatched');
}

/** Active members bound to these external people, and who is missing (06 §4.4). */
async function peopleOf(tx: Tx, connectorId: string, persons: ExternalPerson[]) {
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

/** One report for one project: dedup, then a ticket (06 §4.2–§4.4). */
async function intakeOne(
  tx: Tx,
  ctx: ActorCtx,
  connectorId: string,
  item: IntakeItem,
  projectId: string,
  trigger: typeof triggers.$inferSelect | undefined,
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
      missing_people: false,
    };
  }
  const pm = mappingOf<PriorityMapping>(trigger?.priorityMapping, DEFAULT_PRIORITY_MAPPING);
  const em = mappingOf<EnvFieldMapping>(trigger?.envFieldMapping, DEFAULT_ENV_MAPPING);
  const fixers = await peopleOf(tx, connectorId, item.fixers);
  const testers = await peopleOf(tx, connectorId, item.testers);
  const { ticket, waiting } = await createCollectedTicket(tx, ctx, {
    projectId,
    connectorId,
    triggerId: trigger?.id ?? null,
    reopenSeq: earlier.length,
    item,
    priority: (item.priority_raw && pm.values[item.priority_raw]) || pm.default,
    envCode: (item.env_raw && em.values[item.env_raw]) || em.default,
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

/**
 * Binds an external person to a member (06 §4.4 way out ①). Every open issue about that person is
 * settled with it: the member becomes a fixer of those tickets and gets 「接到新单」.
 */
async function bind(tx: Tx, ctx: ActorCtx, req: BindIdentityRequest) {
  const [member] = await tx
    .select()
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.userId, req.user_id), eq(workspaceMembers.status, 'active')));
  if (!member) throw new ApiFailure(404, 'member.not_found');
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

export function bindIdentity(db: Db, userId: string, ws: string, req: BindIdentityRequest) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, 'core:members:manage');
    return bind(tx, ctx, req);
  });
}

/** Unbinding takes effect at once; the event keeps what it was (06 §2.11: identities have no deleted_at). */
export function unbindIdentity(db: Db, userId: string, ws: string, id: string) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, 'core:members:manage');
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
    return { ok: true };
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

/** The three ways out of an identity issue (06 §4.4). */
export function resolveIdentityIssue(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: ResolveIdentityIssueRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const [issue] = await tx
      .select()
      .from(identityIssues)
      .where(eq(identityIssues.id, id))
      .for('update');
    if (!issue || issue.deletedAt) throw new ApiFailure(404, 'identity_issue.not_found');
    if (issue.status !== 'open') throw new ApiFailure(409, 'identity_issue.closed');
    if (req.action === 'bind') {
      await need(tx, userId, 'core:members:manage');
      if (!issue.externalId) throw new ApiFailure(409, 'identity_issue.nobody_to_bind');
      await bind(tx, ctx, {
        user_id: req.user_id,
        connector_id: issue.connectorId,
        external_id: issue.externalId,
        external_display: issue.externalDisplay ?? issue.externalId,
      });
    } else if (req.action === 'temp_override') {
      if (!grants(await permissionsOf(tx, userId, issue.projectId), 'core:tickets:assign'))
        throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:tickets:assign' });
      const [member] = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(eq(workspaceMembers.userId, req.user_id), eq(workspaceMembers.status, 'active')),
        );
      if (!member) throw new ApiFailure(404, 'member.not_found');
      await settle(tx, ctx, issue, req.user_id, 'temp_override', 'temp_override');
    } else {
      await need(tx, userId, 'core:tickets:cancel');
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, issue.ticketId));
      if (t!.status !== 'done') await cancelTicket(tx, ctx, t!);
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
    return (await issueRows(tx, eq(identityIssues.id, id)))[0]!;
  });
}
