// 修单只发两种通知（docs/06 §16.20.1 U10）：「修好了，等你看」和「停下了，缺 ×××」。同一个人 30 分钟内的合成一条
// （「修好 5 张，等你看」）；AI 自己定的、先没做的不单独通知，看结果时一起看。
import type { ActorCtx, Tx } from '../db/client.ts';
import { tr } from './i18n.ts';
import { notify } from './notify-service.ts';
import { ticketNo } from './ticket-service.ts';

const MERGE_SEC = 30 * 60;

export interface NoticeTicket {
  id: string;
  seqNo: number | null;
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
      { no: ticketNo(o.ticket.seqNo), n: o.failed },
    ),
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
            no: ticketNo(o.ticket.seqNo),
            missing: o.missing.slice(0, 80),
          })
        : tr('notify.round_needs_help.title', { no: ticketNo(o.ticket.seqNo) }),
    body: 'missing' in o ? o.ticket.title : `${o.ticket.title} · ${o.reason}`,
    // a P1 ticket blocked goes through do-not-disturb (06 §3.7 D10)
    severity: o.ticket.priority === 'P1' ? 'critical' : 'normal',
  });
