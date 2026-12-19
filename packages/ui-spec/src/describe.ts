// 按清单生成给 AI 的说明（docs/06 §16.19）：交卡的工具把它写进自己的说明里，AI 只看得到本场合的零件。
// 每个零件的属性名和限制从 TypeBox 清单里读，这里只配一句它是干什么的。
import type { TSchema } from 'typebox';
import { CARD_LIMITS, UI_PARTS, UI_REF_KINDS, UI_TONES, type UiOccasion } from './spec.ts';

const WHAT: Record<string, string> = {
  card: 'the root; its children are the blocks, top to bottom',
  stats: 'a row of 2 to 4 numbers, each with a short label',
  text: 'a short paragraph, plain text',
  list: 'up to 8 rows (title, optional sub line, optional ref to open), optional button on each row',
  table: 'up to 4 columns and 8 rows',
  progress: 'up to 6 steps in order',
  link: 'one link to a page; it goes last',
  button: 'runs one tool by name when the person clicks it, as that person',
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
  const t = (s as { type?: string; anyOf?: Schema[]; const?: unknown }).type;
  const any = (s as { anyOf?: Schema[] }).anyOf;
  if (any) return any.map((x) => ('const' in x ? JSON.stringify(x.const) : shape(x))).join('|');
  if (t === 'string') return s.maxLength ? `string(<=${s.maxLength})` : 'string';
  return t ?? 'any';
}

export function describeParts(occasion: UiOccasion): string {
  const parts = UI_PARTS[occasion];
  const lines = Object.entries(parts).map(
    ([type, schema]) => `- ${type}: ${WHAT[type] ?? ''}. props ${shape(schema as Schema)}`,
  );
  return [
    `The card is JSON: {"root": "<id>", "elements": {"<id>": {"type", "props", "children"?}}}. Only the root (type "${occasion}") has children.`,
    'Parts:',
    ...lines,
    `Rules: ${CARD_LIMITS.minBlocks}-${CARD_LIMITS.maxBlocks} blocks; at most ${CARD_LIMITS.sameKind} of a kind and 1 stats; under ${CARD_LIMITS.maxBytes} bytes; tone is one of ${UI_TONES.join(', ')}; ref is ${UI_REF_KINDS.map((k) => `${k}:<id>`).join(', ')} (tickets as ticket:M-12).`,
    'Every number and row carries "source": the id of the tool call in this turn it came from; a stats value must appear in that call\'s result. Links are paths in this app ("/tickets") or addresses from this turn\'s tool results. A button\'s args may use "$item.ref" for the row it sits on, or "$item.id" for the part of its ref after the colon (M-12 for ticket:M-12).',
    'Example: {"root":"c","elements":{"c":{"type":"card","props":{"title":"Morning"},"children":["s","t"]},"s":{"type":"stats","props":{"items":[{"label":"New","value":3,"source":"<call id>"},{"label":"To review","value":1,"tone":"blue","source":"<call id>"}]}},"t":{"type":"text","props":{"text":"M-12 waits for your review first."}}}}',
  ].join('\n');
}

import { LAYOUT_CHILDREN, type LayoutOptions } from './layout.ts';
import { LAYOUT_LIMITS, LAYOUT_PARTS } from './spec.ts';
export function describeLayout(catalog: LayoutOptions['catalog']) {
  return [
    'JSON: {root:"page-id",elements:{id:{type,props,children?:[id]}}}. Root page contains one tabs alone or cards/groups/cols. No shared children. Put link last and at most one stats per card. Only site paths. Use $ticket.ref or $ticket.project only in ticket_side, $item.id and $item.ref only in row actions. Bind stats to count, list to rows, table to rows or groups. Never give literal counts or rows.',
    JSON.stringify(LAYOUT_LIMITS),
    ...Object.entries(LAYOUT_PARTS).map(
      ([k, v]) =>
        k + ' ' + shape(v as Schema) + ' children: ' + (LAYOUT_CHILDREN[k]?.join('|') ?? 'none'),
    ),
    ...catalog.queries.map(
      (q) =>
        q.name +
        ' ' +
        q.shapes.join('|') +
        ' args ' +
        shape(q.parameters as Schema) +
        ' fields ' +
        Object.keys(q.fields).join(','),
    ),
    'Button tools: ' + catalog.tools.join(','),
  ].join('\n');
}
