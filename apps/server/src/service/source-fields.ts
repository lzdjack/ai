// Custom fields of collected reports (docs/06 §4.8): what the core keeps of what a plugin says, how a
// rule's field conditions are read, and what of a ticket's fields is shown and given to the AI. The core
// only knows 「field + values」: no platform's field ids or field types are ever told apart here.
// The routes' side (listing and picking fields) is source-field-service.ts.
import {
  SOURCE_FIELD_LIMITS as MAX,
  type FieldCondition,
  type IntakeItem,
  type SourceFieldDef,
  type SourceFieldOption,
  type SourceFieldValue,
  type TicketField,
  type TicketSourceFields,
  type UncoveredValue,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { connectors, type tickets } from '../db/schema/index.ts';

type Ticket = typeof tickets.$inferSelect;

/** Cut by characters, never through one; a database text holds no zero character. */
const clip = (s: string) => {
  const t = s.replaceAll('\u0000', '');
  return t.length > MAX.text ? [...t].slice(0, MAX.text).join('') : t;
};

/** Options or values as kept: each id once, at most `max`; without an id the text is the id. */
function kept(options: readonly SourceFieldOption[], max: number): SourceFieldOption[] {
  const by = new Map<string, SourceFieldOption>();
  for (const o of options) {
    if (by.size === max) break;
    const text = clip(o.text);
    const id = clip(o.id) || text;
    // empty id and text: nothing filled in, which is an empty list
    if (id && !by.has(id)) by.set(id, { id, text: text || id });
  }
  return [...by.values()];
}

/** The fields a plugin listed, as kept. */
export function keepDefs(defs: readonly SourceFieldDef[]): SourceFieldDef[] {
  const by = new Map<string, SourceFieldDef>();
  for (const d of defs)
    if (!by.has(d.key))
      by.set(d.key, {
        key: d.key,
        name: clip(d.name),
        type_label: clip(d.type_label),
        options: d.options && kept(d.options, MAX.options),
      });
  return [...by.values()];
}

/** A report's fields as kept: those picked and still there, nothing a plugin added on its own. */
export function keepValues(
  fields: readonly SourceFieldValue[],
  picked: readonly TicketField[],
): SourceFieldValue[] {
  return picked.flatMap((p) => {
    const f = p.missing ? undefined : fields.find((x) => x.key === p.key);
    return f
      ? [{ key: p.key, name: clip(f.name) || p.name, values: kept(f.values, MAX.values) }]
      : [];
  });
}

/**
 * What a ticket has after its platform was asked again. A field not answered, or gone from the
 * platform, keeps what the ticket has. `dirty`: something to write; `changed`: a value the ticket
 * already had is another now (an option only renamed is not).
 */
export function mergeValues(had: readonly SourceFieldValue[], got: readonly SourceFieldValue[]) {
  let dirty = false;
  let changed = false;
  const next = new Map(had.map((f) => [f.key, f]));
  for (const f of got) {
    const old = next.get(f.key);
    if (old && JSON.stringify(shape(old)) === JSON.stringify(shape(f))) continue;
    dirty = true;
    if (old && ids(old) !== ids(f)) changed = true;
    next.set(f.key, f);
  }
  return { next: [...next.values()], dirty, changed };
}
// jsonb gives keys back in its own order
const shape = (f: SourceFieldValue) => [f.key, f.name, f.values.map((v) => [v.id, v.text])];
const ids = (f: SourceFieldValue) => JSON.stringify(f.values.map((v) => v.id).sort());

// ---------- conditions ----------

/** A rule as far as deciding takes it. */
export interface FieldRule {
  projectId: string | null;
  fieldConditions: FieldCondition[];
}

/** Whether a rule's condition can be on a field: it is there and has fixed options (06 §4.8 item 7). */
export const usable = (f: TicketField | undefined): f is TicketField =>
  !!f && !f.missing && f.options !== null;

const NOT_FILLED: SourceFieldOption = { id: '', text: '' };
/** The values a report has in a field, 「没填」 being one; undefined: the plugin did not say. */
const valuesOf = (item: Pick<IntakeItem, 'fields'>, key: string) => {
  const f = item.fields?.find((x) => x.key === key);
  return f && (f.values.length ? f.values : [NOT_FILLED]);
};

const meets = (item: Pick<IntakeItem, 'fields'>, c: FieldCondition) =>
  !!valuesOf(item, c.key)?.some((v) => c.values.some((x) => x.id === v.id));

/**
 * The rules that take a report, of those whose platform condition found it (06 §4.8 item 6): rules
 * whose field conditions all hold; only when there is none, the rules without any.
 */
export function rulesTaking<R extends FieldRule>(
  rules: readonly R[],
  item: Pick<IntakeItem, 'fields'>,
  picked: readonly TicketField[],
): R[] {
  const there = new Set(picked.filter(usable).map((f) => f.key));
  const holding = rules.filter(
    (r) =>
      r.fieldConditions.length > 0 &&
      r.fieldConditions.every((c) => there.has(c.key) && meets(item, c)),
  );
  return holding.length ? holding : rules.filter((r) => !r.fieldConditions.length);
}

/**
 * The values that leave a report without a rule: those no condition on their field names. When each is
 * named somewhere but no rule holds as a whole, all of them.
 */
export function uncovered(
  rules: readonly FieldRule[],
  item: Pick<IntakeItem, 'fields'>,
  picked: readonly TicketField[],
): UncoveredValue[] {
  const conditions = rules.flatMap((r) => r.fieldConditions);
  const all = picked
    .filter((f) => usable(f) && conditions.some((c) => c.key === f.key))
    .flatMap((f) => (valuesOf(item, f.key) ?? []).map((v) => ({ key: f.key, name: f.name, ...v })));
  const open = all.filter(
    (v) => !conditions.some((c) => c.key === v.key && c.values.some((x) => x.id === v.id)),
  );
  return open.length ? open : all;
}

/** A rule's conditions with the names the options have now. */
export const withTexts = (
  conditions: readonly FieldCondition[],
  picked: readonly TicketField[],
): FieldCondition[] =>
  conditions.map((c) => {
    const options = picked.find((f) => f.key === c.key)?.options ?? [];
    return {
      key: c.key,
      values: c.values.map((v) => ({
        id: v.id,
        text: options.find((o) => o.id === v.id)?.text ?? v.text,
      })),
    };
  });

// ---------- of a ticket ----------

/** What a ticket has in the fields its connector has picked now; null without any. */
export async function sourceFieldsOf(tx: Tx | Orm, t: Ticket): Promise<TicketSourceFields | null> {
  if (!t.connectorId || !t.sourceFields.length || !t.sourceFieldsAt) return null;
  const [c] = await tx
    .select({ picked: connectors.ticketFields })
    .from(connectors)
    .where(eq(connectors.id, t.connectorId));
  const items = (c?.picked ?? []).flatMap((p) => {
    const f = t.sourceFields.find((x) => x.key === p.key);
    return f ? [{ key: p.key, name: p.name, values: f.values }] : [];
  });
  return items.length ? { items, updated_at: t.sourceFieldsAt.toISOString() } : null;
}

/** All of a ticket's fields together are cut here for a model: they must not push its report out. */
const MODEL_CHARS = 8_000;

/** A ticket's fields as a model reads them, one line each. Untrusted: the caller fences them. */
export async function sourceFieldsText(tx: Tx | Orm, t: Ticket): Promise<string> {
  const f = await sourceFieldsOf(tx, t);
  const text = (f?.items ?? [])
    .map((x) => `${x.name}: ${x.values.map((v) => v.text).join(', ')}`)
    .join('\n');
  return text.length > MODEL_CHARS ? `${text.slice(0, MODEL_CHARS)}\n…` : text;
}
