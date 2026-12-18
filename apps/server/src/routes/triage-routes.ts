// /v1 工单分诊查看、重新分诊与采纳 / 改 / 撤销路由（docs/06 §16.18.6、§16.18.7）。
// 采纳只认服务端 triage_results.suggestions，绝不读取请求体里的值（06 §16.18.15 第 1 条）。
import {
  ChangeTriageFieldRequest,
  RetriageRequest,
  TRIAGE_FIELD_KEYS,
  TicketTriageView,
  type TriageFieldKey,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as triage from '../service/triage-service.ts';

const uuid = Type.String({ format: 'uuid' });
const TicketParams = Type.Object({ ws: uuid, id: uuid });
const FieldParams = Type.Object({
  ws: uuid,
  id: uuid,
  resultId: uuid,
  key: Type.Enum(TRIAGE_FIELD_KEYS),
});
type TP = Static<typeof TicketParams>;
type FP = Static<typeof FieldParams>;

export function triageRoutes(app: FastifyInstance, db: Db, a: AccountSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const tp = (req: FastifyRequest) => req.params as TP;
  const fp = (req: FastifyRequest) => req.params as FP;

  const B = '/v1/workspaces/:ws/tickets/:id/triage';

  app.get(
    B,
    { schema: { params: TicketParams, response: { 200: TicketTriageView } } },
    async (req) => triage.getTicketTriage(db, user(req), tp(req).ws, tp(req).id),
  );

  app.post(
    `${B}/retriage`,
    {
      schema: {
        params: TicketParams,
        body: RetriageRequest,
        response: { 200: TicketTriageView },
      },
    },
    async (req) =>
      triage.retriageTicket(
        db,
        user(req),
        tp(req).ws,
        tp(req).id,
        (req.body as RetriageRequest | undefined) ?? {},
      ),
  );

  // 采纳不设 body schema，也不读 req.body：服务端只认 triage_results.suggestions
  app.post(
    `${B}/:resultId/fields/:key/adopt`,
    { schema: { params: FieldParams, response: { 200: TicketTriageView } } },
    async (req) =>
      triage.adoptTriageField(
        db,
        user(req),
        fp(req).ws,
        fp(req).id,
        fp(req).resultId,
        fp(req).key as TriageFieldKey,
      ),
  );

  app.post(
    `${B}/:resultId/fields/:key/change`,
    {
      schema: {
        params: FieldParams,
        body: ChangeTriageFieldRequest,
        response: { 200: TicketTriageView },
      },
    },
    async (req) =>
      triage.changeTriageField(
        db,
        user(req),
        fp(req).ws,
        fp(req).id,
        fp(req).resultId,
        fp(req).key as TriageFieldKey,
        req.body as ChangeTriageFieldRequest,
      ),
  );

  app.post(
    `${B}/:resultId/fields/:key/undo`,
    { schema: { params: FieldParams, response: { 200: TicketTriageView } } },
    async (req) =>
      triage.undoTriageField(
        db,
        user(req),
        fp(req).ws,
        fp(req).id,
        fp(req).resultId,
        fp(req).key as TriageFieldKey,
      ),
  );
}
