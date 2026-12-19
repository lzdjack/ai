// 团队同事与分诊规则的数据访问层（docs/06 §16.18.2、§16.18.11）：
// 所有直接 SQL / 表查询都在这一层，走 RLS，不绕过隔离。
import {
  DEFAULT_TRIAGE_LABEL_KEYS,
  defaultTeamAgentSettings,
  type TeamAgentRecentItem,
  type TeamAgentSettings,
  type TriageRuleStatus,
} from '@cloudcraft/core-protocol';
import { tr } from '../service/i18n.ts';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Tx } from '../db/client.ts';
import {
  aiAgentProfiles,
  infoRequests,
  tickets,
  triageDecisions,
  triageResults,
  triageRules,
  users,
} from '../db/schema/index.ts';

/** 服务端带默认标签（来自 i18n）的团队同事默认设置 */
export function serverTeamAgentDefaults(): TeamAgentSettings {
  return defaultTeamAgentSettings(DEFAULT_TRIAGE_LABEL_KEYS.map((k) => tr(k)));
}

/** 取得本空间的团队同事行；没有时按默认设置建出（幂等；已存在时不执行写入） */
export async function ensureTeamAgentRow(tx: Tx, workspaceId: string) {
  const [existing] = await tx
    .select()
    .from(aiAgentProfiles)
    .where(and(eq(aiAgentProfiles.kind, 'team'), isNull(aiAgentProfiles.deletedAt)));
  if (existing) return existing;
  await tx
    .insert(aiAgentProfiles)
    .values({
      workspaceId,
      kind: 'team',
      displayName: '',
      settings: serverTeamAgentDefaults(),
      status: 'active',
    })
    .onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(aiAgentProfiles)
    .where(and(eq(aiAgentProfiles.kind, 'team'), isNull(aiAgentProfiles.deletedAt)));
  return row!;
}

/** 空间级分诊规则串行锁：避免并发请求绕过 30 条生效 / 每人 5 条待批上限 */
export async function lockTriageRules(tx: Tx, workspaceId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:triage_rules'), hashtext(${workspaceId}))`,
  );
}

export async function countActiveRules(tx: Tx): Promise<number> {
  const [r] = await tx
    .select({ n: count() })
    .from(triageRules)
    .where(and(eq(triageRules.status, 'active'), isNull(triageRules.deletedAt)));
  return Number(r?.n ?? 0);
}

export async function countPendingRulesByUser(tx: Tx, userId: string): Promise<number> {
  const [r] = await tx
    .select({ n: count() })
    .from(triageRules)
    .where(
      and(
        eq(triageRules.proposedBy, userId),
        eq(triageRules.status, 'pending'),
        isNull(triageRules.deletedAt),
      ),
    );
  return Number(r?.n ?? 0);
}

export interface RuleQueryRow {
  rule: typeof triageRules.$inferSelect;
  proposerName: string | null;
  deciderName: string | null;
  ticketId: string | null;
  ticketSeqNo: number | null;
  ticketExternalKey: string | null;
}

export async function selectTriageRules(
  tx: Tx,
  opts: { id?: string; status?: TriageRuleStatus } = {},
): Promise<RuleQueryRow[]> {
  const proposer = alias(users, 'rule_proposer');
  const decider = alias(users, 'rule_decider');
  const statusOrder = sql<number>`case ${triageRules.status}
    when 'pending' then 0
    when 'active' then 1
    when 'disabled' then 2
    else 3 end`;
  return tx
    .select({
      rule: triageRules,
      proposerName: proposer.displayName,
      deciderName: decider.displayName,
      ticketId: tickets.id,
      ticketSeqNo: tickets.seqNo,
      ticketExternalKey: tickets.externalKey,
    })
    .from(triageRules)
    .leftJoin(proposer, eq(proposer.id, triageRules.proposedBy))
    .leftJoin(decider, eq(decider.id, triageRules.decidedBy))
    .leftJoin(tickets, and(eq(tickets.id, triageRules.fromTicketId), isNull(tickets.deletedAt)))
    .where(
      and(
        isNull(triageRules.deletedAt),
        opts.id ? eq(triageRules.id, opts.id) : undefined,
        opts.status ? eq(triageRules.status, opts.status) : undefined,
      ),
    )
    .orderBy(statusOrder, desc(triageRules.createdAt));
}

export async function selectTriageStats(tx: Tx, days: number) {
  const since = sql`now() - make_interval(days => ${days})`;
  const [resCounts] = await tx
    .select({
      triaged: sql<number>`count(*) filter (where ${triageResults.status} = 'done')::int`,
      failed: sql<number>`count(*) filter (where ${triageResults.status} = 'failed')::int`,
    })
    .from(triageResults)
    .where(and(isNull(triageResults.deletedAt), sql`${triageResults.createdAt} >= ${since}`));

  const [decCounts] = await tx
    .select({
      adopted: sql<number>`count(*) filter (where ${triageDecisions.action} = 'adopted')::int`,
      changed: sql<number>`count(*) filter (where ${triageDecisions.action} = 'changed')::int`,
      autoApplied: sql<number>`count(*) filter (where ${triageDecisions.action} = 'applied_auto')::int`,
    })
    .from(triageDecisions)
    .where(and(isNull(triageDecisions.deletedAt), sql`${triageDecisions.createdAt} >= ${since}`));

  const [askCounts] = await tx
    .select({
      asked: sql<number>`count(distinct ${infoRequests.ticketId}) filter (where ${infoRequests.status} in ('sent', 'answered'))::int`,
      answered: sql<number>`count(distinct ${infoRequests.ticketId}) filter (where ${infoRequests.status} = 'answered')::int`,
    })
    .from(infoRequests)
    .where(and(isNull(infoRequests.deletedAt), sql`${infoRequests.createdAt} >= ${since}`));

  const [ruleCounts] = await tx
    .select({
      pending: sql<number>`count(*) filter (where ${triageRules.status} = 'pending')::int`,
      active: sql<number>`count(*) filter (where ${triageRules.status} = 'active')::int`,
    })
    .from(triageRules)
    .where(and(isNull(triageRules.deletedAt), inArray(triageRules.status, ['pending', 'active'])));

  // 内连接 tickets：自动按当前成员可见的项目过滤（tickets 上有项目级 RLS）
  const recentRows = await tx
    .select({
      id: triageResults.id,
      ticketId: triageResults.ticketId,
      seqNo: tickets.seqNo,
      externalKey: tickets.externalKey,
      title: tickets.title,
      status: triageResults.status,
      errorCode: triageResults.errorCode,
      createdAt: triageResults.createdAt,
    })
    .from(triageResults)
    .innerJoin(tickets, and(eq(tickets.id, triageResults.ticketId), isNull(tickets.deletedAt)))
    .where(isNull(triageResults.deletedAt))
    .orderBy(desc(triageResults.createdAt))
    .limit(4);

  const recent: TeamAgentRecentItem[] = recentRows.map((r) => ({
    id: r.id,
    ticket_id: r.ticketId,
    ticket_no: r.externalKey ?? (r.seqNo !== null ? `M-${r.seqNo}` : ''),
    ticket_title: r.title,
    status: r.status as TeamAgentRecentItem['status'],
    error_code: r.errorCode as TeamAgentRecentItem['error_code'],
    created_at: r.createdAt.toISOString(),
  }));

  return {
    triaged: resCounts?.triaged ?? 0,
    failed: resCounts?.failed ?? 0,
    adopted: decCounts?.adopted ?? 0,
    changed: decCounts?.changed ?? 0,
    auto_applied: decCounts?.autoApplied ?? 0,
    asked: askCounts?.asked ?? 0,
    answered: askCounts?.answered ?? 0,
    rules_pending: ruleCounts?.pending ?? 0,
    rules_active: ruleCounts?.active ?? 0,
    recent,
  };
}
