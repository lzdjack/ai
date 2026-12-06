// 测试用企业 MCP 服务（docs/07 M2t-5；06 §12.2「企业的界面」、§12.3）：只给测试和《企业插件接入指南》
// 演示用，不依赖任何产品代码，只用 Node 自带的 http。
// 依据：MCP 2025-06-18 Streamable HTTP（回应一律 JSON）；MCP Apps（SEP-1865）的 `_meta.ui.resourceUri`、
//   `_meta.ui.visibility`、`resources/read` 和 MIME `text/html;profile=mcp-app`。
// 有一个界面（看板）、一个只读工具、一个会改东西的工具、一个只给界面用的工具；会改东西的工具调用时
// 如果带了云匠的回调地址（`_meta["cloudcraft/host"]`），就用它回调 Host API 读一下项目，结果记在调用记录里。
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const BOARD = 'ui://board/main';
const MIME = 'text/html;profile=mcp-app';

const TOOLS = [
  {
    name: 'list_items',
    title: '看板事项',
    description: '列出看板上的事项',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { resourceUri: BOARD } },
  },
  {
    name: 'add_item',
    title: '加一项',
    description: '往看板上加一项，并回调云匠读一下项目',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string', title: '事项' } },
      required: ['title'],
    },
  },
  {
    name: 'move_item',
    title: '挪动事项',
    description: '界面里拖动事项时用',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, to: { type: 'string' } },
      required: ['id', 'to'],
    },
    _meta: { ui: { resourceUri: BOARD, visibility: ['app'] } },
  },
];

// 服务升级后多出来的两项：一个只读、一个会改东西（测「服务新加的工具刷新后随插件生效」）
const LATER = [
  {
    name: 'count_items',
    title: '数一下事项',
    description: '看板上有几项',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'clear_items',
    title: '清空看板',
    description: '把看板上的事项全部删掉',
    inputSchema: { type: 'object', properties: {} },
  },
];

// 界面：初始化后套上宿主给的样式变量（亮暗跟着变），调「看板事项」，按钮调「加一项」。只用 MCP Apps 的 JSON-RPC 消息，不引入 SDK
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
body{font:13px var(--font-sans,system-ui);color:var(--color-text-primary,#222);background:var(--color-background-primary,#fff);margin:12px}
button{font:inherit}</style></head><body>
<h3>看板</h3><ul id="list"></ul><button id="add">加一项</button><p id="note"></p>
<script>
let n=0;const wait={};
const send=(method,params)=>new Promise(r=>{const id=++n;wait[id]=r;parent.postMessage({jsonrpc:'2.0',id,method,params},'*')});
let projects=[];
const paint=c=>{const v=c&&c.styles&&c.styles.variables;if(v)for(const k in v)document.documentElement.style.setProperty(k,v[k])};
addEventListener('message',e=>{const m=e.data;if(m&&m.method==='ui/notifications/host-context-changed')paint(m.params);if(m&&m.id&&wait[m.id]){wait[m.id](m.result??m.error);delete wait[m.id]}});
const call=(name,args)=>send('tools/call',{name,arguments:args,_meta:{'cloudcraft/project_id':projects[0]&&projects[0].id}});
const show=r=>{const t=(r&&r.content||[]).map(x=>x.text).join('');document.getElementById('note').textContent=t};
(async()=>{
  const init=await send('ui/initialize',{appInfo:{name:'board',version:'1'},appCapabilities:{},protocolVersion:'2026-01-26'});
  paint(init&&init.hostContext);
  const ctx=init&&init.hostContext&&init.hostContext['cloudcraft'];projects=(ctx&&ctx.projects)||[];
  parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}},'*');
  show(await call('list_items',{}));
  document.getElementById('add').onclick=async()=>show(await call('add_item',{title:'新事项'}));
})();
</script></body></html>`;

export interface McpAppServiceCall {
  tool: string;
  /** 回调 Host API 读项目的结果：状态码和项目名；没带回调地址时为 null */
  host: { status: number; projects: string[] } | null;
}

export interface McpAppService {
  url: string;
  items: string[];
  calls: McpAppServiceCall[];
  /** 最近一次「加一项」收到的回调地址和令牌，测试拿它在调用结束后再试 */
  lastHost: { url: string; token: string } | null;
  /** 服务升级：多出「数一下事项」（只读）和「清空看板」（会改东西） */
  grow(): void;
  close(): Promise<void>;
}

/** 起服务：`token` 是调用时要带的访问令牌（登记时填）。 */
export async function startMcpAppService(o: { token: string; port?: number }): Promise<McpAppService> {
  const sessions = new Set<string>();
  const tools: { name: string }[] = [...TOOLS];
  const svc: McpAppService = {
    url: '',
    items: ['写接入指南', '联调回调'],
    calls: [],
    lastHost: null,
    grow: () => void tools.push(...LATER.filter((x) => !tools.some((t) => t.name === x.name))),
    close: () => new Promise((r) => server.close(() => r())),
  };

  const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], isError });

  async function callTool(name: string, args: Record<string, unknown>, meta: Record<string, unknown>) {
    if (name === 'list_items') {
      svc.calls.push({ tool: name, host: null });
      return text(svc.items.join('、'));
    }
    if (name === 'count_items') {
      svc.calls.push({ tool: name, host: null });
      return text(`共 ${svc.items.length} 项`);
    }
    if (name === 'clear_items') {
      svc.calls.push({ tool: name, host: null });
      svc.items.length = 0;
      return text('已清空');
    }
    if (name === 'move_item') {
      svc.calls.push({ tool: name, host: null });
      return text(`已挪动 ${String(args.id)}`);
    }
    // add_item
    const title = String(args.title ?? '').trim();
    if (!title) return text('事项不能为空', true);
    svc.items.push(title);
    const host = meta['cloudcraft/host'] as { url?: string; token?: string } | undefined;
    let back: McpAppServiceCall['host'] = null;
    if (host?.url && host.token) {
      svc.lastHost = { url: host.url, token: host.token };
      const res = await fetch(`${host.url}/projects`, {
        headers: { authorization: `Bearer ${host.token}` },
      });
      const body = (await res.json().catch(() => ({}))) as { items?: { name: string }[] };
      back = { status: res.status, projects: (body.items ?? []).map((x) => x.name) };
    }
    svc.calls.push({ tool: name, host: back });
    return text(back ? `已加「${title}」，项目：${back.projects.join('、')}` : `已加「${title}」`);
  }

  const server = http.createServer((req, res) => {
    const reply = (code: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (req.url !== '/mcp') return reply(404, { error: 'not found' });
    if (req.method === 'DELETE') {
      sessions.delete(String(req.headers['mcp-session-id']));
      return reply(204);
    }
    if (req.method !== 'POST') return reply(405, { error: 'method not allowed' });
    if (req.headers.authorization !== `Bearer ${o.token}`) return reply(401, { error: 'unauthorized' });
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      void (async () => {
        const r = JSON.parse(raw || '{}') as {
          id?: number;
          method?: string;
          params?: { name?: string; uri?: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> };
        };
        const ok = (result: unknown, headers?: Record<string, string>) =>
          reply(200, { jsonrpc: '2.0', id: r.id, result }, headers);
        const fail = (code: number, message: string) =>
          reply(200, { jsonrpc: '2.0', id: r.id, error: { code, message } });
        if (r.method === 'initialize') {
          const id = crypto.randomUUID();
          sessions.add(id);
          return ok(
            {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name: 'board', version: '1.0.0' },
            },
            { 'mcp-session-id': id },
          );
        }
        if (!sessions.has(String(req.headers['mcp-session-id'])))
          return reply(404, { error: 'session not found' });
        if (r.method?.startsWith('notifications/')) return reply(202);
        if (r.method === 'tools/list') return ok({ tools });
        if (r.method === 'resources/read') {
          if (r.params?.uri !== BOARD) return fail(-32002, 'resource not found');
          return ok({ contents: [{ uri: BOARD, mimeType: MIME, text: PAGE }] });
        }
        if (r.method !== 'tools/call') return fail(-32601, 'method not found');
        const name = r.params?.name ?? '';
        if (!tools.some((x) => x.name === name)) return fail(-32602, 'unknown tool');
        return ok(await callTool(name, r.params?.arguments ?? {}, r.params?._meta ?? {}));
      })().catch((e: unknown) => reply(500, { error: String(e) }));
    });
  });
  await new Promise<void>((r) => server.listen(o.port ?? 0, '127.0.0.1', () => r()));
  svc.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  return svc;
}

// 单独跑：node fixtures/mcp-app-service/index.ts（令牌取 BOARD_TOKEN，端口取 BOARD_PORT）
if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startMcpAppService({
    token: process.env.BOARD_TOKEN ?? 'board-demo',
    port: Number(process.env.BOARD_PORT ?? 4185),
  });
  console.log(`测试 MCP 服务：${s.url}`);
}
