// 「动态」收件箱（docs/06 §16.2 D13，AC7d）：按个人隔离，收定时和主动检查每次跑完的结果，不进主对话上下文。
// 主动检查就是一条 kind = proactive 的定时，两种条目都挂在自己的定时上：标记已读或「全部标为已读」时同步清零那条定时
// 的 unseen_runs；主动检查的条目支持 24 小时暂时忽略（dismissed_until）。
import type {
  AiFeedItem,
  AiFeedList,
  AiFeedQuery,
  AiRoutineOutcome,
  AiRoutineResult,
  AiScheduleKind,
} from '@cloudcraft/core-protocol';
import type { UiSpec } from '@cloudcraft/ui-spec';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { aiFeedItems, schedules, userChanges } from '../db/schema/index.ts';
import type { Who } from './ai-colleague-service.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { readProactiveConfigTx } from './ai-proactive-service.ts';
import { cardTitle, type RoutineSettings } from './ai-routine-service.ts';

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

const mine = (who: Pick<Who, 'userId'>) =>
  and(eq(aiFeedItems.userId, who.userId), isNull(aiFeedItems.deletedAt));

const withinRetention = () =>
  sql`${aiFeedItems.createdAt} >= now() - make_interval(days => ${FEED_RETENTION_DAYS})`;

/** 列出最近 30 天的动态、全局未读数和个人主动检查配置 */
export async function listFeed(
  db: Db,
  who: Who,
  q: AiFeedQuery,
  settings: RoutineSettings,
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

/** 那条定时没看的次数清零（主动检查也是一条定时） */
async function clearUnseen(tx: Tx, who: Who, scheduleId: string) {
  const cleared = await tx
    .update(schedules)
    .set({ unseenRuns: 0, updatedAt: sql`now()` })
    .where(
      and(
        eq(schedules.id, scheduleId),
        eq(schedules.ownerUserId, who.userId),
        sql`${schedules.unseenRuns} > 0`,
      ),
    )
    .returning({ id: schedules.id });
  if (cleared.length)
    await tx.insert(userChanges).values({
      workspaceId: who.workspaceId,
      userId: who.userId,
      kind: 'routine_updated',
      refId: scheduleId,
    });
}

/** 最近 30 天的动态，新的在前；`unread` 只要没读的 */
export const feedOf = (tx: Tx, who: Pick<Who, 'userId'>, unread: boolean) =>
  tx
    .select({ id: aiFeedItems.id, name: aiFeedItems.title })
    .from(aiFeedItems)
    .where(and(mine(who), withinRetention(), unread ? isNull(aiFeedItems.readAt) : undefined))
    .orderBy(desc(aiFeedItems.createdAt));

export function readFeedItem(db: Db, who: Who, id: string): Promise<AiFeedItem> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const [row] = await tx
      .select()
      .from(aiFeedItems)
      .where(and(eq(aiFeedItems.id, id), mine(who)));
    if (!row) throw new ApiFailure(404, 'feed.not_found');
    return dto(row);
  });
}

/** 标记单条动态已读：同步清零它那条定时没看的次数 */
export async function markFeedRead(tx: Tx, who: Who, id: string): Promise<void> {
  const [row] = await tx
    .select()
    .from(aiFeedItems)
    .where(and(eq(aiFeedItems.id, id), mine(who)));
  if (!row) throw new ApiFailure(404, 'feed.not_found');
  if (!row.readAt)
    await tx
      .update(aiFeedItems)
      .set({ readAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(aiFeedItems.id, id));
  if (row.scheduleId) await clearUnseen(tx, who, row.scheduleId);
  await changedFeed(tx, who, id);
}

/** 全部标为已读：同时清零本人全部定时（含主动检查）没看的次数 */
export async function markAllFeedRead(tx: Tx, who: Who): Promise<void> {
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
  for (const s of cleared)
    await tx.insert(userChanges).values({
      workspaceId: who.workspaceId,
      userId: who.userId,
      kind: 'routine_updated',
      refId: s.id,
    });
  await changedFeed(tx, who, null);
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
    if (row.scheduleId) await clearUnseen(tx, who, row.scheduleId);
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

/** 定时或主动检查一次跑完后落一条动态，用这次的结果卡或文字（不重复调模型）；返回新写的那条 */
export async function recordRunFeedTx(
  tx: Tx,
  who: Who,
  p: {
    kind: AiScheduleKind;
    scheduleId: string;
    fireId: string;
    title: string;
    outcome: AiRoutineOutcome;
    reason: string | null;
    result: AiRoutineResult | null;
    /** 主动检查这次报的发现，24 小时去重和暂时忽略按它 */
    digests?: string[] | null;
    pausedCount?: number;
  },
): Promise<string | null> {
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
    const pauseNote = tr(
      p.kind === 'proactive' ? 'notify.proactive.paused_body' : 'notify.routine.paused_body',
      { count: p.pausedCount },
    );
    summary = summary ? `${summary} · ${pauseNote}` : pauseNote;
  }
  const [inserted] = await tx
    .insert(aiFeedItems)
    .values({
      workspaceId: who.workspaceId,
      userId: who.userId,
      kind: p.kind,
      sourceKey: `${p.kind}:${p.scheduleId}`,
      scheduleId: p.scheduleId,
      scheduleFireId: p.fireId,
      title: (p.kind === 'proactive' && cardTitle(p.result)) || p.title,
      summary,
      tone,
      card,
      skill,
      findingDigests: p.digests?.length ? p.digests : null,
    })
    .onConflictDoNothing()
    .returning({ id: aiFeedItems.id });
  if (inserted) await changedFeed(tx, who, inserted.id);
  return inserted?.id ?? null;
}

const ROUTINE_REASONS: Record<string, true> = {
  timeout: true,
  stopped: true,
  time_limit: true,
  model_error: true,
  no_model: true,
  month_used_up: true,
  day_used_up: true,
  rejected: true,
};
