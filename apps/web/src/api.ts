// /admin's calls (docs/06 §10.1): same origin, the HttpOnly cookie rides along by itself and is never
// read here; no Bearer token ever. Writes carry the session's CSRF token.
import {
  ADMIN_CSRF_HEADER,
  type AdminHandoffPreview,
  type AdminSession,
  type ConfirmHolderRequest,
  type DisableEncryptionRequest,
  type EnableEncryptionRequest,
  type EncryptionStatus,
  type GrantRunnerRequest,
  type HolderKeyRequest,
  type MyHolderKey,
  type RotateWorkspaceKeyRequest,
  type SealedSecretList,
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
  type AuditExportRequest,
  type AuditPage,
  type AuditTypeCount,
  type WorkspaceDomain,
  type ApprovedAll,
  type DomainJoinList,
  type DomainList,
  type UpdateDomainJoinRequest,
  type ScopedConfigProject,
  type ScopedConfigRequest,
  type UpdatePolicyRuleRequest,
  type GroupAdmin,
  type GroupAdminList,
  type GroupInviteRequest,
  type GroupMembership,
  type GroupPeriod,
  type GroupSummary,
  type RenameGroupRequest,
  type AddSsoProviderRequest,
  type SsoConnection,
  type SsoProvider,
  type SsoProviderList,
  type SsoTestResult,
  type SsoTestStart,
  type UpdateSsoProviderRequest,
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
  exchange: (token: string, accept = false) =>
    call<AdminSession>('POST', '/v1/auth/admin-handoff/exchange', { token, accept }).then(signedIn),
  /** 暂不接受 being a group admin, from the confirmation page (M3q); the code is spent */
  declineHandoff: (token: string) =>
    call<unknown>('POST', '/v1/auth/admin-handoff/decline', { token }),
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
  // 数据加密
  encryption: () => call<EncryptionStatus>('GET', '/admin/api/encryption'),
  enableEncryption: (r: EnableEncryptionRequest) =>
    call<EncryptionStatus>('POST', '/admin/api/encryption/enable', r),
  disableEncryption: (r: DisableEncryptionRequest) =>
    call<EncryptionStatus>('POST', '/admin/api/encryption/disable', r),
  sealedSecrets: () => call<SealedSecretList>('GET', '/admin/api/encryption/secrets'),
  rotateWorkspaceKey: (r: RotateWorkspaceKeyRequest) =>
    call<EncryptionStatus>('POST', '/admin/api/encryption/rotate', r),
  inviteHolder: (userId: string) =>
    call<EncryptionStatus>('POST', '/admin/api/encryption/holders', { user_id: userId }),
  removeHolder: (userId: string) =>
    call<EncryptionStatus>('DELETE', `/admin/api/encryption/holders/${userId}`),
  remindHolder: (userId: string) =>
    call<EncryptionStatus>('POST', `/admin/api/encryption/holders/${userId}/remind`),
  confirmHolder: (userId: string, r: ConfirmHolderRequest) =>
    call<EncryptionStatus>('POST', `/admin/api/encryption/holders/${userId}/confirm`, r),
  myHolderKey: () => call<MyHolderKey>('GET', '/admin/api/encryption/me'),
  setHolderKey: (r: HolderKeyRequest) =>
    call<EncryptionStatus>('PUT', '/admin/api/encryption/me', r),
  markMyDevice: (lost: boolean) =>
    call<EncryptionStatus>('POST', '/admin/api/encryption/me/device', { lost }),
  grantRunner: (runnerId: string, r: GrantRunnerRequest) =>
    call<EncryptionStatus>('POST', `/admin/api/encryption/runners/${runnerId}/grant`, r),
  rejectRunner: (runnerId: string) =>
    call<EncryptionStatus>('POST', `/admin/api/encryption/runners/${runnerId}/reject`),
  // 域名验证
  ssoProviders: () => call<SsoProviderList>('GET', '/admin/api/sso'),
  addSso: (r: AddSsoProviderRequest) => call<SsoProvider>('POST', '/admin/api/sso', r),
  updateSso: (id: string, r: UpdateSsoProviderRequest) =>
    call<SsoProvider>('PATCH', `/admin/api/sso/${id}`, r),
  removeSso: (id: string, rev: number) =>
    call<unknown>('DELETE', `/admin/api/sso/${id}?rev=${rev}`),
  testSso: (id: string, draft: SsoConnection) =>
    call<SsoTestStart>('POST', `/admin/api/sso/${id}/test`, draft),
  ssoTestResult: (testId: string) => call<SsoTestResult>('GET', `/admin/api/sso/tests/${testId}`),
  domains: () => call<DomainList>('GET', '/admin/api/domains'),
  addDomain: (r: AddDomainRequest) => call<WorkspaceDomain>('POST', '/admin/api/domains', r),
  verifyDomain: (id: string) => call<WorkspaceDomain>('POST', `/admin/api/domains/${id}/verify`),
  removeDomain: (id: string, rev: number) =>
    call<unknown>('DELETE', `/admin/api/domains/${id}?rev=${rev}`),
  // 同域同事自动加入
  updateDomain: (id: string, r: UpdateDomainJoinRequest) =>
    call<WorkspaceDomain>('PATCH', `/admin/api/domains/${id}`, r),
  domainJoins: (id: string, status: 'joined' | 'pending', cursor?: string) =>
    call<DomainJoinList>(
      'GET',
      `/admin/api/domains/${id}/joins?${new URLSearchParams(cursor ? { status, cursor } : { status }).toString()}`,
    ),
  decideJoin: (joinId: string, approve: boolean) =>
    call<unknown>('POST', `/admin/api/domain-joins/${joinId}/${approve ? 'approve' : 'reject'}`),
  approveAllJoins: (id: string) =>
    call<ApprovedAll>('POST', `/admin/api/domains/${id}/joins/approve-all`),
  // 安全审计
  auditTypes: (from: string, to: string) =>
    items(
      call<{ items: AuditTypeCount[] }>(
        'GET',
        `/admin/api/audit/types?${new URLSearchParams({ from, to }).toString()}`,
      ),
    ),
  audit: (q: { from: string; to: string; types: string[]; cursor?: string }) => {
    const qs = new URLSearchParams({ from: q.from, to: q.to });
    if (q.types.length) qs.set('types', q.types.join(','));
    if (q.cursor) qs.set('cursor', q.cursor);
    return call<AuditPage>('GET', `/admin/api/audit?${qs.toString()}`);
  },
  /** asks for the file and hands it to the browser's download; resolves to its row count */
  async exportAudit(r: AuditExportRequest): Promise<number> {
    const res = await fetch('/admin/api/audit/export', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'accept-language': locale,
        'content-type': 'application/json',
        [ADMIN_CSRF_HEADER]: csrf,
      },
      body: JSON.stringify(r),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      throw new AdminApiError(
        res.status,
        String(json.code ?? 'common.internal'),
        String(json.message ?? res.statusText),
        json.data as Record<string, unknown> | undefined,
      );
    }
    const name =
      /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ??
      `security-audit.${r.format}`;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return Number(res.headers.get('x-audit-count') ?? 0);
  },
  // 集团管理后台 (M3q)
  renameGroup: (r: RenameGroupRequest) => call<unknown>('PATCH', '/admin/api/group', r),
  groupSummary: (period: GroupPeriod) =>
    call<GroupSummary>('GET', `/admin/api/group/summary?period=${period}`),
  inviteWorkspace: (r: GroupInviteRequest) => call<unknown>('POST', '/admin/api/group/invites', r),
  resendInvite: (id: string) => call<unknown>('POST', `/admin/api/group/invites/${id}/resend`),
  withdrawInvite: (id: string) => call<unknown>('DELETE', `/admin/api/group/invites/${id}`),
  groupAdmins: (): Promise<GroupAdmin[]> =>
    items(call<GroupAdminList>('GET', '/admin/api/group/admins')),
  addGroupAdmin: (email: string) =>
    items(call<GroupAdminList>('POST', '/admin/api/group/admins', { email })),
  removeGroupAdmin: (id: string) =>
    items(call<GroupAdminList>('DELETE', `/admin/api/group/admins/${id}`)),
  // 所属集团
  membership: () => call<GroupMembership>('GET', '/admin/api/group-membership'),
  createGroup: (name: string) => call<unknown>('POST', '/admin/api/group-membership', { name }),
  decideGroupInvite: (id: string, accept: boolean) =>
    call<unknown>(
      'POST',
      `/admin/api/group-membership/invites/${id}/${accept ? 'accept' : 'reject'}`,
    ),
  leaveGroup: () => call<unknown>('POST', '/admin/api/group-membership/leave'),
  /** /admin's own change stream (ws_tickets channel 'admin'), with a ticket good for 15 seconds */
  async streamUrl(): Promise<string> {
    const { ticket } = await call<{ ticket: string }>('POST', '/admin/api/ws-ticket');
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${scheme}://${location.host}/admin/api/ws?ticket=${encodeURIComponent(ticket)}`;
  },
};
