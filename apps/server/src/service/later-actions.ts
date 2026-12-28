// 「要你点头才做」（docs/06 §16.20.1 U3）：修单时 AI 先没做的动作。看结果时列给负责人，他点「做」就用「只放这一次」
// 放行（ai-guard-service.ts），再叫醒当时那个会话去做这一件；不点就一直不做。
import {
  AI_GUARD_DEFAULTS,
  type AiActionTier,
  type AiSessionView,
  type LaterAction,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import {
  aiBlockedActions,
  aiInbox,
  aiOutletClaims,
  aiSessions,
  aiSessionViews,
  aiSettings,
  aiTasks,
} from '../db/schema/index.ts';
import { LATER_DETAIL_CHARS, laterWords, sameActionOf } from '../ai/guard.ts';
import { postAiInbox } from '../ai/inbox.ts';
import { MOBILE_ARGS_MAX } from '../ai/tools.ts';
import { roundAsks } from '../repo/ai-task-repo.ts';

type Blocked = typeof aiBlockedActions.$inferSelect;

/** 点「做」要不要在本机验证本人：空间把这一档设成了这样 */
export async function laterStrongAuth(tx: Tx, tier: string): Promise<boolean> {
  const [row] = await tx.select({ guard: aiSettings.guard }).from(aiSettings);
  return (row?.guard ?? AI_GUARD_DEFAULTS).tiers[tier as AiActionTier] === 'ask_strong';
}

/** 手机上看不全原文的只能在电脑上点 */
export const laterPcOnly = (r: Pick<Blocked, 'detail'>) => r.detail.length > MOBILE_ARGS_MAX;

export interface TicketWork {
  /** 先没做的，按先后；做过又被拦的是新的一条 */
  later: { action: LaterAction; at: Date }[];
  /** 断了自己接上的时刻 */
  resumed: Date[];
  /** 现在这一轮 AI 停下来问过几次；看不到这个任务的人为空 */
  asked: number | null;
}

/** 一张单的任务（含子任务）里先没做的和自己接上的。只有任务的主人看得见自己会话里的 */
export async function ticketWork(
  tx: Tx,
  userId: string,
  ticketId: string,
  /** 现在这一轮的流程 */
  flowId: string | null,
): Promise<TicketWork> {
  const tasks = await tx
    .select({ id: aiTasks.id, sessionId: aiTasks.sessionId, flow: aiTasks.workflowInstanceId })
    .from(aiTasks)
    .where(
      sql`${aiTasks.workItemId} = ${ticketId}::uuid
        or ${aiTasks.parentTaskId} in (select t.id from ai_tasks t where t.work_item_id = ${ticketId}::uuid)`,
    );
  const sessions = tasks.flatMap((t) => (t.sessionId ? [t.sessionId] : []));
  if (!sessions.length) return { later: [], resumed: [], asked: null };
  const rows = await tx
    .select()
    .from(aiBlockedActions)
    .where(
      and(
        inArray(aiBlockedActions.sessionId, sessions),
        eq(aiBlockedActions.kind, 'later'),
        eq(aiBlockedActions.ownerUserId, userId),
      ),
    )
    .orderBy(asc(aiBlockedActions.createdAt));
  const resumed = await tx
    .select({ at: aiInbox.createdAt })
    .from(aiInbox)
    .where(and(inArray(aiInbox.sessionId, sessions), sql`client_msg_id like 'resume:%'`));
  const claims = rows.some((r) => r.usedAt)
    ? await tx
        .select()
        .from(aiOutletClaims)
        .where(inArray(aiOutletClaims.sessionId, sessions))
        .orderBy(asc(aiOutletClaims.claimedAt))
    : [];
  const busy = rows.some((r) => r.releasedAt && !r.usedAt) ? await working(tx, sessions) : null;
  const stateOf = (r: Blocked): LaterAction['state'] => {
    if (!r.releasedAt) return 'todo';
    // 点过以后叫醒过它，它停下了还没做：没做成
    if (!r.usedAt) return busy!.has(r.sessionId) ? 'doing' : 'failed';
    const claim = claims.find(
      (c) =>
        c.sessionId === r.sessionId &&
        c.claimedAt >= r.releasedAt! &&
        sameActionOf(c.toolName, c.argsDigest) === r.actionDigest,
    );
    if (claim?.status === 'succeeded') return 'done';
    return claim?.status === 'failed' || claim?.status === 'uncertain' ? 'failed' : 'doing';
  };
  const strong = new Set<string>();
  for (const tier of new Set(rows.map((r) => r.tier)))
    if (await laterStrongAuth(tx, tier)) strong.add(tier);
  const round = tasks.find((t) => t.flow && t.flow === flowId);
  return {
    asked: round ? (await roundAsks(tx, round.id)).filter((x) => x.question?.blocked).length : null,
    later: rows.map((r) => ({
      at: r.createdAt,
      action: {
        id: r.id,
        action: r.action,
        detail: laterWords(r.toolName, r.detail),
        state: stateOf(r),
        strong_auth: strong.has(r.tier),
        pc_only: laterPcOnly(r),
      },
    })),
    resumed: resumed.map((r) => r.at),
  };
}

/** 哪些会话还在干活：有回合在跑，或有没读的输入 */
async function working(tx: Tx, sessions: string[]): Promise<Set<string>> {
  const views = await tx
    .select({ id: aiSessionViews.sessionId, view: aiSessionViews.view })
    .from(aiSessionViews)
    .where(inArray(aiSessionViews.sessionId, sessions));
  const queued = await tx
    .selectDistinct({ id: aiInbox.sessionId })
    .from(aiInbox)
    .where(and(inArray(aiInbox.sessionId, sessions), eq(aiInbox.status, 'queued')));
  return new Set([
    ...views.filter((v) => (v.view as AiSessionView | null)?.turn).map((v) => v.id),
    ...queued.map((q) => q.id),
  ]);
}

/** 放行以后叫醒当时那个会话，只做这一件；返回要唤醒的写入单位 */
export async function doLater(tx: Tx, b: Blocked): Promise<string> {
  const whole = b.detail.length < LATER_DETAIL_CHARS;
  await postAiInbox(tx, {
    sessionId: b.sessionId,
    clientMsgId: `later:${b.id}`,
    kind: 'material',
    payload: {
      text: `The person looked at something you put off and agreed to it: ${b.action}. Do this one thing now and nothing else: call ${b.toolName} once more with exactly the same arguments${whole ? `: ${b.detail}` : ' as before'}. Then say in one sentence how it went and stop. Do not change any code and do not hand the task in again.`,
      hidden: true,
    },
  });
  const [s] = await tx
    .select({ id: aiSessions.durableSessionId })
    .from(aiSessions)
    .where(eq(aiSessions.id, b.sessionId));
  return s!.id;
}
