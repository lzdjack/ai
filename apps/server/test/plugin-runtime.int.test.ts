// 由谁运行与调用配额 (docs/06 §12.6 第 4、5 条; 07 M2v-4). A public MCP package made in workspace A is
// used by workspace B either on its author's service — which the market says data goes through — or on
// one B deploys itself after the author's notes: then calls go to B's address only. Each plugin's calls
// run under its own timeout, concurrency and per-minute limits, so one service that hangs is refused or
// cut off on its own while another plugin's calls go through.
import type { CustomPlugin, ModuleRow, PluginSettingsView } from '@cloudcraft/core-protocol';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMcpAppService, type McpAppService } from '../../../fixtures/mcp-app-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, tickets } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

const KEY = 'board-key';
const DEPLOY = {
  run: 'ghcr.io/dev-tools/board:1.0',
  port: 8080,
  env: [{ name: 'BOARD_TOKEN', description: '调用时要带的访问令牌', secret: true }],
  notes: '起好后把地址填进来',
};

let t: TestDb;
let db: Db;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
const token = { a: '', b: '' };
let ticketB = '';
const plugins: PluginSettings = {
  hostUrl: '',
  timeoutMs: 2000,
  attempts: 2,
  retrySeconds: 1,
  concurrency: 8,
  stepTimeoutMs: 8000,
  stepAttempts: 2,
};
/** the author's service, and the one B runs itself */
let theirs: McpAppService;
let ours: McpAppService;

/**
 * In front of B's own service: with `hang` on, a tool call is held and never answered, as a service
 * that stopped responding; everything else goes through.
 */
let hang = false;
let held = 0;
const front = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    if (hang && raw.includes('"tools/call"')) {
      held++;
      return;
    }
    void fetch(`${ours.url}`, {
      method: req.method,
      headers: Object.fromEntries(
        Object.entries(req.headers).filter(
          (e): e is [string, string] => typeof e[1] === 'string' && e[0] !== 'host',
        ),
      ),
      ...(raw ? { body: raw } : {}),
    }).then(async (r) => {
      const headers: Record<string, string> = {};
      r.headers.forEach((v, k) => {
        if (k === 'content-type' || k === 'mcp-session-id') headers[k] = v;
      });
      res.writeHead(r.status, headers);
      res.end(await r.text());
    });
  });
});
const frontUrl = () => `http://127.0.0.1:${(front.address() as AddressInfo).port}/mcp`;

async function call(who: 'a' | 'b', method: string, url: string, payload?: unknown, key?: string) {
  const ws = who === 'a' ? A.workspaceId : B.workspaceId;
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${ws}${url}`,
    payload: payload as object,
    headers: {
      authorization: `Bearer ${token[who]}`,
      ...(key ? { 'idempotency-key': key } : {}),
    },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}
async function ok<T>(who: 'a' | 'b', method: string, url: string, payload?: unknown): Promise<T> {
  const r = await call(who, method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const row = async (who: 'a' | 'b', id: string) =>
  (await ok<{ items: ModuleRow[] }>(who, 'GET', '/modules')).items.find((m) => m.id === id)!;
const press = (id: string, key?: string) =>
  call(
    'b',
    'POST',
    `/modules/${id}/tools/list-items/call`,
    { ticket_id: ticketB, arguments: {} },
    key,
  );
const failure = (r: { body: Record<string, unknown> }) =>
  String((r.body.data as { error?: string } | undefined)?.error ?? r.body.code);
const refill = (id: string) =>
  ok('b', 'PUT', `/modules/${id}/settings`, { scope: 'workspace', values: { token: KEY } });
const callsTo = (s: McpAppService) => s.calls.filter((c) => c.tool === 'list_items').length;

/** A makes a board plugin on its service and shows it to every tenant. */
async function publish(name: string, more: object) {
  const made = await ok<CustomPlugin>('a', 'POST', '/own-plugins/mcp', {
    url: theirs.url,
    who: 'shared',
    how: 'token',
    token: KEY,
    name,
    look: 'service',
    place: 'ticket',
    ...more,
  });
  await ok('a', 'PUT', `/own-plugins/${made.id}/visibility`, { visibility: 'public' });
  return made;
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  A = await seedSpace(db, 'rt-a');
  B = await seedSpace(db, 'rt-b');
  theirs = await startMcpAppService({ token: KEY });
  ours = await startMcpAppService({ token: KEY });
  await new Promise<void>((done) => front.listen(0, '127.0.0.1', done));
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: { ...testSources(), callTimeoutMs: plugins.stepTimeoutMs },
    plugins,
  });
  await server.listen({ host: '127.0.0.1', port: 0 });
  plugins.hostUrl = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}/v1/host`;
  token.a = signAccessToken(settings, A.userId);
  token.b = signAccessToken(settings, B.userId);
  await withWorkspaceTx(db, { userId: B.userId, workspaceId: B.workspaceId }, async (tx, ctx) => {
    ticketB = (await insertRow(tx, ctx, tickets, { projectId: B.projectId, title: 'x', seqNo: 1 }))
      .id;
  });
}, 60_000);
afterAll(async () => {
  hang = false;
  front.closeAllConnections();
  await new Promise((done) => front.close(done));
  await theirs?.close();
  await ours?.close();
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('由谁运行（M2v-4）', () => {
  let self: CustomPlugin;
  let hosted: CustomPlugin;

  it('作者写明能不能用他的服务、怎么自己部署；两样都不给的存不下', async () => {
    expect(
      await call('a', 'POST', '/own-plugins/mcp', {
        url: 'http://127.0.0.1:9/mcp',
        who: 'none',
        how: 'token',
        name: '没人能用',
        look: 'service',
        place: 'ticket',
        hosted: false,
      }),
    ).toMatchObject({ status: 400, body: { code: 'custom.deploy_required' } });
    self = await publish('团队看板', { deploy: DEPLOY });
    expect(self.mcp).toMatchObject({ hosted: true, deploy: DEPLOY });
    hosted = await publish('作者的看板', {});
    // the author's own workspace has nothing to choose
    expect((await row('a', self.id)).service).toBeNull();
  });

  it('只让别人自己部署的，内网 http 地址也能连上看能力；给别人用的要 https', async () => {
    const probe = (hosted: boolean) =>
      call('a', 'POST', '/own-plugins/mcp/probe', {
        url: 'http://10.0.0.9:9/mcp',
        who: 'none',
        how: 'token',
        hosted,
      });
    expect((await probe(true)).body.code).toBe('custom.https_required');
    expect((await probe(false)).body.code).not.toBe('custom.https_required');
  });

  it('别的空间在市场里看到「数据会经过开发者的服务器」和部署说明', async () => {
    expect((await row('b', self.id)).service).toEqual({
      hosted: true,
      deploy: DEPLOY,
      run_by: null,
      service_url: null,
      executor: null,
      deploy_hosts: [],
      upgrade_env: null,
    });
    expect((await row('b', hosted.id)).service).toMatchObject({ hosted: true, deploy: null });
  });

  it('填自己部署的地址：调用只到这个地址；用作者的服务的照旧到作者那里', async () => {
    const install = (id: string, body: object) =>
      call('b', 'POST', `/modules/${id}/install`, { settings: { token: KEY }, ...body });
    expect(await install(self.id, { run_by: 'self' })).toMatchObject({
      status: 400,
      body: { code: 'module.service_url_required' },
    });
    expect(await install(hosted.id, { run_by: 'self', service_url: frontUrl() })).toMatchObject({
      status: 409,
      body: { code: 'module.no_deploy' },
    });
    const done = await install(self.id, { run_by: 'self', service_url: frontUrl() });
    expect(done.status).toBe(201);
    expect((done.body as unknown as ModuleRow).service).toMatchObject({
      run_by: 'self',
      service_url: frontUrl(),
    });
    expect((await install(hosted.id, {})).status).toBe(201);
    // installed keys go to no role: B's owner is given them (a plugin without a manifest of its own
    // takes every tool as writing, so listing needs its own key too)
    await withWorkspaceTx(db, { userId: B.userId, workspaceId: B.workspaceId }, async (tx, ctx) => {
      const r = await insertRow(tx, ctx, roles, {
        key: 'boards',
        name: '看板',
        permissions: [self.id, hosted.id].flatMap((id) => [
          `ext:${id}:view`,
          `ext:${id}:do_list_items`,
        ]),
      });
      await insertRow(tx, ctx, roleBindings, {
        userId: B.userId,
        roleId: r.id,
        scopeType: 'workspace',
      });
    });

    const before = callsTo(theirs);
    const mine = await press(self.id);
    expect(mine.status).toBe(200);
    expect(callsTo(ours)).toBe(1);
    expect(callsTo(theirs)).toBe(before);

    expect((await press(hosted.id)).status).toBe(200);
    expect(callsTo(theirs)).toBe(before + 1);
    expect(callsTo(ours)).toBe(1);

    // switched back to the author's service: the token was filled for B's own address and is not
    // sent to another (06 §12.7 第 8 条); filled again, calls go to the author
    const r = await row('b', self.id);
    await ok('b', 'PUT', `/modules/${self.id}/runtime`, { run_by: 'author', rev: r.rev });
    const stale = await ok<PluginSettingsView>('b', 'GET', `/modules/${self.id}/settings`);
    expect(stale.workspace.stale).toEqual(['token']);
    expect(await press(self.id)).toMatchObject({
      status: 409,
      body: { code: 'custom.token_missing' },
    });
    expect(callsTo(theirs)).toBe(before + 1);
    await refill(self.id);
    expect((await press(self.id)).status).toBe(200);
    expect(callsTo(theirs)).toBe(before + 2);
    const back = await row('b', self.id);
    await ok('b', 'PUT', `/modules/${self.id}/runtime`, {
      run_by: 'self',
      service_url: frontUrl(),
      rev: back.rev,
    });
    await refill(self.id);
  });

  it(
    '一个插件的服务不回应：只超时它自己，满了的调用马上拒绝，别的插件照常',
    { timeout: 15_000 },
    async () => {
      expect((await row('b', self.id)).call_limits).toEqual({
        timeout_seconds: 60,
        concurrency: 4,
        per_minute: 120,
      });
      const r = await row('b', self.id);
      await ok('b', 'PUT', `/modules/${self.id}/runtime`, {
        call_limits: { timeout_seconds: 1, concurrency: 1, per_minute: 100 },
        rev: r.rev,
      });
      // no longer than the server lets any call take
      expect(
        await call('b', 'PUT', `/modules/${self.id}/runtime`, {
          call_limits: { timeout_seconds: 600, concurrency: 1, per_minute: 100 },
        }),
      ).toMatchObject({ status: 400, body: { code: 'module.timeout_over_server' } });
      hang = true;
      const started = Date.now();
      const stuck = press(self.id, 'click-1');
      while (held === 0) await new Promise((done) => setTimeout(done, 20));

      // its one place is taken: the next call to it is refused at once
      const refused = await press(self.id);
      expect(refused.status).toBe(502);
      expect(failure(refused)).toContain('同时在跑');

      // another plugin is not held up
      const other = await press(hosted.id);
      expect(other.status).toBe(200);

      // cut off at its own limit, well before the server's
      const cut = await stuck;
      expect(cut.status).toBe(502);
      // it changes something: whether it was done is not known, so it is not called a failure
      expect(cut.body).toMatchObject({ code: 'capability.unsure' });
      expect(Date.now() - started).toBeLessThan(plugins.stepTimeoutMs - 3000);

      // the place is back once it ended; the same click sent again is not a second call, a new click is
      hang = false;
      const reached = callsTo(ours);
      const again = await press(self.id, 'click-1');
      expect([again.status, again.body.code]).toEqual([502, 'capability.unsure']);
      expect(callsTo(ours)).toBe(reached);
      expect((await press(self.id, 'click-2')).status).toBe(200);
      const twice = await press(self.id, 'click-2');
      expect([twice.status, twice.body.code]).toEqual([409, 'capability.done_before']);
      expect(callsTo(ours)).toBe(reached + 1);

      // five without a reply in a row: left alone for a minute, the next is not even sent (docs/10 §12.6)
      hang = true;
      for (let i = 0; i < 5; i++) await press(self.id);
      hang = false;
      const alone = Date.now();
      expect(failure(await press(self.id))).toContain('先停一分钟再找它');
      expect(Date.now() - alone).toBeLessThan(900);
      expect((await press(hosted.id)).status).toBe(200);
    },
  );
});
