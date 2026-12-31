// Plugin manifests and the module lifecycle (docs/06 §12.2). A plugin declares what it adds through
// five orthogonal contribution points (`manifest.contributes`) and the actions it guards through
// `manifest.permissions`; the core registers those as `ext:<plugin_id>:<action>`, grants them to no
// existing role, and decides every gate from the module's state in the workspace.
import { PluginUsedBy } from './plugin-links.ts';
import { AI_PLUGIN_TOOL_MODES } from './ai-colleague.ts';
import { EgressHost } from './api-ai-egress.ts';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import {
  CapabilityTold,
  ConnectorType,
  ItemData,
  PluginAbout,
  PluginNeed,
  PluginRecommend,
  strayExamples,
  TOLD_FIELDS,
  untoldIn,
  type Untold,
} from '@cloudcraft/slot-contract';
import { CraftSlotSchema } from './capabilities.ts';
import { CredentialEnvelope } from './connectors.ts';
import {
  CUSTOM_KINDS,
  CUSTOM_PLACES,
  McpDeploy,
  PLUGIN_VISIBILITIES,
  RUN_BY,
  ServiceUrl,
} from './custom-plugins.ts';
import { HOST_EVENTS, HostScopeSchema, PERSON_SCOPES } from './host-api.ts';
import { ActionGate } from './permissions.ts';
import { APP_SLOTS } from './plugin-apps.ts';

const ID = /^[a-z][a-z0-9-]{1,62}$/;
const Id = Type.String({ pattern: ID.source });
/** `records:write`, `run`: lower-case words joined by `:`; never a wildcard */
const Action = Type.String({ pattern: '^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*)*$', maxLength: 80 });

/** Where a `views` contribution can sit (06 §12.2; ticket.header.banner belongs to ticket.actions). */
export const PLUGIN_SLOTS = [
  'dock.items',
  'ticket.tabs',
  'ticket.sidebar.cards',
  'ticket.timeline.cards',
  'ticket.actions',
  'ticket.header.banner',
  'topbar.widgets',
] as const;
export type PluginSlot = (typeof PLUGIN_SLOTS)[number];

/** `ui://<plugin id>/<name>` */
const UI_URI = /^ui:\/\/([a-z0-9][a-z0-9-]*)\/[a-z0-9][a-z0-9/_.-]{0,99}$/;

export const PLUGIN_RISK_LEVELS = ['normal', 'high'] as const;
export type PluginRiskLevel = (typeof PLUGIN_RISK_LEVELS)[number];
const Risk = Type.Union([Type.Literal('normal'), Type.Literal('high')]);
const Hex = Type.String({ pattern: '^#[0-9A-Fa-f]{6}$' });
const ThemeTokens = Type.Record(Type.String({ pattern: '^--[a-z][a-z0-9-]*$' }), Type.String(), {
  maxProperties: 80,
});
/** tokens a skin may not touch: type, sizes, spacing, radii, layers, motion, blur (layout stays) */
const LAYOUT_TOKEN = /^--(font|brand-cn|brand-en|ctl|sp|r|fs|z|m|dur|ease|sb|blur)(-|$)/;
/** a colour, gradient or shadow; nothing that loads (url, image-set) or leaves the declaration */
const SAFE_TOKEN_VALUE =
  /^(?!.*(url|image|expression|var\(--(font|ctl|sp|r|fs|z|m|dur|ease|sb|blur)))[#a-zA-Z0-9(),.%\s+-]{1,400}$/i;
export const isThemeToken = (name: string, value: string) =>
  !LAYOUT_TOKEN.test(name) && SAFE_TOKEN_VALUE.test(value);

const Slot = Type.Union([
  Type.Literal('dock.items'),
  Type.Literal('ticket.tabs'),
  Type.Literal('ticket.sidebar.cards'),
  Type.Literal('ticket.timeline.cards'),
  Type.Literal('ticket.actions'),
  Type.Literal('ticket.header.banner'),
  Type.Literal('topbar.widgets'),
]);

export const PluginPermission = Type.Object({
  action: Action,
  name: Type.String({ minLength: 1, maxLength: 40 }),
  /** high: shown with a risk badge; raising it in an upgrade needs a review (06 §12.2) */
  risk_level: Type.Optional(Risk),
});
export type PluginPermission = Static<typeof PluginPermission>;

/** One thing a plugin can do (06 §12.2 `capabilities`): a tool, a command or an event it listens to. */
export const PluginCapability = Type.Object({
  /** an event's name is its topic (HOST_EVENTS); tools and commands are named like ids */
  name: Type.String({ pattern: '^[a-z][a-z0-9._-]{1,62}$' }),
  kind: Type.Union([Type.Literal('tool'), Type.Literal('command'), Type.Literal('event')]),
  /** writing tools and commands must name one of this manifest's `permissions` */
  required_permission: Type.Optional(Action),
  read_only: Type.Optional(Type.Boolean()),
  layout_output: Type.Optional(
    Type.Object({
      shape: Type.Enum(['count', 'rows']),
      fields: Type.Optional(
        Type.Record(
          Type.String({ pattern: '^[a-zA-Z][a-zA-Z0-9_]{0,39}$' }),
          Type.String({ minLength: 1, maxLength: 40 }),
        ),
      ),
      ref: Type.Optional(Type.String({ pattern: '^[a-zA-Z][a-zA-Z0-9_]{0,39}$' })),
    }),
  ),
  /** it deletes things that cannot be brought back (MCP destructiveHint) */
  destructive: Type.Optional(Type.Boolean()),
  /** it sends a message people outside read: a comment, a chat message, a mail */
  sends_message: Type.Optional(Type.Boolean()),
  /**
   * running it twice does no more than running it once: a call cut off when the core went
   * down is run again by itself; otherwise it stops there for people (06 §12.7 第 4 条)
   */
  idempotent: Type.Optional(Type.Boolean()),
  /** what people and the AI choose it by (docs/10 §7.2), the same as the core's own actions say */
  ...CapabilityTold.properties,
  input_schema: Type.Optional(
    Type.Object({ type: Type.Literal('object') }, { additionalProperties: true }),
  ),
  /** craft slots it can fill (06 §7.1) */
  craft: Type.Optional(Type.Array(CraftSlotSchema, { uniqueItems: true })),
  /**
   * only the plugin's own interface calls it (MCP Apps `visibility: ["app"]`): no button, flow
   * step or assistant tool is made of it
   */
  app_only: Type.Optional(Type.Boolean()),
});
export type PluginCapability = Static<typeof PluginCapability>;

/** The five contribution points (06 §12.2). Each part is optional; an empty manifest adds nothing. */
export const PluginContributes = Type.Object({
  /**
   * Connector types (06 §12.7 第 6 条): with an `id`, a kind of connector the plugin's service
   * implements, the same as a connector type of a service's catalog — people make connections of it
   * in 「设置 → 连接器」, each as many times as they like. Without one it only says what kind of
   * connector it is.
   */
  connectors: Type.Optional(
    Type.Array(
      Type.Object({
        category: Type.Union([
          Type.Literal('code_source'),
          Type.Literal('ticket_source'),
          Type.Literal('release'),
          Type.Literal('notify'),
        ]),
        ...Type.Partial(Type.Omit(ConnectorType, ['category'])).properties,
      }),
      { maxItems: 10 },
    ),
  ),
  runtimes: Type.Optional(Type.Array(Type.Object({ id: Id }))),
  /** skins (06 §12.2 `themes`): colour tokens of tokens/theme.css only, never sizes or layout */
  themes: Type.Optional(
    Type.Array(
      Type.Object({
        id: Id,
        name: Type.String({ minLength: 1, maxLength: 30 }),
        /** the two colours of its swatch in 「我的账号」 */
        swatch: Type.Tuple([Hex, Hex]),
        tokens: Type.Object({ light: ThemeTokens, dark: Type.Optional(ThemeTokens) }),
      }),
      { maxItems: 8 },
    ),
  ),
  views: Type.Optional(
    Type.Array(
      Type.Object({
        id: Id,
        slot: Slot,
        /** what the slot calls it (a tab, a Dock label); the plugin's name when left out */
        title: Type.Optional(Type.String({ minLength: 1, maxLength: 20 })),
        /** an action of this manifest's `permissions`; the view shows only to who holds it */
        required_permission: Type.Optional(Action),
        /**
         * a small line icon (SVG) for the small slots, the top-bar capsule first; the plugin's icon
         * when left out. Drawn as a picture, never as markup
         */
        glyph: Type.Optional(Type.String({ maxLength: 4096 })),
        /** the plugin's own interface (MCP Apps): `ui://<this id>/<name>`, read by `onResource` */
        ui: Type.Optional(Type.String({ maxLength: 120 })),
        /** false: the interface is not for phones, which say to open it on a computer */
        mobile: Type.Optional(Type.Boolean()),
      }),
    ),
  ),
  layout_slots: Type.Optional(
    Type.Array(
      Type.Object({
        name: Type.String({ pattern: '^[a-z][a-z0-9_-]{0,62}$' }),
        required_permission: Action,
      }),
    ),
  ),
  capabilities: Type.Optional(Type.Array(PluginCapability)),
  /** JSON Schema of the plugin's settings (the 「插件设置」 drawer, module_configs) */
  configuration: Type.Optional(Type.Object({}, { additionalProperties: true })),
});
export type PluginContributes = Static<typeof PluginContributes>;

export const PluginManifest = Type.Object({
  id: Id,
  name: Type.String({ minLength: 1, maxLength: 40 }),
  version: Type.String({ pattern: '^\\d+\\.\\d+\\.\\d+' }),
  icon: Type.Optional(Type.String()),
  /** what the whole plugin is for (docs/10 §7.2) */
  about: Type.Optional(PluginAbout),
  permissions: Type.Optional(Type.Array(PluginPermission, { maxItems: 50 })),
  /** Host API scopes it asks for (06 §12.3); it calls none a workspace did not approve */
  host_scopes: Type.Optional(Type.Array(HostScopeSchema, { uniqueItems: true })),
  /** kinds of its own notices, switched by each person in 设置 → 通知; never locked */
  notify_kinds: Type.Optional(
    Type.Array(
      Type.Object({
        key: Type.String({ pattern: '^[a-z][a-z0-9_]{0,31}$' }),
        name: Type.String({ minLength: 1, maxLength: 40 }),
        hint: Type.String({ maxLength: 120 }),
        desktop: Type.Optional(Type.Boolean()),
        mobile: Type.Optional(Type.Boolean()),
      }),
      { maxItems: 20 },
    ),
  ),
  contributes: Type.Optional(PluginContributes),
  /** when the first-run wizard suggests it (06 §12.6 第 3 条); read only for official plugins */
  recommend: Type.Optional(PluginRecommend),
  /** data it puts on tickets, and what it needs of others (docs/10 §7.4, §7.5) */
  item_data: Type.Optional(Type.Array(ItemData, { maxItems: 20 })),
  needs: Type.Optional(Type.Array(PluginNeed, { maxItems: 20 })),
});
export type PluginManifest = Static<typeof PluginManifest>;

/** A plugin key as stored in roles and bindings: always under the plugin's own namespace. */
export const extKey = (pluginId: string, action: string) => `ext:${pluginId}:${action}`;
/** The plugin a key belongs to, or null for a core key. */
export const extPluginOf = (key: string) => (key.startsWith('ext:') ? key.split(':')[1]! : null);
/** Reading keys stay usable while the plugin is disabled (history is read-only, 06 §12.2). */
export const isReadKey = (key: string) => /:(view|read)$/.test(key);

/**
 * The tools of a plugin the global assistant can be offered (06 §11.3). Not: anything of a plugin that
 * reaches for person-only scopes, which a call by the AI would be refused, and what fills a craft slot,
 * which is run from its own page.
 */
export function assistantToolsOf(m: PluginManifest) {
  if (m.host_scopes?.some((x) => PERSON_SCOPES.includes(x))) return [];
  return (m.contributes?.capabilities ?? []).filter(
    (c) => c.kind !== 'event' && !c.craft?.length && !c.app_only,
  );
}

/** Reserved prefixes a plugin may not claim (06 §12.2). */
const RESERVED = /^(core|admin|system|ext)(:|$)/;

export interface ManifestIssue {
  path: string;
  code: string;
}

/**
 * Validates a manifest and its cross references: permission actions unique and outside reserved
 * namespaces, every `required_permission` declared, writing tools and commands bound to one; events
 * subscribed to exist and come with `tickets:read`, since they tell about tickets; a page of the core's
 * comes with every tool it works through. What it has to say and does not is in `untold` (docs/10
 * §7.3), unless it is a `draft` the core made for something with no manifest of its own.
 */
export function parseManifest(
  raw: unknown,
  { draft = false } = {},
):
  | { ok: true; manifest: PluginManifest }
  | { ok: false; issues: ManifestIssue[]; untold: Untold[] } {
  if (!Value.Check(PluginManifest, raw))
    return {
      ok: false,
      untold: [],
      issues: [...Value.Errors(PluginManifest, raw)].map((e) => ({
        path: e.instancePath || '/',
        code: 'manifest.invalid',
      })),
    };
  const m = raw;
  const issues: ManifestIssue[] = [];
  const actions = new Set<string>();
  (m.permissions ?? []).forEach((p, i) => {
    if (RESERVED.test(p.action))
      issues.push({ path: `/permissions/${i}/action`, code: 'manifest.reserved_permission' });
    if (actions.has(p.action))
      issues.push({ path: `/permissions/${i}/action`, code: 'manifest.duplicate_permission' });
    actions.add(p.action);
  });
  const bound = (path: string, action: string | undefined) => {
    if (action !== undefined && !actions.has(action))
      issues.push({ path, code: 'manifest.unknown_permission' });
  };
  const c = m.contributes ?? {};
  (c.themes ?? []).forEach((th, i) =>
    (['light', 'dark'] as const).forEach((mode) => {
      for (const [k, v] of Object.entries(th.tokens[mode] ?? {}))
        if (!isThemeToken(k, v))
          issues.push({
            path: `/contributes/themes/${i}/tokens/${mode}/${k}`,
            code: 'manifest.theme_token',
          });
    }),
  );
  (c.views ?? []).forEach((v, i) => {
    bound(`/contributes/views/${i}/required_permission`, v.required_permission);
    if (v.ui !== undefined) {
      const at = `/contributes/views/${i}/ui`;
      if (UI_URI.exec(v.ui)?.[1] !== m.id) issues.push({ path: at, code: 'manifest.ui_uri' });
      if (!(APP_SLOTS as readonly string[]).includes(v.slot))
        issues.push({ path: at, code: 'manifest.ui_slot' });
    }
  });
  const types = new Set<string>();
  (c.connectors ?? []).forEach((t, i) => {
    if (t.id === undefined) return;
    const at = `/contributes/connectors/${i}`;
    // a connection keeps its type's id: under the plugin's own, so no other plugin can take it
    if (t.id !== m.id && !t.id.startsWith(`${m.id}-`))
      issues.push({ path: `${at}/id`, code: 'manifest.connector_id' });
    if (types.has(t.id)) issues.push({ path: `${at}/id`, code: 'manifest.duplicate_name' });
    types.add(t.id);
    if (!Value.Check(ConnectorType, { ...t, name: t.name ?? m.name }))
      issues.push({ path: at, code: 'manifest.connector_type' });
  });
  const slots = new Set<string>();
  c.layout_slots?.forEach((slot, i) => {
    const path = '/contributes/layout_slots/' + i;
    bound(path + '/required_permission', slot.required_permission);
    if (slots.has(slot.name)) issues.push({ path, code: 'manifest.duplicate_name' });
    slots.add(slot.name);
  });
  for (const part of ['item_data', 'needs'] as const) {
    const keys = new Set<string>();
    m[part]?.forEach((x, i) => {
      if (keys.has(x.key))
        issues.push({ path: `/${part}/${i}/key`, code: 'manifest.duplicate_name' });
      keys.add(x.key);
    });
  }
  const names = new Set<string>();
  (c.capabilities ?? []).forEach((cap, i) => {
    if (names.has(cap.name))
      issues.push({ path: `/contributes/capabilities/${i}/name`, code: 'manifest.duplicate_name' });
    names.add(cap.name);
    const output = cap.layout_output;
    if (
      output &&
      (!cap.title ||
        cap.kind !== 'tool' ||
        !cap.read_only ||
        cap.app_only ||
        cap.destructive ||
        cap.sends_message ||
        cap.craft?.length ||
        (output.shape === 'rows'
          ? !Object.keys(output.fields ?? {}).length
          : !!(output.ref || output.fields)))
    ) {
      issues.push({
        path: '/contributes/capabilities/' + i + '/layout_output',
        code: 'manifest.invalid',
      });
    }
    const path = `/contributes/capabilities/${i}/required_permission`;
    bound(path, cap.required_permission);
    const name = `/contributes/capabilities/${i}/name`;
    if (cap.kind !== 'event') {
      if (!ID.test(cap.name)) issues.push({ path: name, code: 'manifest.invalid' });
    } else if (!(HOST_EVENTS as readonly string[]).includes(cap.name))
      issues.push({ path: name, code: 'manifest.unknown_event' });
    else if (!m.host_scopes?.includes('tickets:read'))
      issues.push({ path: name, code: 'manifest.scope_required' });
    if (cap.kind !== 'event' && !cap.read_only && !cap.required_permission)
      issues.push({ path, code: 'manifest.permission_required' });
    if (cap.read_only && cap.undoable)
      issues.push({ path: `/contributes/capabilities/${i}/undoable`, code: 'manifest.invalid' });
    for (const x of strayExamples(cap))
      issues.push({
        path: `/contributes/capabilities/${i}/examples/${x.at}/args/${x.arg}`,
        code: 'manifest.example_args',
      });
  });
  const untold = draft ? [] : untoldIn(m);
  return issues.length || untold.length ? { ok: false, issues, untold } : { ok: true, manifest: m };
}

/**
 * The connector types a manifest declares (06 §12.7 第 6 条), as a service's catalog gives them; one
 * without a name is called by the plugin's.
 */
export function connectorTypesOf(m: PluginManifest): ConnectorType[] {
  return (m.contributes?.connectors ?? []).flatMap((t) => {
    const x = { ...t, name: t.name ?? m.name };
    return t.id !== undefined && Value.Check(ConnectorType, x) ? [x as ConnectorType] : [];
  });
}

/** The registered keys of a manifest with their risk levels. */
export function manifestKeys(m: PluginManifest): Map<string, PluginRiskLevel> {
  return new Map(
    (m.permissions ?? []).map((p) => [extKey(m.id, p.action), p.risk_level ?? 'normal']),
  );
}

/** The topics a manifest subscribes to. */
export const subscribedEvents = (m: PluginManifest): string[] =>
  (m.contributes?.capabilities ?? []).filter((c) => c.kind === 'event').map((c) => c.name);

/**
 * What a new version of a plugin changes that a workspace's admin must agree to before it is used
 * (06 §12.7 第 2 条): data it newly asks for, events it newly takes, secrets it newly wants sent, new
 * capabilities, contributions and keys, a tool that wrote before and now says it only reads, and
 * anything it tells the AI worded another way (docs/10 §7.3), with both wordings. Other changes (input
 * fields, what its own page says) go with the version.
 */
export const REVIEW_KINDS = [
  'host_scope',
  'event',
  'secret',
  'capability',
  'read_only',
  'contribution',
  'permission',
  'told',
] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];
/** What was worded another way: a field of a capability or of `about`; inputs: what its inputs are. */
export const TOLD_PARTS = [...TOLD_FIELDS, 'undoable', 'inputs'] as const;
export const ToldChange = Type.Object({
  field: Type.Enum(TOLD_PARTS),
  /** as people read it, a line each; '' where there was nothing */
  before: Type.String(),
  after: Type.String(),
});
export type ToldChange = Static<typeof ToldChange>;
export const ReviewItem = Type.Object({
  kind: Type.Enum(REVIEW_KINDS),
  /** the scope, topic, field key, capability name, view id or key; told of the whole plugin: its id */
  name: Type.String(),
  /** what people read: a capability's title, a secret's purpose */
  title: Type.String(),
  /** capability: whether it only reads */
  read_only: Type.Optional(Type.Boolean()),
  /** told: each thing worded another way */
  changes: Type.Optional(Type.Array(ToldChange)),
});
export type ReviewItem = Static<typeof ReviewItem>;

interface ConfigProp {
  format?: string;
  title?: string;
  purpose?: string;
}
const propsOf = (m: PluginManifest) =>
  ((m.contributes?.configuration as { properties?: Record<string, ConfigProp> } | undefined)
    ?.properties ?? {}) as Record<string, ConfigProp>;

/** The secret fields of a manifest's settings, each with what it is sent for. */
export function secretFieldsOf(
  m: PluginManifest,
): { key: string; title: string; purpose: string }[] {
  return Object.entries(propsOf(m))
    .filter(([, f]) => f?.format === 'secret')
    .map(([key, f]) => ({ key, title: f.title ?? key, purpose: f.purpose ?? '' }));
}

/** The words on a capability's inputs, a line each, however deep they sit. */
function inputLines(schema: unknown, at = ''): string[] {
  if (!schema || typeof schema !== 'object') return [];
  if (Array.isArray(schema)) return schema.flatMap((x) => inputLines(x, at));
  const s = schema as Record<string, unknown>;
  const said = [s.title, s.description].filter((x) => typeof x === 'string' && x).join(' · ');
  return [
    ...(said ? [at ? `${at}: ${said}` : said] : []),
    ...Object.entries(s)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([k, v]) =>
        k === 'properties' && v && typeof v === 'object'
          ? Object.entries(v)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .flatMap(([name, x]) => inputLines(x, at ? `${at}.${name}` : name))
          : inputLines(v, at),
      ),
  ];
}
const argsLine = (args: Record<string, unknown>) =>
  Object.keys(args)
    .sort()
    .map((k) => `${k}: ${typeof args[k] === 'string' ? args[k] : JSON.stringify(args[k])}`)
    .join(', ');
const toldOf = (c: PluginCapability): Partial<Record<ToldChange['field'], string>> => ({
  title: c.title,
  description: c.description,
  use_when: c.use_when,
  not_for: c.not_for,
  examples: (c.examples ?? [])
    .map((e) => [e.say, argsLine(e.args)].filter(Boolean).join(' → '))
    .join('\n'),
  undoable: c.undoable ? 'true' : '',
  inputs: inputLines(c.input_schema).join('\n'),
});
function toldChanges(
  from: Partial<Record<ToldChange['field'], string | undefined>>,
  to: Partial<Record<ToldChange['field'], string | undefined>>,
): ToldChange[] {
  return TOLD_PARTS.flatMap((field) => {
    const [before, after] = [from[field] ?? '', to[field] ?? ''];
    return before === after ? [] : [{ field, before, after }];
  });
}

/** What `to` brings that needs the review; empty: it may be taken as it is. */
export function reviewOf(from: PluginManifest, to: PluginManifest): ReviewItem[] {
  const out: ReviewItem[] = [];
  const had = new Set(from.host_scopes ?? []);
  for (const x of to.host_scopes ?? [])
    if (!had.has(x)) out.push({ kind: 'host_scope', name: x, title: x });
  const caps = new Map((from.contributes?.capabilities ?? []).map((c) => [c.name, c]));
  for (const c of to.contributes?.capabilities ?? []) {
    const was = caps.get(c.name);
    const title = c.title ?? c.name;
    if (c.kind === 'event') {
      if (!was) out.push({ kind: 'event', name: c.name, title: c.name });
    } else if (!was || was.kind === 'event')
      out.push({ kind: 'capability', name: c.name, title, read_only: !!c.read_only });
    else if (!was.read_only && c.read_only) out.push({ kind: 'read_only', name: c.name, title });
    else if (JSON.stringify(was.craft ?? []) !== JSON.stringify(c.craft ?? []))
      out.push({ kind: 'contribution', name: c.name, title });
  }
  const secrets = new Set(secretFieldsOf(from).map((f) => f.key));
  for (const f of secretFieldsOf(to))
    if (!secrets.has(f.key)) out.push({ kind: 'secret', name: f.key, title: f.purpose || f.title });
  const views = new Set((from.contributes?.views ?? []).map((v) => `${v.id}@${v.slot}`));
  for (const v of to.contributes?.views ?? [])
    if (!views.has(`${v.id}@${v.slot}`))
      out.push({ kind: 'contribution', name: v.id, title: v.title ?? v.id });
  const kinds = new Set(connectorTypesOf(from).map((t) => t.id));
  for (const t of connectorTypesOf(to))
    if (!kinds.has(t.id)) out.push({ kind: 'contribution', name: t.id, title: t.name });
  const data = new Set((from.item_data ?? []).map((d) => d.key));
  for (const d of to.item_data ?? [])
    if (!data.has(d.key)) out.push({ kind: 'contribution', name: d.key, title: d.title });
  const themes = new Set((from.contributes?.themes ?? []).map((t) => t.id));
  for (const t of to.contributes?.themes ?? [])
    if (!themes.has(t.id)) out.push({ kind: 'contribution', name: t.id, title: t.name });
  const keys = new Set((from.permissions ?? []).map((p) => p.action));
  // a new capability's own key comes with it
  const added = new Set(out.filter((x) => x.kind === 'capability').map((x) => x.name));
  const named = new Set(
    (to.contributes?.capabilities ?? []).flatMap((c) =>
      added.has(c.name) && c.required_permission ? [c.required_permission] : [],
    ),
  );
  for (const p of to.permissions ?? [])
    if (!keys.has(p.action) && !named.has(p.action))
      out.push({ kind: 'permission', name: p.action, title: p.name });
  const about = toldChanges(from.about ?? {}, to.about ?? {});
  if (about.length) out.push({ kind: 'told', name: to.id, title: to.name, changes: about });
  for (const c of assistantToolsOf(to)) {
    const was = caps.get(c.name);
    const changes = was && was.kind !== 'event' ? toldChanges(toldOf(was), toldOf(c)) : [];
    if (changes.length) out.push({ kind: 'told', name: c.name, title: c.title ?? c.name, changes });
  }
  return out;
}

// ---------- wire contracts ----------

/** not_installed has no row; uninstalled keeps a snapshot for the retention period (06 §12.2). */
export const MODULE_STATES = ['not_installed', 'enabled', 'disabled', 'uninstalled'] as const;
export type ModuleState = (typeof MODULE_STATES)[number];

export const ModulePermissionRow = Type.Object({
  key: Type.String(),
  name: Type.String(),
  risk_level: Risk,
  /** added or raised by an upgrade and not yet reviewed: no role can be given it */
  pending: Type.Boolean(),
  /** what the acting user may do with it now */
  gate: ActionGate,
});
export type ModulePermissionRow = Static<typeof ModulePermissionRow>;

/** 谁能用上 (06 §12.6 第 3 条): 自动装好 (auto) or 可安装 — members install it for themselves (self). */
export const INSTALL_MODES = ['auto', 'self'] as const;
export type InstallMode = (typeof INSTALL_MODES)[number];
const Ids = Type.Array(Type.String({ format: 'uuid' }), { maxItems: 200, uniqueItems: true });
/** The roles and departments it is for; none named: everybody in the workspace. */
export const InstallPolicy = Type.Object(
  { mode: Type.Enum(INSTALL_MODES), role_ids: Ids, department_ids: Ids },
  { additionalProperties: false },
);
export type InstallPolicy = Static<typeof InstallPolicy>;
/** What it is for the caller: on, theirs to install in the market, or not for them. */
export const MODULE_FOR_ME = ['on', 'available', 'off'] as const;
export type ModuleForMe = (typeof MODULE_FOR_ME)[number];

/**
 * 调用配额 (06 §12.6 第 5 条): how long one call may take, how many of one plugin's calls run at once in
 * a workspace and how many start in a minute. The timeout is cut to what the server allows a call.
 */
export const CallLimits = Type.Object(
  {
    timeout_seconds: Type.Integer({ minimum: 1, maximum: 600 }),
    concurrency: Type.Integer({ minimum: 1, maximum: 50 }),
    per_minute: Type.Integer({ minimum: 1, maximum: 6000 }),
  },
  { additionalProperties: false },
);
export type CallLimits = Static<typeof CallLimits>;
/** What a workspace that changed nothing runs with. */
export const CALL_LIMIT_DEFAULTS: CallLimits = {
  timeout_seconds: 60,
  concurrency: 4,
  per_minute: 120,
};

/** run_by executor (M3t): the executor that runs a plugin's service and how the service is doing there */
export const ModuleServiceExecutor = Type.Object({
  id: Type.String(),
  name: Type.String(),
  state: Type.Enum(['running', 'starting', 'failed', 'offline']),
  error: Type.Union([Type.String(), Type.Null()]),
  /** its last heartbeat; null: it never sent one */
  last_seen_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
});
export type ModuleServiceExecutor = Static<typeof ModuleServiceExecutor>;

/**
 * A plugin whose tools are a remote MCP service somebody made (06 §12.6 第 4 条): which ways of running
 * it there are, and which this workspace chose once installed.
 */
/** A variable the version on offer starts with; `added`: the one installed did not have it */
export const ModuleUpgradeEnv = Type.Object({
  name: Type.String(),
  description: Type.String(),
  secret: Type.Boolean(),
  added: Type.Boolean(),
});
export type ModuleUpgradeEnv = Static<typeof ModuleUpgradeEnv>;

export const ModuleService = Type.Object({
  /** the author's service may be used: data then goes through the author's servers */
  hosted: Type.Boolean(),
  /** how to run it oneself, as the version installed here says (not installed: the one on offer); null: it cannot be */
  deploy: Type.Union([McpDeploy, Type.Null()]),
  /** what this workspace uses once installed; null: not installed */
  run_by: Type.Union([Type.Enum(RUN_BY), Type.Null()]),
  /** run_by self: the address of the workspace's own service */
  service_url: Type.Union([Type.String(), Type.Null()]),
  /**
   * run_by executor (M3t): the executor that runs the service and how it is doing there — running;
   * starting; failed (error says why, as the executor reported it); offline: the executor is not
   * connected, so the plugin cannot be used. null otherwise
   */
  executor: Type.Union([ModuleServiceExecutor, Type.Null()]),
  /** run_by executor: the addresses the installer added to the author's hosts */
  deploy_hosts: Type.Array(Type.String()),
  /**
   * run_by executor: everything the version on offer starts with, when some of it is new and has to be
   * filled in to upgrade (UpgradeModuleRequest.deploy_env); null: nothing to fill in
   */
  upgrade_env: Type.Union([Type.Array(ModuleUpgradeEnv), Type.Null()]),
});
export type ModuleService = Static<typeof ModuleService>;

/**
 * run_by executor: addresses the installer adds to the author's hosts (AC4d-3c), for a service of the
 * workspace's own the author could not name. Never this machine or a cloud metadata address
 */
export const DeployHosts = Type.Array(EgressHost, { maxItems: 30, uniqueItems: true });

/**
 * run_by executor: the values of the deployment's environment variables (06 §12.6 第 4 条), each by its
 * name. Kept sealed and handed only to the executor that runs the service
 */
export const DeployEnvValues = Type.Record(
  Type.String({ pattern: '^[A-Za-z_][A-Za-z0-9_]*$', maxLength: 64 }),
  Type.String({ maxLength: 4000 }),
);

/**
 * The market's groups (06 §12.6 第 2 条): 官方认证 (and what came with the deployment), made in this
 * workspace, shared with the caller by name, public ones of other tenants, and each external market.
 */
export const MODULE_ORIGINS = ['official', 'here', 'shared', 'community', 'market'] as const;
export type ModuleOrigin = (typeof MODULE_ORIGINS)[number];

/** 插件工具的类别（01「AI 同事能用的工具」）：只读、会改东西、对外发、删东西 */
export const PLUGIN_TOOL_KINDS = ['read', 'write', 'message', 'delete'] as const;
export type PluginToolKind = (typeof PLUGIN_TOOL_KINDS)[number];
export const pluginToolKind = (c: {
  read_only?: boolean;
  destructive?: boolean;
  sends_message?: boolean;
}): PluginToolKind =>
  c.destructive ? 'delete' : c.sends_message ? 'message' : c.read_only ? 'read' : 'write';

export const ModuleAiTool = Type.Object({
  name: Type.String(),
  title: Type.String(),
  kind: Type.Enum(PLUGIN_TOOL_KINDS),
  mode: Type.Enum(AI_PLUGIN_TOOL_MODES),
  /** an upgrade brought it: off until somebody gives it */
  added: Type.Boolean(),
});
export type ModuleAiTool = Static<typeof ModuleAiTool>;

/** 「流程里免确认」里不能勾的原因：删东西、权限是高危的、服务没给清单、只认本人亲手操作的 */
export const ALWAYS_ASKED = ['delete', 'high_risk', 'undeclared', 'person'] as const;
export type AlwaysAsked = (typeof ALWAYS_ASKED)[number];

/** A tool a step of a flow asks about before it runs (06 §12.7 第 4 条), and whether that is waived. */
export const ModuleFlowTool = Type.Object({
  name: Type.String(),
  title: Type.String(),
  kind: Type.Enum(PLUGIN_TOOL_KINDS),
  no_confirm: Type.Boolean(),
  /** why it is always asked about; null: whoever manages plugins may waive it */
  always_asked: Type.Union([Type.Enum(ALWAYS_ASKED), Type.Null()]),
  /** it was waived and an upgrade changed the tool: asked about again until somebody ticks it anew */
  changed: Type.Boolean(),
});
export type ModuleFlowTool = Static<typeof ModuleFlowTool>;

export const ModuleRow = Type.Object({
  id: Type.String(),
  name: Type.String(),
  icon: Type.Union([Type.String(), Type.Null()]),
  /** the version on offer */
  version: Type.String(),
  /** the version installed in this workspace, null when not installed */
  installed_version: Type.Union([Type.String(), Type.Null()]),
  state: Type.Union([
    Type.Literal('not_installed'),
    Type.Literal('enabled'),
    Type.Literal('disabled'),
    Type.Literal('uninstalled'),
  ]),
  /**
   * 「官方认证」: from the deployment's preset market (06 §12.5), or a package the platform's operators
   * marked (06 §12.6 第 2 条); installed only when someone installs it
   */
  official: Type.Boolean(),
  /** which group of the market it is in (06 §12.6 第 2 条); `community`: public, not marked 官方认证 */
  origin: Type.Enum(MODULE_ORIGINS),
  /** origin market: the external market it came from */
  market: Type.Union([Type.Object({ id: Type.String(), name: Type.String() }), Type.Null()]),
  contributes: PluginContributes,
  permissions: Type.Array(ModulePermissionRow),
  /** the Host API scopes it asks for, and whether this workspace approved them (06 §12.3) */
  host_scopes: Type.Array(Type.Object({ scope: HostScopeSchema, approved: Type.Boolean() })),
  /**
   * what the AI colleague may do with each tool (06 §16.13): off until somebody who manages plugins
   * gives it; only reading tools run without a card. null: none of its tools is offered to the AI
   */
  ai_tools: Type.Union([Type.Array(ModuleAiTool), Type.Null()]),
  /** 「流程里免确认」: the tools flows ask about first; null: not installed, or it has none for flows */
  flow_tools: Type.Union([Type.Array(ModuleFlowTool), Type.Null()]),
  /** uninstalled: when the kept grants snapshot expires */
  snapshot_expires_at: Type.Union([Type.String(), Type.Null()]),
  /** the version on offer is not the installed one */
  upgradable: Type.Boolean(),
  /**
   * upgradable: what the version on offer brings that the admin must agree to (「待复核」); empty:
   * nothing, null: not upgradable. Until then the installed version runs
   */
  review: Type.Union([Type.Array(ReviewItem), Type.Null()]),
  /** registered from a plain MCP service that gave no manifest of ours (「未声明清单」) */
  undeclared: Type.Boolean(),
  /** installed: the secret fields this workspace agreed to send to the author's service */
  approved_secrets: Type.Union([Type.Array(Type.String()), Type.Null()]),
  /** install, enable, disable, uninstall, upgrade and review */
  manage: ActionGate,
  /** who it is installed for once installed here; null when it is not */
  install_policy: Type.Union([InstallPolicy, Type.Null()]),
  /** what it is for the caller once installed here; null when it is not */
  for_me: Type.Union([Type.Enum(MODULE_FOR_ME), Type.Null()]),
  /** made by this workspace itself (06 §12.1 L1, L2); null: a plugin that came with the deployment */
  custom: Type.Union([
    Type.Object({ kind: Type.Enum(CUSTOM_KINDS), place: Type.Enum(CUSTOM_PLACES) }),
    Type.Null(),
  ]),
  /**
   * a package somebody made (06 §12.6): who it is shown to, whether it was made in this workspace and
   * by the caller (「我发布的」); null: a plugin that came with the deployment
   */
  package: Type.Union([
    Type.Object({
      visibility: Type.Enum(PLUGIN_VISIBILITIES),
      from_here: Type.Boolean(),
      by_me: Type.Boolean(),
    }),
    Type.Null(),
  ]),
  /** a remote MCP package made by another workspace; null: everything else */
  service: Type.Union([ModuleService, Type.Null()]),
  /** in force once installed (the defaults where none were set); null: not installed */
  call_limits: Type.Union([CallLimits, Type.Null()]),
  rev: Type.Union([Type.Integer(), Type.Null()]),
});
export type ModuleRow = Static<typeof ModuleRow>;

/**
 * An executor a plugin's service may be run on (M3t): the workspace's code executors that are not
 * unbound, for whoever manages plugins — 安装 and 改运行方式 pick one.
 */
export const ModuleExecutor = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  /** a heartbeat within the last minute */
  online: Type.Boolean(),
});
export type ModuleExecutor = Static<typeof ModuleExecutor>;
export const ModuleExecutorList = Type.Object({
  items: Type.Array(ModuleExecutor),
  next_cursor: Type.Null(),
  has_more: Type.Boolean(),
});
export type ModuleExecutorList = Static<typeof ModuleExecutorList>;

/** 全部 / 已安装 / 我发布的 */
export const MODULE_FILTERS = ['all', 'installed', 'mine'] as const;
export type ModuleFilter = (typeof MODULE_FILTERS)[number];
/** The market's groups in order; the external markets come last, one group each. */
export const MODULE_GROUPS = [
  'executor',
  'official',
  'here',
  'shared',
  'community',
  'market',
] as const;

/** The market a page at a time: search and filter hold for every plugin the caller sees, not a page. */
export const ModuleListQuery = Type.Object({
  /** in the name, the id or the line saying what it adds (`moduleKinds`), in the caller's language */
  q: Type.Optional(Type.String({ maxLength: 100 })),
  filter: Type.Optional(Type.Enum(MODULE_FILTERS)),
  /** the installed ones the workspace's executors run come first, in the group `executor` */
  by_executor: Type.Optional(Type.Boolean()),
  cursor: Type.Optional(Type.String({ maxLength: 1000 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
});
export type ModuleListQuery = Static<typeof ModuleListQuery>;

/** One group as the search and filter leave it, however much of it was read. */
export const ModuleGroup = Type.Object({
  key: Type.Enum(MODULE_GROUPS),
  /** key market: which one */
  market: Type.Union([Type.Object({ id: Type.String(), name: Type.String() }), Type.Null()]),
  count: Type.Integer(),
});
export type ModuleGroup = Static<typeof ModuleGroup>;

/** A page, in the order of `groups`; the counts are of everything, not of the page. */
export const ModuleList = Type.Object({
  items: Type.Array(ModuleRow),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
  /** how many the search and filter leave */
  total: Type.Integer(),
  groups: Type.Array(ModuleGroup),
  /** how many each filter holds, without the search */
  counts: Type.Object({ all: Type.Integer(), installed: Type.Integer(), mine: Type.Integer() }),
  /** whether the caller manages plugins at all */
  manage: ActionGate,
});
export type ModuleList = Static<typeof ModuleList>;

/** What a plugin adds, as one line: a manifest has no written description. Shown, and searched in. */
export function moduleKinds(
  m: Pick<ModuleRow, 'contributes' | 'custom'>,
  t: (key: string, values?: Record<string, number>) => string,
): string {
  const c = m.contributes;
  const caps = (c.capabilities ?? []).filter((x) => x.kind !== 'event').length;
  return [
    ...(m.custom ? [t(`mk.own.kind.${m.custom.kind}`)] : []),
    ...(c.connectors ?? []).map((x) => t(`mk.kind.connector.${x.category}`)),
    ...(c.runtimes?.length ? [t('mk.kind.runtime')] : []),
    ...(c.themes?.length ? [t('mk.kind.theme')] : []),
    ...(c.views?.length ? [t('mk.kind.views', { n: c.views.length })] : []),
    ...(caps ? [t('mk.kind.caps', { n: caps })] : []),
  ].join(' · ');
}

/** Uninstalling, upgrading and installing again name the revision they were decided on. */
export const ModuleRevQuery = Type.Object({ rev: Type.Optional(Type.Integer()) });
export type ModuleRevQuery = Static<typeof ModuleRevQuery>;

export const SetModuleStateRequest = Type.Object({
  state: Type.Union([Type.Literal('enabled'), Type.Literal('disabled')]),
  rev: Type.Optional(Type.Integer()),
});
export type SetModuleStateRequest = Static<typeof SetModuleStateRequest>;

/** A ticket whose flow stops at a step of a plugin; `here`: it is at that step now. */
export const ModuleWait = Type.Object({
  ticket_id: Type.String({ format: 'uuid' }),
  no: Type.String(),
  title: Type.String(),
  step: Type.String(),
  here: Type.Boolean(),
});
export type ModuleWait = Static<typeof ModuleWait>;
/**
 * What stops when this plugin is turned off (docs/10 §13.6): `total` counts every ticket, `items` only
 * those in sight.
 */
export const ModuleWaits = Type.Object({
  total: Type.Integer(),
  items: Type.Array(ModuleWait),
  /** other plugins that have it do something, or read its data (docs/10 §7.4) */
  used_by: Type.Array(PluginUsedBy),
});
export type ModuleWaits = Static<typeof ModuleWaits>;

/**
 * The first-run wizard's suggestions (06 §12.6 第 3 条): official plugins whose `recommend` fits what the
 * team filled in, those it fits by what they filled in first. `matched`: suggested because of that
 * (e.g. the code sources' host names), not to every team.
 */
export const RecommendedModule = Type.Object({
  module: ModuleRow,
  reason: Type.String(),
  matched: Type.Boolean(),
});
export type RecommendedModule = Static<typeof RecommendedModule>;
export const RecommendedModuleList = Type.Object({
  items: Type.Array(RecommendedModule),
  next_cursor: Type.Null(),
  has_more: Type.Boolean(),
});
export type RecommendedModuleList = Static<typeof RecommendedModuleList>;

export const InstallModuleRequest = Type.Object({
  /** the scopes approved at install; left out, the plugin may call nothing */
  host_scopes: Type.Optional(Type.Array(HostScopeSchema, { uniqueItems: true })),
  /** left out: on for everybody */
  policy: Type.Optional(InstallPolicy),
  /**
   * the 本空间填 settings, filled in on installing; every required one of them must be (06 §12.6 第 3
   * 条). Checked against the plugin's own schema, as 「插件设置」 saves them
   */
  settings: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  /** whose service a remote package uses (06 §12.6 第 4 条); left out: the author's */
  run_by: Type.Optional(Type.Enum(RUN_BY)),
  /** run_by self: the address of the workspace's own service */
  service_url: Type.Optional(ServiceUrl),
  /** run_by executor: which of the workspace's executors runs the service */
  runner_id: Type.Optional(Type.String({ format: 'uuid' })),
  /** run_by executor: the deployment's environment, every variable it lists */
  deploy_env: Type.Optional(DeployEnvValues),
  /** run_by executor: addresses the service may also connect to, on top of the author's hosts */
  deploy_hosts: Type.Optional(DeployHosts),
  /** 数据加密 on: the same sealed on the client to the workspace key (`{ env }`), in its place */
  sealed_deploy_env: Type.Optional(CredentialEnvelope),
  /**
   * the secret fields agreed to be sent to the author's service (06 §12.7 第 8 条), each by its key;
   * left out: none. One not agreed to is not sent, and what needs it does not work
   */
  secrets: Type.Optional(
    Type.Array(Type.String({ maxLength: 64 }), { maxItems: 50, uniqueItems: true }),
  ),
});
export type InstallModuleRequest = Static<typeof InstallModuleRequest>;

/** Whose service an installed remote package uses, and its call limits (null: the defaults). */
export const SetModuleRuntimeRequest = Type.Object(
  {
    run_by: Type.Optional(Type.Enum(RUN_BY)),
    service_url: Type.Optional(ServiceUrl),
    runner_id: Type.Optional(Type.String({ format: 'uuid' })),
    /** left out when the executor stays the same: the values kept */
    deploy_env: Type.Optional(DeployEnvValues),
    /** run_by executor: the installer's addresses; left out: kept */
    deploy_hosts: Type.Optional(DeployHosts),
    sealed_deploy_env: Type.Optional(CredentialEnvelope),
    call_limits: Type.Optional(Type.Union([CallLimits, Type.Null()])),
    rev: Type.Optional(Type.Integer()),
  },
  { additionalProperties: false },
);
export type SetModuleRuntimeRequest = Static<typeof SetModuleRuntimeRequest>;

export const SetInstallPolicyRequest = Type.Object(
  { policy: InstallPolicy, rev: Type.Optional(Type.Integer()) },
  { additionalProperties: false },
);
export type SetInstallPolicyRequest = Static<typeof SetInstallPolicyRequest>;

/**
 * 「同意并升级」: everything the new version brings that needs the review (`ModuleRow.review`) is agreed
 * to with it — its keys may be given, its scopes called, its secrets sent. Left out: keys and scopes
 * wait as before, and a version bringing anything else is refused until agreed to.
 */
export const UpgradeModuleRequest = Type.Object(
  {
    approve: Type.Optional(Type.Boolean()),
    /** run_by executor: values of the variables the new version adds; the ones kept may be left out */
    deploy_env: Type.Optional(DeployEnvValues),
    /** 数据加密 on: every variable of the new version, sealed on the client — nobody here can add to the kept ones */
    sealed_deploy_env: Type.Optional(CredentialEnvelope),
    rev: Type.Optional(Type.Integer()),
  },
  { additionalProperties: false },
);
export type UpgradeModuleRequest = Static<typeof UpgradeModuleRequest>;

/** The review after an upgrade: keys and Host API scopes; at least one of the two. */
export const ApproveModulePermissionsRequest = Type.Object({
  keys: Type.Optional(Type.Array(Type.String(), { minItems: 1, maxItems: 50 })),
  host_scopes: Type.Optional(Type.Array(HostScopeSchema, { minItems: 1, uniqueItems: true })),
});
export type ApproveModulePermissionsRequest = Static<typeof ApproveModulePermissionsRequest>;

/** What the AI colleague may do with each tool; tools left out stay as they are. */
export const SetAiToolsRequest = Type.Object({
  tools: Type.Record(Type.String({ maxLength: 64 }), Type.Enum(AI_PLUGIN_TOOL_MODES), {
    maxProperties: 100,
  }),
  rev: Type.Optional(Type.Integer()),
});
export type SetAiToolsRequest = Static<typeof SetAiToolsRequest>;

/** 「流程里免确认」: true — a flow's step runs the tool without a card; tools left out stay as they are. */
export const SetNoConfirmRequest = Type.Object({
  tools: Type.Record(Type.String({ maxLength: 64 }), Type.Boolean(), { maxProperties: 100 }),
  rev: Type.Optional(Type.Integer()),
});
export type SetNoConfirmRequest = Static<typeof SetNoConfirmRequest>;

/** One document of a plugin's own data (module_records, 06 §12.3). */
export const ModuleRecordRow = Type.Object({
  id: Type.String({ format: 'uuid' }),
  ticket_id: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  entity_type: Type.String(),
  /** the plugin's handle of it (storage.put); null for one added without */
  key: Type.Union([Type.String(), Type.Null()]),
  data: Type.Unknown(),
  created_at: Type.String(),
  updated_at: Type.String(),
});
export type ModuleRecordRow = Static<typeof ModuleRecordRow>;

export const ModuleRecordList = Type.Object({
  items: Type.Array(ModuleRecordRow),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
});
export type ModuleRecordList = Static<typeof ModuleRecordList>;

/** One ticket's records, or without a ticket the plugin's records about no ticket; newest first. */
export const ModuleRecordQuery = Type.Object({
  ticket_id: Type.Optional(Type.String({ format: 'uuid' })),
  entity_type: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  cursor: Type.Optional(Type.String({ format: 'uuid' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
});
export type ModuleRecordQuery = Static<typeof ModuleRecordQuery>;

export const AddModuleRecordRequest = Type.Object({
  /** the writing action of the plugin this is done under (its `ext:` key is checked) */
  action: Action,
  entity_type: Type.String({ minLength: 1, maxLength: 64, pattern: '^(?!core:)' }),
  ticket_id: Type.Optional(Type.String({ format: 'uuid' })),
  data: Type.Unknown(),
});
export type AddModuleRecordRequest = Static<typeof AddModuleRecordRequest>;
