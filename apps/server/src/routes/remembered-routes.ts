// 「AI 记住的」（docs/06 §16.20.1 第 47 条）：一个列表，和全队共用的提、改、点头。只有本人的在 ai-routes。
// 教一次的结果卡撤销「改到哪」也在这里（第 22、23 条）。
import {
  ApproveLessonRequest,
  ChangedTicketProject,
  ChangeTicketProjectRequest,
  CreatedLesson,
  CreateLessonRequest,
  DeleteLessonQuery,
  LessonRow,
  RejectLessonRequest,
  RememberedList,
  RememberedQuery,
  SharedMemories,
  ShareMemoriesRequest,
  UpdateLessonRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { localeOf } from '../service/i18n.ts';
import * as lessons from '../service/lesson-service.ts';
import { listRemembered } from '../service/remembered-service.ts';
import { changeTicketProject } from '../service/teach-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Ws = Type.Object({ ws: uuid });
const One = Type.Object({ ws: uuid, id: uuid });

export function rememberedRoutes(app: FastifyInstance, db: Db, a: AccountSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as Static<typeof One>;
  const B = '/v1/workspaces/:ws';

  app.get(
    `${B}/remembered`,
    { schema: { params: Ws, querystring: RememberedQuery, response: { 200: RememberedList } } },
    async (req) =>
      listRemembered(
        db,
        user(req),
        p(req).ws,
        req.query as RememberedQuery,
        localeOf(req.headers['accept-language']),
      ),
  );
  app.post(
    `${B}/lessons`,
    { schema: { params: Ws, body: CreateLessonRequest, response: { 201: CreatedLesson } } },
    async (req, reply) => {
      reply.code(201);
      return lessons.createLesson(db, user(req), p(req).ws, req.body as CreateLessonRequest);
    },
  );
  app.post(
    `${B}/lessons/from-memories`,
    { schema: { params: Ws, body: ShareMemoriesRequest, response: { 200: SharedMemories } } },
    async (req) =>
      lessons.shareMemories(
        db,
        user(req),
        p(req).ws,
        req.body as ShareMemoriesRequest,
        localeOf(req.headers['accept-language']),
      ),
  );
  app.patch(
    `${B}/lessons/:id`,
    { schema: { params: One, body: UpdateLessonRequest, response: { 200: LessonRow } } },
    async (req) =>
      lessons.updateLesson(db, user(req), p(req).ws, p(req).id, req.body as UpdateLessonRequest),
  );
  app.delete(
    `${B}/lessons/:id`,
    { schema: { params: One, querystring: DeleteLessonQuery, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await lessons.deleteLesson(
        db,
        user(req),
        p(req).ws,
        p(req).id,
        req.query as DeleteLessonQuery,
      );
      return reply.code(204).send();
    },
  );
  app.post(
    `${B}/tickets/:id/project`,
    {
      schema: {
        params: One,
        body: ChangeTicketProjectRequest,
        response: { 200: ChangedTicketProject },
      },
    },
    async (req) =>
      changeTicketProject(
        db,
        user(req),
        p(req).ws,
        p(req).id,
        (req.body as ChangeTicketProjectRequest).project_id,
      ),
  );
  app.post(
    `${B}/lessons/:id/approve`,
    { schema: { params: One, body: ApproveLessonRequest, response: { 200: LessonRow } } },
    async (req) =>
      lessons.approveLesson(db, user(req), p(req).ws, p(req).id, req.body as ApproveLessonRequest),
  );
  app.post(
    `${B}/lessons/:id/reject`,
    { schema: { params: One, body: RejectLessonRequest, response: { 200: LessonRow } } },
    async (req) =>
      lessons.rejectLesson(db, user(req), p(req).ws, p(req).id, req.body as RejectLessonRequest),
  );
}
