// Account settings from the unified config (docs/07 §4.5).
import { AI_WORKER_DEFAULTS, type AiWorkerSettings } from '../ai/settings.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { llmProxySocket, type Config } from '@cloudcraft/config';
import type { ComputerIsolation } from '@cloudcraft/core-protocol';
import type { AccountSettings, Joining } from './account-service.ts';
import type { ComputerToolSettings } from '../ai/computer-tools.ts';
import type { LogLookupSettings } from '../ai/log-tools.ts';
import type { ServerComputers } from './computer-service.ts';
import {
  dockerIsolation,
  dockerRuntime,
  type DockerProviderSettings,
} from '@cloudcraft/docker-sandbox';
import type { K8sProviderSettings } from './k8s-provider.ts';
import { extraCaOf, type EgressProxySettings } from './egress-proxy.ts';
import { ENV_CONTROLLER_DEFAULTS, type EnvControllerSettings } from './env-controller.ts';
import type { OplogSettings } from './oplog-service.ts';
import type { OpsSettings } from './ops-service.ts';
import type { RoutineSettings } from './ai-routine-service.ts';
import type { WaitSettings } from './wait-service.ts';
import { smtpMailer, smtpSecurity, type SmtpOptions } from './mailer.ts';
import { modelProxy } from './model-proxy.ts';
import type { ApnsKey, PushSettings } from './push-channels.ts';
import type { PluginSettings } from './plugin-event-service.ts';
import type { AppSandboxSettings } from './plugin-view-service.ts';
import { kernelConnectors } from './plugins.ts';
import type { LearningLimits, LearningSettings } from './learning-service.ts';
import type { OfferLimits } from './offer-service.ts';
import type { SecondReviewSettings } from './second-review-service.ts';
import type { ModuleSettings } from './module-service.ts';
import type { SourceSettings } from './source-service.ts';
import type { SameSettings } from './same-settings.ts';
import type { CodeLookSettings } from '../ai/code-tools.ts';
import type { FindCodeSettings } from './find-code-service.ts';
import type { TriageSettings } from './triage-service.ts';

/** The mail server codes go out through (CC_SMTP_*). */
export const smtpOptions = (c: Config): SmtpOptions => ({
  host: c.CC_SMTP_HOST,
  port: c.CC_SMTP_PORT,
  from: c.CC_SMTP_FROM ?? 'CloudCraft <no-reply@cloudcraft.local>',
  security: c.CC_SMTP_SECURITY ?? smtpSecurity(c.CC_SMTP_HOST, c.CC_SMTP_PORT),
  timeoutMs: c.CC_SMTP_TIMEOUT_MS,
  ...(c.CC_SMTP_USER && c.CC_SMTP_PASSWORD
    ? { login: { user: c.CC_SMTP_USER, password: c.CC_SMTP_PASSWORD } }
    : {}),
});

/** 加入空间、改密码要用的几项；AI 进程也要，那里没有签名用的密钥 */
export const joiningSettings = (c: Config): Joining => ({
  smtpEnabled: c.CC_SMTP_ENABLED,
  rateLimitPerHour: c.CC_AUTH_RATE_LIMIT_PER_HOUR,
  ipRateLimitPerHour: c.CC_AUTH_IP_RATE_LIMIT_PER_HOUR,
  domainJoin: {
    requestDays: c.CC_DOMAIN_JOIN_REQUEST_DAYS,
    retryDays: c.CC_DOMAIN_JOIN_RETRY_DAYS,
  },
});
export const oplogSettings = (c: Config): OplogSettings => ({
  recycleDays: c.CC_RECYCLE_KEEP_DAYS,
  keepDays: c.CC_OPLOG_KEEP_DAYS,
});

export function accountSettings(c: Config, over: Partial<AccountSettings> = {}): AccountSettings {
  return {
    authSecret: c.CC_AUTH_SECRET,
    otpPepper: c.CC_OTP_PEPPER,
    ...joiningSettings(c),
    loginLock: { failures: c.CC_LOGIN_LOCK_FAILURES, minutes: c.CC_LOGIN_LOCK_MINUTES },
    mailer: smtpMailer(smtpOptions(c)),
    publicUrl: c.CC_PUBLIC_URL ?? `http://127.0.0.1:${c.CC_APP_PORT}`,
    deploymentUrl: c.CC_PUBLIC_URL ?? null,
    deployMode: c.CC_DEPLOY_MODE,
    registerMode: c.CC_REGISTER_MODE,
    adminSessionHours: c.CC_ADMIN_SESSION_HOURS,
    auditExportMax: c.CC_AUDIT_EXPORT_MAX_ROWS,
    groupInviteDays: c.CC_GROUP_INVITE_DAYS,
    accessKeyIdleDays: c.CC_ACCESS_KEY_IDLE_DAYS,
    ssoAllowHttp: c.CC_SSO_ALLOW_HTTP,
    dnsServers: c.CC_DNS_SERVERS?.split(',')
      .map((x) => x.trim())
      .filter(Boolean),
    ...over,
  };
}

/** 插件卸载后留多久、一次调用最多多久、外部市场多久读一次 */
export const moduleSettings = (c: Config): ModuleSettings => ({
  moduleSnapshotDays: c.CC_MODULE_SNAPSHOT_DAYS,
  callTimeoutMs: c.CC_PLUGIN_STEP_TIMEOUT_MS,
  marketSyncHours: c.CC_MARKET_SYNC_HOURS,
});

/**
 * Master key of the credential store (the key file dev:up and prod:up create, 07 §4.5), the core's own
 * connectors, and the deployment's market (CC_PLUGIN_MARKET, 06 §12.7 第 5 条): every other plugin comes
 * from a market and is installed like any.
 */
export function sourceSettings(c: Config): SourceSettings {
  const keyFile = path.join(c.CC_DATA_DIR, 'keys', 'master.key');
  return {
    masterKey: Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64'),
    connectors: kernelConnectors(),
    presetMarket: c.CC_PLUGIN_MARKET.trim() || null,
    ...moduleSettings(c),
    artifactLinkBase: c.CC_PUBLIC_URL ?? `http://127.0.0.1:${c.CC_APP_PORT}`,
    repoGroups: {
      maxPages: c.CC_REPO_GROUPS_MAX_PAGES,
      atOnce: c.CC_REPO_GROUPS_CONCURRENCY,
      waitMs: c.CC_REPO_GROUPS_WAIT_SECONDS * 1000,
    },
    codeSearch: {
      dir: path.join(c.CC_DATA_DIR, 'code-cache'),
      waitMs: c.CC_CODE_SEARCH_WAIT_SECONDS * 1000,
      refreshMs: c.CC_CODE_REFRESH_MINUTES * 60_000,
    },
  };
}

/** How plugins are handed events, and where they reach the Host API (06 §12.3). */
export const pluginSettings = (c: Config): PluginSettings => ({
  hostUrl: `http://127.0.0.1:${c.CC_APP_PORT}/v1/host`,
  ...(c.CC_HOST_PUBLIC_URL ? { hostPublicUrl: c.CC_HOST_PUBLIC_URL.replace(/\/+$/, '') } : {}),
  timeoutMs: c.CC_PLUGIN_TIMEOUT_MS,
  attempts: c.CC_PLUGIN_EVENT_ATTEMPTS,
  retrySeconds: c.CC_PLUGIN_RETRY_SECONDS,
  concurrency: c.CC_PLUGIN_CONCURRENCY,
  stepTimeoutMs: c.CC_PLUGIN_STEP_TIMEOUT_MS,
  stepAttempts: c.CC_PLUGIN_STEP_ATTEMPTS,
  chatWaitMs: c.CC_PLUGIN_CHAT_WAIT_MS,
});

/** Where plugin interfaces are rendered (06 §12.2 「两种渲染」). */
export const appSandboxSettings = (c: Config): AppSandboxSettings => ({
  url: c.CC_APP_SANDBOX_URL ?? `http://{id}.apps.localhost:${c.CC_APP_SANDBOX_PORT}/`,
  maxBytes: c.CC_PLUGIN_APP_MAX_KB * 1024,
});

/** The origins the workbench is opened from, the only ones that may frame the sandbox page. */
export function appSandboxHosts(c: Config): string[] {
  const local = [c.CC_APP_PORT, c.CC_WEB_PORT].flatMap((p) => [
    `http://127.0.0.1:${p}`,
    `http://localhost:${p}`,
  ]);
  return [...new Set([...(c.CC_PUBLIC_URL ? [new URL(c.CC_PUBLIC_URL).origin] : []), ...local])];
}

/** AI 同事的定时和主动检查（06 §16.2 D13）。 */
export const routineSettings = (c: Config): RoutineSettings => ({
  unseenPause: c.CC_AI_ROUTINE_UNSEEN_PAUSE,
  attention: {
    idleHours: c.CC_AI_ATTENTION_IDLE_HOURS,
    failedCollects: c.CC_AI_ATTENTION_FAILED_COLLECTS,
  },
});

/** 登记等待的上限（10 §17.13 第 22 条）。 */
export const waitSettings = (c: Config): WaitSettings => ({
  defaultHours: c.CC_AI_WAIT_DEFAULT_HOURS,
  maxHours: c.CC_AI_WAIT_MAX_HOURS,
  perSession: c.CC_AI_WAIT_PER_SESSION,
});

/** The second look at deliveries (06 §5.7 item 6). */
export const secondReviewSettings = (c: Config): SecondReviewSettings => ({
  model: c.CC_REVIEW_MODEL ?? null,
  timeoutMs: c.CC_REVIEW_TIMEOUT_SECONDS * 1000,
  proxy: modelProxy(llmProxySocket(c)),
  evidenceDir: path.join(c.CC_DATA_DIR, 'evidence'),
});

/** 从打回里学（06 §16.20.1 第 26 条）：和第二次复核一样，一次问完，等同样久 */
export const learningSettings = (c: Config): LearningSettings => ({
  proxy: modelProxy(llmProxySocket(c)),
  timeoutMs: c.CC_REVIEW_TIMEOUT_SECONDS * 1000,
});
export const learningLimits = (c: Config): LearningLimits => ({
  windowDays: c.CC_LEARNING_WINDOW_DAYS,
  minSame: c.CC_LEARNING_MIN_SAME,
  quietDays: c.CC_LEARNING_QUIET_DAYS,
  dailyTokens: c.CC_LEARNING_DAILY_TOKENS,
});
export const offerLimits = (c: Config): OfferLimits => ({
  shareItems: c.CC_LEARNING_SHARE_AFTER_ITEMS,
  shareDays: c.CC_LEARNING_SHARE_AFTER_DAYS,
  skillItems: c.CC_LEARNING_SKILL_AFTER_ITEMS,
});

/** Alert thresholds of the operations metrics (06 §13.5). */
export function opsSettings(c: Config): OpsSettings {
  return {
    dataDir: c.CC_DATA_DIR,
    watchMinutes: c.CC_OPS_WATCH_MINUTES,
    queueMax: c.CC_OPS_QUEUE_MAX,
    queueWaitMaxSeconds: c.CC_OPS_QUEUE_WAIT_MAX_SECONDS,
    roundMaxSeconds: c.CC_OPS_ROUND_MAX_SECONDS,
    checkFailureMax: c.CC_OPS_CHECK_FAILURE_MAX,
    replayPassMin: c.CC_OPS_REPLAY_PASS_MIN,
    minSamples: c.CC_OPS_MIN_SAMPLES,
    streamLagMaxSeconds: c.CC_OPS_STREAM_LAG_MAX_SECONDS,
    diskFreeMin: c.CC_OPS_DISK_FREE_MIN,
    memoryFreeMin: c.CC_OPS_MEMORY_FREE_MIN,
    backup: {
      dir: c.CC_BACKUP_DIR ?? path.join(c.CC_DATA_DIR, 'backups'),
      maxHours: c.CC_OPS_BACKUP_MAX_HOURS,
      copyMaxHours: c.CC_OPS_BACKUP_COPY_MAX_HOURS,
      drillMaxDays: c.CC_OPS_BACKUP_DRILL_MAX_DAYS,
    },
  };
}

/**
 * Apple's push key (the .p8 from the developer account) at <data>/keys/apns.p8, with its key and team
 * ids; none of the three, none (the stand-in takes no token). Half of it is a mistake worth stopping on.
 */
function apnsKey(c: Config): ApnsKey | undefined {
  const file = path.join(c.CC_DATA_DIR, 'keys', 'apns.p8');
  const has = fs.existsSync(file);
  if (!c.CC_PUSH_APNS_KEY_ID && !c.CC_PUSH_APNS_TEAM_ID && !has) return undefined;
  if (!c.CC_PUSH_APNS_KEY_ID || !c.CC_PUSH_APNS_TEAM_ID || !has)
    throw new Error(
      `APNs push key incomplete: ${file}, CC_PUSH_APNS_KEY_ID and CC_PUSH_APNS_TEAM_ID go together (none of them to sign no tokens)`,
    );
  return {
    keyId: c.CC_PUSH_APNS_KEY_ID,
    teamId: c.CC_PUSH_APNS_TEAM_ID,
    privateKey: crypto.createPrivateKey(fs.readFileSync(file, 'utf8')),
  };
}

/** Where phone pushes go (06 §3.7, §13.6 item 4); a channel without an address pushes nothing. */
export const pushSettings = (c: Config): PushSettings => {
  const key = c.CC_PUSH_APNS_URL ? apnsKey(c) : undefined;
  return {
    ...(c.CC_PUSH_APNS_URL ? { apnsUrl: c.CC_PUSH_APNS_URL } : {}),
    apnsTopic: c.CC_PUSH_APNS_TOPIC,
    ...(key ? { apnsKey: key } : {}),
    ...(c.CC_PUSH_FCM_URL ? { fcmUrl: c.CC_PUSH_FCM_URL } : {}),
    ...(c.CC_PUSH_FCM_AUTH ? { fcmAuth: c.CC_PUSH_FCM_AUTH } : {}),
    timeoutMs: c.CC_PUSH_TIMEOUT_MS,
  };
};

/** Limits of the AI session workers (06 §16.4). */
export const aiWorkerSettings = (c: Config): AiWorkerSettings => ({
  ...AI_WORKER_DEFAULTS,
  slots: { talk: c.CC_AI_SLOTS, work: c.CC_AI_WORK_SLOTS },
  leaseMs: c.CC_AI_LEASE_SECONDS * 1000,
  stopAnswerMs: c.CC_AI_STOP_ANSWER_MS,
  turnMs: c.CC_AI_TURN_MINUTES * 60_000,
  taskTurnMs: c.CC_AI_TASK_TURN_MINUTES * 60_000,
  triageTurnMs: c.CC_TRIAGE_TURN_TIMEOUT_SEC * 1000,
  maxTurns: c.CC_AI_TURN_STEPS,
  triageMaxModelCalls: c.CC_TRIAGE_MAX_MODEL_CALLS,
  findTurnMs: c.CC_AI_FIND_TIMEOUT_MS,
  sameTurnMs: c.CC_AI_SAME_TIMEOUT_MS,
  // 搜索以外还要看条目、相似单、截图，读几段，交结果
  findMaxModelCalls: c.CC_AI_FIND_MAX_SEARCHES + c.CC_TRIAGE_MAX_MODEL_CALLS,
  sameCallFailures: c.CC_AI_SAME_CALL_FAILURES,
  taskResumeMax: c.CC_AI_TASK_RESUME_MAX,
  modelCallMs: c.CC_AI_MODEL_TIMEOUT_SECONDS * 1000,
  toolCallMs: c.CC_AI_TOOL_TIMEOUT_SECONDS * 1000,
  reviewMs: c.CC_AI_REVIEW_TIMEOUT_SECONDS * 1000,
  modelRetries: c.CC_AI_MODEL_RETRIES,
  approvalMs: {
    foreground: c.CC_AI_APPROVAL_MINUTES * 60_000,
    background: c.CC_AI_APPROVAL_BACKGROUND_MINUTES * 60_000,
  },
  contextWindow: c.CC_AI_CONTEXT_WINDOW,
  maxOutputTokens: c.CC_AI_MAX_OUTPUT,
  keepRecentTokens: c.CC_AI_KEEP_RECENT_TOKENS,
  compactAheadTokens: c.CC_AI_COMPACT_AHEAD_TOKENS,
  memoryItems: c.CC_AI_MEMORY_ITEMS,
  lessonItems: c.CC_AI_LESSON_ITEMS,
  askedTickets: c.CC_AI_ASKED_TICKETS,
  askedActions: c.CC_AI_ASKED_ACTIONS,
});

/** 团队同事收单分诊的系统上限（06 §16.18.13）。 */
export const triageSettings = (c: Config): TriageSettings => ({
  turnTimeoutSec: c.CC_TRIAGE_TURN_TIMEOUT_SEC,
  maxModelCalls: c.CC_TRIAGE_MAX_MODEL_CALLS,
  maxResubmit: c.CC_TRIAGE_MAX_RESUBMIT,
  failureStreak: c.CC_TRIAGE_FAILURE_STREAK,
  notifyIntervalMin: c.CC_TRIAGE_NOTIFY_INTERVAL_MIN,
});

/** 对话里看代码的上限（10 §17.16 第 16 条）。 */
export const codeLookSettings = (c: Config): CodeLookSettings => ({
  maxSearches: c.CC_AI_CODE_MAX_SEARCHES,
  maxReads: c.CC_AI_CODE_MAX_READS,
});

/** 自己找代码的上限（06 §16.20.1 第 35、44 条）。 */
export const findCodeSettings = (c: Config): FindCodeSettings => ({
  timeoutMs: c.CC_AI_FIND_TIMEOUT_MS,
  maxRepos: c.CC_AI_FIND_MAX_REPOS,
  maxSearches: c.CC_AI_FIND_MAX_SEARCHES,
  dailyTokens: c.CC_AI_FIND_DAILY_TOKENS,
  maxMoves: c.CC_AI_FIND_MAX_MOVES,
  maxRunning: c.CC_AI_FIND_MAX_RUNNING,
  maxResubmit: c.CC_TRIAGE_MAX_RESUBMIT,
  same: sameSettings(c),
});

/** AI 查服务器日志的上限（06 §16.23.1 第 16、17 条）。 */
export const logLookupSettings = (c: Config): LogLookupSettings => ({
  maxHours: c.CC_LOG_LOOKUP_MAX_HOURS,
  perRound: c.CC_LOG_LOOKUPS_PER_ROUND,
  maxItems: c.CC_LOG_LOOKUP_MAX_ITEMS,
});

/** 同一个问题只修一遍的上限（06 §16.22 第 45 条）。 */
export const sameSettings = (c: Config): SameSettings => ({
  days: c.CC_AI_SAME_DAYS,
  max: c.CC_AI_SAME_MAX,
  timeoutMs: c.CC_AI_SAME_TIMEOUT_MS,
  tellMax: c.CC_AI_SAME_TELL_MAX,
  dailyTokens: c.CC_AI_FIND_DAILY_TOKENS,
});

/** 服务端电脑由谁提供：docker（单机）、k8s（客户的 K8s）；none 时只有成员自己的电脑 */
export type ProviderSettings =
  { kind: 'docker'; docker: DockerProviderSettings } | { kind: 'k8s'; k8s: K8sProviderSettings };

/** 服务端电脑（CC_COMPUTER_*，docs/06 §16.8、§16.14）：提供方、槽位、规格、休眠和回收；provider 为 none 时只有成员自己的电脑 */
export function computerSettings(c: Config): {
  provider: ProviderSettings | null;
  controller: EnvControllerSettings;
  tools: ComputerToolSettings;
  egress: EgressProxySettings;
} {
  const executorDir =
    c.CC_COMPUTER_EXECUTOR_DIR ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const provider: ProviderSettings | null =
    c.CC_COMPUTER_PROVIDER === 'docker'
      ? { kind: 'docker', docker: { runtime: c.CC_COMPUTER_DOCKER_RUNTIME, executorDir } }
      : c.CC_COMPUTER_PROVIDER === 'k8s'
        ? {
            kind: 'k8s',
            k8s: {
              runtime: c.CC_COMPUTER_K8S_RUNTIME,
              runtimeClass: c.CC_COMPUTER_K8S_RUNTIME_CLASS ?? null,
              namespace: c.CC_COMPUTER_K8S_NAMESPACE,
              context: c.CC_COMPUTER_K8S_CONTEXT ?? null,
              image: c.CC_COMPUTER_K8S_IMAGE ?? null,
              diskGb: c.CC_COMPUTER_K8S_DISK_GB,
              storageClass: c.CC_COMPUTER_K8S_STORAGE_CLASS ?? null,
              executorDir,
            },
          }
        : null;
  const light = { memoryMb: c.CC_COMPUTER_LIGHT_MEMORY_MB, cpus: 1 };
  const build = { memoryMb: c.CC_COMPUTER_BUILD_MEMORY_MB, cpus: 2 };
  return {
    provider,
    controller: {
      ...ENV_CONTROLLER_DEFAULTS,
      gatewayUrl: c.CC_COMPUTER_GATEWAY_URL ?? `http://host.docker.internal:${c.CC_APP_PORT}`,
      egressAddress: c.CC_COMPUTER_EGRESS_ADDRESS ?? `host.docker.internal:${c.CC_EGRESS_PORT}`,
      slots: {
        personal: c.CC_COMPUTER_SLOTS_PERSONAL,
        task: c.CC_COMPUTER_SLOTS_TASK,
        verify: c.CC_COMPUTER_SLOTS_VERIFY,
        scratch: c.CC_COMPUTER_SLOTS_SCRATCH,
      },
      spec: { personal: light, scratch: light, task: build, verify: build },
      idleMs: {
        personal: c.CC_COMPUTER_IDLE_MINUTES_PERSONAL * 60_000,
        task: c.CC_COMPUTER_IDLE_MINUTES_TASK * 60_000,
        scratch: c.CC_COMPUTER_IDLE_MINUTES_SCRATCH * 60_000,
      },
      keepDays: {
        personal: c.CC_COMPUTER_KEEP_DAYS_PERSONAL,
        task: c.CC_COMPUTER_KEEP_DAYS_TASK,
        scratch: c.CC_COMPUTER_KEEP_DAYS_SCRATCH,
        verify: c.CC_COMPUTER_KEEP_DAYS_VERIFY,
      },
      noticeDays: c.CC_COMPUTER_EXPIRY_NOTICE_DAYS,
      runnerMemoryMax: c.CC_COMPUTER_RUNNER_MEMORY_MAX_PERCENT / 100,
    },
    tools: {
      offlineWaitMs: c.CC_COMPUTER_OFFLINE_WAIT_SECONDS * 1000,
      leaseMs: c.CC_COMPUTER_LEASE_SECONDS * 1000,
      servers: provider && serversOf(c, provider),
    },
    egress: {
      host: c.CC_EGRESS_HOST,
      port: c.CC_EGRESS_PORT,
      extraCaPem: extraCaOf(c.CC_EGRESS_EXTRA_CA),
    },
  };
}

/**
 * 服务端电脑记什么隔离程度、给谁用：托管时电脑不是 microVM，只给内部试点的几个空间（06 §16.14「托管对外开放前
 * 必须 microVM，不可降级」）；自部署不限。Docker 的运行时是 auto 时，隔离程度按这台机器实际会用的算
 */
export function serversOf(c: Config, p: ProviderSettings): ServerComputers {
  const pilots = c.CC_COMPUTER_PILOT_WORKSPACES.split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const fixed = isolationOf(p);
  const pick = dockerRuntime('auto');
  return {
    provider: p.kind,
    isolation: fixed ? async () => fixed : () => pick().then(dockerIsolation),
    pilots: c.CC_DEPLOY_MODE === 'saas' ? new Set(pilots) : null,
  };
}

/** 这种提供方的电脑隔离到什么程度（记在电脑上，界面照着写）；Docker 的 auto 要查过才知道，这里是 null */
export function isolationOf(p: ProviderSettings): ComputerIsolation | null {
  if (p.kind === 'docker')
    return p.docker.runtime === 'auto' ? null : dockerIsolation(p.docker.runtime);
  return p.k8s.runtime === 'gvisor' ? 'gvisor' : p.k8s.runtime === 'kata' ? 'microvm' : 'container';
}
