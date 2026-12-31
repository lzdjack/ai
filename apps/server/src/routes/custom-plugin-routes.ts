// /v1 routes of a workspace's own plugins (docs/06 §12.1 L1, L2) and its external markets (§12.6 第 2 条).
import {
  AddMarketRequest,
  CheckYamlRequest,
  type CheckYamlResult,
  ModuleRevQuery,
  ProbeMcpRequest,
  SaveMcpRequest,
  SaveYamlRequest,
  SetVisibilityRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import { addMarket, removeMarket, syncMarket } from '../actions/plugins/markets.ts';
import { connectService, deleteOwn, saveFile, visibility } from '../actions/plugins/own.ts';
import { runAction } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import * as own from '../service/custom-plugin-service.ts';
import * as markets from '../service/plugin-market-service.ts';
import { ApiFailure } from '../service/errors.ts';
import { inWorkspace } from '../service/iam-service.ts';
import type { SourceSettings } from '../service/source-service.ts';
import { pressed } from './action-routes.ts';

const uuid = Type.String({ format: 'uuid' });
const Workspace = Type.Object({ ws: uuid });
const One = Type.Object({ ws: uuid, id: Type.String({ minLength: 1, maxLength: 64 }) });

export function customPluginRoutes(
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
  const p = (req: FastifyRequest) => req.params as Static<typeof One>;
  const press = (req: FastifyRequest, action: Action, args: object) =>
    runAction(host, { userId: user(req), ws: p(req).ws }, action, { ...args }, pressed(req));
  /** 存一个自己空间的插件，返回存好的样子 */
  const save = async (req: FastifyRequest, action: Action, args: object) => {
    const { result } = await press(req, action, args);
    return own.getCustom(db, s, user(req), p(req).ws, result.module_id as string);
  };
  // 页面给的是全部，没写的就是没有，不照旧的
  const service = ({ apps, host_scopes, hosted, deploy, ...body }: SaveMcpRequest) => ({
    ...body,
    apps: apps ?? [],
    host_scopes: host_scopes ?? [],
    hosted: hosted ?? true,
    deploy: deploy ?? null,
  });
  const base = '/v1/workspaces/:ws/own-plugins';

  app.post(
    `${base}/yaml/check`,
    { schema: { params: Workspace, body: CheckYamlRequest } },
    async (req) =>
      inWorkspace(db, user(req), p(req).ws, async (tx): Promise<CheckYamlResult> => {
        const { issues, steps } = await own.checkYaml(tx, user(req), req.body as CheckYamlRequest);
        return { issues, steps };
      }),
  );
  app.post(
    `${base}/yaml`,
    { schema: { params: Workspace, body: SaveYamlRequest } },
    async (req, reply) =>
      reply.code(201).send(await save(req, saveFile, req.body as SaveYamlRequest)),
  );
  app.put(`${base}/yaml/:id`, { schema: { params: One, body: SaveYamlRequest } }, async (req) =>
    save(req, saveFile, { plugin: p(req).id, ...(req.body as SaveYamlRequest) }),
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
      reply.code(201).send(await save(req, connectService, service(req.body as SaveMcpRequest))),
  );
  app.put(`${base}/mcp/:id`, { schema: { params: One, body: SaveMcpRequest } }, async (req) =>
    save(req, connectService, { plugin: p(req).id, ...service(req.body as SaveMcpRequest) }),
  );
  // 发布 / 分享 / 撤回 (06 §12.6 第 2 条)
  app.put(
    `${base}/:id/visibility`,
    { schema: { params: One, body: SetVisibilityRequest } },
    async (req) => {
      const { user_ids, department_ids, ...body } = req.body as SetVisibilityRequest;
      const args = { ...body, people: user_ids, departments: department_ids };
      await press(req, visibility, { plugin: p(req).id, ...args });
      return own.getCustom(db, s, user(req), p(req).ws, p(req).id);
    },
  );
  app.get(`${base}/:id`, { schema: { params: One } }, async (req) =>
    own.getCustom(db, s, user(req), p(req).ws, p(req).id),
  );
  app.delete(`${base}/:id`, { schema: { params: One } }, async (req, reply) => {
    await press(req, deleteOwn, { plugin: p(req).id });
    return reply.code(204).send();
  });

  // 外部市场 (06 §12.6 第 2 条)
  const mk = '/v1/workspaces/:ws/plugin-markets';
  const Market = Type.Object({ ws: uuid, id: uuid });
  app.get(mk, { schema: { params: Workspace } }, async (req) =>
    markets.listMarkets(db, user(req), p(req).ws),
  );
  const market = async (req: FastifyRequest, action: Action, args: object) => {
    const { result } = await press(req, action, args);
    return markets.getMarket(db, user(req), p(req).ws, result.market_id as string);
  };
  app.post(mk, { schema: { params: Workspace, body: AddMarketRequest } }, async (req, reply) =>
    reply.code(201).send(await market(req, addMarket, req.body as AddMarketRequest)),
  );
  app.post(`${mk}/:id/sync`, { schema: { params: Market } }, async (req) =>
    market(req, syncMarket, { market: p(req).id }),
  );
  app.delete(
    `${mk}/:id`,
    { schema: { params: Market, querystring: ModuleRevQuery } },
    async (req, reply) => {
      const { rev } = req.query as ModuleRevQuery;
      await press(req, removeMarket, { market: p(req).id, rev });
      return reply.code(204).send();
    },
  );
}
