// 「AI 记住的」（docs/06 §16.20.1 第 47 条）：一个列表，和全队共用的提、改、点头。只有本人的在 ai-routes。
// 教一次的结果卡撤销「改到哪」也在这里（第 22、23 条）。
import {
  ActionHeaders,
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
import {
  agreeLesson,
  dropLesson,
  editLesson,
  refuseLesson,
  shareAll,
  teach,
} from '../actions/colleague/lessons.ts';
import type { Action, ActionHost } from '../actions/define.ts';
import { runAction } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { localeOf, tr } from '../service/i18n.ts';
import type { Shared } from '../service/lesson-service.ts';
import { listRemembered } from '../service/remembered-service.ts';
import { pressed } from './action-routes.ts';

const uuid = Type.String({ format: 'uuid' });
const Ws = Type.Object({ ws: uuid });
const One = Type.Object({ ws: uuid, id: uuid });

export function rememberedRoutes(app: FastifyInstance, host: ActionHost, a: AccountSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as Static<typeof One>;
  const act = async (req: FastifyRequest, action: Action, args: object) =>
    (await runAction(host, { userId: user(req), ws: p(req).ws }, action, { ...args }, pressed(req)))
      .result;
  const B = '/v1/workspaces/:ws';

  app.get(
    `${B}/remembered`,
    { schema: { params: Ws, querystring: RememberedQuery, response: { 200: RememberedList } } },
    async (req) =>
      listRemembered(
        host.db,
        user(req),
        p(req).ws,
        req.query as RememberedQuery,
        localeOf(req.headers['accept-language']),
      ),
  );
  app.post(
    `${B}/lessons`,
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: CreateLessonRequest,
        response: { 201: CreatedLesson },
      },
    },
    async (req, reply) => {
      const { project_id, used_for, source_ticket_id, text, match, ...rest } =
        req.body as CreateLessonRequest;
      const { lesson } = await act(req, teach, {
        lesson: {
          to: used_for === 'triage' ? 'triage' : project_id ? 'project' : 'team',
          ...(project_id ? { project: project_id } : {}),
          ...(text === undefined ? {} : { text }),
          ...(match === undefined ? {} : { match }),
        },
        ...(source_ticket_id ? { about: source_ticket_id } : {}),
        ...rest,
      });
      return reply.code(201).send(lesson as CreatedLesson);
    },
  );
  app.post(
    `${B}/lessons/from-memories`,
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: ShareMemoriesRequest,
        response: { 200: SharedMemories },
      },
    },
    async (req) => {
      const { items, declined } = req.body as ShareMemoriesRequest;
      const done = await act(req, shareAll, {
        items: items.map((x) => ({
          memory: x.memory_id,
          ...(x.text === undefined ? {} : { text: x.text }),
        })),
        revs: items.map((x) => x.rev),
        ...(declined ? { declined } : {}),
      });
      const locale = localeOf(req.headers['accept-language']);
      return {
        items: (done.items as Shared[]).map(({ refused: r, ...x }) => ({
          ...x,
          refused: r && {
            code: r.code,
            message: tr(
              `error.${r.code}`,
              r.data as Record<string, string | number> | undefined,
              locale,
            ),
          },
        })),
      };
    },
  );
  app.patch(
    `${B}/lessons/:id`,
    {
      schema: {
        params: One,
        headers: ActionHeaders,
        body: UpdateLessonRequest,
        response: { 200: LessonRow },
      },
    },
    async (req) =>
      (await act(req, editLesson, { lesson: p(req).id, ...(req.body as UpdateLessonRequest) }))
        .lesson,
  );
  app.delete(
    `${B}/lessons/:id`,
    {
      schema: {
        params: One,
        headers: ActionHeaders,
        querystring: DeleteLessonQuery,
        response: { 204: Type.Null() },
      },
    },
    async (req, reply) => {
      await act(req, dropLesson, { lesson: p(req).id, ...(req.query as DeleteLessonQuery) });
      return reply.code(204).send();
    },
  );
  app.post(
    `${B}/tickets/:id/project`,
    {
      schema: {
        params: One,
        headers: ActionHeaders,
        body: ChangeTicketProjectRequest,
        response: { 200: ChangedTicketProject },
      },
    },
    async (req) => {
      const { project_id } = req.body as ChangeTicketProjectRequest;
      const { ticket } = await act(req, teach, {
        ticket: { ref: p(req).id, project: project_id },
      });
      return { ticket_id: (ticket as { id: string }).id, project_id };
    },
  );
  app.post(
    `${B}/lessons/:id/approve`,
    {
      schema: {
        params: One,
        headers: ActionHeaders,
        body: ApproveLessonRequest,
        response: { 200: LessonRow },
      },
    },
    async (req) =>
      (await act(req, agreeLesson, { lesson: p(req).id, ...(req.body as ApproveLessonRequest) }))
        .lesson,
  );
  app.post(
    `${B}/lessons/:id/reject`,
    {
      schema: {
        params: One,
        headers: ActionHeaders,
        body: RejectLessonRequest,
        response: { 200: LessonRow },
      },
    },
    async (req) =>
      (await act(req, refuseLesson, { lesson: p(req).id, ...(req.body as RejectLessonRequest) }))
        .lesson,
  );
}
