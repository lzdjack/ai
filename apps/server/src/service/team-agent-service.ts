// 团队同事设置与统计（docs/06 §16.18.3、§16.18.4）：
// - GET/PATCH /team-agent：读写过 TeamAgentSettings，缺字段补默认值，越界值拒收，修改记操作记录；
// - GET /team-agent/stats：近 N 天分诊/采纳/改掉/追问回复/失败数和最近分诊。
import {
  grants,
  parseTeamAgentSettings,
  readTeamAgentSettings,
  type TeamAgentStats,
  type TeamAgentView,
  type UpdateTeamAgentRequest,
} from '@cloudcraft/core-protocol';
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
import { resolveTriageSkill } from './skill-service.ts';
import { releaseWaitingTriageRoundsForWorkspace } from './ticket-service.ts';

const PERM_MANAGE = 'core:team_agent:manage';
const PERM_TRIAGE = 'core:tickets:triage';

async function need(tx: Tx, userId: string, permission: string) {
  if (!grants(await permissionsOf(tx, userId), permission))
    throw new ApiFailure(403, 'auth.forbidden', { permission });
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
