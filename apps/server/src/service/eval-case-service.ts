// Eval cases (docs/06 §2.13, §8 item 6): every reviewed round is frozen once, in the same transaction
// as the decision that makes it final. A round sent back is a negative sample at once; an approved
// round becomes a pass only when its ticket is done (released, or nothing comes after the review),
// because a later retest or MR review can still send it back. A round approved although a check did not
// hold (06 §5.7 gate 'soft') is no pass: a replay has nothing to tell a good fix from a bad one by.
import type { DeliveryCard } from '@cloudcraft/core-protocol';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import {
  acceptanceChecks,
  evalCases,
  reviews,
  rounds,
  tickets,
  verifyRuns,
} from '../db/schema/index.ts';
import { insertRow } from '../db/write.ts';

export type RejectCause = 'code_rejected' | 'test_rejected' | 'mr_rejected';

/**
 * Freezes the round as an eval case unless it already is one. Rounds without a delivery card (no
 * code delivered, stopped before review) are not cases: there is nothing to replay against.
 */
export async function freezeEvalCase(
  tx: Tx,
  ctx: ActorCtx,
  roundId: string,
  outcome:
    | { label: 'approved' }
    | {
        label: 'rejected';
        cause: RejectCause;
        comment: string;
        category?: string | null;
        location?: unknown;
      },
) {
  const [done] = await tx
    .select({ id: evalCases.id })
    .from(evalCases)
    .where(eq(evalCases.roundId, roundId));
  if (done) return null;
  const [round] = await tx.select().from(rounds).where(eq(rounds.id, roundId));
  const card = round?.deliveryPayload as DeliveryCard | null | undefined;
  if (!round || !card?.repos?.length) return null;
  // a person's own fix says nothing about the Bot (06 §3.1 我来接手)
  if (round.executorType === 'human') return null;
  // the person let it through for reasons the checks do not know: its repro may not hold even on the
  // accepted change, and a replay as good as it would fail the same check
  if (outcome.label === 'approved' && card.failed_checks?.length) return null;
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, round.ticketId));
  const [verify] = await tx
    .select()
    .from(verifyRuns)
    .where(eq(verifyRuns.roundId, round.id))
    .orderBy(desc(verifyRuns.createdAt))
    .limit(1);
  // a Bug's acceptance check is its repro (06 §16.12); its tests sit on the blind task's commits,
  // not necessarily on the delivered ones, so a replay takes them from there
  const [check] = await tx
    .select({ heads: acceptanceChecks.heads, tests: acceptanceChecks.tests })
    .from(acceptanceChecks)
    .where(and(eq(acceptanceChecks.workItemId, round.ticketId), isNull(acceptanceChecks.deletedAt)))
    .orderBy(desc(acceptanceChecks.createdAt))
    .limit(1);
  return insertRow(tx, ctx, evalCases, {
    projectId: round.projectId,
    ticketId: round.ticketId,
    roundId: round.id,
    roundNo: round.roundNo,
    label: outcome.label,
    rejectCause: outcome.label === 'rejected' ? outcome.cause : null,
    ticketSnapshot: {
      title: t!.title,
      body: t!.body,
      repro_steps: t!.reproSteps,
      priority: t!.priority,
      external_key: t!.externalKey,
      source_snapshot: t!.sourceSnapshot,
    },
    repos: card.repos,
    repro: {
      tests: card.repro.tests,
      browser: card.repro.browser,
      acceptance: check?.tests.length ? check : null,
      verdict: verify?.verdict ?? null,
      digests: verify?.digests ?? {},
    },
    review:
      outcome.label === 'rejected'
        ? {
            comment: outcome.comment,
            category: outcome.category ?? null,
            location: outcome.location ?? null,
          }
        : null,
    riskLevel: round.riskLevel,
    model: card.model,
    skillsSnapshot: round.skillsSnapshot,
  });
}

/**
 * The round's ticket is done (its delivery finished, or nothing comes after the review): the round
 * is a pass if a reviewer approved it and every check held.
 */
export async function freezeApprovedRound(tx: Tx, ctx: ActorCtx, roundId: string) {
  const [review] = await tx
    .select({ result: reviews.result })
    .from(reviews)
    .where(eq(reviews.roundId, roundId));
  if (review?.result !== 'approved') return null;
  return freezeEvalCase(tx, ctx, roundId, { label: 'approved' });
}
