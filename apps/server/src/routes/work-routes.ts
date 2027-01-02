// 统一任务列表的两个接口（docs/10 §17.16 第 18、23 条）：一份列表，点开一件。
import { WorkDetail, WorkList, WorkQuery, WorkRef } from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { workDetail } from '../service/work-detail-service.ts';
import { listWork } from '../service/work-list-service.ts';

const Ws = Type.Object({ ws: Type.String({ format: 'uuid' }) });
const One = Type.Object({ ...Ws.properties, ...WorkRef.properties });

export function workRoutes(app: FastifyInstance, db: Db, a: AccountSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  app.get(
    '/v1/workspaces/:ws/work',
    { schema: { params: Ws, querystring: WorkQuery, response: { 200: WorkList } } },
    async (req) =>
      listWork(db, user(req), (req.params as Static<typeof Ws>).ws, req.query as WorkQuery),
  );
  app.get(
    '/v1/workspaces/:ws/work/:type/:id',
    { schema: { params: One, response: { 200: WorkDetail } } },
    async (req) => {
      const { ws, type, id } = req.params as Static<typeof One>;
      return workDetail(db, { userId: user(req), workspaceId: ws }, { type, id });
    },
  );
}
