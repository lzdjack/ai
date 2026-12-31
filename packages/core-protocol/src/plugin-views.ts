// What plugins show in the interface (docs/06 §12.2 `views`, §12.3 item 5; design PC-插件运行态规范):
// a view sits in one of the slots and is drawn by the core as a native card from what the plugin's
// `onView` answers, or a page or tab is the plugin's own interface (plugin-apps.ts); the 「插件设置」
// drawer is drawn from `contributes.configuration`; an action a plugin wants done waits in the bell as
// a confirmation card.
import { Type, type Static } from 'typebox';
import { McpToolResult, PluginActionField } from './capabilities.ts';
import { BADGE_TONES } from './host-api.ts';
import type { PluginViewRequest as ContractViewRequest } from '@cloudcraft/slot-contract';
import type { PluginSlot } from './modules.ts';

const Uuid = Type.String({ format: 'uuid' });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

/** How many entries of a slot stand on their own; the rest fold into 「+N」 (01 §3.2, 02). */
export const SLOT_LIMITS: Partial<Record<PluginSlot, number>> = {
  'dock.items': 4,
  'ticket.tabs': 2,
  'topbar.widgets': 2,
};

// ---------- a view's content ----------

/** A button on a card: runs one of the plugin's own tools through the registry (its key applies). */
export const PluginViewAction = Type.Object({
  label: Type.String({ minLength: 1, maxLength: 20 }),
  tool: Type.String({ minLength: 1, maxLength: 64 }),
  arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  primary: Type.Optional(Type.Boolean()),
  /** asked for in a dialog first; what is filled in joins `arguments` */
  fields: Type.Optional(Type.Array(PluginActionField, { maxItems: 20 })),
  /** asked whether to go on: it changes something */
  confirm: Type.Optional(Type.String({ maxLength: 200 })),
});
export type PluginViewAction = Static<typeof PluginViewAction>;

/**
 * One native card. Every slot reads the parts it has room for: a top-bar capsule the text and tone,
 * the header banner the text, the action area the buttons, the rest all of it. Plain text only.
 */
export const PluginViewContent = Type.Object({
  title: Type.Optional(Type.String({ maxLength: 60 })),
  text: Type.Optional(Type.String({ maxLength: 2000 })),
  tone: Type.Optional(Type.Enum(BADGE_TONES)),
  fields: Type.Optional(
    Type.Array(
      Type.Object({
        label: Type.String({ minLength: 1, maxLength: 30 }),
        value: Type.String({ maxLength: 200 }),
      }),
      { maxItems: 12 },
    ),
  ),
  actions: Type.Optional(Type.Array(PluginViewAction, { maxItems: 3 })),
});
export type PluginViewContent = Static<typeof PluginViewContent>;

/** What a plugin's `onView` is handed. */
export interface PluginViewRequest extends ContractViewRequest {
  slot: PluginSlot;
}

// ---------- the slots ----------

export const PluginViewItem = Type.Object({
  module_id: Type.String(),
  module_name: Type.String(),
  module_version: Type.String(),
  /** the plugin's own icon (a data: or https: image), else null: drawn from its name */
  icon: Nullable(Type.String()),
  view_id: Type.String(),
  slot: Type.String(),
  /** the view's name (a tab, a Dock label); the plugin's name when it gives none */
  title: Type.String(),
  /** whether the plugin has settings: the view offers ⚙️ */
  has_settings: Type.Boolean(),
  /** the view's small line icon (SVG) for the top bar; null: the plugin's icon */
  glyph: Nullable(Type.String()),
  /** the plugin's own interface (MCP Apps, plugin-apps.ts); null: none */
  ui: Nullable(Type.String()),
  /** where `ui` is opened: the sandbox page on this plugin's own origin (06 §12.2, M2t-3) */
  app_url: Nullable(Type.String()),
  /** false: not for phones, which say to open it on a computer (M2t-4) */
  mobile: Type.Boolean(),
  /**
   * what the plugin may do through the Host API (06 §12.3): the core finds a page by what it can do,
   * never by a plugin's name (「看回滚详情」 opens the Dock page of the plugin holding releases.rollback)
   */
  host_scopes: Type.Array(Type.String()),
});
export type PluginViewItem = Static<typeof PluginViewItem>;

/** a skin an enabled plugin offers (06 §12.2 themes); chosen in 「我的账号」 */
export const PluginTheme = Type.Object({
  module_id: Type.String(),
  id: Type.String(),
  name: Type.String(),
  swatch: Type.Array(Type.String()),
  tokens: Type.Object({
    light: Type.Record(Type.String(), Type.String()),
    dark: Type.Optional(Type.Record(Type.String(), Type.String())),
  }),
});
export type PluginTheme = Static<typeof PluginTheme>;

export const PluginViewList = Type.Object({
  items: Type.Array(PluginViewItem),
  themes: Type.Array(PluginTheme),
  /** the sandbox page on an origin of its own that plugin interfaces are rendered in */
  app_sandbox_url: Type.String(),
});
export type PluginViewList = Static<typeof PluginViewList>;

export const RenderViewRequest = Type.Object({ ticket_id: Type.Optional(Uuid) });
export type RenderViewRequest = Static<typeof RenderViewRequest>;
/** null: nothing to show now (a banner or a card takes no room) */
export const RenderViewResult = Type.Object({
  content: Nullable(
    Type.Object({
      ...PluginViewContent.properties,
      // what a plugin draws is three at most; a service the workspace took in has a button for each
      // capability, folded into a menu where there is no room
      actions: Type.Optional(Type.Array(PluginViewAction)),
    }),
  ),
});
export type RenderViewResult = Static<typeof RenderViewResult>;

// ---------- 「插件设置」 ----------

export const PLUGIN_SETTING_SCOPES = ['workspace', 'project', 'user'] as const;
export type PluginSettingScope = (typeof PLUGIN_SETTING_SCOPES)[number];

/** One field of `contributes.configuration.properties`, as the drawer draws it. */
export const PluginSettingField = Type.Object({
  key: Type.String(),
  title: Type.String(),
  description: Type.String(),
  type: Type.Union([Type.Literal('string'), Type.Literal('number'), Type.Literal('boolean')]),
  /** choices for a string */
  enum: Nullable(Type.Array(Type.String())),
  /** `format: "secret"`: sealed like a connector's credential, never sent back */
  secret: Type.Boolean(),
  /** a secret: what it is sent to the service for (06 §12.7 第 8 条); '' when the manifest says nothing */
  purpose: Type.String(),
  scope: Type.Enum(PLUGIN_SETTING_SCOPES),
  /** named in the schema's `required` (06 §12.6 第 3 条): a workspace one is filled on installing, any is checked before a call */
  required: Type.Boolean(),
});
export type PluginSettingField = Static<typeof PluginSettingField>;

interface SchemaField {
  type?: string;
  title?: string;
  description?: string;
  format?: string;
  enum?: unknown[];
  scope?: string;
  purpose?: string;
}

const isSettingScope = (x: unknown): x is PluginSettingScope =>
  PLUGIN_SETTING_SCOPES.includes(x as PluginSettingScope);

/**
 * The fields of a plugin's settings (`contributes.configuration`, the manifest's 「要填的配置」): plain
 * strings, numbers and switches, each with its level (`scope`: 本空间填 workspace, 本人填 user) and
 * whether it is sealed (`format: "secret"`); anything else is left out. In the order the plugin wrote them.
 */
export function configFields(configuration: unknown): PluginSettingField[] {
  const c = (configuration ?? {}) as { properties?: unknown; required?: unknown };
  const props = (c.properties ?? {}) as Record<string, SchemaField>;
  const required = Array.isArray(c.required) ? (c.required as unknown[]) : [];
  const out: PluginSettingField[] = [];
  for (const [key, f] of Object.entries(props)) {
    const t =
      f.type === 'boolean'
        ? 'boolean'
        : f.type === 'integer' || f.type === 'number'
          ? 'number'
          : f.type === 'string'
            ? 'string'
            : null;
    if (!t) continue;
    const choices = Array.isArray(f.enum) && f.enum.every((x) => typeof x === 'string');
    out.push({
      key,
      title: f.title ?? key,
      description: f.description ?? '',
      type: t,
      enum: t === 'string' && choices ? (f.enum as string[]) : null,
      secret: t === 'string' && f.format === 'secret',
      purpose: typeof f.purpose === 'string' ? f.purpose : '',
      scope: isSettingScope(f.scope) ? f.scope : 'workspace',
      required: required.includes(key),
    });
  }
  return out;
}

/** Whether a value counts as filled in: a switch always is, a text or number when not empty. */
export const settingFilled = (v: unknown) =>
  typeof v === 'boolean' ||
  (typeof v === 'number' && Number.isFinite(v)) ||
  (typeof v === 'string' && v !== '');

const Scalar = Type.Union([Type.String(), Type.Number(), Type.Boolean()]);
/** Values of one level; a secret shows as its hint (last characters) or '' when set without one. */
export const PluginSettingLevel = Type.Object({
  values: Type.Record(Type.String(), Scalar),
  secrets: Type.Record(Type.String(), Type.String()),
  /**
   * secrets kept for an address the service is no longer at (06 §12.7 第 8 条): never sent, to be
   * filled in again
   */
  stale: Type.Array(Type.String()),
  /** whether the caller may change this level */
  editable: Type.Boolean(),
});
export type PluginSettingLevel = Static<typeof PluginSettingLevel>;

export const PluginSettingsView = Type.Object({
  module_id: Type.String(),
  module_name: Type.String(),
  fields: Type.Array(PluginSettingField),
  workspace: PluginSettingLevel,
  /** the project asked for; null when none was */
  project: Nullable(PluginSettingLevel),
  user: PluginSettingLevel,
});
export type PluginSettingsView = Static<typeof PluginSettingsView>;

export const PluginSettingsQuery = Type.Object({ project_id: Type.Optional(Uuid) });
export type PluginSettingsQuery = Static<typeof PluginSettingsQuery>;

/** A level's values; a key left out stays, null clears it, a secret's '' keeps what is stored. */
export const SavePluginSettingsRequest = Type.Object({
  scope: Type.Enum(PLUGIN_SETTING_SCOPES),
  project_id: Type.Optional(Uuid),
  // checked against the plugin's own schema by the server: a request schema would coerce types
  // (null and '' to false, true to 'true') where a secret's '' and null mean different things
  values: Type.Record(Type.String(), Type.Unknown()),
  /** 打开时看到的：别人在这之后改过同一处，先不改（docs/10 §13.4）；密钥那几项不带 */
  was: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});
export type SavePluginSettingsRequest = Static<typeof SavePluginSettingsRequest>;

// ---------- confirmation cards (the bell) ----------

/** Host API: a plugin asks people to confirm one of its tools being run about a ticket. */
export const RequestConfirmRequest = Type.Object({
  /** the same key replaces the card while nobody has answered it */
  key: Type.String({ minLength: 1, maxLength: 120 }),
  title: Type.String({ minLength: 1, maxLength: 120 }),
  body: Type.Optional(Type.String({ maxLength: 1000 })),
  tool: Type.String({ minLength: 1, maxLength: 64 }),
  arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  confirm_label: Type.Optional(Type.String({ minLength: 1, maxLength: 12 })),
  /** people who can see the ticket; left out: who fixes it */
  user_ids: Type.Optional(Type.Array(Uuid, { minItems: 1, maxItems: 50 })),
});
export type RequestConfirmRequest = Static<typeof RequestConfirmRequest>;

/** unsure: approved and handed to the plugin, and nothing says whether it was done; not run again by itself */
export const CONFIRM_STATES = ['pending', 'approved', 'declined', 'unsure'] as const;
export type ConfirmState = (typeof CONFIRM_STATES)[number];

/** A confirmation card in the bell, as its notice carries it. */
export const ConfirmCard = Type.Object({
  id: Uuid,
  module_id: Type.String(),
  state: Type.Enum(CONFIRM_STATES),
  confirm_label: Nullable(Type.String()),
  /** who answered it; null while pending */
  decided_by: Nullable(Type.String()),
});
export type ConfirmCard = Static<typeof ConfirmCard>;

export const DecideConfirmRequest = Type.Object({
  approve: Type.Boolean(),
  /** only on a card that is `unsure`: somebody looked, and it is to be run again or was done already */
  looked: Type.Optional(Type.Enum(['again', 'done'])),
});
export type DecideConfirmRequest = Static<typeof DecideConfirmRequest>;
/** how the card stands now; approved: what its tool answered */
export const DecidedConfirm = Type.Object({
  state: Type.Enum(CONFIRM_STATES),
  result: Nullable(McpToolResult),
});
export type DecidedConfirm = Static<typeof DecidedConfirm>;
