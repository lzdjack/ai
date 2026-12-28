// /v1 routes of workflow templates (docs/06 §2.4, §5.1a; 01 §12.6 设置 → 项目 → 流程模板).
import {
  ActionHeaders,
  ActivateWorkflowVersionRequest,
  PublishWorkflowRequest,
  SaveWorkflowDraftRequest,
  UseWorkflowPresetRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import { runAction } from '../actions/run.ts';
import { activateFlow, editFlow, publishFlow, usePreset } from '../actions/settings/workflow.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { pressed } from './action-routes.ts';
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

export function workflowRoutes(app: FastifyInstance, host: ActionHost, a: AccountSettings) {
  const { db } = host;
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as P;
  /** 做完再看一遍这个项目的流程 */
  const press = async (req: FastifyRequest, a: Action, args: object) => {
    const { ws, id } = p(req);
    await runAction(host, { userId: user(req), ws }, a, { project: id, ...args }, pressed(req));
    return wf.workflowTemplate(db, user(req), ws, id);
  };
  const base = '/v1/workspaces/:ws/projects/:id/workflow';

  app.get(base, { schema: { params: Project } }, async (req) =>
    wf.workflowTemplate(db, user(req), p(req).ws, p(req).id),
  );
  app.put(
    `${base}/draft`,
    { schema: { params: Project, headers: ActionHeaders, body: SaveWorkflowDraftRequest } },
    async (req) => press(req, editFlow, req.body as SaveWorkflowDraftRequest),
  );
  app.post(
    `${base}/preset`,
    { schema: { params: Project, headers: ActionHeaders, body: UseWorkflowPresetRequest } },
    async (req) => {
      const { preset_key, rev } = req.body as UseWorkflowPresetRequest;
      return press(req, usePreset, { preset: preset_key, rev });
    },
  );
  app.post(
    `${base}/publish`,
    { schema: { params: Project, headers: ActionHeaders, body: PublishWorkflowRequest } },
    async (req) => press(req, publishFlow, req.body as PublishWorkflowRequest),
  );
  app.get(`${base}/versions`, { schema: { params: Project } }, async (req) =>
    wf.workflowVersions(db, user(req), p(req).ws, p(req).id),
  );
  app.get(`${base}/versions/:vid`, { schema: { params: Version } }, async (req) =>
    wf.workflowVersion(db, user(req), p(req).ws, p(req).id, p(req).vid),
  );
  app.post(
    `${base}/versions/:vid/activate`,
    { schema: { params: Version, headers: ActionHeaders, body: ActivateWorkflowVersionRequest } },
    async (req) =>
      press(req, activateFlow, {
        version: p(req).vid,
        rev: (req.body as ActivateWorkflowVersionRequest).rev,
      }),
  );
}
