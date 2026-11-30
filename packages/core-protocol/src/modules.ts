// Plugin manifests and the module lifecycle (docs/06 §12.2). A plugin declares what it adds through
// five orthogonal contribution points (`manifest.contributes`) and the actions it guards through
// `manifest.permissions`; the core registers those as `ext:<plugin_id>:<action>`, grants them to no
// existing role, and decides every gate from the module's state in the workspace.
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { ActionGate } from './permissions.ts';

const Id = Type.String({ pattern: '^[a-z][a-z0-9-]{1,62}$' });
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

export const PLUGIN_RISK_LEVELS = ['normal', 'high'] as const;
export type PluginRiskLevel = (typeof PLUGIN_RISK_LEVELS)[number];
const Risk = Type.Union([Type.Literal('normal'), Type.Literal('high')]);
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

/** The five contribution points (06 §12.2). Each part is optional; an empty manifest adds nothing. */
export const PluginContributes = Type.Object({
  connectors: Type.Optional(
    Type.Array(
      Type.Object({
        category: Type.Union([
          Type.Literal('code_source'),
          Type.Literal('ticket_source'),
          Type.Literal('release'),
          Type.Literal('notify'),
        ]),
      }),
    ),
  ),
  runtimes: Type.Optional(Type.Array(Type.Object({ id: Id }))),
  themes: Type.Optional(Type.Array(Type.Object({ id: Id, name: Type.String({ minLength: 1 }) }))),
  views: Type.Optional(
    Type.Array(
      Type.Object({
        id: Id,
        slot: Slot,
        /** an action of this manifest's `permissions`; the view shows only to who holds it */
        required_permission: Type.Optional(Action),
      }),
    ),
  ),
  capabilities: Type.Optional(
    Type.Array(
      Type.Object({
        name: Id,
        kind: Type.Union([Type.Literal('tool'), Type.Literal('command'), Type.Literal('event')]),
        /** writing tools and commands must name one of this manifest's `permissions` */
        required_permission: Type.Optional(Action),
        read_only: Type.Optional(Type.Boolean()),
      }),
    ),
  ),
  /** JSON Schema of the plugin's settings (the 「插件设置」 drawer, module_configs) */
  configuration: Type.Optional(Type.Object({}, { additionalProperties: true })),
});
export type PluginContributes = Static<typeof PluginContributes>;

export const PluginManifest = Type.Object({
  id: Id,
  name: Type.String({ minLength: 1, maxLength: 40 }),
  version: Type.String({ pattern: '^\\d+\\.\\d+\\.\\d+' }),
  icon: Type.Optional(Type.String()),
  permissions: Type.Optional(Type.Array(PluginPermission, { maxItems: 50 })),
  contributes: Type.Optional(PluginContributes),
});
export type PluginManifest = Static<typeof PluginManifest>;

/** A plugin key as stored in roles and bindings: always under the plugin's own namespace. */
export const extKey = (pluginId: string, action: string) => `ext:${pluginId}:${action}`;
/** The plugin a key belongs to, or null for a core key. */
export const extPluginOf = (key: string) => (key.startsWith('ext:') ? key.split(':')[1]! : null);
/** Reading keys stay usable while the plugin is disabled (history is read-only, 06 §12.2). */
export const isReadKey = (key: string) => /:(view|read)$/.test(key);

/** Reserved prefixes a plugin may not claim (06 §12.2). */
const RESERVED = /^(core|admin|system|ext)(:|$)/;

export interface ManifestIssue {
  path: string;
  code: string;
}

/**
 * Validates a manifest and its cross references: permission actions unique and outside reserved
 * namespaces, every `required_permission` declared, writing tools and commands bound to one.
 */
export function parseManifest(
  raw: unknown,
): { ok: true; manifest: PluginManifest } | { ok: false; issues: ManifestIssue[] } {
  if (!Value.Check(PluginManifest, raw))
    return {
      ok: false,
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
  (c.views ?? []).forEach((v, i) =>
    bound(`/contributes/views/${i}/required_permission`, v.required_permission),
  );
  (c.capabilities ?? []).forEach((cap, i) => {
    const path = `/contributes/capabilities/${i}/required_permission`;
    bound(path, cap.required_permission);
    if (cap.kind !== 'event' && !cap.read_only && !cap.required_permission)
      issues.push({ path, code: 'manifest.permission_required' });
  });
  return issues.length ? { ok: false, issues } : { ok: true, manifest: m };
}

/** The registered keys of a manifest with their risk levels. */
export function manifestKeys(m: PluginManifest): Map<string, PluginRiskLevel> {
  return new Map(
    (m.permissions ?? []).map((p) => [extKey(m.id, p.action), p.risk_level ?? 'normal']),
  );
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
  /** counted as installed because the workspace already connected one of its connectors */
  projected: Type.Boolean(),
  contributes: PluginContributes,
  permissions: Type.Array(ModulePermissionRow),
  /** uninstalled: when the kept grants snapshot expires */
  snapshot_expires_at: Type.Union([Type.String(), Type.Null()]),
  /** the version on offer is not the installed one */
  upgradable: Type.Boolean(),
  /** install, enable, disable, uninstall, upgrade and review */
  manage: ActionGate,
  rev: Type.Union([Type.Integer(), Type.Null()]),
});
export type ModuleRow = Static<typeof ModuleRow>;

export const ModuleList = Type.Object({
  items: Type.Array(ModuleRow),
  next_cursor: Type.Null(),
  has_more: Type.Boolean(),
});
export type ModuleList = Static<typeof ModuleList>;

/** Uninstalling, upgrading and installing again name the revision they were decided on. */
export const ModuleRevQuery = Type.Object({ rev: Type.Optional(Type.Integer()) });
export type ModuleRevQuery = Static<typeof ModuleRevQuery>;

export const SetModuleStateRequest = Type.Object({
  state: Type.Union([Type.Literal('enabled'), Type.Literal('disabled')]),
  rev: Type.Optional(Type.Integer()),
});
export type SetModuleStateRequest = Static<typeof SetModuleStateRequest>;

export const ApproveModulePermissionsRequest = Type.Object({
  keys: Type.Array(Type.String(), { minItems: 1, maxItems: 50 }),
});
export type ApproveModulePermissionsRequest = Static<typeof ApproveModulePermissionsRequest>;

/** One document of a plugin's own data (module_records, 06 §12.3). */
export const ModuleRecordRow = Type.Object({
  id: Type.String({ format: 'uuid' }),
  ticket_id: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  entity_type: Type.String(),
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
  entity_type: Type.String({ minLength: 1, maxLength: 64 }),
  ticket_id: Type.Optional(Type.String({ format: 'uuid' })),
  data: Type.Unknown(),
});
export type AddModuleRecordRequest = Static<typeof AddModuleRecordRequest>;
