// /v1 routes of a workspace's own plugins (docs/06 §12.1 L1, L2) and its external markets (§12.6 第 2 条).
import {
  AddMarketRequest,
  CheckYamlRequest,
  ModuleRevQuery,
  ProbeMcpRequest,
  SaveMcpRequest,
  SaveYamlRequest,
  SetVisibilityRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import * as own from '../service/custom-plugin-service.ts';
import * as markets from '../service/plugin-market-service.ts';
import { ApiFailure } from '../service/errors.ts';
import type { SourceSettings } from '../service/source-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Workspace = Type.Object({ ws: uuid });
const One = Type.Object({ ws: uuid, id: Type.String({ minLength: 1, maxLength: 64 }) });

export function customPluginRoutes(
  app: FastifyInstance,
  db: Db,
  a: AccountSettings,
  s: SourceSettings,
) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as Static<typeof One>;
  const base = '/v1/workspaces/:ws/own-plugins';

  app.post(
    `${base}/yaml/check`,
    { schema: { params: Workspace, body: CheckYamlRequest } },
    async (req) => own.checkYaml(db, user(req), p(req).ws, req.body as CheckYamlRequest),
  );
  app.post(
    `${base}/yaml`,
    { schema: { params: Workspace, body: SaveYamlRequest } },
    async (req, reply) =>
      reply
        .code(201)
        .send(await own.saveYaml(db, s, user(req), p(req).ws, null, req.body as SaveYamlRequest)),
  );
  app.put(`${base}/yaml/:id`, { schema: { params: One, body: SaveYamlRequest } }, async (req) =>
    own.saveYaml(db, s, user(req), p(req).ws, p(req).id, req.body as SaveYamlRequest),
  );
  app.post(
    `${base}/mcp/probe`,
    { schema: { params: Workspace, body: ProbeMcpRequest } },
    async (req) => own.probeMcp(db, s, user(req), p(req).ws, req.body as ProbeMcpRequest),
  );
  app.post(
    `${base}/mcp`,
    { schema: { params: Workspace, body: SaveMcpRequest } },
    async (req, reply) =>
      reply
        .code(201)
        .send(await own.saveMcp(db, s, user(req), p(req).ws, null, req.body as SaveMcpRequest)),
  );
  app.put(`${base}/mcp/:id`, { schema: { params: One, body: SaveMcpRequest } }, async (req) =>
    own.saveMcp(db, s, user(req), p(req).ws, p(req).id, req.body as SaveMcpRequest),
  );
  // 发布 / 分享 / 撤回 (06 §12.6 第 2 条)
  app.put(
    `${base}/:id/visibility`,
    { schema: { params: One, body: SetVisibilityRequest } },
    async (req) =>
      own.setVisibility(db, s, user(req), p(req).ws, p(req).id, req.body as SetVisibilityRequest),
  );
  app.get(`${base}/:id`, { schema: { params: One } }, async (req) =>
    own.getCustom(db, s, user(req), p(req).ws, p(req).id),
  );
  app.delete(`${base}/:id`, { schema: { params: One } }, async (req, reply) => {
    await own.deleteCustom(db, s, user(req), p(req).ws, p(req).id);
    return reply.code(204).send();
  });

  // 外部市场 (06 §12.6 第 2 条)
  const mk = '/v1/workspaces/:ws/plugin-markets';
  const Market = Type.Object({ ws: uuid, id: uuid });
  app.get(mk, { schema: { params: Workspace } }, async (req) =>
    markets.listMarkets(db, user(req), p(req).ws),
  );
  app.post(mk, { schema: { params: Workspace, body: AddMarketRequest } }, async (req, reply) =>
    reply
      .code(201)
      .send(await markets.addMarket(db, s, user(req), p(req).ws, req.body as AddMarketRequest)),
  );
  app.post(`${mk}/:id/sync`, { schema: { params: Market } }, async (req) =>
    markets.syncMarketNow(db, s, user(req), p(req).ws, p(req).id),
  );
  app.delete(
    `${mk}/:id`,
    { schema: { params: Market, querystring: ModuleRevQuery } },
    async (req, reply) => {
      const { rev } = req.query as ModuleRevQuery;
      await markets.removeMarket(db, user(req), p(req).ws, p(req).id, rev);
      return reply.code(204).send();
    },
  );
}
