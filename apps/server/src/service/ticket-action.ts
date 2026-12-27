// What a person can have the Bot on a ticket told in words (docs/06 §16.1), the way the ticket's status
// allows; what runs is the service a click on the page runs.
import type { BotInstructWay } from '@cloudcraft/core-protocol';
import { and, eq } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { flowInstances, rounds, ticketAssignees, type tickets } from '../db/schema/index.ts';
import { addSupplement } from './supplement-service.ts';
import { retryIn, reviewable, ticketNo } from './ticket-service.ts';

type Ticket = typeof tickets.$inferSelect;
type Round = typeof rounds.$inferSelect;

/** What people call a ticket: its number on the platform it was collected from, else ours. */
export const ticketName = (t: { seqNo: number | null; externalKey: string | null }) =>
  t.externalKey ?? ticketNo(t.seqNo);

/** How the Bot can be told something about this ticket now; else why not. */
export async function botWayOf(
  tx: Tx,
  userId: string,
  t: Ticket,
): Promise<{ how: BotInstructWay; round: Round } | { how: null; why: string }> {
  const no = (why: string) => ({ how: null, why: `bot_instruct.${why}` }) as const;
  const [mine] = await tx
    .select({ id: ticketAssignees.id })
    .from(ticketAssignees)
    .where(and(eq(ticketAssignees.ticketId, t.id), eq(ticketAssignees.userId, userId)));
  if (!mine) return no('not_assignee');
  const [round] = await tx
    .select()
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
  if (!round) return no('not_now');
  if (round.executorType === 'human') return no('taken_over');
  if (t.status === 'fixing' && round.status === 'fixing') return { how: 'supplement', round };
  if ('round' in (await reviewable(tx, userId, t))) return { how: 'reject', round };
  if (t.status === 'needs_help' && round.status === 'needs_help' && round.flowInstanceId) {
    const [flow] = await tx
      .select({ status: flowInstances.status })
      .from(flowInstances)
      .where(eq(flowInstances.id, round.flowInstanceId));
    if (flow?.status === 'running') return { how: 'retry', round };
  }
  return no('not_now');
}

/** Hands the words over with the service a person's click runs; 「reject」 is the action 打回 (actions/). */
export async function handToBot(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  o: {
    ticketId: string;
    how: Exclude<BotInstructWay, 'reject'>;
    round: typeof rounds.$inferSelect;
    words: string;
  },
) {
  if (o.how === 'supplement')
    return addSupplement(tx, ctx, userId, o.ticketId, o.round.roundNo, o.words);
  return retryIn(tx, ctx, userId, o.ticketId, { note: o.words });
}
