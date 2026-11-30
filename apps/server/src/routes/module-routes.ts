// /v1 routes of plugins in a workspace (docs/06 §12.2, §12.3).
import {
  AddModuleRecordRequest,
  ApproveModulePermissionsRequest,
  InstallModuleRequest,
  ModuleRecordQuery,
  ModuleRevQuery,
  SetModuleStateRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as mod from '../service/module-service.ts';
import type { SourceSettings } from '../service/source-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Workspace = Type.Object({ ws: uuid });
const Module = Type.Object({ ws: uuid, id: Type.String({ minLength: 1, maxLength: 64 }) });
type P = Static<typeof Module>;

export function moduleRoutes(app: FastifyInstance, db: Db, a: AccountSettings, s: SourceSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as P;
  const rev = (req: FastifyRequest) => (req.query as ModuleRevQuery).rev;

  app.get('/v1/workspaces/:ws/modules', { schema: { params: Workspace } }, async (req) =>
    mod.listModules(db, s, user(req), p(req).ws),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/install',
    // no body: installed with no Host API scope approved
    { schema: { params: Module, body: Type.Union([InstallModuleRequest, Type.Null()]) } },
    async (req, reply) =>
      reply
        .code(201)
        .send(
          await mod.installModule(
            db,
            s,
            user(req),
            p(req).ws,
            p(req).id,
            (req.body as InstallModuleRequest | null) ?? {},
          ),
        ),
  );
  app.put(
    '/v1/workspaces/:ws/modules/:id/state',
    { schema: { params: Module, body: SetModuleStateRequest } },
    async (req) =>
      mod.setModuleState(db, s, user(req), p(req).ws, p(req).id, req.body as SetModuleStateRequest),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/upgrade',
    { schema: { params: Module, querystring: ModuleRevQuery } },
    async (req) => mod.upgradeModule(db, s, user(req), p(req).ws, p(req).id, rev(req)),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/permissions/approve',
    { schema: { params: Module, body: ApproveModulePermissionsRequest } },
    async (req) =>
      mod.approvePermissions(
        db,
        s,
        user(req),
        p(req).ws,
        p(req).id,
        req.body as ApproveModulePermissionsRequest,
      ),
  );
  app.delete(
    '/v1/workspaces/:ws/modules/:id',
    { schema: { params: Module, querystring: ModuleRevQuery } },
    async (req) => mod.uninstallModule(db, s, user(req), p(req).ws, p(req).id, rev(req)),
  );

  app.get(
    '/v1/workspaces/:ws/modules/:id/records',
    { schema: { params: Module, querystring: ModuleRecordQuery } },
    async (req) =>
      mod.listRecords(db, s, user(req), p(req).ws, p(req).id, req.query as ModuleRecordQuery),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/records',
    { schema: { params: Module, body: AddModuleRecordRequest } },
    async (req, reply) =>
      reply
        .code(201)
        .send(
          await mod.addRecord(
            db,
            s,
            user(req),
            p(req).ws,
            p(req).id,
            req.body as AddModuleRecordRequest,
          ),
        ),
  );
}
