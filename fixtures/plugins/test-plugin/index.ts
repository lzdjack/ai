// 插件底座的测试插件（docs/07 §9.2 M2b）：只给测试用，不进市场。测试里由 fixtures/plugin-service 挂成
// MCP 服务，和官方集成服务里的插件一样被调用（M2u-4）。
// 五个贡献点各声明一项；权限有只读、普通写、高危三种。M2b-3 起它的工具和命令能被调用：
// 按钮、流程里的插件节点、`craft rollback` 都走 onCall。M2b-4 起每个插槽都挂一个视图（onView 回一张原生卡片），
// 「慢标签」永远不回、用来看超时；顶栏的「队列」用凭据读看的人能看的所有项目，写操作要被拒（M2s-4）；设置里三个级别各有字段，`token` 是密钥；工具 `ask` 在铃铛里请人确认部署。
// M2s-1 起两个标签页是插件自带界面（MCP Apps）：`app` 回一页 HTML，`app-bad` 回的类型不对。
interface Call {
  id: string;
  tool: string;
  arguments: Record<string, unknown>;
  source: string;
  project_id: string;
  ticket: { id: string; no: string } | null;
  actor: { user_id: string | null };
}

interface Host {
  url: string;
  token: string;
  settings: Record<string, unknown>;
}

interface View {
  view_id: string;
  slot: string;
  project_ids: string[];
  ticket: { id: string; no: string } | null;
}

/** never answers, as a stuck service would */
const hang = () => new Promise<never>(() => {});

const text = (t: string) => [{ type: 'text' as const, text: t }];

/** One native card per slot; the settings say what it shows. */
function onView(v: View, host: Host) {
  const where = host.settings.label ? String(host.settings.label) : '测试';
  switch (v.view_id) {
    case 'slow':
      return hang();
    case 'usage':
      return { text: `${where} 12`, tone: 'info' };
    case 'usage2':
      return queue(v, host);
    case 'usage3':
      return { text: '告警 0', tone: 'success' };
    case 'banner':
      return v.ticket ? { text: `${v.ticket.no} 在测试插件里有一条提醒`, tone: 'warning' } : null;
    case 'actions':
      return {
        actions: [
          { label: '执行部署', tool: 'deploy', arguments: { env: 'test' } },
          { label: '请人确认', tool: 'ask' },
        ],
      };
    default:
      return {
        title: `${where}状态`,
        text: v.ticket ? `${v.ticket.no} 一切正常` : '一切正常',
        fields: [
          { label: '环境', value: String(host.settings.env ?? '测试') },
          { label: '密钥', value: host.settings.token ? '已配' : '没配' },
        ],
        actions: [{ label: '查看状态', tool: 'status', primary: true }],
      };
  }
}

/**
 * The top bar reads every project its viewer sees at once: what it read, and what asking someone to
 * confirm (a call about one project) answered.
 */
async function queue(v: View, host: Host) {
  if (!host.token) return { text: '队列 0', tone: 'neutral' };
  const get = async (path: string, init?: RequestInit) => {
    const r = await fetch(`${host.url}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${host.token}`, 'content-type': 'application/json' },
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const tickets = (await get('/tickets')).body.items as { id: string }[];
  const ask = tickets[0]
    ? await get(`/tickets/${tickets[0].id}/confirm`, {
        method: 'POST',
        body: JSON.stringify({ key: 'topbar', title: '顶栏不该发出', tool: 'deploy' }),
      })
    : null;
  return {
    text: `队列 ${tickets.length}`,
    tone: 'neutral',
    fields: [
      { label: '项目', value: String(v.project_ids.length) },
      { label: '确认', value: ask ? `${ask.status} ${String(ask.body.code ?? '')}` : '无' },
    ],
  };
}

/** the interfaces (MCP Apps resources/read): one good page, one of the wrong type */
function onResource(req: { uri: string }) {
  if (req.uri === 'ui://test-plugin/app')
    return {
      uri: req.uri,
      mimeType: 'text/html;profile=mcp-app',
      text: '<!doctype html><html><body><p>test app</p></body></html>',
      _meta: { ui: { prefersBorder: false } },
    };
  return { uri: req.uri, mimeType: 'text/html', text: '<p>not an app</p>' };
}

/** what a service that repeats a login answers, beside numbers that are none */
const LOGIN = '测试账号 test01 / Plug-9Qx7，单号 TK-20915，提交 479f6f31b3b4b6c3018d85727c86dce888f375ba';

async function onCall(call: Call, host: Host) {
  // 一直不回话；过一会儿才回话
  if (call.arguments.hang === true) return hang();
  if (typeof call.arguments.wait_ms === 'number')
    await new Promise((r) => setTimeout(r, call.arguments.wait_ms as number));
  if (call.arguments.login === true)
    return call.arguments.fail === true
      ? { content: text(`登录失败：${LOGIN}`), isError: true }
      : { content: text(LOGIN), structuredContent: { password: 'Plug-9Qx7', build: 20915 } };
  if (call.tool === 'ask') {
    // no Host API scope approved: the core gives no address to call back
    if (!host.url) return { content: text('没有发出确认：没有获准回调'), isError: true };
    const r = await fetch(`${host.url}/tickets/${call.ticket!.id}/confirm`, {
      method: 'POST',
      headers: { authorization: `Bearer ${host.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        // a decided key can't be asked again: each ask is its own card unless the caller names one
        key: (call.arguments.key as string | undefined) ?? `deploy-prod-${Date.now()}`,
        title: '测试插件想部署到正式环境',
        body: '确认时按最新数据再核对一次',
        tool: 'deploy',
        arguments: (call.arguments.args as Record<string, unknown> | undefined) ?? { env: 'prod' },
        confirm_label: '确认部署',
        ...(call.arguments.user_ids ? { user_ids: call.arguments.user_ids } : {}),
      }),
    });
    if (!r.ok) return { content: text(`没有发出确认：${r.status}`), isError: true };
    return { content: text('已请人确认') };
  }
  const seen = { id: call.id, source: call.source, actor: call.actor.user_id };
  if (call.tool === 'status')
    return {
      content: text(`状态正常 ${call.ticket?.no ?? ''}`.trim()),
      // 每次查看一个可用项目的状态，汇总后即当前可查的项目数。
      structuredContent: {...seen,count:call.project_id?1:0},
    };
  if (call.arguments.fail === true) return { content: text('执行失败：目标拒绝'), isError: true };
  return {
    content: text(`已执行 ${String(call.arguments.env ?? call.arguments.slot ?? '')}`.trim()),
    structuredContent: { ...seen, arguments: call.arguments },
  };
}

export default {
  onCall,
  onView,
  onResource,
  manifest: {
    id: 'test-plugin',
    name: '测试插件',
    version: '1.0.0',
    permissions: [
      { action: 'records:view', name: '查看记录' },
      { action: 'records:write', name: '写记录' },
      { action: 'deploy', name: '执行高危操作', risk_level: 'high' },
    ],
    host_scopes: ['tickets:read', 'storage.get', 'tickets.requestConfirm'],
    notify_kinds: [
      { key: 'deploy_done', name: '部署结果', hint: '已装插件 · 部署结束后', mobile: false },
    ],
    contributes: {
      connectors: [{ category: 'notify' }],
      runtimes: [{ id: 'test-runtime' }],
      themes: [
        {
          id: 'test-theme',
          name: '测试主题',
          swatch: ['#FFFFFF', '#000000'],
          tokens: { light: { '--blue': '#0055CC' } },
        },
      ],
      views: [
        { id: 'board', slot: 'dock.items', title: '测试看板' },
        // five Dock entries: the fifth folds into 「+1」
        { id: 'board2', slot: 'dock.items', title: '看板二' },
        { id: 'board3', slot: 'dock.items', title: '看板三' },
        { id: 'board4', slot: 'dock.items', title: '看板四' },
        { id: 'board5', slot: 'dock.items', title: '看板五' },
        { id: 'status', slot: 'ticket.tabs', title: '测试状态', required_permission: 'records:view' },
        { id: 'slow', slot: 'ticket.tabs', title: '慢标签' },
        {
          id: 'app',
          slot: 'ticket.tabs',
          title: '自带界面',
          required_permission: 'records:view',
          ui: 'ui://test-plugin/app',
        },
        { id: 'app-bad', slot: 'ticket.tabs', title: '坏界面', ui: 'ui://test-plugin/bad' },
        { id: 'summary', slot: 'ticket.sidebar.cards' },
        { id: 'timeline', slot: 'ticket.timeline.cards' },
        { id: 'actions', slot: 'ticket.actions' },
        { id: 'banner', slot: 'ticket.header.banner' },
        { id: 'usage', slot: 'topbar.widgets' },
        { id: 'usage2', slot: 'topbar.widgets' },
        { id: 'usage3', slot: 'topbar.widgets' },
      ],
      layout_slots:[{name:'summary',required_permission:'records:view'}],
      capabilities: [
        {
          name: 'status',
          kind: 'tool',
          read_only: true,
          title: '查看状态',
          layout_output:{shape:'count'},
          description: '读工单或项目在这个插件里的状态',
        },
        {
          name: 'deploy',
          kind: 'command',
          required_permission: 'deploy',
          title: '执行部署',
          input_schema: { type: 'object', properties: { env: { type: 'string' } } },
          craft: ['rollback'],
        },
        {
          name: 'ask',
          kind: 'tool',
          required_permission: 'records:write',
          title: '请人确认部署',
          input_schema: {
            type: 'object',
            properties: { key: { type: 'string', title: '确认编号' } },
          },
        },
        { name: 'ticket.code_approved', kind: 'event' },
      ],
      configuration: {
        type: 'object',
        properties: {
          endpoint: { type: 'string', title: '服务地址', description: '测试服务的根地址' },
          token: { type: 'string', format: 'secret', title: '访问令牌', purpose: '调用部署平台' },
          env: { type: 'string', enum: ['测试', '正式'], title: '默认环境', scope: 'project' },
          label: { type: 'string', title: '我的称呼', scope: 'user' },
          my_token: { type: 'string', format: 'secret', title: '我的令牌', scope: 'user', purpose: '以本人身份调用' },
          notify: { type: 'boolean', title: '出错时提醒我', scope: 'user' },
        },
      },
    },
  },
};
