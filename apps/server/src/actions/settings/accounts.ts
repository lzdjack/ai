// 环境账号：加账号、换密码由 AI 准备好表单，密码或 Cookie 由人自己填；改角色名、账号名、数据权限不用密码，先确认就能改。
import {
  CreateEnvAccountRequest,
  UpdateEnvAccountRequest,
  type EnvAccountRow,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import {
  accountSecret,
  createEnvAccount,
  updateEnvAccount,
} from '../../service/env-account-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { environmentIn } from '../../service/log-source-service.ts';
import type { SecretColumns } from '../../service/secrets.ts';
import { defineAction, refusalFrom, type ActionHost } from '../define.ts';
import {
  accountName,
  changedNames,
  changes,
  ENV_ACCOUNT,
  PROJECT,
  ProjectRef,
  row,
  said,
  type Change,
} from './targets.ts';

const closed = { additionalProperties: false };
const same = {
  page: 'project_settings',
  permission: 'core:projects:manage',
  whole_space: true,
} as const;
const P = CreateEnvAccountRequest.properties;
const Which = said('哪个账号：角色名或账号名；同名的不止一个时，写「项目 · 环境 · 角色 · 账号」');
const secrets = { secret: Type.Optional(P.secret), sealed_secret: P.sealed_secret };
const fields = {
  role_name: Type.Optional({
    ...P.role_name,
    description: '什么角色，例如买家、管理员；人没说就不写',
  }),
  account_name: Type.Optional({
    ...P.account_name,
    description: '登录用的账号名；人没说就不写，不要编。用 Cookie 登录的不用写',
  }),
  data_permission: Type.Optional({
    ...P.data_permission,
    description: 'read_only 只能看，read_write 能改数据；人没说就不写',
  }),
};
const Method = Type.Optional({
  ...P.credential_type,
  description: 'password 账号密码，cookie 用 Cookie；人没说就不写',
});

const method = (x: string) => tr(`ob.ad.method.${x}`);
const permission = (x: string) => tr(`ai.card.account.${x}`);
/** 人填的密码封好再存；原文不出凭据宿主 */
const seal = async (
  host: ActionHost,
  who: { userId: string; ws: string },
  value: Record<string, unknown> | null,
): Promise<SecretColumns | null> =>
  value && (await host.vault.setting(who, 'seal', { account: value })).account!;

export const addAccount = defineAction({
  ...same,
  id: 'settings.add_account',
  fix: 'remove',
  description:
    '给项目加一个环境账号，Bot 用它登录测试环境复现问题。你把哪个环境、什么角色、账号名填好，密码或 Cookie 由人在打开的表单里自己填。',
  use_when: '人说 Bot 登不进去、要给它一个账号，或者要加一个测试账号。',
  not_for: '改已有账号的密码；邀请同事进云匠；连接代码平台、工单平台。',
  examples: [
    {
      say: '给商城的测试环境加一个买家账号，账号名 buyer02',
      args: {
        project: '商城',
        environment: '测试环境',
        role_name: '买家',
        account_name: 'buyer02',
      },
    },
    {
      say: '商城再加个管理员账号，只能看，不能改数据',
      args: { project: '商城', role_name: '管理员', data_permission: 'read_only' },
    },
    {
      say: '商城要一个用 Cookie 登录的运营账号',
      args: { project: '商城', role_name: '运营', credential_type: 'cookie' },
    },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      environment: Type.Optional(said('哪个环境，用人说的名字；人没说就不写，表单里能选')),
      ...fields,
      credential_type: Method,
      ...secrets,
    },
    closed,
  ),
  by_person: ['secret', 'sealed_secret'],
  level: 'person',
  on: PROJECT,
  ref: 'project',
  check: (tx, _userId, p, a) =>
    refusalFrom(async () => a?.environment && (await environmentIn(tx, p.id, a.environment))),
  repeat: 'safe',
  prepare: async (host, who, _p, a) => seal(host, who, accountSecret(a)),
  async run(tx, ctx, _userId, p, a, { prepared }) {
    if (!a.environment) throw new ApiFailure(400, 'env_account.environment_required');
    if (!a.role_name?.trim()) throw new ApiFailure(400, 'env_account.role_required');
    const env = await environmentIn(tx, p.id, a.environment);
    const { id, flow_id } = await createEnvAccount(
      tx,
      ctx,
      p.id,
      env.id,
      {
        role_name: a.role_name,
        credential_type: a.credential_type!,
        account_name: a.account_name,
        secret: a.secret,
        data_permission: a.data_permission ?? 'read_only',
      },
      prepared as SecretColumns,
    );
    return { project: p.name, name: a.role_name.trim(), account_id: id, flow_id };
  },
  form: async (tx, _userId, p, a) => ({
    project_id: p.id,
    ...(a.environment ? { environment_id: (await environmentIn(tx, p.id, a.environment)).id } : {}),
    role_name: a.role_name,
    account_name: a.account_name,
    credential_type: a.credential_type,
    data_permission: a.data_permission,
  }),
  card: async (tx, _userId, p, a) => ({
    text: tr('ai.card.add_account', { project: p.name }),
    fields: [
      row('project', p.name),
      ...(a.environment
        ? [row('environment', (await environmentIn(tx, p.id, a.environment)).name)]
        : []),
      ...(a.role_name ? [row('role', a.role_name)] : []),
      ...(a.credential_type ? [row('method', method(a.credential_type))] : []),
      ...(a.account_name ? [row('account', a.account_name)] : []),
      ...(a.data_permission ? [row('data', permission(a.data_permission))] : []),
    ],
  }),
});

const Was = UpdateEnvAccountRequest.properties.was;
type Account = Awaited<ReturnType<typeof ENV_ACCOUNT.find>>;
const nameOf = (a: Account) =>
  accountName({
    project: a.project,
    environment: a.environment,
    role: a.roleName,
    account: a.accountName,
  });

export const accountPassword = defineAction({
  ...same,
  id: 'settings.account_password',
  fix: 'again',
  description:
    '给一个环境账号换密码、换 Cookie，或者换登录方式。你只找到是哪个账号，新密码或 Cookie 由人在打开的表单里自己填；存好以后 Bot 马上再登一次。',
  use_when: '人说某个环境账号的密码改了、过期了，或者要改成用 Cookie 登录。',
  not_for: '加一个新账号；只改角色名、账号名或数据权限；改人自己登录云匠的密码。',
  examples: [
    { say: '商城买家账号的密码换了，我要重新填', args: { account: '买家' } },
    { say: '客服那个账号改成用 Cookie 登录', args: { account: '客服', credential_type: 'cookie' } },
    { say: 'buyer01 登不上了，密码过期了，换一个', args: { account: 'buyer01' } },
  ],
  input: Type.Object(
    { account: Which, ...fields, credential_type: Method, ...secrets, was: Was },
    closed,
  ),
  page_only: ['role_name', 'data_permission', 'was'],
  by_person: ['secret', 'sealed_secret'],
  level: 'person',
  on: ENV_ACCOUNT,
  ref: 'account',
  check: async () => null,
  repeat: 'safe',
  async prepare(host, who, acc, a) {
    const secret = accountSecret(a, acc);
    if (!secret) throw new ApiFailure(400, 'env_account.secret_required');
    return seal(host, who, secret);
  },
  async run(tx, ctx, _userId, acc, a, { prepared }) {
    const { flow_id } = await updateEnvAccount(tx, ctx, acc, a, prepared as SecretColumns | null);
    return { project: acc.project, name: a.role_name?.trim() ?? acc.roleName, flow_id };
  },
  form: async (_tx, _userId, acc, a) => ({
    project_id: acc.projectId,
    account_id: acc.id,
    account_name: a.account_name,
    credential_type: a.credential_type,
  }),
  card: async (_tx, _userId, acc, a) => ({
    text: tr('ai.card.account_password', { name: acc.roleName }),
    fields: [
      row('account', nameOf(acc)),
      ...(a.credential_type && a.credential_type !== acc.credentialType
        ? [row('method', method(a.credential_type))]
        : []),
    ],
  }),
});

type Edit = { role_name?: string; account_name?: string; data_permission?: string };
const editsOf = (acc: Account, a: Edit): Change[] =>
  (
    [
      [tr('ai.card.f.role'), acc.roleName, a.role_name?.trim() ?? acc.roleName],
      [
        tr('ai.card.f.account'),
        acc.accountName ?? '',
        a.account_name?.trim() ?? acc.accountName ?? '',
      ],
      [
        tr('ai.card.f.data'),
        permission(acc.dataPermission as EnvAccountRow['data_permission']),
        permission(a.data_permission ?? acc.dataPermission),
      ],
    ] as Change[]
  ).filter(([, was, next]) => was !== next);

export const editAccount = defineAction({
  ...same,
  id: 'settings.edit_account',
  fix: 'change_back',
  description:
    '改一个环境账号的角色名、账号名，或者它能不能改数据。密码不动；改了账号名，Bot 会用存着的密码再登一次。',
  use_when: '人说某个环境账号的名字写错了、要换个叫法，或者让它只能看、可以改数据。',
  not_for: '换密码、换 Cookie、换登录方式；加账号；删账号；改它是哪个环境的。',
  examples: [
    {
      say: '商城的买家账号改成只能看，别让它改数据',
      args: { account: '买家', data_permission: 'read_only' },
    },
    { say: '客服账号的角色名改成售后', args: { account: '客服', role_name: '售后' } },
    {
      say: 'buyer01 写错了，账号名应该是 buyer11',
      args: { account: 'buyer01', account_name: 'buyer11' },
    },
  ],
  input: Type.Object({ account: Which, ...fields, was: Was }, closed),
  page_only: ['was'],
  level: 'confirm',
  on: ENV_ACCOUNT,
  ref: 'account',
  check: (_tx, _userId, acc, a) =>
    refusalFrom(async () => {
      if (!a) return;
      if (!a.role_name?.trim() && !a.account_name?.trim() && !a.data_permission)
        throw new ApiFailure(400, 'action.nothing_said');
      if (a.account_name && acc.credentialType === 'cookie')
        throw new ApiFailure(400, 'env_account.cookie_no_name');
    }),
  async run(tx, ctx, _userId, acc, a) {
    const { flow_id } = await updateEnvAccount(tx, ctx, acc, a, null);
    return {
      project: acc.project,
      name: acc.roleName,
      what: changedNames(editsOf(acc, a)),
      flow_id,
    };
  },
  card: async (_tx, _userId, acc, a) => ({
    text: tr('ai.card.edit_account', { name: acc.roleName }),
    fields: [row('account', nameOf(acc)), ...changes(editsOf(acc, a))],
  }),
});
