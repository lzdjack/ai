// /v1 AI 同事（docs/06 §16.9）：会话列表、新建话题、读会话、上行命令和回执、答复确认卡、记住的要求。实时的会话事件、逐字输出走 /v1/ws。
import type { LayoutContext } from '../service/layout-resolve.ts';
import {
  AiTaskDetail,
  ConfirmAcceptanceRequest,
  AiApprovalDecision,
  AiApprovalOutcome,
  AiCommand,
  AiConstraint,
  AiConstraintList,
  AiConstraintQuery,
  AiFeedItem,
  AiFeedList,
  AiFeedQuery,
  AiProactiveConfig,
  AiRoutine,
  AiRoutineDetail,
  AiMemory,
  AiMemoryList,
  CreateAiMemoryRequest,
  UpdateAiMemoryRequest,
  AiRoutineList,
  AiRoutineResultList,
  UpdateAiProactiveConfigRequest,
  UpdateAiRoutineRequest,
  RunAiProactiveResponse,
  CreateAiConstraintRequest,
  UpdateAiConstraintRequest,
  AiReceipt,
  AiReceiptQuery,
  AiSessionDetail,
  AiSessionGuard,
  AiSessionList,
  AiSessionQuery,
  AiSessionSummary,
  CLIENT_HEADER,
  CreateAiTopicRequest,
  Ok,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AiWaker } from '../ai/wake.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { aiSessionGuard } from '../service/ai-guard-service.ts';
import { readAiTask } from '../service/ai-task-service.ts';
import { confirmAcceptance } from '../service/ai-result.ts';
import {
  aiCommand,
  aiReceipt,
  decideAiCard,
  sendAiCardToPc,
  createAiConstraint,
  createAiTopic,
  deleteAiConstraint,
  listAiConstraints,
  updateAiConstraint,
  listAiSessions,
  readAiSession,
} from '../service/ai-colleague-service.ts';
import {
  deleteRoutine,
  listRoutineResults,
  listRoutines,
  readRoutine,
  seenRoutine,
  setRoutineStatus,
} from '../service/ai-routine-service.ts';
import {
  confirmMemory,
  createMemory,
  deleteMemory,
  listMemories,
  updateMemory,
} from '../service/ai-memory-service.ts';
import {
  dismissFeedItem,
  listFeed,
  markAllFeedRead,
  markFeedRead,
} from '../service/ai-feed-service.ts';
import {
  readProactiveConfig,
  runProactiveNow,
  updateProactiveConfig,
} from '../service/ai-proactive-service.ts';
import { DEFAULT_ROUTINE_SETTINGS, type RoutineSettings } from '../service/ai-routine-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';

const uuid = Type.String({ format: 'uuid' });
const Ws = Type.Object({ ws: uuid });
const One = Type.Object({ ws: uuid, id: uuid });
const Receipt = Type.Object({ ws: uuid, client_msg_id: Type.String({ minLength: 1 }) });
const Cursor = Type.Object({ cursor: Type.Optional(Type.String()) });
/** 「今天」从哪一刻算：客户端按本地时间给零点 */
const Since = Type.Object({ since: Type.Optional(Type.String({ format: 'date-time' })) });

export function aiRoutes(
  app: FastifyInstance,
  db: Db,
  a: AccountSettings,
  waker: AiWaker,
  routines: RoutineSettings = DEFAULT_ROUTINE_SETTINGS,
  layouts?: Omit<LayoutContext, 'ws' | 'userId'>,
) {
  const who = (req: FastifyRequest) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return { userId: id, workspaceId: (req.params as { ws: string }).ws };
  };
  const B = '/v1/workspaces/:ws/ai';

  app.get(
    `${B}/sessions`,
    { schema: { params: Ws, querystring: Cursor, response: { 200: AiSessionList } } },
    async (req) => listAiSessions(db, who(req), (req.query as Static<typeof Cursor>).cursor),
  );
  app.post(
    `${B}/sessions`,
    { schema: { params: Ws, body: CreateAiTopicRequest, response: { 201: AiSessionSummary } } },
    async (req, reply) => {
      reply.code(201);
      return createAiTopic(db, who(req), req.body as CreateAiTopicRequest);
    },
  );
  app.get(
    `${B}/sessions/:id`,
    { schema: { params: One, querystring: AiSessionQuery, response: { 200: AiSessionDetail } } },
    async (req) =>
      readAiSession(
        db,
        who(req),
        (req.params as Static<typeof One>).id,
        req.query as Static<typeof AiSessionQuery>,
        layouts,
      ),
  );
  app.get(
    `${B}/sessions/:id/task`,
    { schema: { params: One, response: { 200: AiTaskDetail } } },
    async (req) => readAiTask(db, who(req), (req.params as Static<typeof One>).id),
  );
  // 人确认验收检查（§16.12 第 2 步）：结果卡右栏「确认」
  app.post(
    `${B}/acceptance-checks/:id/confirm`,
    { schema: { params: One, body: ConfirmAcceptanceRequest, response: { 200: Ok } } },
    async (req) => {
      const p = req.params as Static<typeof One>;
      await confirmAcceptance(db, who(req), p.id, (req.body as ConfirmAcceptanceRequest).version);
      return { ok: true as const };
    },
  );
  app.get(
    `${B}/sessions/:id/guard`,
    { schema: { params: One, querystring: Since, response: { 200: AiSessionGuard } } },
    async (req) => {
      const w = who(req);
      const since = (req.query as Static<typeof Since>).since;
      return aiSessionGuard(
        db,
        w.userId,
        w.workspaceId,
        (req.params as Static<typeof One>).id,
        since ? new Date(since) : new Date(Date.now() - 24 * 3600_000),
      );
    },
  );
  app.post(
    `${B}/approvals/:id/send-to-pc`,
    { schema: { params: One, response: { 200: Ok } } },
    async (req) => sendAiCardToPc(db, who(req), (req.params as Static<typeof One>).id),
  );
  app.post(
    `${B}/approvals/:id/decision`,
    { schema: { params: One, body: AiApprovalDecision, response: { 200: AiApprovalOutcome } } },
    async (req) =>
      decideAiCard(
        db,
        who(req),
        (req.params as Static<typeof One>).id,
        req.body as AiApprovalDecision,
        req.headers[CLIENT_HEADER] === 'mobile' ? 'mobile' : 'pc',
        waker,
      ),
  );
  app.post(
    `${B}/commands`,
    { schema: { params: Ws, body: AiCommand, response: { 200: AiReceipt } } },
    async (req) => aiCommand(db, who(req), req.body as AiCommand, waker, layouts),
  );
  app.get(
    `${B}/inbox/:client_msg_id`,
    { schema: { params: Receipt, querystring: AiReceiptQuery, response: { 200: AiReceipt } } },
    async (req) =>
      aiReceipt(
        db,
        who(req),
        (req.query as Static<typeof AiReceiptQuery>).session_id,
        (req.params as Static<typeof Receipt>).client_msg_id,
      ),
  );
  // 记住的要求（§16.2 D12）
  app.get(
    `${B}/constraints`,
    { schema: { params: Ws, querystring: AiConstraintQuery, response: { 200: AiConstraintList } } },
    async (req) =>
      listAiConstraints(db, who(req), (req.query as Static<typeof AiConstraintQuery>).session_id),
  );
  app.post(
    `${B}/constraints`,
    { schema: { params: Ws, body: CreateAiConstraintRequest, response: { 201: AiConstraint } } },
    async (req, reply) => {
      reply.code(201);
      return createAiConstraint(db, who(req), req.body as CreateAiConstraintRequest);
    },
  );
  app.patch(
    `${B}/constraints/:id`,
    { schema: { params: One, body: UpdateAiConstraintRequest, response: { 200: AiConstraint } } },
    async (req) =>
      updateAiConstraint(
        db,
        who(req),
        (req.params as Static<typeof One>).id,
        req.body as UpdateAiConstraintRequest,
      ),
  );
  app.delete(
    `${B}/constraints/:id`,
    { schema: { params: One, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await deleteAiConstraint(db, who(req), (req.params as Static<typeof One>).id);
      return reply.code(204).send();
    },
  );
  // 记忆与团队知识（§16.2 D12，AC7c）：个人的只有本人；团队知识成员提、能管 AI 设置的人批准
  app.get(
    `${B}/memories`,
    { schema: { params: Ws, response: { 200: AiMemoryList } } },
    async (req) => listMemories(db, who(req)),
  );
  app.post(
    `${B}/memories`,
    { schema: { params: Ws, body: CreateAiMemoryRequest, response: { 201: AiMemory } } },
    async (req, reply) => {
      reply.code(201);
      return createMemory(db, who(req), req.body as CreateAiMemoryRequest);
    },
  );
  app.patch(
    `${B}/memories/:id`,
    { schema: { params: One, body: UpdateAiMemoryRequest, response: { 200: AiMemory } } },
    async (req) =>
      updateMemory(
        db,
        who(req),
        (req.params as Static<typeof One>).id,
        req.body as UpdateAiMemoryRequest,
      ),
  );
  app.post(
    `${B}/memories/:id/confirm`,
    { schema: { params: One, response: { 200: AiMemory } } },
    async (req) => confirmMemory(db, who(req), (req.params as Static<typeof One>).id),
  );
  app.delete(
    `${B}/memories/:id`,
    { schema: { params: One, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await deleteMemory(db, who(req), (req.params as Static<typeof One>).id);
      return reply.code(204).send();
    },
  );
  // 定时（§16.2 D13，AC7a）：建只在对话里由本人确认卡；这里看、暂停继续、删除、记下看过了
  app.get(
    `${B}/routines`,
    { schema: { params: Ws, response: { 200: AiRoutineList } } },
    async (req) => listRoutines(db, who(req)),
  );
  // 主对话里的结果卡（AC7b）：发到主对话的定时最近一周的，按时间插进对话，只给人看
  app.get(
    `${B}/routine-results`,
    { schema: { params: Ws, response: { 200: AiRoutineResultList } } },
    async (req) => listRoutineResults(db, who(req)),
  );
  app.get(
    `${B}/routines/:id`,
    { schema: { params: One, response: { 200: AiRoutineDetail } } },
    async (req) => readRoutine(db, who(req), (req.params as Static<typeof One>).id),
  );
  app.patch(
    `${B}/routines/:id`,
    { schema: { params: One, body: UpdateAiRoutineRequest, response: { 200: AiRoutine } } },
    async (req) =>
      setRoutineStatus(
        db,
        who(req),
        (req.params as Static<typeof One>).id,
        (req.body as UpdateAiRoutineRequest).status,
      ),
  );
  app.delete(
    `${B}/routines/:id`,
    { schema: { params: One, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await deleteRoutine(db, who(req), (req.params as Static<typeof One>).id);
      return reply.code(204).send();
    },
  );
  app.post(
    `${B}/routines/:id/seen`,
    { schema: { params: One, response: { 200: Ok } } },
    async (req) => {
      await seenRoutine(db, who(req), (req.params as Static<typeof One>).id);
      return { ok: true };
    },
  );
  // 「动态」收件箱与主动检查（§16.2 D13，AC7d）：按本人隔离，默认关
  app.get(
    `${B}/feed`,
    { schema: { params: Ws, querystring: AiFeedQuery, response: { 200: AiFeedList } } },
    async (req) => listFeed(db, who(req), req.query as Static<typeof AiFeedQuery>, routines),
  );
  app.post(`${B}/feed/read-all`, { schema: { params: Ws, response: { 200: Ok } } }, async (req) => {
    await markAllFeedRead(db, who(req));
    return { ok: true };
  });
  app.post(
    `${B}/feed/:id/read`,
    { schema: { params: One, response: { 200: AiFeedItem } } },
    async (req) => markFeedRead(db, who(req), (req.params as Static<typeof One>).id),
  );
  app.post(
    `${B}/feed/:id/dismiss`,
    { schema: { params: One, response: { 200: AiFeedItem } } },
    async (req) => dismissFeedItem(db, who(req), (req.params as Static<typeof One>).id),
  );
  app.get(
    `${B}/proactive`,
    { schema: { params: Ws, response: { 200: AiProactiveConfig } } },
    async (req) => readProactiveConfig(db, who(req), routines),
  );
  app.patch(
    `${B}/proactive`,
    {
      schema: {
        params: Ws,
        body: UpdateAiProactiveConfigRequest,
        response: { 200: AiProactiveConfig },
      },
    },
    async (req) =>
      updateProactiveConfig(db, who(req), req.body as UpdateAiProactiveConfigRequest, routines),
  );
  app.post(
    `${B}/proactive/run`,
    { schema: { params: Ws, response: { 200: RunAiProactiveResponse } } },
    async (req) => runProactiveNow(db, who(req), routines),
  );
}
