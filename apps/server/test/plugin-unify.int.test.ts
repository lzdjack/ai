// 插件只有一套运行逻辑 (docs/06 §12.7 第 3、4、8 条; 07 M2w-1). A plugin registered by the address of
// its MCP service is run the way the official ones are: every call carries the settings filled for it —
// one the workspace fills, one each person fills — and the events it subscribes to reach its event
// tool. Its manifest is the one its package declares (M2w-2 reads it from the service; here it is put
// in place as the package would have it).
import {
  APP_HOST_META,
  EVENT_META,
  type CustomPlugin,
  type PluginManifest,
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

/** A company's service: one reading tool and an event tool; every call it gets is kept. */
const got: { tool: string; meta: Obj }[] = [];
const TOOLS = [
  {
    name: 'list_notes',
    title: '看笔记',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'on_event',
    title: '收事件',
    inputSchema: { type: 'object' },
    _meta: { [EVENT_META]: true },
  },
];
const sessions = new Set<string>();
const service = http.createServer((req, res) => {
  const reply = (status: number, body?: unknown, headers: Obj = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers } as never);
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  if (req.method === 'DELETE') return reply(204);
  if (req.headers.authorization !== `Bearer ${KEY}`) return reply(401, { error: 'unauthorized' });
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    const r = JSON.parse(raw || '{}') as {
      id?: number;
      method?: string;
      params?: { name?: string; _meta?: Obj };
    };
    const ok = (result: unknown, headers?: Obj) =>
      reply(200, { jsonrpc: '2.0', id: r.id, result }, headers);
    if (r.method === 'initialize') {
      const id = crypto.randomUUID();
      sessions.add(id);
      return ok(
        {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'notes', version: '1.0.0' },
        },
        { 'mcp-session-id': id },
      );
    }
    if (!sessions.has(String(req.headers['mcp-session-id']))) return reply(404, {});
    if (r.method?.startsWith('notifications/')) return reply(202);
    if (r.method === 'tools/list') return ok({ tools: TOOLS });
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

  plugin = await ok<CustomPlugin>('POST', '/own-plugins/mcp', {
    url: `http://127.0.0.1:${(service.address() as AddressInfo).port}/mcp`,
    who: 'shared',
    how: 'token',
    token: KEY,
    name: '团队笔记',
    look: 'service',
    place: 'ticket',
    host_scopes: ['tickets:read'],
  });
  // registered here, it is installed here at once
  // the manifest as its package declares it — a setting for the workspace, one for each person, and
  // an event it subscribes to — with the reading scope it asked for approved by the admin
  const { rows } = await su.query<{ manifest_json: PluginManifest }>(
    'select manifest_json from workspace_modules where workspace_id = $1 and module_id = $2',
    [A.workspaceId, plugin.id],
  );
  const m = rows[0]!.manifest_json;
  made = (m.contributes?.capabilities ?? []).map((c) => c.name);
  const declared: PluginManifest = {
    ...m,
    contributes: {
      ...m.contributes,
      capabilities: [
        ...(m.contributes?.capabilities ?? []),
        { name: 'ticket.code_approved', kind: 'event' },
      ],
      configuration: {
        type: 'object',
        properties: {
          ...((m.contributes?.configuration as { properties?: Obj } | undefined)?.properties ?? {}),
          region: { type: 'string', title: '所在区域', scope: 'workspace' },
          nickname: { type: 'string', title: '我的称呼', scope: 'user' },
        },
      },
    },
  };
  await su.query(
    `update workspace_modules set manifest_json = $3, approved_host_scopes = '{tickets:read}'
      where workspace_id = $1 and module_id = $2`,
    [A.workspaceId, plugin.id, JSON.stringify(declared)],
  );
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

  it('事件工具不当成按钮：登记时只把读工具做成能力', () => {
    expect(made).toEqual(['list-notes']);
  });
});
