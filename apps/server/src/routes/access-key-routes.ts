// /v1 登录钥匙（docs/10 §9.3）：本人列出、新建、作废自己的；命令行登录（§9.5）；拿着钥匙的程序
// 问自己是哪一把、作废自己这一把。
import {
  AccessKeyList,
  AccessKeySelf,
  CliLogin,
  CliLoginCode,
  CliLoginExchange,
  CliLoginRequest,
  CreateAccessKeyRequest,
  CreatedAccessKey,
  READ_TICKETS,
  type AccessKeyChoice,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import { ACTIONS } from '../actions/index.ts';
import { titleOf } from '../actions/run.ts';
import { NEW_TICKET_TOOL } from '../ai/action-names.ts';
import type { AiWaker } from '../ai/wake.ts';
import type { Db } from '../db/client.ts';
import * as keys from '../service/access-key-service.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { localeOf, tr, type Locale } from '../service/i18n.ts';
import { keyOf } from './key-auth.ts';

const Ws = Type.Object({ ws: Type.String({ format: 'uuid' }) });
const Item = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
});

/** 新建钥匙时能勾的事：提一个问题、查工单，和操作清单里的每一个 */
const keyChoices = (locale: Locale): AccessKeyChoice[] => [
  {
    id: NEW_TICKET_TOOL,
    title: tr('access_key.thing.new_ticket', undefined, locale),
    confirms: false,
    reads: false,
  },
  {
    id: READ_TICKETS,
    title: tr('access_key.thing.read_tickets', undefined, locale),
    confirms: false,
    reads: true,
  },
  ...ACTIONS.map((a) => ({
    id: a.id,
    title: titleOf(a.id, locale),
    confirms: a.level === 'confirm',
    reads: false,
  })),
];

export function accessKeyRoutes(app: FastifyInstance, db: Db, a: AccountSettings, waker: AiWaker) {
  const idle = a.accessKeyIdleDays ?? keys.DEFAULT_ACCESS_KEY_IDLE_DAYS;
  const who = (req: FastifyRequest) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const userId = m ? verifyAccessToken(a, m[1]!) : null;
    if (!userId) throw new ApiFailure(401, 'auth.unauthenticated');
    return { userId, workspaceId: (req.params as Static<typeof Ws>).ws };
  };
  const choices = (req: FastifyRequest) => keyChoices(localeOf(req.headers['accept-language']));
  const B = '/v1/workspaces/:ws/access-keys';

  app.get(B, { schema: { params: Ws, response: { 200: AccessKeyList } } }, async (req) =>
    keys.listAccessKeys(db, who(req), choices(req), idle),
  );
  app.post(
    B,
    { schema: { params: Ws, body: CreateAccessKeyRequest, response: { 201: CreatedAccessKey } } },
    async (req, reply) => {
      reply.code(201);
      return keys.createAccessKey(
        db,
        who(req),
        req.body as CreateAccessKeyRequest,
        choices(req),
        idle,
      );
    },
  );
  app.delete(
    `${B}/:id`,
    { schema: { params: Item, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await keys.endAccessKey(db, who(req), (req.params as Static<typeof Item>).id, waker);
      return reply.code(204).send();
    },
  );
  app.get('/v1/access-key', { schema: { response: { 200: AccessKeySelf } } }, async (req) =>
    keys.readKeySelf(db, await keyOf(db, a, req)),
  );
  // 命令行退出登录：只能作废拿来的这一把
  app.delete(
    '/v1/access-key',
    { schema: { response: { 204: Type.Null() } } },
    async (req, reply) => {
      const k = await keyOf(db, a, req);
      await keys.endAccessKey(db, k, k.key, waker);
      return reply.code(204).send();
    },
  );
  app.post(
    `${B}/cli-login`,
    { schema: { params: Ws, body: CliLoginRequest, response: { 200: CliLoginCode } } },
    async (req) => keys.approveCliLogin(db, who(req), req.body as CliLoginRequest),
  );
  app.post(
    '/v1/auth/cli/exchange',
    { schema: { body: CliLoginExchange, response: { 200: CliLogin } } },
    async (req) =>
      keys.exchangeCliLogin(
        db,
        a,
        req.body as CliLoginExchange,
        req.ip,
        localeOf(req.headers['accept-language']),
      ),
  );
}
