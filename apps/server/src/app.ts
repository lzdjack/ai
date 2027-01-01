// HTTP entry of cc-app (docs/06 §1.2): request ids, the ApiError shape, a health check and the
// RunnerTransport (HTTPS calls and the control tunnel) and the /v1 account routes with the WebSocket
// (P2; routes → service → repo, contracts in core-protocol).
import type { AiTool } from './ai/tools.ts';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { RUNNER_FRAME_LIMIT, type ApiError } from '@cloudcraft/core-protocol';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyError, type RouteOptions } from 'fastify';
import type { Db } from './db/client.ts';
import { notifications } from './realtime/notifications.ts';
import { deviceCode } from './service/computer-service.ts';
import { relayAcross } from './service/runner-relay.ts';
import { apiErrorOf } from './routes/api-error.ts';
import { actionRoutes } from './routes/action-routes.ts';
import { accountRoutes } from './routes/account-routes.ts';
import { adminRoutes } from './routes/admin-routes.ts';
import { encryptionRoutes } from './routes/encryption-routes.ts';
import { ssoRoutes } from './routes/sso-routes.ts';
import { adminWebRoutes } from './routes/admin-web.ts';
import {
  desktopUpdateRoutes,
  desktopWebRoutes,
  filesFrom,
  mobileHostRoutes,
} from './routes/desktop-web.ts';
import { logRoutes } from './routes/log-routes.ts';
import { deliveryRoutes } from './routes/delivery-routes.ts';
import { intakeRoutes } from './routes/intake-routes.ts';
import { requestRoutes } from './routes/request-routes.ts';
import { searchRoutes } from './routes/search-routes.ts';
import { aiRoutes } from './routes/ai-routes.ts';
import { aiWaker } from './ai/wake.ts';
import { accessKeyRoutes } from './routes/access-key-routes.ts';
import { settingsRoutes } from './routes/settings-routes.ts';
import { rememberedRoutes } from './routes/remembered-routes.ts';
import { teamAgentRoutes } from './routes/team-agent-routes.ts';
import { triageRoutes } from './routes/triage-routes.ts';
import { skillRoutes } from './routes/skill-routes.ts';
import { itemKindRoutes } from './routes/item-kind-routes.ts';
import { layoutRoutes } from './routes/layout-routes.ts';
import type { ActionHost } from './actions/define.ts';
import { localVault } from './service/vault.ts';
import { oplogRoutes } from './routes/oplog-routes.ts';
import { opsRoutes } from './routes/ops-routes.ts';
import { hostRoutes } from './routes/host-routes.ts';
import { customPluginRoutes } from './routes/custom-plugin-routes.ts';
import { moduleRoutes } from './routes/module-routes.ts';
import { notifyRoutes } from './routes/notify-routes.ts';
import type { ModelProxy } from './service/model-proxy.ts';
import { OPS_DEFAULTS, type OpsSettings } from './service/ops-service.ts';
import type { OplogSettings } from './service/oplog-service.ts';
import { workflowRoutes } from './routes/workflow-routes.ts';
import { runnerRoutes } from './routes/runner-routes.ts';
import { type ComputerEgressSettings, computerRoutes } from './routes/computer-routes.ts';
import { gitProxyRoutes } from './routes/git-proxy-routes.ts';
import type { GitProxySettings } from './service/git-proxy.ts';
import { sourceRoutes } from './routes/source-routes.ts';
import { pageFiles } from './routes/static-pages.ts';
import type { SourceSettings } from './service/source-service.ts';
import type { AccountSettings } from './service/account-service.ts';
import { localeOf } from './service/i18n.ts';
import type { RunnerSettings } from './service/runner-service.ts';
import type { PluginSettings } from './service/plugin-event-service.ts';
import type { RoutineSettings } from './service/ai-routine-service.ts';
import { APP_SANDBOX_DEFAULT, type AppSandboxSettings } from './service/plugin-view-service.ts';
import { trackSource } from './service/request-source.ts';
import type { SameSettings } from './service/same-settings.ts';

export type { ApiError };

/** CC_TRUST_PROXY: comma-separated addresses, ranges or loopback; none or empty trusts nobody. */
function trustedProxies(v: string | undefined): string[] | false {
  const list = (v ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  return list.length === 0 || list.includes('none') ? false : list;
}

export function buildApp(o: {
  db: Db;
  runner: RunnerSettings;
  accounts: AccountSettings;
  sources: SourceSettings;
  /** the egress proxy (main: CC_EGRESS_*); without it a member's computer runs its sandbox offline (AC5-4c) */
  egress?: ComputerEgressSettings;
  /** where evidence files are kept (main: <CC_DATA_DIR>/evidence) */
  evidenceDir?: string;
  /** where craft build artifacts are kept (main: <CC_DATA_DIR>/artifacts) */
  artifactDir?: string;
  /** the Git proxy's mirrors and push limit (06 §16.13; main: CC_DATA_DIR, CC_GIT_PUSH_LIMIT_MB) */
  gitProxy?: GitProxySettings;
  /** recycle and log retention (main: CC_RECYCLE_KEEP_DAYS, CC_OPLOG_KEEP_DAYS) */
  layouts?: { viewTimeoutMs?: number; timeoutMs: number; maxTickets: number };
  oplog?: OplogSettings;
  /** alert thresholds of the health numbers (main: CC_OPS_*) */
  ops?: OpsSettings;
  /** the model proxy (main: over its control socket); without it 全局 AI shows it as not running */
  modelProxy?: ModelProxy;
  /** what AI sessions may call, as the model is told (main: ai/tool-set.ts); without it 给 AI 的说明 lists no tools */
  aiTools?: readonly AiTool[];
  /** putting the same problem together (main: CC_AI_SAME_*; 06 §16.22) */
  same?: SameSettings;
  /** running plugins' tools (06 §12.2); without it a call answers capability.unavailable */
  plugins?: PluginSettings;
  /** where plugin interfaces are rendered (main: CC_APP_SANDBOX_*); default 127.0.0.1:4140 */
  apps?: AppSandboxSettings;
  /** apps/web's build, served under /admin/ (main: CC_ADMIN_WEB_DIR or apps/web/dist); none: not served */
  adminWebDir?: string;
  /** the renderer's build, served at the root (main: CC_DESKTOP_WEB_DIR or apps/desktop/dist); none: not served */
  desktopWebDir?: string;
  /** the phone's host page for plugin interfaces (main: workbench-ui/dist); none: not served */
  mobileHostFile?: string;
  /** the desktop client's update feed, served under /desktop/updates/ (main: CC_DESKTOP_UPDATES_DIR); none: not served */
  desktopUpdatesDir?: string;
  /** the executor packages the enrollment command installs, under /runner/bundle/ (main: CC_RUNNER_BUNDLE_DIR); none: not served */
  runnerBundleDir?: string;
  /** routines' and the proactive check's unseen-pause threshold (main: CC_AI_ROUTINE_UNSEEN_PAUSE) */
  routines?: RoutineSettings;
  /**
   * reverse proxies whose X-Forwarded-For is believed (main: CC_TRUST_PROXY, default loopback): the
   * source address the per-IP limits count; none: the socket's own address
   */
  trustProxy?: string;
  logger?: boolean;
  /** each route as it is declared: what the API description is made from (pnpm gen, openapi.ts) */
  onRoute?: (r: RouteOptions) => void;
}) {
  const evidenceDir = o.evidenceDir ?? path.join(os.tmpdir(), 'cc-evidence');
  const artifactDir = o.artifactDir ?? path.join(os.tmpdir(), 'cc-artifacts');
  const app = Fastify({
    logger: o.logger ?? false,
    trustProxy: trustedProxies(o.trustProxy),
    requestIdHeader: 'x-request-id',
    genReqId: () => crypto.randomUUID(),
  });

  if (o.onRoute) app.addHook('onRoute', o.onRoute);
  // one id from a click to the executor log (06 §13.5)
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  trackSource(app, o.accounts);

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const send = (status: number, body: ApiError) => reply.status(status).send(body);
    const known = apiErrorOf(err, localeOf(req.headers['accept-language']));
    if (known) {
      if (known.status >= 500) req.log.error(err);
      if (known.retryAfter) reply.header('retry-after', String(known.retryAfter));
      return send(known.status, known.body);
    }
    if (err.validation) return send(400, { code: 'common.invalid_request', message: err.message });
    if (err.statusCode === 413)
      return send(413, { code: 'common.payload_too_large', message: err.message });
    // a file route asked for a folder or a hidden file: not there, and nothing for the error log
    if (err.statusCode === 403 || err.statusCode === 404)
      return send(404, { code: 'common.not_found', message: 'not found' });
    // the framework's own 4xx (broken JSON, a content type nobody reads): the caller's mistake, not ours
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500)
      return send(err.statusCode, { code: 'common.invalid_request', message: err.message });
    req.log.error(err);
    return send(500, { code: 'common.internal', message: 'internal error' });
  });

  // one WebSocket server for the client change stream, the executors' control tunnel and the computers'
  // connections; nothing any of them receives is bigger than a control frame
  app.register(websocket, { options: { maxPayload: RUNNER_FRAME_LIMIT } });
  // the process's one LISTEN connection, for the change stream, sign-outs and executor revocations
  const notes = notifications(o.db);
  app.addHook('onClose', () => notes.close());
  // calls to plugin services on executors whose tunnel this process holds (M3t)
  void relayAcross(o.db, notes, { serve: true });
  runnerRoutes(app, o.db, o.runner, o.sources, evidenceDir, artifactDir, notes);
  gitProxyRoutes(
    app,
    o.db,
    o.sources,
    o.gitProxy ?? {
      cacheDir: path.join(os.tmpdir(), 'cc-git-proxy'),
      pushLimit: 512 * 1024 * 1024,
    },
  );
  const host: ActionHost = {
    db: o.db,
    accounts: o.accounts,
    vault: localVault(o.db, o.sources, o.plugins),
    connectors: o.sources.connectors,
    plugins: o.plugins,
    joining: o.accounts,
    oplog: o.oplog,
    attention: o.routines?.attention,
    modules: o.sources,
    deviceCode: (who) => deviceCode(o.sources.masterKey, who),
    ...(o.modelProxy ? { proxy: o.modelProxy } : {}),
    ...(o.same ? { find: { same: o.same } } : {}),
  };
  accountRoutes(app, host, o.accounts, notes);
  adminRoutes(app, o.db, o.accounts);
  ssoRoutes(app, o.db, { accounts: o.accounts, masterKey: o.sources.masterKey });
  encryptionRoutes(app, o.db, o.accounts, o.sources.masterKey);
  pageFiles(app);
  if (o.adminWebDir && !adminWebRoutes(app, o.adminWebDir))
    app.log.warn(
      { dir: o.adminWebDir },
      '/admin page not built; run pnpm --filter @cloudcraft/web build',
    );
  const apps = o.apps ?? APP_SANDBOX_DEFAULT;
  if (o.desktopWebDir && !desktopWebRoutes(app, o.desktopWebDir, apps.url))
    app.log.warn(
      { dir: o.desktopWebDir },
      'workbench page not built; run pnpm --filter @cloudcraft/desktop build',
    );
  if (o.desktopUpdatesDir) desktopUpdateRoutes(app, o.desktopUpdatesDir);
  if (o.runnerBundleDir) filesFrom(app, '/runner/bundle/', o.runnerBundleDir);
  if (o.mobileHostFile && !mobileHostRoutes(app, o.mobileHostFile, apps.url))
    app.log.warn(
      { file: o.mobileHostFile },
      'phone host page not built; run pnpm --filter @cloudcraft/workbench-ui build',
    );
  const waker = aiWaker(o.db);
  accessKeyRoutes(app, o.db, o.accounts, waker);
  sourceRoutes(app, host, o.accounts, o.sources, evidenceDir, o.modelProxy);
  deliveryRoutes(app, host, o.accounts, o.sources);
  logRoutes(app, host, o.accounts);
  moduleRoutes(app, host, o.accounts, o.sources, o.plugins, apps, o.modelProxy);
  customPluginRoutes(app, host, o.accounts, o.sources);
  hostRoutes(app, o.db, evidenceDir, o.sources, o.plugins);
  intakeRoutes(app, host, o.accounts, o.sources);
  requestRoutes(app, host, o.accounts, evidenceDir);
  itemKindRoutes(app, host, o.accounts);
  searchRoutes(app, o.db, o.accounts);
  workflowRoutes(app, host, o.accounts);
  skillRoutes(app, host, o.accounts, o.sources, o.aiTools ?? []);
  const layoutDeps = {
    ...host,
    plugins: o.plugins,
    evidenceDir,
    ...o.layouts,
  };
  layoutRoutes(app, o.accounts, layoutDeps);
  actionRoutes(app, o.accounts, layoutDeps);
  oplogRoutes(app, host, o.accounts, o.oplog);
  opsRoutes(app, o.db, o.accounts, o.ops ?? { ...OPS_DEFAULTS, dataDir: evidenceDir });
  notifyRoutes(app, host, o.accounts);
  settingsRoutes(app, host, o.accounts, o.sources, waker, o.modelProxy);
  teamAgentRoutes(app, host, o.accounts);
  rememberedRoutes(app, host, o.accounts);
  triageRoutes(app, host, o.accounts);

  aiRoutes(app, host, o.accounts, waker, o.sources, o.routines, layoutDeps);
  computerRoutes(app, host, o.accounts, o.sources.masterKey, notes, o.egress);

  app.get('/healthz', async () => {
    await o.db.pool.query('select 1');
    return { ok: true };
  });

  return app;
}
