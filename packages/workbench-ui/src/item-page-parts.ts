// 编辑页面和历史版本用的名单（docs/10 §8.1）：每一处现在放了哪些、还能放哪些、和另一版差在哪。改法在 item-page.ts。
import {
  diffPage,
  entriesOf,
  ITEM_PAGE_SLOT,
  isMyTab,
  kindOfPage,
  PAGE_PARTS,
  PART_KEPT,
  PART_OWN,
  partNameKey,
  PLUGINS_HERE,
  spreadEntries,
  type ItemField,
  type ItemPage,
  type PageEntry,
  type PagePart,
} from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';

export interface PagePlugin {
  id: string;
  name: string;
  /** 哪个插件的 */
  from: string;
  /** 去掉了的字段：还放着，现在不显示 */
  off?: boolean;
}
export type PagePlugins = Partial<Record<PagePart, PagePlugin[]>>;
/** 某一种单独那份，列表每行还能放它自己的字段 */
export const withKindFields = (
  plugins: PagePlugins,
  kind: { name: string; item_fields: readonly ItemField[] } | undefined,
): PagePlugins =>
  kind
    ? {
        ...plugins,
        fields: [
          ...(plugins.fields ?? []),
          ...kind.item_fields.map((f) => ({
            id: f.key,
            name: f.name,
            from: kind.name,
            off: !!f.off,
          })),
        ],
      }
    : plugins;
/** 搭的是哪一处，写给人看；`kindName` 给出一种事项叫什么 */
export const slotTitle = (t: Translate, slot: string, kindName: (kind: string) => string) => {
  const kind = kindOfPage(slot);
  return kind ? t(`ly.${ITEM_PAGE_SLOT}_of`, { name: kindName(kind) }) : t(`ly.${slot}`);
};
export interface PageRow {
  id: string;
  /** 现在显示的名字 */
  name: string;
  /** 改过名的：本来叫什么 */
  was?: string;
  /** 插件的名字 */
  from?: string;
  mine: boolean;
  /** 去不掉的 */
  kept: boolean;
  /** 插件停用了，现在不显示 */
  gone: boolean;
}

export const pluginIds = (plugins: PagePlugins): Partial<Record<PagePart, string[]>> =>
  Object.fromEntries(PAGE_PARTS.map((p) => [p, (plugins[p] ?? []).map((x) => x.id)]));

/** 这一处的整份名单，插件的一个个写开；拖、去掉都在这份上改 */
export const spreadPart = (page: ItemPage, part: PagePart, plugins: PagePlugins): PageEntry[] =>
  spreadEntries(
    entriesOf(page, part),
    PART_KEPT[part],
    (plugins[part] ?? []).map((x) => x.id),
  );

function rowOf(t: Translate, part: PagePart, plugins: PagePlugins, e: PageEntry): PageRow {
  const plugin = plugins[part]?.find((x) => x.id === e.id);
  const own = PART_OWN[part].includes(e.id);
  const mine = part === 'tabs' && isMyTab(e.id);
  const base = own ? t(partNameKey(part, e.id)) : (plugin?.name ?? (mine ? '' : t('ip.gone')));
  return {
    id: e.id,
    name: e.name ?? base,
    ...(e.name && !mine && e.name !== base ? { was: base } : {}),
    ...(plugin ? { from: plugin.from } : {}),
    mine,
    kept: PART_KEPT[part].includes(e.id),
    gone: plugin?.off ?? (!own && !plugin && !mine),
  };
}

/** 现在放着的，按先后；停用的插件也在，写明不显示 */
export const shownRows = (
  t: Translate,
  page: ItemPage,
  part: PagePart,
  plugins: PagePlugins,
): PageRow[] =>
  spreadPart(page, part, plugins)
    .filter((e) => e.id !== PLUGINS_HERE && (!e.off || PART_KEPT[part].includes(e.id)))
    .map((e) => rowOf(t, part, plugins, e));

/** 还能放的：去掉过的、自带里没放的 */
export function spareRows(
  t: Translate,
  page: ItemPage,
  part: PagePart,
  plugins: PagePlugins,
): PageRow[] {
  const all = spreadPart(page, part, plugins);
  const shown = new Set(shownRows(t, page, part, plugins).map((x) => x.id));
  const ids = new Set([
    ...PART_OWN[part],
    ...(plugins[part] ?? []).map((x) => x.id),
    ...all.map((e) => e.id),
  ]);
  return [...ids]
    .filter((id) => id !== PLUGINS_HERE && !shown.has(id))
    .map((id) => rowOf(t, part, plugins, all.find((e) => e.id === id) ?? { id }))
    .filter((x) => !x.gone);
}

/** `b` 和 `a` 差在哪，一句一样；说法和「说一句话改」回的一样 */
export function pageLines(t: Translate, a: ItemPage, b: ItemPage, plugins: PagePlugins): string[] {
  const own = (part: PagePart, id: string) => rowOf(t, part, plugins, { id }).name;
  return diffPage(a, b, pluginIds(plugins)).map((d) => {
    const name = (id: string, from: ItemPage) =>
      entriesOf(from, d.part).find((e) => e.id === id)?.name ?? own(d.part, id);
    const did =
      d.did === 'move' || d.did === 'on' ? `${d.did}_${d.after ? 'after' : 'first'}` : d.did;
    return t(`ip.did.${did}`, {
      part: t(`ip.part.${d.part}`),
      name: name(d.id, d.did === 'on' ? b : a),
      to: d.did === 'rename' ? d.name || own(d.part, d.id) : d.after ? name(d.after, b) : '',
    });
  });
}
