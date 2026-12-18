// /v1 团队同事设置、统计与分诊规则路由（docs/06 §16.18.11）。
import {
  CreateTriageRuleRequest,
  Ok,
  RejectTriageRuleRequest,
  TeamAgentStats,
  TeamAgentStatsQuery,
  TeamAgentView,
  TriageRuleList,
  TriageRuleQuery,
  TriageRuleRow,
  UpdateTeamAgentRequest,
  UpdateTriageRuleRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as team from '../service/team-agent-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Ws = Type.Object({ ws: uuid });
const Item = Type.Object({ ws: uuid, id: uuid });
type P = Static<typeof Item>;

export function teamAgentRoutes(app: FastifyInstance, db: Db, a: AccountSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as P;

  const B = '/v1/workspaces/:ws/team-agent';

  app.get(B, { schema: { params: Ws, response: { 200: TeamAgentView } } }, async (req) =>
    team.getTeamAgent(db, user(req), p(req).ws),
  );
  app.patch(
    B,
    { schema: { params: Ws, body: UpdateTeamAgentRequest, response: { 200: TeamAgentView } } },
    async (req) =>
      team.updateTeamAgent(db, user(req), p(req).ws, req.body as UpdateTeamAgentRequest),
  );
  app.get(
    `${B}/stats`,
    {
      schema: {
        params: Ws,
        querystring: TeamAgentStatsQuery,
        response: { 200: TeamAgentStats },
      },
    },
    async (req) =>
      team.getTeamAgentStats(db, user(req), p(req).ws, (req.query as TeamAgentStatsQuery).days),
  );

  // ---------- 分诊规则 ----------
  const R = `${B}/rules`;
  app.get(
    R,
    { schema: { params: Ws, querystring: TriageRuleQuery, response: { 200: TriageRuleList } } },
    async (req) =>
      team.listTriageRules(db, user(req), p(req).ws, (req.query as TriageRuleQuery).status),
  );
  app.post(
    R,
    { schema: { params: Ws, body: CreateTriageRuleRequest, response: { 201: TriageRuleRow } } },
    async (req, reply) =>
      reply
        .code(201)
        .send(
          await team.createTriageRule(
            db,
            user(req),
            p(req).ws,
            req.body as CreateTriageRuleRequest,
          ),
        ),
  );
  app.patch(
    `${R}/:id`,
    { schema: { params: Item, body: UpdateTriageRuleRequest, response: { 200: TriageRuleRow } } },
    async (req) =>
      team.updateTriageRule(
        db,
        user(req),
        p(req).ws,
        p(req).id,
        req.body as UpdateTriageRuleRequest,
      ),
  );
  app.delete(`${R}/:id`, { schema: { params: Item, response: { 200: Ok } } }, async (req) =>
    team.deleteTriageRule(db, user(req), p(req).ws, p(req).id),
  );
  app.post(
    `${R}/:id/approve`,
    { schema: { params: Item, response: { 200: TriageRuleRow } } },
    async (req) => team.approveTriageRule(db, user(req), p(req).ws, p(req).id),
  );
  app.post(
    `${R}/:id/reject`,
    { schema: { params: Item, body: RejectTriageRuleRequest, response: { 200: TriageRuleRow } } },
    async (req) =>
      team.rejectTriageRule(
        db,
        user(req),
        p(req).ws,
        p(req).id,
        (req.body as RejectTriageRuleRequest | undefined) ?? {},
      ),
  );
  app.post(
    `${R}/:id/disable`,
    { schema: { params: Item, response: { 200: TriageRuleRow } } },
    async (req) => team.disableTriageRule(db, user(req), p(req).ws, p(req).id),
  );
}
