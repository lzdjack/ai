// AI 同事的定时（docs/06 §16.2 D13，AC7a）：本人在对话里确认一张卡建定时，几点跑、每次做什么、能用哪几样工具都在
// 那时定下。到点由 cc-sys 往定时自己的会话（routine_run）写一条输入，开一个短的后台回合，以定时主人的身份跑，每次
// 先看主人还在不在这个空间；跑完通知本人（免打扰照样管），连续几次跑完没人打开看就自动暂停。
// 到点和看结果都是 work_items 里的定时器（§2.9）：一个定时排着一项「到点」，每跑一次排一项「看结果」。
// 结果卡（AC7b，§16.19）：定时可以引用一份做卡的 Skill（建的时候记下版本），回合里 AI 用交卡工具交一张卡，过了
// 通用校验记在这一次上；没交卡就记它最后那句。发到主对话的定时，主对话按时间插卡，不进主对话的模型上下文。
import type { EntryRecord } from '@cloudcraft/durable-session';
import type {
  AiRoutine,
  AiRoutineDelivery,
  AiRoutineDetail,
  AiRoutineList,
  AiRoutineOutcome,
  AiRoutinePauseReason,
  AiRoutineResult,
  AiRoutineResultList,
  AiRoutineRule,
  AiRoutineTool,
  AiScheduleKind,
  AiSessionView,
} from '@cloudcraft/core-protocol';
import type { UiSpec } from '@cloudcraft/ui-spec';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Lease, Orm, Tx } from '../db/client.ts';
import { readAs, withLeaseTx } from '../db/client.ts';
import {
  aiInbox,
  aiSessions,
  aiSessionViews,
  projects,
  scheduleFires,
  schedules,
  skills,
  skillVersions,
  userChanges,
  workItems,
  workspaceMembers,
} from '../db/schema/index.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { mostSimilar } from '../repo/relevance.ts';
import { postAiInbox } from '../ai/inbox.ts';
import { textOf } from '../ai/refs.ts';
import { newSession, type Who } from './ai-colleague-service.ts';
import { markRoutineFeedReadTx, recordRunFeedTx } from './ai-feed-service.ts';
import { proactivePlan, type ProactivePlan } from './ai-proactive-service.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { ensureBuiltinSkills } from './skill-service.ts';
import { notify, prefsOf } from './notify-service.ts';
import { ticketsNamed } from './assistant-tools.ts';
import { DEFAULT_ATTENTION_SETTINGS, type AttentionSettings } from './attention-settings.ts';

export const ROUTINE = 'routine';

export interface RoutineSettings {
  /** 连续这么多次跑完都没人打开看，自动暂停（D13「连续 N 次无人确认」） */
  unseenPause: number;
  /** 主动检查查什么算要关注（CC_AI_ATTENTION_*） */
  attention: AttentionSettings;
}
/** 和 CC_AI_ROUTINE_UNSEEN_PAUSE、CC_AI_ATTENTION_* 的默认值一样 */
export const DEFAULT_ROUTINE_SETTINGS: RoutineSettings = {
  unseenPause: 5,
  attention: DEFAULT_ATTENTION_SETTINGS,
};

/** 看结果多久看一次；跑了这么久还没结束就不等了，记成没跑成 */
const WATCH_MS = 10_000;
const WATCH_GIVE_UP_MS = 6 * 3_600_000;

type Payload = {
  schedule_id: string;
  owner: string;
  /** 有就是「看结果」：看这一次 */
  fire_id?: string;
};

// ---------- 时间：都按定时上记的时区 ----------

/** 那个时区里 `at` 是几号几点 */
function wall(tz: string, at: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { y: n('year'), m: n('month'), d: n('day'), h: n('hour'), mi: n('minute') };
}

/** 那个时区的某天几点几分是哪一刻；夏令时跳过的那一刻往后挪 */
function instant(tz: string, y: number, m: number, d: number, h: number, mi: number): Date {
  const want = Date.UTC(y, m - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 2; i++) {
    const w = wall(tz, new Date(t));
    t += want - Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi);
  }
  // 落在跳过的那一段里时上面会退到前一刻，补上差的
  const w = wall(tz, new Date(t));
  const short = want - Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi);
  return new Date(short > 0 ? t + short : t);
}

const hm = (time = '09:00') => time.split(':').map(Number) as [number, number];

/** `after` 之后下一次该跑的时刻；只一次且已经过了的没有 */
export function nextRun(rule: AiRoutineRule, after: Date): Date | null {
  if (rule.kind === 'once') {
    const at = rule.at ? new Date(rule.at) : null;
    return at && at > after ? at : null;
  }
  const tz = rule.timezone;
  const today = wall(tz, after);
  const [h, mi] = hm(rule.time);
  for (let off = 0; off <= 8; off++) {
    const day = new Date(Date.UTC(today.y, today.m - 1, today.d + off));
    const dow = day.getUTCDay();
    if (rule.kind === 'weekdays' && (dow === 0 || dow === 6)) continue;
    if (rule.kind === 'weekly' && dow !== (rule.weekday ?? 1)) continue;
    const slots =
      rule.kind === 'hourly'
        ? Array.from(
            { length: Math.ceil((24 * 60 - (h * 60 + mi)) / ((rule.every_hours ?? 1) * 60)) },
            (_, k) => h * 60 + mi + k * (rule.every_hours ?? 1) * 60,
          )
        : [h * 60 + mi];
    for (const s of slots) {
      const t = instant(
        tz,
        day.getUTCFullYear(),
        day.getUTCMonth() + 1,
        day.getUTCDate(),
        Math.floor(s / 60),
        s % 60,
      );
      if (t > after) return t;
    }
  }
  return null;
}

/** 卡上和页面上的「每天 09:00」；没有时区时（卡上，还没建）只一次的时间照 AI 写的显示 */
export function ruleText(rule: Omit<AiRoutineRule, 'timezone'> & { timezone?: string }): string {
  const time = rule.time ?? '09:00';
  switch (rule.kind) {
    case 'once':
      return tr('ai.routine.rule.once', {
        at: rule.timezone
          ? new Intl.DateTimeFormat('zh-CN', {
              timeZone: rule.timezone,
              month: 'numeric',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hourCycle: 'h23',
            }).format(new Date(rule.at ?? 0))
          : (rule.at ?? '').replace('T', ' ').slice(0, 16),
      });
    case 'weekly':
      return tr('ai.routine.rule.weekly', {
        day: tr(`ai.routine.weekday.${rule.weekday ?? 1}`),
        time,
      });
    case 'hourly':
      return tr('ai.routine.rule.hourly', { hours: rule.every_hours ?? 1, time });
    default:
      return tr(`ai.routine.rule.${rule.kind}`, { time });
  }
}

// ---------- 建定时（AI 的工具在本人确认卡之后调） ----------

export interface NewRoutine {
  title: string;
  prompt: string;
  rule: Omit<AiRoutineRule, 'timezone'>;
  tools: AiRoutineTool[];
  deliver: AiRoutineDelivery;
  /** 照哪份做卡的 Skill 的哪一版（cardSkill 查到的） */
  skill?: { id: string; version: number };
}

const changed = (tx: Tx, who: Who, refId: string) =>
  tx
    .insert(userChanges)
    .values({ workspaceId: who.workspaceId, userId: who.userId, kind: 'routine_updated', refId });

/** 几点跑按本人的时区算；写得不对、按它不会再跑的不收 */
export async function firstRun(tx: Tx, who: Pick<Who, 'userId'>, r: NewRoutine['rule']) {
  const { timezone } = await prefsOf(tx, who.userId);
  const rule: AiRoutineRule = { ...r, timezone };
  if (rule.kind === 'once' ? !rule.at : !rule.time) throw new ApiFailure(400, 'routine.bad_rule');
  const nextAt = nextRun(rule, new Date());
  if (!nextAt) throw new ApiFailure(409, 'routine.never');
  return { rule, nextAt };
}

/** 在本人的事务里建；返回定时和第一次什么时候跑 */
export async function createRoutine(tx: Tx, ctx: ActorCtx, who: Who, r: NewRoutine) {
  const { rule, nextAt } = await firstRun(tx, who, r.rule);
  const row = await addSchedule(tx, who, { ...r, kind: 'routine', rule, nextAt });
  await queueFire(tx, ctx, row.id, who.userId, nextAt);
  await changed(tx, who, row.id);
  return { id: row.id, nextAt, rule };
}

/** 写一条定时和它自己的会话（kind = routine_run，不进话题列表）；主动检查也用它 */
export async function addSchedule(
  tx: Tx,
  who: Who,
  r: Omit<NewRoutine, 'rule'> & {
    kind: AiScheduleKind;
    rule: AiRoutineRule;
    nextAt: Date | null;
    status?: AiRoutine['status'];
    pauseReason?: AiRoutinePauseReason | null;
  },
) {
  const session = await newSession(tx, who, { kind: 'routine_run', title: r.title });
  const [row] = await tx
    .insert(schedules)
    .values({
      workspaceId: who.workspaceId,
      kind: r.kind,
      ownerUserId: who.userId,
      agentProfileId: session.agentProfileId,
      title: r.title,
      prompt: r.prompt,
      rule: r.rule,
      toolScope: [...new Set(r.tools)],
      sessionId: session.id,
      status: r.status ?? 'active',
      pauseReason: r.pauseReason ?? null,
      nextAt: r.nextAt,
      deliver: r.deliver,
      skillId: r.skill?.id ?? null,
      skillVersion: r.skill?.version ?? null,
    })
    .returning();
  return row!;
}

/** 排上「到点」；已经排着的改成新的时间 */
export async function queueFire(tx: Tx, ctx: ActorCtx, id: string, owner: string, at: Date) {
  const key = `routine:${id}`;
  const moved = await tx
    .update(workItems)
    .set({ runAfter: at, updatedAt: sql`now()` })
    .where(and(eq(workItems.singletonKey, key), eq(workItems.status, 'queued')))
    .returning({ id: workItems.id });
  if (moved.length) return;
  const payload: Payload = { schedule_id: id, owner };
  await enqueueWork(tx, ctx, { kind: ROUTINE, singletonKey: key, payload, runAfter: at });
}

/**
 * 建定时时引用的 Skill：在本空间发布过、没归档的里按键或名字找，记下最新版。找不到返回用途最像的 5 份，
 * 让 AI 照着挑（06 §16.20.1 第 4 条）。
 */
export async function cardSkill(tx: Tx, ctx: ActorCtx, name: string) {
  await ensureBuiltinSkills(tx, ctx);
  const rows = await tx
    .select({
      id: skills.id,
      key: skills.skillKey,
      name: skills.name,
      description: skills.description,
      updatedAt: skills.updatedAt,
      version: sql<number>`max(${skillVersions.versionNo})::int`,
    })
    .from(skills)
    .innerJoin(skillVersions, eq(skillVersions.skillId, skills.id))
    .where(and(eq(skills.status, 'active'), isNull(skills.deletedAt), isNull(skills.projectId)))
    .groupBy(skills.id);
  const want = name.trim().toLowerCase();
  const hit =
    rows.find((x) => x.key.toLowerCase() === want) ??
    rows.find((x) => x.name.toLowerCase() === want);
  if (hit) return { skill: { id: hit.id, version: hit.version } };
  const like = await mostSimilar(
    tx,
    rows.map((x) => ({ ...x, text: `${x.key} ${x.name} ${x.description}` })),
    name,
    5,
  );
  return { missing: like.map((x) => ({ key: x.key, name: x.name, description: x.description })) };
}

/** 定时能用哪几样工具；不是定时的会话为空 */
export async function routineScope(tx: Tx | Orm, sessionId: string) {
  const [s] = await tx
    .select({ tools: schedules.toolScope })
    .from(schedules)
    .where(eq(schedules.sessionId, sessionId));
  return (s?.tools as string[] | undefined) ?? [];
}

// ---------- 页面：列表、详情、暂停继续、删除、看过了 ----------

type Row = typeof schedules.$inferSelect;

/** 定时引用的 Skill 叫什么（Skill 改名后跟着变，版本还是建的时候那一版） */
async function skillNames(tx: Tx, rows: Row[]) {
  const ids = [...new Set(rows.flatMap((r) => (r.skillId ? [r.skillId] : [])))];
  const found = ids.length
    ? await tx
        .select({ id: skills.id, name: skills.name })
        .from(skills)
        .where(inArray(skills.id, ids))
    : [];
  return new Map(found.map((x) => [x.id, x.name]));
}

function dto(
  r: Row,
  last: { id: string; plannedAt: Date; outcome: string | null } | undefined,
  names: Map<string, string>,
): AiRoutine {
  return {
    id: r.id,
    title: r.title,
    prompt: r.prompt,
    rule: r.rule as AiRoutineRule,
    tools: r.toolScope as AiRoutineTool[],
    status: r.status as AiRoutine['status'],
    pause_reason: r.pauseReason as AiRoutinePauseReason | null,
    next_at: r.nextAt?.toISOString() ?? null,
    unseen_runs: r.unseenRuns,
    session_id: r.sessionId,
    deliver: r.deliver as AiRoutineDelivery,
    skill:
      r.skillId && r.skillVersion
        ? { id: r.skillId, name: names.get(r.skillId) ?? '', version: r.skillVersion }
        : null,
    created_at: r.createdAt.toISOString(),
    last_run: last
      ? {
          id: last.id,
          planned_at: last.plannedAt.toISOString(),
          outcome: last.outcome as AiRoutineOutcome | null,
        }
      : null,
  };
}

/** 定时页面只管本人建的定时；主动检查那条由「动态」页的设置管 */
const mine = (who: Pick<Who, 'userId'>) =>
  and(
    eq(schedules.ownerUserId, who.userId),
    eq(schedules.kind, 'routine'),
    isNull(schedules.deletedAt),
  );

export async function listRoutines(db: Db, who: Who): Promise<AiRoutineList> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const rows = await routinesOf(tx, who.userId);
    const last = rows.length
      ? await tx
          .selectDistinctOn([scheduleFires.scheduleId], {
            scheduleId: scheduleFires.scheduleId,
            id: scheduleFires.id,
            plannedAt: scheduleFires.plannedAt,
            outcome: scheduleFires.outcome,
          })
          .from(scheduleFires)
          .where(
            inArray(
              scheduleFires.scheduleId,
              rows.map((r) => r.id),
            ),
          )
          .orderBy(scheduleFires.scheduleId, desc(scheduleFires.plannedAt))
      : [];
    const names = await skillNames(tx, rows);
    return {
      items: rows.map((r) =>
        dto(
          r,
          last.find((x) => x.scheduleId === r.id),
          names,
        ),
      ),
      next_cursor: null,
      has_more: false,
    };
  });
}

const RUNS = 50;

export async function readRoutine(db: Db, who: Who, id: string): Promise<AiRoutineDetail> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const [r] = await tx
      .select()
      .from(schedules)
      .where(and(eq(schedules.id, id), mine(who)));
    if (!r) throw new ApiFailure(404, 'routine.not_found');
    const runs = await tx
      .select()
      .from(scheduleFires)
      .where(eq(scheduleFires.scheduleId, id))
      .orderBy(desc(scheduleFires.plannedAt))
      .limit(RUNS);
    return {
      ...dto(r, runs[0], await skillNames(tx, [r])),
      runs: runs.reverse().map((x) => ({
        id: x.id,
        planned_at: x.plannedAt.toISOString(),
        outcome: x.outcome as AiRoutineOutcome | null,
        reason: x.reason,
        result: x.result as AiRoutineResult | null,
      })),
    };
  });
}

/** 本人的定时，先建的在前 */
export const routinesOf = (tx: Tx, userId: string) =>
  tx.select().from(schedules).where(mine({ userId })).orderBy(asc(schedules.createdAt));

/** 改哪几样；能用的工具和照的 Skill 建的时候就冻结了，要换就重新建 */
export interface RoutinePatch {
  title?: string | undefined;
  prompt?: string | undefined;
  rule?: Partial<NewRoutine['rule']> | undefined;
  deliver?: AiRoutineDelivery | undefined;
  status?: AiRoutine['status'] | undefined;
}

/** 改完以后几点跑、下一次是什么时候；改了时间或者说了继续，从现在起重新算 */
export async function plannedRoutine(tx: Tx, who: Pick<Who, 'userId'>, r: Row, p: RoutinePatch) {
  const status = p.status ?? (r.status as AiRoutine['status']);
  const was = r.rule as AiRoutineRule;
  const { rule, nextAt } =
    p.rule || p.status === 'active'
      ? await firstRun(tx, who, { ...was, ...p.rule })
      : { rule: was, nextAt: r.nextAt };
  return { status, rule, nextAt: status === 'paused' ? null : nextAt };
}

/** 改名字、时间、内容、发到哪，暂停、继续；继续时清零没看的次数。返回下一次什么时候跑 */
export async function updateRoutine(
  tx: Tx,
  ctx: ActorCtx,
  who: Who,
  id: string,
  p: RoutinePatch,
): Promise<Date | null> {
  // 正好到点的那一刻也会改下一次：锁住再算
  const [r] = await tx
    .select()
    .from(schedules)
    .where(and(eq(schedules.id, id), mine(who)))
    .for('update');
  if (!r) throw new ApiFailure(404, 'routine.not_found');
  const { status, rule, nextAt } = await plannedRoutine(tx, who, r, p);
  await tx
    .update(schedules)
    .set({
      title: p.title,
      prompt: p.prompt,
      deliver: p.deliver,
      rule,
      status,
      nextAt,
      ...(p.status ? { pauseReason: status === 'paused' ? 'by_user' : null } : {}),
      ...(p.status === 'active' ? { unseenRuns: 0 } : {}),
      updatedAt: sql`now()`,
    })
    .where(eq(schedules.id, id));
  if (nextAt && nextAt.getTime() !== r.nextAt?.getTime())
    await queueFire(tx, ctx, id, who.userId, nextAt);
  await changed(tx, who, id);
  return nextAt;
}

/** 撤回了改动以后：下一次照改回来的时间从现在起重新算 */
export async function requeueRoutine(tx: Tx, ctx: ActorCtx, who: Who, id: string): Promise<void> {
  const [r] = await tx
    .select()
    .from(schedules)
    .where(and(eq(schedules.id, id), mine(who)));
  if (!r) return;
  const nextAt = r.status === 'active' ? nextRun(r.rule as AiRoutineRule, new Date()) : null;
  await tx.update(schedules).set({ nextAt }).where(eq(schedules.id, id));
  if (nextAt) await queueFire(tx, ctx, id, who.userId, nextAt);
  await changed(tx, who, id);
}

/** 删掉：定时和它的会话一起收起（软删）；排着的到点自己落空 */
export async function deleteRoutine(tx: Tx, who: Who, r: Row): Promise<void> {
  await tx
    .update(schedules)
    .set({ status: 'paused', nextAt: null, deletedAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(schedules.id, r.id));
  await tx
    .update(aiSessions)
    .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(aiSessions.id, r.sessionId));
  await changed(tx, who, r.id);
}

/** 本人打开定时看过了：没看的次数清零，并同步标该定时的动态为已读 */
export async function seenRoutine(db: Db, who: Who, id: string): Promise<void> {
  await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    await tx
      .update(schedules)
      .set({ unseenRuns: 0 })
      .where(and(eq(schedules.id, id), mine(who), sql`${schedules.unseenRuns} > 0`));
    await markRoutineFeedReadTx(tx, who, id);
  });
}

// ---------- cc-sys：到点、看结果 ----------

export async function runRoutines(db: Db, s: RoutineSettings, owner: string) {
  const leases = await claimWork(db, { kinds: [ROUTINE], limit: 20, owner, leaseSeconds: 60 });
  for (const lease of leases) await withLeaseTx(db, lease, (tx, ctx) => step(tx, ctx, lease, s));
}

const RESULT_DAYS = 7;

/** 主对话里的结果卡：发到主对话的定时最近一周跑完的，新的在后；没跑成的也列，界面出一行灰字 */
export async function listRoutineResults(db: Db, who: Who): Promise<AiRoutineResultList> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const rows = await tx
      .select({
        id: scheduleFires.id,
        routineId: schedules.id,
        title: schedules.title,
        rule: schedules.rule,
        plannedAt: scheduleFires.plannedAt,
        finishedAt: scheduleFires.finishedAt,
        outcome: scheduleFires.outcome,
        reason: scheduleFires.reason,
        result: scheduleFires.result,
      })
      .from(scheduleFires)
      .innerJoin(schedules, eq(schedules.id, scheduleFires.scheduleId))
      .where(
        and(
          mine(who),
          eq(schedules.deliver, 'main'),
          isNotNull(scheduleFires.finishedAt),
          ne(scheduleFires.outcome, 'skipped'),
          sql`${scheduleFires.plannedAt} > now() - make_interval(days => ${RESULT_DAYS})`,
        ),
      )
      .orderBy(desc(scheduleFires.plannedAt))
      .limit(RESULT_DAYS * 24);
    return {
      items: rows.reverse().map((x) => ({
        id: x.id,
        routine_id: x.routineId,
        title: x.title,
        planned_at: x.plannedAt.toISOString(),
        finished_at: x.finishedAt!.toISOString(),
        timezone: (x.rule as AiRoutineRule).timezone,
        outcome: x.outcome as AiRoutineOutcome,
        reason: x.reason,
        result: x.result as AiRoutineResult | null,
      })),
    };
  });
}

/** 这个定时会话正在跑的那一次（交卡记在它上面）；不是定时的会话、已经跑完的没有 */
export async function runningFire(tx: Tx, sessionId: string) {
  const [f] = await tx
    .select({
      id: scheduleFires.id,
      result: scheduleFires.result,
      skillId: schedules.skillId,
      skillVersion: schedules.skillVersion,
    })
    .from(scheduleFires)
    .innerJoin(schedules, eq(schedules.id, scheduleFires.scheduleId))
    .where(and(eq(schedules.sessionId, sessionId), isNull(scheduleFires.finishedAt)))
    .orderBy(desc(scheduleFires.plannedAt))
    .limit(1);
  return f ?? null;
}

type CardSkill = { name: string; version: number };

/** 交卡：记在正在跑的这一次上，带上照的是哪份 Skill 的哪一版 */
export async function saveCard(tx: Tx, fireId: string, spec: UiSpec, skill: CardSkill | null) {
  const result: AiRoutineResult = { kind: 'card', spec, skill };
  await tx.update(scheduleFires).set({ result }).where(eq(scheduleFires.id, fireId));
}

/** 照哪份 Skill 做的：名字和版本，卡上能看出来 */
export async function skillOf(
  tx: Tx,
  id: string | null,
  version: number | null,
): Promise<CardSkill | null> {
  if (!id || !version) return null;
  const [s] = await tx.select({ name: skills.name }).from(skills).where(eq(skills.id, id));
  return s ? { name: s.name, version } : null;
}

/**
 * 卡上引用的东西（ticket:M-12、project:<编号>、user:<编号>）里主人看不到的：按他的身份查（事务就是他的），
 * 看不到的那几条由校验去掉，不报错（§16.19 校验第 3 条）。
 */
export async function hiddenRefs(tx: Tx, ws: string, refs: string[]): Promise<Set<string>> {
  const hidden = new Set<string>();
  const of = (kind: string) => refs.filter((r) => r.startsWith(`${kind}:`));
  const id = (r: string) => r.slice(r.indexOf(':') + 1);
  const named = of('ticket');
  if (named.length) {
    const { found } = await ticketsNamed(tx, named.map(id));
    const seen = new Set(
      found.flatMap((t) => [
        (t.no ?? '').toLowerCase(),
        ...(t.externalKey ? [t.externalKey.toLowerCase()] : []),
      ]),
    );
    for (const r of named) if (!seen.has(id(r).toLowerCase())) hidden.add(r);
  }
  const uuidish = (r: string) => /^[0-9a-f-]{36}$/i.test(id(r));
  const ps = of('project');
  const pIds = ps.filter(uuidish).map(id);
  const seenP = new Set(
    (pIds.length
      ? await tx
          .select({ id: projects.id })
          .from(projects)
          .where(and(inArray(projects.id, pIds), isNull(projects.deletedAt)))
      : []
    ).map((x) => x.id),
  );
  for (const r of ps) if (!seenP.has(id(r))) hidden.add(r);
  const us = of('user');
  const uIds = us.filter(uuidish).map(id);
  const seenU = new Set(
    (uIds.length
      ? await tx
          .select({ id: workspaceMembers.userId })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, ws),
              inArray(workspaceMembers.userId, uIds),
              eq(workspaceMembers.status, 'active'),
              isNull(workspaceMembers.deletedAt),
            ),
          )
      : []
    ).map((x) => x.id),
  );
  for (const r of us) if (!seenU.has(id(r))) hidden.add(r);
  return hidden;
}

async function step(tx: Tx, ctx: ActorCtx, lease: Lease, s: RoutineSettings): Promise<void> {
  const [item] = (
    await tx.execute<{ payload: Payload }>(
      sql`select payload from work_items where id = ${lease.workItemId}`,
    )
  ).rows;
  const p = item!.payload;
  // 定时是主人自己的行：以他的身份读写；他还在不在这个空间另外看
  return readAs(tx, p.owner, () =>
    p.fire_id ? watch(tx, ctx, lease, p, s) : fire(tx, ctx, lease, p, s),
  );
}

/** 主人还是这个空间开通中的成员 */
async function present(tx: Tx, ws: string, userId: string) {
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

/** 到点：写一条输入叫醒定时的会话，排下一次和这一次的「看结果」 */
async function fire(
  tx: Tx,
  ctx: ActorCtx,
  lease: Lease,
  p: Payload,
  s: RoutineSettings,
): Promise<void> {
  const [r] = await tx
    .select()
    .from(schedules)
    .where(and(eq(schedules.id, p.schedule_id), isNull(schedules.deletedAt)))
    .for('update');
  await completeWork(tx, lease, 'done');
  if (!r || r.status !== 'active' || !r.nextAt) return;
  const planned = r.nextAt;
  // 暂停后又继续过，排着的这项早了：等到点再来
  if (planned.getTime() > Date.now() + 1_000) {
    await queueFire(tx, ctx, r.id, p.owner, planned);
    return;
  }
  const who = { userId: p.owner, workspaceId: lease.workspaceId };
  if (!(await present(tx, lease.workspaceId, p.owner))) {
    await tx
      .insert(scheduleFires)
      .values({
        workspaceId: lease.workspaceId,
        scheduleId: r.id,
        plannedAt: planned,
        outcome: 'skipped',
        reason: 'owner_left',
        finishedAt: sql`now()`,
      })
      .onConflictDoNothing();
    await tx
      .update(schedules)
      .set({ status: 'paused', pauseReason: 'owner_left', nextAt: null, updatedAt: sql`now()` })
      .where(eq(schedules.id, r.id));
    await changed(tx, who, r.id);
    return;
  }
  const next = nextRun(r.rule as AiRoutineRule, planned);
  await tx
    .update(schedules)
    .set({ nextAt: next, updatedAt: sql`now()` })
    .where(eq(schedules.id, r.id));
  if (next) await queueFire(tx, ctx, r.id, p.owner, next);
  // 主动检查：代码先查（不调模型），没有新发现就不叫醒 AI、不记这一次
  const plan = r.kind === 'proactive' ? await proactivePlan(tx, who, r.id, s.attention) : null;
  if (r.kind === 'proactive' && !plan) return;
  await startRun(tx, ctx, r, planned, plan);
}

/**
 * 跑一次：记下这一次，往定时的会话写一条输入，排上「看结果」。同一时刻只跑一回：崩溃后再来，这一刻已经有记录就不再写。
 * 主动检查的「立即检查一次」也从这里跑。
 */
export async function startRun(
  tx: Tx,
  ctx: ActorCtx,
  r: Row,
  planned: Date,
  plan: ProactivePlan | null,
): Promise<void> {
  const who = { userId: r.ownerUserId!, workspaceId: r.workspaceId };
  const [f] = await tx
    .insert(scheduleFires)
    .values({
      workspaceId: r.workspaceId,
      scheduleId: r.id,
      plannedAt: planned,
      findingDigests: plan?.digests ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: scheduleFires.id });
  if (!f) return;
  const [prev] = await tx
    .select({ at: scheduleFires.plannedAt })
    .from(scheduleFires)
    .where(and(eq(scheduleFires.scheduleId, r.id), sql`${scheduleFires.plannedAt} < ${planned}`))
    .orderBy(desc(scheduleFires.plannedAt))
    .limit(1);
  const [skill] =
    r.skillId && r.skillVersion
      ? await tx
          .select({ name: skills.name, body: skillVersions.body })
          .from(skillVersions)
          .innerJoin(skills, eq(skills.id, skillVersions.skillId))
          .where(
            and(eq(skillVersions.skillId, r.skillId), eq(skillVersions.versionNo, r.skillVersion)),
          )
      : [];
  const inbox = await postAiInbox(tx, {
    sessionId: r.sessionId,
    kind: 'message',
    clientMsgId: `routine:${f.id}`,
    payload: { text: runText(r, planned, prev?.at ?? null, skill ?? null, plan) },
  });
  await tx.update(scheduleFires).set({ inboxId: inbox.id }).where(eq(scheduleFires.id, f.id));
  await enqueueWork(tx, ctx, {
    kind: ROUTINE,
    singletonKey: `routine_watch:${f.id}`,
    payload: { schedule_id: r.id, owner: who.userId, fire_id: f.id } satisfies Payload,
    runAfter: new Date(Date.now() + WATCH_MS),
  });
  await changed(tx, who, r.id);
}

const DAY_MS = 86_400_000;

/** 给模型的那条输入：这次是哪一次、做什么、只能用什么。不带主对话 */
function runText(
  r: Row,
  planned: Date,
  prev: Date | null,
  skill: { name: string; body: string } | null,
  plan: ProactivePlan | null,
) {
  const rule = r.rule as AiRoutineRule;
  const fmt = (d: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: rule.timezone,
      dateStyle: 'short',
      timeStyle: 'short',
      hourCycle: 'h23',
    }).format(d);
  const at = fmt(planned);
  const since = prev ?? new Date(planned.getTime() - DAY_MS);
  return [
    '<system_note>',
    `Scheduled run "${r.title}", planned for ${at} (${rule.timezone}). Nobody is watching this run: do the job below with the allowed tools only, then answer with the result, written for the person to read later. Keep it short.`,
    `Job, as the person confirmed it: ${r.prompt}`,
    `Allowed tools: ${(r.toolScope as string[]).join(', ')}`,
    ...(plan
      ? [
          `New since the last check: call find_attention with ${JSON.stringify({ checks: plan.checks, stale_hours: plan.staleHours })}; the card is about what it finds.`,
        ]
      : []),
    `${prev ? 'Previous run' : 'First run; 24 hours before it'}: ${fmt(since)} (${since.toISOString()})`,
    ...(skill
      ? [
          `Hand in the result as a card with post_result, made as this Skill says ("${skill.name}"):`,
          '<skill>',
          skill.body,
          '</skill>',
        ]
      : [
          'If a card shows the result better than words, you may hand it in with post_result; otherwise just answer.',
        ]),
    '</system_note>',
  ].join('\n');
}

/** 看结果：回合答完了没有；答完了记下、通知本人，连续没人看就暂停 */
async function watch(tx: Tx, ctx: ActorCtx, lease: Lease, p: Payload, s: RoutineSettings) {
  await completeWork(tx, lease, 'done');
  const [f] = await tx
    .select({
      id: scheduleFires.id,
      createdAt: scheduleFires.createdAt,
      finishedAt: scheduleFires.finishedAt,
      result: scheduleFires.result,
      findingDigests: scheduleFires.findingDigests,
      inboxId: scheduleFires.inboxId,
      inboxStatus: aiInbox.status,
      sessionId: aiSessions.id,
      durableSessionId: aiSessions.durableSessionId,
    })
    .from(scheduleFires)
    .innerJoin(aiInbox, eq(aiInbox.id, scheduleFires.inboxId))
    .innerJoin(aiSessions, eq(aiSessions.id, aiInbox.sessionId))
    .where(eq(scheduleFires.id, p.fire_id!));
  if (!f || f.finishedAt) return;
  const end = await ended(tx, f);
  if (!end && Date.now() - f.createdAt.getTime() < WATCH_GIVE_UP_MS) {
    await enqueueWork(tx, ctx, {
      kind: ROUTINE,
      singletonKey: `routine_watch:${f.id}`,
      payload: p,
      runAfter: new Date(Date.now() + WATCH_MS),
    });
    return;
  }
  const { outcome, reason } = end ?? { outcome: 'failed' as const, reason: 'timeout' };
  // 没交卡（或交不过）就记它最后那句（§16.19：不交卡时退回文字）
  const said = outcome === 'done' && !f.result ? await lastSaid(tx, f.durableSessionId) : null;
  const text: AiRoutineResult | null = said ? { kind: 'text', text: said } : null;
  await tx
    .update(scheduleFires)
    .set({ outcome, reason, finishedAt: sql`now()`, ...(text ? { result: text } : {}) })
    .where(eq(scheduleFires.id, f.id));
  const [r] = await tx
    .update(schedules)
    .set({ unseenRuns: sql`${schedules.unseenRuns} + 1`, updatedAt: sql`now()` })
    .where(eq(schedules.id, p.schedule_id))
    .returning();
  if (!r) return;
  const who = { userId: p.owner, workspaceId: lease.workspaceId };
  await changed(tx, who, r.id);
  if (r.deletedAt) return;
  const paused = r.status === 'active' && r.unseenRuns >= s.unseenPause;
  if (paused)
    await tx
      .update(schedules)
      .set({ status: 'paused', pauseReason: 'unseen', nextAt: null, updatedAt: sql`now()` })
      .where(eq(schedules.id, r.id));
  const result = (f.result as AiRoutineResult | null) ?? text ?? null;
  const feedId = await recordRunFeedTx(tx, who, {
    kind: r.kind as AiScheduleKind,
    scheduleId: r.id,
    fireId: f.id,
    title: r.title,
    outcome,
    reason,
    result,
    digests: f.findingDigests,
    ...(paused ? { pausedCount: r.unseenRuns } : {}),
  });
  const why = tr(`ai.routine.reason.${reason && REASONS[reason] ? reason : 'other'}`);
  // 主动检查的通知点开到那条动态；定时的点开到定时
  const proactive = r.kind === 'proactive';
  const tell = (event: string, title: string, body: string) =>
    notify(tx, ctx, p.owner, {
      eventType: event,
      dedupeKey: `${event}:${f.id}`,
      title,
      body,
      ...(proactive && feedId
        ? { refType: 'ai_feed', refId: feedId }
        : { refType: 'ai_routine', refId: r.id }),
    });
  if (proactive) {
    if (outcome === 'done')
      await tell('proactive_finding', cardTitle(result) ?? r.title, tr('notify.proactive.open'));
    else await tell('proactive_failed', tr('notify.proactive.failed'), why);
    if (paused)
      await tell(
        'proactive_paused',
        tr('notify.proactive.paused'),
        tr('notify.proactive.paused_body', { count: r.unseenRuns }),
      );
    return;
  }
  if (outcome === 'done')
    await tell(
      'routine_done',
      tr('notify.routine.done', { title: r.title }),
      tr('notify.routine.open'),
    );
  else await tell('routine_failed', tr('notify.routine.failed', { title: r.title }), why);
  if (paused)
    await tell(
      'routine_paused',
      tr('notify.routine.paused', { title: r.title }),
      tr('notify.routine.paused_body', { count: r.unseenRuns }),
    );
}

/** 卡上写的标题（主动检查的通知和动态用它） */
export const cardTitle = (r: AiRoutineResult | null): string | null => {
  if (r?.kind !== 'card') return null;
  const title = (r.spec.elements[r.spec.root]?.props as { title?: unknown } | undefined)?.title;
  return typeof title === 'string' && title ? title : null;
};

/** AI 同事在这个会话里最后说的那句（跑完了就是这次的回答） */
async function lastSaid(tx: Tx, durableSessionId: string) {
  const [e] = (
    await tx.execute<{ record: EntryRecord }>(
      sql`select record from ai_record_entries
          where durable_session_id = ${durableSessionId}::uuid and record ->> 'kind' = 'pi.assistant'
          order by id desc limit 1`,
    )
  ).rows;
  return textOf(e?.record.model?.[0]).trim() || null;
}

/** 没跑成的原因里，界面上有专门说法的 */
const REASONS: Record<string, true> = {
  timeout: true,
  stopped: true,
  time_limit: true,
  model_error: true,
  no_model: true,
  month_used_up: true,
  day_used_up: true,
  rejected: true,
};

/** 这次的输入答完了没有：答了算跑完；没答上（停下、额度、模型出错）按回合结束的原因记 */
async function ended(
  tx: Tx,
  f: { inboxId: string | null; inboxStatus: string; sessionId: string; durableSessionId: string },
): Promise<{ outcome: AiRoutineOutcome; reason: string | null } | null> {
  if (f.inboxStatus === 'queued') return null;
  if (f.inboxStatus !== 'consumed') return { outcome: 'failed', reason: 'rejected' };
  const { rows } = await tx.execute<{ status: string }>(
    sql`select status from ai_record_submissions
        where durable_session_id = ${f.durableSessionId}::uuid and request_id = ${JSON.stringify(f.inboxId)}`,
  );
  const status = rows[0]?.status;
  if (status === 'done') return { outcome: 'done', reason: null };
  if (status !== 'unanswered') return null;
  const [v] = await tx
    .select({ view: aiSessionViews.view })
    .from(aiSessionViews)
    .where(eq(aiSessionViews.sessionId, f.sessionId));
  return {
    outcome: 'failed',
    reason: (v?.view as AiSessionView | undefined)?.last_end?.reason ?? null,
  };
}
