// 插件装上以后怎么用：谁能用上、由谁运行、同意新权限、哪些功能给 AI、流程里哪些不用再问、装给自己、按钮用哪个插件、存一条
// 记录。做事的代码在 service/module-service.ts、plugin-call-service.ts。
import {
  AddModuleRecordRequest,
  ApproveModulePermissionsRequest,
  CALL_LIMIT_DEFAULTS,
  CallLimits,
  canonicalJson,
  extKey,
  CraftSlotSchema,
  SetAiToolsRequest,
  SetCraftMappingRequest,
  SetPluginLinkRequest,
  SetNoConfirmRequest,
  type CraftPluginSlot,
} from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import type { ActorCtx, Tx } from '../../db/client.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { policyOf } from '../../service/install-policy.ts';
import { environmentIn } from '../../service/log-source-service.ts';
import { aiToolsOf, manifestOf, pendingKeys, scopesOf } from '../../service/module-keys.ts';
import {
  addRecord,
  approvePermissions,
  installedForMe,
  installForMe,
  setAiTools,
  setInstallPolicy,
  setModuleRuntime,
  setNoConfirm,
  type SealedEnv,
} from '../../service/module-service.ts';
import { namedIn } from '../../service/named.ts';
import { linkAt, optionsFor, setLink, type LinkChoice } from '../../service/plugin-links.ts';
import { craftMappingAt, setCraftMapping } from '../../service/plugin-call-service.ts';
import { defineAction, refusalFrom, type ActionRun } from '../define.ts';
import { ItemRef, otherTicket } from '../item/ticket.ts';
import { changes, list, PROJECT, REPO, Rev, row, said, type Change } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { Env, envGiven, RunBy, runnerId, RunsOn, runsOnRows } from './lifecycle.ts';
import { policyAsked, PolicyFields } from './policy.ts';
import {
  byKey,
  INSTALLED,
  notInstalled,
  PluginRef,
  policySaid,
  settingsOf,
  tryOut,
  type Plugin,
} from './targets.ts';

const closed = { additionalProperties: false };
const managed = {
  page: 'plugins',
  permission: 'core:plugins:manage',
  whole_space: true,
  level: 'confirm',
  on: INSTALLED,
  ref: 'plugin',
} as const;

/** 停用着的、没装的，改不了 */
const notRunning = (p: Plugin) =>
  notInstalled(p) ?? (p.state === 'enabled' ? null : { status: 409, code: 'module.disabled' });

export const whoCan = defineAction({
  ...managed,
  id: 'plugins.who_can',
  fix: 'change_back',
  description:
    '改谁能用上一个装着的插件：所有人，或者只给几个角色、部门；替他们装好，或者让他们自己装。能做哪些事仍看各人的角色。',
  use_when: '人说某个插件只给谁用、开给所有人，或者改成自己装。',
  not_for: '给角色加插件的权限；停用插件；只给自己装上或移除；自己空间做的插件谁在市场里看得到。',
  examples: [
    { say: '客户回访只给客服部用', args: { plugin: '客户回访', departments: ['客服部'] } },
    {
      say: '客户回访开给所有人',
      args: { plugin: '客户回访', roles: [], departments: [] },
    },
    { say: '客户回访改成大家自己装', args: { plugin: '客户回访', mode: 'self' } },
  ],
  input: Type.Object({ plugin: PluginRef, ...PolicyFields, rev: Rev }, closed),
  page_only: ['rev'],
  check: async (_tx, _userId, p) => notInstalled(p),
  async run(tx, ctx, userId, p, a, { host }) {
    const policy = await policyAsked(tx, policyOf(p.row!), a);
    const req = { policy, rev: a.rev };
    await setInstallPolicy(tx, ctx, settingsOf(host), userId, p.moduleId, req);
    return { name: p.name, module_id: p.moduleId, who: await policySaid(tx, policy) };
  },
  async card(tx, userId, p, a, host) {
    const policy = await policyAsked(tx, policyOf(p.row!), a);
    await tryOut(tx, userId, (sp, ctx) =>
      setInstallPolicy(sp, ctx, settingsOf(host), userId, p.moduleId, { policy }),
    );
    return {
      text: tr('ai.card.plugin.who_can', { name: p.name }),
      fields: [
        row('now', await policySaid(tx, policyOf(p.row!))),
        row('after', await policySaid(tx, policy)),
      ],
    };
  },
});

const Limits = Type.Partial(CallLimits);

type RuntimeAsk = {
  run_by?: 'author' | 'self' | 'executor';
  service_url?: string;
  runner?: string;
  deploy_hosts?: string[];
  call_limits?: Partial<CallLimits> | null;
};
const runtimeAsked = async (tx: Tx, p: Plugin, a: RuntimeAsk) => ({
  run_by: a.run_by,
  service_url: a.service_url,
  runner_id: await runnerId(tx, a.runner),
  deploy_hosts: a.deploy_hosts,
  // 只说了一项的，别的照旧
  call_limits: a.call_limits && {
    ...CALL_LIMIT_DEFAULTS,
    ...p.row!.callLimits,
    ...a.call_limits,
  },
});
const limitsSaid = (x: CallLimits) =>
  tr('ai.card.plugin.limits', {
    seconds: x.timeout_seconds,
    at_once: x.concurrency,
    minute: x.per_minute,
  });

export const runtime = defineAction({
  ...managed,
  id: 'plugins.runtime',
  fix: 'change_back',
  description:
    '改一个插件的服务由谁运行：开发者的、自己部署的，或者跑在自己的执行器上；也改每次最多等多久、同时几次、一分钟几次。启动服务要填的值由人在页面上填。',
  use_when: '人说插件换成我们自己的服务、换一台执行器跑，或者改调用的上限。',
  not_for: '停用插件；改插件自己的设置；给执行器改名、停用执行器。',
  examples: [
    {
      say: '客户回访改用我们自己部署的服务，地址是 https://visits.example.com/mcp',
      args: {
        plugin: '客户回访',
        run_by: 'self',
        service_url: 'https://visits.example.com/mcp',
      },
    },
    { say: '客户回访换回开发者的服务', args: { plugin: '客户回访', run_by: 'author' } },
    {
      say: '客户回访一分钟最多调 30 次',
      args: { plugin: '客户回访', call_limits: { per_minute: 30 } },
    },
  ],
  input: Type.Object(
    {
      plugin: PluginRef,
      run_by: RunBy,
      ...RunsOn,
      call_limits: Type.Optional(
        Type.Union([Limits, Type.Null()], {
          description:
            '只写要改的：timeout_seconds 一次最多等几秒，concurrency 同时最多几次，per_minute 一分钟最多几次；null 是改回默认',
        }),
      ),
      ...Env,
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  by_person: ['deploy_env', 'sealed_deploy_env'],
  check: async (_tx, _userId, p) => notInstalled(p),
  repeat: 'safe',
  prepare: async (host, who, p, a) =>
    envGiven(a)
      ? host.vault.setting(who, 'plugin_env', {
          id: p.moduleId,
          run_by: a.run_by,
          runner_id: a.runner,
          deploy_env: a.deploy_env,
          sealed_deploy_env: a.sealed_deploy_env,
        })
      : undefined,
  async run(tx, ctx, userId, p, a, { host, prepared }) {
    const req = { ...(await runtimeAsked(tx, p, a)), rev: a.rev };
    const env = prepared as SealedEnv | undefined;
    const m = await setModuleRuntime(tx, ctx, settingsOf(host), userId, p.moduleId, req, env);
    return { name: p.name, module_id: p.moduleId, run_by: tr(`mk.svc.${m.runBy}`) };
  },
  async card(tx, userId, p, a, host) {
    const req = await runtimeAsked(tx, p, a);
    const after = await tryOut(tx, userId, (sp, ctx) =>
      setModuleRuntime(sp, ctx, settingsOf(host), userId, p.moduleId, req),
    );
    const now = p.row!;
    const moved: Change[] = [
      [
        tr('ai.card.f.plugin_run_by'),
        tr(`mk.svc.${now.runBy}`),
        tr(`mk.svc.${after.runBy}`),
      ] satisfies Change,
      [
        tr('ai.card.f.plugin_calls'),
        limitsSaid(now.callLimits ?? CALL_LIMIT_DEFAULTS),
        limitsSaid(after.callLimits ?? CALL_LIMIT_DEFAULTS),
      ] satisfies Change,
    ].filter(([, was, is]) => was !== is);
    return {
      text: tr('ai.card.plugin.runtime', { name: p.name }),
      fields: [
        ...changes(moved),
        ...(await runsOnRows(tx, {
          service_url: a.service_url,
          runner: a.runner,
          deploy_hosts: a.deploy_hosts,
        })),
      ],
    };
  },
});

/** 等着同意的：新权限，和还没同意的数据 */
const waiting = (p: Plugin) => {
  const m = manifestOf(p.row!);
  const pending = pendingKeys(p.row!);
  const agreed = scopesOf(p.row!);
  return {
    keys: (m.permissions ?? [])
      .map((x) => ({ key: extKey(p.moduleId, x.action), name: x.name }))
      .filter((x) => pending.has(x.key)),
    scopes: (m.host_scopes ?? [])
      .filter((x) => !agreed.includes(x))
      .map((x) => ({ key: x, name: tr(`mk.scope.${x}`) })),
  };
};
const toApprove = (
  p: Plugin,
  a: { only?: string[] } & ApproveModulePermissionsRequest,
): ApproveModulePermissionsRequest => {
  if (a.keys || a.host_scopes) return { keys: a.keys, host_scopes: a.host_scopes };
  const { keys, scopes } = waiting(p);
  const all = [...keys, ...scopes].map((x) => ({ id: x.key, name: x.name }));
  const picked = new Set(
    a.only
      ? a.only.map((x) => namedIn(all, x, 'plugin_permission.named').id)
      : all.map((x) => x.id),
  );
  return {
    keys: keys.map((x) => x.key).filter((x) => picked.has(x)),
    host_scopes: scopes.map((x) => x.key).filter((x) => picked.has(x)),
  };
};

export const approve = defineAction({
  ...managed,
  id: 'plugins.approve',
  no_rev: 'pick',
  fix: 'change_back',
  description:
    '同意一个装着的插件还在等的权限和要读的数据。同意以后可以在角色里勾给别人，不会自动给任何人。',
  use_when: '人说同意、批准某个插件新要的权限或数据。',
  not_for: '升级插件；给角色加权限；放行 AI 被拦下的一件事。',
  examples: [
    { say: '同意客户回访新要的权限', args: { plugin: '客户回访' } },
    {
      say: '客户回访要的「读项目」可以给，别的先不给',
      args: { plugin: '客户回访', only: ['读项目'] },
    },
    { say: '客户回访等着复核的都通过吧', args: { plugin: '客户回访' } },
  ],
  input: Type.Object(
    {
      plugin: PluginRef,
      only: Type.Optional(
        Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
          minItems: 1,
          maxItems: 50,
          description: '只同意哪几项，用名字；不写就是等着的全部',
        }),
      ),
      ...ApproveModulePermissionsRequest.properties,
    },
    closed,
  ),
  page_only: ['keys', 'host_scopes'],
  check: async (_tx, _userId, p) => notRunning(p),
  async run(tx, ctx, userId, p, a, { host }) {
    const req = toApprove(p, a);
    await approvePermissions(tx, ctx, settingsOf(host), userId, p.moduleId, req);
    return { name: p.name, module_id: p.moduleId };
  },
  async card(tx, userId, p, a, host) {
    const req = toApprove(p, a);
    await tryOut(tx, userId, (sp, ctx) =>
      approvePermissions(sp, ctx, settingsOf(host), userId, p.moduleId, req),
    );
    const { keys, scopes } = waiting(p);
    const names = (all: { key: string; name: string }[], given: readonly string[] = []) =>
      all.filter((x) => given.includes(x.key)).map((x) => x.name);
    const [perms, reads] = [names(keys, req.keys), names(scopes, req.host_scopes)];
    return {
      text: tr('ai.card.plugin.approve', { name: p.name }),
      fields: [
        ...(perms.length ? [row('plugin_perms', list(perms))] : []),
        ...(reads.length ? [row('plugin_reads', list(reads))] : []),
      ],
    };
  },
});

export const aiTools = defineAction({
  ...managed,
  id: 'plugins.ai_tools',
  fix: 'change_back',
  description:
    '改一个插件的哪些功能给 AI 同事用：不给用、用之前要确认、直接用。会改东西的只能是前两种。没说到的照旧。',
  use_when: '人说让 AI 能用、不能用某个插件的某个功能，或者用之前要不要问。',
  not_for: '流程里跑到这一步要不要确认；停用整个插件；改 AI 自己做事要不要问。',
  examples: [
    {
      say: '客户回访的「查回访」让 AI 直接用，不用问我',
      args: { plugin: '客户回访', tools: { 查回访: 'direct' } },
    },
    {
      say: '别让 AI 用客户回访的「约回访」',
      args: { plugin: '客户回访', tools: { 约回访: 'off' } },
    },
    {
      say: 'AI 用客户回访改回访时间之前先问我',
      args: { plugin: '客户回访', tools: { 改回访时间: 'ask' } },
    },
  ],
  input: Type.Object(
    {
      plugin: PluginRef,
      tools: {
        ...SetAiToolsRequest.properties.tools,
        description: '{ 功能的名字: off 不给用 / ask 要确认 / direct 直接用 }',
      },
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  check: async (_tx, _userId, p) => notRunning(p),
  async run(tx, ctx, userId, p, a, { host }) {
    const tools = byKey(toolKeys(aiToolsOf(p.row!)), a.tools);
    const req = { tools, rev: a.rev };
    await setAiTools(tx, ctx, settingsOf(host), userId, p.moduleId, req);
    return { name: p.name, module_id: p.moduleId };
  },
  async card(tx, userId, p, a, host) {
    const now = aiToolsOf(p.row!);
    const tools = byKey(toolKeys(now), a.tools);
    await tryOut(tx, userId, (sp, ctx) =>
      setAiTools(sp, ctx, settingsOf(host), userId, p.moduleId, { tools }),
    );
    return {
      text: tr('ai.card.plugin.ai_tools', { name: p.name }),
      fields: changes(
        now.flatMap((t): Change[] => {
          const to = tools[t.name];
          return to && to !== t.mode
            ? [[t.title, tr(`mk.ai_mode.${t.mode}`), tr(`mk.ai_mode.${to}`)]]
            : [];
        }),
      ),
    };
  },
});
const toolKeys = (all: readonly { name: string; title: string }[]) =>
  all.map((t) => ({ key: t.name, title: t.title }));

export const noConfirm = defineAction({
  ...managed,
  id: 'plugins.no_confirm',
  fix: 'change_back',
  description:
    '改流程跑到一个插件的某一步时要不要停下来等人确认。只省掉那一次确认，权限照样检查；有的功能一定要确认，关不掉。',
  use_when: '人说流程里用某个插件的功能不用再问、或者改回要确认。',
  not_for: 'AI 同事用插件功能前要不要问；改流程的步骤；放行 AI 被拦下的一件事。',
  examples: [
    {
      say: '流程里跑客户回访的「约回访」不用再确认了',
      args: { plugin: '客户回访', tools: { 约回访: true } },
    },
    {
      say: '客户回访的「改回访时间」，流程走到那里还是要问一下',
      args: { plugin: '客户回访', tools: { 改回访时间: false } },
    },
    {
      say: '工作流里「约回访」这步别停下来等人点了',
      args: { plugin: '客户回访', tools: { 约回访: true } },
    },
  ],
  input: Type.Object(
    {
      plugin: PluginRef,
      tools: {
        ...SetNoConfirmRequest.properties.tools,
        description: '{ 功能的名字: true 不用确认 / false 要确认 }',
      },
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  check: async (_tx, _userId, p) => notRunning(p),
  async run(tx, ctx, userId, p, a, { host }) {
    const req = { tools: byKey(toolKeys(p.flowTools), a.tools), rev: a.rev };
    await setNoConfirm(tx, ctx, settingsOf(host), userId, p.moduleId, req);
    return { name: p.name, module_id: p.moduleId };
  },
  async card(tx, userId, p, a, host) {
    const tools = byKey(toolKeys(p.flowTools), a.tools);
    await tryOut(tx, userId, (sp, ctx) =>
      setNoConfirm(sp, ctx, settingsOf(host), userId, p.moduleId, { tools }),
    );
    const how = (on: boolean) => tr(on ? 'ai.card.plugin.no_ask' : 'ai.card.plugin.asks');
    return {
      text: tr('ai.card.plugin.no_confirm', { name: p.name }),
      fields: changes(
        p.flowTools.flatMap((t): Change[] => {
          const to = tools[t.name];
          return to !== undefined && to !== t.no_confirm
            ? [[t.title, how(t.no_confirm), how(to)]]
            : [];
        }),
      ),
    };
  },
});

/** 撤回自己记着改之前、改之后的：现在还是改完的样子才写回去 */
const assertStill = (run: ActionRun, same: { changed: boolean; still: boolean }, name: string) => {
  if (!same.changed) throw new ApiFailure(409, 'action.cannot_undo');
  if (!same.still) throw new ApiFailure(409, 'action.changed_since', { name });
};

export const useMyself = defineAction({
  id: 'plugins.use_myself',
  page: 'plugins',
  permission: null,
  description:
    '把空间里已经装好、让成员自己选的插件，装给说话的人自己，或者从他这里移除。只影响他一个人。',
  use_when: '人说自己要用某个插件、给自己装上，或者自己不想用了。',
  not_for: '把插件装进整个空间、从空间卸载；改别人能不能用。',
  examples: [
    { say: '客户回访给我自己装上', args: { plugin: '客户回访', on: true } },
    { say: '我不用发布公告了，从我这里去掉', args: { plugin: '发布公告', on: false } },
    { say: '我也想用客户回访', args: { plugin: '客户回访', on: true } },
  ],
  input: Type.Object(
    { plugin: PluginRef, on: Type.Boolean({ description: 'true 装上，false 移除' }) },
    closed,
  ),
  level: 'undoable',
  no_rev: 'pick',
  on: INSTALLED,
  ref: 'plugin',
  check: async (_tx, _userId, p) => notInstalled(p),
  async run(tx, ctx, userId, p, a, { host }) {
    const was = !!(await installedForMe(tx, userId, p.moduleId));
    await installForMe(tx, ctx, settingsOf(host), userId, p.moduleId, a.on);
    const now = tr(`ai.card.plugin.${a.on ? 'mine' : 'not_mine'}`);
    return { name: p.name, module_id: p.moduleId, on: a.on, was, now };
  },
  async undo(tx: Tx, ctx: ActorCtx, run: ActionRun) {
    const r = run.result as { name: string; module_id: string; on: boolean; was: boolean };
    const userId = ctx.actorUserId!;
    const now = !!(await installedForMe(tx, userId, r.module_id));
    assertStill(run, { changed: r.on !== r.was, still: now === r.on }, r.name);
    await installForMe(tx, ctx, {}, userId, r.module_id, r.was);
  },
  card: async (_tx, _userId, p, a) => ({
    text: tr(`ai.card.plugin.${a.on ? 'mine_on' : 'mine_off'}`, { name: p.name }),
    fields: [],
  }),
});

type Level = { project_id?: string; repo_id?: string; env_id?: string };
interface SlotRun extends Record<string, unknown> {
  slot: CraftPluginSlot;
  level: Level;
  was: { module_id: string; tool: string } | null;
  now: { module_id: string; tool: string } | null;
}
const M = SetCraftMappingRequest.properties;
const SlotInput = Type.Object(
  {
    slot: Type.Optional({ ...CraftSlotSchema, description: 'rollback 是「紧急回滚」；不写就是它' }),
    plugin: Type.Optional(
      Type.Union([PluginRef, Type.Null()], { description: '用哪个插件；null 是不用插件了' }),
    ),
    tool: Type.Optional(said('用它的哪个功能；它只有一个能用的就不用写')),
    project: Type.Optional(said('只在哪个项目里这样，用人说的名字；不写就是整个空间')),
    repo: Type.Optional(said('只对哪个仓库这样，要和环境一起说')),
    environment: Type.Optional(said('只对哪个环境这样，要和仓库一起说')),
    capability: Type.Optional(M.capability),
  },
  closed,
);
async function slotAsked(
  tx: Tx,
  a: {
    slot?: CraftPluginSlot;
    plugin?: string | null;
    tool?: string;
    project?: string;
    repo?: string;
    environment?: string;
    capability?: { module_id: string; tool: string } | null;
  },
) {
  const slot = a.slot ?? 'rollback';
  const project = a.project ? await PROJECT.find(tx, a.project, false) : null;
  const level: Level = {
    ...(project ? { project_id: project.id } : {}),
    ...(a.repo ? { repo_id: (await REPO.find(tx, a.repo, false)).id } : {}),
    ...(a.environment
      ? {
          env_id: project ? (await environmentIn(tx, project.id, a.environment)).id : a.environment,
        }
      : {}),
  };
  const where = project?.name ?? tr('ai.card.plugin.whole_space');
  if (a.capability !== undefined || a.plugin === null || a.plugin === undefined) {
    if (a.capability === undefined && a.plugin === undefined)
      throw new ApiFailure(400, 'craft.plugin_required');
    return { slot, level, where, capability: a.capability ?? null, says: a.capability?.tool ?? '' };
  }
  const p = await INSTALLED.find(tx, a.plugin, false);
  const able = (p.shown.contributes?.capabilities ?? []).filter((c) => c.craft?.includes(slot));
  if (!able.length) throw new ApiFailure(400, 'craft.slot_not_offered');
  const all = able.map((c) => ({ id: c.name, name: c.title ?? c.name }));
  const tool = a.tool || all.length > 1 ? namedIn(all, a.tool ?? '', 'plugin_tool.named') : all[0]!;
  return {
    slot,
    level,
    where,
    capability: { module_id: p.moduleId, tool: tool.id },
    says: `${p.name} · ${tool.name}`,
  };
}
const mayBe = (x: SlotRun['was'], y: SlotRun['was']) =>
  x?.module_id === y?.module_id && x?.tool === y?.tool;

export const slot = defineAction({
  id: 'plugins.slot',
  page: 'plugins',
  permission: null,
  description: '选「紧急回滚」按钮用哪个插件的功能来做，整个空间一样，或者只在某个项目里这样。',
  use_when: '人说回滚按钮用哪个插件、换一个，或者不用插件了。',
  not_for: '现在就回滚一次；安装插件；改流程里的步骤。',
  examples: [
    { say: '回滚按钮用一键回滚来做', args: { plugin: '一键回滚' } },
    { say: '商城的回滚改用一键回滚', args: { plugin: '一键回滚', project: '商城' } },
    { say: '回滚别用插件了', args: { plugin: null } },
  ],
  input: SlotInput,
  page_only: ['capability'],
  level: 'undoable',
  no_rev: 'pick',
  on: SPACE,
  ref: null,
  check: (tx, _userId, _w, a) => refusalFrom(async () => a && (await slotAsked(tx, a))),
  async run(tx, ctx, userId, _w, a) {
    const { slot, level, capability, where } = await slotAsked(tx, a);
    const was = await craftMappingAt(tx, slot, level);
    const mapping = await setCraftMapping(tx, ctx, userId, slot, { ...level, capability });
    return { place: where, slot, level, was, now: capability, mapping } satisfies SlotRun;
  },
  async undo(tx, ctx, run) {
    const r = run.result as unknown as SlotRun;
    const now = await craftMappingAt(tx, r.slot, r.level);
    const same = { changed: !mayBe(r.was, r.now), still: mayBe(now, r.now) };
    assertStill(run, same, tr('action.plugins.slot.title'));
    await setCraftMapping(tx, ctx, ctx.actorUserId!, r.slot, { ...r.level, capability: r.was });
  },
  async card(tx, _userId, _w, a) {
    const { capability, where, says } = await slotAsked(tx, a);
    return {
      text: tr('ai.card.plugin.slot'),
      fields: [
        row('scope', where),
        row('uses', capability ? says : tr('ai.card.plugin.slot_none')),
      ],
    };
  },
});

const LinkInput = Type.Object(
  {
    plugin: PluginRef,
    need: said('它要做的哪件事、要看的哪项内容，用人说的名字'),
    with: Type.Optional(
      Type.Union([PluginRef, Type.Null()], {
        description: '由哪个插件来做；null 是断开，谁都不做',
      }),
    ),
    tool: Type.Optional(said('用那个插件的哪个功能、哪项内容；它只有一个合适的就不用写')),
    project: Type.Optional(said('只在哪个项目里这样，用人说的名字；不写就是所有项目')),
    from: Type.Optional(
      Type.Record(Type.String(), Type.String(), {
        description: '内容怎么对应：{ 那个功能要填的一项: 给过去的哪一项 }；人没说就不写',
      }),
    ),
    fixed: Type.Optional(
      Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), {
        description: '每次都填一样的：{ 那个功能要填的一项: 值 }；人没说就不写',
      }),
    ),
    chosen: Type.Optional(SetPluginLinkRequest.properties.to),
  },
  closed,
);
interface LinkRun extends Record<string, unknown> {
  name: string;
  what: string;
  place: string;
  module_id: string;
  need: string;
  project_id: string | null;
  was: LinkChoice | null;
  now: LinkChoice | null;
}
async function linkAsked(tx: Tx, p: Plugin, a: Static<typeof LinkInput>) {
  const needs = p.row ? (manifestOf(p.row).needs ?? []) : [];
  if (!needs.length) throw new ApiFailure(400, 'need.none', { name: p.name });
  const { id: key } = namedIn(
    needs.map((n) => ({ id: n.key, name: n.what })),
    a.need,
    'plugin_need.named',
  );
  const need = needs.find((n) => n.key === key)!;
  const project = a.project ? await PROJECT.find(tx, a.project, false) : null;
  const at = {
    need,
    projectId: project?.id ?? null,
    where: project?.name ?? tr('ai.card.plugin.every_project'),
  };
  if (a.chosen !== undefined) return { ...at, to: a.chosen };
  if (a.with === null) return { ...at, to: null };
  if (a.with === undefined) throw new ApiFailure(400, 'need.who_required');
  const other = await INSTALLED.find(tx, a.with, false);
  const able = (await optionsFor(tx, p.moduleId, key)).filter(
    (o) => o.module_id === other.moduleId,
  );
  if (!able.length) throw new ApiFailure(404, 'need.no_such_option');
  const all = able.map((o) => ({ id: o.target, name: o.target_title }));
  if (!a.tool && all.length > 1)
    throw new ApiFailure(400, 'need.which_tool', {
      name: other.name,
      names: all.map((o) => o.name).join('、'),
    });
  const { id: target } = a.tool ? namedIn(all, a.tool, 'plugin_tool.named') : all[0]!;
  const option = able.find((o) => o.target === target)!;
  const input = (said: string) =>
    option.inputs.find((i) => i.key === said || i.title === said)?.key ?? said;
  const gives = Object.entries(need.kind === 'data' ? {} : (need.gives ?? {}));
  const given = (said: string) =>
    gives.find(([k, means]) => k === said || means === said)?.[0] ?? said;
  const args =
    a.from || a.fixed
      ? {
          ...option.args,
          ...Object.fromEntries(
            Object.entries(a.from ?? {}).map(([k, v]) => [input(k), { from: given(v) }]),
          ),
          ...Object.fromEntries(
            Object.entries(a.fixed ?? {}).map(([k, value]) => [input(k), { value }]),
          ),
        }
      : undefined;
  return { ...at, to: { module_id: other.moduleId, target, ...(args ? { args } : {}) } };
}
const sameLink = (x: LinkChoice | null, y: LinkChoice | null) =>
  canonicalJson(x) === canonicalJson(y);

export const link = defineAction({
  id: 'plugins.link',
  page: 'plugins',
  permission: null,
  description:
    '一个插件要别的插件替它做一件事、或者要看别的插件放在事项上的内容时，选由哪个插件来做；换一个、断开也是它。',
  use_when: '人说某个插件的某件事改用哪个插件来做、让两个插件配合起来，或者把它们断开。',
  not_for: '马上做一次那件事；改流程里的步骤；选「紧急回滚」按钮用哪个插件；安装插件。',
  examples: [
    {
      say: '客户反馈的安排回访，用客户回访的约回访来做',
      args: { plugin: '客户反馈', need: '安排回访', with: '客户回访', tool: '约回访' },
    },
    {
      say: '商城这个项目里，客户反馈安排回访改用外呼助手',
      args: { plugin: '客户反馈', need: '安排回访', with: '外呼助手', project: '商城' },
    },
    {
      say: '客户反馈别再让别的插件安排回访了',
      args: { plugin: '客户反馈', need: '安排回访', with: null },
    },
  ],
  input: LinkInput,
  page_only: ['chosen'],
  no_rev: 'pick',
  level: 'undoable',
  on: INSTALLED,
  ref: 'plugin',
  check: (tx, _userId, p, a) =>
    refusalFrom(async () => {
      const no = notInstalled(p);
      if (no) throw new ApiFailure(no.status, no.code);
      if (a) await linkAsked(tx, p, a);
    }),
  async run(tx, ctx, userId, p, a) {
    const { need, projectId, where, to } = await linkAsked(tx, p, a);
    const was = await linkAt(tx, p.moduleId, need.key, projectId);
    const now = await setLink(tx, ctx, userId, p.moduleId, need.key, projectId, to);
    return {
      name: p.name,
      what: need.what,
      place: where,
      module_id: p.moduleId,
      need: need.key,
      project_id: projectId,
      was,
      now,
    } satisfies LinkRun;
  },
  async undo(tx, ctx, run) {
    const r = run.result as unknown as LinkRun;
    const now = await linkAt(tx, r.module_id, r.need, r.project_id);
    assertStill(run, { changed: !sameLink(r.was, r.now), still: sameLink(now, r.now) }, r.what);
    await setLink(tx, ctx, ctx.actorUserId!, r.module_id, r.need, r.project_id, r.was);
  },
  async card(tx, userId, p, a) {
    const { need, projectId, where, to } = await linkAsked(tx, p, a);
    const done = await tryOut(tx, userId, (sp, ctx) =>
      setLink(sp, ctx, userId, p.moduleId, need.key, projectId, to),
    );
    const option =
      done &&
      (await optionsFor(tx, p.moduleId, need.key)).find(
        (o) => o.module_id === done.module_id && o.target === done.target,
      );
    const gives = need.kind === 'data' ? {} : (need.gives ?? {});
    const pairs = option
      ? Object.entries(done.args ?? {}).map(([k, v]) =>
          tr('ai.card.plugin.set', {
            name: option.inputs.find((i) => i.key === k)?.title ?? k,
            value: 'from' in v ? (gives[v.from] ?? v.from) : String(v.value),
          }),
        )
      : [];
    return {
      text: tr('ai.card.plugin.link', { name: p.name, what: need.what }),
      fields: [
        row('scope', where),
        row(
          'uses',
          option
            ? `${option.module_name} · ${option.target_title}`
            : tr('ai.card.plugin.link_none'),
        ),
        ...(pairs.length ? [row('plugin_pairs', pairs.join('\n'))] : []),
      ],
    };
  },
});

export const keepRecord = defineAction({
  id: 'plugins.add_record',
  page: 'plugins',
  permission: null,
  fix: 'change_back',
  description: '往一个插件自己的数据里存一条记录，能写明是哪张单的。要有这个插件的写权限。',
  use_when: '人说在某个插件里记一条、存一条它的数据。',
  not_for: '用插件的功能去做一件事；记到云匠的工单里；记住本人的习惯。',
  examples: [
    {
      say: '在客户回访里给 M-8 记一条：客户说已经好了',
      args: {
        plugin: '客户回访',
        action: 'visits:edit',
        entity_type: 'note',
        item: 'M-8',
        data: { text: '客户说已经好了' },
      },
    },
    {
      say: '客户回访里存一条备注：下周再打一次',
      args: {
        plugin: '客户回访',
        action: 'visits:edit',
        entity_type: 'note',
        data: { text: '下周再打一次' },
      },
    },
    {
      say: '把「M-12 的客户没接电话」存进客户回访',
      args: {
        plugin: '客户回访',
        action: 'visits:edit',
        entity_type: 'note',
        item: 'M-12',
        data: { text: '客户没接电话' },
      },
    },
  ],
  input: Type.Object(
    {
      plugin: PluginRef,
      action: {
        ...AddModuleRecordRequest.properties.action,
        description: '用它的哪项写权限，写它的英文名，像 visits:edit',
      },
      entity_type: {
        ...AddModuleRecordRequest.properties.entity_type,
        description: '哪一种记录，插件自己定的英文名',
      },
      item: Type.Optional(ItemRef),
      data: {
        ...AddModuleRecordRequest.properties.data,
        description: '存什么：{ 名字: 值 }，照人说的写',
      },
    },
    closed,
  ),
  level: 'confirm',
  no_rev: 'new',
  on: INSTALLED,
  ref: 'plugin',
  // 没装、停用着、没有这项权限，都由保存的代码说：和看记录是同一处判断
  check: async () => null,
  async run(tx, ctx, userId, p, a, { host }) {
    const { item, action, entity_type, data } = a;
    const req = { action, entity_type, data };
    const ticket_id = item && (await otherTicket(tx, item)).id;
    const s = settingsOf(host);
    // 存了什么只有能看这个插件数据的人看得到，不留在操作记录里
    const kept = await addRecord(tx, ctx, s, userId, p.moduleId, { ...req, ticket_id });
    return { name: p.name, module_id: p.moduleId, record: { ...kept, data: null } };
  },
  async card(tx, userId, p, a, host) {
    const { item, action, entity_type, data } = a;
    const req = { action, entity_type, data };
    const t = item ? await otherTicket(tx, item) : null;
    await tryOut(tx, userId, (sp, ctx) =>
      addRecord(sp, ctx, settingsOf(host), userId, p.moduleId, { ...req, ticket_id: t?.id }),
    );
    return {
      text: tr('ai.card.plugin.add_record', { name: p.name }),
      fields: [
        ...(t ? [row('item', t.title)] : []),
        row('text', typeof a.data === 'string' ? a.data : JSON.stringify(a.data)),
      ],
    };
  },
});
