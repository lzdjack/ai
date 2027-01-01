// 填一个团队自己加的字段（docs/10 §8.5）。页面、AI、撤回都从这里写；谁能改由操作统一先查（actions/run.ts）。
import {
  canonicalJson,
  type ItemField,
  type ItemFieldChanged,
  type ItemFieldGiven,
} from '@cloudcraft/core-protocol';
import type { ActorCtx, Tx } from '../db/client.ts';
import { tickets } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { whoSet } from '../repo/item-field-repo.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { checked, fieldOn, valueText } from './item-field-service.ts';
import { kindIn, kindsNow } from './item-kind-service.ts';
import { publishTicket } from './supplement-service.ts';

type Ticket = typeof tickets.$inferSelect;
const alike = (a: ItemFieldGiven, b: ItemFieldGiven) => canonicalJson(a) === canonicalJson(b);
const nowOf = (t: Ticket, key: string): ItemFieldGiven => t.itemFields[key] ?? null;

export interface FieldGiven {
  field: string;
  value: ItemFieldGiven;
  /** 页面上看到的；和现在的不一样就是别人刚改过 */
  was?: ItemFieldGiven | undefined;
}

/** 是哪个字段，从什么改成什么；不能改就说为什么 */
export async function toSet(tx: Tx, userId: string, t: Ticket, a: FieldGiven) {
  const f = await fieldOn(tx, t.kind, a.field);
  const now = nowOf(t, f.key);
  if (a.was !== undefined && !alike(a.was, now))
    throw new ApiFailure(409, 'item_field.changed', {
      by: (await whoSet(tx, t.id, f.key)) ?? tr('item_field.someone'),
      name: f.name,
      value: now,
      text: await valueText(tx, f, now),
    } satisfies ItemFieldChanged);
  const to = await checked(tx, { userId, projectId: t.projectId }, f, a.value, now);
  if (alike(to, now)) throw new ApiFailure(409, 'item_field.same', { name: f.name });
  return { f, now, to };
}

async function store(tx: Tx, ctx: ActorCtx, t: Ticket, f: ItemField, to: ItemFieldGiven) {
  const all = { ...t.itemFields };
  if (to === null) delete all[f.key];
  else all[f.key] = to;
  const row = await updateRow(tx, ctx, tickets, t.id, { itemFields: all } as never);
  await publishTicket(tx, ctx, row);
}

export interface FieldDone {
  key: string;
  field_name: string;
  from: ItemFieldGiven;
  value: ItemFieldGiven;
  to: string;
}
export async function setField(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  a: FieldGiven,
): Promise<FieldDone> {
  const { f, now, to } = await toSet(tx, userId, t, a);
  await store(tx, ctx, t, f, to);
  return {
    key: f.key,
    field_name: f.name,
    from: now,
    value: to,
    to: (await valueText(tx, f, to)) || tr('ai.card.empty'),
  };
}

/** 写回原来的：现在不是那次填的、字段去掉了、单子换了种类，就不动 */
export async function undoSetField(tx: Tx, ctx: ActorCtx, t: Ticket, done: FieldDone) {
  const f = kindIn(await kindsNow(tx), t.kind, true).item_fields.find((x) => x.key === done.key);
  if (!f || f.off || !alike(nowOf(t, done.key), done.value))
    throw new ApiFailure(409, 'action.changed_since', { name: done.field_name });
  await store(tx, ctx, t, f, done.from);
}
