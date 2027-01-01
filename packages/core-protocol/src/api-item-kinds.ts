// 事项的种类（docs/10 §8.7、§8.9）：自带 Bug 和需求，团队可以自己加。自带的默认值在代码里，团队改过的存库里，每改一次一版。
import { Type, type Static } from 'typebox';
import { ItemFields, ItemFieldsSaid } from './item-fields.ts';
import { Nullable } from './schema-kit.ts';

const Uuid = Type.String({ format: 'uuid' });

/** 自带的两种。名字和给 AI 的说明在词条 `item_kind.<kind>.name/hint` */
export const BUILTIN_KINDS = ['bug', 'requirement'] as const;
export type BuiltinKind = (typeof BUILTIN_KINDS)[number];
export const isBuiltinKind = (k: string): k is BuiltinKind =>
  (BUILTIN_KINDS as readonly string[]).includes(k);

/** 照什么验收：需求按验收标准，别的（团队加的也是）先复现再修 */
export const checksOf = (kind: string): 'acceptance' | 'repro' =>
  kind === 'requirement' ? 'acceptance' : 'repro';

/** 自带的两种共用的开头字母 */
export const BUILTIN_PREFIX = 'M';
/** 别处在用、种类不能用的开头字母：R 是发布记录 */
export const RESERVED_PREFIXES: readonly string[] = ['R'];

/** 是哪一种：自带的是 `bug`、`requirement`，团队加的是它的编号 */
export const TicketKind = Type.String({ minLength: 1, maxLength: 36 });
export type TicketKind = string;

export const KIND_NAME_MAX = 20;
export const KIND_HINT_MAX = 300;
export const KIND_ROLES_MAX = 50;

const Roles = Type.Array(Uuid, { maxItems: KIND_ROLES_MAX, uniqueItems: true });
/** 一种事项能改的几样；每次改存一整份 */
export const ItemKindSpec = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: KIND_NAME_MAX }),
    /** 编号开头的字母；建单时写到事项上，以后改了也不动以前的 */
    prefix: Type.String({ pattern: '^[A-Za-z]{1,4}$' }),
    /** AI 靠它判断一句话该建哪一种 */
    hint: Type.String({ minLength: 1, maxLength: KIND_HINT_MAX }),
    /** 只有这些角色能建、能改，在原来的权限里再收紧；空的是不另外限制 */
    create_roles: Roles,
    edit_roles: Roles,
    /** 团队自己加的字段，按显示的先后；去掉的也在 */
    item_fields: ItemFields,
  },
  { additionalProperties: false },
);
export type ItemKindSpec = Static<typeof ItemKindSpec>;
export const ITEM_KIND_FIELDS = [
  'name',
  'prefix',
  'hint',
  'create_roles',
  'edit_roles',
  'item_fields',
] as const;
export type ItemKindField = (typeof ITEM_KIND_FIELDS)[number];

const Changed = {
  by: Type.String(),
  at: Type.String({ format: 'date-time' }),
  /** 和前一版比改了哪几样 */
  fields: Type.Array(Type.Enum([...ITEM_KIND_FIELDS])),
};

export const ItemKind = Type.Object({
  kind: TicketKind,
  builtin: Type.Boolean(),
  ...ItemKindSpec.properties,
  prefix: Type.String(),
  /** 停用了：不能再新建，在走的走完 */
  off: Type.Boolean(),
  /** 删掉了，只为了以前的事项照样显示名字 */
  deleted: Type.Boolean(),
  /** 现在是第几版；0 是没改过 */
  version_no: Type.Integer(),
  changed: Nullable(Type.Object(Changed)),
  /** 用着的几张、没做完的几张；不能管理的人看不到，是空的 */
  used: Nullable(Type.Integer()),
  open: Nullable(Type.Integer()),
  /** 看的人现在能不能建这一种 */
  can_create: Type.Boolean(),
});
export type ItemKind = Static<typeof ItemKind>;

/** GET /v1/workspaces/:ws/item-kinds：在用的、停用的，和删掉了但还有事项在用的 */
export const ItemKindList = Type.Object({
  items: Type.Array(ItemKind),
  next_cursor: Type.Null(),
  has_more: Type.Literal(false),
  /** 能不能加、改 */
  can_manage: Type.Boolean(),
  /** 最多几种，自带的也算 */
  max: Type.Integer(),
  /** 下一张事项的数字 */
  next_no: Type.Integer(),
  /** 一种最多几个字段、一个字段最多几个选项，去掉的不算 */
  max_fields: Type.Integer(),
  max_options: Type.Integer(),
  /** 「谁能建、谁能改」能选的角色；不能管理的人看不到 */
  roles: Type.Array(Type.Object({ id: Uuid, name: Type.String() })),
});
export type ItemKindList = Static<typeof ItemKindList>;

/** POST …/item-kinds */
export const AddItemKind = Type.Object(
  { ...ItemKindSpec.properties, item_fields: ItemFieldsSaid },
  { additionalProperties: false },
);
export type AddItemKind = Static<typeof AddItemKind>;

/** PUT …/item-kinds/:kind：整份存；`base_version_no` 是打开时看到的那一版，别人改过就 409 item_kind.stale */
export const SaveItemKind = Type.Object(
  { ...AddItemKind.properties, base_version_no: Type.Integer({ minimum: 0 }) },
  { additionalProperties: false },
);
export type SaveItemKind = Static<typeof SaveItemKind>;

/** PUT …/item-kinds/:kind/on */
export const SwitchItemKind = Type.Object({ on: Type.Boolean() }, { additionalProperties: false });
export type SwitchItemKind = Static<typeof SwitchItemKind>;

/** POST …/item-kinds/:kind/revert：回到第几版；0 是自带的样子 */
export const RevertItemKind = Type.Object(
  { version_no: Type.Integer({ minimum: 0 }) },
  { additionalProperties: false },
);
export type RevertItemKind = Static<typeof RevertItemKind>;

/** 改了哪一种；`run_id` 拿去撤回 */
export const ItemKindChanged = Type.Object({ kind: TicketKind, run_id: Uuid });
export type ItemKindChanged = Static<typeof ItemKindChanged>;

export const ItemKindVersion = Type.Object({
  version_no: Type.Integer(),
  ...ItemKindSpec.properties,
  prefix: Type.String(),
  origin: Type.Enum(['edit', 'default', 'revert']),
  ...Changed,
});
export type ItemKindVersion = Static<typeof ItemKindVersion>;
export const ItemKindVersions = Type.Object({
  items: Type.Array(ItemKindVersion),
  next_cursor: Nullable(Type.String()),
  has_more: Type.Boolean(),
});
export type ItemKindVersions = Static<typeof ItemKindVersions>;
export const ItemKindVersionsQuery = Type.Object(
  { cursor: Type.Optional(Type.String({ pattern: '^[0-9]{1,9}$' })) },
  { additionalProperties: false },
);

/** 409 item_kind.stale 带的：谁在什么时候存了哪一版，现在是什么样 */
export interface ItemKindStale {
  by: string;
  at: string;
  version_no: number;
  now: ItemKindSpec;
}
/** GET …/item-kinds/:kind/open，409 item_kind.has_open 也带：没做完的几张，和这个人看得到的那几张的编号 */
export const ItemKindOpen = Type.Object({
  n: Type.Integer(),
  /** 回收站里没做完、还能恢复的：也不能删 */
  binned: Type.Integer(),
  /** 还有几张没做完、是哪几张；回收站里的分开写。都没有是空的 */
  text: Type.String(),
  items: Type.Array(Type.Object({ id: Uuid, no: Type.String() })),
});
export type ItemKindOpen = Static<typeof ItemKindOpen>;
