// Nothing comes installed (docs/06 §12.6 第 3 条; M2v-7): a new workspace works on the minimal core, the
// official integrations included; the first-run wizard suggests official plugins by what the team filled
// in — a code host named in their addresses, or to every team — installed with one click, taken back with
// another, or skipped. A fake integrations service over plain HTTP serves the catalog.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CATALOG_URI,
  CONNECTOR_META,
  SLOT_META,
  type CodeSourceConnector,
  type ModuleRow,
  type RecommendedModule,
  type RemoteRepo,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { loadConnectors, loadModules, loadService } from '../src/service/plugins.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

type Obj = Record<string, unknown>;
const TOKEN = 'integrations-token-for-tests';
const json = { type: 'object', properties: {} };
const GL = 'connector-gl';
const JR = 'connector-jr';
const TT = 'connector-tt';
const UNDO = 'module-undo';
/** a code source the team already uses, not of the service (its `verify` needs no network) */
const DEMO = 'connector-demo';
const demo = {
  manifest: { id: DEMO, name: 'Demo', category: 'code_source', configSchema: {}, authSchema: {} },
  verify: () => Promise.resolve({ ok: true, latency_ms: 1, scopes: [] }),
} as unknown as CodeSourceConnector;

const catalog = {
  contract: '1.3.0',
  connectors: [
    {
      id: GL,
      name: 'GL',
      category: 'code_source',
      configSchema: json,
      authSchema: json,
      recommend: { reason: '你们的仓库在 GL 上', when: { code_hosts: ['gitlab'] } },
    },
    {
      id: JR,
      name: 'JR',
      category: 'ticket_source',
      configSchema: json,
      authSchema: json,
      recommend: { reason: '想让 JR 里的 Bug 自动进来就装' },
    },
    // says nothing about when it fits: never suggested
    { id: TT, name: 'TT', category: 'ticket_source', configSchema: json, authSchema: json },
  ],
  modules: [
    {
      id: UNDO,
      name: 'Undo',
      version: '1.0.0',
      permissions: [{ action: 'run', name: 'Run' }],
      host_scopes: ['releases:read'],
      recommend: { reason: '正式环境出问题时一键回到上一个版本' },
    },
  ],
};
const repo: RemoteRepo = {
  remote_id: '7',
  path: 'okr/web',
  name: 'web',
  description: null,
  default_branch: 'master',
  clone_url: 'https://gitlab.example.com/okr/web.git',
  web_url: null,
};
const answers: Record<string, Obj> = {
  'code.verify@1': {
    ok: true,
    latency_ms: 1,
    identity: 'bot',
    scopes: [],
    has_merge_perm: false,
    visible_repo_count: 1,
  },
  'code.list_repos@1': { items: [repo], has_more: false },
  'code.get_repo@1': repo as unknown as Obj,
};
const tools = Object.keys(answers).map((slot) => ({
  name: `${GL}__${slot.replace(/@\d+$/, '').replace('.', '_')}`,
  inputSchema: { type: 'object' },
  _meta: { [SLOT_META]: slot, [CONNECTOR_META]: GL },
}));

let service: http.Server;
let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();

async function call(method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${signAccessToken(settings, A.userId)}` },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Obj };
}
async function ok<T>(method: string, url: string, payload?: unknown): Promise<T> {
  const r = await call(method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const market = async () => (await ok<{ items: ModuleRow[] }>('GET', '/modules')).items;
const suggested = async () =>
  (await ok<{ items: RecommendedModule[] }>('GET', '/module-recommendations')).items;

beforeAll(async () => {
  service = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
      const m = JSON.parse(body) as { id?: number; method: string; params?: Obj };
      if (m.id === undefined) return void res.writeHead(202).end();
      const p = m.params ?? {};
      const slot = tools.find((x) => x.name === p.name)?._meta[SLOT_META];
      const out = slot ? answers[slot]! : {};
      const result =
        m.method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'f' } }
          : m.method === 'tools/list'
            ? { tools }
            : m.method === 'resources/read'
              ? { contents: [{ uri: CATALOG_URI, text: JSON.stringify(catalog) }] }
              : { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    });
  });
  await new Promise<void>((r) => service.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}/mcp`;
  const loaded = await loadService({ url, token: TOKEN }, 5000);
  const sources = testSources(loadConnectors([...loaded.connectors, demo]));
  sources.integrations = loaded.service;
  sources.modules = await loadModules([], loaded.service);

  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'rec-a');
  server = buildApp({ db, runner: { leaseSeconds: 30, pollMs: 100 }, accounts: settings, sources });
});
afterAll(async () => {
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
  await new Promise<void>((r) => service.close(() => r()));
});

describe('默认什么都不装、步骤器推荐（M2v-7）', () => {
  it('新空间什么都没装，官方集成也一样；没有补装的排队项', async () => {
    const items = await market();
    expect(items.every((m) => m.state === 'not_installed')).toBe(true);
    expect(items.filter((m) => m.official).map((m) => m.id)).toEqual([GL, JR, TT, UNDO].sort());
    const queued = await su.query(
      `select count(*)::int as n from work_items where workspace_id = $1 and kind = 'official_install'`,
      [A.workspaceId],
    );
    expect(queued.rows[0].n).toBe(0);
  });

  it('只按团队填的推荐：代码地址里没有 gitlab 时不推 GL；接了 gitlab 地址后 GL 排第一', async () => {
    expect((await suggested()).map((x) => [x.module.id, x.matched])).toEqual([
      [JR, false],
      [UNDO, false],
    ]);
    await ok('POST', '/connectors', {
      plugin_id: DEMO,
      name: 'okr-web',
      config: { url: 'git@gitlab.example.com:okr/web.git' },
      credential: { token: 'tok-1' },
    });
    const items = await suggested();
    expect(items.map((x) => [x.module.id, x.matched])).toEqual([
      [GL, true],
      [JR, false],
      [UNDO, false],
    ]);
    expect(items[0]).toMatchObject({ reason: '你们的仓库在 GL 上' });
    expect(items[0]!.module).toMatchObject({ state: 'not_installed', manage: { allowed: true } });
  });

  it('一键装 GL 后能接它的仓库；撤销就是卸载，回到没装；跳过什么都不装', async () => {
    const installed = await ok<ModuleRow>('POST', `/modules/${GL}/install`, { host_scopes: [] });
    expect(installed.state).toBe('enabled');
    const c = await ok<{ id: string }>('POST', '/connectors', {
      plugin_id: GL,
      name: 'GL 仓库',
      config: { base_url: 'https://gitlab.example.com' },
      credential: { token: 'tok-2' },
    });
    const remote = await ok<{ items: RemoteRepo[] }>('GET', `/connectors/${c.id}/remote-repos`);
    expect(remote.items.map((r) => r.path)).toEqual(['okr/web']);
    const attached = await ok<{ items: { connector_id: string }[] }>(
      'POST',
      '/repos/batch-attach',
      { connector_id: c.id, remote_ids: ['7'] },
    );
    expect(attached.items).toHaveLength(1);
    expect((await suggested()).find((x) => x.module.id === GL)!.module.state).toBe('enabled');

    // 撤销 the plugin of the wizard that brings Host API scopes: its scopes come approved
    const undo = await ok<ModuleRow>('POST', `/modules/${UNDO}/install`, {
      host_scopes: ['releases:read'],
    });
    expect(undo.host_scopes).toEqual([{ scope: 'releases:read', approved: true }]);
    await ok('DELETE', `/modules/${UNDO}?rev=${undo.rev}`);
    expect((await suggested()).find((x) => x.module.id === UNDO)!.module.state).toBe('uninstalled');
    // skipped: nothing else got installed on its own
    // (the code source in use counts as installed, as before: 06 §13.6 item 5)
    const left = (await market()).filter((m) => m.state === 'enabled').map((m) => m.id);
    expect(left.sort()).toEqual([GL, DEMO].sort());
  });
});
