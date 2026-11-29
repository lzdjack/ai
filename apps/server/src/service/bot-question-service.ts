// The Bot's questions as rows (docs/06 §5.6; design PC-Bot提问回复). What they do to the round and
// the ticket (waiting, answering, starting the step again) is in ticket-service.ts.
import type { BotQuestionView } from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { botQuestions, flowInstances, nodeRuns, rounds, users } from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import type { Plan } from '../orchestrator/advance.ts';

type Question = typeof botQuestions.$inferSelect;
/** ask_user's arguments as the step wrote them back (packages/mcp-tool-host AskUserParams) */
interface AskUser {
  title: string;
  why: string;
  tried?: string;
  options: string[];
}

/** What the step asked, as the host tool checked it (at most 4 options, no repeats). */
export function questionOf(output: unknown): AskUser | null {
  const q = (output as { question?: Partial<AskUser> } | null)?.question;
  if (!q || typeof q.title !== 'string' || typeof q.why !== 'string') return null;
  return {
    title: q.title.slice(0, 80),
    why: q.why.slice(0, 1000),
    ...(typeof q.tried === 'string' && q.tried.trim() ? { tried: q.tried.slice(0, 500) } : {}),
    options: (Array.isArray(q.options) ? q.options : [])
      .filter((o: unknown): o is string => typeof o === 'string' && !!o.trim())
      .slice(0, 4)
      .map((o: string) => o.slice(0, 40)),
  };
}

export function recordQuestion(
  tx: Tx,
  ctx: ActorCtx,
  round: typeof rounds.$inferSelect,
  run: typeof nodeRuns.$inferSelect,
  q: AskUser,
): Promise<Question> {
  return insertRow(tx, ctx, botQuestions, {
    projectId: round.projectId,
    ticketId: round.ticketId,
    roundId: round.id,
    nodeRunId: run.id,
    nodeKey: run.nodeKey,
    title: q.title,
    why: q.why,
    tried: q.tried ?? null,
    options: q.options,
  });
}

/** Every question of a ticket, oldest first, with the step's title from its round's plan. */
export async function questionsOf(tx: Tx, ticketId: string): Promise<BotQuestionView[]> {
  const rows = await tx
    .select({
      q: botQuestions,
      roundNo: rounds.roundNo,
      plan: flowInstances.plan,
      by: users.displayName,
    })
    .from(botQuestions)
    .innerJoin(rounds, eq(rounds.id, botQuestions.roundId))
    .leftJoin(flowInstances, eq(flowInstances.id, rounds.flowInstanceId))
    .leftJoin(users, eq(users.id, botQuestions.answeredBy))
    .where(eq(botQuestions.ticketId, ticketId))
    .orderBy(asc(botQuestions.createdAt));
  return rows.map(({ q, roundNo, plan, by }) => ({
    id: q.id,
    round_no: roundNo,
    step_title: (plan as Plan | null)?.nodes.find((n) => n.key === q.nodeKey)?.title ?? null,
    title: q.title,
    why: q.why,
    tried: q.tried,
    options: q.options,
    status: q.status as BotQuestionView['status'],
    answer: q.answer,
    answered_by: by ?? null,
    asked_at: q.createdAt.toISOString(),
    answered_at: q.answeredAt?.toISOString() ?? null,
  }));
}

/** Tickets (of these) with a question waiting for an answer. */
export async function ticketsAsking(tx: Tx, ticketIds: string[]): Promise<Set<string>> {
  if (!ticketIds.length) return new Set();
  const rows = await tx
    .select({ id: botQuestions.ticketId })
    .from(botQuestions)
    .where(and(eq(botQuestions.status, 'open'), inArray(botQuestions.ticketId, ticketIds)));
  return new Set(rows.map((r) => r.id));
}

/** A ticket's open question closes unanswered when its round ends another way (cancel). */
export async function cancelOpenQuestions(tx: Tx, ctx: ActorCtx, ticketId: string) {
  const open = await tx
    .select({ id: botQuestions.id })
    .from(botQuestions)
    .where(and(eq(botQuestions.ticketId, ticketId), eq(botQuestions.status, 'open')));
  for (const q of open)
    await updateRow(tx, ctx, botQuestions, q.id, { status: 'cancelled' } as never);
}

/** What a round's step asked and was answered, for its next attempt (oldest first). */
export async function answersFor(tx: Tx, flowId: string, nodeKey: string) {
  const rows = await tx
    .select({ title: botQuestions.title, answer: botQuestions.answer })
    .from(botQuestions)
    .innerJoin(rounds, eq(rounds.id, botQuestions.roundId))
    .where(
      and(
        eq(rounds.flowInstanceId, flowId),
        eq(botQuestions.nodeKey, nodeKey),
        eq(botQuestions.status, 'answered'),
      ),
    )
    .orderBy(asc(botQuestions.createdAt));
  return rows.map((r) => ({ question: r.title, answer: r.answer ?? '' }));
}

/**
 * Notes people gave when retrying this step of the round (「补充后让 Bot 重试」, 06 §3.1), in the
 * shape of an answer: what stopped the step, and what the person added.
 */
export async function retryNotesFor(tx: Tx, flowId: string, nodeKey: string) {
  const [round] = await tx
    .select({ notes: rounds.retryNotes })
    .from(rounds)
    .where(eq(rounds.flowInstanceId, flowId));
  return ((round?.notes ?? []) as { node_key: string; reason: string; note: string }[])
    .filter((n) => n.node_key === nodeKey)
    .map((n) => ({
      question: `(not a question) your last attempt stopped: ${n.reason}. A person retried it with this note`,
      answer: n.note,
    }));
}
