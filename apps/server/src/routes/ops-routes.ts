// /v1 routes of the operations baseline (docs/06 §13.5): health numbers, executors and drain mode.
import {
  OpsMetrics,
  RunnerList,
  RunnerSummary,
  SetRunnerDrainRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as ops from '../service/ops-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Workspace = Type.Object({ ws: uuid });
const Runner = Type.Object({ ws: uuid, id: uuid });
type P = Static<typeof Runner>;

export function opsRoutes(app: FastifyInstance, db: Db, a: AccountSettings, s: ops.OpsSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as P;

  app.get(
    '/v1/workspaces/:ws/ops/metrics',
    { schema: { params: Workspace, response: { 200: OpsMetrics } } },
    async (req) => ops.opsMetrics(db, s, user(req), p(req).ws),
  );
  app.get(
    '/v1/workspaces/:ws/runners',
    { schema: { params: Workspace, response: { 200: RunnerList } } },
    async (req) => ops.listRunners(db, user(req), p(req).ws),
  );
  app.post(
    '/v1/workspaces/:ws/runners/:id/drain',
    { schema: { params: Runner, body: SetRunnerDrainRequest, response: { 200: RunnerSummary } } },
    async (req) =>
      ops.setRunnerDrain(
        db,
        user(req),
        p(req).ws,
        p(req).id,
        (req.body as SetRunnerDrainRequest).drain_mode,
      ),
  );
}
