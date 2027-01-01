// 可搭界面（06 §16.19）。查询参数同时供模型、编辑页和服务端校验使用。
import { Type, type Static } from 'typebox';
import { UiSpec, LAYOUT_PARTS } from '@cloudcraft/ui-spec';
import { ITEM_PHASES, RELEASE_ASKS, TICKET_STATUSES } from './api-tickets.ts';
import { ItemPage } from './item-page.ts';
import { Nullable, Page } from './schema-kit.ts';
/** `item_page` 存的是整个事项页（item-page.ts），所有种类共用；哪一种单独改过的存在 `item_page:<哪一种>`。别的存一份界面 */
export const UI_SLOTS = ['board', 'ticket_side', 'ai_side', 'item_page'] as const;
export const ITEM_PAGE_SLOT = 'item_page';
export type PageSlot = typeof ITEM_PAGE_SLOT | `${typeof ITEM_PAGE_SLOT}:${string}`;
/** 存的是事项页的：共用的，或者某一种自己的 */
export const isPageSlot = (slot: string): slot is PageSlot =>
  slot === ITEM_PAGE_SLOT || slot.startsWith(`${ITEM_PAGE_SLOT}:`);
export const pageSlotOf = (kind: string): PageSlot => `${ITEM_PAGE_SLOT}:${kind}`;
/** 哪一种自己的那份；共用的、别的都是空的 */
export const kindOfPage = (slot: string) =>
  slot.startsWith(`${ITEM_PAGE_SLOT}:`) ? slot.slice(ITEM_PAGE_SLOT.length + 1) : null;
export type UiSlot = (typeof UI_SLOTS)[number] | PageSlot;
export const LAYOUT_BUTTON_TOOLS = [
  'find_tickets',
  'ticket_stats',
  'read_ticket',
  'list_releases',
  'tell_bot',
  'send_back',
] as const;
export const FindTickets = Type.Object({
  text: Type.Optional(
    Type.String({
      maxLength: 200,
      description: 'words in the title or report, or a ticket number',
    }),
  ),
  status: Type.Optional(Type.Array(Type.Union(TICKET_STATUSES.map((s) => Type.Literal(s))))),
  phase: Type.Optional(
    Type.Array(Type.Union(ITEM_PHASES.map((s) => Type.Literal(s))), {
      description:
        'todo: not started; doing: being worked on; waiting: waits for a person; done: over. The same for every kind of item',
    }),
  ),
  mine: Type.Optional(Type.Boolean({ description: 'only tickets the person fixes' })),
  waiting_for_me: Type.Optional(
    Type.Union(
      [Type.Literal('review'), Type.Literal('answer'), ...RELEASE_ASKS.map((x) => Type.Literal(x))],
      {
        description:
          'review: delivered, this person reviews it; answer: it needs help from this person; any other: its release waits for this person to do that (test_request: send it to test, merge_review: review the merge request, retest: test the fix, main_request: ask to merge it into main, approval: approve, prod_request: release it to production)',
      },
    ),
  ),
  project: Type.Optional(Type.String({ maxLength: 120, description: 'project name' })),
  updated_within_days: Type.Optional(Type.Integer({ minimum: 1, maximum: 3650 })),
  created_within_days: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 3650,
      description: 'only tickets that came in during the last N days',
    }),
  ),
  created_since: Type.Optional(
    Type.String({
      format: 'date-time',
      description: 'only tickets that came in at or after this time',
    }),
  ),
  updated_since: Type.Optional(
    Type.String({ format: 'date-time', description: 'only tickets changed at or after this time' }),
  ),
  field: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 100,
      description:
        'a field of the ticket, by its name: one the team added to this kind of item (for example the target seconds), or one it has on its source platform (for example the customer); goes with value, or from and to',
    }),
  ),
  value: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 200,
      description:
        'only tickets whose field has this value, in the words people see; leave out: any value',
    }),
  ),
  from: Type.Optional(
    Type.String({
      maxLength: 30,
      description:
        'the field is a number or a date the team added: this much, or this day, or later',
    }),
  ),
  to: Type.Optional(
    Type.String({ maxLength: 30, description: 'the same, up to this number or day' }),
  ),
});
export const ListReleases = Type.Object({
  group: Type.Optional(
    Type.Union([Type.Literal('running'), Type.Literal('waiting'), Type.Literal('done')], {
      description: 'running: in progress; waiting: waits for this person; done: finished',
    }),
  ),
  mine: Type.Optional(Type.Boolean()),
  ticket: Type.Optional(Type.String({ maxLength: 120 })),
});
export const TicketStats = Type.Object({
  ...FindTickets.properties,
  group_by: Type.Enum(['project', 'kind', 'phase', 'status', 'priority', 'field']),
  group_field: Type.Optional(
    Type.String({
      maxLength: 100,
      description:
        'only with group_by field: which field the team added, by its name; one that picks from a list or a person',
    }),
  ),
  within_days: Type.Integer({ minimum: 1, maximum: 90 }),
});
const fields = (names: string) =>
  Object.fromEntries(names.split(' ').map((k) => [k, 'ly.field.' + k]));
export const LAYOUT_QUERIES = [
  {
    name: 'find_tickets',
    source: 'core',
    parameters: FindTickets,
    shapes: ['count', 'rows'],
    fields: fields('no title phase status project round priority needs_help updated_at'),
  },
  {
    name: 'ticket_stats',
    source: 'core',
    parameters: TicketStats,
    shapes: ['groups'],
    fields: fields('key label created done sent_back'),
  },
  {
    name: 'list_releases',
    source: 'core',
    parameters: ListReleases,
    shapes: ['count', 'rows'],
    fields: fields('title stage env updated_at'),
  },
];
const slot = Type.String({ minLength: 1 }),
  no = Type.Integer({ minimum: 1 }),
  ticket = Type.Optional(Type.String({ maxLength: 120 })),
  uuid = Type.String({ format: 'uuid' }),
  note = Type.String({ maxLength: 80 }),
  at = Type.String({ format: 'date-time' });
export const LayoutAction = Type.Object({
  slot,
  version_no: no,
  element: Type.String({ maxLength: 40 }),
  item_ref: Type.Optional(Type.String()),
  ticket,
  /** 事项页里自己搭的哪一个标签 */
  tab: Type.Optional(Type.String({ maxLength: 40 })),
});
export type LayoutAction = Static<typeof LayoutAction>;
export const LayoutViewQuery = Type.Object({
  ticket,
  tab: Type.Optional(Type.String({ maxLength: 40 })),
});
export const LayoutCatalogQuery = Type.Object({ slot });
export const LayoutVersionsQuery = Type.Object({
  cursor: Type.Optional(Type.String({ pattern: '^[0-9]{1,9}$' })),
});
export const LayoutCatalog = Type.Object({
  parts: Type.Array(Type.Enum(Object.keys(LAYOUT_PARTS))),
  queries: Type.Array(
    Type.Object({
      name: Type.String(),
      source: Type.String(),
      title: Type.Optional(Type.String()),
      ref: Type.Optional(Type.String()),
      parameters: Type.Record(Type.String(), Type.Unknown()),
      shapes: Type.Array(Type.String()),
      fields: Type.Record(Type.String(), Type.String()),
    }),
  ),
  tools: Type.Array(Type.String()),
  /** project names this person can filter by (editor offers them instead of free text) */
  projects: Type.Array(Type.String()),
  /** 「填字段」能放哪些 */
  item_fields: Type.Array(Type.Object({ key: Type.String(), name: Type.String() })),
  /** 查工单能按哪些来源字段筛 */
  source_fields: Type.Array(Type.String()),
});
export type LayoutCatalog = Static<typeof LayoutCatalog>;
export const LayoutView = Type.Object({
  layout: Nullable(Type.Object({ version_no: no, saved_by: Type.String(), saved_at: at })),
  can_edit: Type.Boolean(),
  resolved_at: at,
  spec: Nullable(UiSpec),
});
export type LayoutView = Static<typeof LayoutView>;
/** 存下来的内容：一份界面，或者整个事项页 */
export const LayoutContent = Type.Union([UiSpec, ItemPage]);
export type LayoutContent = Static<typeof LayoutContent>;
export const isItemPage = (x: LayoutContent): x is ItemPage => 'tabs' in x;
export const LayoutSource = Type.Object({
  layout: Nullable(Type.Object({ version_no: no, spec: LayoutContent })),
});
export type LayoutSource = Static<typeof LayoutSource>;
export const LayoutSave = Type.Object({
  spec: Type.Unknown(),
  note: Type.Optional(note),
  base_version_no: Nullable(no),
  draft_id: Type.Optional(uuid),
});
export type LayoutSave = Static<typeof LayoutSave>;
export const LayoutSaved = Type.Object({ version_no: no });
export const LayoutVersion = Type.Object({
  version_no: no,
  note,
  origin: Type.Enum(['editor', 'ai_draft', 'revert']),
  reverted_from: Nullable(no),
  created_by: Type.String(),
  created_at: at,
  is_current: Type.Boolean(),
});
export type LayoutVersion = Static<typeof LayoutVersion>;
export const LayoutVersions = Page(LayoutVersion);
export type LayoutVersions = Static<typeof LayoutVersions>;
export const LayoutRevert = Type.Object({ version_no: no, base_version_no: no });
export const LayoutPreview = Type.Object({
  spec: Type.Unknown(),
  as_user: Type.Optional(uuid),
  ticket,
});
export type LayoutPreview = Static<typeof LayoutPreview>;
export const LayoutDraft = Type.Object({
  slot,
  spec: LayoutContent,
  note,
  base_version_no: Nullable(no),
});
export type LayoutDraft = Static<typeof LayoutDraft>;
/** 现在用的事项页。自己搭的标签只给名字，里面放什么打开时按这个人的权限另外查 */
const SavedPage = {
  layout: Nullable(Type.Object({ version_no: no, saved_by: Type.String(), saved_at: at })),
  page: ItemPage,
};
export const ItemPageView = Type.Object({
  ...SavedPage,
  can_edit: Type.Boolean(),
  /** 单独改过的那几种；列表怎么分组、打开时怎么筛是整个列表的，都看共用的那份 */
  kinds: Type.Array(Type.Object({ kind: Type.String(), ...SavedPage })),
});
export type ItemPageView = Static<typeof ItemPageView>;
/** 这一种现在用哪份 */
export const pageForKind = (v: Pick<ItemPageView, 'page' | 'kinds'>, kind: string): ItemPage =>
  v.kinds.find((x) => x.kind === kind)?.page ?? v.page;
export {
  checkLayout,
  LAYOUT_CHILDREN,
  onItem,
  UI_TONES,
  type LayoutProps,
  type LayoutBinding,
  type UiAction,
  type LayoutProblem,
} from '@cloudcraft/ui-spec';
