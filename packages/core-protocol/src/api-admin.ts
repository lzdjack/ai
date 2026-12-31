// Contracts of the enterprise admin `/admin` (docs/06 §10.1): the desktop signs a 60-second one-time
// code, the browser carries it in the URL fragment and trades it for an HttpOnly cookie; writes under
// /admin/api also carry the CSRF token. Wire fields are snake_case.
import { Type, type Static } from 'typebox';
import { Page } from './schema-kit.ts';
import { DEFAULT_CI_PATHS } from './api-tickets.ts';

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
  /** 集团管理后台 asked of someone not yet a group admin (M3q): entering accepts it */
  accept: Type.Optional(Type.Boolean()),
});
export type AdminHandoffRequest = Static<typeof AdminHandoffRequest>;

/** What the confirmation page names before the code is used (the code stays valid). */
export const AdminHandoffPreview = Type.Object({
  workspace_id: Uuid,
  workspace_name: Type.String(),
  /** set: the code opens this group's 集团管理后台 (M3q), not the workspace's */
  organization: Type.Union([
    Type.Object({
      id: Uuid,
      name: Type.String(),
      /** who asked this person to be a group admin, when not accepted yet */
      invited_by: Type.Union([Type.String(), Type.Null()]),
      pending: Type.Boolean(),
    }),
    Type.Null(),
  ]),
});
export type AdminHandoffPreview = Static<typeof AdminHandoffPreview>;

/** The signed-in /admin: who, which workspace, and the CSRF token for its writes. */
export const AdminSession = Type.Object({
  user: Type.Object({ id: Uuid, display_name: Type.String(), email: Type.String() }),
  workspace: Type.Object({ id: Uuid, name: Type.String(), slug: Type.String() }),
  csrf_token: Type.String(),
  expires_at: Type.String(),
  /** may see and export the security audit: the 安全审计 section shows only then */
  can_audit: Type.Boolean(),
  /** set: a 集团管理后台 session (M3q), which opens only the group's pages */
  organization: Type.Union([
    Type.Object({ id: Uuid, name: Type.String(), rev: Type.Integer() }),
    Type.Null(),
  ]),
  /** an enterprise workspace (not a personal one): 所属集团 shows, to make, join or leave a group */
  enterprise: Type.Boolean(),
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

/**
 * 配置下发与锁定 (06 §2.3 scoped_configs): non-secret settings the workspace hands down. A release key
 * is one column of every repository a project may change, released or not: a repository follows the
 * workspace while its value is the workspace's; a locked key cannot be changed in the project. A uniform key is set only
 * here and every project uses it as it is. Secrets (AI settings, credentials) are never handed down.
 */
export const SCOPED_CONFIG_KEYS = [
  'release.test_reviewers',
  'release.test_deployers',
  'release.retest',
  'release.main_reviewers',
  'release.prod_deployers',
  'risk.l0',
  'risk.l1',
  'risk.high_risk_paths',
  'risk.ci_paths',
] as const;
export type ScopedConfigKey = (typeof SCOPED_CONFIG_KEYS)[number];

/** the repository's policy (ReleaseConfigRequest field, repo_targets column) each release key is */
export const RELEASE_CONFIG_FIELDS = {
  'release.test_reviewers': 'test_reviewers',
  'release.test_deployers': 'test_deployers',
  'release.retest': 'retest_policy',
  'release.main_reviewers': 'main_reviewers',
  'release.prod_deployers': 'prod_deployers',
} as const;
export type ReleaseConfigKey = keyof typeof RELEASE_CONFIG_FIELDS;
export type ReleasePolicyField = (typeof RELEASE_CONFIG_FIELDS)[ReleaseConfigKey];

/** a size limit of the review levels: up to so many changed lines and files */
export interface RiskLimit {
  lines: number;
  files: number;
}

/** What applies while the workspace sets nothing (the release settings' and 06 §13.6's defaults). */
export const SCOPED_CONFIG_DEFAULTS = {
  'release.test_reviewers': { type: 'assignee' },
  'release.test_deployers': { type: 'assignee' },
  'release.retest': { type: 'reporter' },
  'release.main_reviewers': { type: 'assignee' },
  'release.prod_deployers': { type: 'anyone' },
  'risk.l0': { lines: 30, files: 3 },
  'risk.l1': { lines: 300, files: 15 },
  'risk.high_risk_paths': [
    'auth',
    'rbac',
    'pay',
    'salary',
    'migration',
    'migrations',
    'Dockerfile',
  ],
  'risk.ci_paths': DEFAULT_CI_PATHS,
} as const satisfies Record<ScopedConfigKey, unknown>;

export const isReleaseConfigKey = (k: string): k is ReleaseConfigKey =>
  Object.hasOwn(RELEASE_CONFIG_FIELDS, k);

export const ScopedConfig = Type.Object({
  key: Type.String(),
  /** null: not set here, the default applies */
  value: Type.Unknown(),
  default: Type.Unknown(),
  locked: Type.Boolean(),
  /** set only here: every project uses it as it is */
  uniform: Type.Boolean(),
  /** repositories (each in its project) whose own value differs */
  changed: Type.Integer(),
  /** of the workspace's settings, shared by all keys */
  rev: Type.Integer(),
});
export type ScopedConfig = Static<typeof ScopedConfig>;

/** `PUT /admin/api/configs/:key`: a null value goes back to the default. */
export const ScopedConfigRequest = Type.Object({
  value: Type.Unknown(),
  locked: Type.Boolean(),
  rev: Type.Integer({ minimum: 0 }),
});
export type ScopedConfigRequest = Static<typeof ScopedConfigRequest>;

/** One repository of a project and where its value of a release key comes from. */
export const ScopedConfigProject = Type.Object({
  project_id: Uuid,
  project_name: Type.String(),
  repo_path: Type.String(),
  value: Type.Unknown(),
  source: Type.Union([Type.Literal('follow'), Type.Literal('own'), Type.Literal('locked')]),
  /** locked: the project's own value, back once unlocked; null when it followed */
  saved: Type.Unknown(),
});
export type ScopedConfigProject = Static<typeof ScopedConfigProject>;

// ---------- 域名验证 (06 §10.1 workspace_domains, M2p-4) ----------

/** The TXT record proving a domain: `<DOMAIN_RECORD_HOST>.<domain>` holds `<DOMAIN_RECORD_PREFIX><token>`. */
export const DOMAIN_RECORD_HOST = '_cloudcraft-challenge';
export const DOMAIN_RECORD_PREFIX = 'cloudcraft-verification=';

/** Mail providers anyone can sign up with: owning them proves nothing about a company. */
export const PUBLIC_EMAIL_DOMAINS: readonly string[] = [
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
  'qq.com',
  'foxmail.com',
  '163.com',
  '126.com',
  'yeah.net',
  'sina.com',
  'sina.cn',
  'sohu.com',
  'aliyun.com',
  '139.com',
  '189.cn',
  'wo.cn',
];

/**
 * The domain as stored (lower case, no trailing dot, punycode), or the reason it cannot be one:
 * `invalid` (not a host name with a dot, or an address) or `public` (a public mail provider).
 */
export function normalizeDomain(
  input: string,
): { domain: string } | { error: 'invalid' | 'public' } {
  let d = input.trim().toLowerCase();
  const at = d.lastIndexOf('@');
  if (at >= 0) d = d.slice(at + 1);
  d = d.replace(/\.$/, '');
  if (!d || d.length > 253 || /[\s/:?#[\]@]/.test(d)) return { error: 'invalid' };
  let host: string;
  try {
    host = new URL(`http://${d}`).hostname;
  } catch {
    return { error: 'invalid' };
  }
  const labels = host.split('.');
  if (
    labels.length < 2 ||
    labels.some((l) => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) ||
    /^[0-9]+$/.test(labels.at(-1)!)
  )
    return { error: 'invalid' };
  if (PUBLIC_EMAIL_DOMAINS.includes(host)) return { error: 'public' };
  return { domain: host };
}

export const WorkspaceDomain = Type.Object({
  id: Uuid,
  domain: Type.String(),
  status: Type.Union([Type.Literal('pending'), Type.Literal('verified'), Type.Literal('failed')]),
  /** what to add at the DNS provider */
  record_host: Type.String(),
  record_value: Type.String(),
  verified_at: Type.Union([Type.String(), Type.Null()]),
  checked_at: Type.Union([Type.String(), Type.Null()]),
  /** why the last check failed: no such record, another value only, or the lookup itself failed */
  last_error: Type.Union([
    Type.Literal('not_found'),
    Type.Literal('mismatch'),
    Type.Literal('dns_error'),
    Type.Null(),
  ]),
  /** 同域同事自动加入 (M3o): switched on; works only while verified */
  auto_join: Type.Boolean(),
  /** switched on but the domain is no longer verified (a recheck failed): nobody joins until verified */
  auto_join_paused: Type.Boolean(),
  join_mode: Type.Union([Type.Literal('direct'), Type.Literal('approve')]),
  /** the role newcomers get; null: the built-in member role */
  join_role_id: Type.Union([Uuid, Type.Null()]),
  /** the department newcomers go to; null: none yet */
  join_org_unit_id: Type.Union([Uuid, Type.Null()]),
  /** people who joined through this domain */
  joined_count: Type.Integer(),
  /** requests waiting for an admin */
  pending_count: Type.Integer(),
  rev: Type.Integer(),
});
export type WorkspaceDomain = Static<typeof WorkspaceDomain>;

export const DomainList = Type.Object({
  items: Type.Array(WorkspaceDomain),
  /** false without a mail service: an address cannot be proven, so nobody joins by domain */
  auto_join_available: Type.Boolean(),
});
export type DomainList = Static<typeof DomainList>;

export const AddDomainRequest = Type.Object({
  domain: Type.String({ minLength: 1, maxLength: 260 }),
});
export type AddDomainRequest = Static<typeof AddDomainRequest>;

/** the auto-join settings of a verified domain */
export const UpdateDomainJoinRequest = Type.Object(
  {
    auto_join: Type.Optional(Type.Boolean()),
    join_mode: Type.Optional(Type.Union([Type.Literal('direct'), Type.Literal('approve')])),
    join_role_id: Type.Optional(Type.Union([Uuid, Type.Null()])),
    join_org_unit_id: Type.Optional(Type.Union([Uuid, Type.Null()])),
    rev: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false, minProperties: 2 },
);
export type UpdateDomainJoinRequest = Static<typeof UpdateDomainJoinRequest>;

/** someone who joined, or asks to join, through a domain */
export const DomainJoinRow = Type.Object({
  id: Uuid,
  user_id: Uuid,
  display_name: Type.String(),
  email: Type.String(),
  status: Type.Union([Type.Literal('joined'), Type.Literal('pending')]),
  created_at: Type.String(),
  decided_at: Type.Union([Type.String(), Type.Null()]),
});
export type DomainJoinRow = Static<typeof DomainJoinRow>;
export const DomainJoinList = Page(DomainJoinRow);
export type DomainJoinList = Static<typeof DomainJoinList>;
export const DomainJoinQuery = Type.Object({
  status: Type.Union([Type.Literal('joined'), Type.Literal('pending')]),
  cursor: Type.Optional(Type.String({ maxLength: 200 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});
export type DomainJoinQuery = Static<typeof DomainJoinQuery>;
export const ApprovedAll = Type.Object({ approved: Type.Integer() });
export type ApprovedAll = Static<typeof ApprovedAll>;

// ── 安全审计 (M2p-5, 06 §2.11): the security_audit events, filtered by time and type, exported ──

/** The permission to see and export the security audit; only owners have it by default. */
export const AUDIT_PERMISSION = 'core:audit:read';
/** An export is itself recorded under this type. */
export const AUDIT_EXPORT_TYPE = 'audit_exports';
/**
 * Every type the security audit records. The server can record no other (`EventSpec` in
 * apps/server/src/db/write.ts), and a test asks each for its name (`adm.aud.type.*`): a new type is
 * added here and named in i18n/zh-CN.json.
 */
export const AUDIT_TYPES = [
  'admin_sessions',
  'password_reset_links',
  'roles',
  'role_bindings',
  'scoped_configs',
  'workspaces',
  'workspace_members',
  'workspace_domains',
  'workspace_domain_joins',
  'workspace_sso_providers',
  'workspace_modules',
  'organizations',
  'organization_invites',
  'recovery_keys',
  'access_keys',
  'ai_agent_profiles',
  'ai_allow_rules',
  'ai_blocked_actions',
  'layout.preview_as',
  'rollbacks',
  AUDIT_EXPORT_TYPE,
] as const;
export type AuditType = (typeof AUDIT_TYPES)[number];
export const AUDIT_EXPORT_FORMATS = ['csv', 'json'] as const;
export type AuditExportFormat = (typeof AUDIT_EXPORT_FORMATS)[number];

const AuditFilter = {
  /** ISO time, inclusive */
  from: Type.String({ format: 'date-time' }),
  /** ISO time, exclusive; later than now counts as now */
  to: Type.String({ format: 'date-time' }),
  /** comma-separated types; none: every type */
  types: Type.Optional(Type.String({ maxLength: 2000 })),
};

export const AuditTypesQuery = Type.Object({ from: AuditFilter.from, to: AuditFilter.to });
export type AuditTypesQuery = Static<typeof AuditTypesQuery>;

export const AuditTypeCount = Type.Object({ entity_type: Type.String(), count: Type.Integer() });
export type AuditTypeCount = Static<typeof AuditTypeCount>;

export const AuditQuery = Type.Object({
  ...AuditFilter,
  cursor: Type.Optional(Type.String({ pattern: '^[0-9]{1,18}$' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
});
export type AuditQuery = Static<typeof AuditQuery>;

const Person = Type.Union([Type.Object({ id: Uuid, name: Type.String() }), Type.Null()]);

/** One recorded change; `detail` is what it recorded (after the change, or before for a delete). */
export const AuditEvent = Type.Object({
  id: Uuid,
  seq: Type.Integer(),
  at: Type.String(),
  /** null: done by the system */
  actor: Person,
  entity_type: Type.String(),
  action: Type.String(),
  /** the name the change was recorded under, if any */
  display: Type.Union([Type.String(), Type.Null()]),
  /** the member the change is about (the rule's holder, whose password was reset) */
  subject: Person,
  detail: Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()]),
});
export type AuditEvent = Static<typeof AuditEvent>;

/** `GET /admin/api/audit`: a page, and how many rows one export may hold */
export const AuditPage = Type.Object({
  items: Type.Array(AuditEvent),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
  export_max: Type.Integer(),
});
export type AuditPage = Static<typeof AuditPage>;

export const AuditExportRequest = Type.Object({
  from: AuditFilter.from,
  to: AuditFilter.to,
  types: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 50 }),
  format: Type.Union([Type.Literal('csv'), Type.Literal('json')]),
});
export type AuditExportRequest = Static<typeof AuditExportRequest>;

// ── 集团 (M3q, 06 §10.1; 01 PC-企业管理后台-集团汇总 / 集团管理员 / 所属集团) ──
// A group sees numbers of its workspaces only. Workspaces join and leave by their own admins.

export const GROUP_PERIODS = ['7d', '30d', 'quarter'] as const;
export const GroupPeriod = Type.Union([
  Type.Literal('7d'),
  Type.Literal('30d'),
  Type.Literal('quarter'),
]);
export type GroupPeriod = Static<typeof GroupPeriod>;

export const GroupSummaryQuery = Type.Object({ period: Type.Optional(GroupPeriod) });
export type GroupSummaryQuery = Static<typeof GroupSummaryQuery>;

/** One workspace of the group, in numbers. */
export const GroupWorkspace = Type.Object({
  id: Uuid,
  name: Type.String(),
  admin_name: Nullable(Type.String()),
  admin_count: Type.Integer(),
  member_count: Type.Integer(),
  /** tickets not approved or done yet */
  open_count: Type.Integer(),
  /** tickets first approved in the period */
  fixed_count: Type.Integer(),
  /** their average time from the ticket to the approval */
  fix_seconds: Nullable(Type.Number()),
  runners_online: Type.Integer(),
  runners_total: Type.Integer(),
  last_active_at: Nullable(Type.String()),
});
export type GroupWorkspace = Static<typeof GroupWorkspace>;

/** An invitation the group waits on. */
export const GroupInvite = Type.Object({
  id: Uuid,
  workspace_name: Type.String(),
  created_at: Type.String(),
  expires_at: Type.String(),
});
export type GroupInvite = Static<typeof GroupInvite>;

export const GroupSummary = Type.Object({
  period: GroupPeriod,
  workspaces: Type.Array(GroupWorkspace),
  invites: Type.Array(GroupInvite),
  /** people across the workspaces, each once */
  member_total: Type.Integer(),
  fixed_total: Type.Integer(),
  /** fixed in the period before, for 比上个… */
  fixed_before: Type.Integer(),
  fix_seconds: Nullable(Type.Number()),
  /** how long a new invitation stays open (CC_GROUP_INVITE_DAYS) */
  invite_days: Type.Integer(),
});
export type GroupSummary = Static<typeof GroupSummary>;

/** 邀请空间加入: the workspace's name and one of its admins' address, both as the inviter knows them. */
export const GroupInviteRequest = Type.Object({
  workspace_name: Type.String({ minLength: 1, maxLength: 80 }),
  admin_email: Type.String({ format: 'email', maxLength: 254 }),
});
export type GroupInviteRequest = Static<typeof GroupInviteRequest>;

export const GroupAdmin = Type.Object({
  id: Uuid,
  user_id: Uuid,
  display_name: Type.String(),
  email: Type.String(),
  /** the workspace of the group they are a member of */
  workspace_name: Type.String(),
  status: Type.Union([Type.Literal('pending'), Type.Literal('active')]),
  /** null: made the group */
  invited_by_name: Nullable(Type.String()),
  created_at: Type.String(),
  accepted_at: Nullable(Type.String()),
});
export type GroupAdmin = Static<typeof GroupAdmin>;

export const GroupAdminList = Type.Object({ items: Type.Array(GroupAdmin) });
export type GroupAdminList = Static<typeof GroupAdminList>;

export const AddGroupAdminRequest = Type.Object({
  email: Type.String({ format: 'email', maxLength: 254 }),
});
export type AddGroupAdminRequest = Static<typeof AddGroupAdminRequest>;

export const GROUP_NAME_MAX = 60;
/** not blank: at least one character that is no space */
const GroupName = Type.String({ minLength: 1, maxLength: GROUP_NAME_MAX, pattern: '\\S' });
export const GroupNameRequest = Type.Object({ name: GroupName });
export type GroupNameRequest = Static<typeof GroupNameRequest>;

/** 改集团名称: `rev` is the one the name was read with; behind it answers `group.name_changed`. */
export const RenameGroupRequest = Type.Object({
  name: GroupName,
  rev: Type.Integer({ minimum: 0 }),
});
export type RenameGroupRequest = Static<typeof RenameGroupRequest>;

/** 所属集团, as the workspace's admin sees it: the group it is in, or the invitations waiting. */
export const GroupMembershipInvite = Type.Object({
  id: Uuid,
  organization_name: Type.String(),
  invited_by_name: Type.String(),
  /** shown with the name, so the admin can tell who really sent it */
  invited_by_email: Type.String(),
  created_at: Type.String(),
  expires_at: Type.String(),
  /** the workspaces already in that group */
  workspace_names: Type.Array(Type.String()),
});
export type GroupMembershipInvite = Static<typeof GroupMembershipInvite>;

export const GroupMembership = Type.Object({
  group: Nullable(
    Type.Object({
      id: Uuid,
      name: Type.String(),
      /** when this workspace joined (or made it) */
      joined_at: Type.String(),
      workspace_names: Type.Array(Type.String()),
      admin_names: Type.Array(Type.String()),
    }),
  ),
  invites: Type.Array(GroupMembershipInvite),
});
export type GroupMembership = Static<typeof GroupMembership>;

/** The groups the signed-in person looks after or is asked to (desktop: 集团管理后台 ↗). */
export const MyGroup = Type.Object({
  id: Uuid,
  name: Type.String(),
  status: Type.Union([Type.Literal('pending'), Type.Literal('active')]),
});
export type MyGroup = Static<typeof MyGroup>;
export const MyGroupList = Type.Object({ items: Type.Array(MyGroup) });
export type MyGroupList = Static<typeof MyGroupList>;
