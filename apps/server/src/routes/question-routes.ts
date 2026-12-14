// /v1 routes of the Bot's questions: answer one, or send the Bot back with a note (docs/06 §5.6, §3.1).
import { AnswerQuestionRequest, RetryRoundRequest, TicketDetail } from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { answerQuestion, retryRound } from '../service/ticket-service.ts';

const uuid = Type.String({ format: 'uuid' });
const Item = Type.Object({ ws: uuid, id: uuid });
const Question = Type.Object({ ws: uuid, id: uuid, qid: uuid });

export function questionRoutes(app: FastifyInstance, db: Db, a: AccountSettings) {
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
}
