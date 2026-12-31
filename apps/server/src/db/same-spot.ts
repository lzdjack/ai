// 两边同时改（docs/10 §13.4）：改的不是同一处，两个都留下；是同一处就停下来，说清楚谁改的、现在是什么。`events` 里
// 存着每一版的样子，照它看出这中间别人改了哪几处。
import { canonicalJson } from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from './client.ts';
import { events } from './events.ts';
import { redact, SECRET_KEY } from './redact.ts';
import { actionRuns, users } from './schema/index.ts';

type Row = Record<string, unknown>;

/** 两边都改了的一处；里面是一组设置的，只留两边不一样的几项 */
export interface ChangedField {
  field: string;
  now: unknown;
  mine: unknown;
}
/** 后到的人看到的 */
export interface JustChanged {
  /** 谁改的；系统改的、说不清是谁的为空 */
  by: string | null;
  at: string | null;
  /** 只在能选「改成我写的」时才有 */
  fields?: ChangedField[];
  /** 两边的内容里提到的人 */
  names?: Record<string, string>;
}

const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** The people a change mentions by id, as names (who reviews, who releases). */
export async function namesIn(tx: Tx, changes: unknown): Promise<Record<string, string>> {
  const ids = [...new Set(JSON.stringify(changes).match(UUIDS) ?? [])];
  if (!ids.length) return {};
  const rows = await tx
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(inArray(users.id, ids));
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}

/** 键的先后不算不一样：库里存的和这次写的顺序会不同 */
export const sameValue = (a: unknown, b: unknown) =>
  canonicalJson(a ?? null) === canonicalJson(b ?? null);
const isGroup = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

/** 谁、几点记的：跟着这一次写，不算两边都改了 */
export const BOOKKEEPING = /_(at|by)$/;

/** 这一处最后写成什么；`clash` 是两边都改了、又不一样的 */
interface Merged {
  value: unknown;
  clash?: { now: unknown; mine: unknown };
}

/**
 * base 是动手之前的样子，从 `events` 里来，密文遮掉了：这样的看不出别人动过没有，不一样就算两边都改了，也不把内容说
 * 出去。`meant` 为真：说了要改成这样（AI 照人说的做），和 base 一样也算要改；不然没动过的就留着别人改的
 */
export function mergeOne(
  key: string,
  v: { base: unknown; now: unknown; mine: unknown },
  meant: boolean,
): Merged {
  const { base, now, mine } = v;
  if (sameValue(mine, now) || BOOKKEEPING.test(key) || (now == null && base == null))
    return { value: mine };
  if (SECRET_KEY.test(key)) return { value: mine, clash: { now: null, mine: null } };
  if (isGroup(now) && isGroup(mine) && (isGroup(base) || base == null)) {
    const out: Row = {};
    const clash = { now: {} as Row, mine: {} as Row };
    for (const k of new Set([...Object.keys(now), ...Object.keys(mine)])) {
      const m = mergeOne(k, { base: (base as Row | null)?.[k], now: now[k], mine: mine[k] }, meant);
      if (m.value !== undefined) out[k] = m.value;
      if (!m.clash) continue;
      clash.now[k] = m.clash.now ?? null;
      clash.mine[k] = m.clash.mine ?? null;
    }
    return Object.keys(clash.now).length ? { value: out, clash } : { value: out };
  }
  if (sameValue(redact(now), base)) return { value: mine };
  if (!meant && sameValue(redact(mine), base)) return { value: now };
  return { value: mine, clash: { now: redact(now), mine: redact(mine) } };
}

const entity = (type: string, id: string) =>
  and(eq(events.entityType, type), eq(events.entityId, id));

/** 这一行在第 `rev` 版时的样子；没有留下记录的为空 */
export async function snapshotAt(tx: Tx, type: string, id: string, rev: number) {
  const at = (side: 'after' | 'before') =>
    sql`(${side === 'after' ? events.afterSnapshot : events.beforeSnapshot} ->> 'rev')::int = ${rev}`;
  const [e] = await tx
    .select({ before: events.beforeSnapshot, after: events.afterSnapshot })
    .from(events)
    .where(and(entity(type, id), or(at('after'), at('before'))))
    .orderBy(desc(events.seq))
    .limit(1);
  const all = [e?.after, e?.before] as (Row | null | undefined)[];
  return all.find((x) => x?.rev === rev) ?? null;
}

/** 那句话之后，别人第一次动它之前的样子；没人动过的为空。自己这个会话里做的不算，系统自己记的也不算 */
export async function snapshotBefore(
  tx: Tx,
  type: string,
  id: string,
  asked: NonNullable<ActorCtx['asked']>,
  /** 正在做的这一次：它自己先写的不算 */
  requestId: string | undefined,
) {
  const [e] = await tx
    .select({ before: events.beforeSnapshot })
    .from(events)
    .leftJoin(actionRuns, eq(sql`${actionRuns.id}::text`, events.requestId))
    .where(
      and(
        entity(type, id),
        isNotNull(events.actorUserId),
        isNotNull(events.beforeSnapshot),
        sql`${events.createdAt} > ${asked.at.toISOString()}::timestamptz`,
        requestId ? sql`${events.requestId} is distinct from ${requestId}` : undefined,
        or(isNull(actionRuns.sessionId), ne(actionRuns.sessionId, asked.sessionId)),
      ),
    )
    .orderBy(events.seq)
    .limit(1);
  return (e?.before as Row | undefined) ?? null;
}

/** 最近一次是谁、几点改的；说了哪几处，就找动过这几处的那一次 */
export async function whoChanged(
  tx: Tx,
  type: string,
  id: string,
  fields: string[] = [],
): Promise<Pick<JustChanged, 'by' | 'at'>> {
  const touched = fields.length
    ? sql`${events.changedFields} && ${sql`array[${sql.join(
        fields.map((f) => sql`${f}`),
        sql`, `,
      )}]::text[]`}`
    : undefined;
  const [e] = await tx
    .select({ by: users.displayName, at: events.createdAt })
    .from(events)
    .leftJoin(users, eq(users.id, events.actorUserId))
    .where(and(entity(type, id), touched))
    .orderBy(desc(events.seq))
    .limit(1);
  return { by: e?.by ?? null, at: e?.at.toISOString() ?? null };
}
