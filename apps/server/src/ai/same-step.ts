// 同一步里的几件事（docs/10 §4.7）：模型一条消息里发几个调用，改东西的照顺序一件一件做。要人点的合成一张卡：轮到
// 第一件时把后面也要点的一起出好，先按「哪条消息的哪个调用」占位（aheadKey），轮到时换成自己的任务编号。
import { AI_REPORT_ENTRY, type AiActionTier } from '@cloudcraft/core-protocol';
import {
  byBackup,
  type Context,
  type EntryRecord,
  type HookApi,
  type ToolSlot,
} from '@cloudcraft/durable-session';
import { and, eq, inArray } from 'drizzle-orm';
import type { Orm } from '../db/client.ts';
import { aiApprovals, aiBlockedActions } from '../db/schema/index.ts';
import { redact } from '../db/write.ts';
import { saidIn } from './refs.ts';
import { entriesSince } from './turn-end.ts';

export interface StepCall {
  id: string;
  name: string;
  arguments: object;
}

/** 模型的一条消息：它在会话记录里的编号，和里面的调用 */
export interface Step {
  entry: number;
  calls: StepCall[];
}

const AHEAD = 'ahead:';
/** 还没轮到的那件先用它占位 */
export const aheadKey = (step: Step, callId: string) => `${AHEAD}${step.entry}:${callId}`;
/** 这张卡上停着调用；占位的还没轮到，没有谁要叫醒 */
export const isWaiting = (callKey: string) => !callKey.startsWith(AHEAD);

const textOf = (c: string | readonly { type: string; text?: string }[]) =>
  typeof c === 'string'
    ? c
    : c.flatMap((x) => (x.type === 'text' && x.text ? [x.text] : [])).join('\n');

/** 发出这个调用的那条消息 */
const askedIn = (e: EntryRecord, callId: string) => {
  const m = e.model?.[0];
  return m?.role === 'assistant' && m.content.some((c) => c.type === 'toolCall' && c.id === callId)
    ? m
    : null;
};

export async function stepOf(
  api: HookApi,
  first: number | undefined,
  callId: string,
  context: Context,
): Promise<Step | null> {
  const found = await entriesSince((...a) => api.entries(...a), first as never, context, {
    page: 50,
    enough: (all) => all.some((e) => askedIn(e, callId)),
  });
  for (const e of found) {
    const m = askedIn(e, callId);
    if (m)
      return {
        entry: Number(e.id),
        calls: m.content.flatMap((c) =>
          c.type === 'toolCall' ? [{ id: c.id, name: c.name, arguments: c.arguments }] : [],
        ),
      };
  }
  return null;
}

export interface Said {
  /** 这一回合用户说的话（原话和插话），给自动审查 */
  words: string;
  /** AI 发出这个调用时自己说的话，只上卡 */
  rationale: string | null;
  /** 发出这个调用的是备用模型（docs/10 §13.5） */
  backup: boolean;
}

export async function turnSaid(
  api: HookApi,
  first: number | undefined,
  callId: string,
  context: Context,
): Promise<Said> {
  const entries = await entriesSince((...a) => api.entries(...a), first as never, context);
  const said: string[] = [];
  let rationale: string | null = null;
  let backup = false;
  for (const e of entries) {
    const m = e.model?.[0];
    if (m?.role === 'user' && e.kind !== AI_REPORT_ENTRY) said.unshift(saidIn(e));
    const asked = askedIn(e, callId);
    if (asked) {
      rationale =
        (redact(textOf(asked.content)) as string).trim().slice(0, RATIONALE_CHARS) || null;
      backup = byBackup(asked);
    }
  }
  return { words: said.join('\n\n').slice(-WORDS_CHARS), rationale, backup };
}
const WORDS_CHARS = 8_000;
const RATIONALE_CHARS = 500;

/** 轮到先出好的那件：卡换成它自己的编号。没有先出好的什么也不做 */
export const claimAhead = (tx: Orm, durableSessionId: string, ahead: string, callKey: string) =>
  tx
    .update(aiApprovals)
    .set({ callKey })
    .where(and(eq(aiApprovals.durableSessionId, durableSessionId), eq(aiApprovals.callKey, ahead)));

/**
 * 同一步里前面有一件会改东西的没做成，后面的就停下（docs/10 §4.7）：后面的可能要靠它，比如先转走事项再把人移出。
 * 人没点、点了不做、先记下来等人看的不算没做成。
 */
export async function brokeBefore(
  before: readonly ToolSlot[],
  o: {
    api: HookApi;
    context: Context;
    inTx<T>(fn: (tx: Orm) => Promise<T>): Promise<T>;
    durableSessionId: string;
    sessionId: string;
    /** 这一件会改什么；不归这里管的（在电脑上跑的）是 'read' */
    tierOf(slot: ToolSlot): Promise<AiActionTier>;
  },
): Promise<boolean> {
  const failed: string[] = [];
  for (const s of before) {
    if (s.entry === undefined || s.taskId === undefined) continue;
    const m = (await o.api.entry(s.entry, o.context))?.model?.[0];
    if (m?.role !== 'toolResult') continue;
    const refused = !!(m.details as { refused?: boolean } | undefined)?.refused;
    if ((m.isError || refused) && (await o.tierOf(s)) !== 'read') failed.push(String(s.taskId));
  }
  if (!failed.length) return false;
  const waived = await o.inTx(async (tx) => [
    ...(await tx
      .select({ key: aiApprovals.callKey })
      .from(aiApprovals)
      .where(
        and(
          eq(aiApprovals.durableSessionId, o.durableSessionId),
          inArray(aiApprovals.callKey, failed),
          eq(aiApprovals.status, 'denied'),
        ),
      )),
    ...(await tx
      .select({ key: aiBlockedActions.callKey })
      .from(aiBlockedActions)
      .where(
        and(
          eq(aiBlockedActions.sessionId, o.sessionId),
          inArray(aiBlockedActions.callKey, failed),
          eq(aiBlockedActions.kind, 'later'),
        ),
      )),
  ]);
  return failed.some((k) => !waived.some((w) => w.key === k));
}
