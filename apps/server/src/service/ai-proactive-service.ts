// 主动检查（docs/06 §16.2 D13，AC7d）：按个人独立配置，默认关闭。
// 4 项只读核对（超时待审核、修复卡住或需要协助、发布待复测或停滞、采集与执行器异常〔仅管理员〕）均在
// readAs(tx, userId) 下查真实表并拼装 §16.19 card 场合结果卡（0 Token、无幻觉、不改数据）。
// 无问题不写动态不推送；24 小时指纹去重与暂时忽略；连续 N 条未查看自动暂停；成员离开即停；
// 通知走 notify() 的 ai_proactive 类别，免打扰时段内不推桌面/手机通知，结束后由 notify_digest 汇总一条。
import crypto from 'node:crypto';
import {
  AI_PROACTIVE_CHECKS,
  AI_PROACTIVE_DEFAULT_CHECKS,
  AI_PROACTIVE_STALE_HOURS,
  grants,
  type AiFeedItem,
  type AiProactiveCheck,
  type AiProactiveConfig,
  type AiProactiveInterval,
  type AiProactiveLastSummary,
  type AiProactivePauseReason,
  type AiSessionView,
  type RunAiProactiveResponse,
  type UpdateAiProactiveConfigRequest,
} from '@cloudcraft/core-protocol';
import type { UiElement, UiSpec, UiTone } from '@cloudcraft/ui-spec';
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Lease, Tx } from '../db/client.ts';
import { readAs, withLeaseTx } from '../db/client.ts';
import {
  aiApprovals,
  aiFeedItems,
  aiProactiveConfigs,
  aiSessions,
  aiSessionViews,
  aiTasks,
  collectRuns,
  connectors,
  environments,
  releaseTasks,
  rounds,
  runners,
  testRecords,
  ticketAssignees,
  tickets,
  workItems,
  workspaceMembers,
} from '../db/schema/index.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { HEARTBEAT_FRESH } from '../repo/runner-repo.ts';
import type { Who } from './ai-colleague-service.ts';
import { changedFeed } from './ai-feed-service.ts';
import { nextRun } from './ai-routine-service.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { notify, prefsOf } from './notify-service.ts';
import { ticketName } from './ticket-action.ts';

export const PROACTIVE = 'ai_proactive';

export interface ProactiveSettings {
  /** 连续产生这么条主动检查动态未读时自动暂停（CC_AI_PROACTIVE_UNSEEN_PAUSE，默认 5） */
  unseenPause: number;
}

export const DEFAULT_PROACTIVE_SETTINGS: ProactiveSettings = { unseenPause: 5 };

const MANUAL_COOLDOWN_MS = 60_000;
const DEDUPE_WINDOW_HOURS = 24;
const STUCK_TASK_HOURS = 2;
const HOUR_MS = 3_600_000;
const VALID_CHECKS = new Set<string>(AI_PROACTIVE_CHECKS);
const VALID_STALE_HOURS = new Set<number>(AI_PROACTIVE_STALE_HOURS);
const PRIORITY_RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

type ConfigRow = typeof aiProactiveConfigs.$inferSelect;
type Payload = { owner: string };

export async function canOpsHealth(tx: Tx, userId: string): Promise<boolean> {
  const perms = await permissionsOf(tx, userId);
  return grants(perms, 'core:workspace:manage') || grants(perms, 'core:connectors:manage');
}

export function computeNextCheck(
  intervalKind: AiProactiveInterval,
  dailyTime: string,
  timezone: string,
  after: Date,
): Date {
  if (intervalKind === '1h') return new Date(after.getTime() + HOUR_MS);
  if (intervalKind === '2h') return new Date(after.getTime() + 2 * HOUR_MS);
  if (intervalKind === '4h') return new Date(after.getTime() + 4 * HOUR_MS);
  return (
    nextRun({ kind: 'daily', time: dailyTime, timezone }, after) ??
    new Date(after.getTime() + 24 * HOUR_MS)
  );
}

const workKey = (ws: string, userId: string) => `${PROACTIVE}:${ws}:${userId}`;

async function cancelQueuedCheck(tx: Tx, ws: string, userId: string) {
  await tx
    .update(workItems)
    .set({ status: 'done', updatedAt: sql`now()` })
    .where(and(eq(workItems.singletonKey, workKey(ws, userId)), eq(workItems.status, 'queued')));
}

async function queueCheck(tx: Tx, ctx: ActorCtx, userId: string, at: Date) {
  const key = workKey(ctx.workspaceId, userId);
  const moved = await tx
    .update(workItems)
    .set({ runAfter: at, updatedAt: sql`now()` })
    .where(and(eq(workItems.singletonKey, key), eq(workItems.status, 'queued')))
    .returning({ id: workItems.id });
  if (moved.length) return;
  await enqueueWork(tx, ctx, {
    kind: PROACTIVE,
    singletonKey: key,
    payload: { owner: userId } satisfies Payload,
    runAfter: at,
  });
}

function sanitizeChecks(raw: readonly string[], allowOps: boolean): AiProactiveCheck[] {
  const seen = new Set<AiProactiveCheck>();
  for (const c of raw) {
    if (!VALID_CHECKS.has(c)) continue;
    if (c === 'ops_health' && !allowOps) continue;
    seen.add(c as AiProactiveCheck);
  }
  return [...seen];
}

function toConfigDto(
  row: ConfigRow | undefined,
  canOps: boolean,
  dnd: AiProactiveConfig['dnd'],
  settings: ProactiveSettings,
): AiProactiveConfig {
  const rawChecks = row ? row.checks : [...AI_PROACTIVE_DEFAULT_CHECKS];
  return {
    enabled: row?.enabled ?? false,
    checks: sanitizeChecks(rawChecks, canOps),
    can_ops_health: canOps,
    interval_kind: (row?.intervalKind as AiProactiveInterval | undefined) ?? '2h',
    daily_time: row?.dailyTime ?? '10:00',
    stale_hours: row?.staleHours ?? 24,
    pause_reason: (row?.pauseReason as AiProactivePauseReason | null | undefined) ?? null,
    unseen_count: row?.unseenCount ?? 0,
    unseen_pause_limit: settings.unseenPause,
    next_check_at: row?.nextCheckAt?.toISOString() ?? null,
    last_checked_at: row?.lastCheckedAt?.toISOString() ?? null,
    last_summary: (row?.lastSummary as AiProactiveLastSummary | null | undefined) ?? null,
    dnd,
  };
}

export async function readProactiveConfigTx(
  tx: Tx,
  who: Who,
  settings: ProactiveSettings = DEFAULT_PROACTIVE_SETTINGS,
): Promise<AiProactiveConfig> {
  const [row] = await tx
    .select()
    .from(aiProactiveConfigs)
    .where(and(eq(aiProactiveConfigs.userId, who.userId), isNull(aiProactiveConfigs.deletedAt)));
  const [canOps, prefs] = await Promise.all([
    canOpsHealth(tx, who.userId),
    prefsOf(tx, who.userId),
  ]);
  return toConfigDto(
    row,
    canOps,
    {
      enabled: prefs.dndEnabled,
      start: prefs.dndStart,
      end: prefs.dndEnd,
      timezone: prefs.timezone,
    },
    settings,
  );
}

export async function readProactiveConfig(
  db: Db,
  who: Who,
  settings: ProactiveSettings = DEFAULT_PROACTIVE_SETTINGS,
): Promise<AiProactiveConfig> {
  return inWorkspace(db, who.userId, who.workspaceId, (tx) =>
    readProactiveConfigTx(tx, who, settings),
  );
}

export async function updateProactiveConfig(
  db: Db,
  who: Who,
  patch: UpdateAiProactiveConfigRequest,
  settings: ProactiveSettings = DEFAULT_PROACTIVE_SETTINGS,
): Promise<AiProactiveConfig> {
  if (patch.stale_hours !== undefined && !VALID_STALE_HOURS.has(patch.stale_hours)) {
    throw new ApiFailure(400, 'ai.proactive.invalid_stale_hours');
  }
  return inWorkspace(db, who.userId, who.workspaceId, async (tx, ctx) => {
    const [existing] = await tx
      .select()
      .from(aiProactiveConfigs)
      .where(and(eq(aiProactiveConfigs.userId, who.userId), isNull(aiProactiveConfigs.deletedAt)));
    const [canOps, prefs] = await Promise.all([
      canOpsHealth(tx, who.userId),
      prefsOf(tx, who.userId),
    ]);
    const enabled = patch.enabled ?? existing?.enabled ?? false;
    const checks =
      patch.checks !== undefined
        ? sanitizeChecks(patch.checks, canOps)
        : sanitizeChecks(existing?.checks ?? [...AI_PROACTIVE_DEFAULT_CHECKS], canOps);
    const intervalKind =
      patch.interval_kind ?? (existing?.intervalKind as AiProactiveInterval | undefined) ?? '2h';
    const dailyTime = patch.daily_time ?? existing?.dailyTime ?? '10:00';
    const staleHours = patch.stale_hours ?? existing?.staleHours ?? 24;
    const now = new Date();
    const nextCheckAt = enabled
      ? computeNextCheck(intervalKind, dailyTime, prefs.timezone, now)
      : null;
    const turningOn = patch.enabled === true && !existing?.enabled;
    const pauseReason = enabled ? null : (existing?.pauseReason ?? null);
    const unseenCount = turningOn ? 0 : (existing?.unseenCount ?? 0);

    let saved: ConfigRow;
    if (existing) {
      const [row] = await tx
        .update(aiProactiveConfigs)
        .set({
          enabled,
          checks,
          intervalKind,
          dailyTime,
          staleHours,
          pauseReason,
          unseenCount,
          nextCheckAt,
          updatedAt: sql`now()`,
        })
        .where(eq(aiProactiveConfigs.id, existing.id))
        .returning();
      saved = row!;
    } else {
      const [row] = await tx
        .insert(aiProactiveConfigs)
        .values({
          workspaceId: who.workspaceId,
          userId: who.userId,
          enabled,
          checks,
          intervalKind,
          dailyTime,
          staleHours,
          pauseReason,
          unseenCount,
          nextCheckAt,
        })
        .returning();
      saved = row!;
    }

    if (enabled && nextCheckAt) {
      await queueCheck(tx, ctx, who.userId, nextCheckAt);
    } else {
      await cancelQueuedCheck(tx, who.workspaceId, who.userId);
    }
    await changedFeed(tx, who, null);
    return toConfigDto(
      saved,
      canOps,
      {
        enabled: prefs.dndEnabled,
        start: prefs.dndStart,
        end: prefs.dndEnd,
        timezone: prefs.timezone,
      },
      settings,
    );
  });
}

// ---------- 四项只读检查（全按本人权限在当前事务下执行） ----------

interface Finding {
  sourceKey: AiProactiveCheck;
  title: string;
  summary: string;
  tone: AiFeedItem['tone'];
  digest: string;
  card: UiSpec;
}

const sha = (parts: string[]) =>
  crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);

const trunc = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

function makeCard(title: string, blocks: Array<{ id: string; el: UiElement }>): UiSpec {
  const elements: Record<string, UiElement> = {
    root: {
      type: 'card',
      props: { title: trunc(title, 40) },
      children: blocks.map((b) => b.id),
    },
  };
  for (const b of blocks) elements[b.id] = b.el;
  return { root: 'root', elements };
}

const hoursSince = (from: Date, now: Date) =>
  Math.max(1, Math.floor((now.getTime() - from.getTime()) / HOUR_MS));

/** 1. 超时待审核：本人可见且停在 in_review 超 staleHours 的工单（本人负责或具备审核权限的项目） */
async function checkStaleReviews(
  tx: Tx,
  userId: string,
  staleHours: number,
  now: Date,
): Promise<Finding | null> {
  const perms = await permissionsOf(tx, userId);
  const canReview = grants(perms, 'core:tickets:review');
  const rows = await tx
    .select({
      id: tickets.id,
      seqNo: tickets.seqNo,
      externalKey: tickets.externalKey,
      title: tickets.title,
      priority: tickets.priority,
      currentRound: tickets.currentRound,
      updatedAt: tickets.updatedAt,
      roundDeliveredAt: rounds.updatedAt,
    })
    .from(tickets)
    .leftJoin(
      rounds,
      and(
        eq(rounds.ticketId, tickets.id),
        eq(rounds.roundNo, tickets.currentRound),
        eq(rounds.status, 'delivered'),
        isNull(rounds.deletedAt),
      ),
    )
    .where(and(eq(tickets.status, 'in_review'), isNull(tickets.deletedAt)));
  if (!rows.length) return null;

  const assignedRows = await tx
    .select({ ticketId: ticketAssignees.ticketId })
    .from(ticketAssignees)
    .where(
      and(
        eq(ticketAssignees.userId, userId),
        inArray(
          ticketAssignees.ticketId,
          rows.map((r) => r.id),
        ),
        isNull(ticketAssignees.deletedAt),
      ),
    );
  const assigned = new Set(assignedRows.map((a) => a.ticketId));
  const cutoffMs = now.getTime() - staleHours * HOUR_MS;

  const stale = rows
    .filter((r) => {
      if (!canReview && !assigned.has(r.id)) return false;
      const since = r.roundDeliveredAt ?? r.updatedAt;
      return since.getTime() <= cutoffMs;
    })
    .map((r) => ({
      ...r,
      code: ticketName({ seqNo: r.seqNo, externalKey: r.externalKey }),
      hours: hoursSince(r.roundDeliveredAt ?? r.updatedAt, now),
    }))
    .sort((a, b) => {
      const pa = PRIORITY_RANK[a.priority] ?? 9;
      const pb = PRIORITY_RANK[b.priority] ?? 9;
      if (pa !== pb) return pa - pb;
      return b.hours - a.hours;
    });

  if (!stale.length) return null;
  const urgent = stale.filter((x) => x.priority === 'P0' || x.priority === 'P1').length;
  const oldest = stale[0]!.hours;
  const digest = sha(stale.map((x) => `${x.id}:${x.currentRound}`).sort());
  const title = tr('ai.proactive.finding.stale_reviews.title', {
    count: stale.length,
    hours: staleHours,
  });
  const summary = tr('ai.proactive.finding.stale_reviews.summary', {
    count: stale.length,
    hours: staleHours,
  });
  const statItems: Array<{ label: string; value: number; tone: UiTone; source: string }> = [
    {
      label: trunc(tr('ai.proactive.stat.stale_reviews', { hours: staleHours }), 12),
      value: stale.length,
      tone: 'orange',
      source: 'stale_reviews',
    },
    urgent > 0
      ? {
          label: trunc(tr('ai.proactive.stat.urgent'), 12),
          value: urgent,
          tone: 'red',
          source: 'stale_reviews',
        }
      : {
          label: trunc(tr('ai.proactive.stat.oldest_hours'), 12),
          value: oldest,
          tone: 'blue',
          source: 'stale_reviews',
        },
  ];
  const card = makeCard(title, [
    { id: 's1', el: { type: 'stats', props: { items: statItems } } },
    { id: 't1', el: { type: 'text', props: { text: summary } } },
    {
      id: 'l1',
      el: {
        type: 'list',
        props: {
          items: stale.slice(0, 8).map((x) => ({
            title: trunc(`${x.code} ${x.title}`, 80),
            sub: trunc(
              tr('ai.proactive.row.stale_review', {
                priority: x.priority,
                round: x.currentRound,
                hours: x.hours,
              }),
              120,
            ),
            ref: `ticket:${x.code}`,
            tone: x.priority === 'P0' || x.priority === 'P1' ? 'orange' : 'default',
            source: 'stale_reviews',
          })),
        },
      },
    },
    {
      id: 'k1',
      el: { type: 'link', props: { label: tr('ai.proactive.link.tickets'), href: '/tickets' } },
    },
  ]);
  return { sourceKey: 'stale_reviews', title, summary, tone: 'orange', digest, card };
}

/** 2. 修复卡住或需要协助：本人负责/发起的 needs_help 工单，或名下活跃任务在等你答 / 超 2 小时无进展 */
async function checkStuckTasks(tx: Tx, userId: string, now: Date): Promise<Finding | null> {
  // Part A: needs_help tickets created by or assigned to the user
  const helpTickets = await tx
    .select({
      id: tickets.id,
      seqNo: tickets.seqNo,
      externalKey: tickets.externalKey,
      title: tickets.title,
      createdBy: tickets.createdBy,
      updatedAt: tickets.updatedAt,
    })
    .from(tickets)
    .where(and(eq(tickets.status, 'needs_help'), isNull(tickets.deletedAt)));

  const assignedHelp = helpTickets.length
    ? new Set(
        (
          await tx
            .select({ ticketId: ticketAssignees.ticketId })
            .from(ticketAssignees)
            .where(
              and(
                eq(ticketAssignees.userId, userId),
                inArray(
                  ticketAssignees.ticketId,
                  helpTickets.map((t) => t.id),
                ),
                isNull(ticketAssignees.deletedAt),
              ),
            )
        ).map((a) => a.ticketId),
      )
    : new Set<string>();

  const myHelp = helpTickets.filter((t) => t.createdBy === userId || assignedHelp.has(t.id));

  // Part B: active ai_tasks owned by the user that are asking or idle >= 2h
  const myTasks = await tx
    .select({
      id: aiTasks.id,
      sessionId: aiSessions.id,
      workItemId: aiTasks.workItemId,
      lastActivityAt: aiTasks.lastActivityAt,
      createdAt: aiTasks.createdAt,
      sessionTitle: aiSessions.title,
      view: aiSessionViews.view,
    })
    .from(aiTasks)
    .innerJoin(aiSessions, eq(aiSessions.id, aiTasks.sessionId))
    .leftJoin(aiSessionViews, eq(aiSessionViews.sessionId, aiTasks.sessionId))
    .where(
      and(
        eq(aiTasks.ownerUserId, userId),
        eq(aiTasks.status, 'active'),
        isNull(aiTasks.deletedAt),
        isNull(aiSessions.deletedAt),
      ),
    );

  const pendingApprovals = myTasks.length
    ? new Set(
        (
          await tx
            .select({ sessionId: aiApprovals.sessionId })
            .from(aiApprovals)
            .where(
              and(
                inArray(
                  aiApprovals.sessionId,
                  myTasks.map((t) => t.sessionId),
                ),
                eq(aiApprovals.status, 'pending'),
                sql`${aiApprovals.expiresAt} > now()`,
                isNull(aiApprovals.deletedAt),
              ),
            )
        ).map((a) => a.sessionId),
      )
    : new Set<string>();

  const idleCutoff = now.getTime() - STUCK_TASK_HOURS * HOUR_MS;
  const stuckEntries: Array<{
    key: string;
    title: string;
    sub: string;
    ref?: string;
    tone: UiTone;
    asking: boolean;
  }> = [];

  const seenTicketIds = new Set<string>();

  for (const t of myTasks) {
    const view = t.view as AiSessionView | null;
    const hasQuestion =
      view?.turn?.state === 'waiting' ||
      (view?.approvals?.length ?? 0) > 0 ||
      pendingApprovals.has(t.sessionId);
    const activeAt = t.lastActivityAt ?? t.createdAt;
    const isIdle = activeAt.getTime() <= idleCutoff;
    if (!hasQuestion && !isIdle) continue;
    if (t.workItemId) seenTicketIds.add(t.workItemId);
    const h = hoursSince(activeAt, now);
    stuckEntries.push({
      key: `task:${t.id}:${hasQuestion ? 'asking' : 'idle'}`,
      title: trunc(t.sessionTitle || tr('ai.proactive.task.untitled'), 80),
      sub: trunc(
        hasQuestion
          ? tr('ai.proactive.row.task_asking', { hours: h })
          : tr('ai.proactive.row.task_idle', { hours: h }),
        120,
      ),
      tone: 'orange',
      asking: hasQuestion,
    });
  }

  for (const tk of myHelp) {
    if (seenTicketIds.has(tk.id)) continue;
    const code = ticketName({ seqNo: tk.seqNo, externalKey: tk.externalKey });
    stuckEntries.push({
      key: `ticket:${tk.id}:needs_help`,
      title: trunc(`${code} ${tk.title}`, 80),
      sub: trunc(
        tr('ai.proactive.row.ticket_needs_help', { hours: hoursSince(tk.updatedAt, now) }),
        120,
      ),
      ref: `ticket:${code}`,
      tone: 'orange',
      asking: false,
    });
  }

  if (!stuckEntries.length) return null;
  const askingCount = stuckEntries.filter((e) => e.asking).length;
  const digest = sha(stuckEntries.map((e) => e.key).sort());
  const title = tr('ai.proactive.finding.stuck_tasks.title', { count: stuckEntries.length });
  const summary = tr('ai.proactive.finding.stuck_tasks.summary', {
    total: stuckEntries.length,
    asking: askingCount,
  });
  const card = makeCard(title, [
    {
      id: 's1',
      el: {
        type: 'stats',
        props: {
          items: [
            {
              label: trunc(tr('ai.proactive.stat.stuck_total'), 12),
              value: stuckEntries.length,
              tone: 'orange',
              source: 'stuck_tasks',
            },
            {
              label: trunc(tr('ai.proactive.stat.asking'), 12),
              value: askingCount,
              tone: askingCount > 0 ? 'blue' : 'default',
              source: 'stuck_tasks',
            },
          ],
        },
      },
    },
    { id: 't1', el: { type: 'text', props: { text: summary, tone: 'orange' } } },
    {
      id: 'l1',
      el: {
        type: 'list',
        props: {
          items: stuckEntries.slice(0, 8).map((e) => ({
            title: e.title,
            sub: e.sub,
            ...(e.ref ? { ref: e.ref } : {}),
            tone: e.tone,
            source: 'stuck_tasks',
          })),
        },
      },
    },
    {
      id: 'k1',
      el: { type: 'link', props: { label: tr('ai.proactive.link.tickets'), href: '/tickets' } },
    },
  ]);
  return { sourceKey: 'stuck_tasks', title, summary, tone: 'orange', digest, card };
}

/** 3. 发布待复测或停滞：与本人相关的发布超阈值未复测、等待审批超阈值或失败未重试 */
async function checkPendingReleases(
  tx: Tx,
  userId: string,
  staleHours: number,
  now: Date,
): Promise<Finding | null> {
  const rows = await tx
    .select({
      id: releaseTasks.id,
      seqNo: releaseTasks.seqNo,
      ticketId: releaseTasks.ticketId,
      repoId: releaseTasks.repoId,
      environmentId: releaseTasks.environmentId,
      status: releaseTasks.status,
      triggeredBy: releaseTasks.triggeredBy,
      updatedAt: releaseTasks.updatedAt,
      createdAt: releaseTasks.createdAt,
      ticketSeqNo: tickets.seqNo,
      ticketExternalKey: tickets.externalKey,
      ticketTitle: tickets.title,
      ticketCreatedBy: tickets.createdBy,
      envName: environments.name,
      testerId: testRecords.testerId,
    })
    .from(releaseTasks)
    .innerJoin(tickets, eq(tickets.id, releaseTasks.ticketId))
    .innerJoin(environments, eq(environments.id, releaseTasks.environmentId))
    .leftJoin(
      testRecords,
      and(eq(testRecords.releaseTaskId, releaseTasks.id), isNull(testRecords.deletedAt)),
    )
    .where(
      and(
        inArray(releaseTasks.status, ['effective_pending_retest', 'waiting_human', 'failed']),
        isNull(releaseTasks.deletedAt),
        isNull(tickets.deletedAt),
      ),
    )
    .orderBy(desc(releaseTasks.createdAt));

  if (!rows.length) return null;

  const assignedSet = new Set(
    (
      await tx
        .select({ ticketId: ticketAssignees.ticketId })
        .from(ticketAssignees)
        .where(
          and(
            eq(ticketAssignees.userId, userId),
            inArray(ticketAssignees.ticketId, [...new Set(rows.map((r) => r.ticketId))]),
            isNull(ticketAssignees.deletedAt),
          ),
        )
    ).map((a) => a.ticketId),
  );

  // 对于 failed 发布，只看该 (ticket, repo, env) 最新一条，如果后面已经重跑成功/进行中则不再报
  const latestBySlot = await tx
    .selectDistinctOn([releaseTasks.ticketId, releaseTasks.repoId, releaseTasks.environmentId], {
      id: releaseTasks.id,
      ticketId: releaseTasks.ticketId,
      repoId: releaseTasks.repoId,
      environmentId: releaseTasks.environmentId,
    })
    .from(releaseTasks)
    .where(
      and(
        inArray(releaseTasks.ticketId, [...new Set(rows.map((r) => r.ticketId))]),
        isNull(releaseTasks.deletedAt),
      ),
    )
    .orderBy(
      releaseTasks.ticketId,
      releaseTasks.repoId,
      releaseTasks.environmentId,
      desc(releaseTasks.createdAt),
    );
  const latestIds = new Set(latestBySlot.map((x) => x.id));

  const cutoffMs = now.getTime() - staleHours * HOUR_MS;
  const hit = rows.filter((r) => {
    const mine =
      r.triggeredBy === userId ||
      r.testerId === userId ||
      r.ticketCreatedBy === userId ||
      assignedSet.has(r.ticketId);
    if (!mine) return false;
    if (r.status === 'failed') return latestIds.has(r.id);
    return r.updatedAt.getTime() <= cutoffMs;
  });

  if (!hit.length) return null;
  const failedCount = hit.filter((r) => r.status === 'failed').length;
  const digest = sha(hit.map((r) => `${r.id}:${r.status}`).sort());
  const title = tr('ai.proactive.finding.pending_releases.title', { count: hit.length });
  const summary = tr('ai.proactive.finding.pending_releases.summary', {
    total: hit.length,
    failed: failedCount,
  });
  const card = makeCard(title, [
    {
      id: 's1',
      el: {
        type: 'stats',
        props: {
          items: [
            {
              label: trunc(tr('ai.proactive.stat.pending_releases'), 12),
              value: hit.length,
              tone: 'orange',
              source: 'pending_releases',
            },
            {
              label: trunc(tr('ai.proactive.stat.failed_releases'), 12),
              value: failedCount,
              tone: failedCount > 0 ? 'red' : 'default',
              source: 'pending_releases',
            },
          ],
        },
      },
    },
    { id: 't1', el: { type: 'text', props: { text: summary } } },
    {
      id: 'l1',
      el: {
        type: 'list',
        props: {
          items: hit.slice(0, 8).map((r) => {
            const code = ticketName({ seqNo: r.ticketSeqNo, externalKey: r.ticketExternalKey });
            const h = hoursSince(r.updatedAt, now);
            const subKey =
              r.status === 'failed'
                ? 'ai.proactive.row.release_failed'
                : r.status === 'waiting_human'
                  ? 'ai.proactive.row.release_waiting'
                  : 'ai.proactive.row.release_retest';
            return {
              title: trunc(`R-${r.seqNo} · ${code} ${r.ticketTitle}`, 80),
              sub: trunc(tr(subKey, { env: r.envName, hours: h }), 120),
              ref: `ticket:${code}`,
              tone: r.status === 'failed' ? 'red' : 'orange',
              source: 'pending_releases',
            };
          }),
        },
      },
    },
    {
      id: 'k1',
      el: { type: 'link', props: { label: tr('ai.proactive.link.releases'), href: '/releases' } },
    },
  ]);
  return {
    sourceKey: 'pending_releases',
    title,
    summary,
    tone: failedCount > 0 ? 'red' : 'orange',
    digest,
    card,
  };
}

/** 4. 采集与执行器异常（仅具备执行器或连接器管理权限的成员生效） */
async function checkOpsHealth(tx: Tx, userId: string): Promise<Finding | null> {
  if (!(await canOpsHealth(tx, userId))) return null;

  const activeConnectors = await tx
    .select({ id: connectors.id, name: connectors.name })
    .from(connectors)
    .where(and(eq(connectors.status, 'enabled'), isNull(connectors.deletedAt)));

  const failingConnectors: Array<{ id: string; name: string; error: string | null }> = [];
  for (const c of activeConnectors) {
    const runs = await tx
      .select({ ok: collectRuns.ok, error: collectRuns.error })
      .from(collectRuns)
      .where(
        and(
          eq(collectRuns.connectorId, c.id),
          isNotNull(collectRuns.finishedAt),
          isNull(collectRuns.deletedAt),
        ),
      )
      .orderBy(desc(collectRuns.startedAt))
      .limit(3);
    if (runs.length === 3 && runs.every((r) => r.ok === false)) {
      failingConnectors.push({ id: c.id, name: c.name, error: runs[0]?.error ?? null });
    }
  }

  // 有工单排队中但空间内在线团队执行器为 0
  const [queuedTicket] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.status, 'pending'), isNull(tickets.deletedAt)));
  const queuedCount = queuedTicket?.n ?? 0;

  let runnersOffline = false;
  if (queuedCount > 0) {
    const [onlineTeam] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(runners)
      .where(
        and(
          eq(runners.scope, 'team'),
          eq(runners.status, 'online'),
          eq(runners.drainMode, false),
          sql`'bot' = any(${runners.runnerRoles})`,
          sql`${runners.lastHeartbeatAt} > now() - interval '1 minute'`,
          isNull(runners.deletedAt),
        ),
      );
    // Use HEARTBEAT_FRESH semantics (1 minute) — also keep reference for consistency
    void HEARTBEAT_FRESH;
    if ((onlineTeam?.n ?? 0) === 0) runnersOffline = true;
  }

  if (!failingConnectors.length && !runnersOffline) return null;

  const items: Array<{ title: string; sub: string; tone: UiTone; source: string }> = [];
  const digestParts: string[] = [];
  for (const c of failingConnectors) {
    digestParts.push(`conn:${c.id}`);
    items.push({
      title: trunc(tr('ai.proactive.row.connector_fail', { name: c.name }), 80),
      sub: trunc(c.error || tr('ai.proactive.row.connector_fail_sub'), 120),
      tone: 'orange',
      source: 'ops_health',
    });
  }
  if (runnersOffline) {
    digestParts.push('runner:none');
    items.push({
      title: trunc(tr('ai.proactive.row.runners_offline'), 80),
      sub: trunc(tr('ai.proactive.row.runners_offline_sub', { count: queuedCount }), 120),
      tone: 'red',
      source: 'ops_health',
    });
  }

  const total = items.length;
  const title = tr('ai.proactive.finding.ops_health.title', { count: total });
  const summary = runnersOffline
    ? tr('ai.proactive.finding.ops_health.summary_runner', { count: queuedCount })
    : tr('ai.proactive.finding.ops_health.summary_conn', { count: failingConnectors.length });
  const card = makeCard(title, [
    {
      id: 's1',
      el: {
        type: 'stats',
        props: {
          items: [
            {
              label: trunc(tr('ai.proactive.stat.ops_issues'), 12),
              value: total,
              tone: 'red',
              source: 'ops_health',
            },
            {
              label: trunc(tr('ai.proactive.stat.failing_connectors'), 12),
              value: failingConnectors.length,
              tone: failingConnectors.length > 0 ? 'orange' : 'default',
              source: 'ops_health',
            },
          ],
        },
      },
    },
    { id: 't1', el: { type: 'text', props: { text: summary, tone: 'red' } } },
    { id: 'l1', el: { type: 'list', props: { items: items.slice(0, 8) } } },
    {
      id: 'k1',
      el: {
        type: 'link',
        props: {
          label: tr(runnersOffline ? 'ai.proactive.link.runners' : 'ai.proactive.link.sources'),
          href: runnersOffline ? '/settings/runners' : '/settings/sources',
        },
      },
    },
  ]);
  return {
    sourceKey: 'ops_health',
    title,
    summary,
    tone: runnersOffline ? 'red' : 'orange',
    digest: sha(digestParts.sort()),
    card,
  };
}

/** 24 小时内同样指纹是否已报过，或正在暂时忽略期内 */
async function isSuppressed(
  tx: Tx,
  userId: string,
  sourceKey: string,
  digest: string,
): Promise<boolean> {
  const [hit] = await tx
    .select({ id: aiFeedItems.id })
    .from(aiFeedItems)
    .where(
      and(
        eq(aiFeedItems.userId, userId),
        eq(aiFeedItems.kind, 'proactive'),
        eq(aiFeedItems.sourceKey, sourceKey),
        eq(aiFeedItems.findingDigest, digest),
        isNull(aiFeedItems.deletedAt),
        or(
          sql`${aiFeedItems.createdAt} > now() - make_interval(hours => ${DEDUPE_WINDOW_HOURS})`,
          sql`${aiFeedItems.dismissedUntil} > now()`,
        ),
      ),
    )
    .limit(1);
  return !!hit;
}

/** 核心执行：以本人身份跑启用的检查项、按指纹去重落动态、发通知（走免打扰），并处理连续未看自动暂停 */
async function executeChecksTx(
  tx: Tx,
  ctx: ActorCtx,
  who: Who,
  cfg: {
    id: string | null;
    enabled: boolean;
    checks: AiProactiveCheck[];
    intervalKind: AiProactiveInterval;
    dailyTime: string;
    staleHours: number;
    unseenCount: number;
  },
  settings: ProactiveSettings,
  opts: { manual: boolean; now: Date; timezone: string },
): Promise<{ findings: number; created: number; autoPaused: boolean }> {
  const findings: Finding[] = [];
  for (const key of cfg.checks) {
    let f: Finding | null = null;
    if (key === 'stale_reviews')
      f = await checkStaleReviews(tx, who.userId, cfg.staleHours, opts.now);
    else if (key === 'stuck_tasks') f = await checkStuckTasks(tx, who.userId, opts.now);
    else if (key === 'pending_releases')
      f = await checkPendingReleases(tx, who.userId, cfg.staleHours, opts.now);
    else if (key === 'ops_health') f = await checkOpsHealth(tx, who.userId);
    if (f) findings.push(f);
  }

  let created = 0;
  for (const f of findings) {
    if (await isSuppressed(tx, who.userId, f.sourceKey, f.digest)) continue;
    const [row] = await tx
      .insert(aiFeedItems)
      .values({
        workspaceId: who.workspaceId,
        userId: who.userId,
        kind: 'proactive',
        sourceKey: f.sourceKey,
        title: f.title,
        summary: f.summary,
        tone: f.tone,
        card: f.card,
        findingDigest: f.digest,
      })
      .returning({ id: aiFeedItems.id });
    if (!row) continue;
    created++;
    await notify(tx, ctx, who.userId, {
      eventType: 'proactive_finding',
      dedupeKey: `proactive_finding:${row.id}`,
      title: f.title,
      body: f.summary,
      refType: 'ai_feed',
      refId: row.id,
    });
  }

  const nextUnseen = cfg.unseenCount + created;
  const shouldPause =
    !opts.manual && cfg.enabled && created > 0 && nextUnseen >= settings.unseenPause;
  const nextAt =
    cfg.enabled && !shouldPause
      ? computeNextCheck(cfg.intervalKind, cfg.dailyTime, opts.timezone, opts.now)
      : null;
  const lastSummary: AiProactiveLastSummary = {
    ok: findings.length === 0,
    findings: findings.length,
    checked_at: opts.now.toISOString(),
  };

  if (cfg.id) {
    await tx
      .update(aiProactiveConfigs)
      .set({
        enabled: shouldPause ? false : cfg.enabled,
        pauseReason: shouldPause ? 'unseen' : undefined,
        unseenCount: nextUnseen,
        nextCheckAt: nextAt,
        lastCheckedAt: opts.now,
        lastSummary,
        ...(opts.manual ? { manualCheckedAt: opts.now } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(aiProactiveConfigs.id, cfg.id));
  } else {
    await tx.insert(aiProactiveConfigs).values({
      workspaceId: who.workspaceId,
      userId: who.userId,
      enabled: false,
      checks: cfg.checks,
      intervalKind: cfg.intervalKind,
      dailyTime: cfg.dailyTime,
      staleHours: cfg.staleHours,
      unseenCount: nextUnseen,
      nextCheckAt: null,
      lastCheckedAt: opts.now,
      lastSummary,
      ...(opts.manual ? { manualCheckedAt: opts.now } : {}),
    });
  }

  if (shouldPause) {
    await cancelQueuedCheck(tx, who.workspaceId, who.userId);
    const pauseTitle = tr('notify.proactive.paused');
    const pauseBody = tr('notify.proactive.paused_body', { count: nextUnseen });
    const [pauseRow] = await tx
      .insert(aiFeedItems)
      .values({
        workspaceId: who.workspaceId,
        userId: who.userId,
        kind: 'proactive',
        sourceKey: 'paused',
        title: pauseTitle,
        summary: pauseBody,
        tone: 'orange',
      })
      .returning({ id: aiFeedItems.id });
    if (pauseRow) {
      await notify(tx, ctx, who.userId, {
        eventType: 'proactive_paused',
        dedupeKey: `proactive_paused:${pauseRow.id}`,
        title: pauseTitle,
        body: pauseBody,
        refType: 'ai_feed',
        refId: pauseRow.id,
      });
    }
  } else if (nextAt && !opts.manual) {
    await queueCheck(tx, ctx, who.userId, nextAt);
  }

  if (created > 0 || shouldPause || opts.manual) await changedFeed(tx, who, null);
  return { findings: findings.length, created, autoPaused: shouldPause };
}

/** 手动「立即检查一次」（60 秒冷却） */
export async function runProactiveNow(
  db: Db,
  who: Who,
  settings: ProactiveSettings = DEFAULT_PROACTIVE_SETTINGS,
): Promise<RunAiProactiveResponse> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx, ctx) => {
    const [existing] = await tx
      .select()
      .from(aiProactiveConfigs)
      .where(and(eq(aiProactiveConfigs.userId, who.userId), isNull(aiProactiveConfigs.deletedAt)));
    const now = new Date();
    if (existing?.manualCheckedAt) {
      const elapsed = now.getTime() - existing.manualCheckedAt.getTime();
      if (elapsed < MANUAL_COOLDOWN_MS) {
        throw new ApiFailure(429, 'ai.proactive.cooldown', {
          retry_after_sec: Math.max(1, Math.ceil((MANUAL_COOLDOWN_MS - elapsed) / 1000)),
        });
      }
    }
    const [canOps, prefs] = await Promise.all([
      canOpsHealth(tx, who.userId),
      prefsOf(tx, who.userId),
    ]);
    const checks = sanitizeChecks(existing?.checks ?? [...AI_PROACTIVE_DEFAULT_CHECKS], canOps);
    const res = await executeChecksTx(
      tx,
      ctx,
      who,
      {
        id: existing?.id ?? null,
        enabled: existing?.enabled ?? false,
        checks,
        intervalKind: (existing?.intervalKind as AiProactiveInterval | undefined) ?? '2h',
        dailyTime: existing?.dailyTime ?? '10:00',
        staleHours: existing?.staleHours ?? 24,
        unseenCount: existing?.unseenCount ?? 0,
      },
      settings,
      { manual: true, now, timezone: prefs.timezone },
    );
    const config = await readProactiveConfigTx(tx, who, settings);
    return {
      checked_at: now.toISOString(),
      findings: res.findings,
      created: res.created,
      config,
    };
  });
}

// ---------- cc-sys 定时扫描到期的主动检查 ----------

async function present(tx: Tx, ws: string, userId: string): Promise<boolean> {
  const [m] = await tx
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, ws),
        eq(workspaceMembers.userId, userId),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    );
  return !!m;
}

async function step(
  tx: Tx,
  ctx: ActorCtx,
  lease: Lease,
  settings: ProactiveSettings,
): Promise<void> {
  const [item] = (
    await tx.execute<{ payload: Payload }>(
      sql`select payload from work_items where id = ${lease.workItemId}`,
    )
  ).rows;
  const owner = item?.payload?.owner;
  await completeWork(tx, lease, 'done');
  if (!owner) return;

  await readAs(tx, owner, async () => {
    const [cfg] = await tx
      .select()
      .from(aiProactiveConfigs)
      .where(and(eq(aiProactiveConfigs.userId, owner), isNull(aiProactiveConfigs.deletedAt)))
      .for('update');
    if (!cfg || !cfg.enabled || !cfg.nextCheckAt) return;
    const now = new Date();
    if (cfg.nextCheckAt.getTime() > now.getTime() + 1_000) {
      await queueCheck(tx, ctx, owner, cfg.nextCheckAt);
      return;
    }
    const who: Who = { userId: owner, workspaceId: lease.workspaceId };
    if (!(await present(tx, lease.workspaceId, owner))) {
      await tx
        .update(aiProactiveConfigs)
        .set({
          enabled: false,
          pauseReason: 'owner_left',
          nextCheckAt: null,
          updatedAt: sql`now()`,
        })
        .where(eq(aiProactiveConfigs.id, cfg.id));
      await changedFeed(tx, who, null);
      return;
    }
    const [canOps, prefs] = await Promise.all([canOpsHealth(tx, owner), prefsOf(tx, owner)]);
    await executeChecksTx(
      tx,
      ctx,
      who,
      {
        id: cfg.id,
        enabled: cfg.enabled,
        checks: sanitizeChecks(cfg.checks, canOps),
        intervalKind: cfg.intervalKind as AiProactiveInterval,
        dailyTime: cfg.dailyTime,
        staleHours: cfg.staleHours,
        unseenCount: cfg.unseenCount,
      },
      settings,
      { manual: false, now, timezone: prefs.timezone },
    );
  });
}

export async function runProactiveChecks(
  db: Db,
  settings: ProactiveSettings,
  owner: string,
): Promise<void> {
  const leases = await claimWork(db, { kinds: [PROACTIVE], limit: 20, owner, leaseSeconds: 60 });
  for (const lease of leases)
    await withLeaseTx(db, lease, (tx, ctx) => step(tx, ctx, lease, settings));
}
