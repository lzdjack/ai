// 团队同事设置、统计与分诊规则（docs/06 §16.18.3、§16.18.4、§16.18.11）：
// - GET/PATCH /team-agent：读写过 TeamAgentSettings，缺字段补默认值，越界值拒收，修改记操作记录；
// - GET /team-agent/stats：近 N 天分诊/采纳/改掉/追问回复/失败数和最近分诊；
// - /team-agent/rules：增删改批，每人最多 5 条待批，空间最多 30 条生效，提规则通知管理员。
import {
  TRIAGE_RULE_ACTIVE_MAX,
  TRIAGE_RULE_PENDING_PER_USER_MAX,
  TRIAGE_RULE_TEXT_MAX,
  grants,
  parseTeamAgentSettings,
  readTeamAgentSettings,
  type CreateTriageRuleRequest,
  type RejectTriageRuleRequest,
  type TeamAgentStats,
  type TeamAgentView,
  type TriageRuleList,
  type TriageRuleRow,
  type TriageRuleStatus,
  type UpdateTeamAgentRequest,
  type UpdateTriageRuleRequest,
} from '@cloudcraft/core-protocol';
import { plain } from '@cloudcraft/ui-spec';
import { and, eq, isNull } from 'drizzle-orm';
import { SNAPSHOT_READ, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import { aiAgentProfiles, tickets, triageRules, users } from '../db/schema/index.ts';
import { insertRow, softDelete, updateRow } from '../db/write.ts';
import {
  countActiveRules,
  countPendingRulesByUser,
  ensureTeamAgentRow,
  lockTriageRules,
  selectTriageRules,
  selectTriageStats,
  serverTeamAgentDefaults,
  type RuleQueryRow,
} from '../repo/team-agent-repo.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, membersWith, permissionsOf } from './iam-service.ts';
import { notify } from './notify-service.ts';
import { resolveTriageSkill } from './skill-service.ts';
import { releaseWaitingTriageRoundsForWorkspace } from './ticket-service.ts';

const PERM_MANAGE = 'core:team_agent:manage';
const PERM_TRIAGE = 'core:tickets:triage';

async function need(tx: Tx, userId: string, permission: string) {
  if (!grants(await permissionsOf(tx, userId), permission))
    throw new ApiFailure(403, 'auth.forbidden', { permission });
}

function toRuleDto(r: RuleQueryRow): TriageRuleRow {
  // 来源工单不在查看者可见项目内时，LEFT JOIN tickets 为空，同时隐藏编号和 ID
  const visibleTicket = r.ticketId !== null;
  const ticketNo = visibleTicket
    ? (r.ticketExternalKey ?? (r.ticketSeqNo !== null ? `M-${r.ticketSeqNo}` : null))
    : null;
  return {
    id: r.rule.id,
    text: r.rule.text,
    status: r.rule.status as TriageRuleStatus,
    proposed_by: r.rule.proposedBy,
    proposed_by_name: r.proposerName,
    from_ticket_id: visibleTicket ? r.rule.fromTicketId : null,
    from_ticket_no: ticketNo,
    decided_by: r.rule.decidedBy,
    decided_by_name: r.deciderName,
    decided_at: r.rule.decidedAt?.toISOString() ?? null,
    reject_reason: r.rule.rejectReason,
    used_count: r.rule.usedCount,
    created_at: r.rule.createdAt.toISOString(),
    updated_at: r.rule.updatedAt.toISOString(),
    rev: r.rule.rev,
  };
}

async function ruleDtoById(tx: Tx, id: string): Promise<TriageRuleRow> {
  const [row] = await selectTriageRules(tx, { id });
  if (!row) throw new ApiFailure(404, 'triage.rule_not_found');
  return toRuleDto(row);
}

// ---------- 团队同事设置与统计 ----------

async function buildTeamAgentView(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ws: string,
): Promise<TeamAgentView> {
  const row = await ensureTeamAgentRow(tx, ws);
  const perms = await permissionsOf(tx, userId);
  const settings = readTeamAgentSettings(row.settings, serverTeamAgentDefaults());
  const resolved = await resolveTriageSkill(tx, ctx, settings.skill);
  return {
    id: row.id,
    rev: row.rev,
    can_manage: grants(perms, PERM_MANAGE),
    can_triage: grants(perms, PERM_TRIAGE),
    settings,
    resolved_skill: { id: resolved.id, name: resolved.name, version: resolved.version },
    updated_at: row.updatedAt.toISOString(),
  };
}

export function getTeamAgent(db: Db, userId: string, ws: string): Promise<TeamAgentView> {
  return inWorkspace(db, userId, ws, (tx, ctx) => buildTeamAgentView(tx, ctx, userId, ws));
}

export function updateTeamAgent(
  db: Db,
  userId: string,
  ws: string,
  req: UpdateTeamAgentRequest,
): Promise<TeamAgentView> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, PERM_MANAGE);
    const row = await ensureTeamAgentRow(tx, ws);
    const current = readTeamAgentSettings(row.settings, serverTeamAgentDefaults());
    const { rev, ...patch } = req;
    if (Object.keys(patch).length === 0)
      throw new ApiFailure(400, 'team_agent.invalid_settings', {
        errors: ['settings: at least one field is required'],
      });
    const parsed = parseTeamAgentSettings(patch, current);
    if (!parsed.ok)
      throw new ApiFailure(400, 'team_agent.invalid_settings', { errors: parsed.errors });
    const next = parsed.value;
    await updateRow(
      tx,
      ctx,
      aiAgentProfiles,
      row.id,
      {
        displayName: next.name ?? '',
        avatar: next.avatar,
        status: next.enabled ? 'active' : 'disabled',
        settings: next,
      },
      { expectedRev: rev },
    );
    // 关闭团队同事或调小等待时长时，立刻放行已到点的 waiting_triage 轮次，不让单子空等（06 §16.18.9）
    if (!next.enabled || next.wait_before_fix_min === 0) {
      await releaseWaitingTriageRoundsForWorkspace(tx, ctx);
    } else if (next.wait_before_fix_min < current.wait_before_fix_min) {
      await releaseWaitingTriageRoundsForWorkspace(tx, ctx, next.wait_before_fix_min);
    }
    return buildTeamAgentView(tx, ctx, userId, ws);
  });
}

export function getTeamAgentStats(
  db: Db,
  userId: string,
  ws: string,
  days = 7,
): Promise<TeamAgentStats> {
  return inWorkspace(
    db,
    userId,
    ws,
    async (tx) => ({
      days,
      ...(await selectTriageStats(tx, days)),
    }),
    SNAPSHOT_READ,
  );
}

// ---------- 分诊规则 ----------

export function listTriageRules(
  db: Db,
  userId: string,
  ws: string,
  status?: TriageRuleStatus,
): Promise<TriageRuleList> {
  return inWorkspace(
    db,
    userId,
    ws,
    async (tx) => {
      const perms = await permissionsOf(tx, userId);
      if (!grants(perms, PERM_TRIAGE) && !grants(perms, PERM_MANAGE))
        throw new ApiFailure(403, 'auth.forbidden', { permission: PERM_TRIAGE });
      const rows = await selectTriageRules(tx, { status });
      const [activeCount, myPendingCount] = await Promise.all([
        countActiveRules(tx),
        countPendingRulesByUser(tx, userId),
      ]);
      return {
        items: rows.map(toRuleDto),
        active_count: activeCount,
        active_limit: TRIAGE_RULE_ACTIVE_MAX,
        my_pending_count: myPendingCount,
        pending_limit: TRIAGE_RULE_PENDING_PER_USER_MAX,
        next_cursor: null,
        has_more: false,
      };
    },
    SNAPSHOT_READ,
  );
}

export function createTriageRule(
  db: Db,
  userId: string,
  ws: string,
  req: CreateTriageRuleRequest,
): Promise<TriageRuleRow> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, PERM_TRIAGE);
    const text = plain(req.text);
    if (!text || text.length > TRIAGE_RULE_TEXT_MAX)
      throw new ApiFailure(400, 'triage.rule_text_invalid');
    if (req.from_ticket_id) {
      const [t] = await tx
        .select({ id: tickets.id })
        .from(tickets)
        .where(and(eq(tickets.id, req.from_ticket_id), isNull(tickets.deletedAt)));
      if (!t) throw new ApiFailure(404, 'ticket.not_found');
    }
    await lockTriageRules(tx, ws);
    const pending = await countPendingRulesByUser(tx, userId);
    if (pending >= TRIAGE_RULE_PENDING_PER_USER_MAX)
      throw new ApiFailure(409, 'triage.rule_pending_limit', {
        max: String(TRIAGE_RULE_PENDING_PER_USER_MAX),
      });
    const row = await insertRow(tx, ctx, triageRules, {
      text,
      status: 'pending',
      proposedBy: userId,
      fromTicketId: req.from_ticket_id ?? null,
    });
    const [proposer] = await tx
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, userId));
    const admins = (await membersWith(tx, PERM_MANAGE)).filter((u) => u !== userId);
    for (const admin of admins) {
      await notify(tx, ctx, admin, {
        eventType: 'triage_rule_pending',
        dedupeKey: `triage_rule_pending:${row.id}`,
        refType: 'triage_rule',
        refId: row.id,
        title: tr('notify.triage_rule_pending.title', { name: proposer?.name ?? '' }),
        body: text,
      });
    }
    return ruleDtoById(tx, row.id);
  });
}

export function updateTriageRule(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: UpdateTriageRuleRequest,
): Promise<TriageRuleRow> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const [rule] = await tx
      .select()
      .from(triageRules)
      .where(and(eq(triageRules.id, id), isNull(triageRules.deletedAt)));
    if (!rule) throw new ApiFailure(404, 'triage.rule_not_found');
    const perms = await permissionsOf(tx, userId);
    const canManage = grants(perms, PERM_MANAGE);
    const canEditOwn =
      grants(perms, PERM_TRIAGE) && rule.status === 'pending' && rule.proposedBy === userId;
    if (!canManage && !canEditOwn)
      throw new ApiFailure(403, 'auth.forbidden', { permission: PERM_MANAGE });
    // 在用的规则改字等于换了一条没人批过的规则：先停用再重新提（06 §16.18.11「管理员批准才生效」）
    if (rule.status !== 'pending') throw new ApiFailure(409, 'triage.rule_not_editable');
    const text = plain(req.text);
    if (!text || text.length > TRIAGE_RULE_TEXT_MAX)
      throw new ApiFailure(400, 'triage.rule_text_invalid');
    await updateRow(tx, ctx, triageRules, id, { text }, { expectedRev: req.rev });
    return ruleDtoById(tx, id);
  });
}

export function deleteTriageRule(
  db: Db,
  userId: string,
  ws: string,
  id: string,
): Promise<{ ok: true }> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const [rule] = await tx
      .select()
      .from(triageRules)
      .where(and(eq(triageRules.id, id), isNull(triageRules.deletedAt)));
    if (!rule) throw new ApiFailure(404, 'triage.rule_not_found');
    const perms = await permissionsOf(tx, userId);
    const canManage = grants(perms, PERM_MANAGE);
    const canWithdrawOwn =
      grants(perms, PERM_TRIAGE) && rule.status === 'pending' && rule.proposedBy === userId;
    if (!canManage && !canWithdrawOwn)
      throw new ApiFailure(403, 'auth.forbidden', { permission: PERM_MANAGE });
    await softDelete(tx, ctx, triageRules, id);
    return { ok: true as const };
  });
}

export function approveTriageRule(
  db: Db,
  userId: string,
  ws: string,
  id: string,
): Promise<TriageRuleRow> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, PERM_MANAGE);
    await lockTriageRules(tx, ws);
    const [rule] = await tx
      .select()
      .from(triageRules)
      .where(and(eq(triageRules.id, id), isNull(triageRules.deletedAt)));
    if (!rule) throw new ApiFailure(404, 'triage.rule_not_found');
    if (rule.status !== 'pending') throw new ApiFailure(409, 'triage.rule_not_pending');
    const active = await countActiveRules(tx);
    if (active >= TRIAGE_RULE_ACTIVE_MAX)
      throw new ApiFailure(409, 'triage.rule_active_limit', {
        max: String(TRIAGE_RULE_ACTIVE_MAX),
      });
    await updateRow(tx, ctx, triageRules, id, {
      status: 'active',
      decidedBy: userId,
      decidedAt: new Date(),
      rejectReason: null,
    });
    return ruleDtoById(tx, id);
  });
}

export function rejectTriageRule(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: RejectTriageRuleRequest,
): Promise<TriageRuleRow> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, PERM_MANAGE);
    const [rule] = await tx
      .select()
      .from(triageRules)
      .where(and(eq(triageRules.id, id), isNull(triageRules.deletedAt)));
    if (!rule) throw new ApiFailure(404, 'triage.rule_not_found');
    if (rule.status !== 'pending') throw new ApiFailure(409, 'triage.rule_not_pending');
    const reason = req.reason ? plain(req.reason) || null : null;
    await updateRow(tx, ctx, triageRules, id, {
      status: 'rejected',
      decidedBy: userId,
      decidedAt: new Date(),
      rejectReason: reason,
    });
    return ruleDtoById(tx, id);
  });
}

export function disableTriageRule(
  db: Db,
  userId: string,
  ws: string,
  id: string,
): Promise<TriageRuleRow> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, PERM_MANAGE);
    const [rule] = await tx
      .select()
      .from(triageRules)
      .where(and(eq(triageRules.id, id), isNull(triageRules.deletedAt)));
    if (!rule) throw new ApiFailure(404, 'triage.rule_not_found');
    if (rule.status !== 'active') throw new ApiFailure(409, 'triage.rule_not_active');
    await updateRow(tx, ctx, triageRules, id, {
      status: 'disabled',
      decidedBy: userId,
      decidedAt: new Date(),
    });
    return ruleDtoById(tx, id);
  });
}
