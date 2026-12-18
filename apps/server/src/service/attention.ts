// 要本人关注的事（docs/06 §16.2 D13，AC7d）：超时待审核、修复卡住或要协助、发布待复测或停滞、采集与执行器异常。
// 只查数据、不拼卡：AI 同事用只读工具 find_attention 看到它（主对话、定时都能用），主动检查到点时用它判断有没有
// 新发现（不调模型）。全部在调用方给的事务里按本人身份查（RLS 和权限键），看不到的不会出现。
import crypto from 'node:crypto';
import { grants, type AiProactiveCheck, type AiSessionView } from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import {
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
} from '../db/schema/index.ts';
import { permissionsOf } from './iam-service.ts';
import { ticketNo } from './ticket-service.ts';

/** 部署配置（`CC_AI_ATTENTION_*`）：名下任务几小时没动静算卡住；来源连续几次采集失败算异常 */
export interface AttentionSettings {
  idleHours: number;
  failedCollects: number;
}

export const DEFAULT_ATTENTION_SETTINGS: AttentionSettings = { idleHours: 2, failedCollects: 3 };

/** 每项最多列几条给模型 */
const ROWS = 20;
const HOUR_MS = 3_600_000;
const PRIORITY_RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

/** 一项检查查到的：给模型看的条目和数字，加上按命中对象和关键状态算的指纹（指纹不变就算同样的问题） */
export interface Attention {
  check: AiProactiveCheck;
  digest: string;
  total: number;
  counts: Record<string, number>;
  items: Record<string, unknown>[];
}

export interface AttentionAsk {
  checks: readonly AiProactiveCheck[];
  staleHours: number;
  settings: AttentionSettings;
  now?: Date;
}

const sha = (parts: string[]) =>
  crypto.createHash('sha256').update(parts.sort().join('|')).digest('hex').slice(0, 32);

const hoursSince = (from: Date, now: Date) =>
  Math.max(1, Math.floor((now.getTime() - from.getTime()) / HOUR_MS));

const ticketRef = (seqNo: number | null, externalKey: string | null) => {
  const no = ticketNo(seqNo);
  return { ref: `ticket:${no}`, no, ...(externalKey ? { source_no: externalKey } : {}) };
};

/** 能看「采集与执行器异常」的人：管空间或管连接器的 */
export async function canOpsHealth(tx: Tx, userId: string): Promise<boolean> {
  const perms = await permissionsOf(tx, userId);
  return grants(perms, 'core:workspace:manage') || grants(perms, 'core:connectors:manage');
}

/** 照顺序跑要的几项；没查到东西的项不返回 */
export async function attentionOf(tx: Tx, userId: string, a: AttentionAsk): Promise<Attention[]> {
  const now = a.now ?? new Date();
  const out: Attention[] = [];
  for (const check of a.checks) {
    const hit =
      check === 'stale_reviews'
        ? await staleReviews(tx, userId, a.staleHours, now)
        : check === 'stuck_tasks'
          ? await stuckTasks(tx, userId, a.settings.idleHours, now)
          : check === 'pending_releases'
            ? await pendingReleases(tx, userId, a.staleHours, now)
            : await opsHealth(tx, userId, a.settings.failedCollects);
    if (hit) out.push(hit);
  }
  return out;
}

/** 超时待审核：停在 in_review、本轮交付后超过阈值，本人修的或有审核权限 */
async function staleReviews(
  tx: Tx,
  userId: string,
  staleHours: number,
  now: Date,
): Promise<Attention | null> {
  const canReview = grants(await permissionsOf(tx, userId), 'core:tickets:review');
  const rows = await tx
    .select({
      id: tickets.id,
      seqNo: tickets.seqNo,
      externalKey: tickets.externalKey,
      title: tickets.title,
      priority: tickets.priority,
      currentRound: tickets.currentRound,
      updatedAt: tickets.updatedAt,
      deliveredAt: rounds.updatedAt,
      assigned: sql<boolean>`exists (
        select 1 from ticket_assignees a
         where a.ticket_id = ${tickets.id} and a.user_id = ${userId}::uuid and a.deleted_at is null)`,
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
  const cutoff = now.getTime() - staleHours * HOUR_MS;
  const stale = rows
    .filter((r) => (canReview || r.assigned) && (r.deliveredAt ?? r.updatedAt).getTime() <= cutoff)
    .map((r) => ({ ...r, hours: hoursSince(r.deliveredAt ?? r.updatedAt, now) }))
    .sort(
      (a, b) =>
        (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || b.hours - a.hours,
    );
  if (!stale.length) return null;
  return {
    check: 'stale_reviews',
    digest: sha(stale.map((x) => `${x.id}:${x.currentRound}`)),
    total: stale.length,
    counts: {
      urgent: stale.filter((x) => x.priority === 'P0' || x.priority === 'P1').length,
      longest_wait_hours: stale[0]!.hours,
    },
    items: stale.slice(0, ROWS).map((x) => ({
      ...ticketRef(x.seqNo, x.externalKey),
      title: x.title,
      priority: x.priority,
      round: x.currentRound,
      waiting_hours: x.hours,
      fixed_by_this_person: x.assigned,
    })),
  };
}

/** 修复卡住或要协助：本人发起或修的单停在 needs_help；名下活跃任务在等本人回答，或很久没动静 */
async function stuckTasks(
  tx: Tx,
  userId: string,
  idleHours: number,
  now: Date,
): Promise<Attention | null> {
  const help = await tx
    .select({
      id: tickets.id,
      seqNo: tickets.seqNo,
      externalKey: tickets.externalKey,
      title: tickets.title,
      updatedAt: tickets.updatedAt,
    })
    .from(tickets)
    .where(
      and(
        eq(tickets.status, 'needs_help'),
        isNull(tickets.deletedAt),
        or(
          eq(tickets.createdBy, userId),
          inArray(
            tickets.id,
            tx
              .select({ id: ticketAssignees.ticketId })
              .from(ticketAssignees)
              .where(and(eq(ticketAssignees.userId, userId), isNull(ticketAssignees.deletedAt))),
          ),
        ),
      ),
    );
  const tasks = await tx
    .select({
      id: aiTasks.id,
      sessionId: aiSessions.id,
      workItemId: aiTasks.workItemId,
      lastActivityAt: aiTasks.lastActivityAt,
      createdAt: aiTasks.createdAt,
      title: aiSessions.title,
      view: aiSessionViews.view,
      approval: sql<boolean>`exists (
        select 1 from ai_approvals p
         where p.session_id = ${aiSessions.id} and p.status = 'pending'
           and p.expires_at > now() and p.deleted_at is null)`,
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
  const idleCutoff = now.getTime() - idleHours * HOUR_MS;
  const keys: string[] = [];
  const items: Record<string, unknown>[] = [];
  const covered = new Set<string>();
  let asking = 0;
  for (const t of tasks) {
    const view = t.view as AiSessionView | null;
    const asks =
      view?.turn?.state === 'waiting' || (view?.approvals?.length ?? 0) > 0 || t.approval;
    const at = t.lastActivityAt ?? t.createdAt;
    if (!asks && at.getTime() > idleCutoff) continue;
    if (t.workItemId) covered.add(t.workItemId);
    if (asks) asking++;
    keys.push(`task:${t.id}:${asks ? 'asking' : 'idle'}`);
    items.push({
      kind: 'task',
      title: t.title,
      state: asks ? 'waits_for_this_person' : 'no_progress',
      hours_since_activity: hoursSince(at, now),
    });
  }
  for (const h of help) {
    if (covered.has(h.id)) continue;
    keys.push(`ticket:${h.id}:needs_help`);
    items.push({
      kind: 'ticket',
      ...ticketRef(h.seqNo, h.externalKey),
      title: h.title,
      state: 'needs_help',
      hours_since_update: hoursSince(h.updatedAt, now),
    });
  }
  if (!items.length) return null;
  return {
    check: 'stuck_tasks',
    digest: sha(keys),
    total: items.length,
    counts: { waits_for_this_person: asking, idle_after_hours: idleHours },
    items: items.slice(0, ROWS),
  };
}

/** 发布待复测或停滞：和本人有关的发布超阈值没复测、等人确认超阈值，或失败了没重试 */
async function pendingReleases(
  tx: Tx,
  userId: string,
  staleHours: number,
  now: Date,
): Promise<Attention | null> {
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
      ticketSeqNo: tickets.seqNo,
      ticketExternalKey: tickets.externalKey,
      ticketTitle: tickets.title,
      ticketCreatedBy: tickets.createdBy,
      envName: environments.name,
      testerId: testRecords.testerId,
      assigned: sql<boolean>`exists (
        select 1 from ticket_assignees a
         where a.ticket_id = ${releaseTasks.ticketId} and a.user_id = ${userId}::uuid
           and a.deleted_at is null)`,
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
  const mine = rows.filter(
    (r) =>
      r.triggeredBy === userId ||
      r.testerId === userId ||
      r.ticketCreatedBy === userId ||
      r.assigned,
  );
  if (!mine.length) return null;
  // 失败的只看同一单、同一仓库、同一环境最新那次：后来重发了就不算
  const latest = new Set(
    (
      await tx
        .selectDistinctOn(
          [releaseTasks.ticketId, releaseTasks.repoId, releaseTasks.environmentId],
          { id: releaseTasks.id },
        )
        .from(releaseTasks)
        .where(
          and(
            inArray(releaseTasks.ticketId, [...new Set(mine.map((r) => r.ticketId))]),
            isNull(releaseTasks.deletedAt),
          ),
        )
        .orderBy(
          releaseTasks.ticketId,
          releaseTasks.repoId,
          releaseTasks.environmentId,
          desc(releaseTasks.createdAt),
        )
    ).map((x) => x.id),
  );
  const cutoff = now.getTime() - staleHours * HOUR_MS;
  const hit = mine.filter((r) =>
    r.status === 'failed' ? latest.has(r.id) : r.updatedAt.getTime() <= cutoff,
  );
  if (!hit.length) return null;
  return {
    check: 'pending_releases',
    digest: sha(hit.map((r) => `${r.id}:${r.status}`)),
    total: hit.length,
    counts: { failed: hit.filter((r) => r.status === 'failed').length },
    items: hit.slice(0, ROWS).map((r) => ({
      release: `R-${r.seqNo}`,
      ...ticketRef(r.ticketSeqNo, r.ticketExternalKey),
      title: r.ticketTitle,
      environment: r.envName,
      state:
        r.status === 'failed'
          ? 'failed_not_retried'
          : r.status === 'waiting_human'
            ? 'waits_for_confirmation'
            : 'waits_for_retest',
      hours_since_update: hoursSince(r.updatedAt, now),
    })),
  };
}

/** 采集与执行器异常（只给管空间或连接器的人）：连接器连续几次采集失败；有单排队而在线的团队执行器一台没有 */
async function opsHealth(
  tx: Tx,
  userId: string,
  failedCollects: number,
): Promise<Attention | null> {
  if (!(await canOpsHealth(tx, userId))) return null;
  const enabled = await tx
    .select({ id: connectors.id, name: connectors.name })
    .from(connectors)
    .where(and(eq(connectors.status, 'enabled'), isNull(connectors.deletedAt)));
  const failing: { id: string; name: string; error: string | null }[] = [];
  for (const c of enabled) {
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
      .limit(failedCollects);
    if (runs.length === failedCollects && runs.every((r) => r.ok === false))
      failing.push({ id: c.id, name: c.name, error: runs[0]?.error ?? null });
  }
  const [q] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.status, 'pending'), isNull(tickets.deletedAt)));
  const queued = q?.n ?? 0;
  const [online] = queued
    ? await tx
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
        )
    : [{ n: 1 }];
  const noRunner = queued > 0 && (online?.n ?? 0) === 0;
  if (!failing.length && !noRunner) return null;
  const items: Record<string, unknown>[] = failing.map((c) => ({
    kind: 'connector',
    name: c.name,
    state: 'collect_failing',
    failed_in_a_row: failedCollects,
    last_error: c.error,
  }));
  if (noRunner)
    items.push({ kind: 'runners', state: 'no_team_runner_online', queued_tickets: queued });
  return {
    check: 'ops_health',
    digest: sha([...failing.map((c) => `conn:${c.id}`), ...(noRunner ? ['runner:none'] : [])]),
    total: items.length,
    counts: { failing_connectors: failing.length, queued_tickets: noRunner ? queued : 0 },
    items,
  };
}
