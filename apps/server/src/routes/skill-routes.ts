// /v1 routes of Skills (docs/06 §5.9; 01 §12.6 流程模板 → 节点 Skills, §13 Dock「Skills」).
import {
  CreateSkillRequest,
  SaveSkillDraftRequest,
  SetProjectSkillRequest,
  SkillRolloutRequest,
  SkillVersionRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as sk from '../service/skill-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Workspace = Type.Object({ ws: uuid });
const Project = Type.Object({ ws: uuid, id: uuid });
const Skill = Type.Object({ ws: uuid, sid: uuid });
const ProjectSkill = Type.Object({ ws: uuid, id: uuid, sid: uuid });
type P = Partial<Static<typeof ProjectSkill>> & { ws: string };

export function skillRoutes(app: FastifyInstance, db: Db, a: AccountSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as P;

  app.get('/v1/workspaces/:ws/projects/:id/skills', { schema: { params: Project } }, async (req) =>
    sk.projectSkillList(db, user(req), p(req).ws, p(req).id!),
  );
  app.put(
    '/v1/workspaces/:ws/projects/:id/skills/:sid',
    { schema: { params: ProjectSkill, body: SetProjectSkillRequest } },
    async (req) =>
      sk.setProjectSkill(db, user(req), p(req).ws, p(req).id!, p(req).sid!, req.body as never),
  );
  app.get('/v1/workspaces/:ws/skills', { schema: { params: Workspace } }, async (req) =>
    sk.workspaceSkillList(db, user(req), p(req).ws),
  );
  app.put(
    '/v1/workspaces/:ws/skills/:sid/draft',
    { schema: { params: Skill, body: SaveSkillDraftRequest } },
    async (req) => sk.saveSkillDraft(db, user(req), p(req).ws, p(req).sid!, req.body as never),
  );
  app.post(
    '/v1/workspaces/:ws/skills/:sid/copy',
    { schema: { params: Skill } },
    async (req, reply) => {
      const s = await sk.copySkill(db, user(req), p(req).ws, p(req).sid!);
      return reply.code(201).send(s);
    },
  );
  app.post(
    '/v1/workspaces/:ws/skills/:sid/rollout',
    { schema: { params: Skill, body: SkillRolloutRequest } },
    async (req) => sk.rolloutSkill(db, user(req), p(req).ws, p(req).sid!, req.body as never),
  );
  app.post(
    '/v1/workspaces/:ws/skills',
    { schema: { params: Workspace, body: CreateSkillRequest } },
    async (req, reply) => {
      const s = await sk.createSkill(db, user(req), p(req).ws, req.body as never);
      return reply.code(201).send(s);
    },
  );
  app.get('/v1/workspaces/:ws/skills/:sid', { schema: { params: Skill } }, async (req) =>
    sk.skillDetail(db, user(req), p(req).ws, p(req).sid!),
  );
  app.post(
    '/v1/workspaces/:ws/skills/:sid/versions',
    { schema: { params: Skill, body: SkillVersionRequest } },
    async (req, reply) => {
      const s = await sk.addSkillVersion(db, user(req), p(req).ws, p(req).sid!, req.body as never);
      return reply.code(201).send(s);
    },
  );
}
