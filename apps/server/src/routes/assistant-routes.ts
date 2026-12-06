// /v1 routes of the ticket's AI, the global assistant and the Bot's questions (docs/06 §2.8, §5.6, §6.2,
// §11.3; 01 §3.4, §4).
import {
  AnswerQuestionRequest,
  AskGlobalAiRequest,
  AskTicketAiRequest,
  AssistantActionView,
  ResolveAssistantActionRequest,
  RetryRoundRequest,
  TicketAiThread,
  TicketDetail,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { resolveAction } from '../service/assistant-action-service.ts';
import {
  askGlobalAi,
  globalAiSessions,
  globalAiThread,
  type GlobalAiDeps,
} from '../service/global-ai-service.ts';
import { askTicketAi, ticketAiThread } from '../service/ticket-ai-service.ts';
import { answerQuestion, retryRound } from '../service/ticket-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Ws = Type.Object({ ws: uuid });
const Session = Type.Object({ session_id: Type.Optional(uuid) });
const Item = Type.Object({ ws: uuid, id: uuid });
const Question = Type.Object({ ws: uuid, id: uuid, qid: uuid });

export function assistantRoutes(
  app: FastifyInstance,
  db: Db,
  a: AccountSettings,
  deps: Omit<GlobalAiDeps, 'secret'>,
) {
  // confirm cards' tokens of both AIs
  const global: GlobalAiDeps = { ...deps, secret: a.authSecret };
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const T = '/v1/workspaces/:ws/tickets/:id';

  app.post(
    `${T}/questions/:qid/answer`,
    { schema: { params: Question, body: AnswerQuestionRequest, response: { 200: TicketDetail } } },
    async (req) => {
      const { ws, id, qid } = req.params as Static<typeof Question>;
      return answerQuestion(db, user(req), ws, id, qid, req.body as AnswerQuestionRequest);
    },
  );
  app.post(
    `${T}/retry`,
    { schema: { params: Item, body: RetryRoundRequest, response: { 200: TicketDetail } } },
    async (req) => {
      const { ws, id } = req.params as Static<typeof Item>;
      return retryRound(db, user(req), ws, id, req.body as RetryRoundRequest);
    },
  );
  app.get(
    `${T}/ai`,
    { schema: { params: Item, response: { 200: TicketAiThread } } },
    async (req) => {
      const { ws, id } = req.params as Static<typeof Item>;
      return ticketAiThread(db, global, user(req), ws, id);
    },
  );
  app.post(
    `${T}/ai`,
    { schema: { params: Item, body: AskTicketAiRequest, response: { 200: TicketAiThread } } },
    async (req) => {
      const { ws, id } = req.params as Static<typeof Item>;
      return askTicketAi(db, global, user(req), ws, id, req.body as AskTicketAiRequest);
    },
  );

  // ---------- the global assistant (M2d-1) ----------
  const G = '/v1/workspaces/:ws/assistant';
  app.get(G, { schema: { params: Ws, querystring: Session } }, async (req) => {
    const { ws } = req.params as Static<typeof Ws>;
    const { session_id } = req.query as Static<typeof Session>;
    return globalAiThread(db, global, user(req), ws, session_id);
  });
  app.get(`${G}/sessions`, { schema: { params: Ws } }, async (req) =>
    globalAiSessions(db, user(req), (req.params as Static<typeof Ws>).ws),
  );
  app.post(G, { schema: { params: Ws, body: AskGlobalAiRequest } }, async (req) =>
    askGlobalAi(
      db,
      global,
      user(req),
      (req.params as Static<typeof Ws>).ws,
      req.body as AskGlobalAiRequest,
    ),
  );
  app.post(
    `${G}/actions/:id/resolve`,
    {
      schema: {
        params: Item,
        body: ResolveAssistantActionRequest,
        response: { 200: AssistantActionView },
      },
    },
    async (req) => {
      const { ws, id } = req.params as Static<typeof Item>;
      return resolveAction(
        db,
        global,
        user(req),
        ws,
        id,
        req.body as ResolveAssistantActionRequest,
      );
    },
  );
}
