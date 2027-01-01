// 一种事项的页面长什么样（docs/10 §8.1～§8.3）：上面的标签、按钮、左边的列表、右栏。电脑和手机读同一份，顺序一样；
// 手机的那份由 `pnpm mobile:gen` 从这里生成。编号对应的内容登记在两端的 `tabs/` 和右栏里，这里只写放哪几样、怎么排。
import { UiSpec } from '@cloudcraft/ui-spec';
import { Type, type Static } from 'typebox';
import { ITEM_TABS, ItemFilterAt, type ItemTab } from './open-at.ts';

/** 放在页面上的一样东西 */
export const PageEntry = Type.Object({
  /** 自带的是一个词（code），插件的是「插件.页面」（customer-visit.calendar），团队自己搭的标签是 my.xxx */
  id: Type.String({ minLength: 1, maxLength: 200 }),
  /** 团队改的名字；没改就用它自己的 */
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 20 })),
  /** 去掉了：不显示，位置和名字留着，放回来还在原处 */
  off: Type.Optional(Type.Literal(true)),
});
export type PageEntry = Static<typeof PageEntry>;

/** 名单里的这一项是一个位置：没有单独排过的插件内容都放在这里 */
export const PLUGINS_HERE = 'plugins';

/** 团队自己搭的标签：名字在名单里，内容在 `built` 里 */
export const MY_TAB = 'my.';
export const isMyTab = (id: string) => id.startsWith(MY_TAB);
/** 最多自己搭几个标签 */
export const MY_TABS_MAX = 10;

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
/** 上面一排最多放几个标签，多的收进「更多」 */
export const TABS_SHOWN = 8;

/** 右栏自带的块 */
export const SIDE_BLOCKS = [
  'same',
  'result',
  'logs',
  'acceptance',
  'complete',
  // 团队自己给这一种加的字段
  'item_fields',
  'who',
  'source_fields',
  'plugin_data',
  // 只有手机的「工单信息」里有；电脑上在标题那一行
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
  /** 自己搭的标签里放什么，和团队看板同一种格式 */
  built: Type.Record(Type.String({ pattern: '^my\\.[a-z0-9]{1,20}$' }), UiSpec),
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
    filter: { scope: 'mine', kind: null, phase: null, label: null, fields: [] },
  },
  side: all([...SIDE_BLOCKS.filter((x) => x !== 'team'), PLUGINS_HERE, 'team']),
  built: {},
};

/**
 * 名单里真正要显示的，按先后：同一样只留第一个；去掉的不显示；去不掉的漏写了就补在最前面；「插件」那个位置换成没有单独排过的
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
        : e.off && !kept.includes(e.id)
          ? []
          : [e],
    ),
  ];
}

// ---------- 改：编辑页面和「说一句话改」用同一套 ----------

/** 能改的几处 */
export const PAGE_PARTS = ['tabs', 'actions', 'side', 'fields', 'groups'] as const;
export type PagePart = (typeof PAGE_PARTS)[number];
/** 插件的内容放在哪一处、在插件清单里叫什么位置 */
export const PART_SLOTS = {
  tabs: 'ticket.tabs',
  actions: 'ticket.actions',
  side: 'ticket.sidebar.cards',
} as const;
/** 每一处自带的全部 */
export const PART_OWN: Record<PagePart, readonly string[]> = {
  tabs: ITEM_TABS,
  actions: ['open_source'],
  side: SIDE_BLOCKS,
  fields: LIST_FIELDS,
  groups: ITEM_GROUPS,
};
/** 去不掉的 */
export const PART_KEPT: Record<PagePart, readonly string[]> = {
  tabs: KEPT_TABS,
  actions: [],
  side: KEPT_SIDE,
  fields: [],
  groups: ITEM_GROUPS,
};
/** 自带的叫什么（词条） */
export const partNameKey = (part: PagePart, id: string) =>
  part === 'groups' ? `wb.group.${id}` : `ip.${part}.${id}`;

export const entriesOf = (p: ItemPage, part: PagePart): PageEntry[] =>
  part === 'groups'
    ? placedGroups(p.list.groups).map((id) => ({ id }))
    : part === 'fields'
      ? p.list.fields
      : p[part];
export const withEntries = (p: ItemPage, part: PagePart, all: PageEntry[]): ItemPage =>
  part === 'groups'
    ? { ...p, list: { ...p.list, groups: all.map((e) => e.id as ItemGroup) } }
    : part === 'fields'
      ? { ...p, list: { ...p.list, fields: all.filter((e) => !e.off) } }
      : { ...p, [part]: all };

/** 名单摊开来：没单独排过的插件一个个写在「插件」那个位置前面，漏写的去不掉的补在最前面 */
export function spreadEntries(
  entries: readonly PageEntry[],
  kept: readonly string[],
  plugins: readonly string[],
): PageEntry[] {
  const own = entries.filter((e, i) => entries.findIndex((x) => x.id === e.id) === i);
  const listed = new Set(own.map((e) => e.id));
  return [
    ...kept.filter((id) => !listed.has(id)).map((id) => ({ id })),
    ...own.flatMap((e) =>
      e.id === PLUGINS_HERE
        ? [...plugins.filter((id) => !listed.has(id)).map((id): PageEntry => ({ id })), e]
        : [e],
    ),
  ];
}

/** 放到 `before` 的前面，没说就放最后；本来没有的加进来，去掉过的放回来 */
export function placeEntry(all: PageEntry[], id: string, before?: string | null): PageEntry[] {
  const was = all.find((x) => x.id === id);
  const e: PageEntry = { id, ...(was?.name ? { name: was.name } : {}) };
  const rest = all.filter((x) => x.id !== id);
  const at = before ? rest.findIndex((x) => x.id === before) : -1;
  return at < 0 ? [...rest, e] : [...rest.slice(0, at), e, ...rest.slice(at)];
}
/** 改名；空的是用回它自己的名字 */
export const renameEntry = (all: PageEntry[], id: string, name: string): PageEntry[] =>
  all.map((e) => {
    if (e.id !== id) return e;
    return { id, ...(name ? { name } : {}), ...(e.off ? { off: e.off } : {}) };
  });
export const dropEntry = (all: PageEntry[], id: string): PageEntry[] =>
  all.map((e) => (e.id === id ? { ...e, off: true as const } : e));

/** 存之前理一遍：没有名字或没有内容的自己搭的标签不留，去掉的标签连内容一起去掉，写重了的留第一个 */
export function tidyItemPage(p: ItemPage): ItemPage {
  const once = (all: PageEntry[], kept: readonly string[] = []) =>
    all
      .filter((e, i) => all.findIndex((x) => x.id === e.id) === i)
      .map(({ off, ...e }): PageEntry => (off && !kept.includes(e.id) ? { ...e, off } : e));
  const tabs = once(p.tabs, KEPT_TABS).filter(
    (e) => !isMyTab(e.id) || (!!e.name && !!p.built[e.id]),
  );
  return {
    tabs,
    actions: once(p.actions),
    list: { ...p.list, fields: once(p.list.fields), groups: placedGroups(p.list.groups) },
    side: once(p.side, KEPT_SIDE),
    built: Object.fromEntries(
      tabs.flatMap((e) => (isMyTab(e.id) ? [[e.id, p.built[e.id]!] as const] : [])),
    ),
  };
}

/** 组的先后：配置里写的在前，漏写的跟在后面 */
export const placedGroups = (groups: readonly ItemGroup[]): ItemGroup[] => [
  ...new Set([...groups, ...ITEM_GROUPS]),
];

/** 两份页面差在哪，一样一条；给历史版本、草稿和「改好了」那一句用 */
export interface PageDiff {
  part: PagePart;
  did: 'off' | 'on' | 'rename' | 'move' | 'build';
  id: string;
  /** 新名字；空的是用回原来的 */
  name?: string;
  /** 挪到谁后面；空的是最前面 */
  after?: string | null;
}

/** 先后没变的那些里最长的一串，别的就是挪过的 */
function stayed(a: string[], b: string[]): Set<string> {
  const at = b.map((id) => a.indexOf(id));
  const best: number[][] = [];
  at.forEach((x, i) => {
    let run: number[] = [];
    for (let j = 0; j < i; j++) if (at[j]! < x && best[j]!.length > run.length) run = best[j]!;
    best.push([...run, i]);
  });
  const run = best.reduce((x, y) => (y.length > x.length ? y : x), [] as number[]);
  return new Set(run.map((i) => b[i]!));
}

export function diffPage(
  a: ItemPage,
  b: ItemPage,
  plugins: Partial<Record<PagePart, readonly string[]>> = {},
): PageDiff[] {
  return PAGE_PARTS.flatMap((part) => {
    const shown = (p: ItemPage) =>
      placedEntries(entriesOf(p, part), PART_KEPT[part], plugins[part] ?? []);
    const [was, now] = [shown(a), shown(b)];
    const has = (all: PageEntry[], id: string) => all.some((e) => e.id === id);
    const both = now.filter((e) => has(was, e.id)).map((e) => e.id);
    const same = stayed(
      was.map((e) => e.id).filter((id) => both.includes(id)),
      both,
    );
    const out: PageDiff[] = was
      .filter((e) => !has(now, e.id))
      .map((e) => ({ part, did: 'off', id: e.id }));
    now.forEach((e, i) => {
      const old = was.find((x) => x.id === e.id);
      const after = now[i - 1]?.id ?? null;
      if (!old) out.push({ part, did: 'on', id: e.id, after });
      else {
        if (old.name !== e.name) out.push({ part, did: 'rename', id: e.id, name: e.name ?? '' });
        if (!same.has(e.id)) out.push({ part, did: 'move', id: e.id, after });
        if (
          part === 'tabs' &&
          isMyTab(e.id) &&
          JSON.stringify(a.built[e.id]) !== JSON.stringify(b.built[e.id])
        )
          out.push({ part, did: 'build', id: e.id });
      }
    });
    return out;
  });
}
