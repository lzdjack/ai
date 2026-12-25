// 模型账户没额度了（docs/06 §16.20.1 U11）：要人去充值，所以告诉能管模型设置的人，一回只说一次；充上了、任务又做起来
// 了，这条通知跟着办完。
import type { ActorCtx, Orm, Tx } from '../db/client.ts';
import { tr } from './i18n.ts';
import { membersWith } from './iam-service.ts';
import { notify, settleModelNotices } from './notify-service.ts';

/** `since`：这一回从什么时候开始的，几个任务前后脚停下只算一回 */
export async function tellNoCredit(
  tx: Tx | Orm,
  ctx: ActorCtx,
  o: { since: number; everyMs: number },
) {
  for (const userId of await membersWith(tx as Tx, 'core:workspace:manage'))
    await notify(tx as Tx, ctx, userId, {
      eventType: 'model_no_credit',
      dedupeKey: `model_no_credit:${o.since}`,
      refType: 'model',
      refId: ctx.workspaceId,
      title: tr('notify.model_no_credit.title'),
      body: tr('notify.model_no_credit.body', {
        n: Math.max(1, Math.round(o.everyMs / 60_000)),
      }),
    });
}

export const settleNoCredit = (tx: Tx | Orm, ctx: ActorCtx) => settleModelNotices(tx as Tx, ctx);
