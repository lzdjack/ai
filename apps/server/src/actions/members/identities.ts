// 外部账号：平台上的人是空间里的谁。关联本身不带来权限，但以后他名下的单都会找到这个人，所以每次先确认。
import { BindIdentityRequest, type ResolveIdentityIssueRequest } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { users } from '../../db/schema/index.ts';
import { tr } from '../../service/i18n.ts';
import {
  bindable,
  bindIdentity,
  issueSettleable,
  resolveIdentityIssue,
  unbindIdentity,
} from '../../service/intake-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { CONNECTOR, ID, row, said } from '../settings/targets.ts';
import { IDENTITY, IDENTITY_ISSUE, MEMBER, MemberRef } from './targets.ts';

const closed = { additionalProperties: false };
const Bind = BindIdentityRequest.properties;

export const linkIdentity = defineAction({
  id: 'members.bind_identity',
  page: 'members',
  description:
    '写明外部平台上的一个账号是空间里的哪位成员。以后收进来的单写着这个账号，就会找到他；现在等着找人的单也一起补上。',
  use_when: '人说某个平台上的账号就是某位同事。',
  not_for: '处理某一张单上认不出的人；连接平台；个人的代码平台账号登录。',
  examples: [
    {
      say: '示例工单源上的 zhouning01 就是周宁',
      args: { member: '周宁', connector: '示例工单源', external_id: 'zhouning01' },
    },
    {
      say: '把王敏和示例工单源的账号 wangmin 关联起来',
      args: { member: '王敏', connector: '示例工单源', external_id: 'wangmin' },
    },
  ],
  input: Type.Object(
    {
      member: MemberRef,
      connector: said('哪个平台的连接器，用人说的名字；人没说、又不止一个就先问'),
      external_id: { ...Bind.external_id, description: '平台上的账号，用人说的原样' },
      external_display: Type.Optional(Bind.external_display),
    },
    closed,
  ),
  page_only: ['external_display'],
  level: 'confirm',
  permission: 'core:members:manage',
  on: MEMBER,
  ref: 'member',
  check: (tx, _userId, m, a) =>
    refusalFrom(
      async () =>
        a &&
        bindable(tx, {
          user_id: m.id,
          connector_id: (await CONNECTOR.find(tx, a.connector, false)).id,
          external_id: a.external_id,
        }),
    ),
  async run(tx, ctx, _userId, m, a) {
    const c = await CONNECTOR.find(tx, a.connector, false);
    const bound = await bindIdentity(tx, ctx, {
      user_id: m.id,
      connector_id: c.id,
      external_id: a.external_id,
      external_display: a.external_display ?? a.external_id,
    });
    return { name: m.name, account: a.external_id, identity_id: bound.id };
  },
  fix: 'remove',
  card: async (tx, _userId, m, a) => ({
    text: tr('ai.card.identity.bind', { name: m.name }),
    fields: [
      row('connector', (await CONNECTOR.find(tx, a.connector, false)).name),
      row('account', a.external_id),
    ],
  }),
});

export const unlinkIdentity = defineAction({
  id: 'members.unbind_identity',
  page: 'members',
  description:
    '去掉一位成员和外部账号的关联。以后收进来的单写着这个账号，就不再找他；已经派给他的单不变。',
  use_when: '人说某个外部账号关联错了、不要关联了。',
  not_for: '断开连接器；停用成员。',
  examples: [
    { say: '把周宁和 old-zhou 的关联去掉', args: { identity: 'old-zhou' } },
    { say: 'old-wang 不是王敏，解绑', args: { identity: 'old-wang' } },
    { say: '周宁关联的账号 old-zhou 错了，去掉', args: { identity: 'old-zhou' } },
  ],
  input: Type.Object({ identity: said('哪个关联：平台上的账号；人没说清楚就先问') }, closed),
  level: 'confirm',
  permission: 'core:members:manage',
  on: IDENTITY,
  ref: 'identity',
  check: async () => null,
  async run(tx, ctx, _userId, i) {
    await unbindIdentity(tx, ctx, i.id);
    return { name: i.name };
  },
  fix: 'again',
  card: async (_tx, _userId, i) => ({
    text: tr('ai.card.identity.unbind', { name: i.name }),
    fields: [],
  }),
});

interface SettleArgs {
  do: 'bind' | 'temp_override' | 'cancel';
  member?: string;
  reason?: string;
}
async function wayOut(tx: Tx, a: SettleArgs): Promise<ResolveIdentityIssueRequest> {
  if (a.do === 'cancel') return { action: a.do, reason: a.reason };
  if (!a.member) throw new ApiFailure(400, 'identity_issue.who');
  return { action: a.do, user_id: (await personOf(tx, a.member)).id };
}
/** 只管派这张单的人不一定看得了成员目录：页面给他的是编号，照样认；是不是在职成员由 service 查 */
async function personOf(tx: Tx, ref: string): Promise<{ id: string; name: string }> {
  if (!ID.test(ref)) return MEMBER.find(tx, ref, false);
  const [u] = await tx
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(eq(users.id, ref));
  return u ?? { id: ref, name: '' };
}

export const unknownPerson = defineAction({
  id: 'members.unknown_person',
  page: 'members',
  description:
    '处理收进来的单上认不出的负责人。bind：记住这个账号是谁，以后都找他；temp_override：只有这张单给他；cancel：这张单不要了。',
  use_when: '人说某张收进来的单上的人是谁，或者这张单先给谁、不要了。',
  not_for: '已经有人负责的单换人；修得不对、要重修的单；没有单等着、只想关联账号。',
  examples: [
    {
      say: 'M-41 上认不出的那个人就是周宁，以后都找他',
      args: { issue: 'M-41', do: 'bind', member: '周宁' },
    },
    {
      say: 'M-41 没认出人，这张先给王敏',
      args: { issue: 'M-41', do: 'temp_override', member: '王敏' },
    },
    { say: 'M-41 找不到是谁提的，这张单不要了', args: { issue: 'M-41', do: 'cancel' } },
  ],
  input: Type.Object(
    {
      issue: said('哪张单，写单号；人没说就先问'),
      do: Type.Union(
        [Type.Literal('bind'), Type.Literal('temp_override'), Type.Literal('cancel')],
        {
          description:
            'bind 以后都找他，temp_override 只这张单，cancel 不要这张单了；人没说清就先问',
        },
      ),
      member: Type.Optional(said('是哪位成员：人说的名字；说「我」就写「我」；不要这张单时不写')),
      reason: Type.Optional(
        Type.String({ maxLength: 200, description: '为什么不要，用人说的原样；人没说就不写' }),
      ),
    },
    closed,
  ),
  level: 'confirm',
  no_rev: 'checked',
  // 三种办法各要一项权限，在 check 里判断
  permission: null,
  on: IDENTITY_ISSUE,
  ref: 'issue',
  check: (tx, userId, i, a) =>
    refusalFrom(async () => issueSettleable(tx, userId, i, a && (await wayOut(tx, a)))),
  async run(tx, ctx, userId, i, a) {
    await resolveIdentityIssue(tx, ctx, userId, i, await wayOut(tx, a));
    return { name: i.name, how: tr(`ai.card.identity.way.${a.do}`) };
  },
  fix: 'change_back',
  card: async (tx, _userId, i, a) => ({
    text: tr('ai.card.identity.issue', { name: i.name }),
    fields: [
      row('how', tr(`ai.card.identity.way.${a.do}`)),
      ...(a.member && a.do !== 'cancel'
        ? [row('person', (await personOf(tx, a.member)).name)]
        : []),
      ...(a.reason ? [row('reason', a.reason)] : []),
    ],
  }),
});
