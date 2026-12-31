// /v1 routes of Skills (docs/06 §5.9; 01 §12.6 流程模板 → 节点 Skills, §13 Dock「Skills」).
import {
  ActionHeaders,
  CreateSkillRequest,
  ImportSkillLinkRequest,
  SaveSkillDraftRequest,
  SetProjectSkillRequest,
  AiRoleList,
  SaveStageBodyRequest,
  SetSkillStageRequest,
  SkillRolloutRequest,
  SkillVersionRequest,
  ProjectSkillList,
  SkillDetail,
  SkillLinkFile,
  SkillList,
  SkillStageList,
  SkillStageView,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ActionHost } from '../actions/define.ts';
import { Type, type Static } from 'typebox';
import { runAction } from '../actions/run.ts';
import { toggleSkill } from '../actions/settings/project.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import type { AiTool } from '../ai/tools.ts';
import { ApiFailure } from '../service/errors.ts';
import * as assist from '../service/skill-assist-service.ts';
import * as sk from '../service/skill-service.ts';
import { localeOf } from '../service/i18n.ts';
import { copy, create, editDraft, publish, readLink } from '../actions/skill/skills.ts';
import { setStage, stageBody } from '../actions/skill/stages.ts';
import { pressed } from './action-routes.ts';
import { listAiRoles } from '../service/ai-roles-service.ts';
import { listSkillStages, skillStage } from '../service/skill-stages.ts';
import type { SourceSettings } from '../service/source-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Workspace = Type.Object({ ws: uuid });
const Project = Type.Object({ ws: uuid, id: uuid });
const Skill = Type.Object({ ws: uuid, sid: uuid });
const ProjectSkill = Type.Object({ ws: uuid, id: uuid, sid: uuid });
const Stage = Type.Object({ ws: uuid, stage: Type.String({ maxLength: 60 }) });
type P = Partial<Static<typeof ProjectSkill>> & { ws: string };

export function skillRoutes(
  app: FastifyInstance,
  host: ActionHost,
  a: AccountSettings,
  s: SourceSettings,
  aiTools: readonly AiTool[],
) {
  const { db } = host;
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as P;
  /** 刚建好的那一份 */
  const made = (req: FastifyRequest, result: Record<string, unknown>) =>
    sk.skillDetail(db, user(req), p(req).ws, result.skill_id as string);

  app.get(
    '/v1/workspaces/:ws/projects/:id/skills',
    { schema: { params: Project, response: { 200: ProjectSkillList } } },
    async (req) => sk.projectSkillList(db, user(req), p(req).ws, p(req).id!),
  );
  app.put(
    '/v1/workspaces/:ws/projects/:id/skills/:sid',
    { schema: { params: ProjectSkill, headers: ActionHeaders, body: SetProjectSkillRequest } },
    async (req) => {
      const { ws, id, sid } = p(req);
      const { enabled, version_id } = req.body as SetProjectSkillRequest;
      const args = { project: id, skill: sid, on: enabled, version_id };
      await runAction(host, { userId: user(req), ws }, toggleSkill, args, pressed(req));
      return sk.projectSkill(db, user(req), ws, id!, sid!);
    },
  );
  app.get(
    '/v1/workspaces/:ws/skills',
    { schema: { params: Workspace, response: { 200: SkillList } } },
    async (req) =>
      sk.workspaceSkillList(db, user(req), p(req).ws, (tx) =>
        assist.linkSourcesOf(tx, s, user(req)),
      ),
  );
  app.get(
    '/v1/workspaces/:ws/skill-stages',
    { schema: { params: Workspace, response: { 200: SkillStageList } } },
    async (req) => listSkillStages(db, user(req), p(req).ws),
  );
  app.put(
    '/v1/workspaces/:ws/skill-stages/:stage',
    {
      schema: {
        params: Stage,
        headers: ActionHeaders,
        body: SetSkillStageRequest,
        response: { 200: SkillStageView },
      },
    },
    async (req) => {
      const { ws, stage } = req.params as Static<typeof Stage>;
      const { skill_id, version_no } = req.body as SetSkillStageRequest;
      const args = {
        stage,
        ...(skill_id ? { skill: skill_id, ...(version_no ? { version_no } : {}) } : {}),
      };
      await runAction(host, { userId: user(req), ws }, setStage, args, pressed(req));
      return skillStage(db, user(req), ws, stage);
    },
  );
  app.put(
    '/v1/workspaces/:ws/skill-stages/:stage/body',
    {
      schema: {
        params: Stage,
        headers: ActionHeaders,
        body: SaveStageBodyRequest,
        response: { 200: SkillStageView },
      },
    },
    async (req) => {
      const { ws, stage } = req.params as Static<typeof Stage>;
      const args = { stage, ...(req.body as SaveStageBodyRequest) };
      await runAction(host, { userId: user(req), ws }, stageBody, args, pressed(req));
      return skillStage(db, user(req), ws, stage);
    },
  );
  app.get(
    '/v1/workspaces/:ws/ai-roles',
    { schema: { params: Workspace, response: { 200: AiRoleList } } },
    async (req) =>
      listAiRoles(db, aiTools, user(req), p(req).ws, localeOf(req.headers['accept-language'])),
  );
  app.post(
    '/v1/workspaces/:ws/skills/read-link',
    {
      schema: {
        params: Workspace,
        headers: ActionHeaders,
        body: ImportSkillLinkRequest,
        response: { 200: SkillLinkFile },
      },
    },
    async (req) => {
      const at = { userId: user(req), ws: p(req).ws };
      const args = req.body as ImportSkillLinkRequest;
      return (await runAction(host, at, readLink, args, pressed(req))).prepared;
    },
  );
  app.put(
    '/v1/workspaces/:ws/skills/:sid/draft',
    {
      schema: {
        params: Skill,
        headers: ActionHeaders,
        body: SaveSkillDraftRequest,
        response: { 200: SkillDetail },
      },
    },
    async (req) => {
      const { ws, sid } = p(req);
      const args = { skill: sid!, ...(req.body as SaveSkillDraftRequest) };
      await runAction(host, { userId: user(req), ws }, editDraft, args, pressed(req));
      return sk.skillDetail(db, user(req), ws, sid!);
    },
  );
  app.post(
    '/v1/workspaces/:ws/skills/:sid/copy',
    { schema: { params: Skill, headers: ActionHeaders, response: { 201: SkillDetail } } },
    async (req, reply) => {
      const { ws, sid } = p(req);
      const at = { userId: user(req), ws };
      const { result } = await runAction(host, at, copy, { skill: sid! }, pressed(req));
      return reply.code(201).send(await made(req, result));
    },
  );
  app.post(
    '/v1/workspaces/:ws/skills/:sid/rollout',
    {
      schema: {
        params: Skill,
        headers: ActionHeaders,
        body: SkillRolloutRequest,
        response: { 200: SkillDetail },
      },
    },
    async (req) => {
      const { ws, sid } = p(req);
      const { projects: uses, ...body } = req.body as SkillRolloutRequest;
      const args = { skill: sid!, ...body, uses };
      await runAction(host, { userId: user(req), ws }, publish, args, pressed(req));
      return sk.skillDetail(db, user(req), ws, sid!);
    },
  );
  app.post(
    '/v1/workspaces/:ws/skills',
    {
      schema: {
        params: Workspace,
        headers: ActionHeaders,
        body: CreateSkillRequest,
        response: { 201: SkillDetail },
      },
    },
    async (req, reply) => {
      const at = { userId: user(req), ws: p(req).ws };
      const args = req.body as CreateSkillRequest;
      const { result } = await runAction(host, at, create, args, pressed(req));
      return reply.code(201).send(await made(req, result));
    },
  );
  app.get(
    '/v1/workspaces/:ws/skills/:sid',
    { schema: { params: Skill, response: { 200: SkillDetail } } },
    async (req) => sk.skillDetail(db, user(req), p(req).ws, p(req).sid!),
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
