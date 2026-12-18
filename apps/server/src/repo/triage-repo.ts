// 分诊回合的数据访问层（docs/06 §16.18.1、§16.18.2、§16.18.5、§16.18.10）：
// - triage_results 排队 / 并发合入（同一张单同时只跑一个 queued / running）与 outbox(ai_triage)；
// - 相似单检索（pg_bigm 相似度 >= 0.3、近 180 天、重开单必带旧单）；
// - 项目概览、系统算出的负责人候选（原单身份 → 相似单修复人 → 项目负责人，最多 5 人）；
// - 团队同事分诊会话（owner_user_id 为空，不进任何人的话题列表）、每小时计数与连续失败计数。
import {
  grants,
  readTeamAgentSettings,
  type DeliveryCard,
  type TeamAgentSettings,
  type TriageFieldKey,
  type TriageTrigger,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { ActorCtx, Orm, Tx } from '../db/client.ts';
import {
  aiDurableSessions,
  aiSessions,
  identities,
  identityIssues,
  projects,
  repoTargets,
  repos,
  roleBindings,
  roles,
  rounds,
  ticketAssignees,
  tickets,
  triageDecisions,
  triageResults,
  triageRules,
  triggers,
  users,
  workItems,
  workspaceMembers,
} from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { enqueueOutbox, enqueueWork } from '../orchestrator/queue.ts';
import { ApiFailure } from '../service/errors.ts';
import { permissionsOf } from '../service/iam-service.ts';
import { canSeeProject } from '../service/ticket-owner.ts';
import { ensureTeamAgentRow, serverTeamAgentDefaults } from './team-agent-repo.ts';

export const AI_TRIAGE_TOPIC = 'ai_triage';
export const AI_TRIAGE_WORK = 'ai_triage';
export const TRIAGE_WATCH_WORK = 'triage_watch';
export const TRIAGE_WAIT_TIMEOUT_WORK = 'triage_wait_timeout';

type AnyTx = Tx | Orm;

/** 读取本空间团队同事行与解析后的设置 */
export async function loadTeamAgentSettings(
  tx: AnyTx,
  ws: string,
): Promise<{
  profile: Awaited<ReturnType<typeof ensureTeamAgentRow>>;
  settings: TeamAgentSettings;
}> {
  const profile = await ensureTeamAgentRow(tx as Tx, ws);
  return {
    profile,
    settings: readTeamAgentSettings(profile.settings, serverTeamAgentDefaults()),
  };
}

/**
 * 为工单排一次分诊（06 §16.18.1）：同一张单同时只允许一个 queued / running（triage_results_active_key）。
 * - 团队同事关闭或工单已结束 → 不建分诊，返回 null；
 * - 已有 queued → 原地更新 trigger / requested_by / note，不另建；
 * - 已有 running → 手动重新分诊报 409 triage.already_running，并发自动触发则复用当前行不报错。
 */
export async function enqueueTriageTx(
  tx: Tx,
  ctx: ActorCtx,
  ticket: { id: string; status: string },
  trigger: TriageTrigger,
  opts: { requestedBy?: string | null; note?: string | null; rejectIfRunning?: boolean } = {},
): Promise<{
  row: typeof triageResults.$inferSelect;
  merged: boolean;
  settings: TeamAgentSettings;
} | null> {
  const { settings } = await loadTeamAgentSettings(tx, ctx.workspaceId);
  if (!settings.enabled || ticket.status === 'done') return null;

  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:triage'), hashtext(${ticket.id}))`,
  );

  const [active] = await tx
    .select()
    .from(triageResults)
    .where(
      and(
        eq(triageResults.ticketId, ticket.id),
        inArray(triageResults.status, ['queued', 'running']),
        isNull(triageResults.deletedAt),
      ),
    )
    .limit(1);

  if (active) {
    if (active.status === 'running') {
      if (opts.rejectIfRunning) throw new ApiFailure(409, 'triage.already_running');
      return { row: active, merged: true, settings };
    }
    const patch: Partial<typeof triageResults.$inferInsert> = { trigger };
    if (opts.requestedBy !== undefined) patch.requestedBy = opts.requestedBy;
    if (opts.note !== undefined) patch.note = opts.note;
    const updated = await updateRow(tx, ctx, triageResults, active.id, patch);
    return { row: updated, merged: true, settings };
  }

  const [last] = await tx
    .select({ maxRun: sql<number>`coalesce(max(${triageResults.runNo}), 0)::int` })
    .from(triageResults)
    .where(eq(triageResults.ticketId, ticket.id));

  const row = await insertRow(tx, ctx, triageResults, {
    ticketId: ticket.id,
    runNo: (last?.maxRun ?? 0) + 1,
    trigger,
    requestedBy: opts.requestedBy ?? null,
    note: opts.note ?? null,
    status: 'queued',
  });

  const payload = { triage_result_id: row.id, ticket_id: ticket.id };
  await enqueueOutbox(tx, ctx, AI_TRIAGE_TOPIC, payload, `ai_triage:${row.id}`);
  await enqueueWork(tx, ctx, {
    kind: AI_TRIAGE_WORK,
    singletonKey: `ai_triage:${row.id}`,
    payload,
  });

  return { row, merged: false, settings };
}

/** 排上 / 调整「开修前等分诊」到点放行的定时器（06 §16.18.9） */
export async function queueTriageWaitTimeoutTx(
  tx: Tx,
  ctx: ActorCtx,
  ticketId: string,
  runAfter: Date,
): Promise<void> {
  const key = `triage_wait:${ticketId}`;
  const moved = await tx
    .update(workItems)
    .set({ runAfter, updatedAt: sql`now()` })
    .where(and(eq(workItems.singletonKey, key), eq(workItems.status, 'queued')))
    .returning({ id: workItems.id });
  if (moved.length) return;
  await enqueueWork(tx, ctx, {
    kind: TRIAGE_WAIT_TIMEOUT_WORK,
    singletonKey: key,
    payload: { ticket_id: ticketId },
    runAfter,
  });
}

/** 团队同事为单张工单维护的分诊会话（owner_user_id 为空，不进任何人的话题列表；06 §16.18.5） */
export async function ensureTriageSessionRepo(
  tx: Tx,
  ws: string,
  teamProfileId: string,
  ticketId: string,
): Promise<typeof aiSessions.$inferSelect> {
  const find = () =>
    tx
      .select()
      .from(aiSessions)
      .where(
        and(
          eq(aiSessions.agentProfileId, teamProfileId),
          eq(aiSessions.workItemId, ticketId),
          eq(aiSessions.kind, 'triage'),
          isNull(aiSessions.deletedAt),
        ),
      )
      .limit(1);

  const [existing] = await find();
  if (existing) return existing;

  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:triage_sess'), hashtext(${ticketId}))`,
  );
  const [again] = await find();
  if (again) return again;

  const [durable] = await tx
    .insert(aiDurableSessions)
    .values({ workspaceId: ws, ownerUserId: null })
    .returning({ id: aiDurableSessions.id });
  const [session] = await tx
    .insert(aiSessions)
    .values({
      workspaceId: ws,
      durableSessionId: durable!.id,
      ownerUserId: null,
      agentProfileId: teamProfileId,
      kind: 'triage',
      workItemId: ticketId,
    })
    .returning();
  return session!;
}

/** 最近 60 分钟内本空间开始的分诊次数与最早开始时间（每小时上限与排队预估；06 §16.18.10） */
export async function hourlyTriageUsage(tx: AnyTx): Promise<{
  startedLastHour: number;
  earliestStartedAt: Date | null;
}> {
  const [row] = await tx
    .select({
      n: sql<number>`count(*)::int`,
      earliest: sql<Date | string | null>`min(${triageResults.startedAt})`,
    })
    .from(triageResults)
    .where(
      and(
        isNotNull(triageResults.startedAt),
        sql`${triageResults.startedAt} >= now() - interval '60 minutes'`,
        isNull(triageResults.deletedAt),
      ),
    );
  return {
    startedLastHour: row?.n ?? 0,
    earliestStartedAt: row?.earliest ? new Date(row.earliest) : null,
  };
}

/** 排队中的分诊在全空间里的位置（从 1 起） */
export async function queuedTriagePosition(tx: AnyTx, queuedAt: Date, id: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(triageResults)
    .where(
      and(
        eq(triageResults.status, 'queued'),
        isNull(triageResults.deletedAt),
        sql`(${triageResults.queuedAt}, ${triageResults.id}) <= (${queuedAt.toISOString()}::timestamptz, ${id}::uuid)`,
      ),
    );
  return Math.max(1, row?.n ?? 1);
}

/** 最近 N 次已结束的分诊结果（用于判定连续失败通知；06 §16.18.10） */
export async function recentFinishedTriages(tx: AnyTx, limit: number) {
  return tx
    .select({
      id: triageResults.id,
      status: triageResults.status,
      errorCode: triageResults.errorCode,
      finishedAt: triageResults.finishedAt,
    })
    .from(triageResults)
    .where(and(inArray(triageResults.status, ['done', 'failed']), isNull(triageResults.deletedAt)))
    .orderBy(desc(triageResults.finishedAt), desc(triageResults.createdAt))
    .limit(limit);
}

/** 这张单在历史分诊里已被人处理过（采纳 / 改 / 撤销）的字段键（再分诊不动它们） */
export async function selectLockedFieldKeys(
  tx: AnyTx,
  ticketId: string,
): Promise<Set<TriageFieldKey>> {
  const rows = await tx
    .selectDistinct({ key: triageDecisions.key })
    .from(triageDecisions)
    .where(
      and(
        eq(triageDecisions.ticketId, ticketId),
        inArray(triageDecisions.action, ['adopted', 'changed', 'undone']),
        isNull(triageDecisions.deletedAt),
      ),
    );
  return new Set(rows.map((r) => r.key as TriageFieldKey));
}

/** 生效中的分诊规则（带进分诊回合输入与 submit_triage 校验） */
export async function selectActiveTriageRules(tx: AnyTx) {
  return tx
    .select({ id: triageRules.id, text: triageRules.text })
    .from(triageRules)
    .where(and(eq(triageRules.status, 'active'), isNull(triageRules.deletedAt)))
    .orderBy(asc(triageRules.createdAt));
}

/** 相似单检索（06 §16.18.1、§16.18.5）：pg_bigm 相似度 >= 0.3、近 180 天、同空间全部项目；重开单必列旧单 */
export interface SimilarTicketRow {
  ticket_id: string;
  ticket_no: string;
  ref: string;
  title: string;
  project_id: string;
  project_name: string;
  status: string;
  assignees: { user_id: string; name: string }[];
  changed_files: string[];
  similarity: number;
}

export async function findSimilarTicketsRepo(
  tx: AnyTx,
  current: {
    id: string;
    title: string;
    body: string;
    reopenSeq: number;
    connectorId: string | null;
    externalId: string | null;
  },
  queryOverride?: string,
  limit = 5,
): Promise<SimilarTicketRow[]> {
  const cap = Math.max(1, Math.min(5, limit));
  const q = (queryOverride?.trim() || `${current.title} ${current.body.slice(0, 500)}`).slice(
    0,
    600,
  );
  const picked: {
    id: string;
    seqNo: number | null;
    externalKey: string | null;
    title: string;
    projectId: string;
    projectName: string;
    status: string;
    similarity: number;
  }[] = [];
  const seen = new Set<string>([current.id]);

  // 同一原单重开（reopen_seq > 0）时一定列出以前那几张（06 §16.18.1）
  if (current.reopenSeq > 0 && current.connectorId && current.externalId) {
    const earlier = await tx
      .select({
        id: tickets.id,
        seqNo: tickets.seqNo,
        externalKey: tickets.externalKey,
        title: tickets.title,
        projectId: tickets.projectId,
        projectName: projects.name,
        status: tickets.status,
      })
      .from(tickets)
      .innerJoin(projects, eq(projects.id, tickets.projectId))
      .where(
        and(
          ne(tickets.id, current.id),
          eq(tickets.connectorId, current.connectorId),
          eq(tickets.externalId, current.externalId),
          isNull(tickets.deletedAt),
          isNull(projects.deletedAt),
        ),
      )
      .orderBy(desc(tickets.reopenSeq), desc(tickets.createdAt))
      .limit(cap);
    for (const r of earlier) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      picked.push({ ...r, similarity: 1 });
    }
  }

  if (picked.length < cap && q.trim()) {
    const simExpr = sql<number>`greatest(
      bigm_similarity(coalesce(${tickets.title}, ''), ${q}),
      bigm_similarity(coalesce(${tickets.title}, '') || ' ' || left(coalesce(${tickets.body}, ''), 500), ${q})
    )`;
    const matches = await tx
      .select({
        id: tickets.id,
        seqNo: tickets.seqNo,
        externalKey: tickets.externalKey,
        title: tickets.title,
        projectId: tickets.projectId,
        projectName: projects.name,
        status: tickets.status,
        similarity: simExpr,
      })
      .from(tickets)
      .innerJoin(projects, eq(projects.id, tickets.projectId))
      .where(
        and(
          ne(tickets.id, current.id),
          isNull(tickets.deletedAt),
          isNull(projects.deletedAt),
          sql`${tickets.createdAt} >= now() - interval '180 days'`,
          sql`${simExpr} >= 0.3`,
        ),
      )
      .orderBy(desc(simExpr), desc(tickets.createdAt))
      .limit(cap);
    for (const r of matches) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      picked.push({ ...r, similarity: Math.round(Number(r.similarity) * 100) / 100 });
      if (picked.length >= cap) break;
    }
  }

  if (!picked.length) return [];
  const ids = picked.map((p) => p.id);

  const assigneeRows = await tx
    .select({
      ticketId: ticketAssignees.ticketId,
      userId: ticketAssignees.userId,
      name: users.displayName,
    })
    .from(ticketAssignees)
    .innerJoin(users, eq(users.id, ticketAssignees.userId))
    .where(and(inArray(ticketAssignees.ticketId, ids), isNull(ticketAssignees.deletedAt)))
    .orderBy(asc(ticketAssignees.createdAt));

  const roundRows = await tx
    .select({
      ticketId: rounds.ticketId,
      roundNo: rounds.roundNo,
      deliveryPayload: rounds.deliveryPayload,
    })
    .from(rounds)
    .where(
      and(
        inArray(rounds.ticketId, ids),
        isNotNull(rounds.deliveryPayload),
        isNull(rounds.deletedAt),
      ),
    )
    .orderBy(desc(rounds.roundNo));

  const filesByTicket = new Map<string, string[]>();
  for (const r of roundRows) {
    if (filesByTicket.has(r.ticketId)) continue;
    const card = r.deliveryPayload as DeliveryCard | null;
    if (!card?.repos?.length) continue;
    const files = card.repos
      .flatMap((repo) => repo.files.map((f) => `${repo.repo}/${f}`))
      .slice(0, 20);
    if (files.length) filesByTicket.set(r.ticketId, files);
  }

  return picked.map((p) => {
    const no = p.externalKey ?? (p.seqNo !== null ? `M-${p.seqNo}` : p.id.slice(0, 8));
    const mRef = p.seqNo !== null ? `ticket:M-${p.seqNo}` : `ticket:${no}`;
    return {
      ticket_id: p.id,
      ticket_no: no,
      ref: mRef,
      title: p.title,
      project_id: p.projectId,
      project_name: p.projectName,
      status: p.status,
      assignees: assigneeRows
        .filter((a) => a.ticketId === p.id)
        .map((a) => ({ user_id: a.userId, name: a.name })),
      changed_files: filesByTicket.get(p.id) ?? [],
      similarity: p.similarity,
    };
  });
}

/** 本空间所有未归档项目及其仓库和收单条件（list_projects_brief 工具用） */
export async function listProjectsBriefRepo(tx: AnyTx) {
  const projs = await tx
    .select({ id: projects.id, name: projects.name, slug: projects.slug })
    .from(projects)
    .where(and(eq(projects.status, 'active'), isNull(projects.deletedAt)))
    .orderBy(asc(projects.createdAt));
  if (!projs.length) return [];
  const pIds = projs.map((p) => p.id);
  const repoRows = await tx
    .select({ projectId: repoTargets.projectId, path: repos.path })
    .from(repoTargets)
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .where(
      and(
        inArray(repoTargets.projectId, pIds),
        isNull(repoTargets.deletedAt),
        isNull(repos.deletedAt),
      ),
    );
  const triggerRows = await tx
    .select({ projectId: triggers.projectId, condition: triggers.condition })
    .from(triggers)
    .where(and(inArray(triggers.projectId, pIds), isNull(triggers.deletedAt)));

  return projs.map((p) => ({
    project_id: p.id,
    name: p.name,
    slug: p.slug,
    repos: [...new Set(repoRows.filter((r) => r.projectId === p.id).map((r) => r.path))],
    intake_conditions: triggerRows.filter((t) => t.projectId === p.id).map((t) => t.condition),
  }));
}

export type AssigneeCandidateReason = 'source_identity' | 'similar_ticket' | 'project_lead';

export interface AssigneeCandidate {
  user_id: string;
  name: string;
  reason_code: AssigneeCandidateReason;
  open_tickets: number;
}

/**
 * 系统计算负责人候选（06 §16.18.5、§16.18.15 第 5 条）：
 * ① 原单负责人对上的身份；② 修过相似单的项目成员；③ 项目负责人（按项目级权限 core:tickets:assign / 兜底人）。
 * 只取本空间在职且对目标项目可见的真实成员，最多 5 人，附带手上未结束单数。
 */
export async function suggestAssigneesRepo(
  tx: Tx,
  ws: string,
  ticket: { id: string; projectId: string; connectorId: string | null },
  targetProjectId: string,
  similarTicketIds: readonly string[],
): Promise<{ project_id: string; already_assigned: boolean; candidates: AssigneeCandidate[] }> {
  const existingAssignees = await tx
    .select({ userId: ticketAssignees.userId })
    .from(ticketAssignees)
    .where(and(eq(ticketAssignees.ticketId, ticket.id), isNull(ticketAssignees.deletedAt)))
    .limit(1);

  const [proj] = await tx
    .select({
      id: projects.id,
      noOwnerPolicy: projects.noOwnerPolicy,
      fallbackOwnerUserId: projects.fallbackOwnerUserId,
    })
    .from(projects)
    .where(
      and(
        eq(projects.id, targetProjectId),
        eq(projects.status, 'active'),
        isNull(projects.deletedAt),
      ),
    )
    .limit(1);
  if (!proj) {
    return {
      project_id: targetProjectId,
      already_assigned: existingAssignees.length > 0,
      candidates: [],
    };
  }

  // 本空间所有在职人类成员
  const activeMembers = await tx
    .select({ userId: workspaceMembers.userId, name: users.displayName })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, ws),
        eq(workspaceMembers.status, 'active'),
        eq(workspaceMembers.accountType, 'human'),
        isNull(workspaceMembers.deletedAt),
      ),
    );
  const memberName = new Map(activeMembers.map((m) => [m.userId, m.name]));

  const visibleCache = new Map<string, boolean>();
  const isEligible = async (userId: string): Promise<boolean> => {
    if (!memberName.has(userId)) return false;
    const cached = visibleCache.get(userId);
    if (cached !== undefined) return cached;
    const ok = await canSeeProject(tx, userId, targetProjectId);
    visibleCache.set(userId, ok);
    return ok;
  };

  const ordered: { userId: string; reason: AssigneeCandidateReason }[] = [];
  const added = new Set<string>();
  const push = async (userId: string, reason: AssigneeCandidateReason) => {
    if (ordered.length >= 5 || added.has(userId)) return;
    if (!(await isEligible(userId))) return;
    added.add(userId);
    ordered.push({ userId, reason });
  };

  // ① 原单负责人对上的身份
  if (ticket.connectorId) {
    const issueRows = await tx
      .select({ externalId: identityIssues.externalId })
      .from(identityIssues)
      .where(
        and(
          eq(identityIssues.ticketId, ticket.id),
          eq(identityIssues.connectorId, ticket.connectorId),
          isNotNull(identityIssues.externalId),
          isNull(identityIssues.deletedAt),
        ),
      );
    const extIds = issueRows
      .map((r) => r.externalId)
      .filter((x): x is string => typeof x === 'string' && x.length > 0);
    if (extIds.length) {
      const bound = await tx
        .select({ userId: identities.userId })
        .from(identities)
        .where(
          and(
            eq(identities.connectorId, ticket.connectorId),
            inArray(identities.externalId, extIds),
          ),
        );
      for (const b of bound) await push(b.userId, 'source_identity');
    }
  }

  // ② 修过相似单的项目成员
  const validSimIds = similarTicketIds.filter((x) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x),
  );
  if (ordered.length < 5 && validSimIds.length) {
    const simFixers = await tx
      .select({
        userId: ticketAssignees.userId,
        n: sql<number>`count(*)::int`,
        lastAt: sql<Date | string>`max(${ticketAssignees.createdAt})`,
      })
      .from(ticketAssignees)
      .innerJoin(tickets, eq(tickets.id, ticketAssignees.ticketId))
      .where(
        and(
          inArray(ticketAssignees.ticketId, validSimIds),
          isNull(ticketAssignees.deletedAt),
          isNull(tickets.deletedAt),
        ),
      )
      .groupBy(ticketAssignees.userId)
      .orderBy(desc(sql`count(*)`), desc(sql`max(${ticketAssignees.createdAt})`));
    for (const f of simFixers) await push(f.userId, 'similar_ticket');
  }

  // ③ 项目负责人（项目兜底人 → 项目级角色绑定持 core:tickets:assign → 空间级持 core:tickets:assign 且可见该项目）
  if (ordered.length < 5 && proj.fallbackOwnerUserId) {
    await push(proj.fallbackOwnerUserId, 'project_lead');
  }
  if (ordered.length < 5) {
    const projBound = await tx
      .selectDistinct({ userId: roleBindings.userId })
      .from(roleBindings)
      .leftJoin(roles, and(eq(roles.id, roleBindings.roleId), isNull(roles.deletedAt)))
      .where(
        and(
          eq(roleBindings.scopeType, 'project'),
          eq(roleBindings.scopeId, targetProjectId),
          eq(roleBindings.effect, 'allow'),
          isNull(roleBindings.deletedAt),
          sql`(${roleBindings.expiresAt} is null or ${roleBindings.expiresAt} > now())`,
        ),
      );
    for (const b of projBound) {
      if (ordered.length >= 5) break;
      if (grants(await permissionsOf(tx, b.userId, targetProjectId), 'core:tickets:assign')) {
        await push(b.userId, 'project_lead');
      }
    }
  }
  if (ordered.length < 5) {
    for (const m of activeMembers) {
      if (ordered.length >= 5) break;
      if (added.has(m.userId)) continue;
      if (grants(await permissionsOf(tx, m.userId, targetProjectId), 'core:tickets:assign')) {
        await push(m.userId, 'project_lead');
      }
    }
  }

  if (!ordered.length) {
    return {
      project_id: targetProjectId,
      already_assigned: existingAssignees.length > 0,
      candidates: [],
    };
  }

  // 统计每位候选人手上没结束的单数
  const candidateIds = ordered.map((x) => x.userId);
  const openRows = await tx
    .select({
      userId: ticketAssignees.userId,
      n: sql<number>`count(distinct ${tickets.id})::int`,
    })
    .from(ticketAssignees)
    .innerJoin(tickets, eq(tickets.id, ticketAssignees.ticketId))
    .where(
      and(
        inArray(ticketAssignees.userId, candidateIds),
        ne(tickets.status, 'done'),
        isNull(ticketAssignees.deletedAt),
        isNull(tickets.deletedAt),
      ),
    )
    .groupBy(ticketAssignees.userId);
  const openCount = new Map(openRows.map((r) => [r.userId, r.n]));

  return {
    project_id: targetProjectId,
    already_assigned: existingAssignees.length > 0,
    candidates: ordered.map((x) => ({
      user_id: x.userId,
      name: memberName.get(x.userId) ?? '',
      reason_code: x.reason,
      open_tickets: openCount.get(x.userId) ?? 0,
    })),
  };
}
