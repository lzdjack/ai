// /v1 AI 同事（docs/06 §16.9）：会话列表、新建话题、读会话、上行命令和回执、答复确认卡、记住的要求。实时的会话事件、逐字输出走 /v1/ws。
import type { LayoutContext } from '../service/layout-resolve.ts';
import {
  AiTaskDetail,
  AiApprovalDecision,
  AiApprovalOutcome,
  AiCommand,
  ActionHeaders,
  AiConstraint,
  AiConstraintList,
  AiConstraintQuery,
  AiFeedItem,
  AiFeedList,
  AiFeedQuery,
  AiOfferList,
  AiProjectSession,
  AiProactiveConfig,
  AnswerAiOfferRequest,
  AnsweredAiOffer,
  AiRoutine,
  AiRoutineDetail,
  AiMemory,
  SaveAiMemoryRequest,
  AiRoutineList,
  AiWaitList,
  AiRoutineResultList,
  UpdateAiProactiveConfigRequest,
  UpdateAiRoutineRequest,
  RunAiProactiveResponse,
  CreateAiConstraintRequest,
  UpdateAiConstraintRequest,
  AiReceipt,
  AiReceiptQuery,
  AiSessionDetail,
  AiSessionLine,
  AiSessionGuard,
  AiSessionList,
  AiSessionQuery,
  AiSessionSummary,
  CreateAiTopicRequest,
  Ok,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { AiWaker } from '../ai/wake.ts';
import { newTopic, readFeed, sendCard } from '../actions/colleague/inbox.ts';
import { confirmed, editMemory, forget, remember } from '../actions/colleague/memory.ts';
import { agreePlan } from '../actions/colleague/plans.ts';
import { checkNow, proactive } from '../actions/colleague/proactive.ts';
import { dropRoutine, editRoutine } from '../actions/colleague/routines.ts';
import { dropWait } from '../actions/colleague/waits.ts';
import { addRule, deleteRule, editRule } from '../actions/colleague/rules.ts';
import type { Action, ActionHost } from '../actions/define.ts';
import { runAction } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { aiSessionGuard } from '../service/ai-guard-service.ts';
import { readAiTask } from '../service/ai-task-service.ts';
import {
  aiCommand,
  aiReceipt,
  decideAiCard,
  createAiTopic,
  listAiConstraints,
  readAiConstraint,
  readAiTopic,
  listAiSessions,
  openProjectSession,
  readAiLine,
  readAiSession,
} from '../service/ai-colleague-service.ts';
import {
  listRoutineResults,
  listRoutines,
  readRoutine,
  seenRoutine,
} from '../service/ai-routine-service.ts';
import { listWaits } from '../service/wait-service.ts';
import { readMemory } from '../service/ai-memory-service.ts';
import { dismissFeedItem, listFeed, readFeedItem } from '../service/ai-feed-service.ts';
import { readProactiveConfig } from '../service/ai-proactive-service.ts';
import { DEFAULT_ROUTINE_SETTINGS, type RoutineSettings } from '../service/ai-routine-service.ts';
import { answerOffer, listOffers } from '../service/offer-service.ts';
import type { SourceSettings } from '../service/source-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { spokenVia } from '../service/request-source.ts';
import { pressed } from './action-routes.ts';
import { personOrKey } from './key-auth.ts';

const uuid = Type.String({ format: 'uuid' });
const Ws = Type.Object({ ws: uuid });
const One = Type.Object({ ws: uuid, id: uuid });
const Receipt = Type.Object({ ws: uuid, client_msg_id: Type.String({ minLength: 1 }) });
const Cursor = Type.Object({ cursor: Type.Optional(Type.String()) });
/** 「今天」从哪一刻算：客户端按本地时间给零点 */
const Since = Type.Object({ since: Type.Optional(Type.String({ format: 'date-time' })) });

export function aiRoutes(
  app: FastifyInstance,
  host: ActionHost,
  a: AccountSettings,
  waker: AiWaker,
  sources: SourceSettings,
  routines: RoutineSettings = DEFAULT_ROUTINE_SETTINGS,
  layouts?: Omit<LayoutContext, 'ws' | 'userId'>,
) {
  const { db } = host;
  const who = (req: FastifyRequest) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return { userId: id, workspaceId: (req.params as { ws: string }).ws };
  };
  /** 登录的人，或者拿着他的钥匙的程序（docs/10 §9.3）：只有下面用到它的几处认钥匙 */
  const speaker = (req: FastifyRequest) =>
    personOrKey(db, a, req, (req.params as Static<typeof Ws>).ws);
  const idOf = (req: FastifyRequest) => (req.params as Static<typeof One>).id;
  const act = (req: FastifyRequest, action: Action, args: object) => {
    const { userId, workspaceId: ws } = who(req);
    return runAction(host, { userId, ws }, action, { ...args }, pressed(req));
  };
  const B = '/v1/workspaces/:ws/ai';

  app.get(
    `${B}/sessions`,
    { schema: { params: Ws, querystring: Cursor, response: { 200: AiSessionList } } },
    async (req) => listAiSessions(db, who(req), (req.query as Static<typeof Cursor>).cursor),
  );
  // 只认登录的人：拿钥匙的程序碰不到项目对话
  app.post(
    `${B}/projects/:id/session`,
    { schema: { params: One, response: { 200: AiProjectSession } } },
    async (req) => openProjectSession(db, who(req), idOf(req)),
  );
  app.post(
    `${B}/sessions`,
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: CreateAiTopicRequest,
        response: { 201: AiSessionSummary },
      },
    },
    async (req, reply) => {
      const body = req.body as CreateAiTopicRequest;
      const w = await speaker(req);
      reply.code(201);
      // 拿钥匙来的开的是那把钥匙自己的对话，不是本人点的
      if (w.key) return createAiTopic(db, w, body);
      const { work_item_id: item, title, skill_id, setup } = body;
      const { result } = await act(req, newTopic, {
        ...(title ? { title } : {}),
        ...(item ? { item } : {}),
        ...(skill_id ? { skill_id } : {}),
        ...(setup ? { setup } : {}),
      });
      return readAiTopic(db, w, result.topic_id as string);
    },
  );
  app.get(`${B}/offers`, { schema: { params: Ws, response: { 200: AiOfferList } } }, async (req) =>
    listOffers(db, who(req)),
  );
  app.post(
    `${B}/offers/answer`,
    { schema: { params: Ws, body: AnswerAiOfferRequest, response: { 200: AnsweredAiOffer } } },
    async (req) => answerOffer(db, sources, who(req), req.body as AnswerAiOfferRequest, waker),
  );
  app.get(
    `${B}/sessions/:id`,
    { schema: { params: One, querystring: AiSessionQuery, response: { 200: AiSessionDetail } } },
    async (req) =>
      readAiSession(
        db,
        await speaker(req),
        (req.params as Static<typeof One>).id,
        req.query as Static<typeof AiSessionQuery>,
        layouts,
      ),
  );
  app.get(
    `${B}/sessions/:id/line`,
    { schema: { params: One, response: { 200: AiSessionLine } } },
    async (req) => readAiLine(db, await speaker(req), (req.params as Static<typeof One>).id),
  );
  app.get(
    `${B}/sessions/:id/task`,
    { schema: { params: One, response: { 200: AiTaskDetail } } },
    async (req) => readAiTask(db, who(req), (req.params as Static<typeof One>).id),
  );
  app.post(
    `${B}/sessions/:id/plan/agree`,
    {
      schema: {
        params: One,
        headers: ActionHeaders,
        body: Type.Object({ version: Type.Integer({ minimum: 1 }) }),
        response: { 200: AiTaskDetail },
      },
    },
    async (req) => {
      const { id } = req.params as Static<typeof One>;
      const { task } = await readAiTask(db, who(req), id);
      await act(req, agreePlan, { task: task.id, ...(req.body as { version: number }) });
      return readAiTask(db, who(req), id);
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
    { schema: { params: One, headers: ActionHeaders, response: { 200: Ok } } },
    async (req) => {
      await act(req, sendCard, { card: idOf(req) });
      return { ok: true };
    },
  );
  app.post(
    `${B}/approvals/:id/decision`,
    { schema: { params: One, body: AiApprovalDecision, response: { 200: AiApprovalOutcome } } },
    async (req) =>
      decideAiCard(
        db,
        await speaker(req),
        (req.params as Static<typeof One>).id,
        req.body as AiApprovalDecision,
        spokenVia(),
        waker,
      ),
  );
  app.post(
    `${B}/commands`,
    { schema: { params: Ws, body: AiCommand, response: { 200: AiReceipt } } },
    async (req) => aiCommand(db, await speaker(req), req.body as AiCommand, waker, layouts),
  );
  app.get(
    `${B}/inbox/:client_msg_id`,
    { schema: { params: Receipt, querystring: AiReceiptQuery, response: { 200: AiReceipt } } },
    async (req) =>
      aiReceipt(
        db,
        await speaker(req),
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
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: CreateAiConstraintRequest,
        response: { 201: AiConstraint },
      },
    },
    async (req, reply) => {
      const { result } = await act(req, addRule, req.body as CreateAiConstraintRequest);
      reply.code(201);
      return readAiConstraint(db, who(req), result.rule_id as string);
    },
  );
  app.patch(
    `${B}/constraints/:id`,
    {
      schema: {
        params: One,
        headers: ActionHeaders,
        body: UpdateAiConstraintRequest,
        response: { 200: AiConstraint },
      },
    },
    async (req) => {
      await act(req, editRule, { rule: idOf(req), ...(req.body as UpdateAiConstraintRequest) });
      return readAiConstraint(db, who(req), idOf(req));
    },
  );
  app.delete(
    `${B}/constraints/:id`,
    { schema: { params: One, headers: ActionHeaders, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await act(req, deleteRule, { rule: idOf(req) });
      return reply.code(204).send();
    },
  );
  // 只有本人的记忆（§16.2 D12）；列表在 /remembered，和全队共用的一起
  app.post(
    `${B}/memories`,
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: SaveAiMemoryRequest,
        response: { 201: AiMemory },
      },
    },
    async (req, reply) => {
      const { result } = await act(req, remember, req.body as SaveAiMemoryRequest);
      reply.code(201);
      return readMemory(db, who(req), result.memory_id as string);
    },
  );
  app.patch(
    `${B}/memories/:id`,
    {
      schema: {
        params: One,
        headers: ActionHeaders,
        body: SaveAiMemoryRequest,
        response: { 200: AiMemory },
      },
    },
    async (req) => {
      await act(req, editMemory, { memory: idOf(req), ...(req.body as SaveAiMemoryRequest) });
      return readMemory(db, who(req), idOf(req));
    },
  );
  app.post(
    `${B}/memories/:id/confirm`,
    { schema: { params: One, headers: ActionHeaders, response: { 200: AiMemory } } },
    async (req) => {
      await act(req, confirmed, { memory: idOf(req) });
      return readMemory(db, who(req), idOf(req));
    },
  );
  app.delete(
    `${B}/memories/:id`,
    { schema: { params: One, headers: ActionHeaders, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await act(req, forget, { memory: idOf(req) });
      return reply.code(204).send();
    },
  );
  // 登记的等待（docs/10 §17.13）：在对话里说着登记；这里看一段对话在等什么、取消
  app.get(
    `${B}/sessions/:id/waits`,
    { schema: { params: One, response: { 200: AiWaitList } } },
    async (req) => listWaits(db, who(req), idOf(req)),
  );
  app.delete(
    `${B}/waits/:id`,
    { schema: { params: One, headers: ActionHeaders, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await act(req, dropWait, { wait: idOf(req) });
      return reply.code(204).send();
    },
  );
  // 定时（§16.2 D13，AC7a）：建和改内容在对话里说；这里看、暂停继续、删除、记下看过了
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
    {
      schema: {
        params: One,
        headers: ActionHeaders,
        body: UpdateAiRoutineRequest,
        response: { 200: AiRoutine },
      },
    },
    async (req) => {
      const { status } = req.body as UpdateAiRoutineRequest;
      await act(req, editRoutine, { routine: idOf(req), status });
      return readRoutine(db, who(req), idOf(req));
    },
  );
  app.delete(
    `${B}/routines/:id`,
    { schema: { params: One, headers: ActionHeaders, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await act(req, dropRoutine, { routine: idOf(req) });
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
  app.post(
    `${B}/feed/read-all`,
    { schema: { params: Ws, headers: ActionHeaders, response: { 200: Ok } } },
    async (req) => {
      await act(req, readFeed, {});
      return { ok: true };
    },
  );
  app.post(
    `${B}/feed/:id/read`,
    { schema: { params: One, headers: ActionHeaders, response: { 200: AiFeedItem } } },
    async (req) => {
      await act(req, readFeed, { item: idOf(req) });
      return readFeedItem(db, who(req), idOf(req));
    },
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
        headers: ActionHeaders,
        body: UpdateAiProactiveConfigRequest,
        response: { 200: AiProactiveConfig },
      },
    },
    async (req) => {
      await act(req, proactive, req.body as UpdateAiProactiveConfigRequest);
      return readProactiveConfig(db, who(req), routines);
    },
  );
  app.post(
    `${B}/proactive/run`,
    { schema: { params: Ws, headers: ActionHeaders, response: { 200: RunAiProactiveResponse } } },
    async (req) => {
      const { result } = await act(req, checkNow, {});
      const config = await readProactiveConfig(db, who(req), routines);
      return {
        checked_at: config.last_checked_at,
        findings: result.found,
        created: result.fresh,
        config,
      };
    },
  );
}
