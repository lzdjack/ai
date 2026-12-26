// A plugin service run on the installer's own executor (docs/06 §12.6 第 4 条, M3t): the executor dials
// out and starts the service from the deployment notes; the core never connects to the service, its
// calls go down the executor's tunnel and come back the same way. Here the test plays the executor:
// it takes what the heartbeat hands it and passes plugin_call frames to a board service on loopback.
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  RUNNER_PATHS,
  newKeyPair,
  newRecoveryCode,
  pluginParts,
  sealTo,
  sealedId,
  wrapWithCode,
  type CustomPlugin,
  type HeartbeatResponse,
  type ModuleRow,
  type RunnerHost,
  type RunnerPluginState,
  type TunnelPluginCall,
} from '@cloudcraft/core-protocol';
import { openFromServer } from '@cloudcraft/core-protocol/envelope';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startMcpAppService, type McpAppService } from '../../../fixtures/mcp-app-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, tickets } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { openTunnel, runnerKeys } from './runner-rpc.ts';

const KEY = 'board-key';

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
  timeoutMs: 3000,
  attempts: 1,
  retrySeconds: 1,
  concurrency: 8,
  stepTimeoutMs: 8000,
  stepAttempts: 1,
};
/** the author's service (the plugin is published from it) and the one B's executor runs */
let theirs: McpAppService;
let onExecutor: McpAppService;
/** the port the deployment notes give: nothing listens on it on the core's machine */
let deadPort = 0;

async function call(who: 'a' | 'b', method: string, url: string, payload?: unknown) {
  const ws = who === 'a' ? A.workspaceId : B.workspaceId;
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${ws}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${token[who]}` },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}
async function ok<T>(who: 'a' | 'b', method: string, url: string, payload?: unknown): Promise<T> {
  const r = await call(who, method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const row = async (id: string) =>
  (await ok<{ items: ModuleRow[] }>('b', 'GET', '/modules')).items.find((m) => m.id === id)!;
const press = (id: string) =>
  call('b', 'POST', `/modules/${id}/tools/list-items/call`, { ticket_id: ticketB, arguments: {} });
const callsTo = (s: McpAppService) => s.calls.filter((c) => c.tool === 'list_items').length;

const HOST: RunnerHost = {
  os: 'linux',
  arch: 'x64',
  cpus: 4,
  memory_gb: 8,
  cpu_used: 0.1,
  memory_used: 0.2,
  slots: 1,
  isolation: 'process_sandboxed',
  version: 'test',
};

/**
 * The test's executor: its tunnel, heartbeats with the plugin states it reports, and plugin calls
 * passed to the board on loopback (the port of the notes standing for the board's own).
 */
async function executor(runner: { id: string; secret: string }) {
  const t = await openTunnel(server, runner);
  if ('refused' in t) throw new Error(`refused ${t.refused}`);
  const relayed: string[] = [];
  const waiting = new Map<number, (r: unknown) => void>();
  const incoming = new Map<string, { got: string[]; head?: TunnelPluginCall['head'] }>();
  let seq = 0;
  t.ws.on('message', (d: Buffer) => {
    const f = JSON.parse(d.toString()) as { id: number | string; op?: string };
    if (f.op !== 'plugin_call') return waiting.get(f.id as number)?.(f);
    const c = f as unknown as TunnelPluginCall;
    const got = incoming.get(c.id) ?? { got: [] };
    incoming.set(c.id, got);
    got.got[c.part] = c.data;
    got.head ??= c.head;
    if (got.got.filter((x) => x !== undefined).length < c.parts || !got.head) return;
    incoming.delete(c.id);
    const head = got.head;
    relayed.push(`${head.method} ${head.path}`);
    const port = new URL(onExecutor.url).port;
    expect(`${head.path}`).toBe('/mcp');
    void fetch(`http://127.0.0.1:${port}${head.path}`, {
      method: head.method,
      headers: head.headers,
      ...(head.method === 'POST' ? { body: Buffer.from(got.got.join(''), 'base64') } : {}),
    }).then(async (res) => {
      const headers: Record<string, string> = {};
      for (const k of ['content-type', 'mcp-session-id']) {
        const v = res.headers.get(k);
        if (v) headers[k] = v;
      }
      const parts = pluginParts(Buffer.from(await res.arrayBuffer()));
      parts.forEach((data, part) =>
        t.ws.send(
          JSON.stringify({
            op: 'plugin_reply',
            id: c.id,
            part,
            parts: parts.length,
            ...(part === 0 ? { head: { status: res.status, headers } } : {}),
            data,
          }),
        ),
      );
    });
  });
  const heartbeat = (states: RunnerPluginState[]) =>
    new Promise<HeartbeatResponse>((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, (r) => {
        waiting.delete(id);
        const reply = r as { result?: HeartbeatResponse; error?: unknown };
        if (reply.error) reject(new Error(JSON.stringify(reply.error)));
        else resolve(reply.result!);
      });
      t.ws.send(
        JSON.stringify({
          id,
          method: 'heartbeatAndPoll',
          body: { free_slots: 0, leases: [], host: { ...HOST, plugins: states } },
        }),
      );
    });
  return { heartbeat, relayed, stop: () => t.ws.terminate(), closed: t.closed };
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  A = await seedSpace(db, 'ex-a');
  B = await seedSpace(db, 'ex-b');
  theirs = await startMcpAppService({ token: KEY });
  onExecutor = await startMcpAppService({ token: KEY });
  const free = http.createServer();
  await new Promise<void>((done) => free.listen(0, '127.0.0.1', done));
  deadPort = (free.address() as AddressInfo).port;
  await new Promise((done) => free.close(done));
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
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
  await theirs?.close();
  await onExecutor?.close();
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('插件跑在安装方执行器（M3t）', () => {
  it('只出不进的执行器跑起服务；工单里调用经隧道成功；平台连不到服务地址；执行器停了标不可用', async () => {
    const plugin = await ok<CustomPlugin>('a', 'POST', '/own-plugins/mcp', {
      url: theirs.url,
      who: 'shared',
      how: 'token',
      token: KEY,
      name: '看板',
      look: 'service',
      place: 'ticket',
      deploy: {
        run: 'ghcr.io/dev-tools/board:1.0',
        port: deadPort,
        env: [{ name: 'BOARD_TOKEN', description: '调用时要带的访问令牌', secret: true }],
        hosts: ['board.dev-tools.example'],
      },
    });
    await ok('a', 'PUT', `/own-plugins/${plugin.id}/visibility`, { visibility: 'public' });

    const { token: enrollToken } = await withWorkspaceTx(
      db,
      { userId: B.userId, workspaceId: B.workspaceId },
      (tx, ctx) => issueEnrollToken(tx, ctx, { name: 'b-office' }),
    );
    const keys = runnerKeys();
    const reg = await server.inject({
      method: 'POST',
      url: RUNNER_PATHS.registerRunner,
      payload: { enroll_token: enrollToken, ...keys.fields },
    });
    expect(reg.statusCode).toBe(200);
    const runner = { id: reg.json<{ runner_id: string }>().runner_id, secret: keys.secret };

    // the install drawer lists the workspace's team executors to whoever manages plugins, no other
    // workspace's
    expect(
      (await ok<{ items: { id: string; name: string }[] }>('b', 'GET', '/module-executors')).items,
    ).toEqual([expect.objectContaining({ id: runner.id, name: 'b-office' })]);
    expect(
      (await ok<{ items: { id: string }[] }>('a', 'GET', '/module-executors')).items.map(
        (r) => r.id,
      ),
    ).not.toContain(runner.id);

    const install = (body: object) =>
      call('b', 'POST', `/modules/${plugin.id}/install`, { settings: { token: KEY }, ...body });
    expect(await install({ run_by: 'executor' })).toMatchObject({
      status: 400,
      body: { code: 'module.runner_required' },
    });
    expect(
      await install({ run_by: 'executor', runner_id: crypto.randomUUID(), deploy_env: {} }),
    ).toMatchObject({ status: 404, body: { code: 'module.runner_not_found' } });
    expect(await install({ run_by: 'executor', runner_id: runner.id })).toMatchObject({
      status: 400,
      body: { code: 'module.deploy_env_required' },
    });
    expect(
      await install({
        run_by: 'executor',
        runner_id: runner.id,
        deploy_env: { BOARD_TOKEN: KEY, OTHER: 'x' },
      }),
    ).toMatchObject({ status: 400, body: { code: 'module.deploy_env_not_declared' } });
    // the installer's own addresses (AC4d-3c): never this machine or a cloud metadata address
    for (const local of ['127.0.0.1:8080', 'localhost', '169.254.169.254'])
      expect(
        await install({
          run_by: 'executor',
          runner_id: runner.id,
          deploy_env: { BOARD_TOKEN: KEY },
          deploy_hosts: [local],
        }),
      ).toMatchObject({ status: 400, body: { code: 'module.deploy_host_local' } });
    expect(await install({ run_by: 'author', deploy_hosts: ['sentry.b.example'] })).toMatchObject({
      status: 400,
      body: { code: 'module.deploy_hosts_executor_only' },
    });
    const done = await install({
      run_by: 'executor',
      runner_id: runner.id,
      deploy_env: { BOARD_TOKEN: KEY },
      deploy_hosts: ['sentry.b.example', 'board.dev-tools.example'],
    });
    expect(done.status).toBe(201);
    expect((done.body as unknown as ModuleRow).service).toMatchObject({
      run_by: 'executor',
      // the loopback address on the executor means nothing to the installer
      service_url: null,
      // just enrolled, so seen, but the service is not running yet
      executor: { id: runner.id, name: 'b-office', state: 'starting' },
      deploy_hosts: ['sentry.b.example', 'board.dev-tools.example'],
    });
    await withWorkspaceTx(db, { userId: B.userId, workspaceId: B.workspaceId }, async (tx, ctx) => {
      const r = await insertRow(tx, ctx, roles, {
        key: 'boards',
        name: '看板',
        permissions: [`ext:${plugin.id}:view`, `ext:${plugin.id}:do_list_items`],
      });
      await insertRow(tx, ctx, roleBindings, {
        userId: B.userId,
        roleId: r.id,
        scopeType: 'workspace',
      });
    });

    // not running yet: unavailable, and nothing is tried
    expect(await press(plugin.id)).toMatchObject({
      status: 409,
      body: { code: 'plugin.executor_unavailable', data: { state: 'starting' } },
    });
    expect(callsTo(theirs) + callsTo(onExecutor)).toBe(0);

    // the executor comes online: the heartbeat hands it the notes and the environment, sealed to it
    const ex = await executor(runner);
    const first = await ex.heartbeat([]);
    expect(first.plugins).toHaveLength(1);
    const spec = first.plugins![0]!;
    expect(spec).toMatchObject({
      module_id: plugin.id,
      deploy: {
        run: 'ghcr.io/dev-tools/board:1.0',
        port: deadPort,
        // the author's and the installer's, once each
        hosts: ['board.dev-tools.example', 'sentry.b.example'],
      },
    });
    expect(openFromServer(keys.execKey, spec.deploy!.env as never)).toMatchObject({
      env: { BOARD_TOKEN: KEY },
    });
    expect((await row(plugin.id)).service?.executor?.state).toBe('starting');
    expect(await press(plugin.id)).toMatchObject({
      status: 409,
      body: { code: 'plugin.executor_unavailable', data: { state: 'starting' } },
    });

    // running: the same revision comes back without the notes; a call goes down the tunnel
    const again = await ex.heartbeat([
      { module_id: plugin.id, revision: spec.revision, state: 'running' },
    ]);
    expect(again.plugins).toEqual([{ module_id: plugin.id, revision: spec.revision }]);
    expect((await row(plugin.id)).service?.executor?.state).toBe('running');
    const pressed = await press(plugin.id);
    expect(pressed.status).toBe(200);
    expect(callsTo(onExecutor)).toBe(1);
    expect(callsTo(theirs)).toBe(0);
    expect(ex.relayed.filter((r) => r === 'POST /mcp').length).toBeGreaterThan(0);
    // the address of the notes is the executor's loopback: from the core it is not there
    await expect(
      fetch(`http://127.0.0.1:${deadPort}/mcp`, { method: 'POST', body: '{}' }),
    ).rejects.toThrow();

    // a process holding no tunnel (cc-sys) reaches it through the one that does
    vi.resetModules();
    const across = await import('../src/service/runner-relay.ts');
    const close = across.relayFrom(db);
    try {
      const init = await across.relayCall(
        runner.id,
        {
          moduleId: plugin.id,
          path: '/mcp',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${KEY}`,
          },
          body: Buffer.from(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'initialize',
              params: {
                protocolVersion: '2025-06-18',
                capabilities: {},
                clientInfo: { name: 'sys', version: '1' },
              },
            }),
          ),
        },
        AbortSignal.timeout(5000),
      );
      expect(init.status).toBe(200);
      expect(init.body.toString()).toContain('"result"');
    } finally {
      await close();
    }

    // a failed service is shown as such, with why
    await ex.heartbeat([
      { module_id: plugin.id, revision: spec.revision, state: 'failed', error: 'port in use' },
    ]);
    expect((await row(plugin.id)).service?.executor).toMatchObject({
      state: 'failed',
      error: 'port in use',
    });

    // new values start it anew: the failure reported on the old revision is not shown any more, and
    // the next heartbeat hands the executor the new one
    const changed = await ok<ModuleRow>('b', 'PUT', `/modules/${plugin.id}/runtime`, {
      run_by: 'executor',
      runner_id: runner.id,
      deploy_env: { BOARD_TOKEN: KEY },
    });
    expect(changed.service?.executor).toMatchObject({ state: 'starting', error: null });
    const next = (
      await ex.heartbeat([
        { module_id: plugin.id, revision: spec.revision, state: 'failed', error: 'port in use' },
      ])
    ).plugins![0]!;
    expect(next.revision).not.toBe(spec.revision);
    expect(next.deploy).toBeDefined();
    expect((await row(plugin.id)).service?.executor?.state).toBe('starting');

    // the author changes how it starts: a new version, and what runs here stays till this workspace
    // upgrades; other words in the notes are no new version
    const running: RunnerPluginState[] = [
      { module_id: plugin.id, revision: next.revision, state: 'running' },
    ];
    const save = async (deploy: object) =>
      ok<CustomPlugin>('a', 'PUT', `/own-plugins/mcp/${plugin.id}`, {
        url: theirs.url,
        who: 'shared',
        how: 'token',
        name: '看板',
        look: 'service',
        place: 'ticket',
        deploy,
        rev: (await ok<CustomPlugin>('a', 'GET', `/own-plugins/${plugin.id}`)).rev,
      });
    const notes = plugin.mcp!.deploy!;
    const { version } = await row(plugin.id);
    await save({ ...notes, notes: '第一次启动会建表' });
    expect(await row(plugin.id)).toMatchObject({ version, installed_version: version });
    await save({ ...notes, run: 'ghcr.io/dev-tools/board:2.0' });
    const old = await row(plugin.id);
    expect(old.installed_version).toBe(version);
    expect(old.version).not.toBe(version);
    expect((await ex.heartbeat(running)).plugins).toEqual([
      { module_id: plugin.id, revision: next.revision },
    ]);
    expect((await row(plugin.id)).service?.executor?.state).toBe('running');
    await ok('b', 'POST', `/modules/${plugin.id}/upgrade`, { rev: old.rev });
    const upgraded = (await ex.heartbeat(running)).plugins![0]!;
    expect(upgraded.revision).not.toBe(next.revision);
    expect(upgraded.deploy).toMatchObject({ run: 'ghcr.io/dev-tools/board:2.0', port: deadPort });

    // a version that starts with more: this workspace fills the new one in to upgrade, and till then
    // everything here goes by the version installed
    await save({
      ...notes,
      run: 'ghcr.io/dev-tools/board:3.0',
      env: [...notes.env, { name: 'BOARD_ORG', description: '组织的短名' }],
    });
    const waits = await row(plugin.id);
    expect(waits.service).toMatchObject({
      deploy: { run: 'ghcr.io/dev-tools/board:2.0', env: [{ name: 'BOARD_TOKEN' }] },
      upgrade_env: [
        { name: 'BOARD_TOKEN', added: false },
        { name: 'BOARD_ORG', description: '组织的短名', secret: false, added: true },
      ],
    });
    expect(
      await call('b', 'PUT', `/modules/${plugin.id}/runtime`, {
        deploy_env: { BOARD_TOKEN: KEY, BOARD_ORG: 'tita' },
      }),
    ).toMatchObject({ status: 400, body: { code: 'module.deploy_env_not_declared' } });
    const upgradeWith = (deploy_env?: Record<string, string>) =>
      call('b', 'POST', `/modules/${plugin.id}/upgrade`, { rev: waits.rev, deploy_env });
    for (const env of [undefined, {}, { BOARD_ORG: '' }] as (Record<string, string> | undefined)[])
      expect(await upgradeWith(env)).toMatchObject({
        status: 400,
        body: { code: 'module.deploy_env_required', data: { names: 'BOARD_ORG' } },
      });
    expect(await upgradeWith({ BOARD_ORG: 'tita', OTHER: 'x' })).toMatchObject({
      status: 400,
      body: { code: 'module.deploy_env_not_declared' },
    });
    expect((await row(plugin.id)).installed_version).toBe(waits.installed_version);
    // the value kept goes on, next to the new one
    expect((await upgradeWith({ BOARD_ORG: 'tita' })).status).toBe(200);
    const third = (
      await ex.heartbeat([{ module_id: plugin.id, revision: upgraded.revision, state: 'running' }])
    ).plugins![0]!;
    expect(third.deploy).toMatchObject({ run: 'ghcr.io/dev-tools/board:3.0' });
    expect(openFromServer(keys.execKey, third.deploy!.env as never)).toMatchObject({
      env: { BOARD_TOKEN: KEY, BOARD_ORG: 'tita' },
    });
    expect((await row(plugin.id)).service).toMatchObject({ upgrade_env: null });

    // fewer variables need nothing filled in
    await save({ ...notes, run: 'ghcr.io/dev-tools/board:4.0' });
    expect((await row(plugin.id)).service).toMatchObject({ upgrade_env: null });
    await ok('b', 'POST', `/modules/${plugin.id}/upgrade`, {});
    const last = (
      await ex.heartbeat([{ module_id: plugin.id, revision: third.revision, state: 'running' }])
    ).plugins![0]!;
    expect(last.deploy).toMatchObject({ run: 'ghcr.io/dev-tools/board:4.0' });

    // the executor stops: calls fail and nothing reaches the service; once its heartbeat is old it
    // is shown offline and calls are refused at once
    await ex.heartbeat([{ module_id: plugin.id, revision: last.revision, state: 'running' }]);
    ex.stop();
    await ex.closed;
    const before = callsTo(onExecutor);
    expect((await press(plugin.id)).status).not.toBe(200);
    expect(callsTo(onExecutor)).toBe(before);
    const admin = new pg.Client({ connectionString: t.migratorUrl });
    await admin.connect();
    try {
      await admin.query(
        `update runners set last_heartbeat_at = now() - interval '2 minutes' where id = $1`,
        [runner.id],
      );
    } finally {
      await admin.end();
    }
    expect((await row(plugin.id)).service?.executor?.state).toBe('offline');
    expect(await press(plugin.id)).toMatchObject({
      status: 409,
      body: { code: 'plugin.executor_unavailable', data: { state: 'offline' } },
    });

    // 数据加密 on: the values kept cannot be opened here, so an upgrade that starts with more takes all
    // of them again, sealed
    const wsKey = await turnOnEncryption();
    await save({
      ...notes,
      run: 'ghcr.io/dev-tools/board:5.0',
      env: [...notes.env, { name: 'BOARD_ORG', description: '组织的短名' }],
    });
    const sealedEnv = await sealTo(
      wsKey.publicKey,
      sealedId(B.workspaceId, `deploy_env:${plugin.id}`),
      { env: { BOARD_TOKEN: KEY, BOARD_ORG: 'tita' } },
    );
    const upgradeSealed = (body: object) =>
      call('b', 'POST', `/modules/${plugin.id}/upgrade`, body);
    expect(await upgradeSealed({ deploy_env: { BOARD_ORG: 'tita' } })).toMatchObject({
      status: 400,
      body: { code: 'module.deploy_env_required', data: { names: 'BOARD_TOKEN' } },
    });
    expect((await upgradeSealed({ sealed_deploy_env: sealedEnv })).status).toBe(200);
    expect((await row(plugin.id)).service).toMatchObject({
      deploy: { run: 'ghcr.io/dev-tools/board:5.0' },
      upgrade_env: null,
    });
  }, 60_000);
});

/** B's owner turns 数据加密 on; the workspace key. */
async function turnOnEncryption() {
  const h = await ok<{ token: string }>('b', 'POST', '/admin-handoff');
  const res = await server.inject({
    method: 'POST',
    url: '/v1/auth/admin-handoff/exchange',
    payload: { token: h.token },
  });
  const cookie = `cc_admin=${/cc_admin=([^;]+)/.exec(res.headers['set-cookie'] as string)![1]}`;
  const key = await newKeyPair();
  const mine = await newKeyPair();
  const on = await server.inject({
    method: 'POST',
    url: '/admin/api/encryption/enable',
    payload: {
      public_key: key.publicKey,
      holder_public_key: mine.publicKey,
      holder_private_key: await wrapWithCode(newRecoveryCode(), mine.privateKey),
      escrow: await sealTo(mine.publicKey, sealedId(B.workspaceId, 'workspace_key'), {
        private_key: key.privateKey,
      }),
    },
    headers: { cookie, 'x-csrf-token': res.json<{ csrf_token: string }>().csrf_token },
  });
  expect(on.statusCode).toBe(200);
  return key;
}
