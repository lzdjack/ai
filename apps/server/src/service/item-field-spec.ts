// 一种事项有哪些字段（docs/10 §8.5）：和种类的别的设置存在同一版里，这里只管「改完是什么样」。字段和选项都按编号认，
// 去掉的标 `off` 留着：以前填的还在，加回来还是同一个。
import {
  fieldsOn,
  isChoice,
  optionsOn,
  type ItemField,
  type ItemFieldOption,
  type ItemFieldSaid,
  type ItemFieldType,
} from '@cloudcraft/core-protocol';
import { plain } from '@cloudcraft/ui-spec';
import crypto from 'node:crypto';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { namedIn } from './named.ts';

/** 连去掉的算，一种最多留几个字段、一个字段最多留几个选项 */
const FIELDS_KEPT = 200;
const OPTIONS_KEPT = 300;

export interface FieldLimits {
  maxFields: number;
  maxOptions: number;
}

const newId = (head: 'f' | 'o') => `${head}_${crypto.randomBytes(4).toString('hex')}`;
const low = (s: string) => s.trim().toLowerCase();
const words = (s: string) => plain(s).trim();

/** 库里读出来的键先后不定：照同一个先后写，才好比、好给人看 */
const optionOf = (o: ItemFieldOption): ItemFieldOption => ({
  id: o.id,
  text: o.text,
  ...(o.off ? { off: true as const } : {}),
});
export const fieldOf = (f: ItemField): ItemField => ({
  key: f.key,
  name: f.name,
  type: f.type,
  required: f.required,
  ...(f.options ? { options: f.options.map(optionOf) } : {}),
  ...(f.off ? { off: true as const } : {}),
});
export const sameFields = (a: readonly ItemField[], b: readonly ItemField[]) =>
  JSON.stringify(a.map(fieldOf)) === JSON.stringify(b.map(fieldOf));
/** 在用的在前，去掉的在后，各自的先后不变 */
const ordered = <T extends { off?: true }>(all: T[]): T[] => [
  ...all.filter((x) => !x.off),
  ...all.filter((x) => x.off),
];

/** 写了的照写的，没写到的当成去掉；没有编号的是新加的 */
function optionsWanted(
  was: readonly ItemFieldOption[],
  said: NonNullable<ItemFieldSaid['options']>,
): ItemFieldOption[] {
  const next = said.flatMap((o): ItemFieldOption[] => {
    if (o.id && !was.some((x) => x.id === o.id)) throw new ApiFailure(422, 'item_kind.field_odd');
    // 加了又去掉的，不用留
    if (!o.id && o.off) return [];
    return [optionOf({ ...o, id: o.id ?? newId('o'), text: words(o.text) })];
  });
  return ordered([
    ...next,
    ...was
      .filter((o) => !next.some((x) => x.id === o.id))
      .map((o) => ({ ...o, off: true as const })),
  ]);
}

/** 存一整份：`said` 是页面上的全部，没写到的就是去掉 */
export function fieldsWanted(
  was: readonly ItemField[],
  said: readonly ItemFieldSaid[],
): ItemField[] {
  const next = said.flatMap((f): ItemField[] => {
    const old = was.find((x) => x.key === f.key);
    if (f.key && !old) throw new ApiFailure(422, 'item_kind.field_odd');
    if (!old && f.off) return [];
    if (old && old.type !== f.type)
      throw new ApiFailure(409, 'item_kind.field_type_fixed', { name: old.name });
    return [
      fieldOf({
        key: old?.key ?? newId('f'),
        name: words(f.name),
        type: f.type,
        required: f.required,
        ...(isChoice(f.type)
          ? { options: optionsWanted(old?.options ?? [], f.options ?? old?.options ?? []) }
          : {}),
        ...(f.off ? { off: true } : {}),
      }),
    ];
  });
  return ordered([
    ...next,
    ...was
      .filter((f) => !next.some((x) => x.key === f.key))
      .map((f) => ({ ...f, off: true as const })),
  ]);
}

/** 换回以前的一版：照旧的写；那时还没有的字段、选项不丢，留在去掉的里 */
export const fieldsBack = (old: readonly ItemField[], now: readonly ItemField[]): ItemField[] =>
  ordered([
    ...old.map((f) => {
      const later = now.find((x) => x.key === f.key)?.options ?? [];
      return f.options
        ? fieldOf({
            ...f,
            options: ordered([
              ...f.options,
              ...later
                .filter((o) => !f.options!.some((x) => x.id === o.id))
                .map((o) => ({ ...o, off: true as const })),
            ]),
          })
        : fieldOf(f);
    }),
    ...now
      .filter((f) => !old.some((x) => x.key === f.key))
      .map((f) => fieldOf({ ...f, off: true })),
  ]);

const twice = (all: readonly string[]) =>
  all.find((x, i) => all.findIndex((y) => low(y) === low(x)) !== i);

/** 改完的能不能存：名字不重，能选的至少有一个，不超过上限 */
export function assertFields(
  was: readonly ItemField[],
  next: readonly ItemField[],
  /** 自带的几项叫什么：同名的会分不清 */
  builtin: readonly string[],
  limits: FieldLimits,
) {
  const on = fieldsOn(next);
  const wasOn = fieldsOn(was);
  const full = (code: string, max: number, name = '') => new ApiFailure(409, code, { max, name });
  if (on.length > limits.maxFields && on.length > wasOn.length)
    throw full('item_kind.fields_full', limits.maxFields);
  if (next.length > FIELDS_KEPT) throw full('item_kind.fields_kept_full', FIELDS_KEPT);
  if (next.some((f, i) => next.findIndex((x) => x.key === f.key) !== i))
    throw new ApiFailure(422, 'item_kind.field_odd');
  for (const f of on) {
    if (!f.name) throw new ApiFailure(422, 'item_kind.field_empty');
    const old = wasOn.find((x) => x.key === f.key);
    if (was.find((x) => x.key === f.key)?.name !== f.name) {
      if (builtin.some((x) => low(x) === low(f.name)))
        throw new ApiFailure(409, 'item_kind.field_builtin', { name: f.name });
      // 名字一样不等于是同一个：要用以前那个就加回来，不猜
      const gone = next.find((x) => x.off && x.key !== f.key && low(x.name) === low(f.name));
      if (gone) throw new ApiFailure(409, 'item_kind.field_dropped', { name: gone.name });
    }
    if (!f.options) continue;
    const options = optionsOn(f);
    if (!options.length) throw new ApiFailure(422, 'item_kind.field_no_options', { name: f.name });
    if (options.some((o) => !o.text))
      throw new ApiFailure(422, 'item_kind.field_option_empty', { name: f.name });
    const same = twice(options.map((o) => o.text));
    if (same)
      throw new ApiFailure(409, 'item_kind.field_option_twice', { name: f.name, text: same });
    if (options.length > limits.maxOptions && options.length > (old ? optionsOn(old).length : 0))
      throw full('item_kind.field_options_full', limits.maxOptions, f.name);
    if (f.options.length > OPTIONS_KEPT)
      throw full('item_kind.field_options_kept_full', OPTIONS_KEPT, f.name);
  }
  const same = twice(on.map((f) => f.name));
  if (same) throw new ApiFailure(409, 'item_kind.field_twice', { name: same });
}

// ---------- 说一句话改 ----------

export interface FieldSaid {
  field: string;
  /** 本来没有的才要写 */
  type?: ItemFieldType | undefined;
  name?: string | undefined;
  /** 在用的全部选项，按先后 */
  options?: string[] | undefined;
  required?: boolean | undefined;
  back?: boolean | undefined;
}

/** 在用的里叫这个的；没有就空 */
const fieldSaid = (all: readonly ItemField[], said: string) =>
  all.find((f) => f.key === said || low(f.name) === low(said));
const named = (all: readonly ItemField[], said: string) =>
  namedIn(
    all.map((f) => ({ ...f, id: f.key })),
    said,
    'item_field.named',
  ).key;

/** 选项按文字对上原来的：去掉过的又说到，就是加回来 */
const optionsSaid = (was: readonly ItemFieldOption[], said: readonly string[]) =>
  said.map((text) => {
    const old =
      was.find((o) => !o.off && low(o.text) === low(text)) ??
      was.find((o) => low(o.text) === low(text));
    return old ? { id: old.id, text: old.text } : { text };
  });

/** 加一个、改一个、加回来一个 */
export function fieldPut(was: readonly ItemField[], a: FieldSaid): ItemFieldSaid[] {
  const on = fieldsOn(was);
  if (a.back) {
    const gone = was.filter((f) => f.off);
    const key = named(gone, a.field);
    return [...on, { ...gone.find((x) => x.key === key)!, off: undefined }];
  }
  // 写了是哪种类型的是新加一个；没写的是改已经有的，名字说得不全也认
  const old =
    fieldSaid(on, a.field) ?? (a.type ? undefined : on.find((f) => f.key === named(on, a.field)));
  if (!old) {
    if (!a.type) throw new ApiFailure(422, 'item_kind.field_odd');
    return [
      ...on,
      {
        name: a.name ?? a.field,
        type: a.type,
        required: a.required ?? false,
        ...(a.options ? { options: a.options.map((text) => ({ text })) } : {}),
      },
    ];
  }
  if (a.type && a.type !== old.type)
    throw new ApiFailure(409, 'item_kind.field_type_fixed', { name: old.name });
  return on.map((f) =>
    f.key !== old.key
      ? f
      : {
          ...f,
          name: a.name ?? f.name,
          required: a.required ?? f.required,
          ...(a.options && f.options ? { options: optionsSaid(f.options, a.options) } : {}),
        },
  );
}
export function fieldOff(was: readonly ItemField[], said: string): ItemFieldSaid[] {
  const on = fieldsOn(was);
  const key = named(on, said);
  return on.filter((f) => f.key !== key);
}

// ---------- 写给人看 ----------

export const typeName = (t: ItemFieldType) => tr(`item_field.type.${t}`);
/** 一个字段一句：「现在几秒（数字，必填）」 */
export const fieldLine = (f: ItemField) =>
  tr('item_field.line', {
    name: f.name,
    what: [
      typeName(f.type),
      ...(f.options
        ? [
            optionsOn(f)
              .map((o) => o.text)
              .join(' / '),
          ]
        : []),
      ...(f.required ? [tr('item_field.required')] : []),
    ].join(tr('ob.list_sep')),
  });
export const fieldsText = (all: readonly ItemField[]) =>
  fieldsOn(all).map(fieldLine).join(tr('ob.list_sep')) || tr('item_field.nothing');
