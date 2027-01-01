// /v1 工单分诊查看、重新分诊、采纳 / 改 / 撤销与补充信息请求路由（docs/06 §16.18.6～.8）。
// 采纳只认服务端 triage_results.suggestions，绝不读取请求体里的值（06 §16.18.15 第 1 条）。
import {
  ActionHeaders,
  AnswerInfoRequestRequest,
  ChangeTriageFieldRequest,
  ItemFieldPeople,
  ItemFieldSet,
  RetriageRequest,
  SetItemField,
  TRIAGE_FIELD_KEYS,
  TicketTriageView,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static, type TSchema } from 'typebox';
import { Value } from 'typebox/value';
import type { Action, ActionHost } from '../actions/define.ts';
import { undo } from '../actions/index.ts';
import { answer, resendQuestion, sendQuestion, skipQuestion } from '../actions/item/ask.ts';
import { setField } from '../actions/item/fields.ts';
import { adopt, change, moveProject, retriage } from '../actions/item/triage.ts';
import { runAction } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { fieldPeople } from '../service/item-field-service.ts';
import { uiSource } from '../service/request-source.ts';
import * as triage from '../service/triage-service.ts';
import { actionKey } from './action-routes.ts';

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

export function triageRoutes(app: FastifyInstance, host: ActionHost, a: AccountSettings) {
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
    async (req) => triage.getTicketTriage(host.db, user(req), tp(req).ws, tp(req).id),
  );

  /** 做这个操作，回这张单现在的分诊 */
  const act = async (req: FastifyRequest, a: Action, args: Record<string, unknown>) => {
    const { ws, id } = tp(req);
    await runAction(
      host,
      { userId: user(req), ws },
      a,
      { ...args, item: id },
      {
        key: actionKey(req),
        clientSource: uiSource(),
      },
    );
    return triage.getTicketTriage(host.db, user(req), ws, id);
  };
  const View = { 200: TicketTriageView };

  // 团队自己加的字段（docs/10 §8.5）：能选谁、填一个
  const F = '/v1/workspaces/:ws/tickets/:id/item-fields';
  app.get(
    `${F}/people`,
    { schema: { params: TicketParams, response: { 200: ItemFieldPeople } } },
    async (req) => fieldPeople(host.db, user(req), tp(req).ws, tp(req).id),
  );
  app.post(
    `${F}/:key`,
    {
      schema: {
        params: Type.Object({ ...TicketParams.properties, key: Type.String({ maxLength: 20 }) }),
        headers: ActionHeaders,
        body: SetItemField,
        response: { 200: ItemFieldSet },
      },
      validatorCompiler: ({ httpPart, schema }) => {
        const shape = schema as TSchema;
        // 数字和文字都收：默认的校验会把 5 变成 "5"、把一个值变成一组
        return (data: unknown) =>
          httpPart === 'headers' || Value.Check(shape, data)
            ? { value: data }
            : { error: new ApiFailure(400, 'common.invalid_request') };
      },
    },
    async (req) => {
      const { ws, id, key } = req.params as TP & { key: string };
      const { value, was } = req.body as SetItemField;
      const { runId } = await runAction(
        host,
        { userId: user(req), ws },
        setField,
        { item: id, field: key, value, was },
        { key: actionKey(req), clientSource: uiSource() },
      );
      return { run_id: runId };
    },
  );

  app.post(
    `${B}/retriage`,
    {
      schema: {
        params: TicketParams,
        headers: ActionHeaders,
        body: RetriageRequest,
        response: View,
      },
    },
    async (req) => {
      const { note } = (req.body as RetriageRequest | undefined) ?? {};
      return act(req, retriage, note == null ? {} : { note });
    },
  );

  // 采纳不设 body schema，也不读 req.body：服务端只认 triage_results.suggestions
  app.post(
    `${B}/:resultId/fields/:key/adopt`,
    { schema: { params: FieldParams, headers: ActionHeaders, response: View } },
    async (req) => act(req, adopt, { field: fp(req).key, result_id: fp(req).resultId }),
  );

  app.post(
    `${B}/:resultId/fields/:key/change`,
    {
      schema: {
        params: FieldParams,
        headers: ActionHeaders,
        body: ChangeTriageFieldRequest,
        response: View,
      },
      validatorCompiler: strictBodyValidator(
        ChangeTriageFieldRequest,
        'triage.invalid_value',
        true,
      ),
    },
    async (req) => {
      const { key, resultId: result_id } = fp(req);
      const { value } = req.body as ChangeTriageFieldRequest;
      if (key !== 'project') return act(req, change, { field: key, value, result_id });
      if (typeof value !== 'string') throw new ApiFailure(400, 'triage.invalid_value');
      return act(req, moveProject, { project: value, result_id });
    },
  );

  app.post(
    `${B}/:resultId/fields/:key/undo`,
    { schema: { params: FieldParams, headers: ActionHeaders, response: View } },
    async (req) => act(req, undo, { field: fp(req).key, result_id: fp(req).resultId }),
  );

  // 补充信息请求：确认发送 / 失败重发 / 提单人提交表单 / 提单人跳过（AC9c，06 §16.18.8）
  for (const [path, a] of [
    ['confirm', sendQuestion],
    ['resend', resendQuestion],
    ['skip', skipQuestion],
  ] as const)
    app.post(
      `${IR}/${path}`,
      { schema: { params: InfoReqParams, headers: ActionHeaders, response: View } },
      async (req) => act(req, a, { request: ip(req).reqId }),
    );

  app.post(
    `${IR}/answer`,
    {
      schema: {
        params: InfoReqParams,
        headers: ActionHeaders,
        body: AnswerInfoRequestRequest,
        response: View,
      },
      validatorCompiler: strictBodyValidator(
        AnswerInfoRequestRequest,
        'triage.info_request_answer_invalid',
        false,
      ),
    },
    async (req) =>
      act(req, answer, {
        request: ip(req).reqId,
        answers: (req.body as AnswerInfoRequestRequest).answers,
      }),
  );
}
