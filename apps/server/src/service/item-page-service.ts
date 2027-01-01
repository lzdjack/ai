// 事项页（docs/10 §8.1～§8.3）：现在是哪一份、说一句话怎么改。编辑页面拖的和人说的走同一套改法（item-page.ts），
// 存法和团队看板一样（layout-service.ts）。
import {
  DEFAULT_ITEM_PAGE,
  diffPage,
  dropEntry,
  entriesOf,
  fieldsOn,
  isItemPage,
  isMyTab,
  ITEM_PAGE_SLOT,
  MY_TAB,
  pageSlotOf,
  PAGE_PARTS,
  PART_KEPT,
  PART_OWN,
  PART_SLOTS,
  partNameKey,
  placedEntries,
  placeEntry,
  PLUGINS_HERE,
  renameEntry,
  spreadEntries,
  withEntries,
  type ItemPage,
  type LayoutContent,
  type PageEntry,
  type PagePart,
  UiSpec,
} from '@cloudcraft/core-protocol';
import crypto from 'node:crypto';
import { Type, type Static } from 'typebox';
import type { Tx } from '../db/client.ts';
import * as repo from '../repo/layout-repo.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { kindsNow } from './item-kind-service.ts';
import { namedIn } from './named.ts';
import { viewsOnItem } from './plugin-view-service.ts';

export const PAGE_DOS = ['move', 'rename', 'remove', 'add', 'build'] as const;
/** 一处改动，用人说的名字 */
export const PageChange = Type.Object(
  {
    where: Type.Enum([...PAGE_PARTS], {
      description:
        'which place: tabs, the tabs on top; actions, the buttons right of the tabs; side, the right column (the ticket info page on phones); fields, what each row of the list also shows (with a kind named, also the fields the team added to that kind); groups, the groups of the list (shared by every kind)',
    }),
    do: Type.Enum(['move', 'rename', 'remove', 'add'], {
      description: 'add puts back what was taken off, or something from a plugin',
    }),
    what: Type.String({
      minLength: 1,
      maxLength: 60,
      description: 'which one, by its name on the page',
    }),
    name: Type.Optional(
      Type.String({
        maxLength: 20,
        description: 'the new name for rename; empty: its own name again',
      }),
    ),
    to: Type.Optional(
      Type.Enum(['first', 'last', 'before', 'after'], {
        description: 'where move and add put it: first, last, or before or after next_to',
      }),
    ),
    next_to: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })),
  },
  { additionalProperties: false },
);
export type PageChange = Static<typeof PageChange>;
/** 起草的时候还能搭一个标签：里面放什么，和团队看板同一种格式 */
export const DraftChanges = Type.Array(
  Type.Object(
    {
      ...PageChange.properties,
      do: Type.Enum([...PAGE_DOS]),
      content: Type.Optional(UiSpec),
    },
    { additionalProperties: false },
  ),
  { minItems: 1, maxItems: 20 },
);
type DraftChange = Static<typeof DraftChanges>[number];

export const pageOf = (x: LayoutContent | undefined): ItemPage =>
  x && isItemPage(x) ? x : DEFAULT_ITEM_PAGE;
/** 现在用的那几份：共用的，和单独改过的几种 */
export async function pagesNow(tx: Tx) {
  const all = await repo.itemPages(tx);
  const of = new Map(all.map((r) => [r.layout.slot, r]));
  const shared = of.get(ITEM_PAGE_SLOT);
  return { shared, page: pageOf(shared?.v.spec), of };
}
type Pages = Awaited<ReturnType<typeof pagesNow>>;
/** 这一种现在用哪份；没单独改过就是共用的 */
export const pageFor = (pages: Pages, kind: string | null): ItemPage => {
  const own = kind && pages.of.get(pageSlotOf(kind));
  return own ? pageOf(own.v.spec) : pages.page;
};
/** 列表每行放了哪几个团队自己的字段 */
export const pageFields = (pages: Pages, kind: string): string[] =>
  pageFor(pages, kind)
    .list.fields.map((e) => e.id)
    .filter((id) => !PART_OWN.fields.includes(id));

/** 怎么分组、先后、打开时怎么筛是整个列表的，只看共用那份；单独的那份里不存 */
export const ownPage = (p: ItemPage): ItemPage => ({
  ...p,
  list: { ...DEFAULT_ITEM_PAGE.list, fields: p.list.fields },
});

interface Named {
  id: string;
  name: string;
}
/** 每一处能放的插件内容；列表每行还能放这一种自己的字段 */
export async function pluginsOn(tx: Tx, userId: string, kind: string | null) {
  const all = await viewsOnItem(tx, userId);
  const own = kind ? (await kindsNow(tx)).find((k) => k.kind === kind)?.item_fields : undefined;
  const of = (part: PagePart): Named[] =>
    part === 'fields'
      ? fieldsOn(own ?? []).map((f) => ({ id: f.key, name: f.name }))
      : part in PART_SLOTS
        ? all.filter((v) => v.slot === PART_SLOTS[part as keyof typeof PART_SLOTS])
        : [];
  return Object.fromEntries(PAGE_PARTS.map((p) => [p, of(p)])) as Record<PagePart, Named[]>;
}
type Plugins = Awaited<ReturnType<typeof pluginsOn>>;

/** 这一处现在能放的：自带的、插件的、团队字段 */
const ownNames = (plugins: Plugins, part: PagePart) => [
  ...PART_OWN[part],
  ...plugins[part].map((x) => x.id),
];
/** 本来叫什么：自带的、插件的 */
const ownName = (plugins: Plugins, part: PagePart, id: string) =>
  PART_OWN[part].includes(id)
    ? tr(partNameKey(part, id))
    : (plugins[part].find((x) => x.id === id)?.name ?? tr('ip.gone'));

/** 按人说的名字找：先按现在显示的名字，再按本来的名字 */
function find(page: ItemPage, plugins: Plugins, part: PagePart, said: string): string {
  const entries = entriesOf(page, part);
  const ids = [
    ...new Set([
      ...entries.map((e) => e.id).filter((id) => id !== PLUGINS_HERE),
      ...PART_OWN[part],
      ...plugins[part].map((x) => x.id),
    ]),
  ];
  const own = (id: string) => ownName(plugins, part, id);
  const now = (id: string) => entries.find((e) => e.id === id)?.name ?? own(id);
  try {
    return namedIn(
      ids.map((id) => ({ id, name: now(id) })),
      said,
      'item_page.what',
    ).id;
  } catch (e) {
    try {
      return namedIn(
        ids.map((id) => ({ id, name: own(id) })),
        said,
        'item_page.what',
      ).id;
    } catch {
      throw e;
    }
  }
}

function changed(page: ItemPage, plugins: Plugins, c: DraftChange): ItemPage {
  const part = c.where;
  const kept = PART_KEPT[part];
  const all = spreadEntries(
    entriesOf(page, part),
    kept,
    plugins[part].map((x) => x.id),
  );
  const put = (entries: PageEntry[]) => withEntries(page, part, entries);
  const shown = (id: string) => all.some((e) => e.id === id && !e.off);
  /** 放在谁前面；空的是最后 */
  const before = (id: string): string | null => {
    const rest = all.filter((e) => e.id !== id);
    if (c.to === 'first') return rest[0]?.id ?? null;
    if (c.to !== 'before' && c.to !== 'after') return null;
    if (!c.next_to) throw new ApiFailure(422, 'item_page.where_to');
    const at = rest.findIndex((e) => e.id === find(page, plugins, part, c.next_to!));
    if (at < 0) throw new ApiFailure(404, 'item_page.not_shown', { name: c.next_to });
    return rest[c.to === 'before' ? at : at + 1]?.id ?? null;
  };
  if (c.do === 'build') {
    if (part !== 'tabs' || !c.content) throw new ApiFailure(422, 'item_page.content');
    const name = c.what.trim().slice(0, 20);
    const id =
      page.tabs.find((e) => isMyTab(e.id) && e.name === name)?.id ??
      MY_TAB + crypto.randomBytes(4).toString('hex');
    const tabs = shown(id) && !c.to ? all : placeEntry(all, id, before(id));
    return {
      ...put(renameEntry(tabs, id, name)),
      built: { ...page.built, [id]: c.content },
    };
  }
  const id = find(page, plugins, part, c.what);
  const name = all.find((e) => e.id === id)?.name ?? ownName(plugins, part, id);
  switch (c.do) {
    case 'remove':
      if (kept.includes(id)) throw new ApiFailure(409, 'item_page.kept', { name });
      return put(dropEntry(all, id));
    case 'rename':
      if (part === 'groups' || part === 'side') throw new ApiFailure(422, 'item_page.no_rename');
      if (!c.name?.trim() && isMyTab(id)) throw new ApiFailure(422, 'item_page.needs_name');
      if (!all.some((e) => e.id === id)) throw new ApiFailure(404, 'item_page.not_shown', { name });
      return put(renameEntry(all, id, c.name?.trim() ?? ''));
    case 'move':
      if (!c.to) throw new ApiFailure(422, 'item_page.where_to');
      if (!shown(id)) throw new ApiFailure(404, 'item_page.not_shown', { name });
      return put(placeEntry(all, id, before(id)));
    case 'add': {
      if (shown(id) && !c.to) return page;
      if (part === 'fields') {
        // 已经去掉的字段不占位置
        const there = all.filter(
          (e) => e.id === id || kept.includes(e.id) || ownNames(plugins, part).includes(e.id),
        );
        if (!shown(id) && there.length >= 2) throw new ApiFailure(409, 'item_page.fields_full');
        return put(placeEntry(there, id, before(id)));
      }
      const off = all.findIndex((e) => e.id === id && e.off);
      // 去掉过的没说放哪，就放回原处
      if (off >= 0 && !c.to) return put(placeEntry(all, id, all[off + 1]?.id ?? null));
      return put(placeEntry(all, id, before(id)));
    }
  }
}

/** 一处一处改过去；和原来一样就说没有要改的 */
export async function changedPage(
  tx: Tx,
  userId: string,
  page: ItemPage,
  all: DraftChange[],
  kind: string | null,
) {
  if (kind && all.some((c) => c.where === 'groups'))
    throw new ApiFailure(422, 'item_page.groups_shared');
  const plugins = await pluginsOn(tx, userId, kind);
  const next = all.reduce((p, c) => changed(p, plugins, c), page);
  const lines = linesOf(plugins, page, next);
  if (!lines.length) throw new ApiFailure(409, 'item_page.nothing');
  return { page: next, lines };
}

/** 差在哪，一句一样 */
function linesOf(plugins: Plugins, a: ItemPage, b: ItemPage): string[] {
  const ids = Object.fromEntries(PAGE_PARTS.map((p) => [p, plugins[p].map((x) => x.id)]));
  return diffPage(a, b, ids).map((d) => {
    const own = (id: string) => ownName(plugins, d.part, id);
    const name = (id: string, from: ItemPage) =>
      entriesOf(from, d.part).find((e) => e.id === id)?.name ?? own(id);
    return tr(
      `ip.did.${d.did === 'move' || d.did === 'on' ? `${d.did}_${d.after ? 'after' : 'first'}` : d.did}`,
      {
        part: tr(`ip.part.${d.part}`),
        name: name(d.id, d.did === 'on' ? b : a),
        to: d.did === 'rename' ? d.name || own(d.id) : d.after ? name(d.after, b) : '',
      },
    );
  });
}
export const pageLines = async (
  tx: Tx,
  userId: string,
  a: ItemPage,
  b: ItemPage,
  kind: string | null,
) => linesOf(await pluginsOn(tx, userId, kind), a, b);

/** 引用里的标签叫什么；看不到、没有的是空的 */
export async function tabNameOf(
  tx: Tx,
  userId: string,
  id: string,
  kind: string,
): Promise<string | null> {
  const plugins = await pluginsOn(tx, userId, kind);
  const e = placedEntries(
    pageFor(await pagesNow(tx), kind).tabs,
    PART_KEPT.tabs,
    plugins.tabs.map((x) => x.id),
  ).find((x) => x.id === id);
  return e ? (e.name ?? ownName(plugins, 'tabs', id)) : null;
}
