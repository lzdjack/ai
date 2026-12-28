// 本人自己的事（通知、账号）和页面布局：准备好数据，页面上的按钮怎么点。
import { withWorkspaceTx } from '../../src/db/client.ts';
import { notifications } from '../../src/db/schema/index.ts';
import { notify } from '../../src/service/notify-service.ts';
import type { Ready, Stage } from './action-stages.ts';

const unread = (titles: string[]) => (x: Ready) =>
  withWorkspaceTx(x.db, x.s, async (tx, ctx) => {
    for (const title of titles)
      await notify(tx, ctx, x.s.userId, { eventType: 'ticket_assigned', dedupeKey: title, title });
    for (const n of await tx.select().from(notifications)) x.picked.set(n.title, n.id);
  });

export const ME_STAGES: Record<string, Stage> = {
  'me.read_notices': {
    own: true,
    ready: unread(['商城的单修好了', '有一张单等你审核']),
    press: async ({ args, id }) => ({
      url: args.notice ? `/notifications/${id(args.notice)}/read` : '/notifications/read-all',
    }),
  },
  'me.test_notice': { own: true, press: async () => ({ url: '/notifications/test' }) },
  'me.notify_settings': {
    own: true,
    press: async ({ args }) => ({
      method: 'PUT',
      url: '/notify-settings',
      body: {
        ...args,
        ...(args.kinds
          ? {
              kinds: (args.kinds as { key: string }[]).map((k) => ({
                ...k,
                key: { 接到新单: 'new_ticket', 测试结果: 'test_result' }[k.key],
              })),
            }
          : {}),
      },
    }),
    // 全是默认值的那一行，和没有这一行是一回事
    now: `select to_jsonb(n) - '{id,rev,created_at,updated_at}'::text[] as row from notify_settings n
      where workspace_id = $1 and deleted_at is null and (timezone is not null or dnd_enabled
        or dnd_start <> '22:00' or dnd_end <> '08:00' or digest_hour <> 18
        or burst_window_sec <> 300 or kinds <> '{}')`,
  },
};
