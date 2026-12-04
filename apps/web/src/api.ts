// /admin's calls (docs/06 §10.1): same origin, the HttpOnly cookie rides along by itself and is never
// read here; no Bearer token ever. Writes carry the session's CSRF token.
import {
  ADMIN_CSRF_HEADER,
  type AdminHandoffPreview,
  type AdminSession,
  type Member,
  type OrgUnitRow,
  type PolicyCheck,
  type PolicyPermission,
  type PolicyProject,
  type PolicyRule,
  type PolicyRuleRequest,
  type RoleRow,
  type ScopedConfig,
  type AddDomainRequest,
  type WorkspaceDomain,
  type ScopedConfigProject,
  type ScopedConfigRequest,
  type UpdatePolicyRuleRequest,
} from '@cloudcraft/core-protocol';

export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

let csrf = '';
let locale = 'zh-CN';
/** the server writes its error messages in the language on screen (06 §9.3) */
export const setRequestLocale = (l: string) => {
  locale = l;
};

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      'accept-language': locale,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(method !== 'GET' && csrf ? { [ADMIN_CSRF_HEADER]: csrf } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  const json = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
  if (!r.ok)
    throw new AdminApiError(
      r.status,
      String(json.code ?? 'common.internal'),
      String(json.message ?? r.statusText),
      json.data as Record<string, unknown> | undefined,
    );
  return json as T;
}

const signedIn = (s: AdminSession) => {
  csrf = s.csrf_token;
  return s;
};
const items = <T>(p: Promise<{ items: T[] }>) => p.then((r) => r.items);

export const adminApi = {
  /** names the workspace; the code stays usable */
  preview: (token: string) =>
    call<AdminHandoffPreview>('POST', '/v1/auth/admin-handoff/preview', { token }),
  /** uses the code; the cookie is set by the answer */
  exchange: (token: string) =>
    call<AdminSession>('POST', '/v1/auth/admin-handoff/exchange', { token }).then(signedIn),
  session: () => call<AdminSession>('GET', '/admin/api/session').then(signedIn),
  logout: () => call<unknown>('POST', '/admin/api/logout'),
  orgUnits: () => items(call<{ items: OrgUnitRow[] }>('GET', '/admin/api/org-units')),
  members: () => items(call<{ items: Member[] }>('GET', '/admin/api/members')),
  roles: () => items(call<{ items: RoleRow[] }>('GET', '/admin/api/roles')),
  // 角色策略
  policies: () => items(call<{ items: PolicyRule[] }>('GET', '/admin/api/policies')),
  policyPermissions: () =>
    items(call<{ items: PolicyPermission[] }>('GET', '/admin/api/policy-permissions')),
  projects: () => items(call<{ items: PolicyProject[] }>('GET', '/admin/api/projects')),
  createPolicy: (r: PolicyRuleRequest) => call<PolicyRule>('POST', '/admin/api/policies', r),
  updatePolicy: (id: string, r: UpdatePolicyRuleRequest) =>
    call<PolicyRule>('PUT', `/admin/api/policies/${id}`, r),
  removePolicy: (id: string, rev: number) =>
    call<unknown>('DELETE', `/admin/api/policies/${id}?rev=${rev}`),
  checkPolicy: (userId: string, projectId: string | null) =>
    items(
      call<{ items: PolicyCheck[] }>(
        'GET',
        `/admin/api/policy-check?user_id=${userId}${projectId ? `&project_id=${projectId}` : ''}`,
      ),
    ),
  // 配置下发与锁定
  configs: () => items(call<{ items: ScopedConfig[] }>('GET', '/admin/api/configs')),
  configProjects: (key: string) =>
    items(
      call<{ items: ScopedConfigProject[] }>(
        'GET',
        `/admin/api/configs/${encodeURIComponent(key)}/projects`,
      ),
    ),
  updateConfig: (key: string, r: ScopedConfigRequest) =>
    call<ScopedConfig>('PUT', `/admin/api/configs/${encodeURIComponent(key)}`, r),
  // 域名验证
  domains: () => items(call<{ items: WorkspaceDomain[] }>('GET', '/admin/api/domains')),
  addDomain: (r: AddDomainRequest) => call<WorkspaceDomain>('POST', '/admin/api/domains', r),
  verifyDomain: (id: string) => call<WorkspaceDomain>('POST', `/admin/api/domains/${id}/verify`),
  removeDomain: (id: string, rev: number) =>
    call<unknown>('DELETE', `/admin/api/domains/${id}?rev=${rev}`),
  /** /admin's own change stream (ws_tickets channel 'admin'), with a ticket good for 15 seconds */
  async streamUrl(): Promise<string> {
    const { ticket } = await call<{ ticket: string }>('POST', '/admin/api/ws-ticket');
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${scheme}://${location.host}/admin/api/ws?ticket=${encodeURIComponent(ticket)}`;
  },
};
