// 团队自己给一种事项加的字段（docs/10 §8.5）：叫什么、是哪一种、能选哪些、要不要必填，和种类的别的设置存在同一版里；
// 填的内容存在事项上，按字段的编号认，不靠名字。去掉只标一下 `off`：以前填的还在，加回来还是同一个。
import { Type, type Static } from 'typebox';
import { Nullable } from './schema-kit.ts';

/** 一段文字、一个数字、一天、选一个、选几个、一个成员、一个网址 */
export const ITEM_FIELD_TYPES = [
  'text',
  'number',
  'date',
  'one',
  'many',
  'person',
  'link',
] as const;
export type ItemFieldType = (typeof ITEM_FIELD_TYPES)[number];
/** 要有「能选哪些」的 */
export const isChoice = (t: ItemFieldType) => t === 'one' || t === 'many';
/** 能按值筛、按值分组的；别的按范围、按包含的字筛 */
export const isPickable = (t: ItemFieldType) => isChoice(t) || t === 'person';

export const FIELD_NAME_MAX = 20;
export const FIELD_OPTION_MAX = 30;
export const FIELD_TEXT_MAX = 500;
export const FIELD_LINK_MAX = 2000;
/** 一次最多存几个字段、每个最多几个选项，去掉的也算；真正的上限由服务端按设置查 */
const FIELDS_STORED = 200;
const OPTIONS_STORED = 300;

const Key = Type.String({ pattern: '^f_[0-9a-f]{8}$' });
const OptionId = Type.String({ pattern: '^o_[0-9a-f]{8}$' });
const Name = Type.String({ minLength: 1, maxLength: FIELD_NAME_MAX });
const OptionText = Type.String({ minLength: 1, maxLength: FIELD_OPTION_MAX });
const closed = { additionalProperties: false };
/** 去掉了：不显示、不能再填 */
const Off = Type.Optional(Type.Literal(true));

export const ItemFieldOption = Type.Object({ id: OptionId, text: OptionText, off: Off }, closed);
export type ItemFieldOption = Static<typeof ItemFieldOption>;

export const ItemField = Type.Object(
  {
    key: Key,
    name: Name,
    /** 定了不改：要换一种就加一个新的 */
    type: Type.Enum([...ITEM_FIELD_TYPES]),
    /** 没填的标出来；填了就不能清空。不挡提单 */
    required: Type.Boolean(),
    /** 只有「选一个」「选几个」有 */
    options: Type.Optional(Type.Array(ItemFieldOption, { maxItems: OPTIONS_STORED })),
    off: Off,
  },
  closed,
);
export type ItemField = Static<typeof ItemField>;
export const ItemFields = Type.Array(ItemField, { maxItems: FIELDS_STORED });

/** 页面存的那一份：没有编号的是新加的；本来有、这次没写的当成去掉 */
export const ItemFieldSaid = Type.Object(
  {
    ...ItemField.properties,
    key: Type.Optional(Key),
    options: Type.Optional(
      Type.Array(
        Type.Object({ ...ItemFieldOption.properties, id: Type.Optional(OptionId) }, closed),
        {
          maxItems: OPTIONS_STORED,
        },
      ),
    ),
  },
  closed,
);
export type ItemFieldSaid = Static<typeof ItemFieldSaid>;
export const ItemFieldsSaid = Type.Array(ItemFieldSaid, { maxItems: FIELDS_STORED });

/** 在用的字段、在用的选项 */
export const fieldsOn = (all: readonly ItemField[]) => all.filter((f) => !f.off);
export const optionsOn = (f: Pick<ItemField, 'options'>) => (f.options ?? []).filter((o) => !o.off);

/** 存着的样子：文字、日期（2026-12-31）、网址、选项的编号、成员的编号是字符串，数字是数字，选几个是选项编号的数组 */
export type ItemFieldValue = string | number | string[];
export type ItemFieldValues = Record<string, ItemFieldValue>;
/** 填什么；空的是清掉 */
export const ItemFieldGiven = Nullable(
  Type.Union([
    Type.String({ maxLength: FIELD_LINK_MAX }),
    Type.Number(),
    Type.Array(Type.String({ maxLength: 120 }), { maxItems: OPTIONS_STORED }),
  ]),
);
export type ItemFieldGiven = Static<typeof ItemFieldGiven>;

/** 一张事项上的一个字段，写成给人看的字 */
export const ItemFieldShown = Type.Object({
  key: Type.String(),
  name: Type.String(),
  type: Type.Enum([...ITEM_FIELD_TYPES]),
  required: Type.Boolean(),
  value: ItemFieldGiven,
  /** 没填是空的 */
  text: Type.String(),
  /** 选着的里面后来去掉了的选项：能留着、能取消，别的单不能再选 */
  gone: Type.Optional(Type.Array(Type.Object({ id: Type.String(), text: Type.String() }))),
});
export type ItemFieldShown = Static<typeof ItemFieldShown>;

/** GET …/tickets/:id/item-fields/people：「成员」能选谁 */
export const ItemFieldPeople = Type.Object({
  items: Type.Array(Type.Object({ id: Type.String(), name: Type.String() })),
  next_cursor: Type.Null(),
  has_more: Type.Literal(false),
});
export type ItemFieldPeople = Static<typeof ItemFieldPeople>;

/** POST …/tickets/:id/item-fields/:key；`was` 是页面上看到的，别人刚改过就 409 item_field.changed */
export const SetItemField = Type.Object({ value: ItemFieldGiven, was: ItemFieldGiven }, closed);
export type SetItemField = Static<typeof SetItemField>;
export const ItemFieldSet = Type.Object({ run_id: Type.String({ format: 'uuid' }) });
export type ItemFieldSet = Static<typeof ItemFieldSet>;
/** 409 item_field.changed 带的：谁刚改成了什么 */
export interface ItemFieldChanged {
  by: string;
  name: string;
  value: ItemFieldGiven;
  text: string;
}

/** GET …/item-kinds/:kind/fields：每个字段几张单填过，去掉的也在；改字段的人看 */
export const ItemFieldsUsed = Type.Object({
  items: Type.Array(Type.Object({ key: Type.String(), used: Type.Integer() })),
  next_cursor: Type.Null(),
  has_more: Type.Literal(false),
});
export type ItemFieldsUsed = Static<typeof ItemFieldsUsed>;

// ---------- 按字段筛 ----------

/** is 是这个值，from、to 是范围的两头（含），has 是包含这几个字，none 是没填 */
export const FIELD_FILTER_OPS = ['is', 'from', 'to', 'has', 'none'] as const;
export type FieldFilterOp = (typeof FIELD_FILTER_OPS)[number];
/** 一次最多按几个字段、共几个条件 */
export const FIELD_FILTERS_MAX = 5;
export const FIELD_CONDITIONS_MAX = 40;
/** 按一种事项自己的字段筛的一条：同一个字段的几个值、「没填」是「或」，范围的两头一起算，不同字段是「且」 */
export const ItemFieldFilter = Type.Object(
  {
    key: Key,
    op: Type.Enum([...FIELD_FILTER_OPS]),
    /** none 的是空的 */
    value: Type.String({ maxLength: 200 }),
  },
  closed,
);
export type ItemFieldFilter = Static<typeof ItemFieldFilter>;
/** 写进网址、查询参数：`<编号>:<怎么比>:<值>`，值先 encodeURIComponent */
export const fieldFilterText = (f: ItemFieldFilter) =>
  `${f.key}:${f.op}:${encodeURIComponent(f.value)}`;
export const FIELD_FILTER_TEXT = `^f_[0-9a-f]{8}:(${FIELD_FILTER_OPS.join('|')}):[^:]*$`;
/** 读不懂的是空的 */
export function fieldFilterOf(text: string): ItemFieldFilter | null {
  if (!new RegExp(FIELD_FILTER_TEXT).test(text)) return null;
  const [key, op, value] = text.split(':') as [string, FieldFilterOp, string];
  try {
    return { key, op, value: decodeURIComponent(value) };
  } catch {
    return null;
  }
}

/** GET …/item-kinds/:kind/filters：这一种能按哪些字段筛。能选的带每个值几张，别的只带几张没填 */
export const ItemFieldFilters = Type.Object({
  items: Type.Array(
    Type.Object({
      key: Type.String(),
      name: Type.String(),
      type: Type.Enum([...ITEM_FIELD_TYPES]),
      options: Type.Array(
        Type.Object({ id: Type.String(), text: Type.String(), count: Type.Integer() }),
      ),
      /** 没填的几张 */
      none: Type.Integer(),
    }),
  ),
  next_cursor: Type.Null(),
  has_more: Type.Literal(false),
});
export type ItemFieldFilters = Static<typeof ItemFieldFilters>;
