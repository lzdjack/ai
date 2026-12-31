// 自己空间做的插件：检查写得对不对、保存、接一个服务、删掉、改谁看得到。做事的代码在 service/custom-plugin-service.ts。
import {
  CheckYamlRequest,
  grants,
  SaveMcpRequest,
  SaveYamlRequest,
  SetVisibilityRequest,
  VISIBILITY_KEYS,
  type PluginManifest,
} from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { tr } from '../../service/i18n.ts';
import { inWorkspace, permissionsOf } from '../../service/iam-service.ts';
import {
  assertOwn,
  checkYaml,
  deleteCustom,
  saveMcp,
  saveYaml,
  setVisibility,
  type McpFound,
} from '../../service/custom-plugin-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { mcpOf } from '../../service/custom-plugins.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { MEMBER, ORG_UNIT } from '../members/targets.ts';
import { list, Rev, row, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import {
  idsOf,
  installed,
  OWN,
  settingsOf,
  tryOut,
  unitNames,
  userNames,
  versionOf,
  type Plugin,
} from './targets.ts';

const closed = { additionalProperties: false };
const made = {
  page: 'plugins',
  permission: 'core:plugins:create',
  whole_space: true,
  on: SPACE,
  ref: null,
} as const;
const Mine = Type.Optional(said('改的是自己空间做的哪个插件，用人说的名字；新做一个就不写'));
const Place = Type.Optional({
  ...SaveYamlRequest.properties.place,
  description:
    'flow 放在流程节点，ticket 放在工单操作按钮，both 两处都放；人没说就不写，新做的两处都放',
});
/** 说了名字的，找到是哪一个；种类不对的抛 */
const ownNamed = async (
  tx: Tx,
  userId: string,
  ref: string | undefined,
  kind: 'yaml' | 'mcp',
): Promise<Plugin | null> => {
  if (!ref) return null;
  const p = await OWN.find(tx, ref, false);
  await assertOwn(tx, userId, p.moduleId, kind);
  return p;
};

const Source = {
  ...CheckYamlRequest.properties.source,
  description: '插件文件的全文（YAML）：人给的，或者你照他说的写的',
};
const FILE = [
  'name: 部署到预发',
  'version: 1.0.0',
  'commands:',
  '  deploy: pnpm deploy:pre',
  'steps:',
  '  - run: deploy',
  '    title: 部署',
].join('\n');

export const checkFile = defineAction({
  ...made,
  id: 'plugins.check_file',
  fix: 'none',
  description: '检查一份插件文件写得对不对：哪一行有问题、做成以后有哪几步。只检查，不保存。',
  use_when: '人给了插件文件，问写得对不对；或者你写好以后、保存之前先看一遍。',
  not_for: '保存插件；检查工作流；检查仓库的代码。',
  examples: [
    { say: `看看这个插件写得对不对：\n${FILE}`, args: { source: FILE } },
    { say: `这份插件文件有没有写错：\n${FILE}`, args: { source: FILE } },
    { say: `先别存，检查一下这个插件：\n${FILE}`, args: { source: FILE } },
  ],
  input: Type.Object({ plugin: Mine, source: Source }, closed),
  level: 'direct',
  unsaid: 'do',
  check: (tx, userId, _w, a) =>
    refusalFrom(async () => a && (await ownNamed(tx, userId, a.plugin, 'yaml'))),
  async run(tx, _ctx, userId, _w, a) {
    const p = await ownNamed(tx, userId, a.plugin, 'yaml');
    const { name, issues, steps } = await checkYaml(tx, userId, {
      source: a.source,
      ...(p ? { id: p.moduleId } : {}),
    });
    return {
      name,
      steps,
      found: issues.length
        ? tr('ai.card.plugin.problems', { n: issues.length })
        : tr('ai.card.plugin.no_problem'),
      problems: issues.map((x) =>
        tr('ai.card.plugin.issue', { line: x.line, why: tr(`yp.err.${x.code}`, x.params) }),
      ),
    };
  },
  card: async () => ({ text: tr('action.plugins.check_file.title'), fields: [] }),
});

/** 能管插件的人存好就装上、跟着升级，这一条写在卡上 */
const goesLive = async (tx: Tx, userId: string) =>
  grants(await permissionsOf(tx, userId), 'core:plugins:manage')
    ? [row('note', tr('ai.card.plugin.goes_live'))]
    : [];

export const saveFile = defineAction({
  ...made,
  id: 'plugins.save_file',
  fix: 'change_back',
  description:
    '用一份插件文件（YAML）做一个自己空间的插件，或者把已经做的那个改成这份。能管理插件的人存好就直接装上。',
  use_when: '人说把这份插件存下来、照这个做一个插件、改自己做的插件。',
  not_for: '安装市场里的插件；接入一个服务；只检查写得对不对。',
  examples: [
    { say: `照这个做一个插件：\n${FILE}`, args: { source: FILE } },
    { say: `存成插件，只放在流程里用：\n${FILE}`, args: { source: FILE, place: 'flow' } },
    { say: `把这份插件保存下来：\n${FILE}`, args: { source: FILE } },
  ],
  input: Type.Object({ plugin: Mine, source: Source, place: Place, rev: Rev }, closed),
  page_only: ['rev'],
  level: 'confirm',
  check: (tx, userId, _w, a) =>
    refusalFrom(async () => a && (await ownNamed(tx, userId, a.plugin, 'yaml'))),
  async run(tx, ctx, userId, _w, a, { host }) {
    const p = await ownNamed(tx, userId, a.plugin, 'yaml');
    const req = { source: a.source, place: placeFor(p, a.place), rev: a.rev };
    const id = await saveYaml(tx, ctx, settingsOf(host), userId, p?.moduleId ?? null, req);
    const { name } = await checkYaml(tx, userId, { source: a.source, id });
    return { name, module_id: id };
  },
  async card(tx, userId, _w, a, host) {
    const p = await ownNamed(tx, userId, a.plugin, 'yaml');
    const req = { source: a.source, place: placeFor(p, a.place) };
    await tryOut(tx, userId, (sp, ctx) =>
      saveYaml(sp, ctx, settingsOf(host), userId, p?.moduleId ?? null, req),
    );
    const { name, steps } = await checkYaml(tx, userId, {
      source: a.source,
      ...(p ? { id: p.moduleId } : {}),
    });
    return {
      text: tr(p ? 'ai.card.plugin.save_change' : 'ai.card.plugin.save_new', { name: name! }),
      fields: [
        ...(p ? [row('now', versionOf(p))] : []),
        row('plugin_place', tr(`own.place.${req.place}`)),
        ...steps.map((x) => ({ label: x.title, value: x.detail })),
        ...(await goesLive(tx, userId)),
      ],
    };
  },
});
const placeFor = (p: Plugin | null, place: SaveYamlRequest['place'] | undefined) =>
  place ?? p?.custom?.place ?? 'both';

const M = SaveMcpRequest.properties;
const ServiceInput = Type.Object(
  {
    plugin: Mine,
    url: Type.Optional({
      ...M.url,
      description: '服务的地址，照人给的写；改已有的、地址不变就不写',
    }),
    name: Type.Optional({ ...M.name, description: '插件叫什么；改已有的、名字不变就不写' }),
    who: Type.Optional({
      ...M.who,
      description:
        '怎么登录这个服务：none 不用登录，shared 全空间用一个令牌，person 各人填自己的；人没说就不写',
    }),
    place: Place,
    how: Type.Optional(M.how),
    look: Type.Optional(M.look),
    apps: M.apps,
    host_scopes: M.host_scopes,
    hosted: M.hosted,
    deploy: Type.Optional(Type.Union([M.deploy, Type.Null()])),
    token: M.token,
    rev: Rev,
  },
  closed,
);
type Service = Static<typeof ServiceInput>;

/** 没说的照现在的；新接的用推荐的 */
function serviceAsked(p: Plugin | null, a: Service): Omit<SaveMcpRequest, 'token'> {
  const was = p?.pkg ? mcpOf(p.pkg) : null;
  const url = a.url ?? was?.url;
  const name = a.name ?? (p?.pkg?.manifestJson as PluginManifest | undefined)?.name;
  if (!url) throw new ApiFailure(400, 'custom.url_required');
  if (!name) throw new ApiFailure(400, 'custom.name_required');
  const deploy = a.deploy === undefined ? was?.deploy : a.deploy;
  return {
    url,
    name,
    who: a.who ?? was?.who ?? 'none',
    how: a.how ?? was?.how ?? 'token',
    look: a.look ?? was?.look ?? 'service',
    place: placeFor(p, a.place),
    apps: a.apps ?? was?.apps ?? [],
    host_scopes: a.host_scopes ?? [],
    hosted: a.hosted ?? was?.hosted ?? true,
    ...(deploy ? { deploy } : {}),
    rev: a.rev,
  };
}

export const connectService = defineAction({
  ...made,
  id: 'plugins.connect_service',
  fix: 'change_back',
  description:
    '把一个 MCP 服务接进来，做成自己空间的插件；已经接过的，换地址、改名字，或者重新读一遍它有哪些功能。要令牌的服务，令牌由人在页面上填。',
  use_when: '人给了一个 MCP 服务的地址说要接进来，或者说自己接的服务更新了、换地址了。',
  not_for: '安装市场里的插件；接代码平台、工单平台；加一个外部市场；用插件文件做插件。',
  examples: [
    {
      say: '把 https://visits.example.com/mcp 接进来，叫「回访助手」',
      args: { url: 'https://visits.example.com/mcp', name: '回访助手' },
    },
    {
      say: '接一个 MCP 服务，地址 https://kb.example.com/mcp，名字叫知识库，只放工单按钮里',
      args: { url: 'https://kb.example.com/mcp', name: '知识库', place: 'ticket' },
    },
    {
      say: '我们自己写的服务 https://ops.example.com/mcp 接成插件，叫运维工具，不用登录',
      args: { url: 'https://ops.example.com/mcp', name: '运维工具', who: 'none' },
    },
  ],
  input: ServiceInput,
  page_only: ['how', 'look', 'apps', 'host_scopes', 'hosted', 'deploy', 'rev'],
  by_person: ['token'],
  level: 'confirm',
  check: (tx, userId, _w, a) =>
    refusalFrom(async () => a && serviceAsked(await ownNamed(tx, userId, a.plugin, 'mcp'), a)),
  repeat: 'safe',
  async prepare(host, who, _w, a): Promise<McpFound> {
    const { id, req } = await inWorkspace(host.db, who.userId, who.ws, async (tx) => {
      const p = await ownNamed(tx, who.userId, a.plugin, 'mcp');
      return { id: p?.moduleId ?? null, req: serviceAsked(p, a) };
    });
    return host.vault.setting(who, 'plugin_service', {
      id,
      ...req,
      ...(a.token ? { token: a.token } : {}),
    });
  },
  async run(tx, ctx, userId, _w, a, { host, prepared }) {
    const p = await ownNamed(tx, userId, a.plugin, 'mcp');
    const req = serviceAsked(p, a);
    const was = p?.moduleId ?? null;
    const id = await saveMcp(tx, ctx, settingsOf(host), userId, was, req, prepared);
    const saved = await assertOwn(tx, userId, id);
    const m = saved.manifestJson as PluginManifest;
    return {
      name: m.name,
      module_id: id,
      tools: (m.contributes?.capabilities ?? []).map((c) => c.title ?? c.name),
    };
  },
  async card(tx, userId, _w, a) {
    const p = await ownNamed(tx, userId, a.plugin, 'mcp');
    const req = serviceAsked(p, a);
    return {
      text: tr(p ? 'ai.card.plugin.service_change' : 'ai.card.plugin.service_new', {
        name: req.name,
      }),
      fields: [
        ...(p ? [row('now', versionOf(p))] : []),
        row('address', req.url),
        row('plugin_login', tr(`ai.card.plugin.login_${req.who}`)),
        row('plugin_place', tr(`own.place.${req.place}`)),
        row('plugin_tools', tr('ai.card.plugin.all_tools')),
        ...(await goesLive(tx, userId)),
      ],
    };
  },
});

const own = { page: 'plugins', on: OWN, ref: 'plugin', level: 'confirm' } as const;
const Which = said('自己空间做的哪个插件，用人说的名字；人没说就先问');

export const deleteOwn = defineAction({
  ...own,
  id: 'plugins.delete_own',
  permission: 'core:plugins:create',
  whole_space: true,
  fix: 'again',
  description:
    '删掉自己空间做的一个插件，市场里就没有了。这个空间还装着的要先卸载；别的空间已经装上的还能用。',
  use_when: '人说自己做的、自己接的那个插件不要了，从市场里删掉。',
  not_for: '卸载一个装着的插件；移除一个外部市场；停用插件。',
  examples: [
    { say: '我做的「部署到预发」插件删掉吧', args: { plugin: '部署到预发' } },
    { say: '市场里我们自己那个部署到预发不要了', args: { plugin: '部署到预发' } },
    { say: '删除自己做的插件「部署到预发」', args: { plugin: '部署到预发' } },
  ],
  input: Type.Object({ plugin: Which }, closed),
  check: (tx, userId, p) =>
    refusalFrom(async () => {
      await assertOwn(tx, userId, p.moduleId);
      if (installed(p)) throw new ApiFailure(409, 'custom.still_installed');
    }),
  async run(tx, ctx, userId, p, _a, { host }) {
    await deleteCustom(tx, ctx, settingsOf(host), userId, p.moduleId);
    return { name: p.name };
  },
  card: async (_tx, _userId, p) => ({
    text: tr('ai.card.plugin.delete_own', { name: p.name }),
    fields: [
      row('version', versionOf(p)),
      row('plugin_seen_by', tr(`pub.level.${p.pkg!.visibility}`)),
      row('plugin_kept', tr('ai.card.plugin.delete_keeps')),
    ],
  }),
});

const names = (description: string) =>
  Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 200, description }),
  );
const seenAsked = async (
  tx: Tx,
  a: { visibility: SetVisibilityRequest['visibility']; people?: string[]; departments?: string[] },
) => ({
  visibility: a.visibility,
  user_ids: await idsOf(tx, MEMBER, a.people ?? []),
  department_ids: await idsOf(tx, ORG_UNIT, a.departments ?? []),
});
const seenSaid = async (
  tx: Tx,
  x: { visibility: string; user_ids: string[]; department_ids: string[] },
) =>
  x.visibility === 'people'
    ? list([...(await userNames(tx, x.user_ids)), ...(await unitNames(tx, x.department_ids))])
    : tr(`pub.level.${x.visibility}`);

export const visibility = defineAction({
  ...own,
  id: 'plugins.visibility',
  permission: null,
  fix: 'change_back',
  description:
    '改自己空间做的插件谁在市场里看得到：只有自己、指定的人和部门、整个空间，或者放到公共目录让所有团队都能装。',
  use_when: '人说把自己做的插件分享、发布给谁，或者收回来。',
  not_for: '改装着的插件谁能用上；发布版本上线；分享对话。',
  examples: [
    {
      say: '我做的部署到预发给全空间都看得到',
      args: { plugin: '部署到预发', visibility: 'workspace' },
    },
    {
      say: '部署到预发这个插件只分享给客服部',
      args: { plugin: '部署到预发', visibility: 'people', departments: ['客服部'] },
    },
    { say: '部署到预发收回来，只给我自己看', args: { plugin: '部署到预发', visibility: 'self' } },
  ],
  input: Type.Object(
    {
      plugin: Which,
      visibility: {
        ...SetVisibilityRequest.properties.visibility,
        description: 'self 只有自己，people 指定的人和部门，workspace 整个空间，public 所有团队',
      },
      people: names('people 时给哪些人：名字或邮箱'),
      departments: names('people 时给哪些部门，用人说的名字'),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  check: (tx, userId, p) =>
    refusalFrom(async () => {
      const perms = await permissionsOf(tx, userId);
      const needs = VISIBILITY_KEYS[p.pkg?.visibility ?? 'self'];
      if (!grants(perms, needs)) throw new ApiFailure(403, 'auth.forbidden', { permission: needs });
      await assertOwn(tx, userId, p.moduleId);
    }),
  async run(tx, ctx, userId, p, a) {
    const to = await seenAsked(tx, a);
    await setVisibility(tx, ctx, userId, p.moduleId, { ...to, rev: a.rev });
    return { name: p.name, module_id: p.moduleId, who: await seenSaid(tx, to) };
  },
  async card(tx, userId, p, a) {
    const to = await seenAsked(tx, a);
    await tryOut(tx, userId, (sp, ctx) => setVisibility(sp, ctx, userId, p.moduleId, to));
    const now = {
      visibility: p.pkg!.visibility,
      user_ids: p.pkg!.shareUserIds,
      department_ids: p.pkg!.shareDepartmentIds,
    };
    return {
      text: tr('ai.card.plugin.visibility', { name: p.name }),
      fields: [
        row('now', await seenSaid(tx, now)),
        row('after', await seenSaid(tx, to)),
        ...(a.visibility === 'public' ? [row('note', tr('pub.level.public_sub'))] : []),
      ],
    };
  },
});
