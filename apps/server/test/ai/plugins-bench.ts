// 演示空间里「插件市场」这一块（action-bench.ts 用）：例子里说到的插件、部门、外部市场都先备好，页面上每个按钮送的是什么
// 也写在这里，页面给的都是编号。
import type {
  CapabilityList,
  CustomPlugin,
  ModuleRow,
  PluginMarket,
  PluginMarketList,
} from '@cloudcraft/core-protocol';
import { startGitHttp } from '../../../../fixtures/mcp-code-service/index.ts';
import { startMcpAppService } from '../../../../fixtures/mcp-app-service/index.ts';
import { withWorkspaceTx } from '../../src/db/client.ts';
import { orgUnits } from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import type { Args, PageAt, Press, Ready, Stage } from './action-stages.ts';
import { SECRET } from './settings-bench.ts';

/** action-bench.ts 里那个插件的编号 */
const VISITS = 'visits';
const REPO = 'demo/plugins';

/** 客户反馈要别的插件替它安排回访；外呼助手和客户回访都做得了 */
const feedback = {
  manifest: {
    id: 'feedback',
    name: '客户反馈',
    version: '1.0.0',
    needs: [{ key: 'arrange_visit', what: '安排回访', gives: { customer: '客户' } }],
    contributes: { capabilities: [] },
  },
  deploy: { run: 'demo/feedback:1', port: 8080, env: [] },
};
const caller = {
  manifest: {
    id: 'caller',
    name: '外呼助手',
    version: '1.0.0',
    permissions: [{ action: 'call', name: '打电话' }],
    contributes: {
      capabilities: [
        {
          name: 'call',
          kind: 'command',
          title: '打电话回访',
          required_permission: 'call',
          input_schema: {
            type: 'object',
            properties: { customer: { type: 'string', title: '客户' } },
          },
        },
      ],
    },
  },
  deploy: { run: 'demo/caller:1', port: 8080, env: [] },
};
export const TOGETHER = [feedback, caller];

const file = (name: string, craft = '') =>
  [
    `name: ${name}`,
    'version: 1.0.0',
    ...(craft ? [`craft: ${craft}`] : []),
    'commands:',
    '  go: pnpm go',
    'steps:',
    '  - run: go',
  ].join('\n');

/** 不用登录的 MCP 服务，和一个谁都能读的仓库，里面是插件清单 */
export async function pluginServices() {
  const svc = await startMcpAppService({ token: '' });
  const git = await startGitHttp();
  git.tokens.add('');
  git.createRepo(REPO);
  git.commit(REPO, 'master', 'notice.yaml', file('发版通知'));
  git.commit(
    REPO,
    'master',
    'cloudcraft-market.json',
    JSON.stringify({
      name: '团队插件',
      plugins: [{ id: 'notice', kind: 'yaml', source: 'notice.yaml', place: 'both' }],
    }),
  );
  git.branch(REPO, 'stable', 'master');
  return {
    service: svc.url,
    market: git.urlOf(REPO),
    async close() {
      await svc.close();
      await git.close();
    },
  };
}

const EVERYBODY = { mode: 'auto', role_ids: [], department_ids: [] };

/** 客服部、运营组 */
async function units({ s, db, picked }: Ready) {
  await withWorkspaceTx(db, s, async (tx, ctx) => {
    for (const name of ['客服部', '运营组'])
      picked.set(name, (await insertRow(tx, ctx, orgUnits, { name })).id);
  });
  picked.set('客户回访', VISITS);
}

/** 空间的主人自己做一个插件：存好就装上了 */
async function make({ send, picked }: Ready, name: string, craft?: string) {
  const { id } = await send<CustomPlugin>('POST', '/own-plugins/yaml', {
    source: file(name, craft),
    place: 'both',
  });
  picked.set(name, id);
  return id;
}

/** 客户回访装着，先只给运营组；要读的数据都还没同意，另一个自己做的「发布公告」也装着 */
async function installed(x: Ready) {
  await units(x);
  const { send, picked } = x;
  await send('POST', `/modules/${VISITS}/install`, {
    host_scopes: [],
    policy: { ...EVERYBODY, department_ids: [picked.get('运营组')] },
    settings: { every: 5 },
  });
  await make(x, '发布公告');
}

/** 自己做的「部署到预发」，没装；先只给王敏看得到 */
async function own(x: Ready) {
  await units(x);
  const id = await make(x, '部署到预发');
  await x.send('DELETE', `/modules/${id}`);
  await x.send('PUT', `/own-plugins/${id}/visibility`, {
    visibility: 'people',
    user_ids: [await x.person('王敏')],
    department_ids: [],
  });
}

const pluginOf = async ({ get, id }: PageAt, name: unknown) =>
  (await get<{ items: ModuleRow[] }>('/modules')).items.find((m) => m.id === id(name))!;
const ids = (x: PageAt, given: unknown) => ((given ?? []) as string[]).map(x.id);
const policyOf = (x: PageAt, was: object = EVERYBODY) => ({
  ...was,
  ...(x.args.mode ? { mode: x.args.mode } : {}),
  ...(x.args.roles ? { role_ids: ids(x, x.args.roles) } : {}),
  ...(x.args.departments ? { department_ids: ids(x, x.args.departments) } : {}),
});

/** 那个插件的抽屉里的一个按钮 */
const on =
  (method: NonNullable<Press['method']>, to: string, body: (m: ModuleRow, x: PageAt) => object) =>
  async (x: PageAt): Promise<Press> => {
    const m = await pluginOf(x, x.args.plugin);
    return { method, url: `/modules/${m.id}/${to}`, body: body(m, x) };
  };
/** 功能写的是名字，页面给它自己的编号 */
const byName = (all: readonly { name: string; title: string }[], given: unknown) =>
  Object.fromEntries(
    Object.entries(given as Args).map(([title, v]) => [
      all.find((t) => t.title === title)!.name,
      v,
    ]),
  );

/** 那个插件里能用来回滚的功能 */
const rollbackOf = async (get: (url: string) => Promise<CapabilityList>, plugin: string) =>
  (await get('/capabilities')).items.find(
    (c) => c.module_id === plugin && c.craft.includes('rollback'),
  )!.tool.name;

const market = async ({ get }: PageAt, name: unknown) =>
  (await get<PluginMarketList>('/plugin-markets')).items.find((m) => m.name === name)!;

const BUTTONS: Record<string, (x: PageAt) => Promise<Press>> = {
  'plugins.install': on('POST', 'install', (m, x) => ({
    host_scopes: m.host_scopes.map((h) => h.scope),
    policy: policyOf(x),
    // 要给它的服务用的密钥，页面上默认都勾着
    secrets: ['key'],
  })),
  'plugins.upgrade': on('POST', 'upgrade', (m) => ({ approve: true, rev: m.rev })),
  'plugins.uninstall': async (x) => {
    const m = await pluginOf(x, x.args.plugin);
    return { method: 'DELETE', url: `/modules/${m.id}?rev=${m.rev}` };
  },
  'plugins.state': on('PUT', 'state', (m, x) => ({ state: x.args.state, rev: m.rev })),
  'plugins.who_can': on('PUT', 'install-policy', (m, x) => ({
    policy: policyOf(x, m.install_policy!),
    rev: m.rev,
  })),
  'plugins.runtime': on('PUT', 'runtime', (m, { args }) => ({
    ...(args.run_by ? { run_by: args.run_by } : {}),
    ...(args.service_url ? { service_url: args.service_url } : {}),
    ...(args.call_limits ? { call_limits: { ...m.call_limits, ...args.call_limits } } : {}),
    rev: m.rev,
  })),
  'plugins.approve': on('POST', 'permissions/approve', (m, { args }) => ({
    host_scopes: args.only ? ['projects:read'] : m.host_scopes.map((h) => h.scope),
  })),
  'plugins.ai_tools': on('PUT', 'ai-tools', (m, { args }) => ({
    tools: byName(m.ai_tools!, args.tools),
    rev: m.rev,
  })),
  'plugins.no_confirm': on('PUT', 'no-confirm', (m, { args }) => ({
    tools: byName(m.flow_tools!, args.tools),
    rev: m.rev,
  })),
  'plugins.use_myself': async ({ args, id }) => ({
    method: args.on ? 'POST' : 'DELETE',
    url: `/modules/${id(args.plugin)}/self-install`,
  }),
  'plugins.slot': async ({ args, id, get }) => {
    return {
      method: 'PUT',
      url: '/craft/rollback/mapping',
      body: {
        ...(args.project ? { project_id: id(args.project) } : {}),
        capability: args.plugin
          ? {
              module_id: id(args.plugin),
              tool: await rollbackOf(get, id(args.plugin)),
            }
          : null,
      },
    };
  },
  'plugins.link': async ({ args, id }) => ({
    method: 'PUT',
    url: '/modules/feedback/links/arrange_visit',
    body: {
      project_id: args.project ? id(args.project) : null,
      to:
        args.with === null
          ? null
          : args.with === '客户回访'
            ? { module_id: VISITS, target: 'plan' }
            : { module_id: 'caller', target: 'call' },
    },
  }),
  'plugins.add_record': async ({ args, id }) => {
    const { plugin, item, ...body } = args;
    return {
      url: `/modules/${id(plugin)}/records`,
      body: { ...body, ...(item ? { ticket_id: id(item) } : {}) },
    };
  },
  'plugins.settings': async ({ args, id }) => ({
    method: 'PUT',
    url: `/modules/${id(args.plugin)}/settings`,
    body: { scope: 'workspace', values: { every: (args.values as Args)['回访间隔'] } },
  }),
  'plugins.fill_secret': async ({ args, id }) => ({
    method: 'PUT',
    url: `/modules/${id(args.plugin)}/settings`,
    body: { scope: 'workspace', values: { key: SECRET } },
  }),
  'plugins.save_file': async ({ args }) => ({
    url: '/own-plugins/yaml',
    body: { source: args.source, place: args.place ?? 'both' },
  }),
  'plugins.connect_service': async ({ args }) => ({
    url: '/own-plugins/mcp',
    body: {
      url: args.url,
      name: args.name,
      who: args.who ?? 'none',
      how: 'token',
      look: 'service',
      place: args.place ?? 'both',
    },
  }),
  'plugins.delete_own': async ({ args, id }) => ({
    method: 'DELETE',
    url: `/own-plugins/${id(args.plugin)}`,
  }),
  'plugins.visibility': async (x) => {
    const m = await pluginOf(x, x.args.plugin);
    return {
      method: 'PUT',
      url: `/own-plugins/${m.id}/visibility`,
      body: {
        visibility: x.args.visibility,
        user_ids: [],
        department_ids: ids(x, x.args.departments),
      },
    };
  },
  'plugins.add_market': async ({ args }) => ({
    url: '/plugin-markets',
    body: { url: args.url, ...(args.branch ? { branch: args.branch } : {}) },
  }),
  'plugins.sync_market': async (x) => ({
    url: `/plugin-markets/${(await market(x, x.args.market)).id}/sync`,
  }),
  'plugins.remove_market': async (x) => {
    const m = await market(x, x.args.market);
    return { method: 'DELETE', url: `/plugin-markets/${m.id}?rev=${m.rev}` };
  },
};

/** 加了「团队插件」这个市场 */
const withMarket: Partial<Stage> = {
  plugin_services: true,
  async ready(x) {
    const { id } = await x.send<PluginMarket>('POST', '/plugin-markets', {
      url: x.picked.get('市场地址'),
    });
    x.picked.set('团队插件', id);
  },
};

const MORE: Record<string, Partial<Stage>> = {
  'plugins.install': { ready: units },
  'plugins.upgrade': {
    // 装的时候是老版本：少要一样数据，也没有要填的设置
    async ready(x) {
      await installed(x);
      await x.su.query(
        `update workspace_modules set version = '0.9.0', manifest_sha256 = 'old',
           manifest_json = (jsonb_set(manifest_json::jsonb, '{version}', '"0.9.0"')
             #- '{contributes,configuration}' #- '{host_scopes,1}')::json
         where workspace_id = $1 and module_id = $2`,
        [x.s.workspaceId, VISITS],
      );
    },
  },
  'plugins.state': {
    async ready(x) {
      await installed(x);
      await x.send('PUT', `/modules/${x.picked.get('发布公告')}/state`, { state: 'disabled' });
    },
  },
  'plugins.runtime': {
    async ready(x) {
      await installed(x);
      await x.send('PUT', `/modules/${VISITS}/runtime`, {
        run_by: 'self',
        service_url: 'https://old.example.com/mcp',
      });
    },
  },
  'plugins.ai_tools': {
    async ready(x) {
      await installed(x);
      const tools = { list: 'ask', plan: 'ask', move: 'off' };
      await x.send('PUT', `/modules/${VISITS}/ai-tools`, { tools });
    },
  },
  'plugins.no_confirm': {
    async ready(x) {
      await installed(x);
      await x.send('PUT', `/modules/${VISITS}/no-confirm`, { tools: { move: true } });
    },
  },
  'plugins.use_myself': {
    own: true,
    now: 'select module_id, user_id from module_user_installs where workspace_id = $1 and deleted_at is null order by 1, 2',
    // 两个都让大家自己装；发布公告主人已经给自己装上了
    async ready(x) {
      await installed(x);
      const mine = x.picked.get('发布公告')!;
      for (const id of [VISITS, mine])
        await x.send('PUT', `/modules/${id}/install-policy`, {
          policy: { ...EVERYBODY, mode: 'self' },
        });
      await x.send('POST', `/modules/${mine}/self-install`);
    },
  },
  'plugins.slot': {
    now: 'select project_id, module_id, tool from craft_mappings where workspace_id = $1 and deleted_at is null order by 1, 2',
    // 整个空间现在用的是另一个插件
    async ready(x) {
      const old = await make(x, '旧的回滚', 'rollback');
      await make(x, '一键回滚', 'rollback');
      const tool = await rollbackOf((url) => x.send('GET', url), old);
      await x.send('PUT', '/craft/rollback/mapping', { capability: { module_id: old, tool } });
      x.picked.set('商城', x.s.projectId);
    },
  },
  'plugins.link': {
    now: 'select module_id, need, project_id, to_module_id, target, args from plugin_links where workspace_id = $1 and deleted_at is null order by 1, 2, 3',
    // 整个空间现在用的是外呼助手
    async ready(x) {
      await installed(x);
      for (const id of ['feedback', 'caller']) await x.send('POST', `/modules/${id}/install`);
      await x.send('PUT', '/modules/feedback/links/arrange_visit', {
        project_id: null,
        to: { module_id: 'caller', target: 'call' },
      });
      x.picked.set('客户反馈', 'feedback');
      x.picked.set('外呼助手', 'caller');
      x.picked.set('商城', x.s.projectId);
    },
  },
  'plugins.add_record': {
    // 插件自己的数据不进云匠的操作记录
    unlogged: true,
    async ready(x) {
      await installed(x);
      for (const [type, id] of [
        ['workspace', null],
        ['project', x.s.projectId],
      ])
        await x.su.query(
          `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
           values ($1, $2, $3, $4, $5)`,
          [x.s.workspaceId, x.s.userId, `ext:${VISITS}:visits:edit`, type, id],
        );
    },
  },
  'plugins.check_file': { no_button: true, asks: true, press: async () => null },
  'plugins.connect_service': {
    plugin_services: true,
    more: (picked) => ({ url: picked.get('服务地址') }),
  },
  'plugins.delete_own': { ready: own },
  'plugins.visibility': { ready: own },
  'plugins.add_market': {
    plugin_services: true,
    more: (picked) => ({ url: picked.get('市场地址') }),
  },
  // 仓库没变：只记下刚读过一次
  'plugins.sync_market': { ...withMarket, unlogged: true },
  'plugins.remove_market': withMarket,
};
/** 自己从头做的，不用先装什么 */
const FRESH = [
  'plugins.check_file',
  'plugins.save_file',
  'plugins.connect_service',
  'plugins.add_market',
];

export const PLUGIN_STAGES: Record<string, Stage> = Object.fromEntries(
  [...new Set([...Object.keys(BUTTONS), ...Object.keys(MORE)])].map((id) => [
    id,
    {
      ...(FRESH.includes(id) ? {} : { ready: installed }),
      press: BUTTONS[id] ?? (async () => null),
      ...MORE[id],
    },
  ]),
);
