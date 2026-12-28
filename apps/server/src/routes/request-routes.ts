// /v1 routes of what people ask for before it is a ticket (docs/06 §16.20.1 第 47 条).
import {
  ActionHeaders,
  AnswerRequest,
  AttachRequestRepo,
  CreateRequest,
  DeleteRequestQuery,
  DeleteResult,
  NotHere,
  RequestList,
  RequestListQuery,
  RequestRev,
  RequestStats,
  RequestStatsQuery,
  RequestView,
  TICKET_FILE_TYPES,
  TicketAttachment,
  UploadRequestFileQuery,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static, type TSchema } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import { drop, handOver, splitOff } from '../actions/request/follow.ts';
import { newRequest } from '../actions/request/new.ts';
import { answerPlace, attachRepo, lookAgain, notHere } from '../actions/request/place.ts';
import { runAction } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { spendRoom } from '../service/access-key-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { uploadRequestFile } from '../service/evidence-service.ts';
import { assertMayRequest } from '../service/request-places.ts';
import * as rq from '../service/request-service.ts';
import { pressed } from './action-routes.ts';
import { personOrKey } from './key-auth.ts';

const Ws = Type.Object({ ws: Type.String({ format: 'uuid' }) });
const Item = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
});
type WsP = Static<typeof Ws>;
type ItemP = Static<typeof Item>;

export function requestRoutes(
  app: FastifyInstance,
  host: ActionHost,
  a: AccountSettings,
  evidenceDir: string,
) {
  const { db } = host;
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = <T>(req: FastifyRequest) => req.params as T;
  const View = { 200: RequestView };
  const press = (req: FastifyRequest, a: Action, args: Record<string, unknown>) =>
    runAction(host, { userId: user(req), ws: p<WsP>(req).ws }, a, args, pressed(req));
  const done = async (req: FastifyRequest, a: Action, args: Record<string, unknown>) => {
    const { result } = await press(req, a, args);
    return rq.requestAfter(db, user(req), p<WsP>(req).ws, String(result.request_id));
  };

  app.get(
    '/v1/workspaces/:ws/requests',
    { schema: { params: Ws, querystring: RequestListQuery, response: { 200: RequestList } } },
    async (req) => rq.listRequests(db, user(req), p<WsP>(req).ws, req.query as RequestListQuery),
  );
  app.post(
    '/v1/workspaces/:ws/requests',
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: CreateRequest,
        response: { 201: RequestView },
      },
    },
    async (req, reply) =>
      reply.code(201).send(await done(req, newRequest, req.body as CreateRequest)),
  );
  app.get(
    '/v1/workspaces/:ws/requests/stats',
    { schema: { params: Ws, querystring: RequestStatsQuery, response: { 200: RequestStats } } },
    async (req) =>
      rq.requestStats(db, user(req), p<WsP>(req).ws, (req.query as RequestStatsQuery).days),
  );
  app.get(
    '/v1/workspaces/:ws/requests/:id',
    { schema: { params: Item, response: View } },
    async (req) => rq.getRequest(db, user(req), p<ItemP>(req).ws, p<ItemP>(req).id),
  );
  app.delete(
    '/v1/workspaces/:ws/requests/:id',
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        querystring: DeleteRequestQuery,
        response: { 200: DeleteResult },
      },
    },
    async (req) => {
      const { rev } = req.query as DeleteRequestQuery;
      const { result } = await press(req, drop, { request: p<ItemP>(req).id, rev });
      return { ok: true as const, event_id: result.event_id as string };
    },
  );
  /** 问题卡上的按钮：和说话做的是同一个操作 */
  const button = (path: string, body: TSchema, a: Action) =>
    app.post(
      `/v1/workspaces/:ws/requests/:id/${path}`,
      { schema: { params: Item, headers: ActionHeaders, body, response: { 200: RequestView } } },
      async (req) => {
        const { place, ...rest } = req.body as Record<string, unknown>;
        return done(req, a, {
          request: p<ItemP>(req).id,
          ...(place ? { project: place } : {}),
          ...rest,
        });
      },
    );
  button('answer', AnswerRequest, answerPlace);
  button('not-here', NotHere, notHere);
  button('restart', RequestRev, lookAgain);
  // 不是同一个 / 分开 / 还没好 / 单独修我这个（06 §16.22 第 20 条）
  button('split', RequestRev, splitOff);
  button('hand-over', RequestRev, handOver);
  button('attach-repo', AttachRequestRepo, attachRepo);
  // the body is the file, read as it comes onto the disk, never whole in memory
  app.register(async (f) => {
    f.removeAllContentTypeParsers();
    f.addContentTypeParser('*', (_req, _payload, done) => done(null));
    f.post(
      '/v1/workspaces/:ws/request-files',
      {
        schema: {
          params: Ws,
          querystring: UploadRequestFileQuery,
          body: {
            content: Object.fromEntries(TICKET_FILE_TYPES.map((t) => [t, { schema: Type.Any() }])),
          },
          response: { 200: TicketAttachment },
        },
      },
      async (req) => {
        const { ws } = p<WsP>(req);
        const { userId, key } = await personOrKey(db, a, req, ws);
        if (key) await spendRoom(db, { userId, workspaceId: ws, key }, 'file');
        const q = req.query as UploadRequestFileQuery;
        return uploadRequestFile(
          db,
          evidenceDir,
          userId,
          ws,
          { name: q.name, contentType: req.headers['content-type'] ?? '', body: req.raw },
          (tx) => assertMayRequest(tx, userId),
          q.file_id,
        );
      },
    );
  });
}
