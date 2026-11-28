// /v1 routes of workflow templates (docs/06 §2.4, §5.1a; 01 §12.6 设置 → 项目 → 流程模板).
import {
  ActivateWorkflowVersionRequest,
  PublishWorkflowRequest,
  SaveWorkflowDraftRequest,
  UseWorkflowPresetRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as wf from '../service/workflow-service.ts';

const Project = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
});
const Version = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
  vid: Type.String({ format: 'uuid' }),
});
type P = Static<typeof Version>;

export function workflowRoutes(app: FastifyInstance, db: Db, a: AccountSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as P;
  const base = '/v1/workspaces/:ws/projects/:id/workflow';

  app.get(base, { schema: { params: Project } }, async (req) =>
    wf.workflowTemplate(db, user(req), p(req).ws, p(req).id),
  );
  app.put(
    `${base}/draft`,
    { schema: { params: Project, body: SaveWorkflowDraftRequest } },
    async (req) => wf.saveWorkflowDraft(db, user(req), p(req).ws, p(req).id, req.body as never),
  );
  app.post(
    `${base}/preset`,
    { schema: { params: Project, body: UseWorkflowPresetRequest } },
    async (req) => wf.useWorkflowPreset(db, user(req), p(req).ws, p(req).id, req.body as never),
  );
  app.post(
    `${base}/publish`,
    { schema: { params: Project, body: PublishWorkflowRequest } },
    async (req) => wf.publishWorkflow(db, user(req), p(req).ws, p(req).id, req.body as never),
  );
  app.get(`${base}/versions`, { schema: { params: Project } }, async (req) =>
    wf.workflowVersions(db, user(req), p(req).ws, p(req).id),
  );
  app.get(`${base}/versions/:vid`, { schema: { params: Version } }, async (req) =>
    wf.workflowVersion(db, user(req), p(req).ws, p(req).id, p(req).vid),
  );
  app.post(
    `${base}/versions/:vid/activate`,
    { schema: { params: Version, body: ActivateWorkflowVersionRequest } },
    async (req) =>
      wf.activateWorkflowVersion(
        db,
        user(req),
        p(req).ws,
        p(req).id,
        p(req).vid,
        req.body as never,
      ),
  );
}
