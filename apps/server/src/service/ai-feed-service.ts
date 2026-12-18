// 「动态」收件箱（docs/06 §16.2 D13，AC7d）：按个人隔离，收主动检查发现和定时跑完的结果，不进主对话上下文。
// 标记已读或「全部标为已读」时，同步清零对应定时的 unseen_runs 和主动检查的 unseen_count；单条主动检查发现支持
// 24 小时暂时忽略（dismissed_until）。
import type {
  AiFeedItem,
  AiFeedList,
  AiFeedQuery,
  AiRoutineOutcome,
  AiRoutineResult,
} from '@cloudcraft/core-protocol';
import type { UiSpec } from '@cloudcraft/ui-spec';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { aiFeedItems, aiProactiveConfigs, schedules, userChanges } from '../db/schema/index.ts';
import type { Who } from './ai-colleague-service.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import {
  DEFAULT_PROACTIVE_SETTINGS,
  readProactiveConfigTx,
  type ProactiveSettings,
} from './ai-proactive-service.ts';

const FEED_RETENTION_DAYS = 30;
const DISMISS_HOURS = 24;

type Row = typeof aiFeedItems.$inferSelect;

export async function changedFeed(tx: Tx, who: Who, refId: string | null = null) {
  await tx.insert(userChanges).values({
    workspaceId: who.workspaceId,
    userId: who.userId,
    kind: 'feed_updated',
    refId,
  });
}

function dto(r: Row): AiFeedItem {
  return {
    id: r.id,
    kind: r.kind as AiFeedItem['kind'],
    source_key: r.sourceKey,
    schedule_id: r.scheduleId ?? null,
    schedule_fire_id: r.scheduleFireId ?? null,
    title: r.title,
    summary: r.summary,
    tone: r.tone as AiFeedItem['tone'],
    card: (r.card as UiSpec | null) ?? null,
    skill: (r.skill as { name: string; version: number } | null) ?? null,
    read_at: r.readAt?.toISOString() ?? null,
    dismissed_until: r.dismissedUntil?.toISOString() ?? null,
    created_at: r.createdAt.toISOString(),
  };
}

const mine = (who: Who) => and(eq(aiFeedItems.userId, who.userId), isNull(aiFeedItems.deletedAt));

const withinRetention = () =>
  sql`${aiFeedItems.createdAt} >= now() - make_interval(days => ${FEED_RETENTION_DAYS})`;

/** 列出最近 30 天的动态、全局未读数和个人主动检查配置 */
export async function listFeed(
  db: Db,
  who: Who,
  q: AiFeedQuery = {},
  settings: ProactiveSettings = DEFAULT_PROACTIVE_SETTINGS,
): Promise<AiFeedList> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const filter = q.filter ?? 'all';
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 100);
    const extra =
      filter === 'unread'
        ? isNull(aiFeedItems.readAt)
        : filter === 'proactive'
          ? eq(aiFeedItems.kind, 'proactive')
          : filter === 'routine'
            ? eq(aiFeedItems.kind, 'routine')
            : undefined;
    const rows = await tx
      .select()
      .from(aiFeedItems)
      .where(and(mine(who), withinRetention(), extra))
      .orderBy(desc(aiFeedItems.createdAt))
      .limit(limit);
    const [u] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(aiFeedItems)
      .where(and(mine(who), withinRetention(), isNull(aiFeedItems.readAt)));
    const proactive = await readProactiveConfigTx(tx, who, settings);
    return {
      items: rows.map(dto),
      unread_count: u?.n ?? 0,
      proactive,
    };
  });
}

/** 标记单条动态已读：定时条目同步清零对应定时的 unseen_runs，主动检查条目同步清零 unseen_count */
export async function markFeedRead(db: Db, who: Who, id: string): Promise<AiFeedItem> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const [row] = await tx
      .select()
      .from(aiFeedItems)
      .where(and(eq(aiFeedItems.id, id), mine(who)));
    if (!row) throw new ApiFailure(404, 'not_found');
    const [updated] = row.readAt
      ? [row]
      : await tx
          .update(aiFeedItems)
          .set({ readAt: sql`now()`, updatedAt: sql`now()` })
          .where(eq(aiFeedItems.id, id))
          .returning();
    if (row.kind === 'routine' && row.scheduleId) {
      const cleared = await tx
        .update(schedules)
        .set({ unseenRuns: 0, updatedAt: sql`now()` })
        .where(
          and(
            eq(schedules.id, row.scheduleId),
            eq(schedules.ownerUserId, who.userId),
            sql`${schedules.unseenRuns} > 0`,
          ),
        )
        .returning({ id: schedules.id });
      if (cleared.length) {
        await tx.insert(userChanges).values({
          workspaceId: who.workspaceId,
          userId: who.userId,
          kind: 'routine_updated',
          refId: row.scheduleId,
        });
      }
    } else if (row.kind === 'proactive') {
      await tx
        .update(aiProactiveConfigs)
        .set({ unseenCount: 0, updatedAt: sql`now()` })
        .where(
          and(
            eq(aiProactiveConfigs.userId, who.userId),
            isNull(aiProactiveConfigs.deletedAt),
            sql`${aiProactiveConfigs.unseenCount} > 0`,
          ),
        );
    }
    await changedFeed(tx, who, id);
    return dto(updated!);
  });
}

/** 全部标为已读：同时清零本人全部定时的 unseen_runs 和主动检查的 unseen_count */
export async function markAllFeedRead(db: Db, who: Who): Promise<void> {
  await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    await tx
      .update(aiFeedItems)
      .set({ readAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(mine(who), isNull(aiFeedItems.readAt)));
    const cleared = await tx
      .update(schedules)
      .set({ unseenRuns: 0, updatedAt: sql`now()` })
      .where(
        and(
          eq(schedules.ownerUserId, who.userId),
          isNull(schedules.deletedAt),
          sql`${schedules.unseenRuns} > 0`,
        ),
      )
      .returning({ id: schedules.id });
    for (const s of cleared) {
      await tx.insert(userChanges).values({
        workspaceId: who.workspaceId,
        userId: who.userId,
        kind: 'routine_updated',
        refId: s.id,
      });
    }
    await tx
      .update(aiProactiveConfigs)
      .set({ unseenCount: 0, updatedAt: sql`now()` })
      .where(
        and(
          eq(aiProactiveConfigs.userId, who.userId),
          isNull(aiProactiveConfigs.deletedAt),
          sql`${aiProactiveConfigs.unseenCount} > 0`,
        ),
      );
    await changedFeed(tx, who, null);
  });
}

/** 暂时忽略一条主动检查发现（24 小时内同指纹不再重复提醒，并标为已读） */
export async function dismissFeedItem(db: Db, who: Who, id: string): Promise<AiFeedItem> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const [row] = await tx
      .select()
      .from(aiFeedItems)
      .where(and(eq(aiFeedItems.id, id), mine(who)));
    if (!row) throw new ApiFailure(404, 'not_found');
    if (row.kind !== 'proactive') throw new ApiFailure(400, 'ai.feed.not_dismissible');
    const until = new Date(Date.now() + DISMISS_HOURS * 3_600_000);
    const [updated] = await tx
      .update(aiFeedItems)
      .set({
        readAt: row.readAt ?? sql`now()`,
        dismissedUntil: until,
        updatedAt: sql`now()`,
      })
      .where(eq(aiFeedItems.id, id))
      .returning();
    await tx
      .update(aiProactiveConfigs)
      .set({ unseenCount: 0, updatedAt: sql`now()` })
      .where(
        and(
          eq(aiProactiveConfigs.userId, who.userId),
          isNull(aiProactiveConfigs.deletedAt),
          sql`${aiProactiveConfigs.unseenCount} > 0`,
        ),
      );
    await changedFeed(tx, who, id);
    return dto(updated!);
  });
}

/** 定时详情被打开时（seenRoutine）反向把该定时在动态里的未读条也标为已读 */
export async function markRoutineFeedReadTx(tx: Tx, who: Who, scheduleId: string): Promise<void> {
  const updated = await tx
    .update(aiFeedItems)
    .set({ readAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        mine(who),
        eq(aiFeedItems.kind, 'routine'),
        eq(aiFeedItems.scheduleId, scheduleId),
        isNull(aiFeedItems.readAt),
      ),
    )
    .returning({ id: aiFeedItems.id });
  if (updated.length) await changedFeed(tx, who, scheduleId);
}

/** 定时一次跑完后同步落一条动态，复用定时详情里的结果卡或文字（不重复调模型） */
export async function recordRoutineFeedTx(
  tx: Tx,
  who: Who,
  p: {
    scheduleId: string;
    fireId: string;
    title: string;
    outcome: AiRoutineOutcome;
    reason: string | null;
    result: AiRoutineResult | null;
    pausedCount?: number;
  },
): Promise<void> {
  let summary = '';
  let tone: AiFeedItem['tone'] = 'normal';
  let card: UiSpec | null = null;
  let skill: { name: string; version: number } | null = null;
  if (p.outcome === 'done') {
    if (p.result?.kind === 'card') {
      card = p.result.spec;
      skill = p.result.skill;
    } else if (p.result?.kind === 'text') {
      summary = p.result.text;
    } else {
      summary = tr('notify.routine.open');
    }
  } else {
    tone = 'orange';
    summary = tr(`ai.routine.reason.${p.reason && ROUTINE_REASONS[p.reason] ? p.reason : 'other'}`);
  }
  if (p.pausedCount) {
    tone = 'orange';
    const pauseNote = tr('notify.routine.paused_body', { count: p.pausedCount });
    summary = summary ? `${summary} · ${pauseNote}` : pauseNote;
  }
  const [inserted] = await tx
    .insert(aiFeedItems)
    .values({
      workspaceId: who.workspaceId,
      userId: who.userId,
      kind: 'routine',
      sourceKey: `routine:${p.scheduleId}`,
      scheduleId: p.scheduleId,
      scheduleFireId: p.fireId,
      title: p.title,
      summary,
      tone,
      card,
      skill,
    })
    .onConflictDoNothing()
    .returning({ id: aiFeedItems.id });
  if (inserted) await changedFeed(tx, who, inserted.id);
}

const ROUTINE_REASONS: Record<string, true> = {
  timeout: true,
  stopped: true,
  time_limit: true,
  model_error: true,
  no_model: true,
  rejected: true,
};
