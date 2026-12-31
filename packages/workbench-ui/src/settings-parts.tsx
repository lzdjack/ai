// Shared by 设置 → 连接器 / 我的账号 / 执行器 / 全局 AI (P11b): what those pages call, the small popup
// menu, and the header every page starts with.
import type {
  ActionView,
  AiBlockedItem,
  AiEgressEventList,
  AiEgressEventQuery,
  AiEgressView,
  AiBlockedList,
  AiUsageView,
  AiBlockedQuery,
  AiGuardView,
  UpdateAiGuardRequest,
  SetMyAiCapabilitiesRequest,
  SetMyCodeHostWriteRequest,
  UpdateAiEgressRequest,
  AiSettingsView,
  AiTryResult,
  AiVisionResult,
  CreateRunnerRequest,
  MyCapabilities,
  OpsMetrics,
  PersonalAccountCheck,
  PersonalAccountRow,
  RevokeRunnerResult,
  RunnerEnrollment,
  RunnerStep,
  RunnerSummary,
  SetAiGatewayRequest,
  SetAiBackupRequest,
  SetAiVisionRequest,
  UpdateAiSettingsRequest,
  UpdateRunnerComputersRequest,
  EngineRouteList,
  EngineScoreCompare,
  EngineScoreQuery,
  ProjectRow,
  ReleaseRunnerKey,
  RepoRow,
  RunnerConnectCheck,
  RunnerConnectInfo,
  SaveRunnerConnectRequest,
  SaveEngineRouteRequest,
  AiRoleView,
  SaveStageBodyRequest,
  SetSkillStageRequest,
  SkillDetail,
  SkillListItem,
  RequestStats,
  SkillStageView,
  TeamAgentStats,
  TeamAgentView,
  UpdateTeamAgentRequest,
} from '@cloudcraft/core-protocol';
import type { ReactNode } from 'react';
import type { AccessKeyCalls } from './access-keys.tsx';

export interface PlatformCalls extends AccessKeyCalls {
  runners(): Promise<RunnerSummary[]>;
  createRunner(body: CreateRunnerRequest, key?: string): Promise<RunnerEnrollment>;
  /** 执行器连的地址 (01 §14.5) */
  runnerConnect(): Promise<RunnerConnectInfo>;
  saveRunnerConnect(body: SaveRunnerConnectRequest): Promise<RunnerConnectInfo>;
  checkRunnerConnect(url: string): Promise<RunnerConnectCheck>;
  renameRunner(id: string, name: string, rev: number): Promise<RunnerSummary>;
  updateRunnerComputers(id: string, body: UpdateRunnerComputersRequest): Promise<RunnerSummary>;
  drainRunner(id: string, on: boolean): Promise<unknown>;
  revokeRunner(id: string, rev: number): Promise<RevokeRunnerResult>;
  runnerSteps(id: string): Promise<RunnerStep[]>;
  opsMetrics(): Promise<OpsMetrics>;
  accounts(): Promise<PersonalAccountRow[]>;
  /** keyIds (数据加密 on): the executors compared, the only ones the account is sealed to */
  saveAccount(
    connectorId: string,
    credential: Record<string, unknown>,
    keyIds?: string[],
    key?: string,
  ): Promise<unknown>;
  /** 数据加密 on: the executors that would use a personal account for this connector */
  accountRunners?(connectorId: string): Promise<ReleaseRunnerKey[]>;
  verifyAccount(connectorId: string): Promise<PersonalAccountCheck>;
  removeAccount(connectorId: string): Promise<unknown>;
  capabilities(): Promise<MyCapabilities>;
  ai(): Promise<AiSettingsView>;
  saveAi(body: UpdateAiSettingsRequest): Promise<AiSettingsView>;
  setGateway(body: SetAiGatewayRequest, key?: string): Promise<AiSettingsView>;
  /** 备用模型（docs/10 §13.5） */
  setAiBackup(body: SetAiBackupRequest, key?: string): Promise<AiSettingsView>;
  tryAi(): Promise<AiTryResult>;
  /** 看截图：打开前先让模型认一张小图 */
  setAiVision(body: SetAiVisionRequest): Promise<AiVisionResult>;
  /** 每天、每个人用了多少，只有管理员能看（docs/10 §12.5） */
  aiUsage(): Promise<AiUsageView>;
  /** 按单选模型 (M2f-2) */
  engineRoutes(): Promise<EngineRouteList>;
  engineScore(q: EngineScoreQuery): Promise<EngineScoreCompare>;
  saveEngineRoute(id: string | null, body: SaveEngineRouteRequest): Promise<EngineRouteList>;
  deleteEngineRoute(id: string, rev: number): Promise<EngineRouteList>;
  /** 全局 AI → AI 同事能做什么 (AC4) */
  aiGuard(): Promise<AiGuardView>;
  saveAiGuard(body: UpdateAiGuardRequest): Promise<AiGuardView>;
  /** 我的账号 → 给自己再关掉的能力 (AC4b) */
  setMyAiCapabilities(body: SetMyAiCapabilitiesRequest): Promise<AiGuardView>;
  revokeAiRule(id: string): Promise<AiGuardView>;
  aiBlocked(q: AiBlockedQuery): Promise<AiBlockedList>;
  /** strongAuth: the caller proved who they are on this device */
  releaseAiBlocked(id: string, strongAuth?: boolean): Promise<AiBlockedItem>;
  /** 我的账号 → 让 AI 同事在我的个人电脑上往代码仓库网站写 (AC4d-3c) */
  setMyCodeHostWrite(body: SetMyCodeHostWriteRequest): Promise<AiGuardView>;
  /** 全局 AI → AI 同事出网 (AC4d-3c) */
  aiEgress(): Promise<AiEgressView>;
  saveAiEgress(body: UpdateAiEgressRequest): Promise<AiEgressView>;
  aiEgressEvents(q: AiEgressEventQuery): Promise<AiEgressEventList>;
  /** projects and their repositories, to pick which tickets a route takes */
  projects(): Promise<ProjectRow[]>;
  repos(): Promise<RepoRow[]>;
  /** 团队同事设置与统计（AC9d，设置 → 全局 AI） */
  teamAgent(): Promise<TeamAgentView>;
  skillStages(): Promise<SkillStageView[]>;
  /** 每个 AI 岗位收到的全部说明，和直接改它的「怎么做」（06 §16.26） */
  aiRoles(): Promise<AiRoleView[]>;
  /** 能做的操作（10 §3.5） */
  actions(): Promise<ActionView[]>;
  /** 让不让 AI 做某一个，回来的是整份清单 */
  switchAction(id: string, on: boolean): Promise<ActionView[]>;
  saveStageBody(stage: string, body: SaveStageBodyRequest): Promise<SkillStageView>;
  setSkillStage(stage: string, body: SetSkillStageRequest): Promise<SkillStageView>;
  saveTeamAgent(body: UpdateTeamAgentRequest): Promise<TeamAgentView>;
  /** 「照哪份 Skill」里能选的：空间里的 Skill，和一份的全部版本 */
  skills(): Promise<SkillListItem[]>;
  skill(id: string): Promise<SkillDetail>;
  teamAgentStats(days?: number): Promise<TeamAgentStats>;
  /** how well the code is found (06 §16.20.1 第 44 条) */
  requestStats(days: number): Promise<RequestStats>;
}

/** 403: the page says who may see it instead of showing an error. */
export const refused = (e: unknown) => (e as { status?: number }).status === 403;

export function PageHead(p: { title: string; sub: ReactNode; children?: ReactNode }) {
  return (
    <header className="wb-head row g10">
      <div className="col grow" style={{ minWidth: 0 }}>
        <h1>{p.title}</h1>
        <div className="f12 t3" style={{ marginTop: 2 }}>
          {p.sub}
        </div>
      </div>
      {p.children}
    </header>
  );
}

/** the design's select with its menu, from ui-kit (shared with /admin) */
export { Pick } from '@cloudcraft/ui-kit';

/** Text entered in a small dialog (a name), or a confirmation when there is no field. */
export function SmallDialog(p: {
  title: string;
  body?: ReactNode;
  action: string;
  cancel: string;
  danger?: boolean;
  busy?: boolean;
  disabled?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit?: () => void;
}) {
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog wb-dlg" role="dialog" aria-modal="true" style={{ width: 460 }}>
        <span className="f18 w7">{p.title}</span>
        {p.body}
        {p.error ? <div className="wb-err">{p.error}</div> : null}
        <div className="row g10 wb-dlg-ft is-plain">
          <span className="grow" />
          {p.onSubmit ? (
            <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
              {p.cancel}
            </button>
          ) : null}
          <button
            type="button"
            className={`cc-btn cc-btn-md ${p.danger ? 'cc-btn-danger-solid' : 'cc-btn-pri'}`}
            disabled={p.busy || p.disabled}
            onClick={p.onSubmit ?? p.onClose}
          >
            {p.action}
          </button>
        </div>
      </div>
    </>
  );
}

/** The address a connector points at, from its settings. */
export const addressOf = (config: unknown) =>
  Object.values((config ?? {}) as Record<string, unknown>).find(
    (v): v is string => typeof v === 'string' && /^https?:\/\//.test(v),
  );
