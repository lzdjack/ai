// 登记等待（docs/10 §17.13 第 17～23 条）：「这三件都好了再发测试」「明天上午提醒我」。这里登记、取消、列出来；到没到由
// cc-sys 和自动回报同一遍看（opened-item-service.ts）。一条等待属于一段对话，只有对话的主人看得到。
import { isTalk, type AiOpenedRef, type AiWait, type AiWaitList } from '@cloudcraft/core-protocol';
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { aiOpenedItems, aiSessions, commitments } from '../db/schema/index.ts';
import { NotFoundError } from '../db/write.ts';
import { inSeenProject } from '../repo/ai-session-repo.ts';
import { ticketNamed } from './assistant-tools.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { tr } from './i18n.ts';
import { prefsOf } from './notify-service.ts';
import {
  itemStates,
  refKey,
  waitRefs,
  type ItemNow,
  type WaitTarget,
} from './opened-item-service.ts';

/** 部署配置（CC_AI_WAIT_*）：没说等多久时等多少小时、最长多少小时、一段对话最多几条 */
export interface WaitSettings {
  defaultHours: number;
  maxHours: number;
  perSession: number;
}
export const DEFAULT_WAIT_SETTINGS: WaitSettings = {
  defaultHours: 24,
  maxHours: 168,
  perSession: 10,
};

export interface NewWait {
  /** 确认卡上还不知道是哪段对话的为空，登记时一定有 */
  sessionId: string | null;
  items?: string[] | undefined;
  until?: WaitTarget['until'] | undefined;
  at?: string | undefined;
  next: string;
  dueAt?: string | undefined;
}
/** 算好了的一条：等哪几件、现在各到哪了、等到什么时候 */
export interface PlannedWait {
  items: ItemNow[];
  target: WaitTarget | { at: string };
  dueAt: Date;
}

const HOUR = 3_600_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const badArgs = (problem: string) =>
  new ApiFailure(400, 'action.bad_args', { problems: [problem] });

/** 这段对话开过的事，完了的也算 */
async function openedHere(tx: Tx, sessionId: string): Promise<ItemNow[]> {
  const rows = await tx
    .select({ type: aiOpenedItems.refType, id: aiOpenedItems.refId })
    .from(aiOpenedItems)
    .where(eq(aiOpenedItems.sessionId, sessionId))
    .orderBy(asc(aiOpenedItems.createdAt), asc(aiOpenedItems.id));
  return [...(await itemStates(tx, rows as AiOpenedRef[])).values()];
}

/** 说的是哪一件：编号、这段对话里开的任务的名字、单号 */
async function itemSaid(tx: Tx, here: ItemNow[], name: string): Promise<ItemNow> {
  const said = name.trim();
  if (UUID.test(said)) {
    const id = said.toLowerCase();
    const found = await itemStates(tx, [
      { type: 'task', id },
      { type: 'request', id },
      { type: 'ticket', id },
    ]);
    const [x] = found.values();
    if (x) return x;
  }
  const byTitle = here.findLast((x) => !x.ticket_id && x.title === said);
  if (byTitle) return byTitle;
  const ref: AiOpenedRef = { type: 'ticket', id: (await ticketNamed(tx, said)).id };
  return (await itemStates(tx, [ref])).get(refKey(ref))!;
}

/**
 * 记哪一个：等做完的，这段对话给那张单开过任务就看任务，单子自己可能一直没动静；等通过、等能用的只有单子才有
 */
async function waitedFor(
  tx: Tx,
  here: ItemNow[],
  x: ItemNow,
  until: WaitTarget['until'],
): Promise<ItemNow> {
  if (until !== 'ready' && !x.ticket_id && x.ref.type === 'task')
    throw new ApiFailure(409, 'wait.no_release', {
      title: x.title,
      problems: [`"${x.title}" has no ticket, so it can only be waited for until ready`],
    });
  if (!x.ticket_id) return x;
  const task =
    until === 'ready'
      ? here.findLast((h) => h.ref.type === 'task' && h.ticket_id === x.ticket_id)
      : undefined;
  if (task) return task;
  const ref: AiOpenedRef = { type: 'ticket', id: x.ticket_id };
  return (await itemStates(tx, [ref])).get(refKey(ref))!;
}

/** 只有和人说话的对话能登记，条数有上限 */
async function roomIn(tx: Tx, sessionId: string, max: number) {
  const [session] = await tx
    .select({ kind: aiSessions.kind })
    .from(aiSessions)
    .where(and(eq(aiSessions.id, sessionId), isNull(aiSessions.deletedAt)));
  if (!session || !isTalk(session.kind)) throw new NotFoundError();
  const [x] = await tx
    .select({ n: count() })
    .from(commitments)
    .where(and(eq(commitments.sessionId, sessionId), eq(commitments.status, 'waiting')));
  if (x!.n >= max) throw new ApiFailure(409, 'wait.too_many', { max });
}

/** 没说等多久时等多少小时 */
export const defaultHours = (s: WaitSettings) => Math.min(s.defaultHours, s.maxHours);

/** 登记以前先算好；等不了的抛出原因 */
export async function plannedWait(tx: Tx, w: NewWait, s: WaitSettings): Promise<PlannedWait> {
  if (w.sessionId) await roomIn(tx, w.sessionId, s.perSession);
  if (!w.items === !w.at) throw badArgs('give either items or at');
  if (w.items && !w.until) throw badArgs('items needs until');
  if (w.at && (w.until || w.dueAt)) throw badArgs('at goes without until and due_at');

  const now = Date.now();
  const end = w.at ?? w.dueAt;
  const dueAt = end ? new Date(end) : new Date(now + defaultHours(s) * HOUR);
  if (+dueAt <= now) throw new ApiFailure(409, 'wait.past');
  if (+dueAt > now + s.maxHours * HOUR)
    throw new ApiFailure(409, 'wait.too_long', {
      hours: s.maxHours,
      problems: [
        `a wait lasts at most ${s.maxHours} hours; for something later offer a routine (create_routine)`,
      ],
    });
  if (!w.items) return { items: [], target: { at: dueAt.toISOString() }, dueAt };
  const until = w.until!;
  const here = w.sessionId ? await openedHere(tx, w.sessionId) : [];
  const items = new Map<string, ItemNow>();
  for (const name of w.items) {
    const it = await waitedFor(tx, here, await itemSaid(tx, here, name), until);
    items.set(refKey(it.ref), it);
  }
  const all = [...items.values()];
  return { items: all, target: { refs: all.map((i) => i.ref), until }, dueAt };
}

export async function createWait(
  tx: Tx,
  workspaceId: string,
  w: { sessionId: string; next: string; entryId: number | null },
  p: PlannedWait,
) {
  const [row] = await tx
    .insert(commitments)
    .values({
      workspaceId,
      sessionId: w.sessionId,
      kind: p.items.length ? 'items' : 'time',
      target: p.target,
      next: w.next,
      saidEntryId: w.entryId,
      dueAt: p.dueAt,
    })
    .returning({ id: commitments.id });
  return row!.id;
}

/** 本人还在等的；给了对话就只看那一段 */
export const waitsOf = (tx: Tx, userId: string, sessionId?: string) =>
  tx
    .select({ w: commitments })
    .from(commitments)
    .innerJoin(aiSessions, eq(aiSessions.id, commitments.sessionId))
    .where(
      and(
        eq(aiSessions.ownerUserId, userId),
        inSeenProject,
        eq(commitments.status, 'waiting'),
        sessionId ? eq(commitments.sessionId, sessionId) : undefined,
      ),
    )
    .orderBy(asc(commitments.createdAt), asc(commitments.id))
    .then((rows) => rows.map((r) => r.w));

/** 取消一条；刚好已经结束的说没有了 */
export async function cancelWait(tx: Tx, id: string) {
  const done = await tx
    .update(commitments)
    .set({ status: 'cancelled', endedAt: sql`now()` as never, updatedAt: sql`now()` as never })
    .where(and(eq(commitments.id, id), eq(commitments.status, 'waiting')))
    .returning({ id: commitments.id });
  if (!done.length) throw new ApiFailure(404, 'wait.not_found');
}

const dto = (w: typeof commitments.$inferSelect): AiWait => ({
  id: w.id,
  until: w.kind === 'items' ? (w.target as WaitTarget).until : null,
  count: waitRefs(w).length,
  next: w.next,
  due_at: w.dueAt.toISOString(),
});

/** 一段对话还在等什么；别人的对话一样查不到 */
export const listWaits = (
  db: Db,
  who: { userId: string; workspaceId: string },
  sessionId: string,
): Promise<AiWaitList> =>
  inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const [s] = await tx
      .select({ id: aiSessions.id })
      .from(aiSessions)
      .where(
        and(
          eq(aiSessions.id, sessionId),
          eq(aiSessions.ownerUserId, who.userId),
          isNull(aiSessions.deletedAt),
          inSeenProject,
        ),
      );
    if (!s) throw new NotFoundError();
    return { items: (await waitsOf(tx, who.userId, sessionId)).map(dto) };
  });

/** 按本人的时区写 */
export async function whenText(tx: Tx, userId: string, at: Date) {
  const { timezone } = await prefsOf(tx, userId);
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(at);
}

/** 在等什么，和输入框上面那一行说的一样 */
export const waitText = async (tx: Tx, userId: string, p: Pick<PlannedWait, 'target' | 'dueAt'>) =>
  'at' in p.target
    ? tr('ai.wait.time', { at: await whenText(tx, userId, p.dueAt) })
    : tr(`ai.wait.${p.target.until}`, { n: p.target.refs.length });
