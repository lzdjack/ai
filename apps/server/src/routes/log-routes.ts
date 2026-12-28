// /v1 routes of the server logs of a project and what was looked for in them (docs/06 §16.23.1 第 25 条).
import {
  ActionHeaders,
  CheckLogSourceRequest,
  CreateLogSourceRequest,
  DeleteLogSourceQuery,
  DeleteResult,
  LogCheck,
  LogLookupEntries,
  LogLookupList,
  LogLookupQuery,
  LogSourceList,
  SaveLogSettingsRequest,
  UpdateLogSourceRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ActionHost } from '../actions/define.ts';
import { Type, type Static } from 'typebox';
import { deleteLog, logSettings, openLogs } from '../actions/settings/logs.ts';
import { runAction, runOneOf } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { localeOf } from '../service/i18n.ts';
import * as lookups from '../service/log-lookup-service.ts';
import * as logs from '../service/log-source-service.ts';
import { pressed } from './action-routes.ts';
import type { SourceSettings } from '../service/source-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Item = Type.Object({ ws: uuid, id: uuid });
const Source = Type.Object({ ws: uuid, id: uuid, sid: uuid });
const OfTicket = Type.Object({ ws: uuid, tid: uuid });
const PROJECT = '/v1/workspaces/:ws/projects/:id';

export function logRoutes(
  app: FastifyInstance,
  host: ActionHost,
  a: AccountSettings,
  s: SourceSettings,
) {
  const { db } = host;
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as Static<typeof Source>;

  app.get(
    `${PROJECT}/log-sources`,
    { schema: { params: Item, response: { 200: LogSourceList } } },
    async (req) => logs.listLogSources(db, user(req), p(req).ws, p(req).id),
  );
  app.post(
    `${PROJECT}/log-sources`,
    { schema: { params: Item, body: CreateLogSourceRequest, response: { 201: LogSourceList } } },
    async (req, reply) => {
      const body = req.body as CreateLogSourceRequest;
      return reply
        .code(201)
        .send(await logs.createLogSource(db, s, user(req), p(req).ws, p(req).id, body));
    },
  );
  app.post(
    `${PROJECT}/log-sources/check`,
    { schema: { params: Item, body: CheckLogSourceRequest, response: { 200: LogCheck } } },
    async (req) =>
      logs.checkLogSource(
        db,
        s,
        user(req),
        p(req).ws,
        p(req).id,
        req.body as CheckLogSourceRequest,
        localeOf(req.headers['accept-language']),
      ),
  );
  app.patch(
    `${PROJECT}/log-sources/:sid`,
    { schema: { params: Source, body: UpdateLogSourceRequest, response: { 200: LogSourceList } } },
    async (req) => {
      const { ws, id, sid } = p(req);
      const body = req.body as UpdateLogSourceRequest;
      return logs.updateLogSource(db, s, user(req), ws, id, sid, body);
    },
  );
  app.delete(
    `${PROJECT}/log-sources/:sid`,
    {
      schema: {
        params: Source,
        querystring: DeleteLogSourceQuery,
        response: { 200: DeleteResult },
      },
    },
    async (req) => {
      const { ws, sid } = p(req);
      const args = { log: sid, rev: (req.query as DeleteLogSourceQuery).rev };
      const { result } = await runAction(
        host,
        { userId: user(req), ws },
        deleteLog,
        args,
        pressed(req),
      );
      return { ok: true, event_id: result.event_id };
    },
  );
  app.put(
    `${PROJECT}/log-settings`,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: SaveLogSettingsRequest,
        response: { 200: LogSourceList },
      },
    },
    async (req) => {
      const { ws, id } = p(req);
      const who = { userId: user(req), ws };
      const body = req.body as SaveLogSettingsRequest;
      // 让 AI 多看到一点的，是另一个要先确认的操作
      const pick = async () =>
        (await logs.opensLogs(db, who.userId, ws, id, body)) ? openLogs : logSettings;
      await runOneOf(host, who, pick, { project: id, ...body }, pressed(req));
      return logs.listLogSources(db, who.userId, ws, id);
    },
  );
  app.get(
    `${PROJECT}/log-lookups`,
    { schema: { params: Item, querystring: LogLookupQuery, response: { 200: LogLookupList } } },
    async (req) =>
      lookups.projectLookups(db, user(req), p(req).ws, p(req).id, req.query as LogLookupQuery),
  );
  app.get(
    '/v1/workspaces/:ws/tickets/:tid/log-lookups',
    { schema: { params: OfTicket, querystring: LogLookupQuery, response: { 200: LogLookupList } } },
    async (req) => {
      const { ws, tid } = req.params as Static<typeof OfTicket>;
      return lookups.ticketLookups(db, user(req), ws, tid, req.query as LogLookupQuery);
    },
  );
  app.get(
    '/v1/workspaces/:ws/log-lookups/:id/entries',
    { schema: { params: Item, response: { 200: LogLookupEntries } } },
    async (req) => lookups.lookupEntries(db, user(req), p(req).ws, p(req).id),
  );
}
