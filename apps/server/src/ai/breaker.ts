// 熔断（docs/06 §16.7）：一个回合太久、或者同一个调用一直失败，就替用户按下停止，并说明原因。步数和连续被打断
// 的上限 pi-durable 自带（agent.maxTurns、restartLimit）；被规则拦下太多次也停（blockBreaker）。都从会话记录和确认卡现算，换了进程照样数得对。
import { canonicalJson, type AiTurnEndReason } from '@cloudcraft/core-protocol';
import {
  GenerationTask,
  hook,
  LiveDoc,
  ToolResultEntry,
  type Context,
  type Conversation,
  type ConversationId,
  type EntryRecord,
  type LiveState,
} from '@cloudcraft/durable-session';
import type { Orm } from '../db/client.ts';
import { approvalWaitMs } from './approvals.ts';
import { BLOCKED, guardOf, tooManyBlocks } from './guard.ts';
import type { AiToolSession } from './tools.ts';
import type { AiWorkerSettings } from './settings.ts';
import { entriesSince } from './turn-end.ts';

export type Trip = (conversationId: ConversationId, reason: AiTurnEndReason) => void;

/**
 * 一批工具结束后看这一批里有没有哪个调用（工具和参数都一样）最近 `limit` 次全失败了。被拦下没执行的
 * （插话、用户不同意）不算它失败。
 */
export const sameCallBreaker = (limit: number, trip: Trip) =>
  hook(GenerationTask, {
    async afterTools(_assistant, results, api, context) {
      const live = await api.snapshot(LiveDoc, api.conversationId, context);
      const round = new Set<number>(results);
      const entries = await entriesSince((...a) => api.entries(...a), live?.run?.first, context, {
        page: 20,
        enough: (found) => judge(found, round, limit) !== 'more',
      });
      if (judge(entries, round, limit) === 'trip') trip(api.conversationId, 'same_call_failed');
      return undefined;
    },
  });

/** `entries` 最新的在前，是这个回合的后一段；`more`：看到的还不够下结论 */
function judge(
  entries: readonly EntryRecord[],
  round: ReadonlySet<number>,
  limit: number,
): 'trip' | 'fine' | 'more' {
  const keys = new Map<string, string>();
  for (const e of entries) {
    const m = e.model?.[0];
    if (m?.role !== 'assistant') continue;
    for (const c of m.content)
      if (c.type === 'toolCall') keys.set(c.id, `${c.name} ${canonicalJson(c.arguments)}`);
  }
  const failures = new Map<string, number | 'ended'>();
  const inRound = new Set<string>();
  let seen = 0;
  for (const e of entries) {
    const m = e.model?.[0];
    if (!ToolResultEntry.is(e) || m?.role !== 'toolResult') continue;
    const key = keys.get(m.toolCallId);
    if (key === undefined) continue;
    const mine = round.has(e.id);
    if (mine) seen++;
    if (e.data.diagnostics.some((d) => d.code === 'blocked')) continue;
    if (mine) inRound.add(key);
    const n = failures.get(key) ?? 0;
    if (n !== 'ended') failures.set(key, m.isError ? n + 1 : 'ended');
  }
  const counts = [...inRound].map((key) => failures.get(key)!);
  if (counts.some((n) => n !== 'ended' && n >= limit)) return 'trip';
  return seen === round.size && counts.every((n) => n === 'ended') ? 'fine' : 'more';
}

/**
 * 自动审查熔断（§16.2 D10 第 4 层）：这一回合被规则拦下的调用太多，说明 AI 在反复试探，替用户停下。阈值是
 * 空间设置里的「连续几次、最近多少次里几次」。只数被规则拦下的，插话和用户不同意不算。
 */
export const blockBreaker = (inTx: <T>(fn: (tx: Orm) => Promise<T>) => Promise<T>, trip: Trip) =>
  hook(GenerationTask, {
    async afterTools(_assistant, results, api, context) {
      const live = await api.snapshot(LiveDoc, api.conversationId, context);
      const round = new Set<number>(results);
      const blocked: boolean[] = [];
      let hit = false;
      for (const e of await entriesSince((...a) => api.entries(...a), live?.run?.first, context)) {
        const m = e.model?.[0];
        if (!ToolResultEntry.is(e) || m?.role !== 'toolResult') continue;
        // pi-durable 把钩子拦下的说明包在自己的话里（Tool call blocked: …）
        const b =
          e.data.diagnostics.some((d) => d.code === 'blocked') &&
          m.content.some((c) => c.type === 'text' && c.text.includes(BLOCKED));
        if (b && round.has(e.id)) hit = true;
        blocked.push(b);
      }
      if (!hit) return undefined;
      const g = await inTx(guardOf);
      if (tooManyBlocks(blocked, g.auto_review)) trip(api.conversationId, 'too_many_blocks');
      return undefined;
    },
  });

/** 回合跑了多久（不算等人确认的时间）有没有过线；drive 循环每转一圈问一次 */
export function turnClock(
  s: AiWorkerSettings,
  inTx: <T>(fn: (tx: Orm) => Promise<T>) => Promise<T>,
) {
  /** 每条对话当前回合从哪一条开始、什么时候开始、等人多久 */
  const turns = new Map<number, { first: number; startedAt: number; waitedMs: number }>();
  return async (
    conversation: Conversation,
    session: AiToolSession,
    run: NonNullable<LiveState['run']>,
    context: Context,
  ): Promise<boolean> => {
    if (run.first === undefined || run.inputs.length === 0) return false;
    const { first } = run;
    let t = turns.get(conversation.id);
    if (t?.first !== first) {
      const entry = await conversation.commit((tx) => tx.entry(first), context);
      const at = entry?.model?.[0]?.timestamp ?? Date.now();
      turns.set(conversation.id, (t = { first, startedAt: at, waitedMs: 0 }));
    }
    const limit =
      session.kind === 'triage'
        ? session.aboutKind === 'request'
          ? session.comparing
            ? s.sameTurnMs
            : s.findTurnMs
          : s.triageTurnMs
        : session.kind === 'task'
          ? s.taskTurnMs
          : s.turnMs;
    const { startedAt } = t;
    const over = () => Date.now() - startedAt - t.waitedMs > limit;
    if (!over()) return false;
    t.waitedMs = await inTx((tx) => approvalWaitMs(tx, session.id, startedAt));
    return over();
  };
}
