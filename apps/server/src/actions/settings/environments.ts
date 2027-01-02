// 环境和环境账号：加测试环境做完能撤回；加正式环境、删账号先确认。加账号、改密码要人自己填，不在这里。
import { CreateEnvironmentRequest, DeleteConfigQuery } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { accountUnused, deleteEnvAccount } from '../../service/env-account-service.ts';
import { tr } from '../../service/i18n.ts';
import { createEnvironment, envCodeFor, envCodeFree } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import {
  accountName,
  beforeAfter,
  ENV_ACCOUNT,
  PROJECT,
  ProjectRef,
  row,
  said,
  undoOf,
} from './targets.ts';

const closed = { additionalProperties: false };
const MANAGE = 'core:projects:manage' as const;
const env = CreateEnvironmentRequest.properties;

const fields = {
  project: ProjectRef,
  name: Type.String({ ...env.name, description: '环境叫什么，用人说的名字' }),
  entry_url: Type.String({
    ...env.entry_url,
    description: '打开这个环境的网址，http:// 或 https:// 开头；人没给就先问，不要编',
  }),
  env_code: Type.Optional(
    Type.String({
      ...env.env_code,
      description: '代号，小写字母、数字和横线；人没说就不写，照网址起一个',
    }),
  ),
};
const free = (tx: Tx, p: { id: string }, a: { env_code?: string } | null) =>
  refusalFrom(async () => {
    if (a?.env_code) await envCodeFree(tx, p.id, a.env_code);
  });
type Env = { name: string; entry_url: string; env_code?: string };
/** 没说的几项用什么 */
const full = async (tx: Tx, projectId: string, a: Env, tier: string) => ({
  name: a.name,
  entry_url: a.entry_url,
  env_code: a.env_code ?? (await envCodeFor(tx, projectId, a.entry_url)),
  env_tier: tier,
});
const cardOf = (key: string, p: { name: string }, a: Awaited<ReturnType<typeof full>>) => ({
  text: tr(key, { project: p.name, name: a.name }),
  fields: [
    row('project', p.name),
    row('url', a.entry_url),
    row('code', a.env_code),
    row('kind', tr(`ob.tier.${a.env_tier}`)),
  ],
});

export const addEnvironment = defineAction({
  id: 'settings.add_environment',
  page: 'project_settings',
  description: '给项目加一个测试环境或开发环境。Bot 会打开它复现问题，修好以后也能发到这里。',
  use_when: '人要加测试、预发、开发用的环境，并且给了网址。',
  not_for: '加正式环境；加登录账号；改已有环境的网址。',
  examples: [
    {
      say: '给商城加一个灰度环境，网址是 https://gray.shop.test，也是测试用的',
      args: {
        project: '商城',
        name: '灰度环境',
        entry_url: 'https://gray.shop.test',
      },
    },
    {
      say: '商城有个开发环境 http://dev.shop.test，帮我加上',
      args: {
        project: '商城',
        name: '开发环境',
        entry_url: 'http://dev.shop.test',
        env_tier: 'dev',
      },
    },
    {
      say: '商城再加一个压测环境，测试用，打开是 https://load.shop.test',
      args: {
        project: '商城',
        name: '压测环境',
        entry_url: 'https://load.shop.test',
      },
    },
  ],
  input: Type.Object(
    {
      ...fields,
      env_tier: Type.Optional(
        Type.Enum(['test_gate', 'dev'], {
          description: 'dev 开发用；别的都算 test_gate，修好以后发到这里复测，不写就是它',
        }),
      ),
    },
    closed,
  ),
  level: 'undoable',
  no_rev: 'new',
  permission: MANAGE,
  on: PROJECT,
  ref: 'project',
  check: (tx, _userId, p, args) => free(tx, p, args),
  run: async (tx, ctx, _userId, p, a) => ({
    project: p.name,
    ...(await createEnvironment(tx, ctx, p.id, await full(tx, p.id, a, a.env_tier ?? 'test_gate'))),
  }),
  undo: undoOf('environments'),
  card: async (tx, _userId, p, a) =>
    cardOf('ai.card.add_environment', p, await full(tx, p.id, a, a.env_tier ?? 'test_gate')),
});

export const addProduction = defineAction({
  id: 'settings.add_production',
  fix: 'remove',
  page: 'project_settings',
  description: '给项目加一个正式环境。加上以后，有权限的人就能把修好的内容发到真实用户那里。',
  use_when: '人明确说要加正式环境、线上环境，并且给了网址。',
  not_for: '加测试、预发环境；把修复发到正式环境。',
  examples: [
    {
      say: '商城加上正式环境，https://www.shop.test',
      args: {
        project: '商城',
        name: '正式环境',
        entry_url: 'https://www.shop.test',
      },
    },
    {
      say: '商城的海外线上环境也加一下，地址 https://global.shop.test',
      args: {
        project: '商城',
        name: '海外线上环境',
        entry_url: 'https://global.shop.test',
      },
    },
    {
      say: '给商城登记线上环境：https://m.shop.test，叫手机版正式环境',
      args: {
        project: '商城',
        name: '手机版正式环境',
        entry_url: 'https://m.shop.test',
      },
    },
  ],
  input: Type.Object(fields, closed),
  level: 'confirm',
  permission: MANAGE,
  on: PROJECT,
  ref: 'project',
  check: (tx, _userId, p, args) => free(tx, p, args),
  run: async (tx, ctx, _userId, p, a) => ({
    project: p.name,
    ...(await createEnvironment(tx, ctx, p.id, await full(tx, p.id, a, 'production'))),
  }),
  card: async (tx, _userId, p, a) =>
    cardOf('ai.card.add_production', p, await full(tx, p.id, a, 'production')),
});

const config = DeleteConfigQuery.properties;
export const deleteAccount = defineAction({
  id: 'settings.delete_account',
  fix: 'restore',
  page: 'project_settings',
  description: '删掉一个环境账号，Bot 不再用它登录。能在「操作记录」里恢复。',
  use_when: '人说某个环境账号不用了、要删掉。',
  not_for: '改密码；删云匠里的成员；删自己的令牌。',
  examples: [
    { say: '把商城的买家账号删掉', args: { account: '买家' } },
    { say: '商城测试环境那个客服账号不用了，移除', args: { account: '客服' } },
    { say: '删除环境账号「商城 · 测试环境 · 买家 · buyer01」', args: { account: 'buyer01' } },
  ],
  input: Type.Object(
    {
      account: said('哪个账号：角色名或账号名；同名的不止一个时，写「项目 · 环境 · 角色 · 账号」'),
      reason: config.reason,
      purge_secret: config.purge_secret,
    },
    closed,
  ),
  page_only: ['reason', 'purge_secret'],
  level: 'confirm',
  permission: MANAGE,
  whole_space: true,
  on: ENV_ACCOUNT,
  ref: 'account',
  check: (tx, _userId, a) => refusalFrom(() => accountUnused(tx, a)),
  async run(tx, ctx, _userId, a, args) {
    const { event_id } = await deleteEnvAccount(tx, ctx, a, args);
    return { project: a.project, name: a.roleName, event_id };
  },
  card: async (_tx, _userId, a, args) => ({
    text: tr('ai.card.delete_account', { name: a.roleName }),
    fields: [
      row(
        'account',
        accountName({
          project: a.project,
          environment: a.environment,
          role: a.roleName,
          account: a.accountName,
        }),
      ),
      ...beforeAfter(
        tr('ai.card.delete_account.now'),
        tr(args.purge_secret ? 'ai.card.delete_account.purged' : 'ai.card.delete_account.after'),
      ),
    ],
  }),
});
