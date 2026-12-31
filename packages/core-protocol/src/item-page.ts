// 一种事项的页面长什么样（docs/10 §8.1～§8.3）：上面的标签、按钮、左边的列表、右栏。电脑和手机读同一份，顺序一样；
// 手机的那份由 `pnpm mobile:gen` 从这里生成。编号对应的内容登记在两端的 `tabs/` 和右栏里，这里只写放哪几样、怎么排。
import { Type, type Static } from 'typebox';
import { ItemFilterAt, type ItemTab } from './open-at.ts';

/** 放在页面上的一样东西 */
export const PageEntry = Type.Object({
  /** 自带的是一个词（code），插件的是「插件.页面」（customer-visit.calendar） */
  id: Type.String({ minLength: 1, maxLength: 200 }),
  /** 团队改的名字；没改就用它自己的 */
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 20 })),
});
export type PageEntry = Static<typeof PageEntry>;

/** 名单里的这一项是一个位置：没有单独排过的插件内容都放在这里 */
export const PLUGINS_HERE = 'plugins';

/** 列表分的组，也是默认的先后 */
export const ITEM_GROUPS = [
  'need_action',
  'waiting_you',
  'bot_asking',
  'bot_fixing',
  'queued',
  // 只在「全部」里有：看结果的是修它的人
  'waiting_others',
  'releasing',
  'platform_confirm',
  'done',
] as const;
export type ItemGroup = (typeof ITEM_GROUPS)[number];

/** 按什么分组：现在只有「在等谁」一种 */
export const ITEM_GROUPINGS = ['waiting_on'] as const;

/** 列表每行第二排能放的自带字段；头像、状态点、标题不在这里，去不掉 */
export const LIST_FIELDS = ['source', 'note'] as const;

/** 右栏自带的块 */
export const SIDE_BLOCKS = [
  'same',
  'result',
  'logs',
  'acceptance',
  'complete',
  'who',
  'source_fields',
  // 手机「工单信息」里的日志和来源；电脑上这两样在 logs 和标题那一行
  'log_words',
  'came_from',
  'history',
  'fixer_tip',
  'env',
  'progress',
  'used',
  'next',
  'reopen',
  'recall_tip',
  'doubt_tip',
  'after_confirm',
  'triage_tip',
  'team',
] as const;
export type SideBlock = (typeof SIDE_BLOCKS)[number];

/** 不能配掉的（§8.3）：没有「对话」就找不到 AI；等你做的事一直看得到 */
export const KEPT_TABS: readonly ItemTab[] = ['chat'];
export const KEPT_SIDE: readonly SideBlock[] = ['result', 'complete', 'progress', 'next', 'reopen'];

export const ItemPage = Type.Object({
  tabs: Type.Array(PageEntry, { maxItems: 30 }),
  /** 标签右边的按钮。审核、接手这些等你做的事跟着事项走，不在这里 */
  actions: Type.Array(PageEntry, { maxItems: 30 }),
  list: Type.Object({
    /** 每行第二排放哪两样 */
    fields: Type.Array(PageEntry, { maxItems: 2 }),
    group_by: Type.Enum([...ITEM_GROUPINGS]),
    /** 组的先后；漏写的排在最后，不会有事项看不到 */
    groups: Type.Array(Type.Enum([...ITEM_GROUPS])),
    /** 打开时怎么筛 */
    filter: ItemFilterAt,
  }),
  side: Type.Array(PageEntry, { maxItems: 50 }),
});
export type ItemPage = Static<typeof ItemPage>;

const all = (ids: readonly string[]): PageEntry[] => ids.map((id) => ({ id }));

export const DEFAULT_ITEM_PAGE: ItemPage = {
  tabs: all(['chat', 'code', 'evidence', 'log', 'release', PLUGINS_HERE]),
  actions: all([PLUGINS_HERE, 'open_source']),
  list: {
    fields: all(LIST_FIELDS),
    group_by: 'waiting_on',
    groups: [...ITEM_GROUPS],
    filter: { scope: 'mine', kind: null, label: null, fields: [] },
  },
  side: all([...SIDE_BLOCKS.filter((x) => x !== 'team'), PLUGINS_HERE, 'team']),
};

/**
 * 名单里真正要显示的，按先后：同一样只留第一个；去不掉的漏写了就补在最前面；「插件」那个位置换成没有单独排过的
 * （`loose` 说明它是这样来的）。没有登记过的编号由显示的那一端跳过：插件停用了，配置不用跟着改。
 */
export function placedEntries(
  entries: readonly PageEntry[],
  kept: readonly string[] = [],
  plugins: readonly string[] = [],
): (PageEntry & { loose?: true })[] {
  const own = entries.filter((e, i) => entries.findIndex((x) => x.id === e.id) === i);
  const listed = new Set(own.map((e) => e.id));
  return [
    ...kept.filter((id) => !listed.has(id)).map((id) => ({ id })),
    ...own.flatMap((e) =>
      e.id === PLUGINS_HERE
        ? plugins.filter((id) => !listed.has(id)).map((id) => ({ id, loose: true as const }))
        : [e],
    ),
  ];
}

/** 组的先后：配置里写的在前，漏写的跟在后面 */
export const placedGroups = (groups: readonly ItemGroup[]): ItemGroup[] => [
  ...new Set([...groups, ...ITEM_GROUPS]),
];
