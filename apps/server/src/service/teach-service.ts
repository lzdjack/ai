// 教一次（docs/06 §16.20.1 第 21～25 条）：对话里说一句，把这张单换到该去的地方，和「以后都这样」记一句，两项在一个
// 事务里各用一个保存点，一项没成不影响另一项。结果卡在会话里只存编号，每次读按本人此刻的权限补上现在什么样。
import { grants, type AiItem, type AiTaught, type CreatedLesson } from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Orm, Tx } from '../db/client.ts';
import { projects, sharedLessons, ticketRequests, tickets, users } from '../db/schema/index.ts';
import { placeLessonsOf } from '../repo/lessons-repo.ts';
import { ApiFailure } from './errors.ts';
import { permissionsOf } from './iam-service.ts';
import { editRefusal } from './item-kind-service.ts';
import { canDecide, createLessonTx, decidersOf, rowOf, tellsReplaced } from './lesson-service.ts';
import { mayCreateIn } from './request-places.ts';
import { notHereTx } from './request-service.ts';
import { ticketName } from './ticket-action.ts';
import { canSeeProject } from './ticket-owner.ts';
import { canChangeProjectTx, hasActiveRelease, moveTicketProjectTx } from './triage-service.ts';
import { primaryOf } from '../repo/request-repo.ts';

const ASSIGN = 'core:tickets:assign';
type Ticket = typeof tickets.$inferSelect;

/** 会话里存的：哪张单从哪改到哪、记了哪一条，别的都现查 */
export interface TaughtRecord {
  ticket?:
    | { no: string; ticket_id: string; request_id: string | null; from: string; to: string }
    | { no: string; ticket_id: string; refused: string };
  lesson?: { id: string; known?: boolean; outside?: boolean } | { text: string; refused: string };
}

// ---------- 改到哪（第 23 条） ----------

const mayAssign = async (tx: Tx, userId: string, projectId: string) =>
  grants(await permissionsOf(tx, userId, projectId), ASSIGN);

/** 这个人现在能不能把这张单换到那儿；不能时为什么。看不到的地方和没有的地方说同一句话 */
async function refusalOf(tx: Tx, userId: string, t: Ticket, to: string) {
  const no = (status: number, code: string, data?: unknown) => new ApiFailure(status, code, data);
  if (t.deletedAt || !(await canSeeProject(tx, userId, t.projectId)))
    return no(404, 'ticket.not_found');
  const [p] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, to), eq(projects.status, 'active'), isNull(projects.deletedAt)));
  if (!p || !(await canSeeProject(tx, userId, to))) return no(404, 'request.place_unavailable');
  if (!(await mayAssign(tx, userId, t.projectId)) || !(await mayAssign(tx, userId, to)))
    return no(403, 'auth.forbidden', { permission: ASSIGN });
  const noEdit = await editRefusal(tx, userId, t);
  if (noEdit) return noEdit;
  if (await hasActiveRelease(tx, t.id)) return no(409, 'ticket.project_locked');
  if (t.status === 'approved' || t.status === 'done') return no(409, 'request.locked');
  if (await canChangeProjectTx(tx, t.id)) return null;
  // 已经开修的走「不是这里」，换出来的新单也要他能建
  if (!(await primaryOf(tx, t.id))) return no(409, 'ticket.already_started');
  return (await mayCreateIn(tx, userId, to)) ? null : no(404, 'request.place_unavailable');
}

/** 换过去，返回换完以后的那张：还没开修的还是它，已经开修的是单号跟着走的新单（第 37 条） */
async function putTicketIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ticketId: string,
  to: string,
): Promise<{ ticketId: string; requestId: string | null }> {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId));
  if (!t) throw new ApiFailure(404, 'ticket.not_found');
  const no = await refusalOf(tx, userId, t, to);
  if (no) throw no;
  const r = await primaryOf(tx, t.id);
  if (t.projectId === to) return { ticketId: t.id, requestId: r?.id ?? null };
  if (await canChangeProjectTx(tx, t.id)) {
    await moveTicketProjectTx(tx, ctx, t, to, { actor: userId, auto: false, allowed: true });
    return { ticketId: t.id, requestId: r?.id ?? null };
  }
  const now = await notHereTx(tx, ctx, userId, r!.id, { place: to, rev: r!.rev });
  return { ticketId: now.ticket!.id, requestId: r!.id };
}

/** 人嘴里的地方是哪个（页面给的是编号）：名字一样的，没有就找唯一一个包含它的；只在他看得到的里面找 */
export async function placeNamed(tx: Tx, userId: string, name: string) {
  const rows = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.status, 'active'), isNull(projects.deletedAt)))
    .orderBy(asc(projects.createdAt));
  const seen = [];
  for (const p of rows) if (await canSeeProject(tx, userId, p.id)) seen.push(p);
  const picked = seen.find((p) => p.id === name.toLowerCase());
  if (picked) return picked;
  const key = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  const want = key(name);
  const same = seen.find((p) => key(p.name) === want);
  const near = seen.filter((p) => key(p.name).includes(want) || want.includes(key(p.name)));
  const p = same ?? (want && near.length === 1 ? near[0] : undefined);
  if (!p) throw new NoSuchPlace(seen.map((x) => x.name));
  return p;
}
/** 没有这个地方；`seen` 是他看得到的，好让 AI 换个名字再来 */
export class NoSuchPlace extends ApiFailure {
  constructor(readonly seen: string[]) {
    super(404, 'request.place_unavailable', { problems: seen.slice(0, 20) });
  }
}

// ---------- 教一次（第 21 条） ----------

export interface TeachRequest {
  ticket?: { id: string; project: string };
  lesson?: {
    to: 'project' | 'team' | 'triage';
    project?: string;
    text: string;
    match?: string;
    replaces?: string;
    /** 页面上点着选的：换掉哪一条，null 是两条都留 */
    replaces_id?: string | null;
    /** 页面上：打回时勾了「以后都这样」 */
    source?: 'review';
  };
  /** 说的是哪张单：话题挂着的，页面上点着的 */
  aboutTicketId: string | null;
  /** 对话里教的；页面上写的没有 */
  spoken: {
    /** 人这一回合说的话 */
    said: string;
    /** 自动审查认定是人这一回合亲口说的 */
    sure: boolean;
    /** 这一回合读过外面来的内容 */
    outside: boolean;
  } | null;
}

/** 一项一个保存点：业务上的拒绝只退这一项 */
async function part<T>(tx: Tx, fn: (tx: Tx) => Promise<T>): Promise<T | ApiFailure> {
  try {
    return await tx.transaction((sp) => fn(sp as Tx));
  } catch (e) {
    if (e instanceof ApiFailure) return e;
    throw e;
  }
}

export interface Taught {
  record: TaughtRecord;
  /** 没成的那几项为什么，给 AI 看 */
  failures: ApiFailure[];
  /** 现在是哪张单；已经开修的换过地方是一张新单 */
  ticketId: string | null;
  /** 单子本来就在那儿，没有动它 */
  already: boolean;
  lesson: CreatedLesson | null;
}

export async function teachTx(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  req: TeachRequest,
): Promise<Taught> {
  const record: TaughtRecord = {};
  const failures: ApiFailure[] = [];
  let about = req.aboutTicketId;
  let already = false;
  let moved: string | null = null;
  let lesson: CreatedLesson | null = null;
  if (req.ticket) {
    const { id, project } = req.ticket;
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, id));
    const no = t ? ticketName(t) : '';
    const done = await part(tx, async (sp) => {
      const to = (await placeNamed(sp, userId, project)).id;
      return { to, ...(await putTicketIn(sp, ctx, userId, id, to)) };
    });
    about = id;
    if (done instanceof ApiFailure) {
      failures.push(done);
      record.ticket = { no, ticket_id: id, refused: done.code };
    } else {
      about = moved = done.ticketId;
      already = t!.projectId === done.to;
      // 本来就在那儿：只说明这句话讲的是哪张单，没有什么可撤销
      if (!already)
        record.ticket = {
          no,
          ticket_id: done.ticketId,
          request_id: done.requestId,
          from: t!.projectId,
          to: done.to,
        };
    }
  }
  if (req.lesson) {
    const l = req.lesson;
    const done = await part(tx, (sp) => learn(sp, ctx, userId, req, l, about));
    if (done instanceof ApiFailure) {
      failures.push(done);
      // 像密码的不再写一遍
      const secret = (done.data as { reason?: string } | undefined)?.reason === 'secret';
      record.lesson = { text: secret ? '' : l.text, refused: done.code };
    } else {
      lesson = done.made;
      record.lesson = {
        id: done.made.id,
        ...(done.known ? { known: true } : {}),
        ...(!done.known && req.spoken?.outside && !req.spoken.sure ? { outside: true } : {}),
      };
    }
  }
  return { record, failures, ticketId: moved, already, lesson };
}

async function learn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  req: TeachRequest,
  l: NonNullable<TeachRequest['lesson']>,
  ticketId: string | null,
): Promise<{ made: CreatedLesson; known?: true }> {
  const [t] = ticketId
    ? await tx
        .select()
        .from(tickets)
        .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)))
    : [];
  const by = req.spoken ? { said: req.spoken.said, trusted: req.spoken.sure } : undefined;
  const from = { source: l.source, ...('replaces_id' in l ? { replaces_id: l.replaces_id } : {}) };
  const said = l.project ? (await placeNamed(tx, userId, l.project)).id : (t?.projectId ?? null);
  if (l.to === 'triage' && l.match !== undefined) {
    if (!said) throw new ApiFailure(422, 'lesson.text_invalid', { reason: 'match' });
    const same = (await placeLessonsOf(tx, l.match)).find((x) => x.projectId === said);
    if (same)
      return { made: { ...(await rowOf(tx, same)), similar: [], deciders: [] }, known: true };
    // 那段话出自单子的记上单号；出自人的话就没有
    const inTicket = !!t && `${t.title}\n${t.body}`.includes(l.match);
    const made = await createLessonTx(
      tx,
      ctx,
      userId,
      {
        ...from,
        used_for: 'triage',
        project_id: said,
        match: l.match,
        source_ticket_id: inTicket ? t.id : null,
      },
      by,
    );
    return { made };
  }
  if (l.to === 'project' && !said) throw new ApiFailure(404, 'request.place_unavailable');
  const projectId = l.to === 'project' ? said : null;
  const usedFor = l.to === 'triage' ? 'triage' : 'fix';
  const made = await createLessonTx(
    tx,
    ctx,
    userId,
    {
      ...from,
      text: l.text,
      used_for: usedFor,
      project_id: projectId,
      source_ticket_id: t?.id ?? null,
      ...(l.replaces ? await replacing(tx, l.replaces, usedFor, projectId) : {}),
    },
    by,
  );
  return { made };
}

/** 撤回「改到哪」：换回原来的地方，权限在这里再查一遍（第 22 条）；后来又去了别处的不动 */
export async function untaughtTicket(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  r: Extract<NonNullable<TaughtRecord['ticket']>, { from: string }>,
) {
  const t = await ticketNow(tx, r);
  if (!t || t.projectId !== r.to) throw new ApiFailure(409, 'action.changed_since', { name: r.no });
  await putTicketIn(tx, ctx, userId, t.id, r.from);
}

/** AI 说换掉哪句：它看到的是那句话本身，不是编号；对不上就按最像的 */
async function replacing(
  tx: Tx,
  text: string,
  usedFor: 'fix' | 'triage',
  projectId: string | null,
): Promise<{ replaces_id?: string }> {
  const [old] = await tx
    .select({ id: sharedLessons.id })
    .from(sharedLessons)
    .where(
      and(
        eq(sharedLessons.text, text.trim()),
        eq(sharedLessons.status, 'active'),
        eq(sharedLessons.usedFor, usedFor),
        projectId ? eq(sharedLessons.projectId, projectId) : isNull(sharedLessons.projectId),
        isNull(sharedLessons.deletedAt),
      ),
    );
  return old ? { replaces_id: old.id } : {};
}

// ---------- 结果卡现在什么样 ----------

export async function taughtView(tx: Tx, userId: string, r: TaughtRecord): Promise<AiTaught> {
  return {
    ticket: r.ticket ? await ticketView(tx, userId, r.ticket) : null,
    lesson: r.lesson ? await lessonView(tx, userId, r.lesson) : null,
  };
}

const seenPlace = async (tx: Tx, userId: string, id: string) => {
  if (!(await canSeeProject(tx, userId, id))) return null;
  const [p] = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(eq(projects.id, id));
  return p ?? null;
};

/** 开修以后又换过地方的是一张新单，跟着收单那一行找到现在这张 */
async function ticketNow(tx: Tx, r: NonNullable<TaughtRecord['ticket']>) {
  const [q] =
    'request_id' in r && r.request_id
      ? await tx
          .select({
            ticketId: sql<string | null>`coalesce(${ticketRequests.ticketId}, (select
            p.ticket_id from ticket_requests p where p.id = ${ticketRequests.joinedTo}))`,
          })
          .from(ticketRequests)
          .where(eq(ticketRequests.id, r.request_id))
      : [];
  const [t] = await tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, q?.ticketId ?? r.ticket_id), isNull(tickets.deletedAt)));
  return t;
}

async function ticketView(
  tx: Tx,
  userId: string,
  r: NonNullable<TaughtRecord['ticket']>,
): Promise<AiTaught['ticket']> {
  const t = await ticketNow(tx, r);
  const seen = t && (await canSeeProject(tx, userId, t.projectId)) ? t : undefined;
  const base = { no: r.no, ticket_id: seen?.id ?? null };
  if ('refused' in r)
    return { ...base, state: 'refused', to: null, from: null, refused: r.refused, can_undo: false };
  const state =
    seen?.projectId === r.from ? 'undone' : seen && seen.projectId !== r.to ? 'elsewhere' : 'moved';
  return {
    ...base,
    state,
    to: await seenPlace(tx, userId, r.to),
    from: await seenPlace(tx, userId, r.from),
    refused: null,
    can_undo:
      !!seen &&
      state === 'moved' &&
      r.from !== r.to &&
      !(await refusalOf(tx, userId, seen, r.from)),
  };
}

async function lessonView(
  tx: Tx,
  userId: string,
  r: NonNullable<TaughtRecord['lesson']>,
): Promise<AiTaught['lesson']> {
  const none = {
    match: null,
    place: null,
    refused: null,
    outside: false,
    known: false,
    replaced: null,
    deciders: [],
    can_edit: false,
    can_undo: false,
    rev: 0,
  };
  if ('refused' in r)
    return { ...none, id: null, state: 'refused', text: r.text, refused: r.refused };
  const [l] = await tx.select().from(sharedLessons).where(eq(sharedLessons.id, r.id));
  if (!l || (l.projectId && !(await canSeeProject(tx, userId, l.projectId))))
    return { ...none, id: r.id, state: 'removed', text: '' };
  const state =
    l.deletedAt || l.status === 'rejected'
      ? 'removed'
      : l.status === 'disabled'
        ? 'replaced'
        : l.status === 'active'
          ? 'active'
          : l.sourceTrust === 'untrusted'
            ? 'unsaid'
            : 'pending';
  const [old] =
    state === 'active' && l.replacesId
      ? await tx
          .select({
            text: sharedLessons.text,
            by: users.displayName,
            at: sharedLessons.createdAt,
            projectId: sharedLessons.projectId,
            proposedBy: sharedLessons.proposedBy,
          })
          .from(sharedLessons)
          .leftJoin(users, eq(users.id, sharedLessons.proposedBy))
          .where(eq(sharedLessons.id, l.replacesId))
      : [];
  const decides = await canDecide(tx, userId, l.projectId);
  const waiting = state === 'pending' || state === 'unsaid';
  const mine = !r.known && (decides || (waiting && l.proposedBy === userId));
  const live = waiting || state === 'active';
  return {
    ...none,
    id: l.id,
    state,
    text: l.text,
    match: l.match,
    place:
      l.match && l.projectId ? ((await seenPlace(tx, userId, l.projectId))?.name ?? null) : null,
    outside: !!r.outside,
    known: !!r.known,
    replaced:
      old && (!old.projectId || (await canSeeProject(tx, userId, old.projectId)))
        ? {
            text: old.text,
            by: old.by,
            at: old.at.toISOString(),
            told: !!(await tellsReplaced(tx, old, l)),
          }
        : null,
    deciders: waiting && !decides ? (await decidersOf(tx, l.projectId)).map((d) => d.name) : [],
    can_edit: live && mine && state !== 'unsaid',
    can_undo: live && mine,
    rev: l.rev,
  };
}

/** 一页对话里教过的都补成卡 */
export async function fillTaught(
  tx: Tx | Orm,
  userId: string,
  t: { items: AiItem[]; taught: Map<number, TaughtRecord> },
) {
  for (const item of t.items) {
    const r = t.taught.get(item.id);
    if (r) item.taught = await taughtView(tx as Tx, userId, r);
  }
}
