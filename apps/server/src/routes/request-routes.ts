// /v1 routes of what people ask for before it is a ticket (docs/06 §16.20.1 第 47 条).
import {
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
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { spendRoom } from '../service/access-key-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { uploadRequestFile } from '../service/evidence-service.ts';
import { assertMayRequest } from '../service/request-places.ts';
import * as rq from '../service/request-service.ts';
import type { SameGate } from '../service/same-judge.ts';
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
  db: Db,
  a: AccountSettings,
  evidenceDir: string,
  gate: () => Promise<SameGate>,
) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = <T>(req: FastifyRequest) => req.params as T;
  const View = { 200: RequestView };

  app.get(
    '/v1/workspaces/:ws/requests',
    { schema: { params: Ws, querystring: RequestListQuery, response: { 200: RequestList } } },
    async (req) => rq.listRequests(db, user(req), p<WsP>(req).ws, req.query as RequestListQuery),
  );
  app.post(
    '/v1/workspaces/:ws/requests',
    { schema: { params: Ws, body: CreateRequest, response: { 201: RequestView } } },
    async (req, reply) =>
      reply
        .code(201)
        .send(
          await rq.createRequest(
            db,
            user(req),
            p<WsP>(req).ws,
            req.body as CreateRequest,
            await gate(),
          ),
        ),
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
    { schema: { params: Item, querystring: DeleteRequestQuery, response: { 200: DeleteResult } } },
    async (req) =>
      rq.deleteRequest(
        db,
        user(req),
        p<ItemP>(req).ws,
        p<ItemP>(req).id,
        (req.query as DeleteRequestQuery).rev,
      ),
  );
  app.post(
    '/v1/workspaces/:ws/requests/:id/answer',
    { schema: { params: Item, body: AnswerRequest, response: View } },
    async (req) =>
      rq.answerRequest(
        db,
        user(req),
        p<ItemP>(req).ws,
        p<ItemP>(req).id,
        req.body as AnswerRequest,
        await gate(),
      ),
  );
  app.post(
    '/v1/workspaces/:ws/requests/:id/not-here',
    { schema: { params: Item, body: NotHere, response: View } },
    async (req) =>
      rq.notHere(db, user(req), p<ItemP>(req).ws, p<ItemP>(req).id, req.body as NotHere),
  );
  app.post(
    '/v1/workspaces/:ws/requests/:id/restart',
    { schema: { params: Item, body: RequestRev, response: View } },
    async (req) =>
      rq.restartRequest(
        db,
        user(req),
        p<ItemP>(req).ws,
        p<ItemP>(req).id,
        (req.body as RequestRev).rev,
      ),
  );
  // 不是同一个 / 分开 / 还没好 / 单独修我这个（06 §16.22 第 20 条）
  app.post(
    '/v1/workspaces/:ws/requests/:id/split',
    { schema: { params: Item, body: RequestRev, response: View } },
    async (req) =>
      rq.splitRequest(
        db,
        user(req),
        p<ItemP>(req).ws,
        p<ItemP>(req).id,
        (req.body as RequestRev).rev,
      ),
  );
  app.post(
    '/v1/workspaces/:ws/requests/:id/hand-over',
    { schema: { params: Item, body: RequestRev, response: View } },
    async (req) =>
      rq.handOverRequest(
        db,
        user(req),
        p<ItemP>(req).ws,
        p<ItemP>(req).id,
        (req.body as RequestRev).rev,
      ),
  );
  app.post(
    '/v1/workspaces/:ws/requests/:id/attach-repo',
    { schema: { params: Item, body: AttachRequestRepo, response: View } },
    async (req) =>
      rq.attachRequestRepo(
        db,
        user(req),
        p<ItemP>(req).ws,
        p<ItemP>(req).id,
        req.body as AttachRequestRepo,
      ),
  );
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
