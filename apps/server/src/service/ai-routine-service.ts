// AI 同事的定时（docs/06 §16.2 D13，AC7a）：本人在对话里确认一张卡建定时，几点跑、每次做什么、能用哪几样工具都在
// 那时定下。到点由 cc-sys 往定时自己的会话（routine_run）写一条输入，开一个短的后台回合，以定时主人的身份跑，每次
// 先看主人还在不在这个空间；跑完通知本人（免打扰照样管），连续几次跑完没人打开看就自动暂停。
// 到点和看结果都是 work_items 里的定时器（§2.9）：一个定时排着一项「到点」，每跑一次排一项「看结果」。
// 早报（AC7b）是带 briefing 的定时：到点时另外以主人的身份数三格数字记在这次触发上，跑完记下 AI 最后那句，
// 主对话按时间插一张早报卡，不进主对话的模型上下文。
import type { EntryRecord } from '@cloudcraft/durable-session';
import type {
  AiBriefingCounts,
  AiBriefingList,
  AiRoutine,
  AiRoutineDetail,
  AiRoutineList,
  AiRoutineOutcome,
  AiRoutinePauseReason,
  AiRoutineRule,
  AiRoutineTool,
  AiSessionView,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Lease, Orm, Tx } from '../db/client.ts';
import { readAs, withLeaseTx } from '../db/client.ts';
import {
  aiInbox,
  aiSessions,
  aiSessionViews,
  scheduleFires,
  schedules,
  ticketAssignees,
  tickets,
  userChanges,
  workItems,
  workspaceMembers,
} from '../db/schema/index.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { postAiInbox } from '../ai/inbox.ts';
import { textOf } from '../ai/refs.ts';
import { newSession, type Who } from './ai-colleague-service.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { notify, prefsOf } from './notify-service.ts';
import { waitingOnMe } from './ticket-service.ts';

export const ROUTINE = 'routine';

export interface RoutineSettings {
  /** 连续这么多次跑完都没人打开看，自动暂停（D13「连续 N 次无人确认」） */
  unseenPause: number;
}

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
  briefing?: boolean;
}

const changed = (tx: Tx, who: Who, refId: string) =>
  tx
    .insert(userChanges)
    .values({ workspaceId: who.workspaceId, userId: who.userId, kind: 'routine_updated', refId });

/** 在本人的事务里建；返回定时和第一次什么时候跑 */
export async function createRoutine(tx: Tx, ctx: ActorCtx, who: Who, r: NewRoutine) {
  const { timezone } = await prefsOf(tx, who.userId);
  const rule: AiRoutineRule = { ...r.rule, timezone };
  if (rule.kind === 'once' ? !rule.at : !rule.time) throw new ApiFailure(400, 'routine.bad_rule');
  const nextAt = nextRun(rule, new Date());
  if (!nextAt) throw new ApiFailure(400, 'routine.never');
  const session = await newSession(tx, who, { kind: 'routine_run', title: r.title });
  const [row] = await tx
    .insert(schedules)
    .values({
      workspaceId: who.workspaceId,
      ownerUserId: who.userId,
      agentProfileId: session.agentProfileId,
      title: r.title,
      prompt: r.prompt,
      rule,
      toolScope: [...new Set(r.tools)],
      sessionId: session.id,
      nextAt,
      briefing: r.briefing ?? false,
    })
    .returning({ id: schedules.id });
  await queueFire(tx, ctx, row!.id, who.userId, nextAt);
  await changed(tx, who, row!.id);
  return { id: row!.id, nextAt, rule };
}

/** 排上「到点」；已经排着的改成新的时间 */
async function queueFire(tx: Tx, ctx: ActorCtx, id: string, owner: string, at: Date) {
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

function dto(r: Row, last: { plannedAt: Date; outcome: string | null } | undefined): AiRoutine {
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
    briefing: r.briefing,
    created_at: r.createdAt.toISOString(),
    last_run: last
      ? {
          planned_at: last.plannedAt.toISOString(),
          outcome: last.outcome as AiRoutineOutcome | null,
        }
      : null,
  };
}

const mine = (who: Who) => and(eq(schedules.ownerUserId, who.userId), isNull(schedules.deletedAt));

export async function listRoutines(db: Db, who: Who): Promise<AiRoutineList> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const rows = await tx
      .select()
      .from(schedules)
      .where(mine(who))
      .orderBy(asc(schedules.createdAt));
    const last = rows.length
      ? await tx
          .selectDistinctOn([scheduleFires.scheduleId], {
            scheduleId: scheduleFires.scheduleId,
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
    return {
      items: rows.map((r) =>
        dto(
          r,
          last.find((x) => x.scheduleId === r.id),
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
      ...dto(r, runs[0]),
      runs: runs.reverse().map((x) => ({
        planned_at: x.plannedAt.toISOString(),
        outcome: x.outcome as AiRoutineOutcome | null,
        reason: x.reason,
        ...(r.briefing ? { counts: x.counts as AiBriefingCounts | null } : {}),
      })),
    };
  });
}

/** 暂停、继续。继续时清零没看的次数，从现在起算下一次 */
export async function setRoutineStatus(
  db: Db,
  who: Who,
  id: string,
  status: AiRoutine['status'],
): Promise<AiRoutine> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx, ctx) => {
    const [r] = await tx
      .select()
      .from(schedules)
      .where(and(eq(schedules.id, id), mine(who)))
      .for('update');
    if (!r) throw new ApiFailure(404, 'routine.not_found');
    const nextAt = status === 'active' ? nextRun(r.rule as AiRoutineRule, new Date()) : null;
    if (status === 'active' && !nextAt) throw new ApiFailure(409, 'routine.never');
    const [row] = await tx
      .update(schedules)
      .set({
        status,
        pauseReason: status === 'paused' ? 'by_user' : null,
        nextAt,
        ...(status === 'active' ? { unseenRuns: 0 } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(schedules.id, id))
      .returning();
    if (nextAt) await queueFire(tx, ctx, id, who.userId, nextAt);
    await changed(tx, who, id);
    return dto(row!, undefined);
  });
}

/** 删掉：定时和它的会话一起收起（软删）；排着的到点自己落空 */
export async function deleteRoutine(db: Db, who: Who, id: string): Promise<void> {
  await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const [r] = await tx
      .update(schedules)
      .set({ status: 'paused', nextAt: null, deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(eq(schedules.id, id), mine(who)))
      .returning({ sessionId: schedules.sessionId });
    if (!r) throw new ApiFailure(404, 'routine.not_found');
    await tx
      .update(aiSessions)
      .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(aiSessions.id, r.sessionId));
    await changed(tx, who, id);
  });
}

/** 本人打开定时看过了：没看的次数清零 */
export async function seenRoutine(db: Db, who: Who, id: string): Promise<void> {
  await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    await tx
      .update(schedules)
      .set({ unseenRuns: 0 })
      .where(and(eq(schedules.id, id), mine(who), sql`${schedules.unseenRuns} > 0`));
  });
}

// ---------- cc-sys：到点、看结果 ----------

export async function runRoutines(db: Db, s: RoutineSettings, owner: string) {
  const leases = await claimWork(db, { kinds: [ROUTINE], limit: 20, owner, leaseSeconds: 60 });
  for (const lease of leases) {
    const brief = await withLeaseTx(db, lease, (tx, ctx) => step(tx, ctx, lease, s));
    if (brief) await countBriefing(db, lease.workspaceId, brief);
  }
}

/** 早报的这一次：数什么时候以来的 */
type Brief = { fireId: string; routineId: string; owner: string; since: Date };

/**
 * 早报的三格数字：系统任务看得到整个空间，所以另开一个以主人身份进空间的事务，和他自己的工单列表同一个可见范围。
 * 主人已经离开空间进不来，就不数。
 */
async function countBriefing(db: Db, ws: string, b: Brief) {
  try {
    await inWorkspace(db, b.owner, ws, async (tx) => {
      const counts = await briefingCounts(tx, b.owner, b.since);
      await tx.update(scheduleFires).set({ counts }).where(eq(scheduleFires.id, b.fireId));
      await tx
        .insert(userChanges)
        .values({ workspaceId: ws, userId: b.owner, kind: 'routine_updated', refId: b.routineId });
    });
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
  }
}

export async function briefingCounts(
  tx: Tx,
  userId: string,
  since: Date,
): Promise<AiBriefingCounts> {
  const at = since.toISOString();
  const [n] = (
    await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from tickets where deleted_at is null and created_at >= ${at}::timestamptz`,
    )
  ).rows;
  const mineIds = new Set(
    (
      await tx
        .select({ id: ticketAssignees.ticketId })
        .from(ticketAssignees)
        .where(eq(ticketAssignees.userId, userId))
    ).map((x) => x.id),
  );
  // 和工单列表「等你」一组同一个口径：你负责的在审核，或合入审核、复测等着你
  const reviewing = mineIds.size
    ? await tx
        .select({ id: tickets.id })
        .from(tickets)
        .where(
          and(
            inArray(tickets.id, [...mineIds]),
            eq(tickets.status, 'in_review'),
            isNull(tickets.deletedAt),
          ),
        )
    : [];
  const waiting = await waitingOnMe(tx, userId, mineIds);
  const [f] = (
    await tx.execute<{ n: number }>(
      sql`select count(distinct ro.ticket_id)::int as n
            from reviews r join rounds ro on ro.id = r.round_id
           where r.result = 'approved' and r.deleted_at is null and r.created_at >= ${at}::timestamptz`,
    )
  ).rows;
  return {
    new_tickets: n?.n ?? 0,
    to_review: new Set([...reviewing.map((x) => x.id), ...waiting.keys()]).size,
    fixed: f?.n ?? 0,
  };
}

const BRIEFING_DAYS = 7;

/** 主对话里的早报卡：最近一周数过的，新的在后 */
export async function listBriefings(db: Db, who: Who): Promise<AiBriefingList> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const rows = await tx
      .select({
        id: scheduleFires.id,
        routineId: schedules.id,
        title: schedules.title,
        rule: schedules.rule,
        plannedAt: scheduleFires.plannedAt,
        counts: scheduleFires.counts,
        note: scheduleFires.note,
        outcome: scheduleFires.outcome,
      })
      .from(scheduleFires)
      .innerJoin(schedules, eq(schedules.id, scheduleFires.scheduleId))
      .where(
        and(
          mine(who),
          eq(schedules.briefing, true),
          sql`${scheduleFires.counts} is not null`,
          sql`${scheduleFires.plannedAt} > now() - make_interval(days => ${BRIEFING_DAYS})`,
        ),
      )
      .orderBy(desc(scheduleFires.plannedAt))
      .limit(BRIEFING_DAYS * 2);
    return {
      items: rows.reverse().map((x) => ({
        id: x.id,
        routine_id: x.routineId,
        title: x.title,
        planned_at: x.plannedAt.toISOString(),
        timezone: (x.rule as AiRoutineRule).timezone,
        counts: x.counts as AiBriefingCounts,
        note: x.note,
        outcome: x.outcome as AiRoutineOutcome | null,
      })),
    };
  });
}

async function step(
  tx: Tx,
  ctx: ActorCtx,
  lease: Lease,
  s: RoutineSettings,
): Promise<Brief | null> {
  const [item] = (
    await tx.execute<{ payload: Payload }>(
      sql`select payload from work_items where id = ${lease.workItemId}`,
    )
  ).rows;
  const p = item!.payload;
  // 定时是主人自己的行：以他的身份读写；他还在不在这个空间另外看
  return readAs(tx, p.owner, async () =>
    p.fire_id ? (await watch(tx, ctx, lease, p, s), null) : fire(tx, ctx, lease, p),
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
async function fire(tx: Tx, ctx: ActorCtx, lease: Lease, p: Payload): Promise<Brief | null> {
  const [r] = await tx
    .select()
    .from(schedules)
    .where(and(eq(schedules.id, p.schedule_id), isNull(schedules.deletedAt)))
    .for('update');
  await completeWork(tx, lease, 'done');
  if (!r || r.status !== 'active' || !r.nextAt) return null;
  const planned = r.nextAt;
  // 暂停后又继续过，排着的这项早了：等到点再来
  if (planned.getTime() > Date.now() + 1_000) {
    await queueFire(tx, ctx, r.id, p.owner, planned);
    return null;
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
    return null;
  }
  const next = nextRun(r.rule as AiRoutineRule, planned);
  await tx
    .update(schedules)
    .set({ nextAt: next, updatedAt: sql`now()` })
    .where(eq(schedules.id, r.id));
  if (next) await queueFire(tx, ctx, r.id, p.owner, next);
  // 同一次只跑一回：崩溃后再来，这一刻已经有记录就不再写
  const [f] = await tx
    .insert(scheduleFires)
    .values({ workspaceId: lease.workspaceId, scheduleId: r.id, plannedAt: planned })
    .onConflictDoNothing()
    .returning({ id: scheduleFires.id });
  if (!f) return null;
  const inbox = await postAiInbox(tx, {
    sessionId: r.sessionId,
    kind: 'message',
    clientMsgId: `routine:${f.id}`,
    payload: { text: runText(r, planned) },
  });
  await tx.update(scheduleFires).set({ inboxId: inbox.id }).where(eq(scheduleFires.id, f.id));
  await enqueueWork(tx, ctx, {
    kind: ROUTINE,
    singletonKey: `routine_watch:${f.id}`,
    payload: { ...p, fire_id: f.id } satisfies Payload,
    runAfter: new Date(Date.now() + WATCH_MS),
  });
  await changed(tx, who, r.id);
  if (!r.briefing) return null;
  // 早报数上一次以来的；第一次数前 24 小时
  const [prev] = await tx
    .select({ at: scheduleFires.plannedAt })
    .from(scheduleFires)
    .where(and(eq(scheduleFires.scheduleId, r.id), sql`${scheduleFires.plannedAt} < ${planned}`))
    .orderBy(desc(scheduleFires.plannedAt))
    .limit(1);
  return {
    fireId: f.id,
    routineId: r.id,
    owner: p.owner,
    since: prev?.at ?? new Date(planned.getTime() - DAY_MS),
  };
}

const DAY_MS = 86_400_000;

/** 给模型的那条输入：这次是哪一次、做什么、只能用什么。不带主对话 */
function runText(r: Row, planned: Date) {
  const rule = r.rule as AiRoutineRule;
  const at = new Intl.DateTimeFormat('en-CA', {
    timeZone: rule.timezone,
    dateStyle: 'short',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(planned);
  return [
    '<system_note>',
    `Scheduled run "${r.title}", planned for ${at} (${rule.timezone}). Nobody is watching this run: do the job below with the allowed tools only, then answer with the result, written for the person to read later. Keep it short.`,
    `Job, as the person confirmed it: ${r.prompt}`,
    `Allowed tools: ${(r.toolScope as string[]).join(', ')}`,
    ...(r.briefing
      ? [
          'This is a briefing: the system counts new tickets, those waiting for their review and those fixed, and shows the numbers above your answer. Do not repeat the counts; in one or two sentences say what needs their attention first.',
        ]
      : []),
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
  await tx
    .update(scheduleFires)
    .set({
      outcome,
      reason,
      finishedAt: sql`now()`,
      ...(outcome === 'done' ? { note: await lastSaid(tx, f.durableSessionId) } : {}),
    })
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
  const tell = (eventType: string, title: string, body: string) =>
    notify(tx, ctx, p.owner, {
      eventType,
      dedupeKey: `${eventType}:${f.id}`,
      title,
      body,
      refType: 'ai_routine',
      refId: r.id,
    });
  if (outcome === 'done')
    await tell(
      'routine_done',
      tr('notify.routine.done', { title: r.title }),
      tr('notify.routine.open'),
    );
  else
    await tell(
      'routine_failed',
      tr('notify.routine.failed', { title: r.title }),
      tr(`ai.routine.reason.${reason && REASONS[reason] ? reason : 'other'}`),
    );
  if (r.status === 'active' && r.unseenRuns >= s.unseenPause) {
    await tx
      .update(schedules)
      .set({ status: 'paused', pauseReason: 'unseen', nextAt: null, updatedAt: sql`now()` })
      .where(eq(schedules.id, r.id));
    await tell(
      'routine_paused',
      tr('notify.routine.paused', { title: r.title }),
      tr('notify.routine.paused_body', { count: r.unseenRuns }),
    );
  }
}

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
