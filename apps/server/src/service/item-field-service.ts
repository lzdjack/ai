// 事项上团队自己加的字段（docs/10 §8.5）：给人看的写法、填的东西对不对、按它筛。写进去在 item-field-write.ts。
import {
  FIELD_CONDITIONS_MAX,
  FIELD_FILTERS_MAX,
  FIELD_LINK_MAX,
  FIELD_TEXT_MAX,
  fieldFilterOf,
  fieldsOn,
  grants,
  isPickable,
  optionsOn,
  type ItemFieldOption,
  type ItemField,
  type ItemFieldFilter,
  type ItemFieldFilters,
  type ItemFieldGiven,
  type ItemFieldShown,
  type ItemFieldValue,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { Db, Orm, Tx } from '../db/client.ts';
import { tickets } from '../db/schema/index.ts';
import { fieldWhere, filled, peopleNamed, valueCounts } from '../repo/item-field-repo.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { editRefusal, kindIn, kindsNow, type Kind } from './item-kind-service.ts';
import { membersSeeing, namedIn, personNamed } from './named.ts';

type Ticket = typeof tickets.$inferSelect;
type Filled = Pick<Ticket, 'kind' | 'itemFields'>;
export const ASSIGN = 'core:tickets:assign';
/** 给 AI 看的一共最多多少字 */
const TEXT_CHARS = 4000;

// ---------- 给人看 ----------

const peopleIn = (rows: readonly Filled[], all: readonly ItemField[]) =>
  all.flatMap((f) =>
    f.type === 'person'
      ? rows.flatMap((r) => (typeof r.itemFields[f.key] === 'string' ? [r.itemFields[f.key]] : []))
      : [],
  ) as string[];

/** 一个值写成给人看的字；去掉了的选项照样写得出 */
function textOf(f: ItemField, v: ItemFieldGiven | undefined, people: Map<string, string>): string {
  if (v == null) return '';
  if (Array.isArray(v) || f.options)
    return [v]
      .flat()
      .flatMap((id) => f.options?.find((o) => o.id === id)?.text ?? [])
      .join(tr('ob.list_sep'));
  if (f.type === 'person') return people.get(String(v)) ?? tr('item_field.person_gone');
  return String(v);
}
export const valueText = async (tx: Tx, f: ItemField, v: ItemFieldGiven) =>
  textOf(f, v, f.type === 'person' && v ? await peopleNamed(tx, [String(v)]) : new Map());

/** 这张单上选着、后来去掉了的选项 */
const goneOf = (f: ItemField, v: ItemFieldGiven | undefined) =>
  (f.options ?? []).filter((o) => o.off && [v].flat().includes(o.id));

const shownOf = (f: ItemField, r: Filled, people: Map<string, string>): ItemFieldShown => {
  const value = r.itemFields[f.key] ?? null;
  const gone = goneOf(f, value).map(({ id, text }) => ({ id, text }));
  return {
    key: f.key,
    name: f.name,
    type: f.type,
    required: f.required,
    value,
    text: textOf(f, value, people),
    ...(gone.length ? { gone } : {}),
  };
};

const fieldsOf = async (tx: Tx | Orm, kind: string) =>
  fieldsOn((await kindsNow(tx)).find((k) => k.kind === kind)?.item_fields ?? []);

/** 这一种现在有的字段，这张单各填了什么 */
export async function shownFields(tx: Tx | Orm, t: Filled): Promise<ItemFieldShown[]> {
  const all = await fieldsOf(tx, t.kind);
  const people = await peopleNamed(tx, peopleIn([t], all));
  return all.map((f) => shownOf(f, t, people));
}
/** 填了的那几样，名字和文字 */
export const filledFields = async (tx: Tx | Orm, t: Filled) =>
  (await shownFields(tx, t)).flatMap(({ name, text }) => (text ? [{ name, text }] : []));

/** 列表上每张显示的那几样；`keysOf` 说哪一种显示哪几样 */
export async function listedFields(
  tx: Tx,
  rows: readonly (Filled & { id: string })[],
  keysOf: (kind: string) => readonly string[],
): Promise<Map<string, { key: string; name: string; text: string }[]>> {
  const kinds = await kindsNow(tx);
  const on = new Map(
    kinds.map((k) => {
      const all = fieldsOn(k.item_fields);
      return [k.kind, keysOf(k.kind).flatMap((key) => all.find((f) => f.key === key) ?? [])];
    }),
  );
  const people = await peopleNamed(
    tx,
    rows.flatMap((r) => peopleIn([r], on.get(r.kind) ?? [])),
  );
  return new Map(
    rows.map((r) => [
      r.id,
      (on.get(r.kind) ?? []).flatMap((f) => {
        const text = textOf(f, r.itemFields[f.key], people);
        return text ? [{ key: f.key, name: f.name, text }] : [];
      }),
    ]),
  );
}

/** 给 AI 看的：一行一样。是人填的字，和原单的正文一样当外面来的内容 */
export async function itemFieldsText(tx: Tx | Orm, t: Filled): Promise<string> {
  const text = (await filledFields(tx, t)).map((x) => `${x.name}: ${x.text}`).join('\n');
  return text.length > TEXT_CHARS ? `${text.slice(0, TEXT_CHARS)}\n…` : text;
}

/** 这个人为什么不能改；能改是空的。先看权限，再看这一种谁能改 */
export async function whyNotChange(
  tx: Tx,
  userId: string,
  t: Pick<Ticket, 'kind' | 'projectId'>,
): Promise<string | null> {
  if (!grants(await permissionsOf(tx, userId, t.projectId), ASSIGN)) return tr('ly.item_no_right');
  const no = await editRefusal(tx, userId, t);
  return no ? tr(`error.${no.code}`, no.data as Record<string, string>) : null;
}

// ---------- 填的对不对 ----------

/** 说的是哪个字段：名字或编号；去掉了的说清楚 */
export function fieldIn(k: Kind, said: string): ItemField {
  const on = fieldsOn(k.item_fields);
  const name = said.trim().toLowerCase();
  const gone = k.item_fields.find(
    (f) => f.off && (f.key === said || f.name.toLowerCase() === name),
  );
  if (gone && !on.some((f) => f.name.toLowerCase() === name))
    throw new ApiFailure(409, 'item_field.off', { name: gone.name });
  if (!on.length) throw new ApiFailure(404, 'item_field.none', { name: k.name });
  return namedIn(
    on.map((f) => ({ ...f, id: f.key })),
    said,
    'item_field.named',
  );
}
export const fieldOn = async (tx: Tx, kind: string, said: string) =>
  fieldIn(kindIn(await kindsNow(tx), kind, true), said);

const NUMBER = /^-?\d{1,15}(\.\d{1,6})?$/;
const asNumber = (v: unknown) => {
  const text = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  return NUMBER.test(text) ? Number(text) : null;
};
/** 真有这一天的 */
const asDay = (v: unknown) => {
  const text = typeof v === 'string' ? v.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const d = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(text) ? text : null;
};
/** 只收能直接打开的网址；带着账号密码的不收。只存下来，不去打开它 */
const asLink = (v: unknown) => {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v.trim());
    const ok = ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password;
    return ok && u.href.length <= FIELD_LINK_MAX ? u.href : null;
  } catch {
    return null;
  }
};

const optionIn = (f: ItemField, said: string, kept: ItemFieldOption[] = []) =>
  namedIn(
    [...optionsOn(f), ...kept].map((o) => ({ id: o.id, name: o.text })),
    said,
    'item_field.option',
  ).id;

/**
 * 照字段是哪一种查一遍，换成存的样子；空的是清掉。人只能是看得见这个项目的成员。
 * `now` 是现在填着的：选几个时，原来选着、后来去掉了的选项可以留着
 */
export async function checked(
  tx: Tx,
  who: { userId: string; projectId: string },
  f: ItemField,
  given: ItemFieldGiven,
  now?: ItemFieldGiven,
): Promise<ItemFieldValue | null> {
  const bad = (why: string, more: object = {}) =>
    new ApiFailure(422, `item_field.${why}`, { name: f.name, ...more });
  const many = f.type === 'many';
  if (Array.isArray(given) && !many) throw bad('one_only');
  const empty =
    given === null || (typeof given === 'string' && !given.trim()) || [given].flat().length === 0;
  if (empty) {
    if (f.required) throw bad('required');
    return null;
  }
  if (many) {
    const kept = goneOf(f, now);
    const ids = [given].flat().map((x) => optionIn(f, String(x), kept));
    return (f.options ?? []).flatMap((o) => (ids.includes(o.id) ? [o.id] : []));
  }
  switch (f.type) {
    case 'number': {
      const n = asNumber(given);
      if (n === null) throw bad('not_number');
      return n;
    }
    case 'date': {
      const day = asDay(given);
      if (!day) throw bad('not_date');
      return day;
    }
    case 'link': {
      const link = asLink(given);
      if (!link) throw bad('not_link');
      return link;
    }
    case 'one':
      return optionIn(f, String(given));
    case 'person':
      return personNamed(tx, who.userId, who.projectId, String(given), 'item_field.person');
    default: {
      const text = String(given).trim();
      if (text.length > FIELD_TEXT_MAX) throw bad('too_long', { max: FIELD_TEXT_MAX });
      return text;
    }
  }
}

/** 「成员」能选谁 */
export const fieldPeople = (db: Db, userId: string, ws: string, ticketId: string) =>
  inWorkspace(db, userId, ws, async (tx) => {
    const [t] = await tx
      .select({ kind: tickets.kind, projectId: tickets.projectId })
      .from(tickets)
      .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)));
    if (!t) throw new ApiFailure(404, 'ticket.not_found');
    const items = (await whyNotChange(tx, userId, t)) ? [] : await membersSeeing(tx, t.projectId);
    return { items, next_cursor: null, has_more: false as const };
  });

// ---------- 按字段筛 ----------

const OPS = {
  pick: ['is', 'none'],
  range: ['is', 'from', 'to', 'none'],
  words: ['has', 'none'],
} as const;
const opsOf = (f: ItemField): readonly string[] =>
  isPickable(f.type) ? OPS.pick : f.type === 'number' || f.type === 'date' ? OPS.range : OPS.words;

/** 条件写得对不对；数字和日期换成一样的写法 */
function condition(f: ItemField, c: Pick<ItemFieldFilter, 'op' | 'value'>) {
  const bad = () => new ApiFailure(422, 'item_field.filter_odd', { name: f.name });
  if (!opsOf(f).includes(c.op)) throw bad();
  if (c.op === 'none') return { op: c.op, value: '' };
  const value =
    f.type === 'number' ? asNumber(c.value) : f.type === 'date' ? asDay(c.value) : c.value.trim();
  if (value === null || value === '') throw bad();
  return { op: c.op, value: String(value) };
}

/** 列表的 `item_field`：同一个字段的几个值是「或」，不同字段是「且」。已经去掉的字段什么也找不到 */
export async function itemFieldFilters(tx: Tx, raw: string | string[] | undefined): Promise<SQL[]> {
  const asked = (raw === undefined ? [] : [raw].flat()).map((x) => {
    const f = fieldFilterOf(x);
    if (!f) throw new ApiFailure(400, 'common.invalid_request');
    return f;
  });
  if (!asked.length) return [];
  const keys = [...new Set(asked.map((f) => f.key))];
  if (keys.length > FIELD_FILTERS_MAX || asked.length > FIELD_CONDITIONS_MAX)
    throw new ApiFailure(422, 'item_field.filter_many', {
      fields: FIELD_FILTERS_MAX,
      values: FIELD_CONDITIONS_MAX,
    });
  const kinds = await kindsNow(tx);
  return keys.map((key) => {
    const k = kinds.find((x) => x.item_fields.some((f) => f.key === key && !f.off));
    const f = k?.item_fields.find((x) => x.key === key);
    if (!k || !f) return sql`false`;
    return fieldWhere(
      f,
      k.kind,
      asked.filter((x) => x.key === key).map((c) => condition(f, c)),
    );
  });
}

/** 人说的名字对得上的字段；几种都有叫这个的，就都算 */
export async function fieldsNamed(tx: Tx, said: string, kind?: string) {
  const want = said.trim().toLowerCase();
  return (await kindsNow(tx)).flatMap((k) =>
    kind && k.kind !== kind
      ? []
      : fieldsOn(k.item_fields).flatMap((f) =>
          f.name.toLowerCase() === want || f.key === want ? [{ kind: k.kind, f }] : [],
        ),
  );
}

/** 这张单那个字段填的是什么，用来找填得一样的；没填是空的 */
export async function teamValuesOf(tx: Tx, t: Filled, said: string): Promise<string[]> {
  const v = (await fieldsNamed(tx, said, t.kind)).flatMap(({ f }) => t.itemFields[f.key] ?? []);
  return v.map(String);
}

export interface FieldAsked {
  /** 不写、也没有范围，就是填了的都算 */
  values?: string[] | undefined;
  from?: string | undefined;
  to?: string | undefined;
  /** 文字要整个一样，不是包含 */
  exact?: boolean;
}
/** 按人说的名字筛：值说的是文字，不是编号。对不上哪个字段的是空的，对得上字段、对不上值的什么也找不到 */
export async function itemFieldNamed(tx: Tx, said: string, a: FieldAsked): Promise<SQL | null> {
  const all = await fieldsNamed(tx, said);
  if (!all.length) return null;
  const members = all.some((x) => x.f.type === 'person')
    ? await valuePeople(
        tx,
        all.flatMap((x) => (x.f.type === 'person' ? [x] : [])),
      )
    : [];
  const one = ({ kind, f }: (typeof all)[number]) => {
    const ids = (v: string) => {
      const want = v.trim().toLowerCase();
      const from = f.type === 'person' ? members : (f.options ?? []);
      return from.flatMap((o) =>
        o.id === v || ('text' in o ? o.text : o.name).toLowerCase() === want ? [o.id] : [],
      );
    };
    const range = [
      ...(a.from ? [condition(f, { op: 'from', value: a.from })] : []),
      ...(a.to ? [condition(f, { op: 'to', value: a.to })] : []),
    ];
    if (range.length) return fieldWhere(f, kind, range);
    if (!a.values) return and(eq(tickets.kind, kind), filled(f.key))!;
    const cs = a.values.flatMap((v) =>
      isPickable(f.type)
        ? ids(v).map((id) => ({ op: 'is' as const, value: id }))
        : a.exact
          ? [{ op: 'is' as const, value: v }]
          : [condition(f, { op: opsOf(f) === OPS.words ? 'has' : 'is', value: v })],
    );
    return cs.length ? fieldWhere(f, kind, cs) : sql`false`;
  };
  // 几种里有同名的字段，有一个说得通就按它找；一个都说不通才说写错了
  const wrong: unknown[] = [];
  const each = all.flatMap((x) => {
    try {
      return [one(x)];
    } catch (e) {
      wrong.push(e);
      return [];
    }
  });
  if (!each.length) throw wrong[0];
  return or(...each)!;
}
/** 这几个字段里填着的人 */
async function valuePeople(tx: Tx, of: { kind: string; f: ItemField }[]) {
  const ids: string[] = [];
  for (const { kind, f } of of) ids.push(...(await valueCounts(tx, kind, [f])).ids(f.key));
  return [...(await peopleNamed(tx, ids))].map(([id, name]) => ({ id, name }));
}

/** 「列表只看……」说的值换成条件，带上给人看的字；找不到的说出有哪些 */
export async function filtersSaid(
  tx: Tx,
  kind: string,
  f: ItemField,
  a: Omit<FieldAsked, 'exact'>,
): Promise<(ItemFieldFilter & { name: string; text: string })[]> {
  const bad = () => new ApiFailure(422, 'item_field.filter_odd', { name: f.name });
  const none = tr('item_field.not_filled');
  const options =
    f.type === 'person'
      ? await valuePeople(tx, [{ kind, f }])
      : optionsOn(f).map((o) => ({ id: o.id, name: o.text }));
  const range = (['from', 'to'] as const).flatMap((op) => {
    if (!a[op]) return [];
    const c = condition(f, { op, value: a[op] });
    return [{ ...c, text: tr(`item_field.range_${op}`, { value: c.value }) }];
  });
  const picked = (a.values ?? []).map((v) => {
    if (v.trim() === none) return { op: 'none' as const, value: '', text: none };
    if (isPickable(f.type)) {
      const o = namedIn(options, v, 'item_field.option');
      return { op: 'is' as const, value: o.id, text: o.name };
    }
    const c = condition(f, { op: opsOf(f) === OPS.words ? 'has' : 'is', value: v });
    return { ...c, text: c.value };
  });
  const all = [...range, ...picked];
  if (!all.length) throw bad();
  return all.map((c) => ({ key: f.key, op: c.op, value: c.value, name: f.name, text: c.text }));
}

/** 按一个字段分组数：几种里同名的一起数，每个选项写成什么字 */
export async function fieldToGroup(tx: Tx, said: string) {
  const named = await fieldsNamed(tx, said);
  const all = named.filter((x) => isPickable(x.f.type));
  if (!all.length)
    throw named.length
      ? new ApiFailure(422, 'item_field.group_odd', { name: said })
      : new ApiFailure(404, 'item_field.group_none', { name: said });
  const people = await valuePeople(
    tx,
    all.filter((x) => x.f.type === 'person'),
  );
  return {
    keys: all.map((x) => x.f.key),
    kinds: all.map((x) => x.kind),
    words: new Map([
      ...all.flatMap((x) => (x.f.options ?? []).map((o) => [o.id, o.text] as const)),
      ...people.map((p) => [p.id, p.name] as const),
    ]),
  };
}

/** 这一种能按哪些字段筛，每个值几张；只数这个人看得见的 */
export async function fieldFiltersOf(tx: Tx, kind: string): Promise<ItemFieldFilters> {
  const all = fieldsOn(kindIn(await kindsNow(tx), kind, true).item_fields);
  const count = await valueCounts(tx, kind, all);
  const people = await peopleNamed(
    tx,
    all.flatMap((f) => (f.type === 'person' ? count.ids(f.key) : [])),
  );
  return {
    items: all.map((f) => ({
      key: f.key,
      name: f.name,
      type: f.type,
      options: (f.type === 'person'
        ? count
            .ids(f.key)
            .map((id) => ({ id, text: people.get(id) ?? tr('item_field.person_gone') }))
        : // 去掉了的选项，还有单子填着就留着能筛
          (f.options ?? []).filter((o) => !o.off || count.of(f.key, o.id))
      ).map(({ id, text }) => ({ id, text, count: count.of(f.key, id) })),
      none: count.none(f.key),
    })),
    next_cursor: null,
    has_more: false,
  };
}
export const kindFilters = (db: Db, userId: string, ws: string, kind: string) =>
  inWorkspace(db, userId, ws, (tx) => fieldFiltersOf(tx, kind));
