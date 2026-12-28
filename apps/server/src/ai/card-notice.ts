// 确认卡的通知（docs/06 §16.10、§3.7 D10）：和卡同一事务写，铃铛、桌面提醒和手机推送都走通知那一套。
// 锁屏谁都看得到，所以只说是哪一类动作：不带工具参数、AI 的话和话题标题，具体内容解锁后在卡上看。
import type { AiActionTier } from '@cloudcraft/core-protocol';
import type { ActorCtx, Orm, Tx } from '../db/client.ts';
import { tr } from '../service/i18n.ts';
import { notify, readNoticesByKey } from '../service/notify-service.ts';

const keyOf = (approvalId: string) => `ai_card:${approvalId}`;
const ctxOf = (workspaceId: string): ActorCtx => ({
  workspaceId,
  actorUserId: null,
  clientSource: 'ai',
});

export interface CardNotice {
  approvalId: string;
  workspaceId: string;
  sessionId: string;
  tier: AiActionTier;
  mobileAllowed: boolean;
  ttlMs: number;
  /** 能批的人，只告诉他们 */
  eligible: string[];
}

/** 出了一张要人看的卡：告诉能批的人。一张卡一人一条，重跑也不会再发 */
export async function tellCard(tx: Tx | Orm, c: CardNotice) {
  const what = tr(`notify.ai_card.${c.tier}`);
  const minutes = Math.max(1, Math.round(c.ttlMs / 60_000));
  const body = !c.mobileAllowed
    ? tr('notify.ai_card.on_pc', { what })
    : minutes >= 60
      ? tr('notify.ai_card.hours', { what, n: Math.round(minutes / 60) })
      : tr('notify.ai_card.minutes', { what, n: minutes });
  for (const userId of c.eligible)
    await notify(tx as Tx, ctxOf(c.workspaceId), userId, {
      eventType: 'ai_card',
      dedupeKey: keyOf(c.approvalId),
      title: tr('notify.ai_card.title'),
      body,
      refType: 'ai_session',
      refId: c.sessionId,
    });
}

const laterKeyOf = (o: { sessionId: string; callKey: string }) =>
  `ai_later:${o.sessionId}:${o.callKey}`;

/** 拿「给别人用」的钥匙说的、要主人点头的一件事：先没做，告诉主人去看。锁屏上同样不写是什么 */
export const tellLater = (
  tx: Tx | Orm,
  o: { workspaceId: string; ownerUserId: string; sessionId: string; callKey: string; key: string },
) =>
  notify(tx as Tx, ctxOf(o.workspaceId), o.ownerUserId, {
    eventType: 'ai_later',
    dedupeKey: laterKeyOf(o),
    title: tr('notify.ai_later.title'),
    body: tr('notify.ai_later.body', { key: o.key }),
    refType: 'ai_session',
    refId: o.sessionId,
  });

/** 主人放行了：那条通知跟着已读 */
export const settleLaterNotice = (
  tx: Tx | Orm,
  workspaceId: string,
  o: { sessionId: string; callKey: string },
) => readNoticesByKey(tx as Tx, ctxOf(workspaceId), [laterKeyOf(o)]);

/** 卡有了结论（批了、不批、过期、作废）：通知跟着已读，「待我处理」里不留 */
export const settleCardNotices = (tx: Tx | Orm, workspaceId: string, approvalIds: string[]) =>
  readNoticesByKey(tx as Tx, ctxOf(workspaceId), approvalIds.map(keyOf));
