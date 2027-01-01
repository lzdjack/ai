// 事项的种类（docs/10 §8.7、§8.9）：一种一行，每次改存一整份新的一版。
import type { ItemKindSpec } from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { withAllProjects, type ActorCtx, type Orm, type Tx } from '../db/client.ts';
import {
  itemKinds,
  itemKindVersions,
  roleBindings,
  roles,
  tickets,
  users,
} from '../db/schema/index.ts';
import { insertRow, recordEvent, restore, softDelete, updateRow } from '../db/write.ts';

export type KindRow = typeof itemKinds.$inferSelect;
export type KindVersion = typeof itemKindVersions.$inferSelect;

/** 加、改种类一个一个来：名字、开头字母不重复和最多几种，都要看着全部的来定 */
export const lockKinds = (tx: Tx, ws: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('item_kinds'), hashtext(${ws}))`);

/** 建事项、换种类：到提交以前，这几种不会被停用、删掉。别的人照样能同时建 */
export const holdKinds = (tx: Tx, ws: string) =>
  tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext('item_kinds'), hashtext(${ws}))`);

/** 改过的、团队加的，删掉的也在；带上现在这一版、前一版和谁存的 */
export function kindRows(tx: Tx | Orm) {
  const before = alias(itemKindVersions, 'before');
  return tx
    .select({ row: itemKinds, v: itemKindVersions, before: before.spec, by: users.displayName })
    .from(itemKinds)
    .leftJoin(
      itemKindVersions,
      and(
        eq(itemKindVersions.itemKindId, itemKinds.id),
        eq(itemKindVersions.versionNo, itemKinds.currentVersionNo),
      ),
    )
    .leftJoin(
      before,
      and(
        eq(before.itemKindId, itemKinds.id),
        eq(before.versionNo, sql`${itemKinds.currentVersionNo} - 1`),
      ),
    )
    .leftJoin(users, eq(users.id, itemKindVersions.createdBy))
    .orderBy(asc(itemKinds.createdAt), asc(itemKinds.id));
}

/** 新的在前；多取一条看还有没有 */
export const versionRows = (tx: Tx, id: string, below: number | undefined, limit: number) =>
  tx
    .select({ v: itemKindVersions, by: users.displayName })
    .from(itemKindVersions)
    .innerJoin(users, eq(users.id, itemKindVersions.createdBy))
    .where(
      and(
        eq(itemKindVersions.itemKindId, id),
        below === undefined ? undefined : lt(itemKindVersions.versionNo, below),
      ),
    )
    .orderBy(desc(itemKindVersions.versionNo))
    .limit(limit);

export async function versionSpec(tx: Tx, id: string, no: number) {
  const [v] = await tx
    .select({ spec: itemKindVersions.spec })
    .from(itemKindVersions)
    .where(and(eq(itemKindVersions.itemKindId, id), eq(itemKindVersions.versionNo, no)));
  return v?.spec;
}

/** 还能从回收站恢复的；合到别的里、换到别处重建的不会再回来 */
const inBin = (days: number) =>
  sql`${tickets.deletedAt} > now() - make_interval(days => ${days}) and not ${tickets.contextMeta} ?| array['merged_into', 'moved_to']`;

/** 每一种用着几张、没做完几张、回收站里没做完的几张：看不见的项目里的也算，只给数字 */
export async function kindCounts(tx: Tx, recycleDays: number, kind?: string) {
  const rows = await withAllProjects(tx, () =>
    tx
      .select({
        kind: tickets.kind,
        used: sql<number>`(count(*) filter (where ${tickets.deletedAt} is null))::int`,
        open: sql<number>`(count(*) filter (where ${tickets.deletedAt} is null and ${tickets.status} <> 'done'))::int`,
        binned: sql<number>`(count(*) filter (where ${inBin(recycleDays)} and ${tickets.status} <> 'done'))::int`,
      })
      .from(tickets)
      .where(kind ? eq(tickets.kind, kind) : undefined)
      .groupBy(tickets.kind),
  );
  return new Map(rows.map((r) => [r.kind, r]));
}

/** 每个字段几张单填过：看不见的项目里的也算，只给数字；删掉的单不算 */
export async function fieldCounts(tx: Tx, keys: readonly string[]): Promise<Map<string, number>> {
  if (!keys.length) return new Map();
  const { rows } = await withAllProjects(tx, () =>
    tx.execute<{ key: string; n: number }>(sql`
      select k.key, count(*)::int as n
      from ${tickets} t cross join lateral jsonb_object_keys(t.item_fields) k(key)
      where t.deleted_at is null and t.item_fields <> '{}'::jsonb
        and k.key = any(${sql.param([...keys])}::text[])
      group by 1`),
  );
  return new Map(rows.map((r) => [r.key, r.n]));
}

/** 没做完的，正在看的人看得见的那几张 */
export const openOfKind = (tx: Tx, kind: string, limit: number) =>
  tx
    .select({ id: tickets.id, no: tickets.no })
    .from(tickets)
    .where(and(isNull(tickets.deletedAt), eq(tickets.kind, kind), ne(tickets.status, 'done')))
    .orderBy(asc(tickets.seqNo))
    .limit(limit);

/** 有没有外部编号用这几个字母开头，例如 OKR-412；看不见的项目里的、删掉的也算 */
export async function outsidePrefix(tx: Tx, prefix: string): Promise<boolean> {
  const rows = await withAllProjects(tx, () =>
    tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(sql`${tickets.externalKey} ~* ${`^${prefix}-?[0-9]`}`)
      .limit(1),
  );
  return rows.length > 0;
}

/** 下一张事项的数字，只看不取 */
export async function peekTicketNo(tx: Tx): Promise<number> {
  const r = await tx.execute<{ n: number }>(
    sql`select next_val::int as n from workspace_counters where counter_type = 'ticket'`,
  );
  return r.rows[0]?.n ?? 1;
}

/** 这个人现在有的角色：整个空间的，加上这个项目的；没说哪个项目就看所有项目的 */
export async function rolesHeld(tx: Tx, userId: string, projectId?: string): Promise<Set<string>> {
  const rows = await tx
    .select({ id: roles.id })
    .from(roleBindings)
    .innerJoin(roles, and(eq(roles.id, roleBindings.roleId), isNull(roles.deletedAt)))
    .where(
      and(
        eq(roleBindings.userId, userId),
        eq(roleBindings.effect, 'allow'),
        isNull(roleBindings.deletedAt),
        sql`(${roleBindings.expiresAt} is null or ${roleBindings.expiresAt} > now())`,
        projectId
          ? sql`(${roleBindings.scopeType} = 'workspace' or (${roleBindings.scopeType} = 'project' and ${roleBindings.scopeId} = ${projectId}))`
          : undefined,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** 能选的角色；删掉的不在 */
export const liveRoles = (tx: Tx, ids?: readonly string[]) =>
  tx
    .select({ id: roles.id, key: roles.key, name: roles.name })
    .from(roles)
    .where(and(isNull(roles.deletedAt), ids ? inArray(roles.id, [...ids]) : undefined))
    .orderBy(asc(roles.createdAt));

/** 第一次动自带的种类、或者新加一种：先有这一行 */
export async function addRow(
  tx: Tx,
  ctx: ActorCtx,
  kind: string | null,
  { name, prefix }: ItemKindSpec,
): Promise<KindRow> {
  const id = crypto.randomUUID();
  return insertRow(tx, ctx, itemKinds, { id, kind: kind ?? id, prefix }, { display: name });
}

/** 存成新的一版，这一行指向它 */
export async function addVersion(
  tx: Tx,
  ctx: ActorCtx,
  row: KindRow,
  spec: ItemKindSpec,
  origin: KindVersion['origin'],
  was: ItemKindSpec | null,
): Promise<KindRow> {
  const versionNo = row.currentVersionNo + 1;
  await tx.insert(itemKindVersions).values({
    workspaceId: ctx.workspaceId,
    itemKindId: row.id,
    versionNo,
    spec,
    origin,
    createdBy: ctx.actorUserId!,
  });
  const [now] = await tx
    .update(itemKinds)
    .set({
      currentVersionNo: versionNo,
      prefix: spec.prefix,
      rev: row.rev + 1,
      updatedAt: new Date(),
    })
    .where(eq(itemKinds.id, row.id))
    .returning();
  await recordEvent(tx, ctx, {
    entityType: 'item_kinds',
    entityId: row.id,
    action: 'update',
    display: spec.name,
    before: was && { ...was, version_no: row.currentVersionNo },
    after: { ...spec, version_no: versionNo },
  });
  return now!;
}

export const switchRow = (tx: Tx, ctx: ActorCtx, row: KindRow, off: boolean, name: string) =>
  updateRow(tx, ctx, itemKinds, row.id, { off } as never, { display: name });

export const removeRow = (tx: Tx, ctx: ActorCtx, row: KindRow, name: string) =>
  softDelete(tx, ctx, itemKinds, row.id, { display: name });

export const putBackRow = (tx: Tx, ctx: ActorCtx, id: string, name: string) =>
  restore(tx, ctx, itemKinds, id, { display: name });
