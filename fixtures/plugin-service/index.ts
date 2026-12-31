// 测试用的插件服务（docs/07 M2w-4；06 §12.5「官方插件」）：把 fixtures/plugins 里的测试插件按官方集成
// 服务的样子挂出来——每个插件一个端点 `/mcp/<插件>`，清单在 `cloudcraft://manifest`，每个能力一个工具
// `<插件>__<能力>`，连接器类型的每个槽一个工具，卡片一个 `<插件>__view`，事件一个 `<插件>__event`，
// 界面是 `ui://` 资源。`/cloudcraft-market.json` 把它们列成核心的预置市场，没有要运行的代码的（主题）
// 列成声明式条目。只认核心签的凭据：用服务密钥派生出的插件密钥验。只给测试用，不依赖任何产品代码，
// 只用 Node 自带的 http 和 crypto。插件里抛出的错误回成 JSON-RPC 错误，核心照「服务出错」处理。
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { told } from '../plugins/told.ts';

type Obj = Record<string, unknown>;

/** A test plugin as fixtures/plugins export it: a manifest and its handlers. */
export interface TestPlugin {
  manifest: Obj & {
    id: string;
    contributes?: {
      capabilities?: (Obj & { name: string; kind: string; read_only?: boolean; input_schema?: Obj })[];
      views?: (Obj & { ui?: string; slot?: string })[];
      connectors?: (Obj & { id: string })[];
    };
  };
  /** how somebody else runs it themselves, as its market file says */
  deploy?: { run: string; port?: number; env: { name: string; description: string }[] };
  /** the slots each of its connector types fills (`code.verify@1`, …), answered by onSlot */
  slots?: string[];
  onSlot?: (slot: string, args: Obj, connection: Obj) => unknown;
  onCall?: (call: Obj, host: Obj) => unknown;
  onView?: (view: Obj, host: Obj) => unknown;
  onResource?: (req: { uri: string }, host: Obj) => unknown;
  onEvent?: (event: Obj, host: Obj) => unknown;
}

export interface PluginService {
  /** the service's address */
  url: string;
  /** its market file: the core's preset market */
  market: string;
  /** serves these plugins from now on, at the same address */
  set(plugins: TestPlugin[]): void;
  close(): Promise<void>;
}

const MANIFEST_URI = 'cloudcraft://manifest';
const KID = 'v1';
const toolName = (id: string, what: string) => `${id}__${what.replace(/[^A-Za-z0-9_-]/g, '_')}`;
const hmac = (key: string, text: string) =>
  crypto.createHmac('sha256', key).update(text).digest('base64url');
const partOf = (s: string): Obj | null => {
  try {
    return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Obj;
  } catch {
    return null;
  }
};

/** The core's credential for this plugin at this service, as the official service checks it. */
function signedFor(token: string, signingKey: string, plugin: string, origin: string) {
  const [h, b, sig, extra] = token.split('.');
  if (!h || !b || !sig || extra !== undefined) return false;
  const head = partOf(h);
  const claims = partOf(b);
  if (head?.alg !== 'HS256' || head.kid !== KID || !claims) return false;
  if (sig !== hmac(hmac(signingKey, `${plugin}:${KID}`), `${h}.${b}`)) return false;
  return (
    claims.aud === origin &&
    claims.plugin === plugin &&
    typeof claims.ws === 'string' &&
    typeof claims.exp === 'number' &&
    claims.exp >= Date.now() / 1000
  );
}

/** A plugin with nothing to run (a theme): the market lists its manifest alone. */
const declarative = (p: TestPlugin) =>
  !p.onCall &&
  !p.onView &&
  !p.onEvent &&
  !p.onResource &&
  !p.manifest.contributes?.capabilities?.length &&
  !p.manifest.contributes?.views?.length &&
  !p.manifest.contributes?.connectors?.length;

interface Tool {
  tool: Obj;
  run: (args: Obj, meta: Obj) => Promise<unknown>;
}

/** Serves the plugins (each module's default export) until closed. */
export async function startPluginService(
  served: TestPlugin[],
  o: { signingKey: string; port?: number },
): Promise<PluginService> {
  const sessions = new Set<string>();
  let plugins: TestPlugin[] = [];
  const tools = new Map<string, Tool[]>();
  const set = (list: TestPlugin[]) => {
    plugins = list.map((p) => ({ ...p, manifest: told(p.manifest) }));
    tools.clear();
    for (const p of plugins) toolsOf(p);
  };
  const toolsOf = (p: TestPlugin) => {
    const id = p.manifest.id;
    const mine: Tool[] = [];
    tools.set(id, mine);
    const caps = p.manifest.contributes?.capabilities ?? [];
    for (const c of caps.filter((x) => x.kind !== 'event'))
      mine.push({
        tool: {
          name: toolName(id, c.name),
          description: c.name,
          inputSchema: c.input_schema ?? { type: 'object' },
          annotations: { readOnlyHint: !!c.read_only },
          _meta: { 'cloudcraft/capability': c.name },
        },
        run: async (_args, meta) => {
          if (!p.onCall) throw new Error('the plugin takes no calls');
          return p.onCall(meta['cloudcraft/call'] as Obj, meta['cloudcraft/host'] as Obj);
        },
      });
    for (const type of p.manifest.contributes?.connectors ?? [])
      for (const slot of p.slots ?? [])
        mine.push({
          tool: {
            name: toolName(type.id, slot.replace(/@\d+$/, '')),
            description: slot,
            inputSchema: { type: 'object' },
            _meta: { 'cloudcraft/slot': slot, 'cloudcraft/connector': type.id },
          },
          run: async (args, meta) => {
            if (!p.onSlot) throw new Error('the plugin fills no slots');
            const out = (await p.onSlot(slot, args, meta['cloudcraft/connection'] as Obj)) as Obj;
            return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
          },
        });
    if (p.onView || (p.manifest.contributes?.views ?? []).some((v) => !v.ui))
      mine.push({
        tool: {
          name: toolName(id, 'view'),
          description: 'cards',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: true },
          _meta: { 'cloudcraft/view': true },
        },
        run: async (_args, meta) => {
          if (!p.onView) throw new Error('the plugin draws no views');
          const card = await p.onView(meta['cloudcraft/view'] as Obj, meta['cloudcraft/host'] as Obj);
          return { content: [], structuredContent: { card: card ?? null } };
        },
      });
    if (p.onEvent || caps.some((x) => x.kind === 'event'))
      mine.push({
        tool: {
          name: toolName(id, 'event'),
          description: 'events',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: false },
          _meta: { 'cloudcraft/event': true },
        },
        run: async (_args, meta) => {
          if (!p.onEvent) throw new Error('the plugin handles no events');
          await p.onEvent(meta['cloudcraft/event'] as Obj, meta['cloudcraft/host'] as Obj);
          return { content: [{ type: 'text', text: 'ok' }] };
        },
      });
  };
  set(served);
  let base = '';

  async function read(p: TestPlugin, uri: string): Promise<unknown> {
    if (uri === MANIFEST_URI)
      return { uri, mimeType: 'application/json', text: JSON.stringify(p.manifest) };
    if (!p.onResource || !uri.startsWith(`ui://${p.manifest.id}/`)) return null;
    return p.onResource({ uri }, { url: '', token: '', settings: {} });
  }

  const server = http.createServer((req, res) => {
    const reply = (code: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/cloudcraft-market.json')
      return reply(200, {
        name: '测试插件',
        plugins: plugins.map((p) =>
          declarative(p)
            ? { id: p.manifest.id, kind: 'declarative', manifest: p.manifest }
            : {
          id: p.manifest.id,
          kind: 'mcp',
          url: `${base}/mcp/${p.manifest.id}`,
          manifest: p.manifest,
          tools: tools.get(p.manifest.id)!.map((t) => t.tool),
          kid: KID,
          ...(p.deploy ? { deploy: p.deploy } : {}),
              },
        ),
      });
    const plugin = plugins.find((p) => req.url === `/mcp/${p.manifest.id}`);
    if (!plugin) return reply(404, { error: 'not found' });
    const mine = tools.get(plugin.manifest.id)!;
    if (req.method === 'DELETE') {
      sessions.delete(String(req.headers['mcp-session-id']));
      return reply(204);
    }
    if (req.method !== 'POST') return reply(405, { error: 'method not allowed' });
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    if (!signedFor(auth, o.signingKey, plugin.manifest.id, new URL(base).origin))
      return reply(401, { error: 'unauthorized' });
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
              serverInfo: { name: plugin.manifest.id, version: '1.0.0' },
            },
            { 'mcp-session-id': id },
          );
        }
        if (!sessions.has(String(req.headers['mcp-session-id'])))
          return reply(404, { error: 'session not found' });
        if (r.method?.startsWith('notifications/')) return reply(202);
        try {
          if (r.method === 'tools/list') return ok({ tools: mine.map((t) => t.tool) });
          if (r.method === 'resources/read') {
            const c = await read(plugin, r.params?.uri ?? '');
            return c ? ok({ contents: [c] }) : fail(-32002, 'resource not found');
          }
          if (r.method !== 'tools/call') return fail(-32601, 'method not found');
          const t = mine.find((x) => x.tool.name === r.params?.name);
          if (!t) return fail(-32602, 'unknown tool');
          return ok(await t.run(r.params?.arguments ?? {}, r.params?._meta ?? {}));
        } catch (e) {
          return fail(-32603, e instanceof Error ? e.message : String(e));
        }
      })().catch((e: unknown) => reply(500, { error: String(e) }));
    });
  });
  await new Promise<void>((r) => server.listen(o.port ?? 0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: base,
    market: `${base}/cloudcraft-market.json`,
    set,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
