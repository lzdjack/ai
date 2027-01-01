// 一件事并到了哪件里（docs/10 §17.13 第 29、32、35 条）：留下的那件现在叫什么、点过去是哪里。留下的后来又并走了的，说最后那件。
// 以看的人的身份读，看不到的是 null。
import type { AiMergedInto, AiOpenedRef } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { aiSessions, aiTasks, tickets } from '../db/schema/index.ts';
import { mergedInto, primaryOf } from '../repo/request-repo.ts';

/** 对话里开的事：一个任务，或者提的一个问题 */
export type OpenedRef = AiOpenedRef & { type: 'task' | 'request' };

export interface Merged {
  into: AiMergedInto;
  /** 留下的那件，对话接着看它 */
  ref: OpenedRef | null;
}

/** 并到了这张单；单子自己也并走了就是最后那张 */
export async function ticketMerged(tx: Tx | Orm, ticketId: string): Promise<Merged | null> {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId));
  const now = t?.deletedAt ? await mergedInto(tx, ticketId) : t;
  if (!now) return null;
  const first = await primaryOf(tx, now.id);
  return {
    into: { no: now.no, title: now.title, ticket_id: now.id, session_id: null },
    ref: first ? { type: 'request', id: first.id } : null,
  };
}

/** 任务并到了哪件；没并走的是 null */
export async function taskMerged(
  tx: Tx | Orm,
  t: Pick<typeof aiTasks.$inferSelect, 'mergeInto' | 'mergeIntoType'>,
): Promise<Merged | null> {
  let at = t;
  // 一件并一件，绕不回来；链子多长看人合了几次
  for (let i = 0; i < 20 && at.mergeInto; i++) {
    if (at.mergeIntoType === 'ticket') return ticketMerged(tx, at.mergeInto);
    const [x] = await tx
      .select({ task: aiTasks, title: aiSessions.title })
      .from(aiTasks)
      .innerJoin(aiSessions, eq(aiSessions.id, aiTasks.sessionId))
      .where(eq(aiTasks.id, at.mergeInto));
    if (!x) return null;
    if (!x.task.mergeInto || x.task.status === 'active')
      return {
        into: { no: null, title: x.title ?? '', ticket_id: null, session_id: x.task.sessionId },
        ref: { type: 'task', id: x.task.id },
      };
    at = x.task;
  }
  return null;
}
