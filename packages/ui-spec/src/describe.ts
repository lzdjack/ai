// 按清单生成给 AI 的说明（docs/06 §16.19）：交卡的工具把它写进自己的说明里，AI 只看得到本场合的零件。
// 每个零件的属性名和限制从 TypeBox 清单里读，这里只配一句它是干什么的。
import type { TSchema } from 'typebox';
import { OCCASION_LIMITS, UI_PARTS, UI_REF_KINDS, UI_TONES, type UiCardOccasion } from './spec.ts';

const WHAT: Record<string, string> = {
  card: 'the root; its children are the blocks, top to bottom',
  suggestion: 'the root of a triage suggestion card; its children are the blocks, top to bottom',
  form: 'the root of a form card; its children are the blocks, top to bottom',
  stats: 'a row of 2 to 4 numbers, each with a short label',
  text: 'a short paragraph, plain text',
  list: 'up to 8 rows (at most 3 in suggestion) with title, optional sub line, optional ref to open',
  table: 'up to 4 columns and 8 rows',
  progress: 'up to 6 steps in order',
  link: 'one link to a page; it goes last',
  button: 'runs one tool by name when the person clicks it, as that person',
  field:
    'one triage field suggestion (current -> value, reason, optional quote, confidence, optional rule_id); actions are rendered by the workbench, never AI buttons',
  missing: 'missing ticket info keys and optional request_id',
  input: 'a single-line or multi-line plain-text input field (<=500 chars)',
  select: 'a dropdown whose options are provided by the system, with optional free-text "other"',
  checkbox: 'a boolean yes/no toggle',
};

type Schema = TSchema & {
  properties?: Record<string, Schema>;
  items?: Schema;
  required?: string[];
  minItems?: number;
  maxItems?: number;
  maxLength?: number;
};

function shape(s: Schema): string {
  if (s.properties)
    return `{${Object.entries(s.properties)
      .filter(([k]) => k !== 'source_tool')
      .map(([k, v]) => `${k}${s.required?.includes(k) ? '' : '?'}: ${shape(v)}`)
      .join(', ')}}`;
  if (s.items) {
    const n = s.maxItems !== undefined ? ` (${s.minItems ?? 0}-${s.maxItems})` : '';
    return `[${shape(s.items)}]${n}`;
  }
  const values = (s as { enum?: unknown[] }).enum;
  if (values) return values.map((x) => JSON.stringify(x)).join('|');
  const t = (s as { type?: string; anyOf?: Schema[]; const?: unknown }).type;
  const any = (s as { anyOf?: Schema[] }).anyOf;
  if (any) return any.map((x) => ('const' in x ? JSON.stringify(x.const) : shape(x))).join('|');
  if (t === 'string') return s.maxLength ? `string(<=${s.maxLength})` : 'string';
  return t ?? 'any';
}

export function describeParts(occasion: UiCardOccasion): string {
  const parts = UI_PARTS[occasion];
  const limits = OCCASION_LIMITS[occasion];
  const lines = Object.entries(parts).map(
    ([type, schema]) => `- ${type}: ${WHAT[type] ?? ''}. props ${shape(schema as Schema)}`,
  );
  const perKindNote = Object.entries(limits.perKind)
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
  const rules = `Rules: ${limits.minBlocks}-${limits.maxBlocks} blocks; at most ${limits.sameKind} of a kind${perKindNote ? ` (${perKindNote})` : ''}${limits.maxListItems ? `; list at most ${limits.maxListItems} items` : ''}${limits.maxFormFields ? `; at most ${limits.maxFormFields} form fields total` : ''}; under ${limits.maxBytes} bytes; tone is one of ${UI_TONES.join(', ')}; ref is ${UI_REF_KINDS.map((k) => `${k}:<id>`).join(', ')} (tickets as ticket:M-12).`;
  const example =
    occasion === 'suggestion'
      ? 'Example: {"root":"s","elements":{"s":{"type":"suggestion","props":{"title":"Triage"},"children":["t","f1","m"]},"t":{"type":"text","props":{"text":"Filter state resets after reload."}},"f1":{"type":"field","props":{"key":"severity","label":"Severity","current":"P2","value":"P1","reason":"Blocks primary list view","confidence":"high","source":"<call id>"}},"m":{"type":"missing","props":{"keys":["repro_steps","environment"]}}}}'
      : occasion === 'form'
        ? 'Example: {"root":"f","elements":{"f":{"type":"form","props":{"title":"More info"},"children":["i1","s1"]},"i1":{"type":"input","props":{"name":"repro_steps","label":"Steps to reproduce","multiline":true,"max_length":500}},"s1":{"type":"select","props":{"name":"account","label":"Account","options":[{"value":"admin","label":"Admin"}],"allow_other":true}}}}'
        : 'Example: {"root":"c","elements":{"c":{"type":"card","props":{"title":"Morning"},"children":["s","t"]},"s":{"type":"stats","props":{"items":[{"label":"New","value":3,"source":"<call id>"},{"label":"To review","value":1,"tone":"blue","source":"<call id>"}]}},"t":{"type":"text","props":{"text":"M-12 waits for your review first."}}}}';
  return [
    `The card is JSON: {"root": "<id>", "elements": {"<id>": {"type", "props", "children"?}}}. Only the root (type "${occasion}") has children.`,
    'Parts:',
    ...lines,
    rules,
    'Every number, row, and field carries "source": the id of the tool call in this turn it came from; a stats value must appear in that call\'s result. Links are paths in this app ("/tickets") or addresses from this turn\'s tool results. A button\'s args may use "$item.ref" for the row it sits on, or "$item.id" for the part of its ref after the colon (M-12 for ticket:M-12). For an action found with find_action the button\'s tool is "do_action" and its args are {"action": its id, plus what it takes}, all on one level.',
    example,
  ].join('\n');
}

import { LAYOUT_CHILDREN, type LayoutOptions } from './layout.ts';
import { LAYOUT_LIMITS, LAYOUT_PARTS } from './spec.ts';
type LayoutQuery = LayoutOptions['catalog']['queries'][number];
/** 一个查询收哪些条件；前面有一个的条件它全都收，就只写多出来的，不重复一遍 */
function queryArgs(q: LayoutQuery, before: LayoutQuery[]): string {
  const own = (x: LayoutQuery) => (x.parameters as Schema).properties ?? {};
  const mine = own(q);
  const same = before.find((x) => {
    const all = Object.entries(own(x));
    return all.length > 0 && all.every(([k, v]) => mine[k] && shape(mine[k]) === shape(v));
  });
  if (!same) return shape(q.parameters as Schema);
  const more = Object.fromEntries(Object.entries(mine).filter(([k]) => !(k in own(same))));
  return `all args of ${same.name}, plus ${shape({ ...(q.parameters as Schema), properties: more })}`;
}

export function describeLayout(catalog: LayoutOptions['catalog']) {
  return [
    `JSON: {root:"page-id",elements:{id:{type,props,children?:[id]}}}. Root page contains one tabs alone or cards/groups/cols. No shared children. Put link last, at most one stats per card. Only site paths. Only in ticket_side and item_page: $ticket.ref, $ticket.project, $ticket.value (as value, next to field: same as this ticket), fields (the ticket's own, editable), image and longtext from report. longtext takes text or from, not both. $item.id and $item.ref only in row actions. Bind stats to count, list to rows, table to rows or groups. Never give literal counts or rows.`,
    JSON.stringify(LAYOUT_LIMITS),
    ...Object.entries(LAYOUT_PARTS).map(
      ([k, v]) =>
        k + ' ' + shape(v as Schema) + ' children: ' + (LAYOUT_CHILDREN[k]?.join('|') ?? 'none'),
    ),
    ...catalog.queries.map(
      (q, i) =>
        q.name +
        ' ' +
        q.shapes.join('|') +
        ' args ' +
        queryArgs(q, catalog.queries.slice(0, i)) +
        ' fields ' +
        Object.keys(q.fields).join(','),
    ),
    'Item fields: ' + catalog.item_fields.map((x) => x.key).join(','),
    'Button tools: ' + catalog.tools.join(','),
  ].join('\n');
}
