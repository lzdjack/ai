// 团队同事设置与统计（docs/06 §16.18.3、§16.18.4）：
// - GET/PATCH /team-agent：读写过 TeamAgentSettings，缺字段补默认值，越界值拒收，修改记操作记录；
// - GET /team-agent/stats：近 N 天分诊/采纳/改掉/追问回复/失败数和最近分诊。
import {
  grants,
  parseTeamAgentSettings,
  readTeamAgentSettings,
  type TeamAgentSettings,
  type TeamAgentStats,
  type TeamAgentView,
  type UpdateTeamAgentRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import { SNAPSHOT_READ, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import { aiAgentProfiles } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import {
  ensureTeamAgentRow,
  selectTriageStats,
  serverTeamAgentDefaults,
} from '../repo/team-agent-repo.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { releaseWaitingTriageRoundsForWorkspace } from './ticket-service.ts';

const PERM_MANAGE = 'core:team_agent:manage';
const PERM_TRIAGE = 'core:tickets:triage';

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
  return {
    id: row.id,
    rev: row.rev,
    can_manage: grants(perms, PERM_MANAGE),
    can_triage: grants(perms, PERM_TRIAGE),
    settings,
    updated_at: row.updatedAt.toISOString(),
  };
}

export function getTeamAgent(db: Db, userId: string, ws: string): Promise<TeamAgentView> {
  return inWorkspace(db, userId, ws, (tx, ctx) => buildTeamAgentView(tx, ctx, userId, ws));
}

/** 现在的设置；没改过的空间是默认的 */
export async function teamAgentNow(tx: Tx): Promise<TeamAgentSettings> {
  const [row] = await tx
    .select({ settings: aiAgentProfiles.settings })
    .from(aiAgentProfiles)
    .where(and(eq(aiAgentProfiles.kind, 'team'), isNull(aiAgentProfiles.deletedAt)));
  return readTeamAgentSettings(row?.settings, serverTeamAgentDefaults());
}

/** 只改给了的几项，改完是什么样；不在允许范围内的说出是哪几项 */
export function changedTeamAgent(
  now: TeamAgentSettings,
  req: UpdateTeamAgentRequest,
): TeamAgentSettings {
  const change = { ...req };
  delete change.rev;
  if (!Object.keys(change).length)
    throw new ApiFailure(400, 'team_agent.invalid_settings', {
      errors: ['settings: at least one field is required'],
    });
  const parsed = parseTeamAgentSettings(change, now);
  if (!parsed.ok)
    throw new ApiFailure(400, 'team_agent.invalid_settings', { errors: parsed.errors });
  return parsed.value;
}

export async function updateTeamAgent(
  tx: Tx,
  ctx: ActorCtx,
  req: UpdateTeamAgentRequest,
): Promise<void> {
  const row = await ensureTeamAgentRow(tx, ctx.workspaceId);
  const current = readTeamAgentSettings(row.settings, serverTeamAgentDefaults());
  const next = changedTeamAgent(current, req);
  const saved = await updateRow(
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
    { expectedRev: req.rev, merge: true },
  );
  // 关闭团队同事或调小等待时长时，立刻放行已到点的 waiting_triage 轮次，不让单子空等（06 §16.18.9）。
  // 照存进去的看：送来的里没动过的那几项，可能别人刚改过
  const now = readTeamAgentSettings(saved.settings, serverTeamAgentDefaults());
  if (!now.enabled || now.wait_before_fix_min === 0) {
    await releaseWaitingTriageRoundsForWorkspace(tx, ctx);
  } else if (now.wait_before_fix_min < current.wait_before_fix_min) {
    await releaseWaitingTriageRoundsForWorkspace(tx, ctx, now.wait_before_fix_min);
  }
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
