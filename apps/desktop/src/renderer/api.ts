// Talks to cc-app (docs/06 §1.3, §10.1): Bearer access token, refreshed once on 401 with the stored
// refresh token. The tokens are kept through HostPlatformAdapter.secureStorage: in the desktop client
// encrypted with the system keychain, in a plain browser localStorage ("remember me") or
// sessionStorage. Nothing is asked of the server before sessionReady.
import {
  ACTION_KEY_HEADER,
  ANSWERED_CODES,
  grants,
  OVER_REV_HEADER,
} from '@cloudcraft/core-protocol';
import { askClash, clashOf } from '@cloudcraft/workbench-ui';
import type {
  CliLoginCode,
  CliLoginRequest,
  AccessKeyList,
  CreatedAccessKey,
  ActionList,
  CardPressResult,
  DidList,
  AiTaskDetail,
  LogCheck,
  LogLookupEntries,
  LogLookupList,
  LogSourceList,
  ReleaseRunnerKeyList,
  DomainJoin,
  RegisterResult,
  PluginMarket,
  PluginMarketList,
  Bootstrap,
  ResetLink,
  ResetLinkPreview,
  CapabilityList,
  CheckYamlResult,
  CustomPlugin,
  ProbeMcpResult,
  ChangePasswordRequest,
  CollectStatus,
  ConnectorRow,
  IdentityIssueRow,
  IdentityRow,
  RecentIntake,
  RemoteProject,
  ResolveIdentityIssueRequest,
  TriggerPreview,
  TriggerRow,
  EnvAccountRow,
  HealthCheckResponse,
  RemoteBranch,
  DeliveryView,
  ReleaseList,
  MergeReviewRequest,
  PersonalAccountRow,
  ApprovalRequest,
  RetestRequest,
  StartTestReleaseRequest,
  EnvironmentRow,
  FlowStatus,
  Me,
  UpdatePreferencesRequest,
  PluginInfo,
  ModuleExecutorList,
  ModuleWaits,
  LinkOptions,
  LinkSuggestions,
  PluginLinks,
  ModuleList,
  ModuleListQuery,
  ModuleRow,
  RecommendedModuleList,
  ProjectSkillList,
  ProjectFixerList,
  ProjectReadiness,
  ProjectRow,
  ProjectNoOwnerPolicyView,
  SaveProjectNoOwnerPolicyRequest,
  TeamAgentStats,
  TeamAgentView,
  TicketListQuery,
  TicketTriageView,
  OtpRequest,
  ReleaseConfigRequest,
  ReleaseSettingsView,
  EvidenceRetentionPreview,
  EvidenceRetentionView,
  RemoteRepo,
  RepoRow,
  MySessions,
  ResetPasswordRequest,
  ReopenRoundRequest,
  ReviewRequest,
  RoundRecord,
  SearchResult,
  SelfDeliveryRequest,
  SetReviewMark,
  RetryRoundRequest,
  SourceRecallRequest,
  MarkFindingRequest,
  TakeoverInfo,
  TicketDetail,
  TicketSummary,
  TokenPair,
  VerifyResult,
  WorkflowTemplateView,
  WorkflowVersionDetail,
  WorkflowVersionList,
  DeleteResult,
  OpLogList,
  OpsMetrics,
  RestorePreview,
  RestoreResult,
  CreatedInvitation,
  Member,
  MemberHandover,
  OrgUnitRow,
  RoleRow,
  WorkspaceDetail,
  SourceFieldList,
  RepoGroupList,
  SaveAiAccessResponse,
  SaveTicketFieldsResponse,
  TicketFieldFilters,
  AdminHandoff,
  MyGroupList,
  NotificationList,
  McpToolResult,
  PluginAppResource,
  PluginSettingsView,
  PluginViewList,
  RenderViewResult,
  NotifySettingsView,
  InvitationPreview,
  AiSettingsView,
  AiBlockedItem,
  AiEgressEventList,
  AiEgressView,
  AiBlockedList,
  AiSessionLine,
  AiUsageView,
  AiGuardView,
  AiTryResult,
  AiVisionResult,
  EngineRouteList,
  EngineScoreCompare,
  MyCapabilities,
  PersonalAccountCheck,
  RevokeRunnerResult,
  RunnerEnrollment,
  RunnerConnectCheck,
  RunnerConnectInfo,
  CreateThisComputerRequest,
  RunnerStep,
  RunnerSummary,
  SkillDetail,
  SkillLinkFile,
  SkillList,
  AiRoleList,
  SkillStageList,
  SkillStageView,
  CodeService,
  CodeSourceCheck,
  SetCodeSourceRequest,
  SsoClient,
  SsoSignIn,
  SsoStart,
  AiApprovalOutcome,
  AiConstraint,
  AiConstraintList,
  AiFeedItem,
  AiFeedList,
  AiFeedQuery,
  AiOfferList,
  AiProactiveConfig,
  AnsweredAiOffer,
  SharedMemories,
  AiReceipt,
  AiRoutine,
  AiRoutineDetail,
  AiRoutineResultList,
  AiMemory,
  ChangedTicketProject,
  CreatedLesson,
  LessonRow,
  RememberedList,
  AiRoutineList,
  AiSessionDetail,
  AiSessionGuard,
  AiSessionList,
  AiSessionSummary,
  ComputerDeviceCode,
  ComputerList,
  ComputerView,
  RunAiProactiveResponse,
  UpdateAiProactiveConfigRequest,
  CreateRequest,
  RequestList,
  RequestStats,
  RequestView,
  TicketAttachment,
} from '@cloudcraft/core-protocol';
import type {
  AiCalls,
  DidCalls,
  IntakeCalls,
  InviteCalls,
  NotifyCalls,
  OnboardingCalls,
  OrgCalls,
  PlatformCalls,
  MarketCalls,
  OwnPluginCalls,
  PluginCalls,
  SettingsCalls,
  SkillCalls,
  TriageCalls,
} from '@cloudcraft/workbench-ui';
import { host } from './host.ts';
import {
  sealedCredential,
  sealedDeployEnv,
  sealedEnvSecret,
  sealedPersonal,
  sealedSettings,
} from './sealing.ts';

const KEY = 'cc.session';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

interface Stored {
  access: string;
  refresh: string;
  remember: boolean;
}

const store = host.secureStorage;

async function load(): Promise<Stored | null> {
  if (!store.available) return null;
  try {
    const raw = await store.get(KEY);
    return raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    return null;
  }
}

let signedOut: () => void = () => {};
/** called when the session ends: signed out here, or the server no longer takes it */
export const onSignedOut = (fn: () => void) => void (signedOut = fn);

function save(s: Stored | null) {
  if (!s) signedOut();
  if (!store.available) return;
  // storage refused (no keychain, blocked): the session lasts as long as this page
  void (s ? store.set(KEY, JSON.stringify(s), { persist: s.remember }) : store.remove(KEY)).catch(
    () => {},
  );
}

let session: Stored | null = null;
/** the stored session is read once at start; the page renders after it */
export const sessionReady: Promise<void> = load().then((s) => {
  session = s;
});

async function raw(
  method: string,
  path: string,
  body?: unknown,
  auth = true,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(path, {
    method,
    headers: {
      'accept-language': requestLocale,
      ...headers,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(auth && session ? { authorization: `Bearer ${session.access}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

// the server writes its error messages in the language on screen (06 §9.3)
let requestLocale = 'zh-CN';
let words: (key: string) => string = (key) => key;
export const setRequestLocale = (l: string, messages: Record<string, string>) => {
  requestLocale = l;
  words = (key) => messages[key] ?? key;
};

// one refresh at a time: the token works once, and calls that expired together share its result
let refreshing: Promise<boolean> | null = null;
// while the password changes, the server ends this session before its new tokens arrive: calls it
// refuses meanwhile wait for them instead of refreshing with the ended one
let changing: Promise<unknown> | null = null;
async function refresh(): Promise<boolean> {
  if (changing) {
    const before = session;
    await changing;
    if (session !== before) return !!session;
  }
  return (refreshing ??= doRefresh().finally(() => (refreshing = null)));
}

async function doRefresh(): Promise<boolean> {
  if (!session) return false;
  const r = await raw('POST', '/v1/auth/refresh', { refresh_token: session.refresh }, false);
  if (!r.ok) {
    save((session = null));
    return false;
  }
  const t = (await r.json()) as TokenPair;
  save(
    (session = { access: t.access_token, refresh: t.refresh_token, remember: session.remember }),
  );
  return true;
}

function failure(r: { status: number; statusText: string }, text: string): ApiError {
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return new ApiError(
    r.status,
    String(json.code ?? 'common.internal'),
    String(json.message ?? r.statusText),
    (json.data as Record<string, unknown> | undefined) ?? undefined,
  );
}

interface Answer {
  ok: boolean;
  status: number;
  statusText: string;
  text: string;
}
/**
 * Parts of a page that appear together and read the same thing make one request, each parsing the
 * answer for itself. Only within one tick: a read made later must see what happened in between.
 */
const asking = new Map<string, Promise<Answer>>();
function together(path: string, ask: () => Promise<Answer>): Promise<Answer> {
  const there = asking.get(path);
  if (there) return there;
  if (!asking.size) queueMicrotask(() => asking.clear());
  const mine = ask();
  asking.set(path, mine);
  return mine;
}

/**
 * 改东西的都带一个编号（docs/10 §13.2）：没收到回答、服务出错的，再点还是同一个，服务器认得出来，不会做两遍；有了明确
 * 的回答就换新的
 */
const unanswered = new Map<string, string>();

export async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  given?: Record<string, string>,
): Promise<T> {
  if (method === 'GET' || given?.['idempotency-key']) return asked<T>(method, path, body, given);
  const same = JSON.stringify([method, path, body]);
  const key = unanswered.get(same) ?? crypto.randomUUID();
  unanswered.set(same, key);
  const headers = { ...given, 'idempotency-key': key };
  try {
    const r = await asked<T>(method, path, body, headers);
    unanswered.delete(same);
    return r;
  } catch (e) {
    if (!(e instanceof ApiError) || (e.status >= 500 && !ANSWERED_CODES.includes(e.code))) throw e;
    unanswered.delete(same);
    // 别人刚改过同一处：看两边再选
    const clash = clashOf(e.code, e.data);
    if (!clash) throw e;
    if (!(await askClash(clash))) throw new ApiError(409, 'common.kept_now', words('clash.kept'));
    return call<T>(method, path, body, { ...given, [OVER_REV_HEADER]: String(clash.rev) });
  }
}

async function asked<T>(
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  const ask = async () => {
    let r = await raw(method, path, body, true, headers);
    if (r.status === 401 && session && (await refresh()))
      r = await raw(method, path, body, true, headers);
    return { ok: r.ok, status: r.status, statusText: r.statusText, text: await r.text() };
  };
  const r = await (method === 'GET' && !headers ? together(path, ask) : ask());
  const json = r.text ? (JSON.parse(r.text) as Record<string, unknown>) : {};
  if (!r.ok) throw failure(r, r.text);
  return json as T;
}

/** 做过的事：看清单、撤回（docs/10 §6.8） */
const didCalls = (ws: string): DidCalls => ({
  didList: (of) =>
    call<DidList>('GET', `/v1/workspaces/${ws}/action-runs?${new URLSearchParams(of)}`),
  undoRuns: (runs) => call<DidList>('POST', `/v1/workspaces/${ws}/action-runs/undo`, { runs }),
});

/** 这次操作的编号；没有就由服务端自己起 */
const withKey = (key?: string) => (key ? { [ACTION_KEY_HEADER]: key } : undefined);

/** The change stream of a workspace (06 §3.7), opened with a one-time ticket good for 15 seconds. */
export async function streamUrl(workspaceId: string): Promise<string> {
  const { ticket } = await call<{ ticket: string }>('POST', '/v1/ws-ticket', {
    workspace_id: workspaceId,
  });
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}/v1/ws?ticket=${encodeURIComponent(ticket)}`;
}

/** what this instance offers (06 §10.1); read once before signing in */
let boot: Bootstrap | null = null;
const signedIn = (t: TokenPair, remember = true) =>
  save((session = { access: t.access_token, refresh: t.refresh_token, remember }));

export const api = {
  /** 命令行登录（10 §9.5）：同意以后拿短码交给那台电脑 */
  cliLogin: (ws: string, body: CliLoginRequest) =>
    call<CliLoginCode>('POST', `/v1/workspaces/${ws}/access-keys/cli-login`, body),
  /** 企业管理后台 ↗: a 60-second one-time code for `/admin/#token=…` (06 §10.1) */
  adminHandoff: (ws: string) => call<AdminHandoff>('POST', `/v1/workspaces/${ws}/admin-handoff`),
  /** 集团管理后台 ↗ (M3q): the groups the person looks after or is asked to, and a code for one */
  myGroups: () => call<MyGroupList>('GET', '/v1/me/groups').then((r) => r.items),
  groupHandoff: (org: string) => call<AdminHandoff>('POST', `/v1/groups/${org}/admin-handoff`),
  /** 「使用这台电脑」 (M3j): a one-time token for one of this computer's personal executors */
  thisComputer: (ws: string, b: CreateThisComputerRequest) =>
    call<RunnerEnrollment>('POST', `/v1/workspaces/${ws}/runners/this-computer`, b),
  /** 「我的账号」 language and skin, kept on the account */
  setPreferences: (b: UpdatePreferencesRequest) => call<Me>('PATCH', '/v1/me/preferences', b),
  hasSession: () => !!session,
  async bootstrap(): Promise<Bootstrap> {
    boot ??= await call<Bootstrap>('GET', '/v1/bootstrap');
    return boot;
  },
  async setInitialPassword(change_token: string, password: string) {
    signedIn(
      await call<TokenPair>('POST', '/v1/auth/initial-password', { change_token, password }),
    );
  },
  resetLinkPreview: (token: string) =>
    call<ResetLinkPreview>('GET', `/v1/auth/reset-link?token=${encodeURIComponent(token)}`),
  async applyResetLink(token: string, password: string) {
    signedIn(await call<TokenPair>('POST', '/v1/auth/reset-link', { token, password }));
  },
  async login(email: string, password: string, remember: boolean) {
    const t = await call<TokenPair>('POST', '/v1/auth/login', { email, password });
    save((session = { access: t.access_token, refresh: t.refresh_token, remember }));
  },
  /** 用单点登录 (M3p): the company's sign-in page for the address */
  ssoStart: (email: string, client: SsoClient, code_challenge: string) =>
    call<SsoStart>('POST', '/v1/auth/sso/start', { email, client, code_challenge }),
  /** the code back from the browser and the verifier kept here: signed in */
  async ssoExchange(code: string, code_verifier: string) {
    const r = await call<SsoSignIn>('POST', '/v1/auth/sso/exchange', { code, code_verifier });
    signedIn(r.tokens);
    return r;
  },
  requestCode: (email: string, purpose: OtpRequest['purpose']) =>
    call<unknown>('POST', '/v1/auth/otp', { email, purpose }).then(() => undefined),
  async resetPassword(v: ResetPasswordRequest) {
    const t = await call<TokenPair>('POST', '/v1/auth/password-reset', v);
    save((session = { access: t.access_token, refresh: t.refresh_token, remember: true }));
  },
  async register(v: {
    email: string;
    code: string;
    displayName: string;
    password: string;
    workspaceName: string;
    invitation?: string;
  }) {
    const r = await call<RegisterResult>('POST', '/v1/auth/register', {
      email: v.email,
      ...(v.code ? { code: v.code } : {}),
      password: v.password,
      display_name: v.displayName,
      ...(v.workspaceName.trim() ? { workspace_name: v.workspaceName.trim() } : {}),
      ...(v.invitation ? { invitation: v.invitation } : {}),
    });
    save(
      (session = {
        access: r.tokens.access_token,
        refresh: r.tokens.refresh_token,
        remember: true,
      }),
    );
    return r;
  },
  me: () => call<Me>('GET', '/v1/me'),
  // 同域同事自动加入: withdraw the request waiting for an admin
  withdrawDomainJoin: () => call<DomainJoin>('DELETE', '/v1/me/domain-join'),
  otherSessions: () => call<MySessions>('GET', '/v1/me/sessions').then((r) => r.others),
  async changePassword(body: ChangePasswordRequest, key?: string) {
    // a token about to expire is renewed first: no refresh may overlap the change
    await call('GET', '/v1/me');
    await refreshing;
    const run = async () => {
      const r = await raw('POST', '/v1/me/password', body, true, withKey(key));
      if (!r.ok) return failure(r, await r.text());
      const t = (await r.json()) as TokenPair;
      save(
        (session = {
          access: t.access_token,
          refresh: t.refresh_token,
          remember: session?.remember ?? true,
        }),
      );
      return null;
    };
    const done = run().finally(() => (changing = null));
    changing = done.catch(() => {});
    const failed = await done;
    if (failed) throw failed;
  },
  async logout() {
    if (session)
      await raw('POST', '/v1/auth/logout', { refresh_token: session.refresh }, false).catch(
        () => {},
      );
    save((session = null));
  },
};

/** Looking up and accepting an invitation (06 §10.1): only the code or link token goes to the server. */
export const inviteCalls: InviteCalls = {
  preview: (invitation) =>
    call<InvitationPreview>(
      'GET',
      `/v1/invitations/preview?invitation=${encodeURIComponent(invitation)}`,
    ),
  accept: (invitation) =>
    call<{ workspace_id: string }>('POST', '/v1/invitations/accept', { invitation }),
};

interface Page<T> {
  items: T[];
  has_more: boolean;
}

/** A page of the plugin market: its search and filter hold for every plugin the caller sees. */
function modulePage(ws: string, q: ModuleListQuery): Promise<ModuleList> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') query.set(k, String(v));
  return call<ModuleList>('GET', `/v1/workspaces/${ws}/modules?${query.toString()}`);
}
/** Every installed plugin, page by page. */
async function installedModules(ws: string): Promise<ModuleRow[]> {
  const rows: ModuleRow[] = [];
  let cursor: string | undefined;
  do {
    const r = await modulePage(ws, { filter: 'installed', limit: 200, cursor });
    rows.push(...r.items);
    cursor = r.next_cursor ?? undefined;
  } while (cursor);
  return rows;
}

/** The first-run wizard's calls in one workspace (06 §10.3; all paths under /v1/workspaces/:ws). */
export function onboardingCalls(ws: string): OnboardingCalls {
  const w = `/v1/workspaces/${ws}`;
  return {
    plugins: () => call<Page<PluginInfo>>('GET', `${w}/plugins`).then((r) => r.items),
    connectors: () => call<Page<ConnectorRow>>('GET', `${w}/connectors`).then((r) => r.items),
    verify: async (v) =>
      call<VerifyResult>('POST', `${w}/connectors/verify`, {
        ...v,
        credential: await sealedCredential(ws, 'connector', v.credential),
      }),
    verifyStored: (id) => call<VerifyResult>('POST', `${w}/connectors/${id}/verify`),
    createConnector: async (v, key) =>
      call<ConnectorRow>(
        'POST',
        `${w}/connectors`,
        { ...v, credential: await sealedCredential(ws, 'connector', v.credential) },
        withKey(key),
      ),
    updateConnector: async (id, body) =>
      call<ConnectorRow>('PATCH', `${w}/connectors/${id}`, {
        ...body,
        credential: await sealedCredential(ws, 'connector', body.credential),
      }),
    deleteConnector: (id) => call<DeleteResult>('DELETE', `${w}/connectors/${id}`),
    remoteRepos: (id, q) =>
      call<Page<RemoteRepo>>(
        'GET',
        `${w}/connectors/${id}/remote-repos${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      ),
    attach: (connector_id, remote_ids) =>
      call<Page<RepoRow>>('POST', `${w}/repos/batch-attach`, { connector_id, remote_ids }).then(
        (r) => r.items,
      ),
    repos: () => call<Page<RepoRow>>('GET', `${w}/repos`).then((r) => r.items),
    updateRepo: (id, body) => call<RepoRow>('PATCH', `${w}/repos/${id}`, body),
    probeRepo: (id) => call<RepoRow>('POST', `${w}/repos/${id}/probe`),
    deleteRepo: (id) => call<DeleteResult>('DELETE', `${w}/repos/${id}`),
    operationLogs: (q) => {
      const qs = new URLSearchParams(
        Object.entries(q).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])),
      ).toString();
      return call<OpLogList>('GET', `${w}/operation-logs${qs ? `?${qs}` : ''}`);
    },
    restorePreview: (id) =>
      call<RestorePreview>('GET', `${w}/operation-logs/${id}/restore-preview`),
    restoreOperation: (id, state_digest, key) =>
      call<RestoreResult>(
        'POST',
        `${w}/operation-logs/${id}/restore`,
        { state_digest },
        { 'idempotency-key': key },
      ),
    branches: (id, q) =>
      call<Page<RemoteBranch>>(
        'GET',
        `${w}/repos/${id}/branches${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      ).then((r) => r.items),
    projects: () => call<Page<ProjectRow>>('GET', `${w}/projects`).then((r) => r.items),
    projectReadiness: (id) => call<ProjectReadiness>('GET', `${w}/projects/${id}/readiness`),
    deleteProject: (id, rev, reason) =>
      call<DeleteResult>(
        'DELETE',
        `${w}/projects/${id}?rev=${rev}${reason ? `&reason=${encodeURIComponent(reason)}` : ''}`,
      ),
    environments: (id) =>
      call<Page<EnvironmentRow>>('GET', `${w}/projects/${id}/environments`).then((r) => r.items),
    createEnvironment: (id, v) =>
      call<EnvironmentRow>('POST', `${w}/projects/${id}/environments`, v),
    envAccounts: (id) =>
      call<Page<EnvAccountRow>>('GET', `${w}/projects/${id}/env-accounts`).then((r) => r.items),
    createEnvAccount: async (id, env, body, key) =>
      call(
        'POST',
        `${w}/projects/${id}/environments/${env}/accounts`,
        await sealedEnvSecret(ws, body),
        withKey(key),
      ),
    tryEnvAccount: async (id, env, body) =>
      call(
        'POST',
        `${w}/projects/${id}/environments/${env}/accounts/try`,
        await sealedEnvSecret(ws, body),
      ),
    updateEnvAccount: async (id, account, body, key) =>
      call(
        'PATCH',
        `${w}/projects/${id}/env-accounts/${account}`,
        await sealedEnvSecret(ws, body),
        withKey(key),
      ),
    deleteEnvAccount: (id, account) =>
      call<unknown>('DELETE', `${w}/projects/${id}/env-accounts/${account}`),
    healthCheck: () => call<HealthCheckResponse>('POST', `${w}/onboarding/health-check`),
    trialBuild: (id) => call<{ flow_id: string }>('POST', `${w}/projects/${id}/trial-build`),
    flow: (id) => call<FlowStatus>('GET', `${w}/flows/${id}`),
    triggers: (id) =>
      call<Page<TriggerRow>>('GET', `${w}/connectors/${id}/triggers`).then((r) => r.items),
    saveTrigger: (id, body) => call<TriggerRow>('PUT', `${w}/connectors/${id}/triggers`, body),
    deleteTrigger: (id) => call<unknown>('DELETE', `${w}/triggers/${id}`),
    previewTrigger: (id, body) =>
      call<TriggerPreview>('POST', `${w}/connectors/${id}/triggers/preview`, body),
    sourceFields: (id) => call<SourceFieldList>('GET', `${w}/connectors/${id}/source-fields`),
    saveTicketFields: (id, body) =>
      call<SaveTicketFieldsResponse>('PUT', `${w}/connectors/${id}/ticket-fields`, body),
    repoGroups: (id) => call<RepoGroupList>('GET', `${w}/connectors/${id}/repo-groups`),
    saveAiAccess: (id, body) =>
      call<SaveAiAccessResponse>('PUT', `${w}/connectors/${id}/ai-access`, body),
    mayManageConnectors: () =>
      call<WorkspaceDetail>('GET', w).then((d) =>
        grants(new Set(d.permissions), 'core:connectors:manage'),
      ),
    remoteProjects: (id) =>
      call<Page<RemoteProject>>('GET', `${w}/connectors/${id}/remote-projects`).then(
        (r) => r.items,
      ),
    modules: () => installedModules(ws),
    recommendations: () =>
      call<RecommendedModuleList>('GET', `${w}/module-recommendations`).then((r) => r.items),
    installModule: (id, host_scopes) =>
      call<ModuleRow>('POST', `${w}/modules/${encodeURIComponent(id)}/install`, { host_scopes }),
    uninstallModule: (id, rev) =>
      call<unknown>(
        'DELETE',
        `${w}/modules/${encodeURIComponent(id)}${rev === null ? '' : `?rev=${rev}`}`,
      ),
  };
}

/** 说一句就行 (06 §16.20.1): what was said or collected, before its ticket is made. */
/** 顶栏搜索 (06 §18) */
export const searchCall = (ws: string) => (q: string) =>
  call<SearchResult>('GET', `/v1/workspaces/${ws}/search?q=${encodeURIComponent(q)}`);

export function requestCalls(ws: string) {
  const w = `/v1/workspaces/${ws}`;
  return {
    create: (body: CreateRequest) => call<RequestView>('POST', `${w}/requests`, body),
    /** a screenshot or recording, kept until the report it goes with is sent */
    upload: (id: string, file: File, onProgress: (share: number) => void) =>
      sendFile<TicketAttachment>(
        `${w}/request-files?file_id=${id}&name=${encodeURIComponent(file.name.slice(0, 200))}`,
        file,
        onProgress,
      ),
    /** every report with no ticket yet, or whose author sees none: being looked for, or asked about */
    open: async () => {
      const all: RequestView[] = [];
      for (let cursor: string | null = ''; cursor !== null;) {
        const page: RequestList = await call<RequestList>(
          'GET',
          `${w}/requests?status=asking&status=waiting&status=finding&limit=100${cursor ? `&cursor=${cursor}` : ''}`,
        );
        all.push(...page.items);
        cursor = page.has_more ? page.next_cursor : null;
      }
      return all;
    },
    get: (id: string) => call<RequestView>('GET', `${w}/requests/${id}`),
    reportsOf: (ticketId: string) =>
      call<RequestList>('GET', `${w}/requests?ticket_id=${ticketId}&limit=100`).then((x) =>
        x.items.toReversed(),
      ),
    split: (r: RequestView) =>
      call<RequestView>('POST', `${w}/requests/${r.id}/split`, { rev: r.rev }),
    answer: (r: RequestView, to: { place?: string; text?: string }) =>
      call<RequestView>('POST', `${w}/requests/${r.id}/answer`, { ...to, rev: r.rev }),
    notHere: (r: RequestView, to: { place?: string; text?: string }) =>
      call<RequestView>('POST', `${w}/requests/${r.id}/not-here`, { ...to, rev: r.rev }),
    attachRepo: (r: RequestView, accept: boolean) =>
      call<RequestView>('POST', `${w}/requests/${r.id}/attach-repo`, { accept, rev: r.rev }),
    restart: (r: RequestView) =>
      call<RequestView>('POST', `${w}/requests/${r.id}/restart`, { rev: r.rev }),
    handOver: (r: RequestView) =>
      call<RequestView>('POST', `${w}/requests/${r.id}/hand-over`, { rev: r.rev }),
    forget: async (r: RequestView) => {
      const l = r.remembered!;
      await call<unknown>('DELETE', `${w}/lessons/${l.id}?rev=${l.rev}`);
      return call<RequestView>('GET', `${w}/requests/${r.id}`);
    },
    drop: (r: RequestView) => call<unknown>('DELETE', `${w}/requests/${r.id}?rev=${r.rev}`),
  };
}

/** 设置 → 来源采集 / 成员与身份 and a ticket's missing fixer (06 §4.4–§4.5). */
export function intakeCalls(ws: string): IntakeCalls {
  const w = `/v1/workspaces/${ws}`;
  const requests = requestCalls(ws);
  return {
    sources: () =>
      call<{ items: CollectStatus[] }>('GET', `${w}/intake/sources`).then((r) => r.items),
    recent: () => call<Page<RecentIntake>>('GET', `${w}/intake/recent`).then((r) => r.items),
    waiting: requests.open,
    answer: (r, place) => requests.answer(r, { place }),
    drop: requests.drop,
    collect: (id) => call<unknown>('POST', `${w}/connectors/${id}/collect`),
    identities: () => call<Page<IdentityRow>>('GET', `${w}/identities`).then((r) => r.items),
    unbind: (id) => call<unknown>('DELETE', `${w}/identities/${id}`),
    issues: () => call<Page<IdentityIssueRow>>('GET', `${w}/identity-issues`).then((r) => r.items),
    resolveIssue: (id, body: ResolveIdentityIssueRequest) =>
      call<unknown>('POST', `${w}/identity-issues/${id}/resolve`, body),
    /** active members only (pickers) */
    people: () =>
      call<
        Page<{
          user_id: string;
          display_name: string;
          email: string;
          roles: string[];
          status: string;
        }>
      >('GET', `${w}/members`).then((r) =>
        r.items
          .filter((m) => m.status === 'active')
          .map((m) => ({
            id: m.user_id,
            name: m.display_name,
            email: m.email,
            roles: m.roles,
          })),
      ),
  };
}

/** The workbench's ticket calls in one workspace (06 §2.5; 05 steps 3–4). */
/** 设置 → 成员与身份: members, departments, roles, invitations, deactivation (06 §2.3). */
export function orgCalls(ws: string): OrgCalls {
  const w = `/v1/workspaces/${ws}`;
  return {
    workspace: () => call<WorkspaceDetail>('GET', w),
    members: () => call<Page<Member>>('GET', `${w}/members`).then((r) => r.items),
    roles: () => call<Page<RoleRow>>('GET', `${w}/roles`).then((r) => r.items),
    createRole: (body) => call<RoleRow>('POST', `${w}/roles`, body),
    updateRole: (id, body) => call<RoleRow>('PATCH', `${w}/roles/${id}`, body),
    orgUnits: () => call<Page<OrgUnitRow>>('GET', `${w}/org-units`).then((r) => r.items),
    createOrgUnit: (body) => call<OrgUnitRow>('POST', `${w}/org-units`, body),
    updateOrgUnit: (id, body) => call<OrgUnitRow>('PATCH', `${w}/org-units/${id}`, body),
    setMemberRoles: (user, body) => call<unknown>('PUT', `${w}/members/${user}/roles`, body),
    setMemberOrgUnits: (user, body) => call<unknown>('PUT', `${w}/members/${user}/org-units`, body),
    invite: (body, key) => call<CreatedInvitation>('POST', `${w}/invitations`, body, withKey(key)),
    handover: (user) => call<MemberHandover>('GET', `${w}/members/${user}/handover`),
    deactivate: (user, successor_user_id) =>
      call<unknown>('POST', `${w}/members/${user}/deactivate`, { successor_user_id }),
    // the server refuses it elsewhere too; offered only where the instance mails nothing
    resetLink:
      boot?.deploy_mode === 'self_hosted' && !boot.smtp_enabled
        ? (user, key) =>
            call<ResetLink>('POST', `${w}/members/${user}/reset-link`, undefined, withKey(key))
        : undefined,
  };
}

/** The bell drawer and 设置 → 通知: the caller's own notices and settings (06 §2.8, §3.7). */
export function notifyCalls(ws: string): NotifyCalls {
  const w = `/v1/workspaces/${ws}`;
  return {
    notifications: () => call<NotificationList>('GET', `${w}/notifications`),
    markRead: (id) => call<unknown>('POST', `${w}/notifications/${id}/read`),
    markAllRead: () => call<unknown>('POST', `${w}/notifications/read-all`),
    sendTest: () => call<unknown>('POST', `${w}/notifications/test`),
    settings: () => call<NotifySettingsView>('GET', `${w}/notify-settings`),
    saveSettings: (body) => call<NotifySettingsView>('PUT', `${w}/notify-settings`, body),
  };
}

/** 设置 → 连接器 / 我的账号 / 执行器 / 全局 AI (P11b). */
export function platformCalls(ws: string): PlatformCalls {
  const w = `/v1/workspaces/${ws}`;
  return {
    runners: () => call<Page<RunnerSummary>>('GET', `${w}/runners`).then((r) => r.items),
    createRunner: (body, key) => call<RunnerEnrollment>('POST', `${w}/runners`, body, withKey(key)),
    runnerConnect: () => call<RunnerConnectInfo>('GET', `${w}/runners/connect`),
    saveRunnerConnect: (body) => call<RunnerConnectInfo>('PUT', `${w}/runners/connect`, body),
    checkRunnerConnect: (url) =>
      call<RunnerConnectCheck>('POST', `${w}/runners/connect/check`, { url }),
    renameRunner: (id, name, rev) =>
      call<RunnerSummary>('PATCH', `${w}/runners/${id}`, { name, rev }),
    updateRunnerComputers: (id, body) =>
      call<RunnerSummary>('PUT', `${w}/runners/${id}/computers`, body),
    drainRunner: (id, on) => call<unknown>('POST', `${w}/runners/${id}/drain`, { drain_mode: on }),
    revokeRunner: (id, rev) =>
      call<RevokeRunnerResult>('POST', `${w}/runners/${id}/revoke`, { rev }),
    runnerSteps: (id) =>
      call<{ items: RunnerStep[] }>('GET', `${w}/runners/${id}/steps`).then((r) => r.items),
    opsMetrics: () => call<OpsMetrics>('GET', `${w}/ops/metrics`),
    accounts: () => call<Page<PersonalAccountRow>>('GET', `${w}/me/accounts`).then((r) => r.items),
    saveAccount: async (id, credential, keyIds, key) =>
      call<unknown>(
        'PUT',
        `${w}/me/accounts/${id}`,
        { credential: await sealedPersonal(ws, id, credential, keyIds) },
        withKey(key),
      ),
    accountRunners: (id) =>
      call<ReleaseRunnerKeyList>('GET', `${w}/encryption/release-runners?connector_id=${id}`).then(
        (r) => r.items,
      ),
    verifyAccount: (id) => call<PersonalAccountCheck>('POST', `${w}/me/accounts/${id}/verify`),
    removeAccount: (id) => call<unknown>('DELETE', `${w}/me/accounts/${id}`),
    capabilities: () => call<MyCapabilities>('GET', `${w}/me/capabilities`),
    ai: () => call<AiSettingsView>('GET', `${w}/ai-settings`),
    saveAi: (body) => call<AiSettingsView>('PATCH', `${w}/ai-settings`, body),
    setGateway: (body, key) =>
      call<AiSettingsView>('PUT', `${w}/ai-settings/gateway`, body, withKey(key)),
    setAiBackup: (body, key) =>
      call<AiSettingsView>('PUT', `${w}/ai-settings/backup`, body, withKey(key)),
    tryAi: () => call<AiTryResult>('POST', `${w}/ai-settings/try`),
    setAiVision: (body) => call<AiVisionResult>('PUT', `${w}/ai-settings/vision`, body),
    engineRoutes: () => call<EngineRouteList>('GET', `${w}/engine-routes`),
    engineScore: (q) =>
      call<EngineScoreCompare>('GET', `${w}/engine-routes/score?${new URLSearchParams(q)}`),
    saveEngineRoute: (id, body) =>
      id
        ? call<EngineRouteList>('PUT', `${w}/engine-routes/${id}`, body)
        : call<EngineRouteList>('POST', `${w}/engine-routes`, body),
    deleteEngineRoute: (id, rev) =>
      call<EngineRouteList>('DELETE', `${w}/engine-routes/${id}?rev=${rev}`),
    aiUsage: () => call<AiUsageView>('GET', `${w}/ai-usage`),
    aiGuard: () => call<AiGuardView>('GET', `${w}/ai-guard`),
    saveAiGuard: (body) => call<AiGuardView>('PUT', `${w}/ai-guard`, body),
    setMyAiCapabilities: (body) => call<AiGuardView>('PUT', `${w}/ai-guard/mine`, body),
    revokeAiRule: (id) => call<AiGuardView>('DELETE', `${w}/ai-guard/rules/${id}`),
    aiBlocked: (q) =>
      call<AiBlockedList>(
        'GET',
        `${w}/ai-guard/blocked?${new URLSearchParams(q as Record<string, string>)}`,
      ),
    releaseAiBlocked: (id, strongAuth) =>
      call<AiBlockedItem>('POST', `${w}/ai-guard/blocked/${id}/release`, {
        ...(strongAuth ? { strong_auth: true } : {}),
      }),
    ...didCalls(ws),
    accessKeys: () => call<AccessKeyList>('GET', `${w}/access-keys`),
    createAccessKey: (body) => call<CreatedAccessKey>('POST', `${w}/access-keys`, body),
    endAccessKey: (id) => call('DELETE', `${w}/access-keys/${id}`),
    setMyCodeHostWrite: (body) =>
      call<AiGuardView>('PUT', `${w}/ai-guard/mine/code-host-write`, body),
    aiEgress: () => call<AiEgressView>('GET', `${w}/ai-egress`),
    saveAiEgress: (body) => call<AiEgressView>('PUT', `${w}/ai-egress`, body),
    aiEgressEvents: (q) =>
      call<AiEgressEventList>(
        'GET',
        `${w}/ai-egress/events?${new URLSearchParams(q as Record<string, string>)}`,
      ),
    projects: () => call<Page<ProjectRow>>('GET', `${w}/projects`).then((r) => r.items),
    repos: () => call<Page<RepoRow>>('GET', `${w}/repos`).then((r) => r.items),
    teamAgent: () => call<TeamAgentView>('GET', `${w}/team-agent`),
    saveTeamAgent: (body) => call<TeamAgentView>('PATCH', `${w}/team-agent`, body),
    skills: () => call<SkillList>('GET', `${w}/skills`).then((r) => r.items),
    skill: (id) => call<SkillDetail>('GET', `${w}/skills/${id}`),
    requestStats: (days) => call<RequestStats>('GET', `${w}/requests/stats?days=${days}`),
    actions: () => call<ActionList>('GET', `${w}/actions`).then((r) => r.items),
    switchAction: (id, on) =>
      call<ActionList>('PUT', `${w}/actions/${id}/ai`, { on }).then((r) => r.items),
    aiRoles: () => call<AiRoleList>('GET', `${w}/ai-roles`).then((r) => r.items),
    saveStageBody: (stage, body) =>
      call<SkillStageView>('PUT', `${w}/skill-stages/${encodeURIComponent(stage)}/body`, body),
    skillStages: () => call<SkillStageList>('GET', `${w}/skill-stages`).then((r) => r.items),
    setSkillStage: (stage, body) =>
      call<SkillStageView>('PUT', `${w}/skill-stages/${encodeURIComponent(stage)}`, body),
    teamAgentStats: (days = 7) => call<TeamAgentStats>('GET', `${w}/team-agent/stats?days=${days}`),
  };
}

/** What plugins put into the interface (06 §12.2 views, §12.3 item 5). */
export function pluginCalls(ws: string): PluginCalls {
  const w = `/v1/workspaces/${ws}`;
  return {
    views: () => call<PluginViewList>('GET', `${w}/views`),
    capabilities: (projectId) =>
      call<CapabilityList>('GET', `${w}/capabilities?project_id=${projectId}`),
    render: (id, view, ticketId) =>
      call<RenderViewResult>(
        'POST',
        `${w}/modules/${encodeURIComponent(id)}/views/${encodeURIComponent(view)}/render`,
        ticketId ? { ticket_id: ticketId } : {},
      ),
    app: (id, view, ticketId) =>
      call<PluginAppResource>(
        'GET',
        `${w}/modules/${encodeURIComponent(id)}/views/${encodeURIComponent(view)}/app${ticketId ? `?ticket_id=${ticketId}` : ''}`,
      ),
    callTool: (id, tool, body) =>
      call<McpToolResult>(
        'POST',
        `${w}/modules/${encodeURIComponent(id)}/tools/${encodeURIComponent(tool)}/call`,
        body,
      ),
    decide: (id, answer) => call<unknown>('POST', `${w}/confirmations/${id}/decide`, answer),
    settings: (id, projectId) =>
      call<PluginSettingsView>(
        'GET',
        `${w}/modules/${encodeURIComponent(id)}/settings${projectId ? `?project_id=${projectId}` : ''}`,
      ),
    saveSettings: async (id, body, key) =>
      call<PluginSettingsView>(
        'PUT',
        `${w}/modules/${encodeURIComponent(id)}/settings`,
        await sealedSettings(ws, id, body, () =>
          call<PluginSettingsView>('GET', `${w}/modules/${encodeURIComponent(id)}/settings`).then(
            (v) => v.fields.filter((f) => f.secret).map((f) => f.key),
          ),
        ),
        withKey(key),
      ),
  };
}

function ownPluginCalls(ws: string): OwnPluginCalls {
  const w = `/v1/workspaces/${ws}/own-plugins`;
  const of = (id: string) => `${w}/${encodeURIComponent(id)}`;
  return {
    one: (id) => call<CustomPlugin>('GET', of(id)),
    checkYaml: (body) => call<CheckYamlResult>('POST', `${w}/yaml/check`, body),
    saveYaml: (id, body) =>
      id
        ? call<CustomPlugin>('PUT', `${w}/yaml/${encodeURIComponent(id)}`, body)
        : call<CustomPlugin>('POST', `${w}/yaml`, body),
    probeMcp: (body) => call<ProbeMcpResult>('POST', `${w}/mcp/probe`, body),
    saveMcp: (id, body) =>
      id
        ? call<CustomPlugin>('PUT', `${w}/mcp/${encodeURIComponent(id)}`, body)
        : call<CustomPlugin>('POST', `${w}/mcp`, body),
    remove: (id) => call<void>('DELETE', of(id)),
  };
}

export function marketCalls(ws: string): MarketCalls {
  const w = `/v1/workspaces/${ws}/modules`;
  const of = (id: string) => `${w}/${encodeURIComponent(id)}`;
  const at = (rev: number | null) => (rev === null ? '' : `?rev=${rev}`);
  const { settings, saveSettings } = pluginCalls(ws);
  const mk = `/v1/workspaces/${ws}/plugin-markets`;
  return {
    settings,
    saveSettings,
    own: ownPluginCalls(ws),
    publish: {
      one: (id) =>
        call<CustomPlugin>('GET', `/v1/workspaces/${ws}/own-plugins/${encodeURIComponent(id)}`),
      setVisibility: (id, body) =>
        call<CustomPlugin>(
          'PUT',
          `/v1/workspaces/${ws}/own-plugins/${encodeURIComponent(id)}/visibility`,
          body,
        ),
      people: () => intakeCalls(ws).people(),
    },
    modules: (q) => modulePage(ws, q),
    installed: () => installedModules(ws),
    module: (id) => call<ModuleRow>('GET', of(id)),
    install: async (id, body) =>
      call<ModuleRow>('POST', `${of(id)}/install`, await sealedDeployEnv(ws, id, body)),
    setState: (id, body) => call<ModuleRow>('PUT', `${of(id)}/state`, body),
    waits: (id) => call<ModuleWaits>('GET', `${of(id)}/waits`),
    links: (id) => call<PluginLinks>('GET', `${of(id)}/links`),
    linkOptions: (id, need) =>
      call<LinkOptions>('GET', `${of(id)}/links/${need}/options`).then((r) => r.items),
    suggestLinks: (id) =>
      call<LinkSuggestions>('POST', `${of(id)}/links/suggest`).then((r) => r.items),
    setLink: (id, need, body) => call<PluginLinks>('PUT', `${of(id)}/links/${need}`, body),
    executors: () =>
      call<ModuleExecutorList>('GET', `/v1/workspaces/${ws}/module-executors`).then((l) => l.items),
    setRuntime: async (id, body) =>
      call<ModuleRow>('PUT', `${of(id)}/runtime`, await sealedDeployEnv(ws, id, body)),
    upgrade: async (id, body) =>
      call<ModuleRow>('POST', `${of(id)}/upgrade`, await sealedDeployEnv(ws, id, body)),
    approve: (id, body) => call<ModuleRow>('POST', `${of(id)}/permissions/approve`, body),
    setAiTools: (id, body) => call<ModuleRow>('PUT', `${of(id)}/ai-tools`, body),
    setNoConfirm: (id, body) => call<ModuleRow>('PUT', `${of(id)}/no-confirm`, body),
    setPolicy: (id, body) => call<ModuleRow>('PUT', `${of(id)}/install-policy`, body),
    selfInstall: (id, on) => call<ModuleRow>(on ? 'POST' : 'DELETE', `${of(id)}/self-install`),
    audience: async () => {
      const ws0 = `/v1/workspaces/${ws}`;
      const [roles, units] = await Promise.all([
        call<Page<RoleRow>>('GET', `${ws0}/roles`),
        call<Page<OrgUnitRow>>('GET', `${ws0}/org-units`),
      ]);
      return {
        roles: roles.items.map((r) => ({ id: r.id, key: r.key, name: r.name })),
        departments: units.items.map((u) => ({ id: u.id, name: u.name })),
      };
    },
    uninstall: (id, rev) => call<ModuleRow | undefined>('DELETE', `${of(id)}${at(rev)}`),
    markets: () => call<PluginMarketList>('GET', mk),
    addMarket: (body) => call<PluginMarket>('POST', mk, body),
    syncMarket: (id) => call<PluginMarket>('POST', `${mk}/${encodeURIComponent(id)}/sync`),
    removeMarket: (id, rev) => call<void>('DELETE', `${mk}/${encodeURIComponent(id)}?rev=${rev}`),
  };
}

export function skillCalls(ws: string): SkillCalls {
  const w = `/v1/workspaces/${ws}/skills`;
  return {
    list: () => call<SkillList>('GET', w),
    detail: (id) => call<SkillDetail>('GET', `${w}/${id}`),
    create: (body) => call<SkillDetail>('POST', w, body),
    saveDraft: (id, body) => call<SkillDetail>('PUT', `${w}/${id}/draft`, body),
    copy: (id) => call<SkillDetail>('POST', `${w}/${id}/copy`),
    readLink: (url) => call<SkillLinkFile>('POST', `${w}/read-link`, { url }),
    rollout: (id, body) => call<SkillDetail>('POST', `${w}/${id}/rollout`, body),
  };
}

/** Sends a file as the body of a POST, saying how much of it is gone (fetch does not). */
async function sendFile<T>(
  path: string,
  file: File,
  onProgress: (share: number) => void,
): Promise<T> {
  const once = () =>
    new Promise<XMLHttpRequest>((done, fail) => {
      const x = new XMLHttpRequest();
      x.open('POST', path);
      x.setRequestHeader('accept-language', requestLocale);
      x.setRequestHeader('content-type', file.type);
      if (session) x.setRequestHeader('authorization', `Bearer ${session.access}`);
      x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      x.onload = () => done(x);
      x.onerror = () => fail(new TypeError('network'));
      x.send(file);
    });
  let r = await once();
  if (r.status === 401 && session && (await refresh())) r = await once();
  if (r.status >= 400) throw failure(r, r.responseText);
  return JSON.parse(r.responseText) as T;
}

export function ticketCalls(ws: string) {
  const w = `/v1/workspaces/${ws}`;
  // evidence files never change: each is fetched once
  const files = new Map<string, Promise<unknown>>();
  const once = <T>(id: string, read: (r: Response) => Promise<T>): Promise<T> => {
    const got = files.get(id) as Promise<T> | undefined;
    if (got) return got;
    const p = (async () => {
      let r = await raw('GET', `${w}/evidence/${id}`);
      if (r.status === 401 && session && (await refresh()))
        r = await raw('GET', `${w}/evidence/${id}`);
      if (!r.ok) throw new ApiError(r.status, 'evidence.not_found', r.statusText);
      return read(r);
    })();
    p.catch(() => files.delete(id));
    files.set(id, p);
    return p;
  };
  return {
    list: (q?: TicketListQuery) => {
      const p = new URLSearchParams();
      if (q?.kind) p.set('kind', q.kind);
      if (q?.label) p.set('label', q.label);
      for (const f of [q?.field ?? []].flat()) p.append('field', f);
      for (const f of [q?.item_field ?? []].flat()) p.append('item_field', f);
      const qs = p.toString();
      return call<Page<TicketSummary>>('GET', `${w}/tickets${qs ? `?${qs}` : ''}`).then(
        (r) => r.items,
      );
    },
    /** the fields the list can be filtered by, with how many tickets each value has (06 §4.8) */
    fieldFilters: () =>
      call<TicketFieldFilters>('GET', `${w}/tickets/field-filters`).then((r) => r.items),
    detail: (id: string) => call<TicketDetail>('GET', `${w}/tickets/${id}`),
    /** 这一种团队自己加的字段：填一个、能填哪些人 */
    setItemField: (id: string, key: string, body: SetItemField) =>
      call<ItemFieldSet>('POST', `${w}/tickets/${id}/item-fields/${encodeURIComponent(key)}`, body),
    itemFieldPeople: (id: string) =>
      call<ItemFieldPeople>('GET', `${w}/tickets/${id}/item-fields/people`),
    /** the AI's looks into the server logs for it, the newest hundred (06 §16.23.1) */
    logLookups: (id: string) =>
      call<LogLookupList>('GET', `${w}/tickets/${id}/log-lookups?limit=100`).then((r) => r.items),
    /** 看原文 */
    logEntries: (id: string) => call<LogLookupEntries>('GET', `${w}/log-lookups/${id}/entries`),
    /** key: this click; the same one again is not done twice (10 §13.2) */
    review: (id: string, body: ReviewRequest, key: string) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/review`, body, { [ACTION_KEY_HEADER]: key }),
    /** 修复完成: closes an approved ticket; confirm_unfinished after the not-live reminder */
    complete: (id: string, body: { confirm_unfinished?: boolean }) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/complete`, body),
    /** 我已在原单确认: a fixer confirms the source platform was closed by hand (05 step 13) */
    platformConfirm: (id: string, external_id: string) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/platform-confirm`, { external_id }),
    /** 合到一起 / 不是同一个 (06 §16.22) */
    merge: (id: string, into: string, rev: number) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/merge`, { into, rev }),
    notSame: (id: string, ticket_id: string, rev: number) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/not-same`, { ticket_id, rev }),
    /** 原单撤回提醒: 仍然继续修 / 取消这张单 (M2k-1) */
    sourceRecall: (id: string, body: SourceRecallRequest) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/source-recall`, body),
    /** 独立复核: 附到打回 / 不是问题 / undo on one doubt (M2g) */
    markFinding: (id: string, no: number, finding: string, body: MarkFindingRequest) =>
      call<TicketDetail>(
        'PUT',
        `${w}/tickets/${id}/rounds/${no}/second-review/findings/${encodeURIComponent(finding)}`,
        body,
      ),
    /** 独立复核 that could not run: run it again */
    retrySecondReview: (id: string, no: number) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/rounds/${no}/second-review/retry`),
    /** an assignee sends a stuck round back to the step that stopped, with an optional note */
    retry: (id: string, body: RetryRoundRequest) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/retry`, body),
    /** 「我来接手」: the Bot stops, the person goes on on its branch */
    takeOver: (id: string) => call<TicketDetail>('POST', `${w}/tickets/${id}/takeover`),
    takeover: (id: string) => call<TakeoverInfo>('GET', `${w}/tickets/${id}/takeover`),
    cancelTakeover: (id: string) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/takeover/cancel`),
    /** 「停止本轮」: the Bot's round stops, the ticket waits in 需要协助 */
    stopRound: (id: string) => call<TicketDetail>('POST', `${w}/tickets/${id}/stop`),
    /** 「重新开始」 after a stop: the next round starts */
    restartRound: (id: string) => call<TicketDetail>('POST', `${w}/tickets/${id}/restart`),
    /** 「重新开一轮」 of an approved ticket whose delivery has not started */
    reopenRound: (id: string, body: ReopenRoundRequest) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/reopen`, body),
    selfDeliver: (id: string, body: SelfDeliveryRequest) =>
      call<TicketDetail>('POST', `${w}/tickets/${id}/self-delivery`, body),
    fixers: (projectId: string) =>
      call<ProjectFixerList>('GET', `${w}/projects/${projectId}/fixers`).then((r) => r.items),
    /** what a round left for its reviewer: changes, evidence, logs, the caller's marks */
    round: (id: string, no: number) => call<RoundRecord>('GET', `${w}/tickets/${id}/rounds/${no}`),
    mark: (id: string, no: number, body: SetReviewMark) =>
      call<unknown>('PUT', `${w}/tickets/${id}/rounds/${no}/marks`, body),
    /** an evidence image as an object URL (the request carries the session's token) */
    image: (id: string) => once(id, async (r) => URL.createObjectURL(await r.blob())),
    json: <T>(id: string) => once(id, (r) => r.json() as Promise<T>),
  };
}
export type TicketCalls = ReturnType<typeof ticketCalls>;

/** AI 同事 (06 §16.9): the caller's sessions, their record, commands, confirm cards and kept requests. */
export function aiCalls(ws: string): AiCalls {
  const a = `/v1/workspaces/${ws}/ai`;
  return {
    sessions: (cursor) =>
      call<AiSessionList>(
        'GET',
        `${a}/sessions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
      ),
    create: (body) => call<AiSessionSummary>('POST', `${a}/sessions`, body),
    read: (id, q) => {
      const s = new URLSearchParams();
      if (q?.before !== undefined) s.set('before', String(q.before));
      if (q?.limit !== undefined) s.set('limit', String(q.limit));
      const qs = s.toString();
      return call<AiSessionDetail>('GET', `${a}/sessions/${id}${qs ? `?${qs}` : ''}`);
    },
    command: (c) => call<AiReceipt>('POST', `${a}/commands`, c),
    ...didCalls(ws),
    press: (ref, key) =>
      call<CardPressResult>(
        'POST',
        `/v1/workspaces/${ws}/card-press`,
        { ref },
        { [ACTION_KEY_HEADER]: key },
      ),
    decide: (id, decision) =>
      call<AiApprovalOutcome>('POST', `${a}/approvals/${id}/decision`, decision),
    line: async (id) => (await call<AiSessionLine>('GET', `${a}/sessions/${id}/line`)).line,
    guard: (id, since) =>
      call<AiSessionGuard>('GET', `${a}/sessions/${id}/guard?since=${encodeURIComponent(since)}`),
    constraints: (sessionId) =>
      call<AiConstraintList>(
        'GET',
        `${a}/constraints${sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : ''}`,
      ),
    remember: (body) => call<AiConstraint>('POST', `${a}/constraints`, body),
    change: (id, body) => call<AiConstraint>('PATCH', `${a}/constraints/${id}`, body),
    forget: (id) => call<unknown>('DELETE', `${a}/constraints/${id}`),
    computers: () => call<ComputerList>('GET', `${a}/computers`),
    computerView: (id, after) =>
      call<ComputerView>(
        'GET',
        `${a}/computers/${id}/view${after === undefined ? '' : `?after=${after}`}`,
      ),
    takeOver: (id) => call<ComputerView>('POST', `${a}/computers/${id}/takeover`),
    computerInput: (id, input) => call<unknown>('POST', `${a}/computers/${id}/input`, input),
    handBack: (id) => call<unknown>('POST', `${a}/computers/${id}/handback`),
    deviceCode: (key) =>
      call<ComputerDeviceCode>('POST', `${a}/computers/device-code`, undefined, withKey(key)),
    removeComputer: (id) => call<unknown>('DELETE', `${a}/computers/${id}`),
    aiGuard: () => call<AiGuardView>('GET', `/v1/workspaces/${ws}/ai-guard`),
    task: (id) => call<AiTaskDetail>('GET', `${a}/sessions/${id}/task`),
    routines: () => call<AiRoutineList>('GET', `${a}/routines`),
    routine: (id) => call<AiRoutineDetail>('GET', `${a}/routines/${id}`),
    setRoutine: (id, status) => call<AiRoutine>('PATCH', `${a}/routines/${id}`, { status }),
    deleteRoutine: (id) => call<unknown>('DELETE', `${a}/routines/${id}`),
    routineSeen: (id) => call<unknown>('POST', `${a}/routines/${id}/seen`),
    routineResults: () => call<AiRoutineResultList>('GET', `${a}/routine-results`),
    remembered: (q) => {
      const s = new URLSearchParams();
      if (q?.filter) s.set('filter', q.filter);
      if (q?.q) s.set('q', q.q);
      if (q?.cursor) s.set('cursor', q.cursor);
      const qs = s.toString();
      return call<RememberedList>('GET', `/v1/workspaces/${ws}/remembered${qs ? `?${qs}` : ''}`);
    },
    teach: (body) => call<CreatedLesson>('POST', `/v1/workspaces/${ws}/lessons`, body),
    editLesson: (id, body) => call<LessonRow>('PATCH', `/v1/workspaces/${ws}/lessons/${id}`, body),
    approveLesson: (id, body) =>
      call<LessonRow>('POST', `/v1/workspaces/${ws}/lessons/${id}/approve`, body),
    rejectLesson: (id, body) =>
      call<LessonRow>('POST', `/v1/workspaces/${ws}/lessons/${id}/reject`, body),
    deleteLesson: (id, rev, undo) =>
      call<unknown>(
        'DELETE',
        `/v1/workspaces/${ws}/lessons/${id}?rev=${rev}${undo ? '&undo=true' : ''}`,
      ),
    moveTicket: (id, body) =>
      call<ChangedTicketProject>('POST', `/v1/workspaces/${ws}/tickets/${id}/project`, body),
    editMemory: (id, body) => call<AiMemory>('PATCH', `${a}/memories/${id}`, body),
    confirmMemory: (id) => call<AiMemory>('POST', `${a}/memories/${id}/confirm`),
    deleteMemory: (id) => call<unknown>('DELETE', `${a}/memories/${id}`),
    offers: () => call<AiOfferList>('GET', `${a}/offers`),
    answerOffer: (body) => call<AnsweredAiOffer>('POST', `${a}/offers/answer`, body),
    shareMemories: (body) =>
      call<SharedMemories>('POST', `/v1/workspaces/${ws}/lessons/from-memories`, body),
    feed: (q?: AiFeedQuery) =>
      call<AiFeedList>(
        'GET',
        `${a}/feed${q?.filter ? `?filter=${encodeURIComponent(q.filter)}` : ''}`,
      ),
    readFeedItem: (id) => call<AiFeedItem>('POST', `${a}/feed/${id}/read`),
    readAllFeed: () => call<unknown>('POST', `${a}/feed/read-all`),
    dismissFeedItem: (id) => call<AiFeedItem>('POST', `${a}/feed/${id}/dismiss`),
    proactive: () => call<AiProactiveConfig>('GET', `${a}/proactive`),
    updateProactive: (body: UpdateAiProactiveConfigRequest) =>
      call<AiProactiveConfig>('PATCH', `${a}/proactive`, body),
    runProactiveNow: () => call<RunAiProactiveResponse>('POST', `${a}/proactive/run`),
  };
}

/** A ticket's release tab (06 §3.3; 05 steps 5–12) and the caller's own accounts (设置 → 我的账号). */
export function deliveryCalls(ws: string) {
  const w = `/v1/workspaces/${ws}`;
  const d = (id: string) => `${w}/tickets/${id}/delivery`;
  return {
    /** a round's delivery; without a round, the one under way */
    view: (id: string, roundNo?: number) =>
      call<DeliveryView>('GET', roundNo ? `${d(id)}?round_no=${roundNo}` : d(id)),
    /** every ticket's releases the caller can see, for the Dock (docs/02 Dock「发布」定案) */
    releases: () => call<ReleaseList>('GET', `${w}/releases`),
    /** key: this click; the same one again does not release twice (10 §13.2) */
    startTest: (id: string, body: StartTestReleaseRequest, key: string) =>
      call<unknown>('POST', `${d(id)}/test`, body, { [ACTION_KEY_HEADER]: key }),
    reviewMerge: (id: string, body: MergeReviewRequest) =>
      call<unknown>('POST', `${d(id)}/merge-review`, body),
    retest: (id: string, body: RetestRequest) => call<unknown>('POST', `${d(id)}/retest`, body),
    approve: (id: string, body: ApprovalRequest) =>
      call<unknown>('POST', `${d(id)}/approval`, body),
    requestMain: (id: string) => call<unknown>('POST', `${d(id)}/main`),
    releaseProd: (id: string) => call<unknown>('POST', `${d(id)}/production`),
    retry: (id: string, node_key: string, already_done = false) =>
      call<unknown>('POST', `${d(id)}/retry`, {
        node_key,
        ...(already_done ? { already_done } : {}),
      }),
    accounts: () => call<Page<PersonalAccountRow>>('GET', `${w}/me/accounts`).then((r) => r.items),
    saveAccount: async (connectorId: string, credential: Record<string, string>) =>
      call<unknown>('PUT', `${w}/me/accounts/${connectorId}`, {
        credential: await sealedPersonal(ws, connectorId, credential),
      }),
    /** people who can retest; empty when the caller may not list members */
    members: () =>
      call<Page<{ user_id: string; display_name: string; status: string }>>(
        'GET',
        `${w}/members`,
      ).then(
        (r) =>
          r.items
            .filter((m) => m.status === 'active')
            .map((m) => ({ id: m.user_id, name: m.display_name })),
        () => [] as { id: string; name: string }[],
      ),
  };
}

/** 设置 → 项目 (P6d): the wizard's calls plus a project's release settings (06 §7.1). */
export function settingsCalls(ws: string): SettingsCalls {
  const w = `/v1/workspaces/${ws}`;
  const wf = (id: string) => `${w}/projects/${id}/workflow`;
  return {
    ...onboardingCalls(ws),
    releaseSettings: (id) => call<ReleaseSettingsView>('GET', `${w}/projects/${id}/release-config`),
    saveReleaseConfig: (id, body: ReleaseConfigRequest) =>
      call<unknown>('PUT', `${w}/projects/${id}/release-config`, body),
    logSources: (id) => call<LogSourceList>('GET', `${w}/projects/${id}/log-sources`),
    checkLogSource: (id, body) =>
      call<LogCheck>('POST', `${w}/projects/${id}/log-sources/check`, body),
    addLogSource: (id, body) =>
      call<LogSourceList>('POST', `${w}/projects/${id}/log-sources`, body),
    updateLogSource: (id, sid, body) =>
      call<LogSourceList>('PATCH', `${w}/projects/${id}/log-sources/${sid}`, body),
    deleteLogSource: (id, sid, rev) =>
      call<DeleteResult>('DELETE', `${w}/projects/${id}/log-sources/${sid}?rev=${rev}`),
    saveLogSettings: (id, body) =>
      call<LogSourceList>('PUT', `${w}/projects/${id}/log-settings`, body),
    logLookups: (id, cursor) =>
      call<LogLookupList>(
        'GET',
        `${w}/projects/${id}/log-lookups?${new URLSearchParams({ limit: '30', ...(cursor ? { cursor } : {}) })}`,
      ),
    evidenceRetention: (id) =>
      call<EvidenceRetentionView>('GET', `${w}/projects/${id}/evidence-retention`),
    previewEvidenceRetention: (id, q) =>
      call<EvidenceRetentionPreview>(
        'GET',
        `${w}/projects/${id}/evidence-retention/preview?${new URLSearchParams({ keep_days: String(q.keep_days), keep_from: q.keep_from })}`,
      ),
    saveEvidenceRetention: (id, body) =>
      call<EvidenceRetentionView>('PUT', `${w}/projects/${id}/evidence-retention`, body),
    members: deliveryCalls(ws).members,
    codeServices: () => call<Page<CodeService>>('GET', `${w}/code-services`).then((r) => r.items),
    setCodeSource: (id, body: SetCodeSourceRequest) =>
      call<RepoRow>('PUT', `${w}/repos/${id}/code-source`, body),
    checkCodeSource: (id) => call<CodeSourceCheck>('POST', `${w}/repos/${id}/code-source/check`),
    workflow: (id) => call<WorkflowTemplateView>('GET', wf(id)),
    saveWorkflowDraft: (id, graph, rev) =>
      call<WorkflowTemplateView>('PUT', `${wf(id)}/draft`, { graph, rev }),
    useWorkflowPreset: (id, preset_key, rev) =>
      call<WorkflowTemplateView>('POST', `${wf(id)}/preset`, { preset_key, rev }),
    publishWorkflow: (id, rev, note) =>
      call<WorkflowTemplateView>('POST', `${wf(id)}/publish`, note ? { rev, note } : { rev }),
    workflowVersions: (id) => call<WorkflowVersionList>('GET', `${wf(id)}/versions`),
    workflowVersion: (id, vid) => call<WorkflowVersionDetail>('GET', `${wf(id)}/versions/${vid}`),
    activateWorkflowVersion: (id, vid, rev) =>
      call<WorkflowTemplateView>('POST', `${wf(id)}/versions/${vid}/activate`, { rev }),
    projectSkills: (id) => call<ProjectSkillList>('GET', `${w}/projects/${id}/skills`),
    noOwnerPolicy: (id) =>
      call<ProjectNoOwnerPolicyView>('GET', `${w}/projects/${id}/no-owner-policy`),
    saveNoOwnerPolicy: (id, body: SaveProjectNoOwnerPolicyRequest) =>
      call<ProjectNoOwnerPolicyView>('PUT', `${w}/projects/${id}/no-owner-policy`, body),
  };
}

/** 工单分诊、采纳 / 改 / 撤销、补充信息请求、以后都这样（AC9d、SE5a） */
export function triageCalls(ws: string): TriageCalls {
  const w = `/v1/workspaces/${ws}`;
  return {
    get: (ticketId) => call<TicketTriageView>('GET', `${w}/tickets/${ticketId}/triage`),
    retriage: (ticketId, body) =>
      call<TicketTriageView>('POST', `${w}/tickets/${ticketId}/triage/retriage`, body),
    adopt: (ticketId, resultId, key) =>
      call<TicketTriageView>(
        'POST',
        `${w}/tickets/${ticketId}/triage/${resultId}/fields/${key}/adopt`,
      ),
    change: (ticketId, resultId, key, body) =>
      call<TicketTriageView>(
        'POST',
        `${w}/tickets/${ticketId}/triage/${resultId}/fields/${key}/change`,
        body,
      ),
    undo: (ticketId, resultId, key) =>
      call<TicketTriageView>(
        'POST',
        `${w}/tickets/${ticketId}/triage/${resultId}/fields/${key}/undo`,
      ),
    confirmInfoRequest: (ticketId, reqId) =>
      call<TicketTriageView>('POST', `${w}/tickets/${ticketId}/info-requests/${reqId}/confirm`),
    resendInfoRequest: (ticketId, reqId) =>
      call<TicketTriageView>('POST', `${w}/tickets/${ticketId}/info-requests/${reqId}/resend`),
    answerInfoRequest: (ticketId, reqId, body) =>
      call<TicketTriageView>(
        'POST',
        `${w}/tickets/${ticketId}/info-requests/${reqId}/answer`,
        body,
      ),
    skipInfoRequest: (ticketId, reqId) =>
      call<TicketTriageView>('POST', `${w}/tickets/${ticketId}/info-requests/${reqId}/skip`),
    teach: (body) => call<CreatedLesson>('POST', `${w}/lessons`, body),
  };
}

import type { LayoutCalls } from '@cloudcraft/workbench-ui';
import type {
  LayoutView,
  ItemPageView,
  LayoutVersions,
  LayoutSource,
  LayoutCatalog,
  LayoutDraft,
} from '@cloudcraft/core-protocol';
export function layoutCalls(ws: string): LayoutCalls {
  const base = '/v1/workspaces/' + ws + '/layouts/';
  const { operationLogs, restorePreview, restoreOperation } = onboardingCalls(ws);
  return {
    operationLogs,
    restorePreview,
    restoreOperation,
    members: orgCalls(ws).members,
    catalog: (s) => call<LayoutCatalog>('GET', base + 'catalog?slot=' + s),
    draft: (id) => call<LayoutDraft>('GET', base + 'drafts/' + encodeURIComponent(id)),
    save: (s, body) => call<{ version_no: number }>('PUT', base + s, body),
    itemPage: () => call<ItemPageView>('GET', `/v1/workspaces/${ws}/item-page`),
    view: (s, at) => {
      const q = new URLSearchParams(
        Object.entries(at).filter((x): x is [string, string] => !!x[1]),
      ).toString();
      return call<LayoutView>('GET', base + s + '/view' + (q ? '?' + q : ''));
    },
    source: (s, n) => call<LayoutSource>('GET', base + s + (n ? '/versions/' + n : '/source')),
    versions: (s, cursor) =>
      call<LayoutVersions>('GET', base + s + '/versions' + (cursor ? '?cursor=' + cursor : '')),
    preview: (s, p) => call<LayoutView>('POST', base + s + '/preview', p),
    revert: (s, version_no, base_version_no) =>
      call('POST', base + s + '/revert', { version_no, base_version_no }),
    remove: (s) => call('DELETE', base + s),
  };
}

import type { ItemKindCalls } from '@cloudcraft/workbench-ui';
import type {
  ItemFieldFilters,
  ItemFieldPeople,
  ItemFieldSet,
  ItemFieldsUsed,
  ItemKindChanged,
  ItemKindList,
  ItemKindOpen,
  ItemKindVersions,
  SetItemField,
} from '@cloudcraft/core-protocol';
export function itemKindCalls(ws: string): ItemKindCalls & {
  /** 这一种的字段能怎么筛，每个值几张 */
  filters: (kind: string) => Promise<ItemFieldFilters['items']>;
} {
  const base = `/v1/workspaces/${ws}/item-kinds`;
  const one = (kind: string) => `${base}/${encodeURIComponent(kind)}`;
  return {
    list: () => call<ItemKindList>('GET', base),
    versions: (kind, cursor) =>
      call<ItemKindVersions>('GET', `${one(kind)}/versions${cursor ? `?cursor=${cursor}` : ''}`),
    open: (kind) => call<ItemKindOpen>('GET', `${one(kind)}/open`),
    fieldsUsed: (kind) => call<ItemFieldsUsed>('GET', `${one(kind)}/fields`),
    filters: (kind) => call<ItemFieldFilters>('GET', `${one(kind)}/filters`).then((r) => r.items),
    add: (body) => call<ItemKindChanged>('POST', base, body),
    save: (kind, body) => call<ItemKindChanged>('PUT', one(kind), body),
    turn: (kind, on) => call<ItemKindChanged>('PUT', `${one(kind)}/on`, { on }),
    remove: (kind) => call<ItemKindChanged>('DELETE', one(kind)),
    revert: (kind, version_no) =>
      call<ItemKindChanged>('POST', `${one(kind)}/revert`, { version_no }),
    undoRuns: aiCalls(ws).undoRuns,
  };
}
