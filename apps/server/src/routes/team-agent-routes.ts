// /v1 团队同事设置与统计路由（docs/06 §16.18.11）。
import {
  TeamAgentStats,
  TeamAgentStatsQuery,
  TeamAgentView,
  UpdateTeamAgentRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ActionHost } from '../actions/define.ts';
import { Type, type Static } from 'typebox';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as team from '../service/team-agent-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Ws = Type.Object({ ws: uuid });
type P = Static<typeof Ws>;

export function teamAgentRoutes(app: FastifyInstance, host: ActionHost, a: AccountSettings) {
  const { db } = host;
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
}
