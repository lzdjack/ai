// 主动检查（docs/06 §16.2 D13，AC7d）：默认关，每人一条 kind = proactive 的定时，和别的定时共用到点、看结果、
// 连续没看自动暂停、主人离开就停。到点时代码先按本人权限查要关注的事（attention.ts，不调模型），同样的问题 24 小时
// 内不再报；有新发现才叫醒 AI，由它照官方出卡 Skill「主动检查」用 find_attention 看一遍、交一张卡进「动态」。
// 这里只管设置（开关、频率、查哪几项、超时判定）落到那条定时上，和「立即检查一次」。
import {
  AI_PROACTIVE_CHECKS,
  AI_PROACTIVE_DEFAULT_CHECKS,
  AI_PROACTIVE_STALE_HOURS,
  type AiProactiveCheck,
  type AiProactiveConfig,
  type AiProactiveInterval,
  type AiProactiveLastSummary,
  type AiProactivePauseReason,
  type AiRoutineRule,
  type RunAiProactiveResponse,
  type UpdateAiProactiveConfigRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { aiFeedItems, aiProactiveConfigs, scheduleFires, schedules } from '../db/schema/index.ts';
import type { Who } from './ai-colleague-service.ts';
import { changedFeed } from './ai-feed-service.ts';
import {
  addSchedule,
  cardSkill,
  nextRun,
  queueFire,
  startRun,
  type RoutineSettings,
} from './ai-routine-service.ts';
import { attentionOf, canOpsHealth } from './attention.ts';
import type { AttentionSettings } from './attention-settings.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { prefsOf } from './notify-service.ts';
import { PROACTIVE_CHECK } from './skill-service.ts';

/** 到点时代码查到的新发现：AI 这次照它们查、出卡；指纹记在这一次上，24 小时内同样的不再报 */
export interface ProactivePlan {
  checks: AiProactiveCheck[];
  staleHours: number;
  digests: string[];
  /** 这次一共查到几项（含 24 小时内报过的） */
  found: number;
}

const MANUAL_COOLDOWN_MS = 60_000;
const DEDUPE_HOURS = 24;
const VALID_STALE_HOURS = new Set<number>(AI_PROACTIVE_STALE_HOURS);
/** 主动检查那条定时每次给 AI 的话（系统写的，不给人改；做法在 Skill 里） */
const PROMPT =
  'Proactive check: the system found something new that needs this person. Look it up and hand in one card.';

type Schedule = typeof schedules.$inferSelect;
type Config = typeof aiProactiveConfigs.$inferSelect;
interface Mine {
  s: Schedule;
  c: Config;
}

function sanitizeChecks(raw: readonly string[], allowOps: boolean): AiProactiveCheck[] {
  const valid = new Set<string>(AI_PROACTIVE_CHECKS);
  return [
    ...new Set(
      raw.filter((c): c is AiProactiveCheck => valid.has(c) && (c !== 'ops_health' || allowOps)),
    ),
  ];
}

/** 多久查一次 ↔ 定时规则：每 N 小时从零点起整点对齐，每天一次按本人时区 */
const ruleOf = (
  interval: AiProactiveInterval,
  dailyTime: string,
  timezone: string,
): AiRoutineRule =>
  interval === 'daily'
    ? { kind: 'daily', time: dailyTime, timezone }
    : { kind: 'hourly', every_hours: Number(interval.slice(0, -1)), time: '00:00', timezone };
const intervalOf = (r: AiRoutineRule): AiProactiveInterval =>
  r.kind === 'daily' ? 'daily' : (`${r.every_hours ?? 2}h` as AiProactiveInterval);

async function findMine(tx: Tx, who: Who, lock = false): Promise<Mine | null> {
  const q = tx
    .select({ s: schedules, c: aiProactiveConfigs })
    .from(aiProactiveConfigs)
    .innerJoin(schedules, eq(schedules.id, aiProactiveConfigs.scheduleId))
    .where(
      and(
        eq(aiProactiveConfigs.userId, who.userId),
        isNull(aiProactiveConfigs.deletedAt),
        isNull(schedules.deletedAt),
      ),
    );
  const [row] = lock ? await q.for('update') : await q;
  return row ?? null;
}

/** 第一次保存设置或手动检查时建：关着的定时（引用官方 Skill 的最新版）加一行设置 */
async function ensureMine(tx: Tx, ctx: ActorCtx, who: Who): Promise<Mine> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:proactive'), hashtext(${who.userId}))`,
  );
  const found = await findMine(tx, who, true);
  if (found) return found;
  const [{ timezone }, skill] = await Promise.all([
    prefsOf(tx, who.userId),
    cardSkill(tx, ctx, PROACTIVE_CHECK),
  ]);
  const s = await addSchedule(tx, who, {
    kind: 'proactive',
    title: tr('aic.proactive.title'),
    prompt: PROMPT,
    rule: ruleOf('2h', '10:00', timezone),
    tools: ['find_attention'],
    deliver: 'routine',
    ...(skill.skill ? { skill: skill.skill } : {}),
    nextAt: null,
    status: 'paused',
    pauseReason: 'by_user',
  });
  const [c] = await tx
    .insert(aiProactiveConfigs)
    .values({
      workspaceId: who.workspaceId,
      userId: who.userId,
      scheduleId: s.id,
      checks: [...AI_PROACTIVE_DEFAULT_CHECKS],
    })
    .returning();
  return { s, c: c! };
}

function toDto(
  m: Mine | null,
  canOps: boolean,
  dnd: AiProactiveConfig['dnd'],
  settings: RoutineSettings,
): AiProactiveConfig {
  const rule = m?.s.rule as AiRoutineRule | undefined;
  return {
    enabled: m?.s.status === 'active',
    checks: sanitizeChecks(m?.c.checks ?? AI_PROACTIVE_DEFAULT_CHECKS, canOps),
    can_ops_health: canOps,
    interval_kind: rule ? intervalOf(rule) : '2h',
    daily_time: rule?.kind === 'daily' && rule.time ? rule.time : '10:00',
    stale_hours: m?.c.staleHours ?? 24,
    // 本人关掉的不算暂停
    pause_reason:
      m?.s.status === 'paused' && m.s.pauseReason !== 'by_user'
        ? (m.s.pauseReason as AiProactivePauseReason | null)
        : null,
    unseen_count: m?.s.unseenRuns ?? 0,
    unseen_pause_limit: settings.unseenPause,
    stuck_idle_hours: settings.attention.idleHours,
    next_check_at: m?.s.nextAt?.toISOString() ?? null,
    last_checked_at: m?.c.lastCheckedAt?.toISOString() ?? null,
    last_summary: (m?.c.lastSummary as AiProactiveLastSummary | null | undefined) ?? null,
    dnd,
  };
}

async function dtoOf(tx: Tx, who: Who, m: Mine | null, settings: RoutineSettings) {
  const [canOps, prefs] = await Promise.all([
    canOpsHealth(tx, who.userId),
    prefsOf(tx, who.userId),
  ]);
  const dnd = {
    enabled: prefs.dndEnabled,
    start: prefs.dndStart,
    end: prefs.dndEnd,
    timezone: prefs.timezone,
  };
  return toDto(m, canOps, dnd, settings);
}

export async function readProactiveConfigTx(
  tx: Tx,
  who: Who,
  settings: RoutineSettings,
): Promise<AiProactiveConfig> {
  return dtoOf(tx, who, await findMine(tx, who), settings);
}

export async function readProactiveConfig(
  db: Db,
  who: Who,
  settings: RoutineSettings,
): Promise<AiProactiveConfig> {
  return inWorkspace(db, who.userId, who.workspaceId, (tx) =>
    readProactiveConfigTx(tx, who, settings),
  );
}

export async function updateProactiveConfig(
  db: Db,
  who: Who,
  patch: UpdateAiProactiveConfigRequest,
  settings: RoutineSettings,
): Promise<AiProactiveConfig> {
  if (patch.stale_hours !== undefined && !VALID_STALE_HOURS.has(patch.stale_hours))
    throw new ApiFailure(400, 'ai.proactive.invalid_stale_hours');
  return inWorkspace(db, who.userId, who.workspaceId, async (tx, ctx) => {
    const m = await ensureMine(tx, ctx, who);
    const [canOps, { timezone }, skill] = await Promise.all([
      canOpsHealth(tx, who.userId),
      prefsOf(tx, who.userId),
      cardSkill(tx, ctx, PROACTIVE_CHECK),
    ]);
    const was = m.s.rule as AiRoutineRule;
    const rule = ruleOf(
      patch.interval_kind ?? intervalOf(was),
      patch.daily_time ?? (was.kind === 'daily' && was.time ? was.time : '10:00'),
      timezone,
    );
    const enabled = patch.enabled ?? m.s.status === 'active';
    const nextAt = enabled ? nextRun(rule, new Date()) : null;
    const [s] = await tx
      .update(schedules)
      .set({
        rule,
        status: enabled ? 'active' : 'paused',
        pauseReason: enabled
          ? null
          : patch.enabled === false
            ? 'by_user'
            : (m.s.pauseReason ?? 'by_user'),
        nextAt,
        // 打开时清零没看的次数；Skill 跟到最新版
        ...(enabled && m.s.status !== 'active' ? { unseenRuns: 0 } : {}),
        ...(skill.skill ? { skillId: skill.skill.id, skillVersion: skill.skill.version } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(schedules.id, m.s.id))
      .returning();
    const [c] = await tx
      .update(aiProactiveConfigs)
      .set({
        ...(patch.checks !== undefined ? { checks: sanitizeChecks(patch.checks, canOps) } : {}),
        ...(patch.stale_hours !== undefined ? { staleHours: patch.stale_hours } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(aiProactiveConfigs.id, m.c.id))
      .returning();
    if (nextAt) await queueFire(tx, ctx, s!.id, who.userId, nextAt);
    await changedFeed(tx, who, null);
    return dtoOf(tx, who, { s: s!, c: c! }, settings);
  });
}

/** 这个问题 24 小时内这条检查已经报过（这一次没失败），或者本人在「动态」里暂时忽略了 */
async function reported(tx: Tx, m: Mine, digest: string): Promise<boolean> {
  const [hit] = await tx
    .select({ id: scheduleFires.id })
    .from(scheduleFires)
    .where(
      and(
        eq(scheduleFires.scheduleId, m.s.id),
        sql`${digest} = any(${scheduleFires.findingDigests})`,
        sql`${scheduleFires.plannedAt} > now() - make_interval(hours => ${DEDUPE_HOURS})`,
        or(isNull(scheduleFires.outcome), eq(scheduleFires.outcome, 'done')),
      ),
    )
    .limit(1);
  if (hit) return true;
  const [dismissed] = await tx
    .select({ id: aiFeedItems.id })
    .from(aiFeedItems)
    .where(
      and(
        eq(aiFeedItems.scheduleId, m.s.id),
        sql`${digest} = any(${aiFeedItems.findingDigests})`,
        sql`${aiFeedItems.dismissedUntil} > now()`,
        isNull(aiFeedItems.deletedAt),
      ),
    )
    .limit(1);
  return !!dismissed;
}

/** 按本人权限查一遍（不调模型），记上次检查；digests 是这次的新发现 */
async function planOf(
  tx: Tx,
  who: Who,
  m: Mine,
  now: Date,
  settings: AttentionSettings,
): Promise<ProactivePlan> {
  const checks = sanitizeChecks(m.c.checks, await canOpsHealth(tx, who.userId));
  const found = await attentionOf(tx, who.userId, {
    checks,
    staleHours: m.c.staleHours,
    settings,
    now,
  });
  const fresh = [];
  for (const f of found) if (!(await reported(tx, m, f.digest))) fresh.push(f);
  const lastSummary: AiProactiveLastSummary = {
    ok: found.length === 0,
    findings: found.length,
    checked_at: now.toISOString(),
  };
  await tx
    .update(aiProactiveConfigs)
    .set({ lastCheckedAt: now, lastSummary, updatedAt: sql`now()` })
    .where(eq(aiProactiveConfigs.id, m.c.id));
  await changedFeed(tx, who, null);
  return {
    checks: fresh.map((f) => f.check),
    staleHours: m.c.staleHours,
    digests: fresh.map((f) => f.digest),
    found: found.length,
  };
}

/** 定时到点时调：在主人身份的事务里 */
export async function proactivePlan(
  tx: Tx,
  who: Who,
  scheduleId: string,
  settings: AttentionSettings,
): Promise<ProactivePlan | null> {
  const m = await findMine(tx, who);
  if (!m || m.s.id !== scheduleId) return null;
  const plan = await planOf(tx, who, m, new Date(), settings);
  return plan.digests.length ? plan : null;
}

/** 手动「立即检查一次」（60 秒冷却）：关着也能查；有新发现照样叫 AI 出卡 */
export async function runProactiveNow(
  db: Db,
  who: Who,
  settings: RoutineSettings,
): Promise<RunAiProactiveResponse> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx, ctx) => {
    const m = await ensureMine(tx, ctx, who);
    const now = new Date();
    const elapsed = m.c.manualCheckedAt ? now.getTime() - m.c.manualCheckedAt.getTime() : Infinity;
    if (elapsed < MANUAL_COOLDOWN_MS)
      throw new ApiFailure(429, 'ai.proactive.cooldown', {
        retry_after_sec: Math.max(1, Math.ceil((MANUAL_COOLDOWN_MS - elapsed) / 1000)),
      });
    await tx
      .update(aiProactiveConfigs)
      .set({ manualCheckedAt: now })
      .where(eq(aiProactiveConfigs.id, m.c.id));
    const plan = await planOf(tx, who, m, now, settings.attention);
    if (plan.digests.length) await startRun(tx, ctx, m.s, now, plan);
    return {
      checked_at: now.toISOString(),
      findings: plan.found,
      created: plan.digests.length,
      config: await readProactiveConfigTx(tx, who, settings),
    };
  });
}
