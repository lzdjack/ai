// 本人在各个平台上的账号（docs/10 §6.2）：令牌由人在表单里自己填，存之前先登录一次；只有本人能用、能看、能删。
import { SavePersonalAccountRequest, type PersonalAccountCheck } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import {
  personalAccountOf,
  removePersonalAccount,
  savePersonalAccount,
  type TriedAccount,
} from '../../service/personal-accounts.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { typesIn } from '../../service/workspace-connectors.ts';
import { CONNECTOR, row, said } from '../settings/targets.ts';

const closed = { additionalProperties: false };
const Which = said('哪个平台，用连接器的名字');
const mine = { page: 'account', permission: null, on: CONNECTOR, ref: 'connector' } as const;

const saved = async (tx: Tx, connectorId: string, userId: string) => {
  const a = await personalAccountOf(tx, connectorId, userId);
  if (!a) throw new ApiFailure(404, 'account.not_set');
  return a;
};
const identityOf = (a: Awaited<ReturnType<typeof saved>>) =>
  (a.c.config as { identity?: string | null }).identity ?? '—';

export const checkAccount = defineAction({
  ...mine,
  id: 'me.check_account',
  fix: 'none',
  description: '用本人存着的账号去那个平台登录一次，看还能不能用、是谁。什么都不改。',
  use_when: '人问自己在某个平台上的令牌还能不能用、是不是过期了。',
  not_for: '试项目共用的连接器通不通；换令牌；试环境账号。',
  examples: [
    { say: '我在示例代码库的令牌还能用吗', args: { connector: '示例代码库' } },
    { say: '试一下我自己在示例工单源的账号登不登得上', args: { connector: '示例工单源' } },
  ],
  input: Type.Object({ connector: Which }, closed),
  level: 'direct',
  check: (tx, userId, c) => refusalFrom(() => saved(tx, c.id, userId)),
  repeat: 'safe',
  prepare: (host, who, c) => host.vault.setting(who, 'personal_check', c.id),
  async run(_tx, _ctx, _userId, c, _a, { prepared }) {
    const v = prepared as PersonalAccountCheck;
    return {
      connector: c.name,
      what: v.ok
        ? tr('ac.try.ok', { who: v.identity ?? '—' })
        : tr('ac.try.bad', { why: v.error ?? '' }),
      check: v,
    };
  },
  card: async (_tx, _userId, c) => ({
    text: tr('ai.card.check_account', { name: c.name }),
    fields: [],
  }),
});

export const saveAccount = defineAction({
  ...mine,
  id: 'me.save_account',
  fix: 'again',
  description:
    '存本人在某个平台上的账号，或者换一个新令牌；合入、发布时用它，平台上记的是本人。你只找到是哪个平台，令牌由人在打开的表单里自己填；存之前会先登录一次。',
  use_when: '人说要加自己的令牌、换令牌，或者合入、发布时说缺个人账号。',
  not_for: '连接新平台；换项目共用的令牌；给 Bot 加环境账号；让 AI 或别的程序登录云匠。',
  examples: [
    { say: '我要填我在示例代码库的令牌', args: { connector: '示例代码库' } },
    { say: '示例工单源那边我的令牌换了，重新填一下', args: { connector: '示例工单源' } },
  ],
  input: Type.Object(
    {
      connector: Which,
      credential: Type.Optional(SavePersonalAccountRequest.properties.credential),
    },
    closed,
  ),
  by_person: ['credential'],
  level: 'person',
  check: async () => null,
  repeat: 'safe',
  async prepare(host, who, c, { credential }): Promise<TriedAccount> {
    if (!credential) throw new ApiFailure(400, 'account.credential_required');
    return host.vault.setting(who, 'personal_save', { id: c.id, credential });
  },
  async run(tx, ctx, userId, c, { credential }, { prepared }) {
    await savePersonalAccount(tx, ctx, userId, c, { credential: credential! }, prepared);
    return {
      connector: c.name,
      connector_id: c.id,
      identity: prepared.verify.identity ?? null,
    };
  },
  async form(tx, _userId, c, _a, host) {
    const type = (await typesIn(tx, host.connectors)).get(c.pluginId);
    if (!type?.manifest.personalAuthSchema)
      throw new ApiFailure(400, 'account.not_supported', { plugin_id: c.pluginId });
    return { connector_id: c.id };
  },
  async card(tx, userId, c) {
    const old = await personalAccountOf(tx, c.id, userId);
    return {
      text: tr(old ? 'ai.card.replace_account' : 'ai.card.save_account', { name: c.name }),
      fields: old ? [row('now', identityOf(old))] : [],
    };
  },
});

export const removeAccount = defineAction({
  ...mine,
  id: 'me.remove_account',
  fix: 'again',
  description:
    '删掉本人存在某个平台上的账号，令牌一起删，找不回来。以后合入、发布要用时会再请本人填。',
  use_when: '人说不要再存着自己的某个账号、令牌。',
  not_for: '断开整个平台；换令牌；删环境账号；作废登录钥匙。',
  examples: [
    { say: '把我在示例代码库的令牌删掉', args: { connector: '示例代码库' } },
    { say: '别再存着我在示例工单源的账号了', args: { connector: '示例工单源' } },
  ],
  input: Type.Object({ connector: Which }, closed),
  level: 'confirm',
  check: (tx, userId, c) => refusalFrom(() => saved(tx, c.id, userId)),
  async run(tx, ctx, userId, c) {
    await removePersonalAccount(tx, ctx, userId, c.id);
    return { connector: c.name };
  },
  card: async (tx, userId, c) => ({
    text: tr('ac.remove.title', { name: c.name }),
    fields: [
      row('account', identityOf(await saved(tx, c.id, userId))),
      row('note', tr('ac.remove.sub')),
    ],
  }),
});
