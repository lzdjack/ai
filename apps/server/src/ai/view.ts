// 会话现在什么样（docs/06 §16.3 ai_session_views）：列表和重连先读它，不用翻会话记录。worker 看到记录变了就在内存里
// 算一遍，和上次写的不一样才写库，所以逐字输出不产生写入；worker 没了由接手的重新算。
import {
  AI_TURN_END_ENTRY,
  type AiSessionView,
  type AiActionTier,
  type AiCardField,
  type AiTaintSource,
  type AiTurnEnd,
  type UserChangeKind,
} from '@cloudcraft/core-protocol';
import {
  InboxDoc,
  LiveDoc,
  type Context,
  type ConversationId,
  type ConversationView,
  type Harness,
  type LiveState,
} from '@cloudcraft/durable-session';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Orm } from '../db/client.ts';
import {
  aiApprovals,
  aiDurableSessions,
  aiSessions,
  aiSessionViews,
  aiTasks,
} from '../db/schema/index.ts';
import { sessionChanged } from '../repo/ai-repo.ts';
import type { AiSessionLease } from './sessions.ts';
import { endReason } from './turn-end.ts';

/** 会话记录里和投影有关的部分；文字增量不在里面 */
/** 正在生成的这段文字：第几次尝试、到目前为止的全文 */
export interface Generating {
  turn: number;
  attempt: number;
  text: string;
}

function generating({ docs }: ConversationView): Generating | null {
  const live = docs[LiveDoc.definition.kind] as LiveState | undefined;
  const g = live?.generation;
  const turn = live?.run?.inputs[0];
  if (!g?.message || turn === undefined) return null;
  const content = (g.message as { content?: { type: string; text?: string }[] }).content ?? [];
  const text = content.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('');
  return { turn: Number(turn), attempt: g.attempt, text };
}

function watched({ docs, entries }: ConversationView) {
  const live = docs[LiveDoc.definition.kind] as LiveState | undefined;
  const inbox = docs[InboxDoc.definition.kind] as
    { items: { id: number; mode: string }[] } | undefined;
  const { run, runFailure } = live ?? {};
  // 熔断也是靠停止收尾的，真正的原因在刚写下的那条说明里
  const note = entries.at(-1);
  const noted = note?.kind === AI_TURN_END_ENTRY ? (note.data as unknown as AiTurnEnd) : undefined;
  return {
    run: run?.inputs.length ? { id: run.inputs[0]!, inputs: [...run.inputs] } : null,
    end: runFailure
      ? { reason: noted?.reason ?? endReason(runFailure), detail: runFailure.detail ?? null }
      : null,
    queued: (inbox?.items ?? []).filter((x) => x.mode !== 'write').map((x) => x.id),
    tools: (live?.tools ?? []).map((t) => `${t.callId}:${t.status}`),
  };
}

/**
 * 会话列表跟着变的几种时刻：回合开始、结束，出了新的确认卡。列表读的就是这份快照，所以和写它同一事务，收到推送再读
 * 一定读到新的。卡被处理不在这里：列表以确认卡表为准，由改卡的那个事务推（approvals.ts、inbox.ts）。和库里上一份
 * 比，换了进程接手也不会重复推。
 */
function changes(before: AiSessionView | undefined, now: AiSessionView): UserChangeKind[] {
  const old = before?.turn?.id;
  const turn = now.turn?.id;
  const known = new Set(before?.approvals.map((c) => c.id));
  return [
    ...(old !== undefined && old !== turn ? (['turn_ended'] as const) : []),
    ...(turn !== undefined && turn !== old ? (['turn_started'] as const) : []),
    ...(now.approvals.some((c) => !known.has(c.id)) ? (['card_count'] as const) : []),
  ];
}

export class SessionView {
  #now: ReturnType<typeof watched> | undefined;
  #seen = '';
  #written = '';
  /** 排队消息的提交编号 → ai_inbox 的编号 */
  readonly #inboxIds = new Map<number, string | null>();
  #detach: (() => void) | undefined;

  constructor(
    private readonly o: {
      harness: Harness;
      lease: AiSessionLease;
      sessionId: string;
      conversationId: ConversationId;
      inTx: <T>(fn: (tx: Orm) => Promise<T>) => Promise<T>;
      /** 该写一次了 */
      onChange: () => void;
      /** 正在生成的文字变了（逐字输出，不写库） */
      onText?: (g: Generating | null) => void;
    },
  ) {}

  async start(context: Context): Promise<void> {
    const seen = await this.o.harness.observeConversation(
      this.o.conversationId,
      {
        advance: (call) => {
          if (call.kind === 'value') this.#take(call.value);
        },
        end: () => {},
      },
      context,
      { min: 1, max: 1 },
    );
    this.#detach = () => seen.detach();
    this.#take(seen.value);
  }

  stop(): void {
    this.#detach?.();
  }

  #take(value: ConversationView): void {
    this.o.onText?.(generating(value));
    this.#now = watched(value);
    const s = JSON.stringify(this.#now);
    if (s === this.#seen) return;
    this.#seen = s;
    this.o.onChange();
  }

  /** 和上次写的不一样就写 */
  async write(context: Context): Promise<void> {
    const now = this.#now;
    if (!now) return;
    for (const id of now.queued)
      if (!this.#inboxIds.has(id)) {
        const s = await this.o.harness.submission(id as never, context);
        this.#inboxIds.set(id, (await s?.status(context))?.requestId ?? null);
      }
    const { lease, sessionId } = this.o;
    await this.o.inTx(async (tx) => {
      // 任务的「新活动」（D6）：模型有输出、工具开始或结束都会走到这里；可能卡住按它算
      await tx
        .update(aiTasks)
        .set({ lastActivityAt: sql`now()` })
        .where(and(eq(aiTasks.sessionId, sessionId), eq(aiTasks.status, 'active')));
      const cards = await tx
        .select({
          id: aiApprovals.id,
          description: aiApprovals.systemDescription,
          tool_name: aiApprovals.toolName,
          tier: aiApprovals.tier,
          fields: aiApprovals.fields,
          rationale: aiApprovals.aiRationale,
          createdAt: aiApprovals.createdAt,
          risk_level: aiApprovals.riskLevel,
          mobile_allowed: aiApprovals.mobileAllowed,
          strong_auth: aiApprovals.strongAuth,
          taint_sources: aiApprovals.taintSources,
          can_remember: aiApprovals.canRemember,
          review_failed: aiApprovals.reviewFailed,
          expiresAt: aiApprovals.expiresAt,
        })
        .from(aiApprovals)
        .where(and(eq(aiApprovals.sessionId, sessionId), eq(aiApprovals.status, 'pending')))
        .orderBy(asc(aiApprovals.createdAt));
      const view: AiSessionView = {
        turn: now.run && { ...now.run, state: cards.length ? 'waiting' : 'running' },
        last_end: now.end,
        queued: now.queued.map((id) => ({
          turn_input: id,
          inbox_id: this.#inboxIds.get(id) ?? null,
        })),
        approvals: cards.map(({ expiresAt, createdAt, taint_sources, tier, fields, ...x }) => ({
          ...x,
          tier: tier as AiActionTier,
          fields: fields as AiCardField[],
          created_at: createdAt.toISOString(),
          taint_sources: taint_sources as AiTaintSource[],
          expires_at: expiresAt.toISOString(),
        })),
      };
      const text = JSON.stringify(view);
      if (text === this.#written) return;
      // 重答、换版本以后这个话题看的是另一条对话了，这条不再替它写
      const [bound] = await tx
        .select({ id: aiSessions.id })
        .from(aiSessions)
        .where(
          and(
            eq(aiSessions.id, sessionId),
            eq(aiSessions.conversationId, Number(this.o.conversationId)),
          ),
        );
      if (!bound) return;
      const [before] = await tx
        .select({ view: aiSessionViews.view })
        .from(aiSessionViews)
        .where(eq(aiSessionViews.sessionId, sessionId));
      const through = sql`(select next_seq - 1 from ${aiDurableSessions} where id = ${lease.durableSessionId}::uuid)`;
      await tx
        .insert(aiSessionViews)
        .values({ workspaceId: lease.workspaceId, sessionId, throughSeq: through, view })
        .onConflictDoUpdate({
          target: aiSessionViews.sessionId,
          set: { throughSeq: through, view, updatedAt: sql`now()` },
        });
      await sessionChanged(
        tx,
        sessionId,
        ...changes(before?.view as AiSessionView | undefined, view),
      );
      this.#written = text;
    });
  }
}
