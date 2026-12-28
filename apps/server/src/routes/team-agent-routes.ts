// /v1 团队同事设置与统计路由（docs/06 §16.18.11）。
import {
  ActionHeaders,
  TeamAgentStats,
  TeamAgentStatsQuery,
  TeamAgentView,
  UpdateTeamAgentRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ActionHost } from '../actions/define.ts';
import { Type, type Static } from 'typebox';
import { runAction } from '../actions/run.ts';
import { changeTeamAgent } from '../actions/settings/team-agent.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as team from '../service/team-agent-service.ts';
import { pressed } from './action-routes.ts';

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
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: UpdateTeamAgentRequest,
        response: { 200: TeamAgentView },
      },
    },
    async (req) => {
      const who = { userId: user(req), ws: p(req).ws };
      await runAction(host, who, changeTeamAgent, { ...(req.body as object) }, pressed(req));
      return team.getTeamAgent(db, who.userId, who.ws);
    },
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
