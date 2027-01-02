// 修单只发两种通知（docs/06 §16.20.1 U10）：「修好了，等你看」和「停下了，缺 ×××」。同一个人 30 分钟内的合成一条
// （「修好 5 张，等你看」）；AI 自己定的、先没做的不单独通知，看结果时一起看。
import type { IntakeItem } from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import { withAllProjects, type ActorCtx, type Tx } from '../db/client.ts';
import { ticketAssignees, ticketRequests, tickets, users } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { reportsOf, type RequestRow } from '../repo/request-repo.ts';
import { tr } from './i18n.ts';
import { peopleOf } from './intake-service.ts';
import { notify } from './notify-service.ts';
import { filesOf, masked, requestTitle } from './request-ticket.ts';
import { canSeeProject } from './ticket-owner.ts';
import { releaseFacts, ticketNo } from './ticket-service.ts';

const MERGE_SEC = 30 * 60;

export interface NoticeTicket {
  id: string;
  no: string | null;
  title: string;
  priority: string;
}

const about = (t: NoticeTicket) => ({ refType: 'ticket', refId: t.id, mergeSec: MERGE_SEC });

/** 修好了，等你看；没过的检查、不用改代码的在标题里说 */
export const tellRoundDelivered = (
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  o: { ticket: NoticeTicket; roundId: string; failed: number; noCode: boolean },
) =>
  notify(tx, ctx, userId, {
    ...about(o.ticket),
    eventType: 'round_delivered',
    dedupeKey: `round_delivered:${o.roundId}`,
    title: tr(
      o.noCode
        ? 'notify.round_diagnosed.title'
        : o.failed
          ? 'notify.round_delivered_unchecked.title'
          : 'notify.round_delivered.title',
      { no: ticketNo(o.ticket), n: o.failed },
    ),
    body: o.ticket.title,
  });

// ---------- 告诉说过这个问题的每个人（docs/06 §16.22 第 27、28 条） ----------

type Ticket = typeof tickets.$inferSelect;
/** 引他的话最多几个字：再长，手机上两行放不下，截掉的正好是后面的「修好了，能用了」 */
const WORDS = 16;

/** 他自己说的那句话；收来的是原单的标题和正文 */
export function wordsOf(r: RequestRow): string {
  const item = r.item as IntakeItem | null;
  return item ? [masked(item.title), r.text].filter(Boolean).join('\n') : r.text;
}

/** 他用得上了没有：发到正式环境了；没有正式环境的，合回主分支了；或者人点了修复完成 */
export async function isUsable(tx: Tx, t: Ticket): Promise<boolean> {
  if (t.deletedAt) return false;
  if (t.status === 'done') return t.closeReason !== 'cancelled';
  return t.status === 'approved' && (await releaseFacts(tx, t.id)).delivered;
}

/** 这条是谁说的：成员本人；收来的看原单上的人对应哪个成员，对不上就没人可告诉 */
async function authorOf(tx: Tx, r: RequestRow): Promise<string | null> {
  if (r.origin !== 'collect') return r.createdBy;
  const item = r.item as IntakeItem | null;
  if (!item || !r.connectorId) return null;
  return (await peopleOf(tx, r.connectorId, item.testers)).found[0] ?? null;
}

/** 每个人一条，写过的不再写；同一个人说过几遍也只有一条 */
async function tellAuthors(
  tx: Tx,
  ctx: ActorCtx,
  t: Ticket,
  told: 'usable' | 'dropped',
  except: string[],
  spec: (userId: string, title: string) => Promise<{ title: string; body?: string }>,
) {
  const done = new Set(except);
  for (const r of await reportsOf(tx, t.id)) {
    if (r.same?.told || r.same?.recalled_at) continue;
    const who = await authorOf(tx, r);
    if (who && !done.has(who)) {
      done.add(who);
      const title = requestTitle(r, await filesOf(tx, r.id));
      await notify(tx, ctx, who, {
        eventType: told === 'usable' ? 'request_fixed' : 'request_dropped',
        dedupeKey: `${told === 'usable' ? 'request_fixed' : 'request_dropped'}:${r.id}`,
        refType: 'request',
        refId: r.id,
        ...(await spec(who, title.length > WORDS ? `${title.slice(0, WORDS)}…` : title)),
      });
    }
    await updateRow(tx, ctx, ticketRequests, r.id, { same: { ...r.same, told } } as never);
  }
}

/** 真能用了才说，不提前到审核通过；修复人自己看着发的，不用告诉。哪一步之后都可以调，没到就什么都不做 */
export function tellUsable(tx: Tx, ctx: ActorCtx, ticketId: string) {
  return withAllProjects(tx, async () => {
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId));
    if (!t || !(await isUsable(tx, t))) return;
    const fixers = await tx
      .select({ id: ticketAssignees.userId })
      .from(ticketAssignees)
      .where(and(eq(ticketAssignees.ticketId, t.id), isNull(ticketAssignees.deletedAt)));
    const noCode = t.closeReason === 'no_code_fix';
    await tellAuthors(
      tx,
      ctx,
      t,
      'usable',
      fixers.map((f) => f.id),
      async (userId, title) => ({
        title: tr(noCode ? 'notify.request_fixed.no_code' : 'notify.request_fixed.title', {
          title,
          kind: t.kind,
        }),
        ...((await canSeeProject(tx, userId, t.projectId))
          ? { body: tr(noCode ? 'notify.request_fixed.body_no_code' : 'notify.request_fixed.body') }
          : {}),
      }),
    );
  });
}

/** 不修了：谁取消的、为什么，只写给看得到这张单的人 */
export function tellDropped(
  tx: Tx,
  ctx: ActorCtx,
  t: Ticket,
  o: { by: string; reason: string | null },
) {
  return withAllProjects(tx, async () => {
    const [who] = await tx
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, o.by));
    await tellAuthors(tx, ctx, t, 'dropped', [o.by], async (userId, title) => ({
      title: tr('notify.request_dropped.title', { title }),
      ...((await canSeeProject(tx, userId, t.projectId))
        ? {
            body: tr(
              o.reason ? 'notify.request_dropped.body_reason' : 'notify.request_dropped.body',
              { name: who?.name ?? '', reason: o.reason ?? '' },
            ),
          }
        : {}),
    }));
  });
}

/** 先看计划的：写好了，等他点头（docs/10 §17.15） */
export const tellPlanReady = (
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  o: { ticket: NoticeTicket; key: string },
) =>
  notify(tx, ctx, userId, {
    ...about(o.ticket),
    eventType: 'round_needs_help',
    dedupeKey: o.key,
    title: tr('notify.plan_ready.title', { no: ticketNo(o.ticket) }),
    body: o.ticket.title,
  });

/** 停下了：缺什么（问人的）或为什么（接不上的） */
export const tellRoundStopped = (
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  o: { ticket: NoticeTicket; key: string } & ({ missing: string } | { reason: string }),
) =>
  notify(tx, ctx, userId, {
    ...about(o.ticket),
    eventType: 'round_needs_help',
    dedupeKey: o.key,
    title:
      'missing' in o
        ? tr('notify.round_stopped_missing.title', {
            no: ticketNo(o.ticket),
            missing: o.missing.slice(0, 80),
          })
        : tr('notify.round_needs_help.title', { no: ticketNo(o.ticket) }),
    body: 'missing' in o ? o.ticket.title : `${o.ticket.title} · ${o.reason}`,
    // a P1 ticket blocked goes through do-not-disturb (06 §3.7 D10)
    severity: o.ticket.priority === 'P1' ? 'critical' : 'normal',
  });
