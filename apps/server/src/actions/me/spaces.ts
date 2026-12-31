// 进别的空间（docs/10 §6.2）：申请加入公司的空间、撤回申请、接受邀请、建新空间。做完人还在原来的空间里，这次操作也记在原来
// 的空间。
import { AcceptInvitationRequest, CreateWorkspaceRequest } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { ActorCtx, Tx } from '../../db/client.ts';
import { enter } from '../../repo/account-repo.ts';
import { limit } from '../../service/account-service.ts';
import { askAgain, withdraw } from '../../service/domain-join-service.ts';
import { acceptInvitation, createOrgWorkspace, invitationFor } from '../../service/iam-service.ts';
import { tr } from '../../service/i18n.ts';
import { defineAction, joiningOf, type ActionHost } from '../define.ts';
import { list, row } from '../settings/targets.ts';
import { SPACE } from '../space.ts';

const closed = { additionalProperties: false };
const mine = { page: 'account', permission: null, on: SPACE, ref: null } as const;

/** 做的时候会进别的空间：做完回来 */
async function andBack<T>(tx: Tx, ctx: ActorCtx, userId: string, act: Promise<T>): Promise<T> {
  const out = await act;
  await enter(tx, userId, ctx.workspaceId);
  return out;
}

class TriedOut extends Error {}
/** 现在去做会怎样：真做一遍，再当没做过；做不成的，出卡之前就知道 */
async function tryOut<T>(tx: Tx, act: (t: Tx) => Promise<T>): Promise<T> {
  let out: T;
  await tx
    .transaction(async (t) => {
      out = await act(t);
      throw new TriedOut();
    })
    .catch((e: unknown) => {
      if (!(e instanceof TriedOut)) throw e;
    });
  return out!;
}

export const joinSpace = defineAction({
  ...mine,
  id: 'me.join_space',
  fix: 'remove',
  description:
    '按本人的登录邮箱，申请加入公司的空间。公司设了直接加入的马上进去，不然等那边的管理员同意。',
  use_when: '人说要加入公司的空间，或者上次的申请过期了、撤回了，想再申请一次。',
  not_for: '人手里有邀请链接或邀请码；建一个新空间；邀请同事进来。',
  examples: [
    { say: '帮我申请加入我们公司的空间', args: {} },
    { say: '上次加入公司空间的申请过期了，再申请一次', args: {} },
  ],
  input: Type.Object({}, closed),
  level: 'confirm',
  check: async () => null,
  async run(tx, ctx, userId, _w, _a, { host }) {
    const join = await andBack(
      tx,
      ctx,
      userId,
      askAgain(tx, joiningOf(host), userId, ctx.clientSource),
    );
    return { name: join.workspace_name, what: tr(`ai.card.join_space.${join.status}`), join };
  },
  async card(tx, userId, _w, _a, host) {
    const would = await tryOut(tx, (t) => askAgain(t, joiningOf(host), userId, 'ai'));
    return {
      text: tr('ai.card.join_space', { name: would.workspace_name }),
      fields: [row('note', tr(`ai.card.join_space.${would.status}`))],
    };
  },
});

export const withdrawJoin = defineAction({
  ...mine,
  id: 'me.withdraw_join',
  fix: 'again',
  description: '撤回本人还没批的加入申请。以后还能再申请。',
  use_when: '人说刚才申请加入公司的空间不要了。',
  not_for: '退出已经加入的空间；替管理员拒绝别人的申请。',
  examples: [
    { say: '加入公司空间的申请撤回吧', args: {} },
    { say: '不申请了，帮我撤掉', args: {} },
  ],
  input: Type.Object({}, closed),
  level: 'direct',
  check: async () => null,
  async run(tx, ctx, userId, _w, _a, { host }) {
    const join = await andBack(
      tx,
      ctx,
      userId,
      withdraw(tx, joiningOf(host), userId, ctx.clientSource),
    );
    return { name: join.workspace_name, join };
  },
  card: async () => ({ text: tr('ai.card.withdraw_join'), fields: [] }),
});

/** 对不上的每次都算数，免得拿这里一个个试邀请码 */
async function invited(tx: Tx, userId: string, host: ActionHost, invitation: string) {
  try {
    return await invitationFor(tx, userId, invitation);
  } catch (e) {
    await limit(host.db, joiningOf(host), 'invite', [`user:${userId}`]);
    throw e;
  }
}

export const acceptInvite = defineAction({
  ...mine,
  id: 'me.accept_invitation',
  fix: 'leave',
  description: '用邀请链接或邀请码加入一个空间，角色和能看的项目由邀请的人定好。',
  use_when: '人给了一个邀请链接或邀请码，说要加入。',
  not_for: '没有邀请、想按公司邮箱申请加入；邀请别人。',
  examples: [
    {
      say: '同事给了我邀请码 CC-7K2M-9QXD-4RTP，帮我加入',
      args: { invitation: 'CC-7K2M-9QXD-4RTP' },
    },
    { say: '用邀请码 CC-3HTP-6WVN-8JKD 进那个空间', args: { invitation: 'CC-3HTP-6WVN-8JKD' } },
  ],
  input: Type.Object(
    {
      invitation: {
        ...AcceptInvitationRequest.properties.invitation,
        description: '人给的邀请链接或邀请码，原样写',
      },
    },
    closed,
  ),
  level: 'confirm',
  check: async () => null,
  async run(tx, ctx, userId, _w, a, { host }) {
    const { workspace_name } = await invited(tx, userId, host, a.invitation);
    const id = await andBack(
      tx,
      ctx,
      userId,
      acceptInvitation(tx, userId, a.invitation, ctx.clientSource),
    );
    return { name: workspace_name, workspace_id: id };
  },
  async card(tx, userId, _w, a, host) {
    const i = await invited(tx, userId, host, a.invitation);
    return {
      text: tr('ai.card.accept_invitation', { name: i.workspace_name }),
      fields: [
        row('inviter', i.inviter_name),
        row('role', i.role_name ?? tr(`ik.role.${i.role_key}`)),
        ...(i.org_unit_name ? [row('unit', i.org_unit_name)] : []),
        ...(i.project_names.length ? [row('projects', list(i.project_names))] : []),
      ],
    };
  },
});

export const createSpace = defineAction({
  ...mine,
  id: 'me.create_space',
  fix: 'idle',
  description: '建一个新的团队空间，本人是它的管理员。里面什么都没有，要自己接平台、加项目、请人。',
  use_when: '人说要给团队、公司新建一个空间。',
  not_for: '加入已经有的空间；在现在的空间里加项目；建部门。',
  examples: [
    { say: '建一个新空间，叫云帆科技', args: { name: '云帆科技', slug: 'yunfan-tech' } },
    {
      say: '给移动端小组单独开个空间，地址用 mobile-team',
      args: { name: '移动端小组', slug: 'mobile-team' },
    },
  ],
  input: Type.Object(
    {
      name: { ...CreateWorkspaceRequest.properties.name, description: '空间叫什么' },
      slug: {
        ...CreateWorkspaceRequest.properties.slug,
        description: '空间地址：3～40 位小写字母、数字、短横线；人没说就按名字起一个',
      },
    },
    closed,
  ),
  level: 'confirm',
  check: async () => null,
  async run(tx, ctx, userId, _w, a) {
    const { id } = await andBack(
      tx,
      ctx,
      userId,
      createOrgWorkspace(tx, userId, a, ctx.clientSource),
    );
    return { name: a.name, workspace_id: id };
  },
  async card(tx, userId, _w, a) {
    await tryOut(tx, (t) => createOrgWorkspace(t, userId, a, 'ai'));
    return {
      text: tr('ai.card.create_space', { name: a.name }),
      fields: [row('address', a.slug)],
    };
  },
});
