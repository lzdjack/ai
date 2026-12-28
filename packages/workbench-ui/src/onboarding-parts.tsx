// Shared by the wizard and its drawers: the API calls the app passes in, trial-build state and the
// small marks (plugin icon, repository tile).
import type {
  ConnectorRow,
  DeleteResult,
  CreateEnvAccountRequest,
  EnvAccountRow,
  EnvironmentRow,
  FlowStatus,
  HealthCheckResponse,
  HostScope,
  ModuleRow,
  RecommendedModule,
  PluginInfo,
  PreviewTriggerRequest,
  ProjectReadiness,
  ProjectRow,
  RemoteBranch,
  RemoteProject,
  RemoteRepo,
  RepoGroupList,
  RepoRow,
  SaveAiAccessRequest,
  SaveAiAccessResponse,
  SaveTicketFieldsRequest,
  SaveTicketFieldsResponse,
  SaveTriggerRequest,
  SourceFieldList,
  TriggerPreview,
  TriggerRow,
  UpdateConnectorRequest,
  UpdateEnvAccountRequest,
  UpdateRepoRequest,
  VerifyResult,
} from '@cloudcraft/core-protocol';
import { ChevronLeftIcon, SparkleOutlineIcon, useT } from '@cloudcraft/ui-kit';
import { createContext, useContext, type ReactNode } from 'react';
import type { OpLogCalls } from './oplog.tsx';

/** with 操作记录's calls for the 5-second undo of a delete */
export interface OnboardingCalls extends OpLogCalls {
  plugins(): Promise<PluginInfo[]>;
  connectors(): Promise<ConnectorRow[]>;
  verify(v: {
    plugin_id: string;
    config: Record<string, unknown>;
    credential: Record<string, unknown>;
  }): Promise<VerifyResult>;
  /** 用存着的地址和令牌测 */
  verifyStored(id: string): Promise<VerifyResult>;
  createConnector(
    v: {
      plugin_id: string;
      name: string;
      config: Record<string, unknown>;
      credential: Record<string, unknown>;
      /** 从对话里的表单卡打开的：存的时候用卡的编号，卡就算做完 */
    },
    key?: string,
  ): Promise<ConnectorRow>;
  updateConnector(
    id: string,
    body: UpdateConnectorRequest,
  ): Promise<ConnectorRow & { verify?: VerifyResult }>;
  /** the delete's event id comes back for the 5-second undo */
  deleteConnector(id: string): Promise<DeleteResult>;
  remoteRepos(connectorId: string, q: string): Promise<{ items: RemoteRepo[]; has_more: boolean }>;
  attach(connectorId: string, remoteIds: string[]): Promise<RepoRow[]>;
  repos(): Promise<RepoRow[]>;
  updateRepo(id: string, body: UpdateRepoRequest): Promise<RepoRow>;
  probeRepo(id: string): Promise<RepoRow>;
  /** 移出仓库: the delete's event id comes back for the 5-second undo */
  deleteRepo(id: string): Promise<DeleteResult>;
  branches(repoId: string, q?: string): Promise<RemoteBranch[]>;
  projects(): Promise<ProjectRow[]>;
  projectReadiness(projectId: string): Promise<ProjectReadiness>;
  deleteProject(projectId: string, rev: number, reason?: string): Promise<DeleteResult>;
  environments(projectId: string): Promise<EnvironmentRow[]>;
  createEnvironment(
    projectId: string,
    v: { env_code: string; name: string; env_tier: string; entry_url: string },
  ): Promise<EnvironmentRow>;
  envAccounts(projectId: string): Promise<EnvAccountRow[]>;
  createEnvAccount(
    projectId: string,
    envId: string,
    body: CreateEnvAccountRequest,
    key?: string,
  ): Promise<{ account: EnvAccountRow; flow_id: string }>;
  /** 保存前试登录: the result is the env_login node's output of this flow */
  tryEnvAccount(
    projectId: string,
    envId: string,
    body: CreateEnvAccountRequest,
  ): Promise<{ flow_id: string }>;
  updateEnvAccount(
    projectId: string,
    id: string,
    body: UpdateEnvAccountRequest,
    key?: string,
  ): Promise<{ account: EnvAccountRow; flow_id: string | null }>;
  deleteEnvAccount(projectId: string, id: string): Promise<unknown>;
  healthCheck(): Promise<HealthCheckResponse>;
  trialBuild(projectId: string): Promise<{ flow_id: string }>;
  flow(id: string): Promise<FlowStatus>;
  /** a ticket source's rules, one per project (06 §4.1, connector drawer section 2) */
  triggers(connectorId: string): Promise<TriggerRow[]>;
  saveTrigger(connectorId: string, body: SaveTriggerRequest): Promise<TriggerRow>;
  deleteTrigger(id: string): Promise<unknown>;
  /** 试采: runs the query, creates nothing */
  previewTrigger(connectorId: string, body: PreviewTriggerRequest): Promise<TriggerPreview>;
  /** 自定义字段 (06 §4.8): what the platform has, asked now */
  sourceFields(connectorId: string): Promise<SourceFieldList>;
  saveTicketFields(
    connectorId: string,
    body: SaveTicketFieldsRequest,
  ): Promise<SaveTicketFieldsResponse>;
  /** 「AI 能看哪些代码」 (06 §16.20.1 第 39 条): the platform's groups, asked now */
  repoGroups(connectorId: string): Promise<RepoGroupList>;
  saveAiAccess(connectorId: string, body: SaveAiAccessRequest): Promise<SaveAiAccessResponse>;
  /** whether the caller may add and remove them */
  mayManageConnectors(): Promise<boolean>;
  remoteProjects(connectorId: string): Promise<RemoteProject[]>;
  /** the workspace's installed plugins: which connector types of plugins there are (06 §12.6 第 3 条) */
  modules(): Promise<ModuleRow[]>;
  /** official plugins suggested by what the team filled in */
  recommendations(): Promise<RecommendedModule[]>;
  installModule(id: string, hostScopes: HostScope[]): Promise<ModuleRow>;
  uninstallModule(id: string, rev: number | null): Promise<ModuleRow>;
}

/** A trial build started from the wizard (tune drawer or step 4), polled until it ends. */
export interface BuildState {
  flowId: string;
  status: 'running' | 'done' | 'failed';
  startedAt: number;
  ms?: number;
  error?: string;
}

/** Polls a flow every 2 s until it is no longer running (or the signal aborts). */
export async function waitFlow(
  calls: Pick<OnboardingCalls, 'flow'>,
  id: string,
  signal?: AbortSignal,
): Promise<FlowStatus | null> {
  for (;;) {
    if (signal?.aborted) return null;
    try {
      const f = await calls.flow(id);
      if (f.status !== 'running' && f.status !== 'pending') return f;
    } catch {
      // try again on the next tick
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

export const STEPS = ['s1', 's2', 's3', 's4'] as const;

export function Head(p: { step: number; ask: string }) {
  const t = useT();
  const s = STEPS[p.step];
  return (
    <div className="row g10">
      <div className="grow">
        <div className="ob-eyebrow">{t(`ob.${s}.eyebrow`)}</div>
        <div className="ob-h1">{t(`ob.${s}.h1`)}</div>
        <div className="f13 t2" style={{ marginTop: 5 }}>
          {t(`ob.${s}.lead`)}
        </div>
      </div>
      <AskAiChip label={p.ask} />
    </div>
  );
}

/** 打开「向导 AI 帮手」：开工向导提供，各步右上角的胶囊点它 */
export const AskAiContext = createContext<() => void>(() => {});

export function AskAiChip(p: { label: string }) {
  const open = useContext(AskAiContext);
  return (
    <button type="button" className="ob-chip" onClick={open}>
      <SparkleOutlineIcon />
      {p.label}
    </button>
  );
}

export function Footer(p: { children: ReactNode }) {
  return <div className="ob-ff">{p.children}</div>;
}

export const BackButton = (p: { onClick: () => void }) => (
  <button type="button" className="ob-bigb ob-sec" onClick={p.onClick}>
    <ChevronLeftIcon />
    {useT()('ob.back')}
  </button>
);

export const errText = (e: unknown) => (e as { message?: string }).message ?? String(e);

/** Plugin mark: the SVG the plugin ships, or its first letter. */
export function Mark(p: {
  plugin?: PluginInfo;
  /** an installed plugin's own mark, when there is no connector type to take it from */
  icon?: string | null;
  name: string;
  size: number;
  className?: string;
}) {
  const icon = p.icon ?? p.plugin?.icon;
  return (
    <span
      className={`ob-mark ${p.className ?? ''}`}
      style={{ width: p.size, height: p.size, fontSize: Math.round(p.size * 0.38) }}
    >
      {icon ? (
        <img src={`data:image/svg+xml;utf8,${encodeURIComponent(icon)}`} alt="" />
      ) : (
        p.name.slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

export const repoName = (r: { path: string }) => r.path.split('/').pop() ?? r.path;

/** Short label and colour of a repository tile (the design's "OKR" / "API" squares). */
export function repoTile(path: string) {
  const parts = repoName({ path }).split(/[-_.]/).filter(Boolean);
  const label = (parts[parts.length - 1] ?? path).slice(0, 3).toUpperCase();
  let h = 0;
  for (const ch of path) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { label, tone: `ob-tone-${h % 4}` };
}
