// 装上、升级、停用、卸载插件：做事的代码在 service/module-service.ts。都先确认；卡上写清楚它要哪些权限、能读到什么。
import { usedBy } from '../../service/plugin-links.ts';
import { waitsFor } from '../../service/plugin-waits.ts';
import {
  InstallModuleRequest,
  secretFieldsOf,
  SetModuleStateRequest,
  UpgradeModuleRequest,
  type PluginBreak,
  type PluginManifest,
  type ReviewItem,
} from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { tr } from '../../service/i18n.ts';
import { policyOf } from '../../service/install-policy.ts';
import { pendingKeys } from '../../service/module-keys.ts';
import {
  breaksOn,
  installModule,
  installSaved,
  reviewOn,
  setModuleState,
  uninstallModule,
  upgradeModule,
  type SealedEnv,
} from '../../service/module-service.ts';
import { toSeal, unfilled, type SealedFields } from '../../service/plugin-settings-service.ts';
import { defineAction } from '../define.ts';
import { list, Rev, row, RUNNER, said } from '../settings/targets.ts';
import {
  assertPlain,
  byKey,
  fieldsOf,
  idsOf,
  INSTALLED,
  installed,
  notInstalled,
  OFFERED,
  PluginRef,
  policySaid,
  settingsOf,
  tryOut,
  versionOf,
  type Plugin,
} from './targets.ts';
import { policyAsked, PolicyFields } from './policy.ts';

const closed = { additionalProperties: false };
const same = {
  page: 'plugins',
  permission: 'core:plugins:manage',
  whole_space: true,
  level: 'confirm',
} as const;
const I = InstallModuleRequest.properties;

export const RunBy = Type.Optional({
  ...I.run_by,
  description:
    'author 用开发者的服务，self 用自己部署的（要给 service_url），executor 跑在自己的执行器上（要给 runner）；人没说就不写',
});
export const RunsOn = {
  service_url: Type.Optional({ ...I.service_url, description: '自己部署的服务地址，照人给的写' }),
  runner: Type.Optional(said('跑在哪台执行器上，用人说的名字')),
  deploy_hosts: Type.Optional({
    ...I.deploy_hosts,
    description: '服务要连的别的地址；人没说就不写',
  }),
};
export const Env = { deploy_env: I.deploy_env, sealed_deploy_env: I.sealed_deploy_env };
/** 启动服务要填的由人在页面上填，一项都没给就不用核对 */
export const envGiven = (a: { deploy_env?: unknown; sealed_deploy_env?: unknown }) =>
  a.deploy_env !== undefined || a.sealed_deploy_env !== undefined;

const permissionsSaid = (m: PluginManifest) =>
  (m.permissions ?? []).map((p) =>
    p.risk_level === 'high' ? tr('ai.card.plugin.high', { name: p.name }) : p.name,
  );
const orNone = (xs: string[]) => (xs.length ? list(xs) : tr('ai.card.none'));

/** AI 说的设置：说名字的换成键，密钥不收 */
const plainSettings = (p: Plugin, given: Record<string, unknown> | undefined) => {
  const fields = fieldsOf(p.offer ?? p.shown);
  const values = byKey(fields, given ?? {});
  assertPlain(fields, values);
  return values;
};

const InstallInput = Type.Object(
  {
    plugin: PluginRef,
    ...PolicyFields,
    settings: Type.Optional(
      Type.Record(Type.String(), Type.Unknown(), {
        description: '本空间要填的设置：{ 设置项的名字: 值 }。人没说就不写，密钥和密码不要写',
      }),
    ),
    run_by: RunBy,
    ...RunsOn,
    host_scopes: I.host_scopes,
    secrets: I.secrets,
    filled_settings: I.settings,
    ...Env,
  },
  closed,
);
type Install = Static<typeof InstallInput>;

export const install = defineAction({
  ...same,
  id: 'plugins.install',
  fix: 'remove',
  description:
    '把插件市场里的一个插件装进本空间。装上只是登记它的权限，谁能用还要到角色里勾；要填的密钥装好以后由人自己填。',
  use_when: '人说要装、要用市场里的某个插件。',
  not_for:
    '接入自己写的插件或自己的服务；只给自己装上一个空间已经装好的插件；接代码平台、工单平台。',
  examples: [
    { say: '把客户回访插件装上', args: { plugin: '客户回访' } },
    {
      say: '装客户回访，先只给客服部用',
      args: { plugin: '客户回访', departments: ['客服部'] },
    },
    {
      say: '客户回访装上，让大家自己选要不要装',
      args: { plugin: '客户回访', mode: 'self' },
    },
  ],
  input: InstallInput,
  page_only: ['host_scopes', 'secrets'],
  by_person: ['filled_settings', 'deploy_env', 'sealed_deploy_env'],
  on: OFFERED,
  ref: 'plugin',
  check: async (_tx, _userId, p) =>
    installed(p) ? { status: 409, code: 'module.already_installed' } : null,
  repeat: 'safe',
  async prepare(host, who, p, a) {
    const secret = toSeal(p.offer ? fieldsOf(p.offer) : [], a.filled_settings);
    return {
      fields: Object.keys(secret).length ? await host.vault.setting(who, 'seal', secret) : {},
      ...(envGiven(a)
        ? {
            env: await host.vault.setting(who, 'plugin_env', {
              id: p.moduleId,
              run_by: a.run_by,
              runner_id: a.runner,
              deploy_env: a.deploy_env,
              sealed_deploy_env: a.sealed_deploy_env,
            }),
          }
        : {}),
    } as { fields: SealedFields; env?: SealedEnv };
  },
  async run(tx, ctx, userId, p, a, { host, prepared }) {
    const s = settingsOf(host);
    const req = await asked(tx, p, a);
    // 页面上一次填完；AI 装的，密钥装好以后由人在「插件设置」里填
    const m = a.filled_settings
      ? await installModule(tx, ctx, s, userId, p.moduleId, req, prepared)
      : await installSaved(tx, ctx, s, userId, p.moduleId, req);
    return {
      name: p.name,
      module_id: p.moduleId,
      version: m.version,
      to_fill: (await unfilled(tx, m)).map((f) => f.title),
    };
  },
  async card(tx, userId, p, a, host) {
    const req = await asked(tx, p, a);
    const left = await tryOut(tx, userId, async (sp, ctx) =>
      unfilled(sp, await installSaved(sp, ctx, settingsOf(host), userId, p.moduleId, req)),
    );
    const m = p.offer!;
    const fields = fieldsOf(m);
    const settings = Object.entries(req.settings ?? {}).map(([k, v]) =>
      tr('ai.card.plugin.set', { name: fields.find((f) => f.key === k)!.title, value: String(v) }),
    );
    return {
      text: tr('ai.card.plugin.install', { name: p.name }),
      fields: [
        row('version', versionOf(p)),
        row('plugin_who', await policySaid(tx, req.policy!)),
        row('plugin_perms', orNone(permissionsSaid(m))),
        row('plugin_reads', orNone((m.host_scopes ?? []).map((x) => tr(`mk.scope.${x}`)))),
        ...(secretFieldsOf(m).length
          ? [row('plugin_secrets', list(secretFieldsOf(m).map((f) => f.title)))]
          : []),
        ...(await runsOnRows(tx, a)),
        ...(settings.length ? [row('plugin_settings', list(settings))] : []),
        ...(left.length ? [row('plugin_to_fill', list(left.map((f) => f.title)))] : []),
      ],
    };
  },
});

/** 由谁运行，说了才写 */
export async function runsOnRows(
  tx: Tx,
  a: { run_by?: string; service_url?: string; runner?: string; deploy_hosts?: string[] },
) {
  return [
    ...(a.run_by ? [row('plugin_run_by', tr(`mk.svc.${a.run_by}`))] : []),
    ...(a.service_url ? [row('address', a.service_url)] : []),
    ...(a.runner ? [row('plugin_runner', (await RUNNER.find(tx, a.runner, false)).name)] : []),
    ...(a.deploy_hosts?.length ? [row('plugin_hosts', list(a.deploy_hosts))] : []),
  ];
}

export const runnerId = async (tx: Tx, runner: string | undefined) =>
  runner === undefined ? undefined : (await idsOf(tx, RUNNER, [runner]))[0];

/** 要装成什么样；没说的：替所有人装好，它要的权限和密钥都同意——卡上一项项列着 */
async function asked(tx: Tx, p: Plugin, a: Install): Promise<InstallModuleRequest> {
  return {
    host_scopes: a.host_scopes ?? p.offer?.host_scopes ?? [],
    policy: await policyAsked(tx, null, a),
    settings: (a.filled_settings ?? plainSettings(p, a.settings)) as NonNullable<
      InstallModuleRequest['settings']
    >,
    run_by: a.run_by,
    service_url: a.service_url,
    runner_id: await runnerId(tx, a.runner),
    deploy_hosts: a.deploy_hosts,
    secrets: a.secrets,
  };
}

const toldSaid = (x: ReviewItem) =>
  (x.changes ?? []).map((c) =>
    tr('ai.card.plugin.told', {
      name: x.title,
      field: tr(`mk.told.${c.field}`),
      before: saidIn(c.field, c.before),
      after: saidIn(c.field, c.after),
    }),
  );
const saidIn = (field: string, text: string) =>
  field === 'undoable'
    ? tr(text ? 'mk.told.can_undo' : 'mk.told.no_undo')
    : text || tr('mk.told.none');

const breakSaid = (b: PluginBreak) =>
  tr(b.names.length ? 'ai.card.plugin.break_args' : 'ai.card.plugin.break_gone', {
    plugin: b.module_name,
    what: b.what,
    names: list(b.names),
  });

export const upgrade = defineAction({
  ...same,
  id: 'plugins.upgrade',
  fix: 'idle',
  description:
    '把装着的插件升级到市场上的新版本。新版本多要的权限、数据、密钥和改过的说明都列在确认卡上，人点了就算同意。',
  use_when: '人说要升级某个插件，或者说同意新版本。',
  not_for: '换谁来运行；改插件的设置；同意已经升级过、还在等复核的权限。',
  examples: [
    { say: '客户回访有新版本，升一下', args: { plugin: '客户回访' } },
    { say: '把客户回访升级到最新的', args: { plugin: '客户回访' } },
    { say: '同意客户回访的新版本', args: { plugin: '客户回访' } },
  ],
  input: Type.Object(
    { plugin: PluginRef, approve: UpgradeModuleRequest.properties.approve, ...Env, rev: Rev },
    closed,
  ),
  page_only: ['approve', 'rev'],
  by_person: ['deploy_env', 'sealed_deploy_env'],
  on: INSTALLED,
  ref: 'plugin',
  check: async (_tx, _userId, p) =>
    notInstalled(p) ?? (p.upgradable ? null : { status: 409, code: 'module.up_to_date' }),
  repeat: 'safe',
  prepare: async (host, who, p, a) =>
    p.row?.runBy === 'executor' || envGiven(a)
      ? host.vault.setting(who, 'plugin_env', {
          id: p.moduleId,
          upgrade: true,
          deploy_env: a.deploy_env,
          sealed_deploy_env: a.sealed_deploy_env,
        })
      : undefined,
  async run(tx, ctx, userId, p, a, { host, prepared }) {
    // AI 做的，要同意的都写在卡上，点了就是同意
    const req = { approve: a.approve ?? true, rev: a.rev };
    const env = prepared as SealedEnv | undefined;
    const m = await upgradeModule(tx, ctx, settingsOf(host), userId, p.moduleId, req, env);
    return { name: p.name, module_id: p.moduleId, version: m.version };
  },
  async card(tx, userId, p, _a, host) {
    const s = settingsOf(host);
    const review = await reviewOn(tx, s, p.moduleId);
    const told = review.filter((x) => x.kind === 'told');
    const agree = review.filter((x) => x.kind !== 'told');
    const breaks = await breaksOn(tx, s, p.moduleId);
    await tryOut(tx, userId, (sp, ctx) =>
      upgradeModule(sp, ctx, s, userId, p.moduleId, { approve: true }),
    );
    return {
      text: tr('ai.card.plugin.upgrade', { name: p.name }),
      fields: [
        row('now', p.shown.version),
        row('after', p.offer!.version),
        row(
          'plugin_agree',
          orNone(
            agree.map((x) =>
              tr('ai.card.plugin.set', {
                name: tr(`mk.rv.kind.${x.kind}`),
                value: x.kind === 'host_scope' ? tr(`mk.scope.${x.name}`) : x.title,
              }),
            ),
          ),
        ),
        // 说明改了的，改前改后都写在卡上，点了才算看过
        ...(told.length ? [row('plugin_told', told.flatMap(toldSaid).join('\n'))] : []),
        ...(breaks.length ? [row('plugin_breaks', breaks.map(breakSaid).join('\n'))] : []),
      ],
    };
  },
});

export const uninstall = defineAction({
  ...same,
  id: 'plugins.uninstall',
  fix: 'again',
  description:
    '把一个插件从本空间卸载。角色里给它的权限一起收回，它存的记录留着；重新装上以后权限要重新勾。',
  use_when: '人说不要某个插件了、把它卸掉。',
  not_for: '先停用、以后还要用；只从自己这里移除；删掉自己空间做的插件。',
  examples: [
    { say: '把客户回访卸载了', args: { plugin: '客户回访' } },
    { say: '客户回访没人用，不要了', args: { plugin: '客户回访' } },
    { say: '卸掉客户回访插件', args: { plugin: '客户回访' } },
  ],
  input: Type.Object({ plugin: PluginRef, rev: Rev }, closed),
  page_only: ['rev'],
  on: INSTALLED,
  ref: 'plugin',
  check: async (_tx, _userId, p) => notInstalled(p),
  async run(tx, ctx, userId, p, a, { host }) {
    await uninstallModule(tx, ctx, settingsOf(host), userId, p.moduleId, a.rev);
    return { name: p.name, module_id: p.moduleId };
  },
  async card(tx, userId, p, _a, host) {
    await tryOut(tx, userId, (sp, ctx) =>
      uninstallModule(sp, ctx, settingsOf(host), userId, p.moduleId),
    );
    return {
      text: tr('ai.card.plugin.uninstall', { name: p.name }),
      fields: [
        row('version', versionOf(p)),
        row('plugin_who', await policySaid(tx, policyOf(p.row!))),
        row('removed', tr('ai.card.plugin.uninstall_takes')),
        row('plugin_kept', tr('ai.card.plugin.uninstall_keeps')),
        ...(await waitsRow(tx, p.moduleId)),
        ...(p.offer ? [] : [row('note', tr('ai.card.plugin.gone'))]),
      ],
    };
  },
});

/** which plugins have it do things (§7.4), which tickets will stop at a step of it (docs/10 §13.6) */
async function waitsRow(tx: Tx, moduleId: string) {
  const users = await usedBy(tx, moduleId);
  const used = users.length
    ? [
        row(
          'plugin_used_by',
          users
            .map((u) => tr('ai.card.plugin.used_by', { plugin: u.module_name, what: u.what }))
            .join('\n'),
        ),
      ]
    : [];
  const { total, items } = await waitsFor(tx, moduleId);
  if (!total) return used;
  const list = items
    .slice(0, 5)
    .map((x) => tr('ai.card.plugin.waits_item', { no: x.no, step: x.step }))
    .join(tr('rv.log.sep'));
  return [...used, row('note', tr('ai.card.plugin.waits', { n: total, list }))];
}

export const state = defineAction({
  ...same,
  id: 'plugins.state',
  fix: 'change_back',
  description:
    '停用或重新启用一个装着的插件。停用以后它的按钮、页面和给 AI 的功能都用不了，权限和设置都留着。',
  use_when: '人说先停掉某个插件，或者把停用的插件重新打开。',
  not_for: '卸载插件；改谁能用上；只关掉给 AI 用的功能。',
  examples: [
    { say: '先把客户回访停掉', args: { plugin: '客户回访', state: 'disabled' } },
    { say: '发布公告重新启用', args: { plugin: '发布公告', state: 'enabled' } },
    { say: '客户回访插件关一下，等他们修好再开', args: { plugin: '客户回访', state: 'disabled' } },
  ],
  input: Type.Object(
    {
      plugin: PluginRef,
      state: {
        ...SetModuleStateRequest.properties.state,
        description: 'enabled 启用，disabled 停用',
      },
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  on: INSTALLED,
  ref: 'plugin',
  check: async (_tx, _userId, p) => notInstalled(p),
  async run(tx, ctx, userId, p, a, { host }) {
    const req = { state: a.state, rev: a.rev };
    await setModuleState(tx, ctx, settingsOf(host), userId, p.moduleId, req);
    return { name: p.name, module_id: p.moduleId, state: tr(`ai.card.plugin.${a.state}`) };
  },
  async card(tx, userId, p, a, host) {
    await tryOut(tx, userId, (sp, ctx) =>
      setModuleState(sp, ctx, settingsOf(host), userId, p.moduleId, { state: a.state }),
    );
    return {
      text: tr(`ai.card.plugin.do_${a.state}`, { name: p.name }),
      fields: [
        row('now', tr(`ai.card.plugin.${p.state}`)),
        row('after', tr(`ai.card.plugin.${a.state}`)),
        ...(a.state === 'disabled' ? await waitsRow(tx, p.moduleId) : []),
        ...(a.state === 'enabled' && p.row && pendingKeys(p.row).size
          ? [row('note', tr('ai.card.plugin.pending', { n: pendingKeys(p.row).size }))]
          : []),
      ],
    };
  },
});
