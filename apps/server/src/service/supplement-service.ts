// People's notes to the Bot while its round runs (docs/06 §5.5 messages; design PC-工单-修复中). Kept on
// the round; the executor that runs an AI step of it hears of them with its heartbeats and tells back
// what the model did with each: sent → read → adopted or declined. A step of the round started later
// gets them with its task. The status only goes forward, so a late or repeated report changes nothing.
import { planIfSaid } from './plan-service.ts';
import crypto from 'node:crypto';
import {
  maskSecrets,
  SUPPLEMENT_STATUSES,
  type HeartbeatResponse,
  type SupplementAck,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import {
  flowInstances,
  nodeRuns,
  rounds,
  ticketAssignees,
  tickets,
  workItems,
  type StoredSupplement,
} from '../db/schema/index.ts';
import { redact, updateRow } from '../db/write.ts';
import { AI_TASK_STEP } from '../orchestrator/flow.ts';
import { enqueueWork } from '../orchestrator/queue.ts';
import { leaseOwner } from '../repo/runner-repo.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { noteText } from './same-tell.ts';
import { ticketSummary } from './ticket-service.ts';

/** notes of one round at most: they are for steering it, not a conversation */
const ROUND_NOTES = 20;
/** unread ones a heartbeat brings at once (its frame stays small); the rest come with the next */
const HEARTBEAT_NOTES = 5;

const rank = (s: string) =>
  s === 'declined'
    ? SUPPLEMENT_STATUSES.indexOf('read') + 0.5
    : SUPPLEMENT_STATUSES.indexOf(s as (typeof SUPPLEMENT_STATUSES)[number]);

export async function publishTicket(tx: Tx, ctx: ActorCtx, t: typeof tickets.$inferSelect) {
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: t.id,
    op: 'upsert',
    rev: t.rev,
    projectId: t.projectId,
    row: ticketSummary(t),
  });
}

/** An assignee's note to the Bot working on the round now; inside the caller's transaction. */
export async function addSupplement(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ticketId: string,
  roundNo: number,
  text: string,
): Promise<void> {
  const [t] = await tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)))
    .for('update');
  if (!t) throw new ApiFailure(404, 'ticket.not_found');
  const [mine] = await tx
    .select({ id: ticketAssignees.id })
    .from(ticketAssignees)
    .where(and(eq(ticketAssignees.ticketId, ticketId), eq(ticketAssignees.userId, userId)));
  if (!mine) throw new ApiFailure(403, 'bot_instruct.not_assignee');
  const [round] = await tx
    .select()
    .from(rounds)
    .where(and(eq(rounds.ticketId, ticketId), eq(rounds.roundNo, roundNo)))
    .for('update');
  if (
    t.status !== 'fixing' ||
    t.currentRound !== roundNo ||
    round?.status !== 'fixing' ||
    round.executorType === 'human'
  )
    throw new ApiFailure(409, 'bot_instruct.not_running');
  if (round.supplements.filter((s) => !s.report).length >= ROUND_NOTES)
    throw new ApiFailure(409, 'bot_instruct.too_many');
  const note: StoredSupplement = {
    id: crypto.randomUUID(),
    // 像密码的先遮住再存（§16.20.1 第 48 条）
    text: maskSecrets(text).text,
    by: userId,
    at: new Date().toISOString(),
    status: 'sent',
    note: null,
  };
  await updateRow(tx, ctx, rounds, round.id, {
    supplements: [...round.supplements, note],
  } as never);
  // the task doing the round's AI step gets it as a message (06 §16.2 D6, ai-node-service.ts)
  if (round.flowInstanceId)
    await enqueueWork(tx, ctx, {
      kind: AI_TASK_STEP,
      singletonKey: `supplement:${note.id}`,
      payload: { flow_instance_id: round.flowInstanceId, supplement_id: note.id },
    });
  await publishTicket(tx, ctx, t);
  await planIfSaid(tx, ctx, ticketId, text);
}

/** What an AI step of the round is given with its task: what the Bot has not turned down. */
export async function supplementsFor(tx: Tx, flowId: string) {
  const [round] = await tx
    .select({ supplements: rounds.supplements })
    .from(rounds)
    .where(eq(rounds.flowInstanceId, flowId));
  return (round?.supplements ?? [])
    .filter((s) => s.status !== 'declined')
    .map((s) => ({ id: s.id, text: noteText(s) }));
}

/** Notes the runner's AI steps have not read yet, for its heartbeat. */
export async function unreadSupplements(
  tx: Tx,
  workItemIds: string[],
): Promise<NonNullable<HeartbeatResponse['supplements']>> {
  if (!workItemIds.length) return [];
  const items = await tx
    .select({ id: workItems.id, payload: workItems.payload })
    .from(workItems)
    .where(inArray(workItems.id, workItemIds));
  const runIds = items.flatMap((w) => (w.payload as { node_run_id?: string }).node_run_id ?? []);
  if (!runIds.length) return [];
  const rows = await tx
    .select({ runId: nodeRuns.id, supplements: rounds.supplements })
    .from(nodeRuns)
    .innerJoin(rounds, eq(rounds.flowInstanceId, nodeRuns.flowInstanceId))
    .where(and(inArray(nodeRuns.id, runIds), eq(rounds.status, 'fixing')));
  return rows
    .flatMap((r) => {
      const item = items.find(
        (w) => (w.payload as { node_run_id?: string }).node_run_id === r.runId,
      );
      return r.supplements
        .filter((s) => s.status === 'sent')
        .map((s) => ({ work_item_id: item!.id, id: s.id, text: noteText(s) }));
    })
    .slice(0, HEARTBEAT_NOTES);
}

/**
 * What the model did with notes, from a runner that says it runs the step. Only for work it holds (its
 * lease, or the write-back that ends it); ids of another round are not found there and change nothing.
 */
export async function applySupplementAcks(
  tx: Tx,
  ctx: ActorCtx,
  runnerId: string,
  acks: ({ work_item_id: string } & SupplementAck)[],
): Promise<void> {
  for (const itemId of new Set(acks.map((a) => a.work_item_id))) {
    const list = acks.filter((a) => a.work_item_id === itemId);
    const [item] = await tx
      .select({ payload: workItems.payload })
      .from(workItems)
      .where(
        and(
          eq(workItems.id, itemId),
          eq(workItems.leaseOwner, leaseOwner(runnerId)),
          eq(workItems.status, 'leased'),
        ),
      );
    const runId = (item?.payload as { node_run_id?: string } | undefined)?.node_run_id;
    if (!runId) continue;
    const [found] = await tx
      .select({ id: rounds.id, ticketId: rounds.ticketId })
      .from(nodeRuns)
      .innerJoin(flowInstances, eq(flowInstances.id, nodeRuns.flowInstanceId))
      .innerJoin(rounds, eq(rounds.flowInstanceId, flowInstances.id))
      .where(eq(nodeRuns.id, runId));
    if (!found) continue;
    const [round] = await tx.select().from(rounds).where(eq(rounds.id, found.id)).for('update');
    let moved = false;
    const next = round!.supplements.map((s) => {
      const a = list
        .filter((x) => x.id === s.id)
        .sort((x, y) => rank(y.status) - rank(x.status))[0];
      if (!a || rank(a.status) <= rank(s.status)) return s;
      moved = true;
      return {
        ...s,
        status: a.status,
        note: a.note ? (redact(a.note) as string).slice(0, 500) : s.note,
      };
    });
    if (!moved) continue;
    await updateRow(tx, ctx, rounds, found.id, { supplements: next } as never);
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, found.ticketId));
    if (t) await publishTicket(tx, ctx, t);
  }
}
