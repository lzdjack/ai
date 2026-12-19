// Permission keys, the five built-in roles and ActionGate (docs/06 §2.3, §10.1). Everything is decided
// by permission keys and their scopes; no code branches on a role name. Plugin keys are
// `ext:<plugin_id>:*` and are never granted to existing roles by default.
import { Type, type Static } from 'typebox';

/** Core permission keys used so far; later steps add keys, never rename them. */
export const CORE_PERMISSIONS = [
  'core:workspace:manage',
  'core:members:view',
  'core:members:invite',
  'core:members:manage',
  'core:members:reset_password',
  'core:roles:manage',
  'core:connectors:manage',
  /** install, enable, disable and uninstall plugins, review their permissions, grant their keys */
  'core:plugins:manage',
  /** make plugins of one's own (06 §12.6 第 2 条); new ones are seen by their author only */
  'core:plugins:create',
  /** show a plugin to named members or departments of the workspace */
  'core:plugins:share',
  /** put a plugin in the workspace's own list */
  'core:plugins:publish',
  /** put a plugin in the public list every tenant sees */
  'core:plugins:publish_public',
  /** bring in a marketplace from a git repository (M2v-5) */
  'core:plugins:import',
  'core:projects:create',
  'core:projects:manage',
  /** sees every project of the workspace without a per-project binding */
  'core:projects:view_all',
  'core:layouts:manage',
  'core:tickets:view',
  'core:tickets:create',
  'core:tickets:assign',
  'core:tickets:triage',
  'core:tickets:review',
  'core:tickets:cancel',
  'core:tickets:complete',
  'core:team_agent:manage',
  'core:releases:run',
  /** 操作记录: read the recorded changes of what one can see (06 §2.11) */
  'core:ops_log:read',
  /** restore a recorded change; the target's own manage permission is needed as well */
  'core:ops_log:restore',
  /** see and export the security audit in /admin; no built-in role but the owner has it */
  'core:audit:read',
] as const;
export type CorePermission = (typeof CORE_PERMISSIONS)[number];
/** every core permission, present and future */
export const ALL_CORE = 'core:*';

/** `core:tickets:view` → the i18n key of its name; `<key>.sub` is its one-line description */
export const permKey = (k: string) => `org.perm.${k.replace(/^core:/, '').replace(/:/g, '.')}`;

export interface BuiltinRole {
  key: string;
  /** may not be preset by an invitation; the last owner cannot be removed */
  is_owner: boolean;
  permissions: string[];
}

/**
 * Seeded into every workspace (06 §13.4 step 2); teams clone and adjust them, they stay as defaults.
 * Their core keys take effect from this list at run time (the generated SQL function
 * app_role_permissions), so a key added here reaches workspaces created earlier; the stored row only
 * keeps keys granted on top (plugin keys).
 */
export const BUILTIN_ROLES: BuiltinRole[] = [
  { key: 'ws_owner', is_owner: true, permissions: [ALL_CORE] },
  {
    key: 'ws_admin',
    is_owner: false,
    permissions: [
      'core:workspace:manage',
      'core:members:view',
      'core:members:invite',
      'core:members:manage',
      'core:members:reset_password',
      'core:roles:manage',
      'core:connectors:manage',
      'core:plugins:manage',
      'core:plugins:create',
      'core:plugins:share',
      'core:plugins:publish',
      'core:plugins:publish_public',
      'core:plugins:import',
      'core:projects:create',
      'core:projects:manage',
      'core:projects:view_all',
      'core:layouts:manage',
      'core:tickets:view',
      'core:tickets:create',
      'core:tickets:assign',
      'core:tickets:triage',
      'core:tickets:cancel',
      'core:team_agent:manage',
      'core:releases:run',
      'core:ops_log:read',
      'core:ops_log:restore',
    ],
  },
  {
    key: 'proj_lead',
    is_owner: false,
    permissions: [
      'core:members:view',
      'core:members:invite',
      'core:projects:manage',
      'core:tickets:view',
      'core:tickets:create',
      'core:tickets:assign',
      'core:tickets:triage',
      'core:tickets:review',
      'core:tickets:cancel',
      'core:tickets:complete',
      'core:releases:run',
      'core:ops_log:read',
      'core:ops_log:restore',
    ],
  },
  {
    key: 'member',
    is_owner: false,
    permissions: [
      'core:members:view',
      'core:tickets:view',
      'core:tickets:create',
      'core:tickets:triage',
      'core:tickets:review',
      'core:tickets:complete',
      'core:ops_log:read',
    ],
  },
  { key: 'external_collab', is_owner: false, permissions: ['core:tickets:view'] },
];

export const GATE_REASONS = [
  'PLUGIN_NOT_INSTALLED',
  'PLUGIN_DISABLED',
  'CORE_LOCKED',
  'RBAC_DENIED',
  'USER_CREDENTIAL_MISSING',
  'USER_CREDENTIAL_EXPIRED',
] as const;

/** Embedded in responses so a client never shows a button that the server would refuse. */
export const ActionGate = Type.Object({
  visible: Type.Boolean(),
  allowed: Type.Boolean(),
  reason_code: Type.Union([
    Type.Null(),
    Type.Literal('PLUGIN_NOT_INSTALLED'),
    Type.Literal('PLUGIN_DISABLED'),
    Type.Literal('CORE_LOCKED'),
    Type.Literal('RBAC_DENIED'),
    Type.Literal('USER_CREDENTIAL_MISSING'),
    Type.Literal('USER_CREDENTIAL_EXPIRED'),
  ]),
});
export type ActionGate = Static<typeof ActionGate>;

/** True when the permission set grants `key` (core:* covers every core key). */
export function grants(perms: ReadonlySet<string>, key: string): boolean {
  return perms.has(key) || (key.startsWith('core:') && perms.has(ALL_CORE));
}

/**
 * May an actor hand out, take away or change this key? Core keys: only what they hold (06 §2.3). A
 * plugin key nobody holds right after the install, so whoever manages plugins may as well (06 §12.2).
 */
export function mayGrant(perms: ReadonlySet<string>, key: string): boolean {
  return grants(perms, key) || (key.startsWith('ext:') && grants(perms, 'core:plugins:manage'));
}
