// What a plugin says of itself for people and the AI to choose by (docs/10 §7.2): the same names and
// meanings as the core's own actions have, so the AI reads both alike. The core refuses a manifest that
// leaves any of it out, naming what is missing; plugin-kit checks the same when the plugin starts.
import { Type, type Static } from 'typebox';

const Text = (maxLength: number) => Type.String({ minLength: 1, maxLength });
const Key = Type.String({ pattern: '^[a-z][a-z0-9_]{0,39}$' });

/** What the whole plugin is for, and what it is not. */
export const PluginAbout = Type.Object({ does: Text(300), not_for: Text(300) });
export type PluginAbout = Static<typeof PluginAbout>;

/** What somebody says and what the capability is then given; what was not said may be left out. */
export const CapabilityExample = Type.Object({
  say: Text(200),
  args: Type.Record(Type.String(), Type.Unknown()),
});
export type CapabilityExample = Static<typeof CapabilityExample>;

/** On each capability of a manifest, beside its name, kind and schema. */
export const CapabilityTold = Type.Object({
  title: Type.Optional(Text(40)),
  /** what happens once it is done */
  description: Type.Optional(Text(500)),
  use_when: Type.Optional(Text(300)),
  /** what it does not cover, so it is not taken for one like it */
  not_for: Type.Optional(Text(300)),
  examples: Type.Optional(Type.Array(CapabilityExample, { maxItems: 10 })),
  /** what it did can be taken back with the plugin's own capabilities */
  undoable: Type.Optional(Type.Boolean()),
});
export type CapabilityTold = Static<typeof CapabilityTold>;

/** The kinds of value a plugin may put on a ticket, or ask for. */
export const ITEM_DATA_TYPES = ['text', 'number', 'date', 'datetime', 'boolean'] as const;
const DataType = Type.Enum(ITEM_DATA_TYPES);

/** Data the plugin puts on a ticket for everybody who sees the ticket (docs/10 §7.5). */
export const ItemData = Type.Object({
  key: Key,
  title: Text(40),
  type: DataType,
  means: Text(200),
});
export type ItemData = Static<typeof ItemData>;

const closed = { additionalProperties: false };
/** What the plugin needs of others, never saying whose (docs/10 §7.4, §7.5): a thing done, or data. */
export const PluginNeed = Type.Union([
  Type.Object(
    {
      key: Key,
      kind: Type.Optional(Type.Literal('action')),
      what: Text(200),
      /** what it hands over, each with what it is */
      gives: Type.Optional(Type.Record(Type.String(), Text(200))),
    },
    closed,
  ),
  Type.Object(
    {
      key: Key,
      kind: Type.Literal('data'),
      what: Text(200),
      type: DataType,
      /** told when it changes */
      on_change: Type.Optional(Type.Boolean()),
    },
    closed,
  ),
]);
export type PluginNeed = Static<typeof PluginNeed>;

export const TOLD_FIELDS = [
  'title',
  'description',
  'use_when',
  'not_for',
  'examples',
  'does',
] as const;
export type ToldField = (typeof TOLD_FIELDS)[number];

type Told = CapabilityTold & {
  name: string;
  kind: string;
  app_only?: boolean | undefined;
  input_schema?: object | undefined;
};
interface Telling {
  about?: Partial<PluginAbout> | undefined;
  contributes?: { capabilities?: readonly Told[] | undefined } | undefined;
}

/** What is left out, by capability; `name` null: of the whole plugin. */
export interface Untold {
  name: string | null;
  title: string | null;
  fields: ToldField[];
}

/**
 * What a manifest leaves out that it has to say. An event is only listened to; a capability only the
 * plugin's own page calls (`app_only`) is chosen by nobody, so its description is enough.
 */
export function untoldIn(m: Telling): Untold[] {
  const empty = (x: unknown) => (typeof x === 'string' ? !x.trim() : !(x as unknown[])?.length);
  const of = (name: string | null, x: object | undefined, needs: readonly ToldField[]) => {
    const said = (x ?? {}) as Partial<Record<ToldField, unknown>>;
    const fields = needs.filter((k) => empty(said[k]));
    const title = typeof said.title === 'string' && said.title.trim() ? said.title : null;
    return fields.length ? [{ name, title, fields }] : [];
  };
  return [
    ...of(null, m.about, ['does', 'not_for']),
    ...(m.contributes?.capabilities ?? []).flatMap((c) =>
      c.kind === 'event'
        ? []
        : of(
            c.name,
            c,
            c.app_only
              ? ['description']
              : ['title', 'description', 'use_when', 'not_for', 'examples'],
          ),
    ),
  ];
}

const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
/** By its `type` and `enum` only: a pattern somebody wrote is not run in the core. */
const fits = (s: { type?: unknown; enum?: unknown }, v: unknown) =>
  (s.type === undefined ||
    [s.type].flat().some((t) => t === typeOf(v) || (t === 'integer' && Number.isInteger(v)))) &&
  (!Array.isArray(s.enum) || s.enum.includes(v));

/** The examples giving something the capability does not take: which one, and the argument. */
export function strayExamples(c: Told): { at: number; arg: string }[] {
  const takes = ((c.input_schema as { properties?: Record<string, object> } | undefined)
    ?.properties ?? {}) as Record<string, object>;
  return (c.examples ?? []).flatMap((e, at) =>
    Object.entries(e.args).flatMap(([arg, v]) =>
      Object.hasOwn(takes, arg) && fits(takes[arg]!, v) ? [] : [{ at, arg }],
    ),
  );
}

/** What is wrong with the arguments of a call, by the names the schema gives them. */
export interface ArgsFault {
  /** required and not given */
  missing: string[];
  /** not of the kind the schema says, or not taken at all */
  wrong: string[];
}
type Param = { title?: string; type?: unknown; enum?: unknown };
interface ParamSchema {
  properties?: Record<string, Param>;
  required?: string[];
  additionalProperties?: unknown;
}

/**
 * Whether a capability can be called with these arguments (docs/10 §7.5), before it is; null: it can.
 * One it does not know is only refused when its schema says it takes no others.
 */
export function argsFault(
  schema: object | undefined,
  args: Record<string, unknown>,
): ArgsFault | null {
  const s = (schema ?? {}) as ParamSchema;
  const takes = s.properties ?? {};
  const missing = (s.required ?? []).filter((k) => args[k] === undefined || args[k] === null);
  const wrong = Object.entries(args).flatMap(([k, v]) =>
    v === undefined || missing.includes(k)
      ? []
      : Object.hasOwn(takes, k)
        ? fits(takes[k]!, v)
          ? []
          : [k]
        : s.additionalProperties === false
          ? [k]
          : [],
  );
  return missing.length || wrong.length ? { missing, wrong } : null;
}

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** Whether a value is of the kind an `item_data` of a manifest says. */
export function isItemValue(type: ItemData['type'], v: unknown): v is ItemValue {
  if (type === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (type === 'boolean') return typeof v === 'boolean';
  if (typeof v !== 'string' || v.length > 500) return false;
  if (type === 'date') return DAY.test(v);
  return type === 'text' || (DAY.test(v.slice(0, 10)) && !Number.isNaN(Date.parse(v)));
}
export type ItemValue = string | number | boolean;
