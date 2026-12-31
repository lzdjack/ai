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
import {
  addLog,
  changesPlace,
  checkLog,
  deleteLog,
  editLog,
  logSettings,
  moveLog,
  openLogs,
} from '../actions/settings/logs.ts';
import { runAction, runOneOf } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { localeOf } from '../service/i18n.ts';
import * as lookups from '../service/log-lookup-service.ts';
import * as logs from '../service/log-source-service.ts';
import { pressed } from './action-routes.ts';

const uuid = Type.String({ format: 'uuid' });
const Item = Type.Object({ ws: uuid, id: uuid });
const Source = Type.Object({ ws: uuid, id: uuid, sid: uuid });
const OfTicket = Type.Object({ ws: uuid, tid: uuid });
const PROJECT = '/v1/workspaces/:ws/projects/:id';

export function logRoutes(app: FastifyInstance, host: ActionHost, a: AccountSettings) {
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
  const who = (req: FastifyRequest) => ({ userId: user(req), ws: p(req).ws });
  app.post(
    `${PROJECT}/log-sources`,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: CreateLogSourceRequest,
        response: { 201: LogSourceList },
      },
    },
    async (req, reply) => {
      const { environment_id: environment, ...body } = req.body as CreateLogSourceRequest;
      const { ws, id } = p(req);
      await runAction(host, who(req), addLog, { project: id, environment, ...body }, pressed(req));
      return reply.code(201).send(await logs.listLogSources(db, user(req), ws, id));
    },
  );
  app.post(
    `${PROJECT}/log-sources/check`,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: CheckLogSourceRequest,
        response: { 200: LogCheck },
      },
    },
    async (req) => {
      const body = req.body as CheckLogSourceRequest;
      const locale = localeOf(req.headers['accept-language']);
      const args = { project: p(req).id, ...body, locale };
      const { prepared } = await runAction(host, who(req), checkLog, args, pressed(req));
      return prepared as LogCheck;
    },
  );
  app.patch(
    `${PROJECT}/log-sources/:sid`,
    {
      schema: {
        params: Source,
        headers: ActionHeaders,
        body: UpdateLogSourceRequest,
        response: { 200: LogSourceList },
      },
    },
    async (req) => {
      const { ws, id, sid } = p(req);
      const {
        environment_id: environment,
        location,
        checked,
        ...body
      } = req.body as UpdateLogSourceRequest;
      const args = { log: sid, ...(environment ? { environment } : {}), ...body };
      const now = await logs.logIn(db, user(req), ws, id, sid);
      await (changesPlace(now, { location, checked })
        ? runAction(host, who(req), moveLog, { ...args, location, checked }, pressed(req))
        : runAction(host, who(req), editLog, args, pressed(req)));
      return logs.listLogSources(db, user(req), ws, id);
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
