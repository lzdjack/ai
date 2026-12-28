// 确认卡（docs/06 §16.10）。工具停在卡上时不占进程；卡的状态以数据库为准，pi-durable 那边只有一个「有结果了」的
// 信号。加锁顺序一律先会话行后卡，和登记输入（inbox.ts）、出口认领一致。
import crypto from 'node:crypto';
import type {
  AiActionTier,
  AiApprovalStatus,
  AiCardField,
  AiTaintSource,
  AiVoidReason,
} from '@cloudcraft/core-protocol';
import { bool, defineSignal, obj } from '@cloudcraft/durable-session';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import type { LoginClient, SpokenVia } from '../db/events.ts';
import {
  accessKeys,
  aiAllowRules,
  aiApprovals,
  aiDurableSessions,
  aiInbox,
  aiSessions,
} from '../db/schema/index.ts';
import { settleCardNotices, tellCard } from './card-notice.ts';
import { sameActionOf } from './guard.ts';
import { NotFoundError } from '../db/write.ts';
import { sessionChanged } from '../repo/ai-repo.ts';
import { postAiInbox } from './inbox.ts';
import { argsDigest } from './outlet.ts';
import type { AiSessionLease } from './sessions.ts';

/** 叫醒停在卡上的调用；批没批、作废没有，醒来自己读卡 */
export const ApprovalSettled = defineSignal({
  name: 'cc.approval',
  version: 1,
  schema: obj({ settled: bool() }),
});
export const APPROVAL_KEY = 'approval';

/** 卡号由调用推出，重跑不会出第二张 */
export function approvalIdOf(durableSessionId: string, callKey: string): string {
  const h = crypto.createHash('sha256').update(`${durableSessionId}:${callKey}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface CardDraft {
  sessionId: string;
  callKey: string;
  toolName: string;
  args: unknown;
  /** 系统按工具和参数写的「要做什么」，不用 AI 的话 */
  description: string;
  fields: AiCardField[];
  /** AI 调这个工具时自己说的话 */
  rationale: string | null;
  tier: AiActionTier;
  riskLevel: string;
  policyVersion: string;
  origin: 'foreground' | 'background';
  mobileAllowed: boolean;
  strongAuth: boolean;
  taintSources: AiTaintSource[];
  canRemember: boolean;
  reviewFailed: boolean;
  /** 能批的人 */
  eligible: string[];
  ttlMs: number;
  /** 不用问人：自动审查放行的、放行规则放的，出卡时就是已批；先没做、后来有人点了「做」的写着是谁在哪里点的 */
  decided?: { via: 'auto_review' | 'rule' } | Released;
}

/** 谁在哪里点的「做」 */
export interface Released {
  via: LoginClient;
  by: string;
}

export type Gate =
  | { kind: 'interjected' }
  /** 没有卡 */
  | { kind: 'none' }
  | {
      kind: 'card';
      id: string;
      status: AiApprovalStatus;
      voidReason: AiVoidReason | null;
      expiresAt: number;
    };

/**
 * 调用开始前在一个事务里看清楚：有没有还没处理的插话或停止（会话行锁着，登记输入的人进不来）、卡怎么样了；
 * 需要卡又没有就出一张。`expired`：pi-durable 已经等到点了，还没人答复的卡就此过期。
 */
export async function passGate(
  tx: Orm,
  lease: AiSessionLease,
  o: { call: CardDraft | { sessionId: string; callKey: string }; turn: number[]; expired: boolean },
): Promise<Gate> {
  const waiting = await tx
    .select({ turn: aiInbox.expectedTurnId })
    .from(aiInbox)
    .where(
      and(
        eq(aiInbox.sessionId, o.call.sessionId),
        eq(aiInbox.status, 'queued'),
        inArray(aiInbox.kind, ['steer', 'stop']),
      ),
    );
  if (waiting.some((x) => x.turn === null || o.turn.includes(x.turn)))
    return { kind: 'interjected' };
  const id = approvalIdOf(lease.durableSessionId, o.call.callKey);
  if (o.expired) {
    const late = await tx
      .update(aiApprovals)
      .set({ status: 'expired', updatedAt: sql`now()` })
      .where(and(eq(aiApprovals.id, id), eq(aiApprovals.status, 'pending')))
      .returning({ id: aiApprovals.id });
    if (late.length) {
      await sessionChanged(tx, o.call.sessionId, 'card_count');
      await settleCardNotices(tx, lease.workspaceId, [id]);
    }
  }
  const read = async () => {
    const [x] = await tx
      .select({
        status: aiApprovals.status,
        voidReason: aiApprovals.voidReason,
        expiresAt: aiApprovals.expiresAt,
      })
      .from(aiApprovals)
      .where(eq(aiApprovals.id, id));
    return (
      x && {
        kind: 'card' as const,
        id,
        status: x.status as AiApprovalStatus,
        voidReason: x.voidReason as AiVoidReason | null,
        expiresAt: x.expiresAt.getTime(),
      }
    );
  };
  const card = await read();
  if (card) return card;
  if (!('args' in o.call)) return { kind: 'none' };
  await insertCard(tx, lease, o.call);
  return (await read())!;
}

/** 出一张卡，并告诉能批的人；`decided` 的出来就是已批，不用告诉 */
export async function insertCard(tx: Orm, lease: AiSessionLease, c: CardDraft): Promise<string> {
  const id = approvalIdOf(lease.durableSessionId, c.callKey);
  await tx.insert(aiApprovals).values({
    id,
    workspaceId: lease.workspaceId,
    durableSessionId: lease.durableSessionId,
    callKey: c.callKey,
    sessionId: c.sessionId,
    toolName: c.toolName,
    actionDigest: argsDigest(c.args),
    systemDescription: c.description,
    fields: c.fields,
    aiRationale: c.rationale,
    tier: c.tier,
    riskLevel: c.riskLevel,
    policyVersion: c.policyVersion,
    eligible: { user_ids: c.eligible },
    origin: c.origin,
    mobileAllowed: c.mobileAllowed,
    strongAuth: c.strongAuth,
    taintSources: c.taintSources,
    canRemember: c.canRemember,
    reviewFailed: c.reviewFailed,
    expiresAt: sql`clock_timestamp() + ${c.ttlMs} * interval '1 ms'`,
    ...(c.decided
      ? {
          status: 'approved',
          decidedVia: c.decided.via,
          decidedBy: 'by' in c.decided ? c.decided.by : null,
          decidedAt: sql`clock_timestamp()`,
        }
      : {}),
  });
  if (!c.decided)
    await tellCard(tx, {
      approvalId: id,
      workspaceId: lease.workspaceId,
      sessionId: c.sessionId,
      tier: c.tier,
      mobileAllowed: c.mobileAllowed,
      ttlMs: c.ttlMs,
      eligible: c.eligible,
    });
  return id;
}

export type DecideResult =
  | { ok: true; durableSessionId: string }
  /** 已经有结论（是什么、谁给的）、过了时间、这个端或这个人不能批 */
  | {
      ok: false;
      reason: Exclude<AiApprovalStatus, 'pending'>;
      decidedBy: string | null;
      /** 作废的为什么（你发了新消息、回合被停下了……） */
      voidReason?: string | null;
    }
  | { ok: false; reason: 'not_allowed' };

/** 答复一张卡：只有第一个合格的人算数。`userId` 取自登录会话。提交后用 AiWaker 叫醒会话。 */
export async function decideAiApproval(
  tx: Tx,
  d: {
    approvalId: string;
    decision: 'approved' | 'denied';
    userId: string;
    via: SpokenVia;
    /** 以后都允许：卡上能点时生成一条只放一模一样动作的规则 */
    remember?: boolean;
    /** 客户端已在本机验证过本人 */
    strongAuth?: boolean;
  },
): Promise<DecideResult> {
  const [at] = await tx
    .select({ sessionId: aiApprovals.sessionId, durableSessionId: aiApprovals.durableSessionId })
    .from(aiApprovals)
    .where(eq(aiApprovals.id, d.approvalId));
  if (!at) throw new NotFoundError();
  await tx
    .select({ id: aiDurableSessions.id })
    .from(aiDurableSessions)
    .where(eq(aiDurableSessions.id, at.durableSessionId))
    .for('update');
  // 不批（取消）只看是不是合格的人：验证本人、手机能不能批只管批准（手机上只能看的卡也能取消）
  const allowed = sql`${aiApprovals.eligible} -> 'user_ids' ? ${d.userId}::text
    and (${d.decision === 'denied'} or ((not ${aiApprovals.strongAuth} or ${!!d.strongAuth})
    and (${d.via !== 'mobile'} or ${aiApprovals.mobileAllowed})))`;
  const [decided] = await tx
    .update(aiApprovals)
    .set({
      status: d.decision,
      decidedBy: d.userId,
      decidedVia: d.via,
      decidedAt: sql`clock_timestamp()`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(aiApprovals.id, d.approvalId),
        eq(aiApprovals.status, 'pending'),
        sql`${aiApprovals.expiresAt} > clock_timestamp()`,
        allowed,
      ),
    )
    .returning({
      callKey: aiApprovals.callKey,
      toolName: aiApprovals.toolName,
      actionDigest: aiApprovals.actionDigest,
      description: aiApprovals.systemDescription,
      canRemember: aiApprovals.canRemember,
      workspaceId: aiApprovals.workspaceId,
    });
  if (decided) {
    await sessionChanged(tx, at.sessionId, 'card_count');
    await settleCardNotices(tx, decided.workspaceId, [d.approvalId]);
    if (d.remember && d.decision === 'approved' && decided.canRemember)
      await tx
        .insert(aiAllowRules)
        .values({
          workspaceId: decided.workspaceId,
          ownerUserId: d.userId,
          toolName: decided.toolName,
          actionDigest: sameActionOf(decided.toolName, decided.actionDigest),
          action: decided.description,
          approvalId: d.approvalId,
        })
        .onConflictDoNothing();
    await postAiInbox(tx, {
      sessionId: at.sessionId,
      clientMsgId: `approval:${d.approvalId}`,
      kind: 'answer',
      payload: { call_key: decided.callKey },
    });
    return { ok: true, durableSessionId: at.durableSessionId };
  }
  const [now] = await tx
    .select({
      status: aiApprovals.status,
      decidedBy: aiApprovals.decidedBy,
      voidReason: aiApprovals.voidReason,
      late: sql<boolean>`${aiApprovals.expiresAt} <= clock_timestamp()`,
    })
    .from(aiApprovals)
    .where(eq(aiApprovals.id, d.approvalId));
  const status = now!.status as AiApprovalStatus;
  if (status !== 'pending')
    return { ok: false, reason: status, decidedBy: now!.decidedBy, voidReason: now!.voidReason };
  return now!.late
    ? { ok: false, reason: 'expired', decidedBy: null }
    : { ok: false, reason: 'not_allowed' };
}

/** 回合里等人确认一共花了多久（毫秒），不算进回合时长 */
export async function approvalWaitMs(tx: Orm, sessionId: string, since: number): Promise<number> {
  const r = await tx.execute<{ ms: string | null }>(sql`
    select sum(extract(epoch from
      (case when status = 'pending' then clock_timestamp() else coalesce(decided_at, updated_at) end)
        - created_at) * 1000) as ms
    from ai_approvals
    where session_id = ${sessionId}::uuid and created_at >= ${new Date(since).toISOString()}::timestamptz`);
  return Number(r.rows[0]?.ms ?? 0);
}

/** 会话里所有对话各是哪条会话；工具、投影、停止都按它分开 */
export const conversationsOf = (tx: Orm, durableSessionId: string) =>
  tx
    .select({
      id: aiSessions.id,
      conversationId: aiSessions.conversationId,
      ownerUserId: aiSessions.ownerUserId,
      kind: aiSessions.kind,
      taskId: aiSessions.taskId,
      workItemId: aiSessions.workItemId,
      aboutKind: aiSessions.aboutKind,
      aboutId: aiSessions.aboutId,
      show: aiSessions.show,
      key: {
        id: accessKeys.id,
        name: accessKeys.name,
        tail: accessKeys.tail,
        use: accessKeys.use,
        allowed: accessKeys.allowed,
        noAsk: accessKeys.noAsk,
        useMemory: accessKeys.useMemory,
      },
      comparing: sql<boolean>`${aiSessions.aboutKind} is not distinct from 'request' and exists (
        select 1 from ticket_requests r
         where r.id = ${aiSessions.aboutId} and r.place->>'project_id' is not null)`,
    })
    .from(aiSessions)
    // 作废了的也带着：正在跑的那次照样按它的规则来
    .leftJoin(accessKeys, eq(accessKeys.id, aiSessions.accessKeyId))
    .where(eq(aiSessions.durableSessionId, durableSessionId));
