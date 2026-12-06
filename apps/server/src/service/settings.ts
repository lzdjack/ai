// Account settings from the unified config (docs/07 §4.5).
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from '@cloudcraft/config';
import type { AccountSettings } from './account-service.ts';
import type { OpsSettings } from './ops-service.ts';
import { smtpMailer } from './mailer.ts';
import { modelProxy } from './model-proxy.ts';
import type { PushSettings } from './push-channels.ts';
import type { PluginSettings } from './plugin-event-service.ts';
import type { AppSandboxSettings } from './plugin-view-service.ts';
import { loadConnectors, loadModules, loadService } from './plugins.ts';
import type { SecondReviewSettings } from './second-review-service.ts';
import type { SourceSettings } from './source-service.ts';

export function accountSettings(c: Config, over: Partial<AccountSettings> = {}): AccountSettings {
  return {
    authSecret: c.CC_AUTH_SECRET,
    otpPepper: c.CC_OTP_PEPPER,
    rateLimitPerHour: c.CC_AUTH_RATE_LIMIT_PER_HOUR,
    mailer: smtpMailer({
      host: c.CC_SMTP_HOST,
      port: c.CC_SMTP_PORT,
      from: 'CloudCraft <no-reply@cloudcraft.local>',
    }),
    publicUrl: c.CC_PUBLIC_URL ?? `http://127.0.0.1:${c.CC_APP_PORT}`,
    deployMode: c.CC_DEPLOY_MODE,
    registerMode: c.CC_REGISTER_MODE,
    smtpEnabled: c.CC_SMTP_ENABLED,
    adminSessionHours: c.CC_ADMIN_SESSION_HOURS,
    auditExportMax: c.CC_AUDIT_EXPORT_MAX_ROWS,
    dnsServers: c.CC_DNS_SERVERS?.split(',')
      .map((x) => x.trim())
      .filter(Boolean),
    ...over,
  };
}

/**
 * Master key of the credential store (locally the dev key dev:up creates, 07 §4.5), the connectors and
 * plugins of the integrations service (CC_INTEGRATIONS_MCP_URL) and the theme plugins in
 * CC_THEME_PLUGINS.
 */
export async function sourceSettings(c: Config): Promise<SourceSettings> {
  const loaded = c.CC_INTEGRATIONS_MCP_URL
    ? await loadService(
        { url: c.CC_INTEGRATIONS_MCP_URL, token: c.CC_INTEGRATIONS_MCP_TOKEN ?? null },
        c.CC_INTEGRATIONS_TIMEOUT_MS,
      )
    : null;
  const keyFile = path.join(c.CC_DATA_DIR, 'keys', 'dev-master.key');
  return {
    masterKey: Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64'),
    connectors: loadConnectors(loaded?.connectors),
    modules: await loadModules(
      c.CC_THEME_PLUGINS.split(',')
        .map((x) => x.trim())
        .filter(Boolean),
      loaded?.service,
    ),
    ...(loaded ? { integrations: loaded.service } : {}),
    moduleSnapshotDays: c.CC_MODULE_SNAPSHOT_DAYS,
    marketSyncHours: c.CC_MARKET_SYNC_HOURS,
    artifactLinkBase: c.CC_PUBLIC_URL ?? `http://127.0.0.1:${c.CC_APP_PORT}`,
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

/** The second look at deliveries (06 §5.7 item 6). */
export const secondReviewSettings = (c: Config): SecondReviewSettings => ({
  model: c.CC_REVIEW_MODEL ?? null,
  timeoutMs: c.CC_REVIEW_TIMEOUT_SECONDS * 1000,
  proxy: modelProxy(path.join(c.CC_DATA_DIR, 'run', 'llm-proxy.sock')),
  evidenceDir: path.join(c.CC_DATA_DIR, 'evidence'),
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
  };
}

/** Where phone pushes go (06 §3.7, §13.6 item 4); a channel without an address pushes nothing. */
export const pushSettings = (c: Config): PushSettings => ({
  ...(c.CC_PUSH_APNS_URL ? { apnsUrl: c.CC_PUSH_APNS_URL } : {}),
  apnsTopic: c.CC_PUSH_APNS_TOPIC,
  ...(c.CC_PUSH_APNS_AUTH ? { apnsAuth: c.CC_PUSH_APNS_AUTH } : {}),
  ...(c.CC_PUSH_FCM_URL ? { fcmUrl: c.CC_PUSH_FCM_URL } : {}),
  ...(c.CC_PUSH_FCM_AUTH ? { fcmAuth: c.CC_PUSH_FCM_AUTH } : {}),
  timeoutMs: c.CC_PUSH_TIMEOUT_MS,
});
