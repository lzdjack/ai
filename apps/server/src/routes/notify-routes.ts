// /v1 routes of the bell drawer and 设置 → 通知 (docs/06 §2.8, §3.7; 01 §10.8). Everything here is the
// caller's own: their notices, their switches and quiet hours.
import {
  ActionHeaders,
  NotificationList,
  NotifySettingsView,
  Ok,
  UpdateNotifySettings,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import { notifySettings, readNotice, testNotice } from '../actions/me/notify.ts';
import { runAction } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { inWorkspace } from '../service/iam-service.ts';
import * as notify from '../service/notify-service.ts';
import { kernelConnectors } from '../service/plugins.ts';
import { pressed } from './action-routes.ts';

const WsParams = Type.Object({ ws: Type.String({ format: 'uuid' }) });
const ItemParams = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
});

export function notifyRoutes(app: FastifyInstance, host: ActionHost, a: AccountSettings) {
  const { db } = host;
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const ws = (req: FastifyRequest) => (req.params as Static<typeof WsParams>).ws;
  const act = async (req: FastifyRequest, action: Action, args: object) => {
    await runAction(host, { userId: user(req), ws: ws(req) }, action, { ...args }, pressed(req));
    return { ok: true };
  };
  const settings = (req: FastifyRequest) => {
    const userId = user(req);
    return inWorkspace(db, userId, ws(req), (tx) =>
      notify.notifySettingsOf(tx, host.connectors ?? kernelConnectors(), userId),
    );
  };

  app.get(
    '/v1/workspaces/:ws/notifications',
    { schema: { params: WsParams, response: { 200: NotificationList } } },
    async (req) => notify.listNotifications(db, user(req), ws(req)),
  );
  app.post(
    '/v1/workspaces/:ws/notifications/:id/read',
    { schema: { params: ItemParams, headers: ActionHeaders, response: { 200: Ok } } },
    async (req) => act(req, readNotice, { notice: (req.params as Static<typeof ItemParams>).id }),
  );
  app.post(
    '/v1/workspaces/:ws/notifications/read-all',
    { schema: { params: WsParams, headers: ActionHeaders, response: { 200: Ok } } },
    async (req) => act(req, readNotice, {}),
  );
  app.post(
    '/v1/workspaces/:ws/notifications/test',
    { schema: { params: WsParams, headers: ActionHeaders, response: { 200: Ok } } },
    async (req) => act(req, testNotice, {}),
  );
  app.get(
    '/v1/workspaces/:ws/notify-settings',
    { schema: { params: WsParams, response: { 200: NotifySettingsView } } },
    async (req) => settings(req),
  );
  app.put(
    '/v1/workspaces/:ws/notify-settings',
    {
      schema: {
        params: WsParams,
        headers: ActionHeaders,
        body: UpdateNotifySettings,
        response: { 200: NotifySettingsView },
      },
    },
    async (req) => {
      await act(req, notifySettings, req.body as object);
      return settings(req);
    },
  );
}
