// /v1 routes of the bell drawer and 设置 → 通知 (docs/06 §2.8, §3.7; 01 §10.8). Everything here is the
// caller's own: their notices, their switches and quiet hours.
import {
  NotificationList,
  NotifySettingsView,
  Ok,
  UpdateNotifySettings,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as notify from '../service/notify-service.ts';
import type { SourceSettings } from '../service/source-service.ts';

const WsParams = Type.Object({ ws: Type.String({ format: 'uuid' }) });
const ItemParams = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
});

export function notifyRoutes(app: FastifyInstance, db: Db, a: AccountSettings, s: SourceSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const ws = (req: FastifyRequest) => (req.params as Static<typeof WsParams>).ws;

  app.get(
    '/v1/workspaces/:ws/notifications',
    { schema: { params: WsParams, response: { 200: NotificationList } } },
    async (req) => notify.listNotifications(db, user(req), ws(req)),
  );
  app.post(
    '/v1/workspaces/:ws/notifications/:id/read',
    { schema: { params: ItemParams, response: { 200: Ok } } },
    async (req) => {
      const p = req.params as Static<typeof ItemParams>;
      return notify.markNotificationRead(db, user(req), p.ws, p.id);
    },
  );
  app.post(
    '/v1/workspaces/:ws/notifications/read-all',
    { schema: { params: WsParams, response: { 200: Ok } } },
    (req) => notify.markAllNotificationsRead(db, user(req), ws(req)),
  );
  app.post(
    '/v1/workspaces/:ws/notifications/test',
    { schema: { params: WsParams, response: { 200: Ok } } },
    (req) => notify.sendTestNotification(db, user(req), ws(req)),
  );
  app.get(
    '/v1/workspaces/:ws/notify-settings',
    { schema: { params: WsParams, response: { 200: NotifySettingsView } } },
    (req) => notify.notifySettingsOf(db, s, user(req), ws(req)),
  );
  app.put(
    '/v1/workspaces/:ws/notify-settings',
    {
      schema: {
        params: WsParams,
        body: UpdateNotifySettings,
        response: { 200: NotifySettingsView },
      },
    },
    (req) =>
      notify.updateNotifySettings(
        db,
        s,
        user(req),
        ws(req),
        req.body as Static<typeof UpdateNotifySettings>,
      ),
  );
}
