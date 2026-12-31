// 插件只有一套运行逻辑 (docs/06 §12.7 第 3、4、8 条; 07 M2w-1). A plugin registered by the address of
// its MCP service is run the way the official ones are: every call carries the settings filled for it —
// one the workspace fills, one each person fills — and the events it subscribes to reach its event
// tool. Its manifest is the one its service declares at `cloudcraft://manifest` (M2w-2), read once when
// it is registered.
import { told } from '../../../fixtures/plugins/told.ts';
import {
  APP_HOST_META,
  CAPABILITY_META,
  EVENT_META,
  MANIFEST_URI,
  type CustomPlugin,
} from '@cloudcraft/core-protocol';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, tickets } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import {
  emitEvent,
  startOutboxDeliveries,
  type PluginSettings,
} from '../src/service/plugin-event-service.ts';
import type { SourceSettings } from '../src/service/source-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

const KEY = 'notes-key';
type Obj = Record<string, unknown>;

/**
 * A company's service: one reading tool and an event tool, and the manifest it declares — a setting
 * for the workspace, one for each person, an event it subscribes to and the reading scope it needs.
 * Asked with the token when registered, then with the credential the core signs for each call; every
 * call it gets is kept.
 */
const got: { tool: string; meta: Obj }[] = [];
const TOOLS = [
  {
    name: 'list_notes',
    title: '看笔记',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
    _meta: { [CAPABILITY_META]: 'list-notes' },
  },
  {
    name: 'on_event',
    title: '收事件',
    inputSchema: { type: 'object' },
    _meta: { [EVENT_META]: true },
  },
];
const MANIFEST = told({
  id: 'team-notes',
  name: '团队笔记',
  version: '1.0.0',
  permissions: [{ action: 'view', name: '看笔记' }],
  host_scopes: ['tickets:read'],
  contributes: {
    capabilities: [
      {
        name: 'list-notes',
        kind: 'tool',
        read_only: true,
        required_permission: 'view',
        title: '看笔记',
        input_schema: { type: 'object' },
      },
      { name: 'ticket.code_approved', kind: 'event' },
    ],
    configuration: {
      type: 'object',
      properties: {
        region: { type: 'string', title: '所在区域', scope: 'workspace' },
        nickname: { type: 'string', title: '我的称呼', scope: 'user' },
        api_key: {
          type: 'string',
          format: 'secret',
          title: '笔记密钥',
          purpose: '读团队笔记',
          scope: 'workspace',
        },
      },
    },
  },
});
/** the key the core signs with for this plugin, known once it is registered */
let signing: string | null = null;
const signed = (token: string) => {
  const [head, body, sig] = token.split('.');
  if (!signing || !head || !body || !sig) return false;
  return crypto.createHmac('sha256', signing).update(`${head}.${body}`).digest('base64url') === sig;
};
const sessions = new Set<string>();
const service = http.createServer((req, res) => {
  const reply = (status: number, body?: unknown, headers: Obj = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers } as never);
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  if (req.method === 'DELETE') return reply(204);
  const bearer = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
  if (bearer !== KEY && !signed(bearer)) return reply(401, { error: 'unauthorized' });
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    const r = JSON.parse(raw || '{}') as {
      id?: number;
      method?: string;
      params?: { name?: string; uri?: string; _meta?: Obj };
    };
    const ok = (result: unknown, headers?: Obj) =>
      reply(200, { jsonrpc: '2.0', id: r.id, result }, headers);
    if (r.method === 'initialize') {
      const id = crypto.randomUUID();
      sessions.add(id);
      return ok(
        {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'notes', version: '1.0.0' },
        },
        { 'mcp-session-id': id },
      );
    }
    if (!sessions.has(String(req.headers['mcp-session-id']))) return reply(404, {});
    if (r.method?.startsWith('notifications/')) return reply(202);
    if (r.method === 'tools/list') return ok({ tools: TOOLS });
    if (r.method === 'resources/read' && r.params?.uri === MANIFEST_URI)
      return ok({
        contents: [
          { uri: MANIFEST_URI, mimeType: 'application/json', text: JSON.stringify(MANIFEST) },
        ],
      });
    got.push({ tool: r.params?.name ?? '', meta: r.params?._meta ?? {} });
    return ok({ content: [{ type: 'text', text: '好' }] });
  });
});

let t: TestDb;
let db: Db;
let A: Space;
let sources: SourceSettings;
let server: ReturnType<typeof buildApp>;
let su: pg.Client;
let plugin: CustomPlugin;
/** the capabilities the core made of the service's tools when it was registered */
let made: string[] = [];
let ticketId = '';
const { settings } = testAccounts();
let token = '';
const plugins: PluginSettings = {
  hostUrl: 'http://127.0.0.1:9/v1/host',
  timeoutMs: 2000,
  attempts: 2,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 4000,
  stepAttempts: 2,
};

const address = () => `http://127.0.0.1:${(service.address() as AddressInfo).port}/mcp`;

async function call(method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Obj };
}
async function ok<T = Obj>(method: string, url: string, payload?: unknown): Promise<T> {
  const r = await call(method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'unify-a');
  sources = testSources();
  await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  token = signAccessToken(settings, A.userId);
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    ticketId = (await insertRow(tx, ctx, tickets, { projectId: A.projectId, title: 'x', seqNo: 3 }))
      .id;
  });

  // registered by its address, the manifest is the service's own; installed here at once with the
  // reading scope it declares
  plugin = await ok<CustomPlugin>('POST', '/own-plugins/mcp', {
    url: address(),
    who: 'shared',
    how: 'token',
    token: KEY,
    name: '团队笔记',
    look: 'service',
    place: 'ticket',
  });
  signing = plugin.mcp!.signing_key;
  const { rows } = await su.query<{ caps: string[]; scopes: string[] }>(
    `select array(select c->>'name' from json_array_elements(manifest_json->'contributes'->'capabilities') c
       where c->>'kind' <> 'event') as caps, approved_host_scopes as scopes
       from workspace_modules where workspace_id = $1 and module_id = $2`,
    [A.workspaceId, plugin.id],
  );
  made = rows[0]!.caps;
  expect(rows[0]!.scopes).toEqual(['tickets:read']);
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const r = await insertRow(tx, ctx, roles, {
      key: 'notes',
      name: '笔记',
      permissions: [`ext:${plugin.id}:view`],
    });
    await insertRow(tx, ctx, roleBindings, {
      userId: A.userId,
      roleId: r.id,
      scopeType: 'workspace',
    });
  });
}, 60_000);
afterAll(async () => {
  service.closeAllConnections();
  await new Promise((done) => service.close(done));
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

describe('登记的插件和官方插件同一套运行逻辑（M2w-1）', () => {
  it('本空间填的和本人填的配置，每次调用都带给服务', async () => {
    await ok('PUT', `/modules/${plugin.id}/settings`, {
      scope: 'workspace',
      values: { region: '华东' },
    });
    await ok('PUT', `/modules/${plugin.id}/settings`, {
      scope: 'user',
      values: { nickname: '小林' },
    });
    got.length = 0;
    await ok('POST', `/modules/${plugin.id}/tools/list-notes/call`, {
      ticket_id: ticketId,
      arguments: {},
    });
    expect(got.map((g) => g.tool)).toEqual(['list_notes']);
    const host = got[0]!.meta[APP_HOST_META] as { settings: Obj; token: string };
    expect(host.settings).toMatchObject({ region: '华东', nickname: '小林' });
    expect(host.token).toBeTruthy();
  });

  it('订阅的事件投到它的事件工具', async () => {
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx, ctx) =>
      emitEvent(tx, ctx, 'ticket.code_approved', {
        project_id: A.projectId,
        ticket_id: ticketId,
        ticket_no: 'T-3',
        round_no: 1,
        repos: [],
      }),
    );
    got.length = 0;
    await Promise.all(await startOutboxDeliveries(db, sources, plugins, 'test', 4));
    expect(got.map((g) => g.tool)).toEqual(['on_event']);
    expect(got[0]!.meta[EVENT_META]).toMatchObject({
      topic: 'ticket.code_approved',
      ticket_id: ticketId,
    });
    expect((got[0]!.meta[APP_HOST_META] as { settings: Obj }).settings).toMatchObject({
      region: '华东',
    });
    const { rows } = await su.query<{ delivered: boolean }>(
      'select delivered_at is not null as delivered from outbox where topic = $1',
      ['ticket.code_approved'],
    );
    expect(rows).toEqual([{ delivered: true }]);
  });

  it('清单是服务自己声明的：插件号和能力照清单，事件工具不当成按钮', () => {
    expect(plugin).toMatchObject({ id: 'team-notes', mcp: { declared: true } });
    expect(made).toEqual(['list-notes']);
  });

  it('密钥照清单写明用途，登记时同意了才发；服务换了地址，旧密钥不再发（M2w-2）', async () => {
    await ok('PUT', `/modules/${plugin.id}/settings`, {
      scope: 'workspace',
      values: { region: '华东', api_key: 'notes-secret-1' },
    });
    const sent = async () => {
      got.length = 0;
      await ok('POST', `/modules/${plugin.id}/tools/list-notes/call`, {
        ticket_id: ticketId,
        arguments: {},
      });
      return (got[0]!.meta[APP_HOST_META] as { settings: Obj }).settings;
    };
    expect(await sent()).toMatchObject({ region: '华东', api_key: 'notes-secret-1' });

    // without the workspace's consent it is not handed over
    await su.query(
      `update workspace_modules set approved_secrets = '{}' where workspace_id = $1 and module_id = $2`,
      [A.workspaceId, plugin.id],
    );
    expect(await sent()).not.toHaveProperty('api_key');
    await su.query(
      `update workspace_modules set approved_secrets = '{api_key}' where workspace_id = $1 and module_id = $2`,
      [A.workspaceId, plugin.id],
    );
    expect(await sent()).toHaveProperty('api_key');

    // the service moves: the secret was given for the old address, the plain setting still goes
    const moved = await ok<CustomPlugin>('PUT', `/own-plugins/mcp/${plugin.id}`, {
      url: `${address()}?v=2`,
      who: 'shared',
      how: 'token',
      token: KEY,
      name: '团队笔记',
      look: 'service',
      place: 'ticket',
      rev: plugin.rev,
    });
    signing = moved.mcp!.signing_key;
    const after = await sent();
    expect(after).toMatchObject({ region: '华东' });
    expect(after).not.toHaveProperty('api_key');
  });

  it('启动方式改了，清单的版本号没调高：不收（装了的空间照旧版本跑）', async () => {
    const save = async (deploy: object | null) => {
      const { rev } = await ok<CustomPlugin>('GET', `/own-plugins/${plugin.id}`);
      return call('PUT', `/own-plugins/mcp/${plugin.id}`, {
        url: `${address()}?v=2`,
        who: 'shared',
        how: 'token',
        token: KEY,
        name: '团队笔记',
        look: 'service',
        place: 'ticket',
        deploy,
        rev,
      });
    };
    const notes = { run: 'ghcr.io/team/notes:1.0', port: 8080, env: [] };
    // the first notes change nothing anybody runs, nor do other words about them
    expect((await save(notes)).status).toBe(200);
    expect((await save({ ...notes, notes: '第一次启动会建表' })).status).toBe(200);
    for (const other of [{ ...notes, run: 'ghcr.io/team/notes:2.0' }, null])
      expect(await save(other)).toMatchObject({
        status: 409,
        body: { code: 'custom.deploy_same_version' },
      });
    const kept = await ok<CustomPlugin>('GET', `/own-plugins/${plugin.id}`);
    expect(kept.mcp!.deploy!.run).toBe(notes.run);
  });
});
