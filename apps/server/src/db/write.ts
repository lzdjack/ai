// The only way business rows are written (docs/06 §2.8, §2.11, §3.5): each write and its event go
// into the same transaction. Redaction happens here and nowhere else. Tables made with the table
// helper carry an audit-probe trigger, so a write that bypasses these functions shows up as a probe
// without an event (findUnmatchedProbes).
import {
  eq,
  getTableColumns,
  getTableName,
  is,
  SQL,
  sql,
  type InferSelectModel,
} from 'drizzle-orm';
import { toSnakeCase } from 'drizzle-orm/casing';
import type { PgColumn, PgInsertValue, PgTable, PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { ActorCtx, Tx } from './client.ts';
import {
  BOOKKEEPING,
  type ChangedField,
  type JustChanged,
  mergeOne,
  namesIn,
  sameValue,
  snapshotAt,
  snapshotBefore,
  whoChanged,
} from './same-spot.ts';
import { redact } from './redact.ts';
import { events, type ActionKind, type RevertMode } from './events.ts';
import { updateRevertMode } from './revert-policy.ts';
import {
  BUILTIN_ROLES,
  DEFAULT_TRIAGE_LABEL_KEYS,
  defaultTeamAgentSettings,
  type AuditType,
} from '@cloudcraft/core-protocol';
import { tr } from '../service/i18n.ts';
import {
  aiAgentProfiles,
  roleBindings,
  roles,
  workspaceMembers,
  workspaces,
} from './schema/index.ts';

export type TenantTable = PgTable & {
  id: PgColumn;
  workspaceId: PgColumn;
  rev: PgColumn;
  updatedAt: PgColumn;
  deletedAt: PgColumn;
};

export class NotFoundError extends Error {
  readonly code = 'common.not_found';
}

/** Someone else changed the row since the client read it (06 §3.5). */
export class RevConflictError extends Error {
  readonly code = 'common.rev_conflict';
  constructor(
    readonly currentRev: number,
    readonly who: JustChanged = { by: null, at: null },
  ) {
    super('row was changed by someone else');
  }
}

/** 看到的是第 `rev` 版，现在已经不是了：带上谁、几点改的 */
export async function mustBeRev(
  tx: Tx,
  table: PgTable,
  row: { id: string; rev: number },
  rev: number | undefined,
): Promise<void> {
  if (rev !== undefined && row.rev !== rev)
    throw new RevConflictError(row.rev, await whoChanged(tx, getTableName(table), row.id));
}

export { redact };

type Row = Record<string, unknown>;

/** Row as stored: column names (snake_case) instead of property names, secrets redacted. */
const columnName = (col: PgColumn) => (col.keyAsName ? toSnakeCase(col.name) : col.name);
function snapshot(table: PgTable, row: Row): Row {
  const out: Row = {};
  for (const [prop, col] of Object.entries(getTableColumns(table)))
    out[columnName(col)] = row[prop];
  return redact(JSON.parse(JSON.stringify(out))) as Row;
}

const IGNORED_FIELDS = new Set(['rev', 'updated_at']);

interface EventBase {
  action: ActionKind;
  entityId: string;
  projectId?: string | null;
  display?: string | null;
  before?: Row | null;
  after?: Row | null;
  revertMode?: RevertMode;
  /** the recorded change this one restores (06 §2.11) */
  revertOf?: string | null;
  /** one delete or restore that took several rows */
  batchOpId?: string | null;
}
/** What the security audit records is of a known type, so its page and export have a name for it. */
export type EventSpec = EventBase &
  (
    | { category?: 'workflow'; entityType: string }
    | { category: 'security_audit'; entityType: AuditType }
  );

const changedFields = (before: Row, after: Row) =>
  Object.keys({ ...before, ...after }).filter(
    (k) => !IGNORED_FIELDS.has(k) && JSON.stringify(before[k]) !== JSON.stringify(after[k]),
  );

/** Writes one event and returns its id. */
export async function recordEvent(tx: Tx, ctx: ActorCtx, e: EventSpec): Promise<string> {
  const before = e.before ? (redact(e.before) as Row) : null;
  const after = e.after ? (redact(e.after) as Row) : null;
  const changed = before && after ? changedFields(before, after) : null;
  const [row] = await tx
    .insert(events)
    .values({
      workspaceId: ctx.workspaceId,
      eventCategory: e.category ?? 'workflow',
      actionKind: e.action,
      entityType: e.entityType,
      entityId: e.entityId,
      entityDisplay: e.display ?? null,
      scopeType: e.projectId ? 'project' : 'workspace',
      scopeId: e.projectId ?? ctx.workspaceId,
      projectId: e.projectId ?? null,
      actorUserId: ctx.actorUserId,
      clientSource: ctx.clientSource,
      beforeSnapshot: before,
      afterSnapshot: after,
      changedFields: changed,
      revertMode: e.revertMode ?? 'non_revertible',
      revertOfEventId: e.revertOf ?? null,
      batchOpId: e.batchOpId ?? null,
      requestId: ctx.requestId ?? null,
    })
    .returning({ id: events.id });
  return row!.id;
}

const displayOf = (row: Row) =>
  typeof row.name === 'string' ? row.name : typeof row.title === 'string' ? row.title : null;

function eventFor(
  table: PgTable,
  row: Row,
): Pick<EventSpec, 'entityType' | 'entityId' | 'projectId' | 'display'> {
  return {
    entityType: getTableName(table),
    entityId: row.id as string,
    projectId: (row.projectId as string | undefined) ?? null,
    display: displayOf(row),
  };
}

export async function insertRow<T extends TenantTable>(
  tx: Tx,
  ctx: ActorCtx,
  table: T,
  values: Omit<PgInsertValue<T>, 'workspaceId'>,
  o: Displayed = {},
): Promise<InferSelectModel<T>> {
  const rows = (await tx
    .insert(table)
    .values({ ...values, workspaceId: ctx.workspaceId } as PgInsertValue<T>)
    .returning()) as Row[];
  const row = rows[0]!;
  await recordEvent(tx, ctx, {
    action: 'create',
    ...eventFor(table, row),
    ...shownAs(o),
    after: snapshot(table, row),
  });
  return row as InferSelectModel<T>;
}

/** 名字不在这一行里的（种类的名字在它的版本里），操作记录上写什么 */
interface Displayed {
  display?: string | null | undefined;
}
const shownAs = (o: Displayed) => (o.display === undefined ? {} : { display: o.display });

export interface UpdateOptions extends Displayed {
  /** optimistic concurrency: fail with RevConflictError if the row moved on */
  expectedRev?: number;
  /**
   * 版本对不上时，不是同一处的两边都留下，同一处才停下来问（docs/10 §13.4）。几列要一起换的（地址和密钥）、权限和角色
   * 不写它：别人动过就整个停下来
   */
  merge?: true;
  action?: ActionKind;
  /** default: what revert-policy.ts allows for this table and these fields */
  revertMode?: RevertMode;
  revertOf?: string | null;
  batchOpId?: string | null;
}

/** 记账用的列：谁、什么时候动的，不是人写的内容 */
/** 从 `base` 到现在别人改过的，和这次要写的合到一起；两边都改了同一处的，`mine` 为真照这次的，不然抛出来 */
async function mergedPatch(
  tx: Tx,
  table: PgTable,
  now: Row,
  patch: Row,
  base: Row,
  o: { meant: boolean; mine: boolean },
): Promise<Row> {
  const cols = getTableColumns(table);
  const out = { ...patch };
  const fields: ChangedField[] = [];
  for (const [prop, value] of Object.entries(patch)) {
    const field = cols[prop] && columnName(cols[prop]);
    if (!field || value === undefined || is(value, SQL) || BOOKKEEPING.test(field)) continue;
    const [current, mine] = JSON.parse(JSON.stringify([now[prop] ?? null, value])) as unknown[];
    const m = mergeOne(field, { base: base[field], now: current, mine }, o.meant);
    if (m.clash) fields.push({ field, ...m.clash });
    // 日期这类的列不能写回文字，留着别人改的就原样给回去
    if (!sameValue(m.value, mine)) out[prop] = sameValue(m.value, current) ? now[prop] : m.value;
  }
  if (!fields.length || o.mine) return out;
  const names = fields.map((f) => f.field);
  throw new RevConflictError(now.rev as number, {
    ...(await whoChanged(tx, getTableName(table), now.id as string, names)),
    fields,
    names: await namesIn(tx, fields),
  });
}

/** 写之前看这中间别人动过没有；没有就照原样写 */
async function reconciled(
  tx: Tx,
  ctx: ActorCtx,
  table: PgTable,
  now: Row,
  patch: Row,
  opts: UpdateOptions,
): Promise<Row> {
  const id = now.id as string;
  const type = getTableName(table);
  const rev = opts.expectedRev;
  if (rev !== undefined) {
    if (now.rev === rev) return patch;
    const base = opts.merge ? await snapshotAt(tx, type, id, rev) : null;
    if (!base) throw new RevConflictError(now.rev as number, await whoChanged(tx, type, id));
    return mergedPatch(tx, table, now, patch, base, { meant: false, mine: ctx.over === now.rev });
  }
  const base = ctx.asked && (await snapshotBefore(tx, type, id, ctx.asked, ctx.requestId));
  return base ? mergedPatch(tx, table, now, patch, base, { meant: true, mine: false }) : patch;
}

/**
 * 页面上一处内容存在好几行里、没有一个版本号的：页面把打开时看到的（`was`）一起送来，和现在的比。返回这次该写成
 * 什么：没动过的留着别人改的；两边都改了同一处的抛出来
 */
export async function onTopOf<T extends Row>(
  tx: Tx,
  ctx: ActorCtx,
  at: { type: string; id: string; rev?: number; names?: Record<string, string> },
  was: Row | undefined,
  now: Row,
  mine: T,
): Promise<T> {
  if (!was) return mine;
  const out: Row = { ...mine };
  const fields: ChangedField[] = [];
  for (const [field, value] of Object.entries(mine)) {
    if (!(field in was) || value === undefined) continue;
    const m = mergeOne(field, { base: was[field], now: now[field], mine: value }, false);
    out[field] = m.value;
    if (m.clash) fields.push({ field, ...m.clash });
  }
  const rev = at.rev ?? 0;
  if (fields.length && ctx.over !== rev)
    throw new RevConflictError(rev, {
      ...(await whoChanged(tx, at.type, at.id)),
      fields,
      names: { ...(await namesIn(tx, fields)), ...at.names },
    });
  return out as T;
}

export async function updateRow<T extends TenantTable>(
  tx: Tx,
  ctx: ActorCtx,
  table: T,
  id: string,
  patch: Omit<PgUpdateSetSource<T>, 'id' | 'workspaceId' | 'rev'>,
  opts: UpdateOptions = {},
): Promise<InferSelectModel<T>> {
  const found = (await tx
    .select()
    .from(table as PgTable)
    .where(eq(table.id, id))
    .for('update')) as Row[];
  const before = found[0];
  if (!before) throw new NotFoundError(`${getTableName(table)} ${id} not found`);
  const values = await reconciled(tx, ctx, table, before, patch as Row, opts);
  const rows = (await tx
    .update(table)
    .set({ ...values, rev: sql`${table.rev} + 1`, updatedAt: sql`now()` } as never)
    .where(eq(table.id, id))
    .returning()) as Row[];
  const after = rows[0]!;
  const b = snapshot(table, before);
  const a = snapshot(table, after);
  await recordEvent(tx, ctx, {
    action: opts.action ?? 'update',
    ...eventFor(table, after),
    ...shownAs(opts),
    before: b,
    after: a,
    revertMode: opts.revertMode ?? updateRevertMode(getTableName(table), changedFields(b, a)),
    revertOf: opts.revertOf,
    batchOpId: opts.batchOpId,
  });
  return after as InferSelectModel<T>;
}

export interface DeleteOptions extends Displayed {
  expectedRev?: number;
  reason?: string | null;
  /** shared by a parent's delete and its live children (06 §2.11 track A) */
  batchId?: string | null;
  /** written with it */
  patch?: Row;
  /** the create it takes back */
  revertOf?: string;
}

/** Tables with deleted_by / delete_reason / delete_batch_id (revert-policy.ts SOFT_DELETABLE). */
const tracksDeletion = (table: PgTable) => 'deleteBatchId' in getTableColumns(table);

export function softDelete<T extends TenantTable>(
  tx: Tx,
  ctx: ActorCtx,
  table: T,
  id: string,
  o: DeleteOptions = {},
) {
  const who = tracksDeletion(table)
    ? {
        deletedBy: ctx.actorUserId,
        deleteReason: o.reason ?? null,
        deleteBatchId: o.batchId ?? null,
      }
    : {};
  return updateRow(tx, ctx, table, id, { ...o.patch, deletedAt: sql`now()`, ...who } as never, {
    expectedRev: o.expectedRev,
    action: 'soft_delete',
    revertMode: 'soft_undelete',
    revertOf: o.revertOf,
    batchOpId: o.batchId,
    display: o.display,
  });
}

export function restore<T extends TenantTable>(
  tx: Tx,
  ctx: ActorCtx,
  table: T,
  id: string,
  o: { revertOf?: string; batchId?: string | null; patch?: Row } & Displayed = {},
) {
  const who = tracksDeletion(table)
    ? { deletedBy: null, deleteReason: null, deleteBatchId: null }
    : {};
  return updateRow(tx, ctx, table, id, { ...o.patch, deletedAt: null, ...who } as never, {
    action: 'restore',
    revertMode: 'non_revertible',
    revertOf: o.revertOf,
    batchOpId: o.batchId,
    display: o.display,
  });
}

/**
 * Records rows a SECURITY DEFINER function wrote in this transaction (e.g. accepting an invitation),
 * so their audit probes have matching events.
 */
export async function recordWritten(
  tx: Tx,
  ctx: ActorCtx,
  table: PgTable,
  row: Row,
  action: ActionKind = 'create',
): Promise<void> {
  await recordEvent(tx, ctx, { action, ...eventFor(table, row), after: snapshot(table, row) });
}

/** Probes in this database without a matching event (same row, same transaction). */
export async function findUnmatchedProbes(
  tx: Tx,
): Promise<Array<{ table_name: string; row_id: string }>> {
  const r = await tx.execute<{ table_name: string; row_id: string }>(sql`
    select p.table_name, p.row_id from audit_probe p
    where not exists (select 1 from events e where e.entity_id = p.row_id and e.txid = p.txid)`);
  return r.rows;
}

/**
 * Creates a workspace with `userId` as its first member (app_create_workspace, which also enters it)
 * and records both rows. Returns the actor context for the rest of the transaction.
 */
export async function createWorkspace(
  tx: Tx,
  userId: string,
  w: { kind: 'personal' | 'organization'; slug: string; name: string },
  clientSource: ActorCtx['clientSource'] = 'api',
): Promise<ActorCtx> {
  const r = await tx.execute<{ id: string }>(
    sql`select app_create_workspace(${userId}::uuid, ${w.kind}, ${w.slug}, ${w.name}) as id`,
  );
  const ctx: ActorCtx = { workspaceId: r.rows[0]!.id, actorUserId: userId, clientSource };
  const [ws] = (await tx
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, ctx.workspaceId))) as Row[];
  const [member] = (await tx
    .select()
    .from(workspaceMembers)
    .where(eq(workspaceMembers.workspaceId, ctx.workspaceId))) as Row[];
  await recordEvent(tx, ctx, {
    action: 'create',
    ...eventFor(workspaces, ws!),
    after: snapshot(workspaces, ws!),
  });
  await recordEvent(tx, ctx, {
    action: 'create',
    ...eventFor(workspaceMembers, member!),
    after: snapshot(workspaceMembers, member!),
  });
  // the five built-in roles (06 §2.3); the creator holds the owner role workspace-wide
  let owner = '';
  for (const r of BUILTIN_ROLES) {
    const row = await insertRow(tx, ctx, roles, {
      key: r.key,
      isBuiltin: true,
      isOwner: r.is_owner,
    });
    if (r.is_owner) owner = row.id;
  }
  await insertRow(tx, ctx, roleBindings, { userId, roleId: owner, scopeType: 'workspace' });
  // 每个工作空间一个团队同事（06 §16.18.2）
  await tx
    .insert(aiAgentProfiles)
    .values({
      workspaceId: ctx.workspaceId,
      kind: 'team',
      displayName: '',
      settings: defaultTeamAgentSettings(DEFAULT_TRIAGE_LABEL_KEYS.map((k) => tr(k))),
      status: 'active',
    })
    .onConflictDoNothing();
  return ctx;
}
