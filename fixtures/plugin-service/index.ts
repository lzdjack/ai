// 测试用的插件服务（docs/07 M2u-4；06 §12.5「官方插件」）：把 fixtures/plugins 里的测试插件按官方集成
// 服务的样子挂出来——目录 `cloudcraft://connectors` 里列清单，每个能力一个工具 `<插件>__<能力>`，卡片一个
// `<插件>__view`，事件一个 `<插件>__event`，界面是 `ui://` 资源。核心不再在自己进程里跑插件代码，测试
// 插件也和官方插件一样从 MCP 服务来。只给测试用，不依赖任何产品代码，只用 Node 自带的 http。
// 插件里抛出的错误回成 JSON-RPC 错误，核心照「服务出错」处理。
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

type Obj = Record<string, unknown>;

/** A test plugin as fixtures/plugins export it: a manifest and its handlers. */
export interface TestPlugin {
  manifest: Obj & {
    id: string;
    contributes?: { capabilities?: { name: string; kind: string }[]; views?: { ui?: string }[] };
  };
  onCall?: (call: Obj, host: Obj) => unknown;
  onView?: (view: Obj, host: Obj) => unknown;
  onResource?: (req: { uri: string }, host: Obj) => unknown;
  onEvent?: (event: Obj, host: Obj) => unknown;
}

export interface PluginService {
  url: string;
  token: string;
  close(): Promise<void>;
}

const toolName = (id: string, what: string) => `${id}__${what.replace(/[^A-Za-z0-9_-]/g, '_')}`;

/** Serves the plugins (each module's default export) until closed. */
export async function startPluginService(
  plugins: TestPlugin[],
  o: { token?: string; port?: number } = {},
): Promise<PluginService> {
  const token = o.token ?? crypto.randomBytes(16).toString('hex');
  const sessions = new Set<string>();
  const tools: { tool: Obj; run: (args: Obj, meta: Obj) => Promise<unknown> }[] = [];
  for (const p of plugins) {
    const id = p.manifest.id;
    const caps = p.manifest.contributes?.capabilities ?? [];
    for (const c of caps.filter((x) => x.kind !== 'event'))
      tools.push({
        tool: {
          name: toolName(id, c.name),
          description: c.name,
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: c.kind === 'tool' },
          _meta: { 'cloudcraft/module': id, 'cloudcraft/capability': c.name },
        },
        run: async (_args, meta) => {
          if (!p.onCall) throw new Error('the plugin takes no calls');
          return p.onCall(meta['cloudcraft/call'] as Obj, meta['cloudcraft/host'] as Obj);
        },
      });
    if (p.onView || (p.manifest.contributes?.views ?? []).some((v) => !v.ui))
      tools.push({
        tool: {
          name: toolName(id, 'view'),
          description: 'cards',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: true },
          _meta: { 'cloudcraft/module': id, 'cloudcraft/view': true },
        },
        run: async (_args, meta) => {
          if (!p.onView) throw new Error('the plugin draws no views');
          const card = await p.onView(meta['cloudcraft/view'] as Obj, meta['cloudcraft/host'] as Obj);
          return { content: [], structuredContent: { card: card ?? null } };
        },
      });
    if (p.onEvent || caps.some((x) => x.kind === 'event'))
      tools.push({
        tool: {
          name: toolName(id, 'event'),
          description: 'events',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: false },
          _meta: { 'cloudcraft/module': id, 'cloudcraft/event': true },
        },
        run: async (_args, meta) => {
          if (!p.onEvent) throw new Error('the plugin handles no events');
          await p.onEvent(meta['cloudcraft/event'] as Obj, meta['cloudcraft/host'] as Obj);
          return { content: [{ type: 'text', text: 'ok' }] };
        },
      });
  }
  const catalog = JSON.stringify({
    contract: '1.2.0',
    connectors: [],
    modules: plugins.map((p) => p.manifest),
  });

  async function read(uri: string): Promise<unknown> {
    if (uri === 'cloudcraft://connectors')
      return { uri, mimeType: 'application/json', text: catalog };
    for (const p of plugins) {
      if (!p.onResource || !uri.startsWith(`ui://${p.manifest.id}/`)) continue;
      return p.onResource({ uri }, { url: '', token: '', settings: {} });
    }
    return null;
  }

  const server = http.createServer((req, res) => {
    const reply = (code: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (req.url !== '/mcp') return reply(404, { error: 'not found' });
    if (req.method === 'DELETE') {
      sessions.delete(String(req.headers['mcp-session-id']));
      return reply(204);
    }
    if (req.method !== 'POST') return reply(405, { error: 'method not allowed' });
    if (req.headers.authorization !== `Bearer ${token}`) return reply(401, { error: 'unauthorized' });
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      void (async () => {
        const r = JSON.parse(raw || '{}') as {
          id?: number;
          method?: string;
          params?: { name?: string; uri?: string; arguments?: Obj; _meta?: Obj };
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
              serverInfo: { name: 'test-plugins', version: '1.0.0' },
            },
            { 'mcp-session-id': id },
          );
        }
        if (!sessions.has(String(req.headers['mcp-session-id'])))
          return reply(404, { error: 'session not found' });
        if (r.method?.startsWith('notifications/')) return reply(202);
        try {
          if (r.method === 'tools/list') return ok({ tools: tools.map((t) => t.tool) });
          if (r.method === 'resources/read') {
            const c = await read(r.params?.uri ?? '');
            return c ? ok({ contents: [c] }) : fail(-32002, 'resource not found');
          }
          if (r.method !== 'tools/call') return fail(-32601, 'method not found');
          const t = tools.find((x) => x.tool.name === r.params?.name);
          if (!t) return fail(-32602, 'unknown tool');
          return ok(await t.run(r.params?.arguments ?? {}, r.params?._meta ?? {}));
        } catch (e) {
          return fail(-32603, e instanceof Error ? e.message : String(e));
        }
      })().catch((e: unknown) => reply(500, { error: String(e) }));
    });
  });
  await new Promise<void>((r) => server.listen(o.port ?? 0, '127.0.0.1', () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    token,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
