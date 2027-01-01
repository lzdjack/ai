// 本人自己的事（通知、账号）和页面布局：准备好数据，页面上的按钮怎么点。
import { withFields } from './kinds-bench.ts';
import type { CreatedInvitation, LayoutSource, RestorePreview } from '@cloudcraft/core-protocol';
import { withWorkspaceTx } from '../../src/db/client.ts';
import { environments, notifications } from '../../src/db/schema/index.ts';
import { insertRow, softDelete } from '../../src/db/write.ts';
import { hashPassword } from '../../src/service/auth-crypto.ts';
import { notify } from '../../src/service/notify-service.ts';
import { seedSpace } from '../fixtures.ts';
import type { TestPlugin } from '../../../../fixtures/plugin-service/index.ts';
import type { Ready, Stage } from './action-stages.ts';
import { SECRET } from './settings-bench.ts';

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

/** 演示空间里可以装的主题 */
export const SKINS = {
  manifest: {
    id: 'demo-skins',
    name: '示例主题',
    version: '1.0.0',
    contributes: {
      themes: [
        ['contrast', '高对比度'],
        ['paper', '纸张'],
      ].map(([id, name]) => ({
        id: id!,
        name: name!,
        swatch: ['#E2E8F0', '#334155'] as [string, string],
        tokens: { light: { '--text': '#000000' }, dark: { '--text': '#FFFFFF' } },
      })),
    },
  } as TestPlugin['manifest'],
};
const accounts = async (x: Ready) => {
  for (const connector of ['示例代码库', '示例工单源'])
    await x.press('me.save_account', { connector });
};
const myAccount = (args: Record<string, unknown>, id: (name: unknown) => string) =>
  `/me/accounts/${id(args.connector)}`;
/** 本人的邮箱是一家公司的，那家公司有空间，同事能按邮箱申请加入 */
const company = async (x: Ready) => {
  const other = await seedSpace(x.db, `${x.slug}co`);
  x.picked.set('别的空间', other.workspaceId);
  await x.su.query('update users set email = $2, email_verified_at = now() where id = $1', [
    x.s.userId,
    `me@${x.slug}.test`,
  ]);
  await x.su.query(
    `insert into workspace_domains (workspace_id, domain, status, token, verified_at, auto_join, join_mode)
     values ($1, $2, 'verified', 'demo', now(), true, 'approve')`,
    [other.workspaceId, `${x.slug}.test`],
  );
  return other;
};
const OLD_PASSWORD = 'old-Passw0rd-1';

export const ME_STAGES: Record<string, Stage> = {
  'me.preferences': {
    own: true,
    unlogged: true,
    async ready(x) {
      await x.send('POST', '/modules/demo-skins/install', { host_scopes: [] });
      await x.send('PATCH', '/v1/me/preferences', {
        locale: 'zh-CN',
        theme_id: 'demo-skins/paper',
      });
    },
    press: async ({ args }) => ({
      method: 'PATCH',
      url: '/v1/me/preferences',
      body: { ...args, ...(args.theme_id ? { theme_id: 'demo-skins/contrast' } : {}) },
    }),
    now: `select jsonb_build_array(locale, theme_id, ai_instructions) as row from users
      where id in (select user_id from workspace_members where workspace_id = $1) order by email`,
  },
  'me.ai_reach': {
    own: true,
    async press({ args, get }) {
      const { my_off } = await get<{ my_off: string[] }>('/ai-guard');
      const { code_host_write: write, ...rest } = args;
      if (write !== undefined)
        return {
          method: 'PUT',
          url: '/ai-guard/mine/code-host-write',
          body: { on: write, acknowledged: true },
        };
      const off = new Set(my_off);
      for (const [k, on] of Object.entries(rest))
        if (on) off.delete(k);
        else off.add(k);
      return { method: 'PUT', url: '/ai-guard/mine', body: { off: [...off] } };
    },
  },
  'me.save_account': {
    own: true,
    press: async ({ args, id }) => ({
      method: 'PUT',
      url: myAccount(args, id),
      body: { credential: { token: SECRET } },
    }),
  },
  'me.check_account': {
    own: true,
    asks: true,
    ready: accounts,
    press: async ({ args, id }) => ({ url: `${myAccount(args, id)}/verify` }),
  },
  'me.remove_account': {
    own: true,
    ready: accounts,
    press: async ({ args, id }) => ({ method: 'DELETE', url: myAccount(args, id) }),
  },
  'me.join_space': {
    own: true,
    unlogged: true,
    async ready(x) {
      await company(x);
    },
    press: async () => ({ url: '/v1/me/domain-join' }),
  },
  'me.withdraw_join': {
    own: true,
    unlogged: true,
    async ready(x) {
      await company(x);
      await x.press('me.join_space', {});
    },
    press: async () => ({ method: 'DELETE', url: '/v1/me/domain-join' }),
  },
  'me.accept_invitation': {
    own: true,
    unlogged: true,
    async ready(x) {
      const other = await company(x);
      const made = await x.send<CreatedInvitation>(
        'POST',
        `/v1/workspaces/${other.workspaceId}/invitations`,
        { role_key: 'member', project_ids: [other.projectId] },
        other.userId,
      );
      x.picked.set('邀请码', made.short_code.replaceAll('#', ''));
    },
    more: (picked) => ({ invitation: picked.get('邀请码') }),
    press: async ({ args }) => ({ url: '/v1/invitations/accept', body: args }),
  },
  'me.create_space': {
    own: true,
    unlogged: true,
    async ready(x) {
      x.picked.set('新地址', `${x.slug}new`);
    },
    // 地址全站只能用一次
    more: (picked) => ({ slug: picked.get('新地址') }),
    press: async ({ args }) => ({ url: '/v1/workspaces', body: args }),
  },
  'me.password': {
    own: true,
    unlogged: true,
    // 重送的不再发一次登录
    once: 'auth.session_expired',
    async ready(x) {
      await x.su.query('update users set password_hash = $2 where id = $1', [
        x.s.userId,
        await hashPassword(OLD_PASSWORD),
      ]);
    },
    press: async () => ({
      url: '/v1/me/password',
      body: { current_password: OLD_PASSWORD, password: `new-${SECRET}-9` },
    }),
  },
  'oplog.restore': {
    async ready(x) {
      await withWorkspaceTx(x.db, x.s, async (tx, ctx) => {
        const e = await insertRow(tx, ctx, environments, {
          projectId: x.s.projectId,
          envCode: 'staging',
          name: '预发环境',
          envTier: 'dev',
          entryUrl: 'http://staging.test/',
        });
        await softDelete(tx, ctx, environments, e.id);
      });
      const { rows } = await x.su.query<{ id: string; entity_type: string }>(
        `select id, entity_type from events where workspace_id = $1 and ((entity_type = 'environments'
           and action_kind = 'soft_delete') or (entity_type = 'projects' and 'log_settings' = any(changed_fields)
           and action_kind = 'update'))`,
        [x.s.workspaceId],
      );
      for (const r of rows) x.picked.set(r.entity_type === 'projects' ? '商城' : '预发环境', r.id);
    },
    async press({ args, id, get }) {
      const at = `/operation-logs/${id(String(args.record).split(' ')[0])}`;
      const { state_digest } = await get<RestorePreview>(`${at}/restore-preview`);
      return { url: `${at}/restore`, body: { state_digest } };
    },
  },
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
  // 页面上是「编辑页面」存整页（layout.save），没有和一句话对应的按钮
  'layout.arrange': {
    ready: (x) => withFields(x),
    no_button: true,
    press: async () => null,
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
