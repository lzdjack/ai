// 设置 → 全局 AI → AI 同事能做什么（docs/06 §16.2 D10、§16.10、§16.11；01「AI 同事能做什么、被拦记录」）：
// 能力开关、动作分几档、自动审查的设置，本人给自己关掉的能力，放行规则，被拦记录和「只放这一次」。
// 被拦记录和放行规则在数据库里整个空间可见，这里按人收窄：成员只看自己的，能管空间的人看全部。
import {
  AI_CAPABILITIES,
  AI_GUARD_DEFAULTS,
  type AiGuard,
  type AiAllowRule,
  type AiBlockedItem,
  type AiBlockedList,
  type AiBlockedQuery,
  type AiCapability,
  type AiGuardView,
  type AiSessionGuard,
  type AiSettledCard,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, gte, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  aiAgentProfiles,
  aiAllowRules,
  aiApprovals,
  aiBlockedActions,
  aiOutletClaims,
  aiSessions,
  aiSettings,
  users,
} from '../db/schema/index.ts';
import { settleLaterNotice } from '../ai/card-notice.ts';
import {
  codeHostWriteOn,
  guardOf,
  LATER,
  laterOf,
  laterWords,
  offAction,
  offActionsOf,
  READ_ONLY,
} from '../ai/guard.ts';
import { NotFoundError, recordEvent, updateRow } from '../db/write.ts';
import { inSeenProject, sessionTitle } from '../repo/ai-session-repo.ts';
import { canEdit, rowToChange } from './ai-settings-service.ts';
import { codeHostsOf } from './egress-proxy.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { doLater, laterPcOnly, laterStrongAuth } from './later-actions.ts';

const DAY_MS = 24 * 3600_000;
const WEEK_MS = 7 * DAY_MS;
/** 被拦记录抽屉看最近 30 天 */
const BLOCKED_DAYS = 30;
const SETTLED = 20;
const RECENT = 5;
const PAGE = 30;
/** 放行一次只给这几种：能力开关和硬规则拦的放不了 */
const RELEASABLE = ['rule', 'auto_review', 'later'] as const;

export async function getAiGuard(db: Db, userId: string, ws: string): Promise<AiGuardView> {
  return inWorkspace(db, userId, ws, (tx) => view(tx, userId));
}

async function view(tx: Tx, userId: string): Promise<AiGuardView> {
  const admin = await canEdit(tx, userId);
  const [row] = await tx.select({ rev: aiSettings.rev, guard: aiSettings.guard }).from(aiSettings);
  const since = new Date(Date.now() - WEEK_MS);
  const counts = await tx.execute<{ direct: number; auto_review: number; people: number }>(
    sql`select * from app_ai_guard_counts(${since.toISOString()}::timestamptz)`,
  );
  const [blocked] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(aiBlockedActions)
    .where(gte(aiBlockedActions.createdAt, since));
  const c = counts.rows[0];
  return {
    rev: row?.rev ?? 0,
    can_edit: admin,
    guard: { ...AI_GUARD_DEFAULTS, ...row?.guard },
    my_off: await myOff(tx, userId),
    my_code_host_write: await codeHostWriteOn(tx, userId),
    code_hosts: await codeHostsOf(tx),
    week: {
      direct: Number(c?.direct ?? 0),
      auto_review: Number(c?.auto_review ?? 0),
      people: Number(c?.people ?? 0),
      blocked: blocked?.n ?? 0,
    },
    recent_blocked: (await blockedRows(tx, userId, admin, undefined, RECENT)).items,
    rules: await rules(tx, userId, admin),
  };
}

/** 只改给了的几项 */
export type AiGuardChange = Partial<Pick<AiGuard, 'read_only' | 'max_changes' | 'ask_from'>> & {
  capabilities?: Partial<AiGuard['capabilities']>;
  tiers?: Partial<AiGuard['tiers']>;
  auto_review?: Partial<AiGuard['auto_review']>;
};

/** 改完是什么样 */
export function changedGuard(now: AiGuard, c: AiGuardChange): AiGuard {
  const review = { ...now.auto_review, ...c.auto_review };
  if (review.stop_in_window > review.stop_window) throw new ApiFailure(400, 'ai.guard_window');
  return {
    read_only: c.read_only ?? now.read_only,
    max_changes: c.max_changes ?? now.max_changes,
    ask_from: c.ask_from ?? now.ask_from,
    capabilities: { ...now.capabilities, ...c.capabilities },
    tiers: { ...now.tiers, ...c.tiers },
    auto_review: { ...review, model: review.model.trim() },
  };
}

export async function updateAiGuard(
  tx: Tx,
  ctx: ActorCtx,
  c: AiGuardChange,
  rev?: number,
): Promise<void> {
  const { s } = await rowToChange(tx, ctx);
  await updateRow(
    tx,
    ctx,
    aiSettings,
    s.id,
    { guard: changedGuard(await guardOf(tx), c) },
    { expectedRev: rev, merge: true },
  );
}

export const isActionOff = async (tx: Tx, action: string): Promise<boolean> =>
  (await offActionsOf(tx)).includes(action);

/** 某一个操作让不让 AI 做（docs/10 §3.5） */
export async function setActionOff(tx: Tx, ctx: ActorCtx, action: string, off: boolean) {
  const { s } = await rowToChange(tx, ctx);
  if (s.offActions.includes(action) === off) return;
  await updateRow(
    tx,
    ctx,
    aiSettings,
    s.id,
    { offActions: off ? [...s.offActions, action] : s.offActions.filter((x) => x !== action) },
    { expectedRev: s.rev },
  );
}

/** 我的账号里 AI 替本人做事的范围：自己关掉的几项，和能不能在个人电脑上往代码仓库网站写 */
export interface MyReach {
  off: AiCapability[];
  codeHostWrite: boolean;
}
export const myReach = async (tx: Tx, userId: string): Promise<MyReach> => ({
  off: await myOff(tx, userId),
  codeHostWrite: await codeHostWriteOn(tx, userId),
});

/**
 * 我的账号：给自己再关掉几项（空间关掉的本来就用不了），和让 AI 同事在我的个人电脑上往代码仓库网站写（§16.13，AC4d-3c：
 * 个人电脑里是本人的登录，只有本人能开，打开后每次写都记进出网记录；出口代理缓存着规则，下一轮生效）。改了什么记进安全审计。
 */
export async function setMyReach(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  to: MyReach,
): Promise<void> {
  const now = await myReach(tx, userId);
  const shown = (r: MyReach) => ({ capabilities_off: r.off, code_host_write: r.codeHostWrite });
  if (JSON.stringify(shown(now)) === JSON.stringify(shown(to))) return;
  const [row] = await tx
    .insert(aiAgentProfiles)
    .values({
      workspaceId: ctx.workspaceId,
      kind: 'personal',
      userId,
      displayName: '',
      settings: shown(to),
    })
    .onConflictDoUpdate({
      target: [aiAgentProfiles.workspaceId, aiAgentProfiles.userId],
      targetWhere: sql`kind = 'personal'`,
      set: {
        settings: sql`${aiAgentProfiles.settings} || ${JSON.stringify(shown(to))}::jsonb`,
        updatedAt: sql`now()`,
      },
    })
    .returning({ id: aiAgentProfiles.id });
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: 'update',
    entityType: 'ai_agent_profiles',
    entityId: row!.id,
    before: shown(now),
    after: shown(to),
  });
}

async function myOff(tx: Tx, userId: string): Promise<AiCapability[]> {
  const [p] = await tx
    .select({ s: aiAgentProfiles.settings })
    .from(aiAgentProfiles)
    .where(and(eq(aiAgentProfiles.kind, 'personal'), eq(aiAgentProfiles.userId, userId)));
  const off = (p?.s as { capabilities_off?: AiCapability[] } | undefined)?.capabilities_off ?? [];
  return AI_CAPABILITIES.filter((c) => off.includes(c));
}

async function rules(tx: Tx, userId: string, admin: boolean): Promise<AiAllowRule[]> {
  const rows = await tx
    .select({ r: aiAllowRules, owner: users.displayName })
    .from(aiAllowRules)
    .leftJoin(users, eq(users.id, aiAllowRules.ownerUserId))
    .where(
      and(
        isNull(aiAllowRules.revokedAt),
        isNull(aiAllowRules.deletedAt),
        admin ? undefined : eq(aiAllowRules.ownerUserId, userId),
      ),
    )
    .orderBy(desc(aiAllowRules.createdAt));
  return rows.map(({ r, owner }) => ({
    id: r.id,
    tool: r.toolName,
    action: r.action,
    where: r.envKey,
    owner_name: owner,
    created_at: r.createdAt.toISOString(),
    can_revoke: admin || r.ownerUserId === userId,
  }));
}

/** 他能收回的放行规则：自己的；能管空间的人是全部 */
export async function revocableRules(tx: Tx, userId: string, lock = false) {
  const q = tx
    .select()
    .from(aiAllowRules)
    .where(
      and(
        isNull(aiAllowRules.revokedAt),
        isNull(aiAllowRules.deletedAt),
        (await canEdit(tx, userId)) ? undefined : eq(aiAllowRules.ownerUserId, userId),
      ),
    )
    .orderBy(desc(aiAllowRules.createdAt));
  return lock ? q.for('update') : q;
}

/** 收回一条放行规则：以后 AI 再做这个动作照样先问 */
export async function revokeAiAllowRule(tx: Tx, ctx: ActorCtx, id: string): Promise<void> {
  const [r] = await tx
    .update(aiAllowRules)
    .set({ revokedAt: sql`now()`, revokedBy: ctx.actorUserId, updatedAt: sql`now()` })
    .where(eq(aiAllowRules.id, id))
    .returning();
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: 'soft_delete',
    entityType: 'ai_allow_rules',
    entityId: id,
    before: { action: r!.action },
    after: null,
  });
}

export async function listAiBlocked(
  db: Db,
  userId: string,
  ws: string,
  q: AiBlockedQuery,
): Promise<AiBlockedList> {
  return inWorkspace(db, userId, ws, async (tx) =>
    blockedRows(tx, userId, await canEdit(tx, userId), q, q.limit ?? PAGE),
  );
}

async function blockedRows(
  tx: Tx,
  userId: string,
  admin: boolean,
  q: AiBlockedQuery | undefined,
  limit: number,
): Promise<AiBlockedList> {
  const [at, id] = q?.cursor ? q.cursor.split('|') : [];
  const b = aiBlockedActions;
  const seen = and(
    admin ? undefined : eq(b.ownerUserId, userId),
    gte(b.createdAt, new Date(Date.now() - BLOCKED_DAYS * DAY_MS)),
  );
  const where: (SQL | undefined)[] = [
    seen,
    q?.kind === 'rule' ? inArray(b.kind, ['rule', 'capability', 'hard', 'later']) : undefined,
    q?.kind === 'auto_review' ? eq(b.kind, 'auto_review') : undefined,
    at ? sql`(${b.createdAt}, ${b.id}) < (${at}::timestamptz, ${id}::uuid)` : undefined,
  ];
  // 会话只有主人看得见：别人的被拦记录不带对话标题
  const rows = await tx
    .select({ b, title: sessionTitle, user: users.displayName })
    .from(b)
    .leftJoin(aiSessions, eq(aiSessions.id, b.sessionId))
    .leftJoin(users, eq(users.id, b.ownerUserId))
    .where(and(...where))
    .orderBy(desc(b.createdAt), desc(b.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items.at(-1)?.b;
  const [n] = await tx
    .select({
      auto_review: sql<number>`(count(*) filter (where ${b.kind} = 'auto_review'))::int`,
      all: sql<number>`count(*)::int`,
    })
    .from(b)
    .where(seen);
  return {
    items: items.map(({ b: r, title, user }) => blockedItem(r, title, user, userId, admin)),
    counts: { rule: (n?.all ?? 0) - (n?.auto_review ?? 0), auto_review: n?.auto_review ?? 0 },
    has_more: rows.length > limit,
    next_cursor: rows.length > limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
  };
}

function blockedItem(
  r: typeof aiBlockedActions.$inferSelect,
  title: string | null,
  user: string | null,
  userId: string,
  admin: boolean,
): AiBlockedItem {
  return {
    id: r.id,
    kind: r.kind as AiBlockedItem['kind'],
    tool: r.toolName,
    action: r.action,
    detail: r.kind === LATER.kind ? laterWords(r.toolName, r.detail) : r.detail,
    reason: reasonText(r.reason),
    session_id: r.sessionId,
    session_title: title,
    user_name: user,
    created_at: r.createdAt.toISOString(),
    released: r.releasedAt !== null,
    can_release:
      (RELEASABLE as readonly string[]).includes(r.kind) &&
      r.ownerUserId !== null &&
      // 先没做的点了就叫醒主人的会话去做，只有主人能点
      ((admin && r.kind !== 'later') || r.ownerUserId === userId),
  };
}

/** 能力开关拦的记成 capability_off.<谁关的>.<能力>，这里换成人话；自动审查的理由是模型写的一句话 */
function reasonText(reason: string): string {
  if (reason === READ_ONLY.reason) return tr('aig.reason.read_only');
  if (reason === LATER.reason || reason === laterOf({ outside: true }).reason)
    return tr(`aig.reason.${reason}`);
  const action = offAction(reason);
  if (action) return tr('aig.reason.action_off', { name: tr(`action.${action}.title`) });
  const m = /^capability_off\.(workspace|person)\.(\w+)$/.exec(reason);
  if (!m) return reason;
  return tr(`aig.reason.${m[1]}`, { capability: tr(`aig.cap.${m[2]}`) });
}

/**
 * 被拦下、还能放行的，新的在前，自己看得到的那些；页面点的那一条（`id`）不管能不能放都给，由 assertReleasable 说
 * 为什么不能。`name`：人和 AI 说的是做什么、对什么做
 */
export async function releasable(tx: Tx, userId: string, id: string | null, lock = false) {
  const b = aiBlockedActions;
  const admin = await canEdit(tx, userId);
  const q = tx
    .select()
    .from(b)
    .where(
      and(
        admin ? undefined : eq(b.ownerUserId, userId),
        id
          ? eq(b.id, id)
          : and(
              isNull(b.releasedAt),
              inArray(b.kind, RELEASABLE),
              gte(b.createdAt, new Date(Date.now() - BLOCKED_DAYS * DAY_MS)),
            ),
      ),
    )
    .orderBy(desc(b.createdAt), desc(b.id));
  const rows = await (lock ? q.for('update') : q);
  return rows.map((r) => {
    const item = blockedItem(r, null, null, userId, admin);
    return { ...r, detail: item.detail, name: [r.action, item.detail].filter(Boolean).join(' · ') };
  });
}
type Releasable = Awaited<ReturnType<typeof releasable>>[number];

/** 现在能不能放：修单时先没做的，空间要求验证本人的那一档和确认卡一样管 */
export async function assertReleasable(tx: Tx, userId: string, b: Releasable, strongAuth: boolean) {
  if (!blockedItem(b, null, null, userId, await canEdit(tx, userId)).can_release)
    throw new ApiFailure(409, 'ai.cannot_release');
  if (b.releasedAt) return;
  if ((await guardOf(tx)).read_only) throw new ApiFailure(409, 'ai.read_only');
  if (b.kind === 'later' && !strongAuth && (await laterStrongAuth(tx, b.tier)))
    throw new ApiFailure(409, 'ai.later_strong_auth');
}

/**
 * 只放这一次：AI 下次做一模一样的动作时放行一次，用掉就没了。修单时先没做的（§16.20.1 U3）放行后要叫醒当时那个
 * 会话去做，返回它；手机上看不全的不能在手机上点。
 */
export async function releaseBlocked(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  { id, kind, releasedAt }: Releasable,
  via: 'pc' | 'mobile',
): Promise<string | null> {
  if (releasedAt) return null;
  const [r] = await tx.select().from(aiBlockedActions).where(eq(aiBlockedActions.id, id));
  const later = kind === 'later';
  if (later && via === 'mobile' && laterPcOnly(r!)) throw new ApiFailure(409, 'ai.later_on_pc');
  const [b] = await tx
    .update(aiBlockedActions)
    .set({
      releasedAt: sql`now()`,
      releasedBy: userId,
      releasedVia: via,
      updatedAt: sql`now()`,
    })
    .where(eq(aiBlockedActions.id, id))
    .returning();
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: 'update',
    entityType: 'ai_blocked_actions',
    entityId: id,
    before: null,
    after: { action: b!.action },
    revertMode: 'non_revertible',
  });
  if (!later) return null;
  await settleLaterNotice(tx, ctx.workspaceId, b!);
  return doLater(tx, b!);
}

/** 放行以后页面上的那一条 */
export function aiBlockedItem(
  db: Db,
  userId: string,
  ws: string,
  id: string,
): Promise<AiBlockedItem> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const admin = await canEdit(tx, userId);
    const [r] = await tx
      .select({ b: aiBlockedActions, title: sessionTitle, user: users.displayName })
      .from(aiBlockedActions)
      .leftJoin(aiSessions, eq(aiSessions.id, aiBlockedActions.sessionId))
      .leftJoin(users, eq(users.id, aiBlockedActions.ownerUserId))
      .where(
        and(
          eq(aiBlockedActions.id, id),
          admin ? undefined : eq(aiBlockedActions.ownerUserId, userId),
        ),
      );
    if (!r) throw new ApiFailure(404, 'ai.blocked_not_found');
    return blockedItem(r.b, r.title, r.user, userId, admin);
  });
}

/**
 * 话题右栏：这个话题从 since 起直接做了、自动审查放行、人批的、被拦下几次，和最近 24 小时问过人的卡。
 * 会话只有主人看得见，别人的话题 404。
 */
export async function aiSessionGuard(
  db: Db,
  userId: string,
  ws: string,
  sessionId: string,
  since: Date,
): Promise<AiSessionGuard> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const [own] = await tx
      .select({ id: aiSessions.id })
      .from(aiSessions)
      .where(
        and(
          eq(aiSessions.id, sessionId),
          eq(aiSessions.ownerUserId, userId),
          isNull(aiSessions.deletedAt),
          inSeenProject,
        ),
      );
    if (!own) throw new NotFoundError();
    const a = aiApprovals;
    const [cards] = await tx
      .select({
        rule: sql<number>`(count(*) filter (where ${a.decidedVia} = 'rule'))::int`,
        auto_review: sql<number>`(count(*) filter (where ${a.decidedVia} = 'auto_review'))::int`,
        people: sql<number>`(count(*) filter (where ${a.decidedVia} in ('pc', 'mobile', 'sdk')))::int`,
      })
      .from(a)
      .where(and(eq(a.sessionId, sessionId), eq(a.status, 'approved'), gte(a.decidedAt, since)));
    const [direct] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(aiOutletClaims)
      .where(
        and(
          eq(aiOutletClaims.sessionId, sessionId),
          isNull(aiOutletClaims.approvalId),
          gte(aiOutletClaims.claimedAt, since),
        ),
      );
    const [blocked] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(aiBlockedActions)
      .where(
        and(eq(aiBlockedActions.sessionId, sessionId), gte(aiBlockedActions.createdAt, since)),
      );
    const at = sql<Date>`coalesce(${a.decidedAt}, ${a.updatedAt})`;
    const rows = await tx
      .select({
        id: a.id,
        description: a.systemDescription,
        tool: a.toolName,
        tier: a.tier,
        status: a.status,
        via: a.decidedVia,
        by: users.displayName,
        at: sql<string>`${at}::text`,
        voidReason: a.voidReason,
        outcome: aiOutletClaims.status,
      })
      .from(a)
      .leftJoin(users, eq(users.id, a.decidedBy))
      .leftJoin(aiOutletClaims, eq(aiOutletClaims.approvalId, a.id))
      .where(
        and(
          eq(a.sessionId, sessionId),
          sql`${a.status} <> 'pending'`,
          sql`${a.decidedVia} is distinct from 'rule' and ${a.decidedVia} is distinct from 'auto_review'`,
          sql`${at} >= ${new Date(Date.now() - DAY_MS).toISOString()}::timestamptz`,
        ),
      )
      .orderBy(desc(at))
      .limit(SETTLED);
    return {
      today: {
        direct: (direct?.n ?? 0) + (cards?.rule ?? 0),
        auto_review: cards?.auto_review ?? 0,
        people: cards?.people ?? 0,
        blocked: blocked?.n ?? 0,
      },
      settled: rows.map((r): AiSettledCard => ({
        id: r.id,
        description: r.description,
        tool_name: r.tool,
        tier: r.tier as AiSettledCard['tier'],
        status: r.status as AiSettledCard['status'],
        decided_via: r.via as AiSettledCard['decided_via'],
        decided_by_name: r.by,
        at: new Date(r.at).toISOString(),
        void_reason: r.voidReason,
        outcome:
          r.outcome === 'succeeded' || r.outcome === 'failed' || r.outcome === 'in_doubt'
            ? r.outcome
            : r.outcome === 'claimed'
              ? 'working'
              : null,
      })),
    };
  });
}
