// Which plugin does what another one needs (docs/10 §7.4, §7.5): a plugin says in `needs` what it needs
// and never whose; an admin chooses who does it, for the whole workspace or for one project, and how
// what is handed over fits what the other takes. The closest level counts.
import { Type, type Static } from 'typebox';
import { ITEM_DATA_TYPES } from '@cloudcraft/slot-contract';
import { Nullable } from './schema-kit.ts';

const Uuid = Type.String({ format: 'uuid' });
const closed = { additionalProperties: false };
const Value = Type.Union([Type.String({ maxLength: 500 }), Type.Number(), Type.Boolean()]);

/** What one input of the chosen capability is given: something the need hands over, or always the same. */
export const LinkArg = Type.Union([
  Type.Object({ from: Type.String({ minLength: 1, maxLength: 80 }) }, closed),
  Type.Object({ value: Value }, closed),
]);
export type LinkArg = Static<typeof LinkArg>;
export const LinkArgs = Type.Record(Type.String({ minLength: 1, maxLength: 80 }), LinkArg, {
  maxProperties: 40,
});
export type LinkArgs = Static<typeof LinkArgs>;

/**
 * ok; off: the one chosen is turned off; gone: it is not installed any more; broken: it no longer has
 * the capability or the data, or what it is handed does not fit (`names` says what).
 */
export const LINK_STATES = ['ok', 'off', 'gone', 'broken'] as const;
export type LinkState = (typeof LINK_STATES)[number];

export const PluginLink = Type.Object({
  id: Uuid,
  /** null: every project without one of its own */
  project_id: Nullable(Uuid),
  project_name: Nullable(Type.String()),
  module_id: Type.String(),
  module_name: Type.String(),
  /** the capability's name, or the key of the data */
  target: Type.String(),
  target_title: Type.String(),
  args: LinkArgs,
  agreed_by: Nullable(Type.String()),
  agreed_at: Type.String(),
  state: Type.Enum(LINK_STATES),
  /** broken: the inputs that are missing or do not fit; none: the target itself is not there */
  names: Type.Array(Type.String()),
  /** how often it did not work in the last seven days */
  failures: Type.Integer(),
});
export type PluginLink = Static<typeof PluginLink>;

export const PluginNeedRow = Type.Object({
  key: Type.String(),
  kind: Type.Enum(['action', 'data']),
  what: Type.String(),
  gives: Type.Array(Type.Object({ key: Type.String(), means: Type.String() })),
  type: Nullable(Type.Enum(ITEM_DATA_TYPES)),
  on_change: Type.Boolean(),
  links: Type.Array(PluginLink),
});
export type PluginNeedRow = Static<typeof PluginNeedRow>;

/** Another plugin that has this one do something for it, or reads its data. */
export const PluginUsedBy = Type.Object({
  module_id: Type.String(),
  module_name: Type.String(),
  need: Type.String(),
  what: Type.String(),
  target_title: Type.String(),
});
export type PluginUsedBy = Static<typeof PluginUsedBy>;

/** A link the version on offer would break; `names`: the inputs that would not fit any more. */
export const PluginBreak = Type.Object({
  link_id: Uuid,
  module_id: Type.String(),
  module_name: Type.String(),
  need: Type.String(),
  what: Type.String(),
  project_id: Nullable(Uuid),
  project_name: Nullable(Type.String()),
  names: Type.Array(Type.String()),
});
export type PluginBreak = Static<typeof PluginBreak>;

/** Where the caller may choose who does it: for every project, or only in these. */
export const LinkPlaces = Type.Object({
  everywhere: Type.Boolean(),
  projects: Type.Array(Type.Object({ id: Uuid, name: Type.String() })),
});
export type LinkPlaces = Static<typeof LinkPlaces>;

export const PluginLinks = Type.Object({
  places: LinkPlaces,
  needs: Type.Array(PluginNeedRow),
  used_by: Type.Array(PluginUsedBy),
  /** an upgrade waits: what it would break */
  breaks: Type.Array(PluginBreak),
});
export type PluginLinks = Static<typeof PluginLinks>;

/** Something that could do it, with what it takes and how what the need hands over would fit. */
export const LinkOption = Type.Object({
  module_id: Type.String(),
  module_name: Type.String(),
  target: Type.String(),
  target_title: Type.String(),
  /** what it does, or what the data means */
  about: Type.String(),
  inputs: Type.Array(
    Type.Object({
      key: Type.String(),
      title: Type.String(),
      type: Type.Enum(['string', 'number', 'boolean', 'other']),
      required: Type.Boolean(),
      choices: Type.Array(Type.String()),
    }),
  ),
  /** what goes by the same name on both sides; the rest a person fills in */
  args: LinkArgs,
});
export type LinkOption = Static<typeof LinkOption>;
export const LinkOptions = Type.Object({ items: Type.Array(LinkOption) });
export type LinkOptions = Static<typeof LinkOptions>;

/**
 * What the AI thinks fits each need nobody was chosen for. Option null: with no `choices` nothing here
 * could do it, else a person chooses — the AI was not sure, or could not be asked.
 */
export const LinkSuggestion = Type.Object({
  need: Type.String(),
  option: Nullable(LinkOption),
  choices: Type.Integer({ description: 'how many could do it' }),
});
export const LinkSuggestions = Type.Object({ items: Type.Array(LinkSuggestion) });
export type LinkSuggestions = Static<typeof LinkSuggestions>;

export const SetPluginLinkRequest = Type.Object(
  {
    project_id: Nullable(Uuid),
    /** null: nobody at this level */
    to: Nullable(
      Type.Object(
        {
          module_id: Type.String({ minLength: 1, maxLength: 100 }),
          target: Type.String({ minLength: 1, maxLength: 80 }),
          args: Type.Optional(LinkArgs),
        },
        closed,
      ),
    ),
  },
  closed,
);
export type SetPluginLinkRequest = Static<typeof SetPluginLinkRequest>;

// ---------- the Host API (/v1/host/needs/*) ----------

export const HostNeedQuery = Type.Object({ ticket_id: Type.Optional(Uuid) });
export type HostNeedQuery = Static<typeof HostNeedQuery>;
export const HostNeedRequest = Type.Object(
  {
    /** the plugin's own number for this request: asked again with the same one, it is done once */
    id: Type.String({ minLength: 1, maxLength: 120 }),
    arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    ticket_id: Type.Optional(Uuid),
  },
  closed,
);
export type HostNeedRequest = Static<typeof HostNeedRequest>;
/** null takes it off the ticket */
export const HostItemDataRequest = Type.Object({ value: Nullable(Value) }, closed);
export type HostItemDataRequest = Static<typeof HostItemDataRequest>;

/** What plugins put on a ticket for everybody who sees it. */
export const PluginItemData = Type.Object({
  module_id: Type.String(),
  module_name: Type.String(),
  key: Type.String(),
  title: Type.String(),
  type: Type.Enum(ITEM_DATA_TYPES),
  value: Value,
  /** who was acting; null: the plugin by itself */
  by: Nullable(Type.String()),
  updated_at: Type.String(),
  /** false: the plugin is turned off, it stays as it was */
  live: Type.Boolean(),
});
export type PluginItemData = Static<typeof PluginItemData>;
