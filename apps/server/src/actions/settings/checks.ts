// 只检查、不改设置的三件：重新检查整个空间、试登录环境账号、试着构建一次。结果由 Bot 跑完再写回页面。
import { Type } from 'typebox';
import { accountsOf, checkEnvAccounts, healthCheck } from '../../service/env-account-service.ts';
import type { Tx } from '../../db/client.ts';
import { tr } from '../../service/i18n.ts';
import { namedIn } from '../../service/named.ts';
import { projectRepoSpecs, trialBuild } from '../../service/source-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { accountName, beforeAfter, list, PROJECT, ProjectRef, row, said } from './targets.ts';
import { SPACE } from '../space.ts';

const closed = { additionalProperties: false };
const MANAGE = 'core:projects:manage' as const;

export const recheck = defineAction({
  id: 'settings.recheck',
  fix: 'none',
  page: 'project_settings',
  description:
    '让 Bot 把整个空间重新检查一遍：每个项目的环境账号还能不能登录、代码还能不能构建。过几分钟在设置页看结果。',
  use_when: '人改完设置想确认都正常，或者说「让 Bot 重新检查」。',
  not_for: '只检查一个项目的账号；只试着构建一个项目；检查一张工单修好没有。',
  examples: [
    { say: '让 Bot 重新检查一遍设置', args: {} },
    { say: '配置我都改好了，再体检一次', args: {} },
    { say: '重新查一下所有项目现在能不能用', args: {} },
  ],
  input: Type.Object({}, closed),
  level: 'direct',
  permission: MANAGE,
  whole_space: true,
  on: SPACE,
  ref: null,
  check: async () => null,
  run: async (tx, ctx) => ({ ...(await healthCheck(tx, ctx)) }),
  card: async () => ({ text: tr('ai.card.recheck'), fields: [] }),
});

/** 说的是哪几个账号；没说就是全部 */
async function picked(tx: Tx, projectId: string, a: { account?: string; ids?: string[] } | null) {
  const all = (await accountsOf(tx, projectId)).map((x) => ({
    id: x.a.id,
    name: accountName({
      project: '',
      environment: x.environment,
      role: x.a.roleName,
      account: x.a.accountName,
    }),
  }));
  if (!all.length) throw new ApiFailure(409, 'env_account.none');
  if (a?.account) return [namedIn(all, a.account, 'env_account.named')];
  return a?.ids ? all.filter((x) => a.ids!.includes(x.id)) : all;
}

export const checkAccounts = defineAction({
  id: 'settings.check_accounts',
  fix: 'none',
  page: 'project_settings',
  description: '让 Bot 用存好的账号试着登录一次测试环境。没说哪个账号，就把这个项目的都试一遍。',
  use_when: '人想知道环境账号还能不能登录。',
  not_for: '加账号、改密码；检查整个空间。',
  examples: [
    { say: '检查一下商城的环境账号还能不能登录', args: { project: '商城' } },
    { say: '商城那个买家账号试着登一下', args: { project: '商城', account: '买家' } },
    { say: '商城的测试账号是不是过期了，帮我都试一遍', args: { project: '商城' } },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      account: Type.Optional(said('哪个账号：角色名或账号名；人没说就不写，全部都试')),
      ids: Type.Optional(Type.Array(Type.String())),
    },
    closed,
  ),
  page_only: ['ids'],
  level: 'direct',
  permission: MANAGE,
  whole_space: true,
  on: PROJECT,
  ref: 'project',
  check: (tx, _userId, p, args) =>
    refusalFrom(async () => {
      if (!(await picked(tx, p.id, args)).length) throw new ApiFailure(409, 'env_account.none');
    }),
  async run(tx, ctx, _userId, p, args) {
    const which = await picked(tx, p.id, args);
    const { flow_id } = await checkEnvAccounts(
      tx,
      ctx,
      p.id,
      which.map((x) => x.id),
    );
    return { project: p.name, accounts: list(which.map((x) => x.name)), flow_id };
  },
  card: async (tx, _userId, p, args) => ({
    text: tr('ai.card.check_accounts', { project: p.name }),
    fields: [row('accounts', list((await picked(tx, p.id, args)).map((x) => x.name)))],
  }),
});

export const tryBuild = defineAction({
  id: 'settings.trial_build',
  fix: 'none',
  page: 'project_settings',
  description: '让 Bot 拉下这个项目的代码，照设好的命令装依赖、构建一次，看能不能通过。不改代码。',
  use_when: '人想确认构建命令对不对、代码能不能构建。',
  not_for: '改构建命令；发布到环境；修好某张工单以后的检查。',
  examples: [
    { say: '商城试着构建一次看看', args: { project: '商城' } },
    { say: '商城的构建命令能跑通吗，试一下', args: { project: '商城' } },
    { say: '给商城跑一次试构建', args: { project: '商城' } },
  ],
  input: Type.Object({ project: ProjectRef }, closed),
  level: 'direct',
  permission: MANAGE,
  whole_space: true,
  on: PROJECT,
  ref: 'project',
  check: (tx, _userId, p) =>
    refusalFrom(async () => {
      if (!(await projectRepoSpecs(tx, p.id)).length) throw new ApiFailure(409, 'project.no_repos');
    }),
  run: async (tx, ctx, _userId, p) => ({ project: p.name, ...(await trialBuild(tx, ctx, p.id)) }),
  card: async (_tx, _userId, p) => ({
    text: tr('ai.card.trial_build', { project: p.name }),
    fields: beforeAfter(tr('ai.card.trial_build.now'), tr('ai.card.trial_build.after')),
  }),
});
