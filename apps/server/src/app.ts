// HTTP entry of cc-app (docs/06 §1.2): request ids, the ApiError shape, a health check and the
// RunnerTransport routes (E1) and the /v1 account routes with the WebSocket (P2; routes → service →
// repo, contracts in core-protocol).
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { ApiError } from '@cloudcraft/core-protocol';
import Fastify, { type FastifyError, type RouteOptions } from 'fastify';
import { LeaseLostError, RunnerAuthError, type Db } from './db/client.ts';
import { NotFoundError, RevConflictError } from './db/write.ts';
import { accountRoutes } from './routes/account-routes.ts';
import { adminRoutes } from './routes/admin-routes.ts';
import { adminWebRoutes } from './routes/admin-web.ts';
import { desktopUpdateRoutes, desktopWebRoutes, mobileHostRoutes } from './routes/desktop-web.ts';
import { deliveryRoutes } from './routes/delivery-routes.ts';
import { intakeRoutes } from './routes/intake-routes.ts';
import { assistantRoutes } from './routes/assistant-routes.ts';
import { settingsRoutes } from './routes/settings-routes.ts';
import { skillRoutes } from './routes/skill-routes.ts';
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
import { sourceRoutes } from './routes/source-routes.ts';
import type { SourceSettings } from './service/source-service.ts';
import type { AccountSettings } from './service/account-service.ts';
import { ApiFailure } from './service/errors.ts';
import { hasText, localeOf, tr } from './service/i18n.ts';
import { OutputTooLargeError, type RunnerSettings } from './service/runner-service.ts';
import type { PluginSettings } from './service/plugin-event-service.ts';
import { APP_SANDBOX_DEFAULT, type AppSandboxSettings } from './service/plugin-view-service.ts';

export type { ApiError };

export function buildApp(o: {
  db: Db;
  runner: RunnerSettings;
  accounts: AccountSettings;
  sources: SourceSettings;
  /** where evidence files are kept (main: <CC_DATA_DIR>/evidence) */
  evidenceDir?: string;
  /** where craft build artifacts are kept (main: <CC_DATA_DIR>/artifacts) */
  artifactDir?: string;
  /** recycle and log retention (main: CC_RECYCLE_KEEP_DAYS, CC_OPLOG_KEEP_DAYS) */
  oplog?: OplogSettings;
  /** alert thresholds of the health numbers (main: CC_OPS_*) */
  ops?: OpsSettings;
  /** the model proxy (main: over its control socket); without it 全局 AI shows it as not running */
  modelProxy?: ModelProxy;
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
  logger?: boolean;
  /** each route as it is declared: what the API description is made from (pnpm gen, openapi.ts) */
  onRoute?: (r: RouteOptions) => void;
}) {
  const evidenceDir = o.evidenceDir ?? path.join(os.tmpdir(), 'cc-evidence');
  const artifactDir = o.artifactDir ?? path.join(os.tmpdir(), 'cc-artifacts');
  const app = Fastify({
    logger: o.logger ?? false,
    requestIdHeader: 'x-request-id',
    genReqId: () => crypto.randomUUID(),
  });

  if (o.onRoute) app.addHook('onRoute', o.onRoute);
  // one id from a click to the executor log (06 §13.5)
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const send = (status: number, body: ApiError) => reply.status(status).send(body);
    if (err instanceof ApiFailure) {
      if (err.retryAfter) reply.header('retry-after', String(err.retryAfter));
      const key = `error.${err.code}`;
      return send(err.status, {
        code: err.code,
        // a text may name what the failure carries ({branch}, {error_raw})
        message: hasText(key)
          ? tr(
              key,
              err.data as Record<string, string> | undefined,
              localeOf(req.headers['accept-language']),
            )
          : err.code,
        ...(err.data === undefined ? {} : { data: err.data }),
      });
    }
    if (err instanceof NotFoundError) return send(404, { code: err.code, message: err.message });
    if (err instanceof RevConflictError)
      return send(409, { code: err.code, message: err.message, data: { rev: err.currentRev } });
    if (err instanceof RunnerAuthError) return send(401, { code: err.code, message: err.message });
    if (err instanceof LeaseLostError)
      return send(409, { code: 'runner.lease_lost', message: err.message });
    if (err instanceof OutputTooLargeError)
      return send(413, { code: err.code, message: err.message });
    if (err.validation) return send(400, { code: 'common.invalid_request', message: err.message });
    if (err.statusCode === 413)
      return send(413, { code: 'common.payload_too_large', message: err.message });
    req.log.error(err);
    return send(500, { code: 'common.internal', message: 'internal error' });
  });

  runnerRoutes(app, o.db, o.runner, o.sources, evidenceDir, artifactDir);
  accountRoutes(app, o.db, o.accounts);
  adminRoutes(app, o.db, o.accounts);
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
  if (o.mobileHostFile && !mobileHostRoutes(app, o.mobileHostFile, apps.url))
    app.log.warn(
      { file: o.mobileHostFile },
      'phone host page not built; run pnpm --filter @cloudcraft/workbench-ui build',
    );
  sourceRoutes(app, o.db, o.accounts, o.sources, evidenceDir);
  deliveryRoutes(app, o.db, o.accounts, o.sources);
  moduleRoutes(app, o.db, o.accounts, o.sources, o.plugins, apps);
  customPluginRoutes(app, o.db, o.accounts, o.sources);
  hostRoutes(app, o.db, evidenceDir, o.sources.connectors);
  intakeRoutes(app, o.db, o.accounts, o.sources);
  workflowRoutes(app, o.db, o.accounts);
  skillRoutes(app, o.db, o.accounts, o.sources, o.modelProxy);
  oplogRoutes(app, o.db, o.accounts, o.oplog);
  opsRoutes(app, o.db, o.accounts, o.ops ?? { ...OPS_DEFAULTS, dataDir: evidenceDir });
  notifyRoutes(app, o.db, o.accounts, o.sources);
  settingsRoutes(app, o.db, o.accounts, o.sources, o.modelProxy);
  assistantRoutes(app, o.db, o.accounts, {
    evidenceDir,
    proxy: o.modelProxy,
    connectors: o.sources.connectors,
    sources: o.sources,
    plugins: o.plugins,
  });

  app.get('/healthz', async () => {
    await o.db.pool.query('select 1');
    return { ok: true };
  });

  return app;
}
