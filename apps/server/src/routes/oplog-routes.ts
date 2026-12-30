// /v1 routes of 操作记录与数据回滚 (docs/06 §2.11 item 3).
import { OpLogQuery, RestoreRequest, type RestoreResult } from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { ActionHost } from '../actions/define.ts';
import { restoreRecord } from '../actions/oplog/restore.ts';
import { runAction } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as ol from '../service/oplog-service.ts';
import { uiSource } from '../service/request-source.ts';

const uuid = Type.String({ format: 'uuid' });
const Workspace = Type.Object({ ws: uuid });
const Entry = Type.Object({ ws: uuid, id: uuid });
type P = Static<typeof Entry>;

export function oplogRoutes(
  app: FastifyInstance,
  host: ActionHost,
  a: AccountSettings,
  s: ol.OplogSettings = ol.OPLOG_DEFAULTS,
) {
  const { db } = host;
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as P;

  app.get(
    '/v1/workspaces/:ws/operation-logs',
    { schema: { params: Workspace, querystring: OpLogQuery } },
    async (req) => ol.listOperationLogs(db, s, user(req), p(req).ws, req.query as OpLogQuery),
  );
  app.get(
    '/v1/workspaces/:ws/operation-logs/:id/restore-preview',
    { schema: { params: Entry } },
    async (req) => ol.restorePreview(db, s, user(req), p(req).ws, p(req).id),
  );
  app.post(
    '/v1/workspaces/:ws/operation-logs/:id/restore',
    { schema: { params: Entry, body: RestoreRequest } },
    async (req) => {
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || !key.trim() || key.length > 200)
        throw new ApiFailure(400, 'oplog.idempotency_key_required');
      const { state_digest } = req.body as RestoreRequest;
      const { result } = await runAction(
        host,
        { userId: user(req), ws: p(req).ws },
        restoreRecord,
        { record: p(req).id, state_digest },
        { key, clientSource: uiSource() },
      );
      const { event_id, entity_type, entity_id, restored_children } =
        result as unknown as RestoreResult;
      return { event_id, entity_type, entity_id, restored_children };
    },
  );
}
