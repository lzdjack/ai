// 按相关性挑记住的（docs/06 §16.20.1 第 14 条）：个人记忆、修单、对话背景、recall 共用一套挑法。
import { sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';

export interface Pickable {
  id: string;
  text: string;
  updatedAt: Date;
}

export interface Picked<T> {
  /** 最近更新的：不看这句话，背景里放在固定的那段，不冲掉提示缓存 */
  recent: T[];
  /** 按这句话挑出来的 */
  matched: T[];
}

const byId = (a: Pickable, b: Pickable) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const newest = (a: Pickable, b: Pickable) =>
  b.updatedAt.getTime() - a.updatedAt.getTime() || byId(a, b);

/** 每条和这段话有多像（pg_bigm，0～1），按编号取 */
async function similarities(tx: Tx | Orm, items: readonly Pickable[], text: string) {
  const { rows } = await tx.execute<{ id: string; s: number }>(sql`
    select x->>'id' as id, bigm_similarity(x->>'text', ${text})::float8 as s
      from jsonb_array_elements(${JSON.stringify(items.map(({ id, text: t }) => ({ id, text: t })))}::jsonb) x`);
  return new Map(rows.map((r) => [r.id, r.s]));
}

/** 最像这段话的几条，像的在前，同分按编号；一点都不像的不给 */
export async function mostSimilar<T extends Pickable>(
  tx: Tx | Orm,
  items: readonly T[],
  text: string,
  limit: number,
): Promise<T[]> {
  if (!items.length || !text.trim() || limit <= 0) return [];
  const score = await similarities(tx, items, text);
  const of = (x: T) => score.get(x.id) ?? 0;
  return items
    .filter((x) => of(x) > 0)
    .sort((a, b) => of(b) - of(a) || byId(a, b))
    .slice(0, limit);
}

/** 总数不超过上限全带；超过时三分之一给最近更新的，其余按像不像挑，挑不满再用最近的补 */
export async function pickRelevant<T extends Pickable>(
  tx: Tx | Orm,
  items: readonly T[],
  text: string,
  limit: number,
): Promise<Picked<T>> {
  const sorted = [...items].sort(newest);
  if (sorted.length <= limit) return { recent: sorted, matched: [] };
  if (limit <= 0) return { recent: [], matched: [] };
  const recent = sorted.slice(0, Math.floor(limit / 3));
  const rest = sorted.slice(recent.length);
  const want = limit - recent.length;
  const matched = await mostSimilar(tx, rest, text, want);
  const taken = new Set(matched.map((x) => x.id));
  for (const x of rest) {
    if (matched.length >= want) break;
    if (!taken.has(x.id)) matched.push(x);
  }
  return { recent, matched };
}
