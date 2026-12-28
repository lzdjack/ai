// 本人自己的事（通知、账号）和页面布局：准备好数据，页面上的按钮怎么点。
import type { LayoutSource } from '@cloudcraft/core-protocol';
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

/** 团队搭的一处存两版；团队看板准备演示空间时已经有一版 */
const stats = (label: string) => ({
  root: 'p',
  elements: {
    p: { type: 'page', props: {}, children: ['c'] },
    c: { type: 'card', props: {}, children: ['s'] },
    s: {
      type: 'stats',
      props: {
        items: [label, '等审核的'].map((x) => ({
          bind: { query: 'find_tickets', args: {} },
          label: x,
        })),
      },
    },
  },
});
const built = async (x: Ready) => {
  for (const slot of ['ai_side', 'ticket_side'])
    for (const [no, label] of ['全部', '总数'].entries())
      await x.press('layout.save', { slot, spec: stats(label), base_version_no: no || null });
};
const SLOTS: Record<string, string> = {
  团队看板: 'board',
  团队区块: 'ticket_side',
  团队小部件: 'ai_side',
};
const LAYOUT_NOW = `select l.slot as t, v.spec as row from ui_layouts l
  join ui_layout_versions v on v.layout_id = l.id and v.version_no = l.current_version_no
  where l.workspace_id = $1 and l.deleted_at is null order by l.slot`;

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
  'layout.save': {
    async ready(x) {
      const { rows } = await x.su.query<{ id: string }>(
        `insert into ui_layout_drafts (workspace_id, user_id, slot, spec, note)
         values ($1, $2, 'ai_side', $3, '看数字') returning id`,
        [x.s.workspaceId, x.s.userId, stats('全部')],
      );
      x.picked.set('草稿', rows[0]!.id);
    },
    more: (picked) => ({ draft_id: picked.get('草稿') }),
    press: async ({ args }) => ({
      method: 'PUT',
      url: `/layouts/${(args.slot as string | undefined) ?? 'ai_side'}`,
      body: {
        spec: args.spec ?? stats('全部'),
        base_version_no: args.base_version_no ?? null,
        ...(args.draft_id ? { draft_id: args.draft_id } : {}),
      },
    }),
    now: LAYOUT_NOW,
  },
  'layout.revert': {
    ready: built,
    async press({ args, get }) {
      const url = `/layouts/${SLOTS[String(args.slot)]}`;
      const now = (await get<LayoutSource>(`${url}/source`)).layout!.version_no;
      return {
        url: `${url}/revert`,
        body: { version_no: args.version_no ?? now - 1, base_version_no: now },
      };
    },
    now: LAYOUT_NOW,
  },
  'layout.default': {
    ready: built,
    press: async ({ args }) => ({
      method: 'DELETE',
      url: `/layouts/${SLOTS[String(args.slot)]}`,
    }),
    now: LAYOUT_NOW,
  },
};
