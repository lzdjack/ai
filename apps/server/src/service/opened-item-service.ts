// 从对话里开的事，做完、卡住、停下来问人时自己回那段对话说一声（docs/10 §17.5、§17.13）。一件事是对话里开的一个任务，
// 或者提的一个问题（以后变成一张单）；子任务不算。怎么样了只由 itemStates 现算，不信 AI 说的；cc-sys 定时扫一遍，
// 和上次看到的不一样才说。更新记录和投进对话在同一个事务，所以重启、几个进程同时扫，都不漏、不重复。登记的等待
// （wait-service.ts）也在这一遍里看到没到。
import {
  isTalk,
  type AiMergeLeft,
  type AiOpenedRef,
  type AiOpenedState,
  type AiReport,
  type AiReportItem,
  type AiReportWait,
  type AiSessionView,
  type AiTaskState,
  type AiWaitUntil,
  type DeliveryCard,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { postAiInbox } from '../ai/inbox.ts';
import type { AiWaker } from '../ai/wake.ts';
import { withAllProjects, withWorkspaceTx, type Db, type Tx } from '../db/client.ts';
import {
  aiHandoffs,
  aiInbox,
  aiOpenedItems,
  aiSessions,
  aiSessionViews,
  aiTasks,
  commitments,
  rounds,
  ticketRequests,
  tickets,
} from '../db/schema/index.ts';
import { mergedInto, type RequestRow } from '../repo/request-repo.ts';
import { seenProject } from '../repo/ai-session-repo.ts';
import { decisionsOf } from './ai-task-resume.ts';
import { needsPerson, tasksNow, waitingChildren, type TaskNow } from './ai-task-service.ts';
import { taskMerged, ticketMerged, type Merged, type OpenedRef } from './merged-into.ts';
import { handoffBehind, movePlaced, onlyNotes } from './handoff-service.ts';
import { filesOf, requestTitle } from './request-ticket.ts';
import { isUsable } from './round-notice.ts';
import { ticketNo } from './ticket-service.ts';

type Ticket = typeof tickets.$inferSelect;
type Task = TaskNow;

export interface ReportSettings {
  /** 这么多天没有变化就不再看 */
  keepDays: number;
}

/** 一条里最多说几件，多的下次再说 */
const AT_ONCE = 10;
/** 同时看几段对话 */
const SCANS = 4;
/** 变成这几种才说；在做、通过了还没发的只记下 */
const TELLS: readonly AiOpenedState[] = ['asking', 'stuck', 'ready', 'done', 'dropped'];
/** 不会再变的 */
const OVER: readonly AiOpenedState[] = ['done', 'dropped'];

/**
 * 记下这件事是哪段对话开的，和开它在同一个事务；只有和人说话的对话会记。`from` 是照哪句话开的：那句是从别处交过来的，
 * 交过来的那段对话也列出这一件（§17.16 第 12 条）；并到了别的那件的，接着算在原来那次名下
 */
export async function noteOpened(
  tx: Tx,
  workspaceId: string,
  sessionId: string,
  ref: OpenedRef,
  from: { entryId?: number | null; handoffId?: string | null } = {},
) {
  const [s] = await tx
    .select({ kind: aiSessions.kind })
    .from(aiSessions)
    .where(eq(aiSessions.id, sessionId));
  if (!s || !isTalk(s.kind)) return;
  await tx
    .insert(aiOpenedItems)
    .values({
      workspaceId,
      sessionId,
      refType: ref.type,
      refId: ref.id,
      handoffId: from.handoffId ?? (await handoffBehind(tx, sessionId, from.entryId)),
    })
    .onConflictDoNothing();
}

// ---------- 现在怎么样 ----------

export interface ItemNow extends AiReportItem {
  /** 第几轮：状态一样、轮次变了，是又做了一遍 */
  mark: number;
  /** 停在哪一句上：哪个任务、人给它说过几次话。答完又问了一次、换了一个子任务在问，都是新的一次 */
  about?: string | null;
  /** 并到别的那件里了：留下的那件，这段对话接着看它 */
  into?: OpenedRef | null;
}
/** 写进记录的那几样，轮次只自己用 */
export function reportLine(x: ItemNow): AiReportItem {
  const line: Partial<ItemNow> = { ...x };
  delete line.mark;
  delete line.about;
  delete line.into;
  return line as AiReportItem;
}
/** 说的这一次的编号：同一轮里又问了一句，是另一次 */
const toldId = (kind: 'brief' | 'report', rowId: string, x: ItemNow) =>
  [kind, rowId, x.mark, x.state, ...(x.about ? [x.about] : [])].join(':');
export const refKey = (r: AiOpenedRef) => `${r.type}:${r.id}`;

const OF_TASK: Record<AiTaskState, AiOpenedState> = {
  queued: 'working',
  running: 'working',
  stopped: 'working',
  asking: 'asking',
  stuck: 'stuck',
  failed: 'stuck',
  no_credit: 'stuck',
  review: 'ready',
  done: 'done',
  cancelled: 'dropped',
};

/** 人给这个任务说过几次话（消息、插话、点确认卡）：最新一条的序号 */
async function lastSaid(tx: Tx, sessionId: string): Promise<number> {
  const [x] = await tx
    .select({ n: sql<number>`coalesce(max(${aiInbox.orderNo}), 0)::int` })
    .from(aiInbox)
    .where(
      and(
        eq(aiInbox.sessionId, sessionId),
        or(
          eq(aiInbox.kind, 'answer'),
          and(inArray(aiInbox.kind, ['message', 'steer']), sql`${aiInbox.channel} <> 'app'`),
        ),
      ),
    );
  return x!.n;
}

/** 合到别的单里了就看那张；看不到那张的是 null */
async function standing(tx: Tx, t: Ticket): Promise<Ticket | null> {
  if (!t.deletedAt || !(t.contextMeta as { merged_into?: string }).merged_into) return t;
  return mergedInto(tx, t.id);
}

const aboutOf = async (tx: Tx, x: Task) => `${x.task.id}:${await lastSaid(tx, x.sessionId)}`;

/** 它自己没停，拆出来的停下来问人、卡住了，算在它头上（第 22 条） */
async function ofChild(
  tx: Tx,
  taskIds: string[],
): Promise<Pick<ItemNow, 'state' | 'child' | 'about'> | null> {
  const [child] = (await waitingChildren(tx, taskIds)).values();
  if (!child) return null;
  return {
    state: child.needs,
    child: { title: child.title, session_id: child.sessionId },
    about: await aboutOf(tx, child),
  };
}

/** 正在做这一轮的任务；看不到的（负责人是别人）没有 */
async function roundDoing(tx: Tx, t: Ticket): Promise<Task[]> {
  const [r] = await tx
    .select({ flow: rounds.flowInstanceId })
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
  if (!r?.flow) return [];
  return tasksNow(tx, and(eq(aiTasks.workflowInstanceId, r.flow), eq(aiTasks.status, 'active'))!);
}

async function ticketState(tx: Tx, t: Ticket): Promise<AiOpenedState> {
  if (t.deletedAt) return 'dropped';
  switch (t.status) {
    case 'needs_help':
      return 'stuck';
    case 'in_review':
      return 'ready';
    case 'approved':
      return (await isUsable(tx, t)) ? 'done' : 'approved';
    case 'done':
      return (await isUsable(tx, t)) ? 'done' : 'dropped';
    default:
      return 'working';
  }
}

/** 停下来是等他点头：是第几版计划（docs/10 §17.15 第 22 条） */
const planOf = (x: Task | null) =>
  x?.state === 'asking' && x.plan === 'waiting' ? { plan: x.task.plan!.version } : {};

async function ofTicket(tx: Tx, ref: AiOpenedRef, t: Ticket): Promise<ItemNow> {
  const state = await ticketState(tx, t);
  const doing = state === 'working' ? await roundDoing(tx, t) : [];
  const asking = doing.find((x) => x.state === 'asking') ?? null;
  const child =
    asking || !doing.length
      ? null
      : await ofChild(
          tx,
          doing.map((x) => x.task.id),
        );
  return {
    ...planOf(asking),
    ref,
    no: ticketNo(t) || null,
    title: t.title,
    state: asking ? 'asking' : state,
    ticket_id: t.id,
    session_id: null,
    mark: t.currentRound,
    ...(asking ? { about: await aboutOf(tx, asking) } : {}),
    ...child,
  };
}

async function ticketOf(tx: Tx, id: string): Promise<Ticket | null> {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, id));
  return t ? standing(tx, t) : null;
}

/** 不做了，是因为并到了别的那件里（第 35 条）；看不到那件的只说不做了 */
const movedOn = (
  item: Pick<ItemNow, 'ref' | 'no' | 'title' | 'mark'> & { left?: AiMergeLeft | null },
  to: Merged | null,
): ItemNow => {
  const { left, ...x } = item;
  return {
    ...x,
    state: 'dropped',
    ticket_id: null,
    session_id: null,
    ...(to ? { merged: to.into, into: to.ref } : {}),
    ...(left ? { left } : {}),
  };
};

/** 这张单和别的合成一件做了（不是同一个问题）：说它并到了哪，不跟着留下的那张说 */
async function togetherNow(tx: Tx, ticketId: string): Promise<Ticket | null> {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId));
  return t?.deletedAt && (t.contextMeta as { together?: boolean }).together ? t : null;
}

async function ofTask(tx: Tx, ref: AiOpenedRef, x: Task): Promise<ItemNow | null> {
  const mark = await lastSaid(tx, x.sessionId);
  const at = { ref, title: x.title, mark, left: x.task.mergeLeft };
  const gone = x.task.workItemId ? await togetherNow(tx, x.task.workItemId) : null;
  if (gone)
    return movedOn(
      { ...at, no: ticketNo(gone) || null, title: gone.title },
      await ticketMerged(tx, gone.id),
    );
  if (x.task.mergeInto && x.task.status === 'cancelled')
    return movedOn({ ...at, no: null }, await taskMerged(tx, x.task));
  const t = x.task.workItemId ? await ticketOf(tx, x.task.workItemId) : null;
  if (x.task.workItemId && !t) return null;
  const now = t && (await ofTicket(tx, ref, t));
  // 对话里开的任务不带着单子往下走，单子还没动静时照任务自己的算，不然它做完、停下来问都没人说
  if (now && now.state !== 'working') return now;
  const own = OF_TASK[x.state];
  // 它自己在问人时先说它的；只是说完话闲着的，看拆出来的有没有停下
  const child =
    x.task.status === 'active' && (own === 'working' || (own === 'asking' && !needsPerson(x)))
      ? await ofChild(tx, [x.task.id])
      : null;
  return {
    ...planOf(x),
    ref,
    no: now?.no ?? null,
    title: now?.title ?? x.title,
    state: own,
    ticket_id: now?.ticket_id ?? null,
    session_id: x.sessionId,
    mark,
    ...child,
  };
}

/** 还没有单的问题：在找代码，或者停下来问；交给别人去看的，问的不是他 */
function requestState(r: RequestRow): AiOpenedState {
  if (r.deletedAt || r.status === 'archived') return 'dropped';
  const asks = r.status === 'asking' || r.status === 'waiting';
  return asks && (!r.askedUserId || r.askedUserId === r.createdBy) ? 'asking' : 'working';
}

/** 合走以前它是哪张单；留在哪台电脑上的改动也一起说 */
async function wasTicket(tx: Tx, r: RequestRow) {
  const [t] = r.movedFromTicketId
    ? await tx.select().from(tickets).where(eq(tickets.id, r.movedFromTicketId))
    : [];
  return {
    no: (t && ticketNo(t)) || null,
    title: t?.title ?? requestTitle(r, await filesOf(tx, r.id)),
    left: (t?.contextMeta as { merge_left?: AiMergeLeft } | undefined)?.merge_left ?? null,
  };
}

async function ofRequest(tx: Tx, ref: AiOpenedRef, r: RequestRow): Promise<ItemNow | null> {
  const [first] = r.joinedTo
    ? await tx.select().from(ticketRequests).where(eq(ticketRequests.id, r.joinedTo))
    : [r];
  if (!r.deletedAt && r.same?.together && first?.ticketId)
    return movedOn(
      {
        ref,
        ...(await wasTicket(tx, r)),
        mark: r.askedCount,
      },
      await ticketMerged(tx, first.ticketId),
    );
  if (!r.deletedAt && first?.ticketId) {
    const t = await ticketOf(tx, first.ticketId);
    return t && ofTicket(tx, ref, t);
  }
  return {
    ref,
    no: null,
    title: requestTitle(r, await filesOf(tx, r.id)),
    state: requestState(r),
    ticket_id: null,
    session_id: null,
    mark: r.askedCount,
  };
}

/** 这几件事现在怎么样，以这个事务的人看得到的为准；看不到的、没有了的不在结果里（第 1 条） */
export async function itemStates(tx: Tx, refs: AiOpenedRef[]): Promise<Map<string, ItemNow>> {
  const ids = (type: AiOpenedRef['type']) => refs.flatMap((r) => (r.type === type ? [r.id] : []));
  const [tasks, requests] = [ids('task'), ids('request')];
  const byTicket = ids('ticket');
  const out: (ItemNow | null)[] = [];
  if (tasks.length)
    for (const x of await tasksNow(tx, inArray(aiTasks.id, tasks)))
      out.push(await ofTask(tx, { type: 'task', id: x.task.id }, x));
  if (requests.length)
    for (const r of await tx
      .select()
      .from(ticketRequests)
      .where(inArray(ticketRequests.id, requests)))
      out.push(await ofRequest(tx, { type: 'request', id: r.id }, r));
  for (const id of byTicket) {
    const t = await ticketOf(tx, id);
    if (t) out.push(await ofTicket(tx, { type: 'ticket', id }, t));
  }
  return new Map(out.flatMap((x) => (x ? [[refKey(x.ref), x]] : [])));
}

/** 做完了要一起说的：它替人定了哪几处，什么没做、没测（§17.15 第 7 条）；交出来的那一轮记着，没有单的任务看它自己说的 */
async function handedOver(tx: Tx, x: ItemNow): Promise<Pick<AiReportItem, 'decided' | 'not_done'>> {
  const over = x.state === 'ready' || x.state === 'done';
  if (x.merged || (!over && !(x.state === 'asking' && !x.ticket_id))) return {};
  const [round] =
    over && x.ticket_id
      ? await tx
          .select({ card: rounds.deliveryPayload })
          .from(rounds)
          .where(and(eq(rounds.ticketId, x.ticket_id), isNotNull(rounds.deliveryPayload)))
          .orderBy(desc(rounds.roundNo))
          .limit(1)
      : [];
  const card = round?.card as DeliveryCard | undefined;
  const decided = card?.decisions ?? (x.ref.type === 'task' ? await decisionsOf(tx, x.ref.id) : []);
  const notDone = card?.not_done ?? [];
  return {
    ...(decided.length
      ? { decided: decided.map(({ question, chose }) => ({ question, chose })) }
      : {}),
    ...(notDone.length ? { not_done: notDone } : {}),
  };
}

// ---------- 登记的等待 ----------

type Wait = typeof commitments.$inferSelect;
/** 等几件事的写在 target 里的 */
export interface WaitTarget {
  refs: AiOpenedRef[];
  until: AiWaitUntil;
}
export const waitRefs = (w: Wait): AiOpenedRef[] =>
  w.kind === 'items' ? (w.target as WaitTarget).refs : [];

const REACHED: Record<AiWaitUntil, readonly AiOpenedState[]> = {
  ready: ['ready', 'approved', 'done'],
  approved: ['approved', 'done'],
  usable: ['done'],
};

/**
 * 等的几件里有并走了的，换成等留下的那件（第 35 条），没换的是 null。留下的是张单时，等做完的先看对话给它开的任务，和
 * 登记时一样；换完两个是同一件的只留一个。看不到留下的那件的不换
 */
function keptRefs(w: Wait, now: Map<string, ItemNow>): AiOpenedRef[] | null {
  const refs = waitRefs(w);
  const kept = (r: AiOpenedRef): AiOpenedRef => {
    const x = now.get(refKey(r));
    const ticket = r.type === 'ticket' ? x?.ticket_id : x?.merged?.ticket_id;
    if (!ticket || ticket === r.id) return x?.into ?? r;
    const task =
      (w.target as WaitTarget).until === 'ready'
        ? [...now.values()].findLast((y) => y.ref.type === 'task' && y.ticket_id === ticket)
        : undefined;
    return task?.ref ?? { type: 'ticket', id: ticket };
  };
  const next = new Map(refs.map(kept).map((r) => [refKey(r), r]));
  return refs.every((r) => next.has(refKey(r))) ? null : [...next.values()];
}

/** 这条等待该结束了没有，是哪一种；停下来问人、卡住的接着等，那件自己会说（第 20 条） */
function waitOver(w: Wait, now: Map<string, ItemNow>, at: Date): AiReportWait['result'] | null {
  const due = w.dueAt <= at;
  if (w.kind === 'time') return due ? 'met' : null;
  const states = waitRefs(w).map((r) => now.get(refKey(r))?.state);
  if (states.some((s) => !s || s === 'dropped')) return 'broken';
  const { until } = w.target as WaitTarget;
  if (states.every((s) => REACHED[until].includes(s!))) return 'met';
  return due ? 'expired' : null;
}

// ---------- 定时看一遍 ----------

/** 这段对话现在插不进去：正在说话、等确认，或者还有没读的输入；空着的答它的写入单位 */
async function freeSession(tx: Tx, sessionId: string): Promise<string | null> {
  const [s] = await tx
    .select({
      durable: aiSessions.durableSessionId,
      view: aiSessionViews.view,
      queued: sql<boolean>`exists (select 1 from ai_inbox i
        where i.session_id = ${aiSessions.id} and i.status = 'queued')`,
    })
    .from(aiSessions)
    .leftJoin(aiSessionViews, eq(aiSessionViews.sessionId, aiSessions.id))
    .where(eq(aiSessions.id, sessionId));
  const view = s?.view as AiSessionView | null | undefined;
  return s && !s.queued && !view?.turn && !view?.queued.length ? s.durable : null;
}

/**
 * 这段项目对话读不到了，就是人离开了那个项目（§17.16 第 3 条）：登记的等待取消。开过的事都留着，回来了再说。
 * 对话那一行这时在数据库里就看不到，所以放开项目范围去改
 */
const dropWaits = (tx: Tx, sessionId: string) =>
  withAllProjects(tx, () =>
    tx
      .update(commitments)
      .set({ status: 'cancelled', endedAt: sql`now()` as never, updatedAt: sql`now()` as never })
      .where(and(eq(commitments.sessionId, sessionId), eq(commitments.status, 'waiting'))),
  );

/** 因为交过来的话开的那几件：在交过来的那段对话里写一行，不叫 AI 回答（§17.16 第 14 条）；答要叫醒的写入单位 */
async function tellHandedFrom(
  tx: Tx,
  here: typeof aiSessions.$inferSelect,
  told: { row: typeof aiOpenedItems.$inferSelect; item: ItemNow }[],
): Promise<string[]> {
  const handed = told.filter((x) => x.row.handoffId);
  const project = handed.length && here.projectId ? await seenProject(tx, here.projectId) : null;
  if (!project) return [];
  const wake: string[] = [];
  const from = await tx
    .select({ id: aiHandoffs.id, sessionId: aiSessions.id, durable: aiSessions.durableSessionId })
    .from(aiHandoffs)
    .innerJoin(aiSessions, eq(aiSessions.id, aiHandoffs.fromSessionId))
    .where(
      and(
        inArray(
          aiHandoffs.id,
          handed.map((x) => x.row.handoffId!),
        ),
        isNull(aiSessions.deletedAt),
      ),
    );
  for (const { sessionId, durable } of new Map(from.map((f) => [f.sessionId, f])).values()) {
    const ids = from.flatMap((f) => (f.sessionId === sessionId ? [f.id] : []));
    const mine = handed.filter((x) => ids.includes(x.row.handoffId!));
    const report: AiReport = {
      items: mine.map((x) => reportLine(x.item)),
      wait: null,
      brief: true,
      project: { ...project, session_id: here.id },
    };
    const [{ row, item }] = mine as [(typeof mine)[number]];
    await postAiInbox(tx, {
      sessionId,
      kind: 'record',
      clientMsgId: toldId('brief', row.id, item),
      payload: { report },
    });
    wake.push(durable);
  }
  return wake;
}

/** 看一段对话开的事和登记的等待；答要叫醒的写入单位 */
async function reportOne(tx: Tx, sessionId: string): Promise<string[]> {
  // 别的进程正在看这段对话：让它看，两样才合得成一条
  const { rows: lock } = await tx.execute<{ mine: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtext('cc:report'), hashtext(${sessionId})) as mine`,
  );
  if (!lock[0]!.mine) return [];
  const [here] = await tx.select().from(aiSessions).where(eq(aiSessions.id, sessionId));
  if (!here) {
    await dropWaits(tx, sessionId);
    return [];
  }
  // 项目只是删了的先不动，恢复以后接着看
  if (here.projectId && !(await seenProject(tx, here.projectId))) return [];
  const rows = await tx
    .select()
    .from(aiOpenedItems)
    .where(and(eq(aiOpenedItems.sessionId, sessionId), isNull(aiOpenedItems.closedAt)))
    .orderBy(asc(aiOpenedItems.createdAt), asc(aiOpenedItems.id))
    .for('update', { skipLocked: true });
  const waits = await tx
    .select()
    .from(commitments)
    .where(and(eq(commitments.sessionId, sessionId), eq(commitments.status, 'waiting')))
    .orderBy(asc(commitments.createdAt), asc(commitments.id))
    .for('update', { skipLocked: true });
  const durable = rows.length || waits.length ? await freeSession(tx, sessionId) : null;
  if (!durable) return [];
  const wake: string[] = [];
  const refOf = (r: (typeof rows)[number]) => ({ type: r.refType, id: r.refId }) as AiOpenedRef;
  const now = await itemStates(tx, [...rows.map(refOf), ...waits.flatMap(waitRefs)]);
  for (const w of waits) {
    const refs = keptRefs(w, now);
    if (!refs) continue;
    w.target = { ...(w.target as WaitTarget), refs };
    await tx
      .update(commitments)
      .set({ target: w.target, updatedAt: sql`now()` as never })
      .where(eq(commitments.id, w.id));
    const more = refs.filter((r) => !now.has(refKey(r)));
    for (const [k, x] of await itemStates(tx, more)) now.set(k, x);
  }
  // 一条里只说一条等待，几条一起到的，下一遍说下一条
  const at = new Date();
  const over = waits.flatMap((w) => {
    const result = waitOver(w, now, at);
    return result ? [{ w, result }] : [];
  })[0];
  if (over)
    await tx
      .update(commitments)
      .set({ status: over.result, endedAt: sql`now()` as never, updatedAt: sql`now()` as never })
      .where(eq(commitments.id, over.w.id));
  /** 只查和分派的对话：不是等到了的只写一行，不叫 AI 回答 */
  const notes = onlyNotes(here.kind);
  const told: { row: (typeof rows)[number]; item: ItemNow }[] = [];
  for (const r of rows) {
    const x = now.get(refKey(refOf(r)));
    const at = { updatedAt: sql`now()` };
    const save = (set: Partial<typeof aiOpenedItems.$inferInsert>) =>
      tx
        .update(aiOpenedItems)
        .set({ ...set, ...at })
        .where(eq(aiOpenedItems.id, r.id));
    if (!x) {
      await save({ closedAt: sql`now()` as never });
      continue;
    }
    // 认出是哪个项目、建了单：交到那个项目的对话里，以后那边说（§17.16 第 15 条）
    if (notes && r.refType === 'request' && x.ticket_id) {
      const to = await movePlaced(tx, here, r, x.ticket_id);
      if (to) {
        wake.push(to);
        continue;
      }
    }
    const about = x.about ?? null;
    if (x.state === r.state && x.mark === r.mark && about === r.about) continue;
    const tell = TELLS.includes(x.state);
    if (tell && told.length >= AT_ONCE) continue;
    if (tell) told.push({ row: r, item: x });
    // 它不用再看了，接着看留下的那件
    if (tell && x.into)
      await noteOpened(tx, r.workspaceId, sessionId, x.into, { handoffId: r.handoffId });
    await save({
      state: x.state,
      mark: x.mark,
      about,
      ...(tell ? { reportedAt: sql`now()` as never } : {}),
      ...(OVER.includes(x.state) ? { closedAt: sql`now()` as never } : {}),
    });
  }
  const [first] = told;
  if (!first && !over) return wake;
  wake.push(...(await tellHandedFrom(tx, here, told)));
  // 等的每一件现在到哪了都写上；看不到的不写
  const waited = over ? waitRefs(over.w).flatMap((r) => now.get(refKey(r)) ?? []) : [];
  // 提的问题和给它的单开的任务，是同一张单：只写一行
  const once = new Map(
    [...waited, ...told.map((x) => x.item)].map((x) => [
      `${x.ticket_id ?? refKey(x.ref)} ${x.state}`,
      x,
    ]),
  );
  const items: AiReportItem[] = [];
  for (const x of once.values()) items.push({ ...reportLine(x), ...(await handedOver(tx, x)) });
  const report: AiReport = {
    items,
    wait: over ? { id: over.w.id, next: over.w.next, result: over.result } : null,
    ...(notes && !over ? { brief: true as const } : {}),
  };
  await postAiInbox(tx, {
    sessionId,
    kind: report.brief ? 'record' : 'material',
    clientMsgId: over ? `wait:${over.w.id}` : toldId('report', first!.row.id, first!.item),
    payload: { report },
  });
  return [...wake, durable];
}

/** cc-sys 定时调用。一段对话一个事务，以对话主人的身份看；一段出错不耽误别的 */
export async function runReports(
  db: Db,
  s: ReportSettings,
  waker?: AiWaker,
  onError?: (e: unknown) => void,
): Promise<void> {
  const { rows } = await db.pool.query<{
    workspace_id: string;
    session_id: string;
    user_id: string;
  }>('select * from sys_ai_opened_sessions($1)', [s.keepDays]);
  const scan = async () => {
    for (let x = rows.pop(); x; x = rows.pop()) {
      const { workspace_id: workspaceId, session_id: sessionId, user_id: userId } = x;
      try {
        const wake = await withWorkspaceTx(
          db,
          { userId, workspaceId, clientSource: 'system_sync' },
          (tx) => reportOne(tx, sessionId),
        );
        for (const durable of wake) waker?.wake(durable);
      } catch (e) {
        onError?.(e);
      }
    }
  };
  await Promise.all(Array.from({ length: SCANS }, scan));
}
