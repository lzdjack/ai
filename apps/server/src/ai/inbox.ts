// 给 AI 会话的输入（docs/06 §16.3 ai_inbox）：接口进程写、持有会话的 worker 取。写入和「有活了」在同一事务，
// 并且先锁会话行，所以和 worker 还会话（releaseAiSession）、出确认卡（approvals.ts）不会错过对方。
import type {
  AiInboxChannel,
  AiInboxKind,
  AiInboxStatus,
  AiRejectReason,
  AiVoidReason,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { isWaiting } from './same-step.ts';
import { aiApprovals, aiDurableSessions, aiInbox, aiSessions } from '../db/schema/index.ts';
import { NotFoundError } from '../db/write.ts';
import { sessionChanged } from '../repo/ai-repo.ts';
import { settleCardNotices } from './card-notice.ts';

type AnyTx = Tx | Orm;

export interface InboxInput {
  sessionId: string;
  /** 客户端给的编号；同一编号再来一次返回原来那条 */
  clientMsgId: string;
  kind: AiInboxKind;
  payload?: Record<string, unknown>;
  expectedTurnId?: number;
  /** 人说的：在哪种客户端上；不写是云匠自己写的 */
  channel?: AiInboxChannel;
  /** 团队同事替谁发起的这一回合（重新分诊时记点击人，06 §16.18.1） */
  onBehalfOf?: string | null;
}

/** 这几种输入一到，会话里还没结论的确认卡就作废（§16.10 第 5 条） */
const VOIDS: Partial<Record<AiInboxKind, AiVoidReason>> = {
  message: 'interjected',
  steer: 'interjected',
  stop: 'stopped',
};

/**
 * 登记一条输入。待答的确认卡在同一事务里作废，`payload.voided` 记下停在这些卡上的调用，worker 据此叫醒它们；
 * 这时来的新消息按插话算，否则它要等一个不会再有答复的回合结束。
 */
export async function postAiInbox(tx: AnyTx, m: InboxInput) {
  // 以调用者身份读：别人的会话在这里就找不到
  const [session] = await tx
    .select({
      workspaceId: aiSessions.workspaceId,
      durableSessionId: aiSessions.durableSessionId,
    })
    .from(aiSessions)
    .where(eq(aiSessions.id, m.sessionId));
  if (!session) throw new NotFoundError();
  await tx
    .update(aiDurableSessions)
    .set({
      wakeAt: sql`least(wake_at, clock_timestamp())`,
      ...(m.kind === 'stop' ? { stopSince: sql`coalesce(stop_since, clock_timestamp())` } : {}),
      updatedAt: sql`now()`,
    })
    .where(eq(aiDurableSessions.id, session.durableSessionId));
  const [known] = await tx
    .select()
    .from(aiInbox)
    .where(and(eq(aiInbox.sessionId, m.sessionId), eq(aiInbox.clientMsgId, m.clientMsgId)));
  // fresh：这次才登记的；两端同时发同一个编号，后到的在上面那把行锁后面等着，这里读到先到的那条
  if (known) return { ...known, fresh: false };
  const reason = VOIDS[m.kind];
  const voided = reason
    ? await tx
        .update(aiApprovals)
        .set({ status: 'voided', voidReason: reason, updatedAt: sql`now()` })
        .where(and(eq(aiApprovals.sessionId, m.sessionId), eq(aiApprovals.status, 'pending')))
        .returning({ id: aiApprovals.id, callKey: aiApprovals.callKey })
    : [];
  if (voided.length) {
    await sessionChanged(tx, m.sessionId, 'card_count');
    await settleCardNotices(
      tx,
      session.workspaceId,
      voided.map((x) => x.id),
    );
  }
  const [row] = await tx
    .insert(aiInbox)
    .values({
      workspaceId: session.workspaceId,
      sessionId: m.sessionId,
      clientMsgId: m.clientMsgId,
      ...(m.channel ? { channel: m.channel } : {}),
      kind: voided.length && m.kind === 'message' ? 'steer' : m.kind,
      payload: {
        ...m.payload,
        ...(voided.length ? { voided: voided.map((x) => x.callKey).filter(isWaiting) } : {}),
      },
      expectedTurnId: m.expectedTurnId,
      ...(m.onBehalfOf ? { onBehalfOf: m.onBehalfOf } : {}),
      orderNo: sql`(select coalesce(max(order_no), 0) + 1 from ai_inbox where session_id = ${m.sessionId}::uuid)`,
    })
    .returning();
  return { ...row!, fresh: true };
}

/** 持有者取走还没处理的输入；取走就算看到了停止，别的进程不用再来接手 */
export async function takeInbox(tx: AnyTx, durableSessionId: string) {
  const rows = await queuedInbox(tx, durableSessionId);
  if (rows.some((x) => x.kind === 'stop'))
    await tx
      .update(aiDurableSessions)
      .set({ stopSince: null })
      .where(eq(aiDurableSessions.id, durableSessionId));
  return rows;
}

const queued = (durableSessionId: string) =>
  and(eq(aiSessions.durableSessionId, durableSessionId), eq(aiInbox.status, 'queued'));

/**
 * 一个写入单位里还没处理的输入，按到达顺序。处理完再 settle：中间崩了会再取到，pi-durable 靠 requestId
 * （这条的 id）认出来，只生效一次。
 */
export const queuedInbox = (tx: AnyTx, durableSessionId: string) =>
  tx
    .select({
      id: aiInbox.id,
      sessionId: aiInbox.sessionId,
      clientMsgId: aiInbox.clientMsgId,
      conversationId: aiSessions.conversationId,
      kind: aiInbox.kind,
      payload: aiInbox.payload,
      expectedTurnId: aiInbox.expectedTurnId,
    })
    .from(aiInbox)
    .innerJoin(aiSessions, eq(aiSessions.id, aiInbox.sessionId))
    .where(queued(durableSessionId))
    .orderBy(asc(aiInbox.createdAt), asc(aiInbox.orderNo));

export async function hasQueuedInbox(tx: AnyTx, durableSessionId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: aiInbox.id })
    .from(aiInbox)
    .innerJoin(aiSessions, eq(aiSessions.id, aiInbox.sessionId))
    .where(queued(durableSessionId))
    .limit(1);
  return rows.length > 0;
}

export type QueuedInput = Awaited<ReturnType<typeof queuedInbox>>[number];

export async function settleInbox(
  tx: AnyTx,
  id: string,
  status: Exclude<AiInboxStatus, 'queued'> = 'consumed',
  rejectReason?: AiRejectReason,
): Promise<void> {
  await tx
    .update(aiInbox)
    .set({ status, rejectReason, updatedAt: sql`now()` })
    .where(and(eq(aiInbox.id, id), eq(aiInbox.status, 'queued')));
}

/** 撤回要撤的那条：同一会话里客户端编号是它的 */
export async function inboxByClientId(tx: AnyTx, sessionId: string, clientMsgId: string) {
  const [x] = await tx
    .select({ id: aiInbox.id, status: aiInbox.status })
    .from(aiInbox)
    .where(and(eq(aiInbox.sessionId, sessionId), eq(aiInbox.clientMsgId, clientMsgId)));
  return x;
}

export const markWithdrawn = (tx: AnyTx, id: string) =>
  tx
    .update(aiInbox)
    .set({ status: 'withdrawn', updatedAt: sql`now()` })
    .where(eq(aiInbox.id, id));
