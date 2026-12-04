// Contracts of the enterprise admin `/admin` (docs/06 §10.1): the desktop signs a 60-second one-time
// code, the browser carries it in the URL fragment and trades it for an HttpOnly cookie; writes under
// /admin/api also carry the CSRF token. Wire fields are snake_case.
import { Type, type Static } from 'typebox';

const Uuid = Type.String({ format: 'uuid' });

/** Seconds a handoff code lives (06 §10.1). */
export const ADMIN_HANDOFF_SECONDS = 60;
/** The header writes under /admin/api must carry. */
export const ADMIN_CSRF_HEADER = 'x-csrf-token';
/** Where the admin app lives, same origin as the API. */
export const ADMIN_BASE_PATH = '/admin/';
/** The permission that lets someone into /admin. */
export const ADMIN_PERMISSION = 'core:workspace:manage';

/** `POST /v1/workspaces/:ws/admin-handoff`: the code goes into `/admin/#token=<token>`. */
export const AdminHandoff = Type.Object({ token: Type.String(), expires_in: Type.Integer() });
export type AdminHandoff = Static<typeof AdminHandoff>;

export const AdminHandoffRequest = Type.Object({
  token: Type.String({ minLength: 20, maxLength: 200 }),
});
export type AdminHandoffRequest = Static<typeof AdminHandoffRequest>;

/** What the confirmation page names before the code is used (the code stays valid). */
export const AdminHandoffPreview = Type.Object({
  workspace_id: Uuid,
  workspace_name: Type.String(),
});
export type AdminHandoffPreview = Static<typeof AdminHandoffPreview>;

/** The signed-in /admin: who, which workspace, and the CSRF token for its writes. */
export const AdminSession = Type.Object({
  user: Type.Object({ id: Uuid, display_name: Type.String(), email: Type.String() }),
  workspace: Type.Object({ id: Uuid, name: Type.String(), slug: Type.String() }),
  csrf_token: Type.String(),
  expires_at: Type.String(),
});
export type AdminSession = Static<typeof AdminSession>;

/** The `/admin/#token=…` link of a handoff code on the page's own origin. */
export const adminHandoffUrl = (origin: string, token: string) =>
  `${origin.replace(/\/$/, '')}${ADMIN_BASE_PATH}#token=${encodeURIComponent(token)}`;

/** The code in a `#token=…` fragment, or null. */
export function readAdminHandoffToken(hash: string): string | null {
  const t = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  return t && /^[A-Za-z0-9_-]{20,200}$/.test(t) ? t : null;
}

// ---------- 角色策略: allow and deny rules on one person (06 §2.3, 01 §10.7) ----------

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);
const Effect = Type.Union([Type.Literal('allow'), Type.Literal('deny')]);

/**
 * One rule: a single permission allowed or denied to one member, workspace-wide or in one project,
 * beside their roles. A deny wins over every allow (Deny-Overrides).
 */
export const PolicyRule = Type.Object({
  id: Uuid,
  user_id: Uuid,
  effect: Effect,
  permission_key: Type.String(),
  /** null: the whole workspace */
  project_id: Nullable(Uuid),
  expires_at: Nullable(Type.String()),
  /** a plugin key whose plugin is switched off: the rule waits and counts again once it is back */
  suspended: Type.Boolean(),
  rev: Type.Integer(),
});
export type PolicyRule = Static<typeof PolicyRule>;

export const PolicyRuleRequest = Type.Object({
  user_id: Uuid,
  effect: Effect,
  permission_key: Type.String({ minLength: 1, maxLength: 120 }),
  project_id: Nullable(Uuid),
  expires_at: Nullable(Type.String({ format: 'date-time' })),
});
export type PolicyRuleRequest = Static<typeof PolicyRuleRequest>;

export const UpdatePolicyRuleRequest = Type.Intersect([
  PolicyRuleRequest,
  Type.Object({ rev: Type.Integer({ minimum: 0 }) }),
]);
export type UpdatePolicyRuleRequest = Static<typeof UpdatePolicyRuleRequest>;

/** A key a rule may name: core keys are named by the client, plugin keys by their plugin. */
export const PolicyPermission = Type.Object({
  key: Type.String(),
  plugin: Nullable(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      /** the key's own name in the plugin */
      key_name: Type.String(),
      enabled: Type.Boolean(),
    }),
  ),
});
export type PolicyPermission = Static<typeof PolicyPermission>;

/** A project a rule may be scoped to. */
export const PolicyProject = Type.Object({ id: Uuid, name: Type.String() });
export type PolicyProject = Static<typeof PolicyProject>;

/**
 * 权限模拟: may this member do it here, and why. Only roles, rules and plugins count; the safety
 * lines and the member's own accounts are checked when they act.
 */
export const PolicyCheck = Type.Object({
  key: Type.String(),
  result: Type.Union([
    Type.Literal('allow'),
    Type.Literal('deny'),
    Type.Literal('none'),
    Type.Literal('unavailable'),
  ]),
  /** allow or deny: the role that decides it, when a role does */
  role_id: Nullable(Uuid),
  /** allow or deny: the rule that decides it, when a rule does */
  rule_id: Nullable(Uuid),
});
export type PolicyCheck = Static<typeof PolicyCheck>;
