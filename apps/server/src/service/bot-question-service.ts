// The Bot's questions as rows (docs/06 §5.6; design PC-Bot提问回复). What they do to the round and
// the ticket (waiting, answering, starting the step again) is in ticket-service.ts.
import type { BotQuestionView, QuestionEvidence } from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import {
  botQuestions,
  evidences,
  flowInstances,
  nodeRuns,
  rounds,
  skills,
  users,
} from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import type { Plan } from '../orchestrator/advance.ts';

type Question = typeof botQuestions.$inferSelect;
/** ask_user's arguments as the step wrote them back (packages/mcp-tool-host AskUserParams) */
interface AskUser {
  title: string;
  why: string;
  tried?: string;
  options: string[];
  /** evidences.id of what it refers to, as the host resolved them */
  evidence: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** screenshots an AI step is told of at most: its round's and the one before */
const STEP_SHOTS = 8;
const QUESTION_SHOTS = 3;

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
    evidence: (Array.isArray(q.evidence) ? q.evidence : [])
      .filter((x: unknown): x is string => typeof x === 'string' && UUID.test(x))
      .slice(0, QUESTION_SHOTS),
  };
}

/** Which of the ticket's screenshots are what a side of the replay showed (evidenceName). */
const sideOf = (name: string): QuestionEvidence['side'] =>
  name.startsWith('base-') ? 'base' : 'head';

/**
 * Screenshots an AI step may put under a question (06 §11.3): of the replays of its round and of the
 * round before, the latest of each name, by a short ref the model can repeat.
 */
export async function evidenceFor(tx: Tx, flowId: string) {
  const [round] = await tx.select().from(rounds).where(eq(rounds.flowInstanceId, flowId));
  if (!round) return [];
  const rows = await tx
    .select({ id: evidences.id, name: evidences.name, roundNo: rounds.roundNo })
    .from(evidences)
    .innerJoin(rounds, eq(rounds.id, evidences.roundId))
    .where(
      and(
        eq(rounds.ticketId, round.ticketId),
        lte(rounds.roundNo, round.roundNo),
        sql`${rounds.roundNo} >= ${round.roundNo - 1}`,
        eq(evidences.kind, 'screenshot'),
        eq(evidences.storageState, 'active'),
        isNull(evidences.deletedAt),
      ),
    )
    .orderBy(desc(rounds.roundNo), desc(evidences.createdAt), asc(evidences.name));
  const seen = new Set<string>();
  return rows
    .filter((r) => {
      const key = `${r.roundNo}:${r.name}`;
      return !seen.has(key) && seen.add(key);
    })
    .slice(0, STEP_SHOTS)
    .map((r, i) => ({
      ref: `E${i + 1}`,
      id: r.id,
      label: `round ${r.roundNo}, ${sideOf(r.name) === 'base' ? 'before' : 'after'} the fix: ${r.name}`,
    }));
}

export async function recordQuestion(
  tx: Tx,
  ctx: ActorCtx,
  round: typeof rounds.$inferSelect,
  run: typeof nodeRuns.$inferSelect,
  q: AskUser,
): Promise<Question> {
  // whatever a step says, only this ticket's screenshots go under it
  const known = q.evidence.length
    ? (
        await tx
          .select({ id: evidences.id })
          .from(evidences)
          .innerJoin(rounds, eq(rounds.id, evidences.roundId))
          .where(
            and(
              inArray(evidences.id, q.evidence),
              eq(rounds.ticketId, round.ticketId),
              eq(evidences.kind, 'screenshot'),
            ),
          )
      ).map((e) => e.id)
    : [];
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
    evidenceRefs: q.evidence.filter((e) => known.includes(e)),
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
  const refs = [...new Set(rows.flatMap(({ q }) => q.evidenceRefs))];
  const shots = refs.length
    ? await tx
        .select({ e: evidences, roundNo: rounds.roundNo })
        .from(evidences)
        .innerJoin(rounds, eq(rounds.id, evidences.roundId))
        .where(inArray(evidences.id, refs))
    : [];
  const kept = rows.some(({ q }) => q.status === 'answered')
    ? await tx
        .select({ id: skills.id, questionId: sql<string | null>`${skills.origin}->>'question_id'` })
        .from(skills)
        .where(
          and(
            eq(skills.projectId, rows[0]!.q.projectId!),
            sql`${skills.origin}->>'via' = 'answer'`,
            isNull(skills.deletedAt),
          ),
        )
    : [];
  return rows.map(({ q, roundNo, plan, by }) => ({
    id: q.id,
    round_no: roundNo,
    step_title: (plan as Plan | null)?.nodes.find((n) => n.key === q.nodeKey)?.title ?? null,
    title: q.title,
    why: q.why,
    tried: q.tried,
    options: q.options,
    evidence: q.evidenceRefs.flatMap((id): QuestionEvidence[] => {
      const s = shots.find((x) => x.e.id === id);
      return s
        ? [
            {
              id,
              round_no: s.roundNo,
              side: sideOf(s.e.name),
              name: s.e.name,
              available: s.e.storageState === 'active' && !s.e.deletedAt,
            },
          ]
        : [];
    }),
    status: q.status as BotQuestionView['status'],
    answer: q.answer,
    answered_by: by ?? null,
    asked_at: q.createdAt.toISOString(),
    answered_at: q.answeredAt?.toISOString() ?? null,
    rule_skill_id: kept.find((s) => s.questionId === q.id)?.id ?? null,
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
