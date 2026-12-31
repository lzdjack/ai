// 操作记录与数据回滚 (docs/06 §2.11). The list reads `events` (RLS keeps out what the reader cannot see
// any more); a restore goes back through write.ts, so it is itself a recorded change, and a row in
// operation_reverts stops the same change being restored twice. What can be restored is decided by
// db/revert-policy.ts and the current state of the target, never by the client.
import crypto from 'node:crypto';
import {
  and,
  arrayOverlaps,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  sql,
  type SQL,
} from 'drizzle-orm';
import { toSnakeCase } from 'drizzle-orm/casing';
import type { PgTable } from 'drizzle-orm/pg-core';
import {
  grants,
  type OpLogHow,
  type OpLogItem,
  type OpLogList,
  type OpLogQuery,
  type RestoreBlock,
  type RestorePreview,
  type RestoreResult,
  type RestoreStep,
} from '@cloudcraft/core-protocol';
import { askOf } from '../ai/refs.ts';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { events } from '../db/events.ts';
import {
  GRANTED_UNDER,
  MANAGER_FIELDS,
  PROCESS_TYPES,
  RESTORE_FIELDS,
  SOFT_DELETABLE,
  VERSION_FIELDS,
} from '../db/revert-policy.ts';
import {
  actionRuns,
  aiRecordEntries,
  aiSessions,
  aiSettings,
  flowInstances,
  operationReverts,
  orgUnits,
  projectSkills,
  runners,
  credentialEnvelopes,
  envAccounts,
  logSources,
  secretItems,
  skillVersions,
  tickets,
  users,
  workflowTemplateVersions,
} from '../db/schema/index.ts';
import { SOFT_DELETABLE_TABLES } from '../db/soft-deletable.ts';
import { restore, softDelete, updateRow, type TenantTable } from '../db/write.ts';
import { zoneOfMe } from '../repo/account-repo.ts';
import type { Lesson } from '../repo/lessons-repo.ts';
import { pluginSlot } from './layout-plugins.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { hasText, tr } from './i18n.ts';
import { publishUnit, unitFits } from './org-service.ts';
import { assertConnectable } from './workspace-connectors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { canDecide, restoredLesson } from './lesson-service.ts';
import { goneTicket, ticketNo } from './ticket-service.ts';
import { assertLockedKept, lockedPolicies } from './scoped-config-service.ts';
import { assertNotInUse, lockConnector } from './source-field-service.ts';
import { mergedInto } from '../repo/request-repo.ts';

export interface OplogSettings {
  /** a delete can be restored for this many days */
  recycleDays: number;
  /** changes are listed for this many days */
  keepDays: number;
}
export const OPLOG_DEFAULTS: OplogSettings = { recycleDays: 30, keepDays: 180 };

const READ = 'core:ops_log:read';
const RESTORE = 'core:ops_log:restore';

type Row = Record<string, unknown>;
type Ev = typeof events.$inferSelect;

/** Every table a recorded change can be restored on, by entity_type (= table name). */
const TABLES: Record<string, TenantTable> = {
  ...SOFT_DELETABLE_TABLES,
  project_skills: projectSkills,
  ai_settings: aiSettings,
  org_units: orgUnits,
  runners,
};

/** The permission that edits the target; a restore needs it on top of ops_log:restore. */
const MANAGE: Record<string, string> = {
  ui_layouts: 'core:layouts:manage',
  connectors: 'core:connectors:manage',
  ai_settings: 'core:workspace:manage',
  org_units: 'core:members:manage',
  runners: 'core:workspace:manage',
  module_configs: 'core:plugins:manage',
};
const manageOf = (type: string) => MANAGE[type] ?? 'core:projects:manage';

/** 高危 entities an assistant may never restore by itself (06 §2.11, item 3). */
const L2 = new Set(['connectors', 'env_accounts', 'triggers', 'workflow_templates']);

/** What a row belongs to; a deleted parent must come back first. */
const PARENTS: Record<string, (r: Row) => Array<[string, unknown]>> = {
  connectors: (r) => [['connectors', r.parentConnectorId]],
  repos: (r) => [['connectors', r.connectorId]],
  repo_targets: (r) => [
    ['repos', r.repoId],
    ['projects', r.projectId],
  ],
  environments: (r) => [['projects', r.projectId]],
  env_accounts: (r) => [['environments', r.environmentId]],
  log_sources: (r) => [['environments', r.environmentId]],
  triggers: (r) => [
    ['connectors', r.connectorId],
    ['projects', r.projectId],
  ],
  ticket_requests: (r) => [['connectors', r.connectorId]],
  workflow_templates: (r) => [['projects', r.projectId]],
  skills: (r) => [['projects', r.projectId]],
  shared_lessons: (r) => [['projects', r.projectId]],
  project_skills: (r) => [
    ['skills', r.skillId],
    ['projects', r.projectId],
  ],
  release_configs: (r) => [
    ['repo_targets', r.repoTargetId],
    ['connectors', r.providerConnectorId],
  ],
};

/** column name → property name, the reverse of write.ts snapshot() */
function propsOf(table: PgTable): Map<string, string> {
  const m = new Map<string, string>();
  for (const [prop, col] of Object.entries(getTableColumns(table)))
    m.set(col.keyAsName ? toSnakeCase(col.name) : col.name, prop);
  return m;
}

const asJson = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as unknown;

async function rowOf(tx: Tx, type: string, id: unknown): Promise<Row | null> {
  const table = TABLES[type];
  if (!table || typeof id !== 'string') return null;
  const [r] = (await tx
    .select()
    .from(table as PgTable)
    .where(eq(table.id, id))) as Row[];
  return r ?? null;
}

async function deletedParent(tx: Tx, type: string, row: Row): Promise<boolean> {
  for (const [t, id] of PARENTS[type]?.(row) ?? []) {
    if (!id) continue;
    const p = await rowOf(tx, t, id);
    if (p?.deletedAt) return true;
  }
  return false;
}

async function reverted(tx: Tx, eventId: string) {
  const [r] = await tx
    .select()
    .from(operationReverts)
    .where(eq(operationReverts.targetEventId, eventId));
  return r ?? null;
}

/** A later restore or delete of the same row: this delete is no longer the one that holds it. */
async function laterOf(tx: Tx, ev: Ev, kinds: string[]) {
  const [r] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.entityId, ev.entityId),
        gt(events.seq, ev.seq!),
        inArray(events.actionKind, kinds),
      ),
    )
    .limit(1);
  return !!r;
}

/** The fields a version_pointer / restore_before writes back for this change. */
function fieldsOf(ev: Ev): string[] {
  const allowed =
    ev.revertMode === 'version_pointer'
      ? VERSION_FIELDS[ev.entityType]
      : ev.revertMode === 'restore_before'
        ? RESTORE_FIELDS[ev.entityType]
        : undefined;
  return (allowed ?? []).filter((f) => ev.changedFields?.includes(f));
}

/** Whether what one of `fields` was granted under changed with this change or since (GRANTED_UNDER). */
async function grantGone(tx: Tx, ev: Ev, fields: string[]) {
  const under = fields.flatMap((f) => GRANTED_UNDER[ev.entityType]?.[f] ?? []);
  if (!under.length) return false;
  const [r] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.entityType, ev.entityType),
        eq(events.entityId, ev.entityId),
        gte(events.seq, ev.seq!),
        arrayOverlaps(events.changedFields, under),
      ),
    )
    .limit(1);
  return !!r;
}

interface Assessment {
  block: RestoreBlock | null;
  current: Row | null;
}

async function assess(tx: Tx, ev: Ev, s: OplogSettings): Promise<Assessment> {
  const none = (block: RestoreBlock, current: Row | null = null) => ({ block, current });
  if (!TABLES[ev.entityType]) return none('record_only');
  if (await reverted(tx, ev.id)) return none('already_restored');
  const current = await rowOf(tx, ev.entityType, ev.entityId);
  if (ev.revertMode === 'soft_undelete') {
    if (ev.actionKind !== 'soft_delete') return none('record_only');
    if (!current?.deletedAt || (await laterOf(tx, ev, ['restore', 'soft_delete'])))
      return none('not_deleted', current);
    if (Date.now() - ev.createdAt.getTime() > s.recycleDays * 86_400_000)
      return none('expired', current);
    if (await deletedParent(tx, ev.entityType, current)) return none('parent_deleted', current);
    return { block: null, current };
  }
  const fields = fieldsOf(ev);
  if (!fields.length || !current) return none('record_only', current);
  if (current.deletedAt) return none('target_deleted', current);
  const before = (ev.beforeSnapshot ?? {}) as Row;
  const props = propsOf(TABLES[ev.entityType]!);
  if (ev.revertMode === 'version_pointer') {
    for (const f of fields.filter((x) => x.endsWith('version_id'))) {
      const id = before[f];
      if (id && !(await versionExists(tx, ev.entityType, id as string)))
        return none('version_missing', current);
    }
  }
  const same = fields.every(
    (f) => JSON.stringify(asJson(current[props.get(f)!])) === JSON.stringify(asJson(before[f])),
  );
  if (same) return none('no_change', current);
  if (await grantGone(tx, ev, fields)) return none('settings_changed', current);
  return { block: null, current };
}

async function versionExists(tx: Tx, type: string, id: string) {
  const t = type === 'project_skills' ? skillVersions : workflowTemplateVersions;
  const [r] = await tx.select({ id: t.id }).from(t).where(eq(t.id, id));
  return !!r;
}

/** Nobody asked for this one change (06 §2.11, item 5). Deletes and restores are always a person's. */
const isSystem = (ev: Ev) =>
  !ev.actorUserId ||
  ev.clientSource === 'system_sync' ||
  (PROCESS_TYPES as readonly string[]).includes(ev.entityType);
const systemSql = sql`(${events.actorUserId} is null or ${events.clientSource} = 'system_sync'
  or ${inArray(events.entityType, [...PROCESS_TYPES])})`;

/** Whose ticket and which step a node_runs event is about: its own row only has ids. */
async function stepsOf(tx: Tx, evs: Ev[]): Promise<Map<string, OpLogItem['step']>> {
  const out = new Map<string, OpLogItem['step']>();
  const runs = evs.filter((e) => e.entityType === 'node_runs');
  const snap = (e: Ev) => (e.afterSnapshot ?? {}) as Record<string, string | null>;
  const ids = [
    ...new Set(runs.map((e) => snap(e).flow_instance_id).filter((x) => !!x)),
  ] as string[];
  if (!ids.length) return out;
  const flows = await tx
    .select({
      id: flowInstances.id,
      plan: flowInstances.plan,
      key: tickets.externalKey,
      seq: tickets.seqNo,
    })
    .from(flowInstances)
    .leftJoin(tickets, eq(tickets.id, flowInstances.ticketId))
    .where(inArray(flowInstances.id, ids));
  for (const e of runs) {
    const s = snap(e);
    const f = flows.find((x) => x.id === s.flow_instance_id);
    const plan = f?.plan as { nodes?: { key: string; title?: string }[] } | undefined;
    out.set(e.id, {
      ticket_no: f?.key ?? (f?.seq ? ticketNo(f.seq) : null),
      title: plan?.nodes?.find((n) => n.key === s.node_key)?.title ?? null,
      status: s.status ?? null,
    });
  }
  return out;
}

const itemName = (ev: Ev) =>
  ev.entityType === 'ui_layouts'
    ? String(((ev.beforeSnapshot ?? ev.afterSnapshot) as Row | null)?.slot ?? '')
    : ev.entityDisplay;

function itemOf(
  ev: Ev,
  actor: string | null,
  a: Assessment,
  batchSize: number,
  step: OpLogItem['step'] = null,
): OpLogItem {
  return {
    id: ev.id,
    seq: ev.seq!,
    action: ev.actionKind,
    entity_type: ev.entityType,
    entity_id: ev.entityId,
    entity_display: itemName(ev),
    project_id: ev.projectId,
    actor: ev.actorUserId && actor ? { id: ev.actorUserId, name: actor } : null,
    client_source: ev.clientSource,
    created_at: ev.createdAt.toISOString(),
    changed_fields: ev.changedFields ?? [],
    revert_mode: ev.revertMode as OpLogItem['revert_mode'],
    restorable: a.block === null,
    block: a.block,
    batch_size: batchSize,
    system: isSystem(ev),
    step,
  };
}

async function batchSize(tx: Tx, ev: Ev) {
  if (!ev.batchOpId) return 1;
  const [{ n }] = (await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(and(eq(events.batchOpId, ev.batchOpId), eq(events.actionKind, 'soft_delete')))) as [
    { n: number },
  ];
  return n;
}

async function need(tx: Tx, userId: string, ...keys: string[]) {
  const perms = await permissionsOf(tx, userId);
  for (const k of keys)
    if (!grants(perms, k)) throw new ApiFailure(403, 'auth.forbidden', { permission: k });
}

const visible = (s: OplogSettings): SQL[] => [
  // security_audit events need their own permission, which no built-in role has yet
  eq(events.eventCategory, 'workflow'),
  gt(events.createdAt, sql`now() - make_interval(days => ${s.keepDays})`),
];

/** 操作记录 list: everything, or the deletes that can still be restored. */
export function listOperationLogs(
  db: Db,
  s: OplogSettings,
  userId: string,
  ws: string,
  q: OpLogQuery,
): Promise<OpLogList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const layouts = q.segment === 'deleted' && q.entity_type === 'ui_layouts';
    if (layouts) await need(tx, userId, manageOf('ui_layouts'));
    else await need(tx, userId, READ);
    const limit = q.limit ?? 30;
    const where = [
      ...visible(s),
      // a save that changed nothing keeps its event (the audit cross-check needs one per write), but
      // the list leaves it out
      sql`not (${events.actionKind} = 'update' and coalesce(cardinality(${events.changedFields}), 0) = 0
        and ${events.revertOfEventId} is null and ${events.batchOpId} is null)`,
    ];
    if (q.entity_type) where.push(eq(events.entityType, q.entity_type));
    if (q.project_id) where.push(eq(events.projectId, q.project_id));
    if (q.client_source) where.push(eq(events.clientSource, q.client_source));
    // counted before the page and the switch narrow it: 「已收起 / 含系统记录 N 条」 is the scope's number
    const counted = [...where, systemSql];
    // a delete is a person's, so that segment has nothing to leave out
    if (!q.include_system && q.segment !== 'deleted') where.push(sql`not ${systemSql}`);
    const deletes = [
      ...visible(s),
      eq(events.actionKind, 'soft_delete'),
      inArray(events.entityType, [...SOFT_DELETABLE]),
      gt(events.createdAt, sql`now() - make_interval(days => ${s.recycleDays})`),
      sql`not exists (select 1 from operation_reverts r where r.target_event_id = ${events.id})`,
    ];
    if (layouts) deletes.push(eq(events.entityType, 'ui_layouts'));
    if (q.segment === 'deleted') where.push(...deletes.slice(2));
    if (q.cursor) where.push(lt(events.seq, Number(q.cursor)));
    const page = await tx
      .select({ e: events, actor: users.displayName })
      .from(events)
      .leftJoin(users, eq(users.id, events.actorUserId))
      .where(and(...where))
      .orderBy(desc(events.seq))
      // the deleted list drops deletes that are back already, so it reads further
      .limit(q.segment === 'deleted' ? 200 : limit + 1);
    const items: OpLogItem[] = [];
    const steps = await stepsOf(
      tx,
      page.map((x) => x.e),
    );
    for (const { e, actor } of page) {
      if (layouts && !(await visibleLayout(tx, userId, e))) continue;
      const a = await assess(tx, e, s);
      if (q.segment === 'deleted' && a.block !== null && a.block !== 'parent_deleted') continue;
      items.push(itemOf(e, actor, a, await batchSize(tx, e), steps.get(e.id)));
    }
    const shown = items.slice(0, limit);
    const candidates = await tx
      .select()
      .from(events)
      .where(and(...deletes))
      .orderBy(desc(events.seq))
      .limit(200);
    let deleted = 0;
    for (const e of candidates)
      if (
        (!layouts || (await visibleLayout(tx, userId, e))) &&
        (await assess(tx, e, s)).block === null
      )
        deleted++;
    const more = items.length > limit;
    return {
      items: shown,
      next_cursor: more ? String(shown.at(-1)!.seq) : null,
      has_more: more,
      deleted_count: deleted,
      recycle_keep_days: s.recycleDays,
      keep_days: s.keepDays,
      system_count:
        q.cursor || q.segment === 'deleted' ? null : await systemCount(tx, counted, q.day_start),
    };
  });
}

async function systemCount(tx: Tx, where: SQL[], dayStart?: string) {
  const today = dayStart ? sql`${dayStart}::timestamptz` : sql`date_trunc('day', now())`;
  const n = (cond: SQL) => sql<number>`count(*) filter (where ${cond})::int`;
  const [r] = await tx
    .select({
      today: n(sql`${events.createdAt} >= ${today}`),
      yesterday: n(
        sql`${events.createdAt} < ${today} and ${events.createdAt} >= ${today} - interval '1 day'`,
      ),
      earlier: n(sql`${events.createdAt} < ${today} - interval '1 day'`),
    })
    .from(events)
    .where(and(...where));
  return r!;
}

async function eventOf(tx: Tx, s: OplogSettings, id: string) {
  const [r] = await tx
    .select({ e: events, actor: users.displayName })
    .from(events)
    .leftJoin(users, eq(users.id, events.actorUserId))
    .where(and(eq(events.id, id), ...visible(s)));
  if (!r) throw new ApiFailure(404, 'oplog.not_found');
  return r;
}

/** Live rows deleted together with `row` (same batch), which come back with it. */
async function batchRows(tx: Tx, type: string, row: Row) {
  const out: Array<{ type: string; row: Row }> = [];
  const batch = row.deleteBatchId as string | null;
  if (!batch) return out;
  for (const t of SOFT_DELETABLE) {
    const table = TABLES[t]!;
    const cols = getTableColumns(table) as Record<string, never>;
    const rows = (await tx
      .select()
      .from(table as PgTable)
      .where(
        and(
          eq(cols.deleteBatchId!, batch),
          isNotNull(table.deletedAt),
          t === type ? ne(table.id, row.id as string) : undefined,
        ),
      )) as Row[];
    out.push(...rows.map((r) => ({ type: t, row: r })));
  }
  return out;
}

async function secretState(tx: Tx, row: Row): Promise<string | null> {
  if (typeof row.secretId !== 'string') return null;
  const [r] = await tx
    .select({ state: secretItems.rotationState })
    .from(secretItems)
    .where(eq(secretItems.id, row.secretId));
  return r?.state ?? null;
}

class DryRun extends Error {}

interface Plan {
  ev: Ev;
  actor: string | null;
  a: Assessment;
  children: Array<{ type: string; row: Row }>;
  secret: string | null;
}

async function planOf(tx: Tx, s: OplogSettings, id: string): Promise<Plan> {
  const { e: ev, actor } = await eventOf(tx, s, id);
  const a = await assess(tx, ev, s);
  const children =
    a.block === null && ev.revertMode === 'soft_undelete' && a.current
      ? await batchRows(tx, ev.entityType, a.current)
      : [];
  const secret = a.current ? await secretState(tx, a.current) : null;
  return { ev, actor, a, children, secret };
}

/** Writes the restore; also run inside a rolled-back savepoint to find conflicts for the preview. */
async function apply(tx: Tx, ctx: ActorCtx, p: Plan): Promise<number> {
  const { ev } = p;
  const table = TABLES[ev.entityType]!;
  const current = p.a.current!;
  if (ev.revertMode === 'soft_undelete') {
    const patch = await undeletePatch(tx, ev.entityType, p.secret, current);
    const batch = (current.deleteBatchId as string | null) ?? null;
    await restore(tx, ctx, table, ev.entityId, { revertOf: ev.id, batchId: batch, patch });
    for (const c of p.children)
      await restore(tx, ctx, TABLES[c.type]!, c.row.id as string, {
        batchId: batch,
        revertOf: ev.id,
        patch: await undeletePatch(tx, c.type, await secretState(tx, c.row), c.row),
      });
    return p.children.length;
  }
  const props = propsOf(table);
  const before = (ev.beforeSnapshot ?? {}) as Row;
  const patch: Row = {};
  for (const f of fieldsOf(ev)) {
    const prop = props.get(f);
    if (!prop) throw new ApiFailure(422, 'oplog.snapshot_incompatible', { field: f });
    patch[prop] = before[f];
  }
  if (ev.entityType === 'repo_targets')
    await assertLockedKept(tx, current as never, { ...current, ...patch } as never);
  // a field a rule has started to use since is not taken away by going back (06 §4.8)
  if (ev.entityType === 'connectors' && patch.ticketFields)
    await assertNotInUse(tx, await lockConnector(tx, ev.entityId), patch.ticketFields as never);
  // the tree moved on meanwhile: not under its own child, not under one that is gone
  if (ev.entityType === 'org_units')
    await unitFits(tx, ev.entityId, Object.fromEntries(fieldsOf(ev).map((f) => [f, before[f]])));
  const after = await updateRow(tx, ctx, table, ev.entityId, patch as never, {
    action: ev.revertMode === 'version_pointer' ? 'version_switch' : 'revert_patch',
    revertMode: 'non_revertible',
    revertOf: ev.id,
  });
  if (ev.entityType === 'org_units') await publishUnit(tx, ctx, after as never);
  return 0;
}

/**
 * What else changes when a deleted row comes back: a connector whose secret is not clean stays
 * disabled until someone re-enters it; a trigger collects from now on, never the reports it missed; a
 * repository takes what the workspace locked meanwhile; a request waits again; a lesson waits for
 * approval again when its place filled up meanwhile; a server log is off until someone turns it on.
 */
async function undeletePatch(tx: Tx, type: string, secret: string | null, row: Row): Promise<Row> {
  if (type === 'shared_lessons') return restoredLesson(tx, row as Lesson);
  if (type === 'connectors' && secret && secret !== 'clean') return { status: 'disabled' };
  if (type === 'triggers') return { collectSince: sql`now()` };
  if (type === 'log_sources') return { enabled: false };
  if (type === 'repo_targets') return await lockedPolicies(tx);
  // taken off the list by hand: it waits for a person again
  if (type === 'ticket_requests')
    return { status: 'waiting', reason: sql`coalesce(reason, 'not_found')`, joinedTo: null };
  return {};
}

async function conflicts(tx: Tx, ctx: ActorCtx, p: Plan): Promise<boolean> {
  try {
    await tx.transaction(async (sp) => {
      await apply(sp, ctx, p);
      throw new DryRun();
    });
  } catch (e) {
    if (e instanceof DryRun) return false;
    if (pgCode(e) === '23505') return true;
    throw e;
  }
  return false;
}

const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The people the two sides mention by id, as names (who reviews, who releases). */
async function namesIn(tx: Tx, changes: RestorePreview['changes']) {
  const ids = [...new Set(JSON.stringify(changes).match(UUIDS) ?? [])];
  if (!ids.length) return {};
  const rows = await tx
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(inArray(users.id, ids));
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}

async function pluginOf(tx: Tx, type: string, row: Row | null): Promise<string | null> {
  if (type === 'module_configs') return (row?.moduleId as string) ?? null;
  const id = row?.[type === 'release_configs' ? 'providerConnectorId' : 'connectorId'];
  if ((type !== 'release_configs' && type !== 'triggers') || typeof id !== 'string') return null;
  return ((await rowOf(tx, 'connectors', id))?.pluginId as string) ?? null;
}

/** Those of `fields` the reader may not see the values of: they cannot manage the row. */
async function withheld(tx: Tx, userId: string | null | undefined, type: string, fields: string[]) {
  const kept = fields.filter((f) => MANAGER_FIELDS[type]?.includes(f));
  if (!kept.length || (userId && grants(await permissionsOf(tx, userId), manageOf(type))))
    return [];
  return kept;
}

async function preview(tx: Tx, ctx: ActorCtx, p: Plan): Promise<RestorePreview> {
  const { ev, a } = p;
  const changes: RestorePreview['changes'] = [];
  const steps: RestoreStep[] = [];
  const warnings: RestorePreview['warnings'] = [];
  let conflict = false;
  let hidden = false;
  if (a.current) {
    const props = propsOf(TABLES[ev.entityType]!);
    const snap = (r: Row, f: string) => asJson(r[props.get(f)!]);
    if (ev.revertMode === 'soft_undelete') {
      changes.push({ field: 'deleted_at', restored: null, current: snap(a.current, 'deleted_at') });
      steps.push({ code: 'undelete' });
      if (p.children.length) steps.push({ code: 'children', data: { n: p.children.length } });
      if (ev.entityType === 'triggers') steps.push({ code: 'collect_from_now' });
      if (p.secret === 'revoked_purged') {
        warnings.push('secret_purged');
        steps.push({ code: 'needs_reauth' });
      } else if (ev.entityType === 'connectors' && p.secret && p.secret !== 'clean')
        steps.push({ code: 'disabled_until_checked' });
    } else {
      const before = (ev.beforeSnapshot ?? {}) as Row;
      const fields = fieldsOf(ev);
      const kept = await withheld(tx, ctx.actorUserId, ev.entityType, fields);
      hidden = kept.length > 0;
      for (const f of fields.filter((x) => !kept.includes(x)))
        changes.push({ field: f, restored: before[f] ?? null, current: snap(a.current, f) });
      if (ev.revertMode === 'version_pointer') steps.push({ code: 'switch_version' });
      else if (changes.length || !hidden)
        steps.push({ code: 'write_back', data: { n: changes.length } });
      if (await laterOf(tx, ev, ['update', 'version_switch', 'revert_patch']))
        warnings.push('later_changes');
    }
    if (a.block === null) conflict = await conflicts(tx, ctx, p);
    if (conflict) warnings.push('key_conflict');
  }
  const digest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        event: ev.id,
        block: a.block,
        rev: a.current?.rev ?? null,
        row: asJson(a.current),
        children: p.children.map((c) => [c.row.id, c.row.rev]),
        secret: p.secret,
        conflict,
      }),
    )
    .digest('hex');
  return {
    event: itemOf(ev, p.actor, a, await batchSize(tx, ev), (await stepsOf(tx, [ev])).get(ev.id)),
    how: await howOf(tx, ev),
    changes,
    hidden,
    names: await namesIn(tx, changes),
    plugin_id: await pluginOf(tx, ev.entityType, a.current),
    steps,
    warnings,
    state_digest: digest,
  };
}

const RUN_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** 怎么来的（docs/10 §6.5）：改出这条记录的那次操作；原话按会话自己的行级规则读，别人读不到 */
async function howOf(tx: Tx, ev: Ev): Promise<OpLogHow | null> {
  if (!ev.requestId || !RUN_ID.test(ev.requestId)) return null;
  const [r] = await tx
    .select({
      run: actionRuns,
      confirmedBy: users.displayName,
      entry: aiRecordEntries.record,
    })
    .from(actionRuns)
    .leftJoin(users, eq(users.id, actionRuns.confirmedBy))
    .leftJoin(aiSessions, eq(aiSessions.id, actionRuns.sessionId))
    .leftJoin(
      aiRecordEntries,
      and(
        eq(aiRecordEntries.durableSessionId, aiSessions.durableSessionId),
        eq(aiRecordEntries.id, actionRuns.entryId),
      ),
    )
    .where(eq(actionRuns.id, ev.requestId));
  if (!r) return null;
  const { run } = r;
  return {
    action: run.action,
    client_source: run.clientSource,
    said_via: run.saidVia,
    access_key: run.accessKey && { name: run.accessKey.name, tail: run.accessKey.tail },
    confirmed:
      run.confirmedVia && r.confirmedBy ? { name: r.confirmedBy, via: run.confirmedVia } : null,
    said: run.sessionId
      ? {
          session_id: run.sessionId,
          entry_id: run.entryId!,
          text: r.entry ? (askOf(r.entry as Parameters<typeof askOf>[0])?.text ?? null) : null,
        }
      : null,
    took_ms: run.tookMs,
  };
}

async function visibleLayout(tx: Tx, userId: string, e: Ev) {
  const slot = (e.beforeSnapshot as Row | null)?.slot;
  if (typeof slot !== 'string') return false;
  if (!slot.startsWith('ext:')) return true;
  try {
    await pluginSlot(tx, { userId }, slot);
    return true;
  } catch (error) {
    if (error instanceof ApiFailure) return false;
    throw error;
  }
}

// 只有区块回收站使用搭界面权限，不能借此读取其他对象的记录。
async function needRestore(tx: Tx, userId: string, id: string, write: boolean) {
  const perms = await permissionsOf(tx, userId);
  if (grants(perms, manageOf('ui_layouts'))) {
    const [row] = await tx
      .select()
      .from(events)
      .where(
        and(
          eq(events.id, id),
          eq(events.eventCategory, 'workflow'),
          eq(events.entityType, 'ui_layouts'),
          eq(events.actionKind, 'soft_delete'),
        ),
      );
    if (row) {
      if (!(await visibleLayout(tx, userId, row))) throw new ApiFailure(403, 'auth.forbidden');
      return;
    }
  }
  await need(tx, userId, READ, ...(write ? [RESTORE] : []));
}
export function restorePreview(
  db: Db,
  s: OplogSettings,
  userId: string,
  ws: string,
  eventId: string,
): Promise<RestorePreview> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await needRestore(tx, userId, eventId, false);
    return preview(tx, ctx, await planOf(tx, s, eventId));
  });
}

/** 恢复一条记录前给人看的那一份 */
export async function previewIn(tx: Tx, userId: string, s: OplogSettings, eventId: string) {
  const p = await planOf(tx, s, eventId);
  const ctx = { workspaceId: p.ev.workspaceId, actorUserId: userId, clientSource: 'ai' } as const;
  return preview(tx, ctx, p);
}

/** 这个人能不能恢复这一条 */
export async function mayRestore(tx: Tx, userId: string, ev: Ev): Promise<void> {
  await needRestore(tx, userId, ev.id, true);
  const type = ev.entityType;
  if (!TABLES[type]) return;
  const row = await rowOf(tx, type, ev.entityId);
  // a person's own connection is theirs alone
  if (row?.scope === 'user' && row.ownerUserId !== userId)
    throw new ApiFailure(403, 'auth.forbidden', { permission: 'personal_exec' });
  if (type !== 'shared_lessons') return need(tx, userId, manageOf(type));
  // whoever may approve it: its project's managers, or the workspace's for one the whole team uses
  if (!row || !(await canDecide(tx, userId, (row as Lesson).projectId)))
    throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:projects:manage' });
}

/**
 * 恢复此条记录；能不能恢复先问 `mayRestore`. The digest must be the preview's (nothing changed since it was shown).
 * Restoring the same change again gets oplog.already_reverted.
 */
export async function restoreIn(
  tx: Tx,
  ctx: ActorCtx,
  s: OplogSettings,
  eventId: string,
  /** `onPc`：人是在电脑上点的 */
  o: { digest: string | undefined; onPc: boolean },
): Promise<RestoreResult> {
  if (await reverted(tx, eventId)) throw new ApiFailure(409, 'oplog.already_reverted');
  const p = await planOf(tx, s, eventId);
  const { ev, a } = p;
  // put with another ticket: taken apart again there, not brought back beside it (06 §16.22 第 19 条)
  if (ev.entityType === 'tickets' && (await mergedInto(tx, ev.entityId)))
    throw await goneTicket(tx, ev.entityId);
  if (ev.entityType === 'connectors' && a.current)
    await assertConnectable(tx, a.current.pluginId as string, ctx);
  if (L2.has(ev.entityType) && ctx.clientSource === 'ai' && !o.onPc)
    throw new ApiFailure(403, 'oplog.ai_forbidden');
  if (o.digest !== undefined && (await preview(tx, ctx, p)).state_digest !== o.digest)
    throw new ApiFailure(409, 'oplog.state_stale');
  if (a.block !== null) throw new ApiFailure(409, 'oplog.not_restorable', { block: a.block });
  let children: number;
  try {
    children = await apply(tx, ctx, p);
  } catch (e) {
    if (pgCode(e) === '23505') throw new ApiFailure(409, 'oplog.key_conflict');
    throw e;
  }
  return {
    event_id: await markReverted(tx, ctx, ev, ctx.requestId!),
    entity_type: ev.entityType,
    entity_id: ev.entityId,
    restored_children: children,
  };
}

const typeName = (type: string) =>
  tr(hasText(`ol.type.${type}`) ? `ol.type.${type}` : 'ol.type.other');
/** 操作记录里的一条叫什么：哪样东西、删的还是改的、什么时候 */
const eventName = (e: Ev, zone: string) =>
  [
    itemName(e),
    typeName(e.entityType),
    tr(e.actionKind === 'soft_delete' ? 'ai.card.log.deleted' : 'ai.card.log.changed'),
    // sv-SE 写出来就是 2026-12-29 21:30
    new Intl.DateTimeFormat('sv-SE', {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: zone,
    }).format(e.createdAt),
  ].join(' · ');

/** 说的是哪一条：给编号，或者说那样东西的名字，可以再说是删的还是改的；对上不止一条就说出有哪几条 */
export async function eventSaid(tx: Tx, said: string): Promise<{ entry: Ev; name: string }> {
  const zone = await zoneOfMe(tx);
  const found = (entry: Ev) => ({ entry, name: eventName(entry, zone) });
  const own = eq(events.eventCategory, 'workflow');
  if (RUN_ID.test(said)) {
    const [e] = await tx
      .select()
      .from(events)
      .where(and(eq(events.id, said), own));
    if (!e) throw new ApiFailure(404, 'oplog.not_found');
    return found(e);
  }
  const words = said
    .toLowerCase()
    .split(/[\s·]+/)
    .filter(Boolean);
  const recent = await tx
    .select()
    .from(events)
    .where(
      and(
        own,
        inArray(events.entityType, Object.keys(TABLES)),
        inArray(events.revertMode, ['soft_undelete', 'restore_before', 'version_pointer']),
        ne(events.actionKind, 'create'),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(500);
  const about = recent.filter((e) => {
    const name = eventName(e, zone).toLowerCase();
    return words.every((w) => name.includes(w));
  });
  const can: Ev[] = [];
  for (const e of about.slice(0, 50))
    if ((await assess(tx, e, { ...OPLOG_DEFAULTS, recycleDays: Infinity })).block === null)
      can.push(e);
  if (can.length === 1) return found(can[0]!);
  const problems = (can.length ? can : recent).slice(0, 20).map((e) => eventName(e, zone));
  throw new ApiFailure(
    can.length ? 409 : 404,
    can.length ? 'oplog.named_ambiguous' : 'oplog.named_not_found',
    { said, names: problems.join(tr('ob.list_sep')), problems },
  );
}

/** Records that `ev` was taken back by what was just written, and returns that event; only once. */
async function markReverted(tx: Tx, ctx: ActorCtx, ev: Ev, key: string): Promise<string> {
  const [own] = await tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.revertOfEventId, ev.id), eq(events.entityId, ev.entityId)))
    .orderBy(desc(events.seq))
    .limit(1);
  try {
    await tx.transaction((sp) =>
      sp.insert(operationReverts).values({
        workspaceId: ctx.workspaceId,
        targetEventId: ev.id,
        revertEventId: own!.id,
        revertedBy: ctx.actorUserId,
        idempotencyKey: key,
      }),
    );
  } catch (e) {
    if (pgCode(e) === '23505') throw new ApiFailure(409, 'oplog.already_reverted');
    throw e;
  }
  return own!.id;
}

/** What still hangs on a row this operation created: taking it back would pull the rug from under it. */
async function usedSince(tx: Tx, type: string, id: string): Promise<boolean> {
  if (type === 'org_units') {
    const { rows } = await tx.execute(sql`
      select 1 from org_units where parent_id = ${id} and deleted_at is null
      union all select 1 from org_unit_members where org_unit_id = ${id} and deleted_at is null
      limit 1`);
    return rows.length > 0;
  }
  if (type !== 'environments') return false;
  for (const t of [envAccounts, logSources]) {
    const [r] = await tx
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.environmentId, id), isNull(t.deletedAt)))
      .limit(1);
    if (r) return true;
  }
  const r = await tx.execute(
    sql`select 1 from release_tasks where environment_id = ${id} and deleted_at is null limit 1`,
  );
  return r.rows.length > 0;
}

/** 这些改动里还有没有算数的：改了又撤掉的不算，撤掉以后又恢复的算 */
function stands(later: { id: string; of: string | null }[]): boolean {
  const ids = new Set(later.map((x) => x.id));
  const back = new Map(later.flatMap((x) => (x.of ? [[x.of, x.id] as const] : [])));
  const holds = (id: string): boolean => {
    const by = back.get(id);
    return !by || !holds(by);
  };
  return later.some((x) => !(x.of && ids.has(x.of)) && holds(x.id));
}

/**
 * 撤回一次操作（docs/10 §6.8）里对这几张表的改动：照它留下的操作记录倒着来，改过的写回去，新建的删掉，删掉的
 * 从回收站拿回来。只管能恢复的设置；它让流程接着跑出来的（开始修了、发了通知）不收回。有一样后来又被改过，就一样都不动；后来的改动已经撤掉了，不算改过。
 */
export async function undoWrites(
  tx: Tx,
  ctx: ActorCtx,
  run: { id: string },
  types: readonly string[],
): Promise<void> {
  const made = await tx
    .select()
    .from(events)
    .where(eq(events.requestId, run.id))
    .orderBy(desc(events.seq));
  const changed = (e: Ev) => e.actionKind !== 'create' && fieldsOf(e).length > 0;
  // a row made ready first and changed then (a project's first template) stays, as it was made
  const readied = new Set(made.filter(changed).map((e) => e.entityId));
  const mine = made.filter(
    (e) =>
      types.includes(e.entityType) &&
      (changed(e) ||
        e.actionKind === 'soft_delete' ||
        (e.actionKind === 'create' && !readied.has(e.entityId))),
  );
  if (!mine.length) throw new ApiFailure(409, 'action.cannot_undo');
  for (const ev of mine) if (await reverted(tx, ev.id)) throw new ApiFailure(409, 'action.undone');
  for (const ev of mine) {
    const created = ev.actionKind === 'create';
    // 新建的、删掉的看整样东西，改过的只看改的那几项
    const whole = !changed(ev);
    const later = await tx
      .select({ id: events.id, of: events.revertOfEventId })
      .from(events)
      .where(
        and(
          eq(events.entityType, ev.entityType),
          eq(events.entityId, ev.entityId),
          gt(events.seq, ev.seq!),
          sql`${events.requestId} is distinct from ${run.id}`,
          whole ? undefined : arrayOverlaps(events.changedFields, fieldsOf(ev)),
        ),
      );
    if (stands(later) || (created && (await usedSince(tx, ev.entityType, ev.entityId))))
      throw new ApiFailure(409, 'action.changed_since', { name: ev.entityDisplay ?? '' });
  }
  for (const ev of mine) {
    if (ev.actionKind === 'create')
      await softDelete(tx, ctx, TABLES[ev.entityType]!, ev.entityId, { revertOf: ev.id });
    else {
      // just made, so it cannot have run out of days
      const a = await assess(tx, ev, { ...OPLOG_DEFAULTS, recycleDays: Infinity });
      if (a.block === 'no_change') continue;
      if (a.block) throw new ApiFailure(409, 'oplog.not_restorable', { block: a.block });
      try {
        await apply(tx, ctx, { ev, actor: null, a, children: [], secret: null });
      } catch (e) {
        // 删掉以后，同一个位置又有了新的
        if (pgCode(e) !== '23505') throw e;
        throw new ApiFailure(409, 'action.changed_since', { name: ev.entityDisplay ?? '' });
      }
    }
    await markReverted(tx, ctx, ev, run.id);
  }
}

/** The delete just written for `entityId` in this transaction, for the 5-second undo. */
export const deleteEventOf = (tx: Tx, entityId: string) =>
  lastChangeOf(tx, entityId, 'soft_delete');

/** The latest change of a row, just made in this transaction: what the undo names. */
export async function lastChangeOf(tx: Tx, entityId: string, kind = 'update'): Promise<string> {
  const [r] = await tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.entityId, entityId), eq(events.actionKind, kind)))
    .orderBy(desc(events.seq))
    .limit(1);
  return r!.id;
}

/** Track C: the secret leaked, so it is destroyed now and can never come back (06 §2.11). */
export async function purgeSecret(tx: Tx, ctx: ActorCtx, secretId: string | null) {
  if (!secretId) return;
  await updateRow(
    tx,
    ctx,
    secretItems,
    secretId,
    { ciphertext: null, wrappedDek: null, rotationState: 'revoked_purged' } as never,
    { revertMode: 'non_revertible' },
  );
  // a personal account sealed to release executors (数据加密): its copies go too
  await tx.delete(credentialEnvelopes).where(eq(credentialEnvelopes.secretId, secretId));
}

/** Live work on a configuration row: deleting it now would pull the rug from under it. */
export async function activeUseOf(tx: Tx, type: string, row: Row): Promise<number> {
  if (type !== 'env_accounts' && type !== 'environments') return 0;
  const env = type === 'environments' ? row.id : row.environmentId;
  const r = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from release_tasks
    where environment_id = ${env as string} and deleted_at is null
      and status in ('waiting_lock', 'waiting_human', 'running', 'paused')`);
  return r.rows[0]?.n ?? 0;
}
