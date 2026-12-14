// What a person can have done to a ticket in words (docs/06 §16.1): send a delivery back, or tell the Bot
// what to do next, the way the ticket's status allows. Checked when the AI asks, and again in the
// transaction that does it; what runs is the service a click on the page runs.
import type { BotInstructWay } from '@cloudcraft/core-protocol';
import { and, eq } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import {
  botQuestions,
  flowInstances,
  rounds,
  ticketAssignees,
  type tickets,
} from '../db/schema/index.ts';
import type { ConnectorSources } from './workspace-connectors.ts';
import { addSupplement } from './supplement-service.ts';
import { retryIn, reviewIn, ticketNo } from './ticket-service.ts';

type Ticket = typeof tickets.$inferSelect;
type Round = typeof rounds.$inferSelect;

/** What people call a ticket: its number on the platform it was collected from, else ours. */
export const ticketName = (t: { seqNo: number | null; externalKey: string | null }) =>
  t.externalKey ?? ticketNo(t.seqNo);

async function mineNow(tx: Tx, userId: string, t: Ticket) {
  const [mine] = await tx
    .select({ id: ticketAssignees.id })
    .from(ticketAssignees)
    .where(and(eq(ticketAssignees.ticketId, t.id), eq(ticketAssignees.userId, userId)));
  const [round] = await tx
    .select()
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
  return { mine: !!mine, round };
}

const inReview = (t: Ticket, r: Round | undefined) =>
  t.status === 'in_review' && r?.status === 'delivered' && !!r.deliveryDigest;

/** The delivery this person may send back now; else why not. */
export async function rejectable(
  tx: Tx,
  userId: string,
  t: Ticket,
): Promise<{ round: Round } | { why: string }> {
  const { mine, round } = await mineNow(tx, userId, t);
  if (!mine) return { why: 'review.not_assignee' };
  return inReview(t, round) ? { round: round! } : { why: 'review.not_in_review' };
}

/** How the Bot can be told something about this ticket now; else why not. */
export async function botWayOf(
  tx: Tx,
  userId: string,
  t: Ticket,
): Promise<{ how: BotInstructWay; round: Round } | { how: null; why: string }> {
  const no = (why: string) => ({ how: null, why: `bot_instruct.${why}` }) as const;
  const { mine, round } = await mineNow(tx, userId, t);
  if (!mine) return no('not_assignee');
  if (!round) return no('not_now');
  if (round.executorType === 'human') return no('taken_over');
  if (t.status === 'fixing' && round.status === 'fixing') return { how: 'supplement', round };
  if (inReview(t, round)) return { how: 'reject', round };
  if (t.status === 'needs_help' && round.status === 'needs_help' && round.flowInstanceId) {
    const [asked] = await tx
      .select({ id: botQuestions.id })
      .from(botQuestions)
      .where(and(eq(botQuestions.roundId, round.id), eq(botQuestions.status, 'open')));
    if (asked) return no('question_open');
    const [flow] = await tx
      .select({ status: flowInstances.status })
      .from(flowInstances)
      .where(eq(flowInstances.id, round.flowInstanceId));
    if (flow?.status === 'running') return { how: 'retry', round };
  }
  return no('not_now');
}

/** Hands the words over with the service a person's click runs. */
export async function handToBot(
  tx: Tx,
  ctx: ActorCtx,
  connectors: ConnectorSources,
  userId: string,
  o: { ticketId: string; how: BotInstructWay; round: Round; words: string },
) {
  if (o.how === 'supplement')
    return addSupplement(tx, ctx, userId, o.ticketId, o.round.roundNo, o.words);
  if (o.how === 'retry') return retryIn(tx, ctx, userId, o.ticketId, { note: o.words });
  return reviewIn(
    tx,
    ctx,
    userId,
    o.ticketId,
    {
      decision: 'reject',
      round_no: o.round.roundNo,
      delivery_digest: o.round.deliveryDigest!,
      review_rev: o.round.reviewRev,
      comment: o.words,
    },
    connectors,
  );
}
