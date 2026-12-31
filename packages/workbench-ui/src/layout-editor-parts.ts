import {
  LAYOUT_CHILDREN,
  type UiSpec,
  type UiElement,
  type LayoutCatalog,
} from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';
export const nameOf = (t: Translate, q: LayoutCatalog['queries'][number]) =>
  q.title ?? t('ly.query.' + q.name);
export function parent(s: UiSpec, id: string) {
  return Object.keys(s.elements).find((k) => s.elements[k]?.children?.includes(id));
}
export function ancestor(s: UiSpec, id: string, type: string): string | undefined {
  for (let key: string | undefined = id; key; key = parent(s, key))
    if (s.elements[key]?.type === type) return key;
}
export function dropPart(s: UiSpec, id: string) {
  const owner = parent(s, id);
  if (owner) s.elements[owner]!.children = s.elements[owner]!.children?.filter((k) => k !== id);
  for (const child of s.elements[id]?.children ?? []) dropPart(s, child);
  delete s.elements[id];
}
export function insertPart(
  s: UiSpec,
  type: string,
  target: string,
  t: Translate,
  /** 「填字段」先放哪一项 */
  field?: string,
) {
  const query = 'find_tickets';
  const e = s.elements;
  function make(type: string, props: UiElement['props'] = {}, children?: string[]) {
    const id = crypto.randomUUID();
    e[id] = { type, props, ...(children ? { children } : {}) };
    return id;
  }
  const card = () =>
    make('card', { title: t('ly.new') }, [make('text', { text: t('ly.default_text') })]);
  const tab = (n: number, children: string[] = [card()]) =>
    make('tab', { label: t('ly.tab', { n }) }, children);
  const root = e[s.root]!;
  if (type === 'tabs') {
    const current = e[root.children?.[0] ?? ''];
    if (current?.type === 'tabs') {
      const key = tab(current.children!.length + 1);
      current.children!.push(key);
      return key;
    }
    const first = tab(1, root.children?.length ? root.children : undefined);
    root.children = [make('tabs', {}, [first, tab(2)])];
    return first;
  }
  const owner = ancestor(s, target, 'tab') ?? s.root;
  const group = ancestor(s, target, 'group');
  const cols = ancestor(s, target, 'cols');
  const content = LAYOUT_CHILDREN.card!.includes(type);
  let container = content
    ? ancestor(s, target, 'card')
    : type === 'group'
      ? owner
      : type === 'card' && cols && e[cols]!.children!.length < 3
        ? cols
        : (group ?? owner);
  if (!container) {
    container = make('card', {}, []);
    (e[group ?? owner]!.children ??= []).push(container);
  }
  const bind = {
    query,
    args: {},
  };
  const props: Record<string, UiElement['props']> = {
    text: { text: t('ly.default_text') },
    link: { label: t('ly.board'), href: '/layouts/board' },
    button: { label: t('ly.query.find_tickets'), tool: 'find_tickets', args: {} },
    stats: {
      items: [
        { label: t('ly.total'), bind },
        { label: t('ly.condition.mine'), bind: { query, args: { mine: true } }, tone: 'blue' },
      ],
    },
    list: { bind, title_fields: ['title'], sub_fields: [], limit: 5 },
    fields: { fields: field ? [{ key: field }] : [] },
    image: { from: 'report' },
    longtext: { from: 'report' },
    table: { bind, columns: [{ field: 'title', label: t('ly.field.title') }], limit: 5 },
  };
  const key =
    type === 'card'
      ? card()
      : type === 'cols'
        ? make('cols', {}, [card(), card()])
        : type === 'group'
          ? make('group', {}, [card()])
          : make(type, props[type]);
  const siblings = (e[container]!.children ??= []);
  const i = siblings.indexOf(target);
  siblings.splice(i < 0 ? siblings.length : i + 1, 0, key);
  return key;
}
/** A part tree without its random keys, so two versions compare by what they show. */
function shape(s: UiSpec, id: string): unknown {
  const x = s.elements[id];
  return (
    x && { type: x.type, props: x.props, children: (x.children ?? []).map((k) => shape(s, k)) }
  );
}
function tabsOf(s: UiSpec) {
  const first = s.elements[s.elements[s.root]?.children?.[0] ?? ''];
  if (first?.type !== 'tabs') return new Map([['', JSON.stringify(shape(s, s.root))]]);
  return new Map(
    (first.children ?? []).map((k) => [
      String(s.elements[k]?.props.label ?? ''),
      JSON.stringify(shape(s, k)),
    ]),
  );
}
export type TabDiff = { missing: string[]; added: string[]; changed: string[]; same: string[] };
/** How an old version differs from the current one, tab by tab (01 历史版本「第 N 版和现在比」). */
export function compareTabs(old: UiSpec, now: UiSpec): TabDiff {
  const a = tabsOf(old),
    b = tabsOf(now);
  const d: TabDiff = { missing: [], added: [], changed: [], same: [] };
  for (const [k, v] of b) (a.has(k) ? (a.get(k) === v ? d.same : d.changed) : d.missing).push(k);
  for (const k of a.keys()) if (!b.has(k)) d.added.push(k);
  return d;
}
