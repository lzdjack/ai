// /v1 工单分诊查看、重新分诊、采纳 / 改 / 撤销与补充信息请求路由（docs/06 §16.18.6～.8）。
// 采纳只认服务端 triage_results.suggestions，绝不读取请求体里的值（06 §16.18.15 第 1 条）。
import {
  AnswerInfoRequestRequest,
  ChangeTriageFieldRequest,
  RetriageRequest,
  TRIAGE_FIELD_KEYS,
  TicketTriageView,
  type TriageFieldKey,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import type { SourceSettings } from '../service/source-service.ts';
import * as triage from '../service/triage-service.ts';

const uuid = Type.String({ format: 'uuid' });
const TicketParams = Type.Object({ ws: uuid, id: uuid });
const FieldParams = Type.Object({
  ws: uuid,
  id: uuid,
  resultId: uuid,
  key: Type.Enum(TRIAGE_FIELD_KEYS),
});
const InfoReqParams = Type.Object({ ws: uuid, id: uuid, reqId: uuid });
type TP = Static<typeof TicketParams>;
type FP = Static<typeof FieldParams>;
type IP = Static<typeof InfoReqParams>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 跳过 Fastify 默认 Ajv coerceTypes='array' 对 string|string[] / string|boolean 联合体的错误强转：
 * body 走 TypeBox 严格校验（保留 OpenAPI schema），params 逐字段校验 UUID 与枚举。
 */
function strictBodyValidator(
  bodySchema: typeof ChangeTriageFieldRequest | typeof AnswerInfoRequestRequest,
  bodyErrorCode: string,
  checkKey: boolean,
) {
  return ({ httpPart }: { httpPart?: string }) => {
    if (httpPart === 'body') {
      return (data: unknown) =>
        Value.Check(bodySchema, data)
          ? { value: data }
          : { error: new ApiFailure(400, bodyErrorCode) };
    }
    if (httpPart === 'params') {
      return (data: unknown) => {
        const rec = (data ?? {}) as Record<string, unknown>;
        const uuidFields = checkKey ? ['ws', 'id', 'resultId'] : ['ws', 'id', 'reqId'];
        for (const f of uuidFields) {
          if (typeof rec[f] !== 'string' || !UUID_RE.test(rec[f] as string)) {
            return { error: new ApiFailure(400, 'common.invalid_request') };
          }
        }
        if (
          checkKey &&
          (typeof rec.key !== 'string' ||
            !(TRIAGE_FIELD_KEYS as readonly string[]).includes(rec.key))
        ) {
          return { error: new ApiFailure(400, 'common.invalid_request') };
        }
        return { value: data };
      };
    }
    return (data: unknown) => ({ value: data });
  };
}

export function triageRoutes(
  app: FastifyInstance,
  db: Db,
  a: AccountSettings,
  sources: SourceSettings,
) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const tp = (req: FastifyRequest) => req.params as TP;
  const fp = (req: FastifyRequest) => req.params as FP;
  const ip = (req: FastifyRequest) => req.params as IP;

  const B = '/v1/workspaces/:ws/tickets/:id/triage';
  const IR = '/v1/workspaces/:ws/tickets/:id/info-requests/:reqId';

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
      validatorCompiler: strictBodyValidator(
        ChangeTriageFieldRequest,
        'triage.invalid_value',
        true,
      ),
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

  // 补充信息请求：确认发送 / 失败重发 / 提单人提交表单 / 提单人跳过（AC9c，06 §16.18.8）
  app.post(
    `${IR}/confirm`,
    { schema: { params: InfoReqParams, response: { 200: TicketTriageView } } },
    async (req) =>
      triage.confirmTicketInfoRequest(
        db,
        sources,
        user(req),
        ip(req).ws,
        ip(req).id,
        ip(req).reqId,
      ),
  );

  app.post(
    `${IR}/resend`,
    { schema: { params: InfoReqParams, response: { 200: TicketTriageView } } },
    async (req) =>
      triage.resendTicketInfoRequest(db, sources, user(req), ip(req).ws, ip(req).id, ip(req).reqId),
  );

  app.post(
    `${IR}/answer`,
    {
      schema: {
        params: InfoReqParams,
        body: AnswerInfoRequestRequest,
        response: { 200: TicketTriageView },
      },
      validatorCompiler: strictBodyValidator(
        AnswerInfoRequestRequest,
        'triage.info_request_answer_invalid',
        false,
      ),
    },
    async (req) =>
      triage.answerTicketInfoRequest(
        db,
        user(req),
        ip(req).ws,
        ip(req).id,
        ip(req).reqId,
        req.body as AnswerInfoRequestRequest,
      ),
  );

  app.post(
    `${IR}/skip`,
    { schema: { params: InfoReqParams, response: { 200: TicketTriageView } } },
    async (req) =>
      triage.skipTicketInfoRequest(db, user(req), ip(req).ws, ip(req).id, ip(req).reqId),
  );
}
