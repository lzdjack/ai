// 给 AI 会话的输入（docs/06 §16.3 ai_inbox）：接口进程写、持有会话的 worker 取。写入和「有活了」在同一事务，
// 并且先锁会话行，所以和 worker 还会话（releaseAiSession）不会错过对方。
import type { AiInboxKind } from '@cloudcraft/core-protocol';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { aiDurableSessions, aiInbox, aiSessions } from '../db/schema/index.ts';
import { NotFoundError } from '../db/write.ts';

type AnyTx = Tx | Orm;

export interface InboxInput {
  sessionId: string;
  /** 客户端给的编号；同一编号再来一次返回原来那条 */
  clientMsgId: string;
  kind: AiInboxKind;
  payload?: Record<string, unknown>;
  expectedTurnId?: number;
}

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
    .set({ wakeAt: sql`least(wake_at, clock_timestamp())`, updatedAt: sql`now()` })
    .where(eq(aiDurableSessions.id, session.durableSessionId));
  const [known] = await tx
    .select()
    .from(aiInbox)
    .where(and(eq(aiInbox.sessionId, m.sessionId), eq(aiInbox.clientMsgId, m.clientMsgId)));
  if (known) return known;
  const [row] = await tx
    .insert(aiInbox)
    .values({
      workspaceId: session.workspaceId,
      sessionId: m.sessionId,
      clientMsgId: m.clientMsgId,
      kind: m.kind,
      payload: m.payload ?? {},
      expectedTurnId: m.expectedTurnId,
      orderNo: sql`(select coalesce(max(order_no), 0) + 1 from ai_inbox where session_id = ${m.sessionId}::uuid)`,
    })
    .returning();
  return row!;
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
      conversationId: aiSessions.conversationId,
      kind: aiInbox.kind,
      payload: aiInbox.payload,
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

export async function consumeInbox(tx: AnyTx, id: string): Promise<void> {
  await tx
    .update(aiInbox)
    .set({ status: 'consumed', updatedAt: sql`now()` })
    .where(and(eq(aiInbox.id, id), eq(aiInbox.status, 'queued')));
}
