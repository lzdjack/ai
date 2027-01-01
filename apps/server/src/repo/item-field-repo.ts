// 事项上填的团队字段怎么查、怎么数、谁改的（docs/10 §8.5）。内容在 `tickets.item_fields`，键是字段的编号，没填的没有键。
import type { ItemField, ItemFieldFilter } from '@cloudcraft/core-protocol';
import { and, desc, eq, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { events } from '../db/events.ts';

import { tickets, users } from '../db/schema/index.ts';
import { like } from './search-repo.ts';

const at = (key: string) => sql`${tickets.itemFields} ->> ${key}::text`;
const holds = (key: string, v: unknown) =>
  sql`${tickets.itemFields} @> ${JSON.stringify({ [key]: v })}::jsonb`;
/** 填了没有：`?` 用不上 jsonb_path_ops 的索引，所以总是和种类一起查 */
export const filled = (key: string) => sql`jsonb_exists(${tickets.itemFields}, ${key}::text)`;

function one(f: ItemField, c: Pick<ItemFieldFilter, 'op' | 'value'>): SQL {
  switch (c.op) {
    case 'none':
      return sql`not ${filled(f.key)}`;
    case 'is':
      return holds(f.key, f.type === 'many' ? [c.value] : f.type === 'number' ? +c.value : c.value);
    case 'has':
      return sql`${at(f.key)} ilike ${like(c.value)}`;
    default: {
      const than = sql.raw(c.op === 'from' ? '>=' : '<=');
      return f.type === 'number'
        ? sql`(${at(f.key)})::numeric ${than} ${c.value}::numeric`
        : sql`${at(f.key)} collate "C" ${than} ${c.value}`;
    }
  }
}

/** 一个字段的几个条件：两头的范围一起算，别的是「或」 */
export function fieldWhere(
  f: ItemField,
  kind: string,
  cs: readonly Pick<ItemFieldFilter, 'op' | 'value'>[],
): SQL {
  const range = cs.filter((c) => c.op === 'from' || c.op === 'to').map((c) => one(f, c));
  const rest = cs.filter((c) => c.op !== 'from' && c.op !== 'to').map((c) => one(f, c));
  return and(eq(tickets.kind, kind), or(...(range.length ? [and(...range)!] : []), ...rest))!;
}

/** 能选的几个字段，每个值几张；带上没填的。看得见的才算 */
export async function valueCounts(tx: Tx, kind: string, fields: readonly ItemField[]) {
  const mine = and(eq(tickets.kind, kind), isNull(tickets.deletedAt));
  const keys = fields.map((f) => f.key);
  const [all] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(tickets)
    .where(mine);
  const { rows } = keys.length
    ? await tx.execute<{ key: string; id: string | null; n: number }>(sql`
        with f as (
          select ${tickets.id} as id, e.key, e.value
          from ${tickets} cross join lateral jsonb_each(${tickets.itemFields}) e
          where ${mine} and ${tickets.itemFields} <> '{}'::jsonb
            and e.key = any(${sql.param(keys)}::text[]))
        select key, null as id, count(*)::int as n from f group by key
        union all
        select f.key, v.id, count(*)::int from f cross join lateral (
          select jsonb_array_elements_text(
            case when jsonb_typeof(f.value) = 'array' then f.value else '[]'::jsonb end) as id
          union all
          select f.value #>> '{}' where jsonb_typeof(f.value) = 'string') v
        where f.key = any(${sql.param(pickable(fields))}::text[])
        group by 1, 2`)
    : { rows: [] };
  const of = (key: string, id: string | null) =>
    rows.find((r) => r.key === key && r.id === id)?.n ?? 0;
  return {
    of,
    none: (key: string) => (all?.n ?? 0) - of(key, null),
    ids: (key: string) => rows.flatMap((r) => (r.key === key && r.id !== null ? [r.id] : [])),
  };
}
const pickable = (fields: readonly ItemField[]) =>
  fields.filter((f) => ['one', 'many', 'person'].includes(f.type)).map((f) => f.key);

/** 最近一次是谁改的这个字段；系统改的、说不清的为空 */
export async function whoSet(tx: Tx, ticketId: string, key: string): Promise<string | null> {
  const side = (s: typeof events.beforeSnapshot | typeof events.afterSnapshot) =>
    sql`${s} -> 'item_fields' -> ${key}::text`;
  const [e] = await tx
    .select({ by: users.displayName })
    .from(events)
    .leftJoin(users, eq(users.id, events.actorUserId))
    .where(
      and(
        eq(events.entityType, 'tickets'),
        eq(events.entityId, ticketId),
        isNotNull(events.afterSnapshot),
        sql`${events.changedFields} && array['item_fields']::text[]`,
        sql`${side(events.beforeSnapshot)} is distinct from ${side(events.afterSnapshot)}`,
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return e?.by ?? null;
}

/** 填着的人叫什么：已经不在这里的也写得出名字 */
export async function peopleNamed(
  tx: Tx | Orm,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await tx
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(sql`${users.id} = any(${sql.param([...new Set(ids)])}::uuid[])`);
  return new Map(rows.map((r) => [r.id, r.name]));
}
