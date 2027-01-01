import { Value } from 'typebox/value';
import type { TSchema } from 'typebox';
import { plain, isSitePath } from './check.ts';
import {
  LAYOUT_LIMITS as limits,
  LAYOUT_PARTS,
  UiSpec,
  type LayoutBinding,
  type LayoutProps,
  type UiAction,
} from './spec.ts';

export interface LayoutOptions {
  slot: string;
  catalog: {
    queries: readonly {
      name: string;
      parameters: object;
      shapes: readonly string[];
      fields: Record<string, string>;
      ref?: string;
      title?: string;
    }[];
    tools: readonly string[];
    /** 「填字段」能放的 */
    item_fields: readonly { key: string }[];
  };
}
export interface LayoutProblem {
  element: string;
  code: string;
  params: Record<string, string | number>;
}
const containers = ['cols', 'group', 'card'];
export const LAYOUT_CHILDREN: Record<string, string[]> = {
  page: ['tabs', ...containers],
  tabs: ['tab'],
  tab: containers,
  group: ['cols', 'card'],
  cols: ['card'],
  card: ['stats', 'text', 'fields', 'image', 'longtext', 'list', 'table', 'link', 'button'],
};
/** 跟着一件事走的地方：能用「这件事」的编号、项目和字段 */
export const onItem = (slot: string) =>
  slot === 'ticket_side' || slot === 'item_page' || slot.startsWith('item_page:');
const ITEM_VARIABLES = ['$ticket.ref', '$ticket.project', '$ticket.value'];

function cleaned(value: unknown): unknown {
  if (typeof value === 'string') return plain(value);
  if (Array.isArray(value)) return value.map(cleaned);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        k === 'href' || k === 'query' || k === 'tool' ? v : cleaned(v),
      ]),
    );
  return value;
}
const propertiesOf = (q: { parameters: object }) =>
  (q.parameters as { properties?: object }).properties ?? {};
function validVariable(value: unknown, allowed: string[]): boolean {
  if (typeof value === 'string') return !value.startsWith('$') || allowed.includes(value);
  return (
    !value ||
    typeof value !== 'object' ||
    Object.values(value).every((v) => validVariable(v, allowed))
  );
}

export function checkLayout(
  raw: unknown,
  { catalog, slot }: LayoutOptions,
): { ok: true; spec: UiSpec } | { ok: false; problems: LayoutProblem[] } {
  const problems: LayoutProblem[] = [];
  function fail(element: string, reason: string, params: LayoutProblem['params'] = {}) {
    problems.push({ element, code: 'layout.' + reason, params });
  }
  if (!Value.Check(UiSpec, raw)) {
    fail('', 'structure');
    return { ok: false, problems };
  }
  const spec = structuredClone(raw);
  if (new TextEncoder().encode(JSON.stringify(spec)).length > limits.maxBytes) {
    fail(spec.root, 'bytes');
    return { ok: false, problems };
  }
  const seen = new Set<string>();
  let cards = 0,
    bindings = 0;
  function visit(id: string, allowed: string[]) {
    const el = spec.elements[id];
    if (!Object.hasOwn(spec.elements, id) || !el || seen.has(id)) {
      fail(id, 'structure');
      return;
    }
    seen.add(id);
    const { type } = el;
    if (!Object.hasOwn(LAYOUT_PARTS, type)) {
      fail(id, 'unknown');
      return;
    }
    if (!allowed.includes(type)) {
      fail(id, 'parent');
      return;
    }
    const p = (el.props = cleaned(el.props) as Record<string, unknown>);
    const schema = LAYOUT_PARTS[type as keyof typeof LAYOUT_PARTS];
    if (!Value.Check(schema as TSchema, p as unknown)) {
      fail(
        id,
        type === 'table' && Array.isArray(p.columns) && p.columns.length > 4
          ? 'table_too_many_columns'
          : 'props',
      );
      return;
    }
    const ids = el.children ?? [],
      n = ids.length;
    const types = ids.map((k) => spec.elements[k]?.type);
    const accepts = LAYOUT_CHILDREN[type];
    if (
      (accepts ? !n : n > 0) ||
      (type === 'page' && types.includes('tabs') && n !== 1) ||
      (type === 'tabs' && (n < 2 || n > limits.tabs)) ||
      (type === 'cols' && (n < 2 || n > limits.cols))
    )
      fail(id, 'children');
    if (type === 'card') {
      cards++;
      if (
        n > limits.blocks ||
        types.filter((t) => t === 'stats').length > 1 ||
        types.slice(0, -1).includes('link')
      )
        fail(id, 'card');
    }
    function bind(b: LayoutBinding, shapes: string[], fields: string[] = []) {
      bindings++;
      const q = catalog.queries.find((x) => x.name === b.query);
      if (!q || !q.shapes.some((s) => shapes.includes(s))) return fail(id, 'query');
      if (!validVariable(b.args, onItem(slot) ? ITEM_VARIABLES : [])) fail(id, 'context');
      // 「和这件事一样」只能用在字段的值上，还得说是哪个字段
      if (
        Object.entries(b.args).some(([k, v]) => v === '$ticket.value' && k !== 'value') ||
        (b.args.value !== undefined && b.args.field === undefined && 'field' in propertiesOf(q))
      )
        fail(id, 'args');
      if (!Value.Check({ ...q.parameters, additionalProperties: false } as TSchema, b.args))
        fail(id, 'args');
      if (type === 'list' && p.button && q.title && !q.ref) fail(id, 'list_button_needs_ref');
      if (fields.some((k) => !Object.hasOwn(q.fields, k))) fail(id, 'field');
    }
    function button(a: UiAction) {
      if (!catalog.tools.includes(a.tool) || a.tool.startsWith('computer_'))
        fail(id, 'button_tool_not_allowed');
      if (!validVariable(a.args, type === 'list' ? ['$item.ref', '$item.id'] : []))
        fail(id, 'args');
    }
    if (type === 'stats')
      for (const item of (p as LayoutProps<'stats'>).items) bind(item.bind, ['count']);
    if (type === 'list') {
      const l = p as LayoutProps<'list'>;
      bind(l.bind, ['rows'], [...l.title_fields, ...l.sub_fields]);
      if (l.button) button(l.button);
    }
    if (type === 'table') {
      const t = p as LayoutProps<'table'>;
      bind(
        t.bind,
        ['rows', 'groups'],
        t.columns.map((c) => c.field),
      );
    }
    if (type === 'fields') {
      const { fields } = p as LayoutProps<'fields'>;
      if (!onItem(slot)) fail(id, 'context');
      if (
        fields.some((f) => !catalog.item_fields.some((x) => x.key === f.key)) ||
        new Set(fields.map((f) => f.key)).size < fields.length
      )
        fail(id, 'item_field');
    }
    if (type === 'image' && !onItem(slot)) fail(id, 'context');
    if (type === 'longtext') {
      const l = p as LayoutProps<'longtext'>;
      if (!l.text === !l.from) fail(id, 'props');
      if (l.from && !onItem(slot)) fail(id, 'context');
    }
    if (type === 'button') button(p as UiAction);
    if (type === 'link' && (!isSitePath(String(p.href)) || String(p.href).includes('\\')))
      fail(id, 'link');
    const before = cards;
    for (const child of ids) visit(child, accepts ?? []);
    if (type === 'tab' && cards - before > limits.perTab) fail(id, 'per_tab');
  }
  visit(spec.root, ['page']);
  for (const id of Object.keys(spec.elements)) if (!seen.has(id)) fail(id, 'structure');
  if (cards > limits.cards) fail(spec.root, 'cards');
  if (bindings > limits.bindings) fail(spec.root, 'bindings');
  return problems.length ? { ok: false, problems } : { ok: true, spec };
}
