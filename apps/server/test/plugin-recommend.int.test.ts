// Nothing comes installed (docs/06 §12.6 第 3 条; M2v-7): a new workspace works on the minimal core, the
// official plugins included; the first-run wizard suggests official plugins by what the team filled in —
// a code host named in their addresses, or to every team — installed with one click, taken back with
// another, or skipped. The official plugins come from the preset market (M2w-4): a test plugin service.
import {
  REQUIRED_SLOTS,
  type CodeSourceConnector,
  type ModuleRow,
  type RecommendedModule,
  type RemoteRepo,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestPlugin } from '../../../fixtures/plugin-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, serveTestPlugins, testAccounts, testSources, type Space } from './fixtures.ts';

type Obj = Record<string, unknown>;
const json = { type: 'object', properties: {} };
const GL = 'connector-gl';
const JR = 'connector-jr';
const TT = 'connector-tt';
const UNDO = 'module-undo';
/** a code source the team already uses, not a plugin's (its `verify` needs no network) */
const DEMO = 'connector-demo';
const demo = {
  manifest: { id: DEMO, name: 'Demo', category: 'code_source', configSchema: {}, authSchema: {} },
  verify: () => Promise.resolve({ ok: true, latency_ms: 1, scopes: [] }),
} as unknown as CodeSourceConnector;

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

/** a connector type as the plugin it is, with what the wizard says of it */
const connectorPlugin = (
  id: string,
  category: 'code_source' | 'ticket_source',
  recommend?: Obj,
): TestPlugin => ({
  manifest: {
    id,
    name: id.slice(-2).toUpperCase(),
    version: '1.0.0',
    contributes: {
      connectors: [
        { id, name: id.slice(-2).toUpperCase(), category, configSchema: json, authSchema: json },
      ],
    },
    ...(recommend ? { recommend } : {}),
  } as TestPlugin['manifest'],
  slots: REQUIRED_SLOTS[category],
  onSlot: (slot) => answers[slot] ?? {},
});
const PLUGINS: TestPlugin[] = [
  connectorPlugin(GL, 'code_source', {
    reason: '你们的仓库在 GL 上',
    when: { code_hosts: ['gitlab'] },
  }),
  connectorPlugin(JR, 'ticket_source', { reason: '想让 JR 里的 Bug 自动进来就装' }),
  // says nothing about when it fits: never suggested
  connectorPlugin(TT, 'ticket_source'),
  {
    manifest: {
      id: UNDO,
      name: 'Undo',
      version: '1.0.0',
      permissions: [{ action: 'run', name: 'Run' }],
      host_scopes: ['releases:read'],
      contributes: {
        capabilities: [{ name: 'undo', kind: 'tool', required_permission: 'run' }],
      },
      recommend: { reason: '正式环境出问题时一键回到上一个版本' },
    } as TestPlugin['manifest'],
    onCall: () => ({ content: [] }),
  },
];

let stopPlugins: (() => Promise<void>) | undefined;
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
  const sources = testSources(new Map([[DEMO, demo]]));
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'rec-a');
  stopPlugins = await serveTestPlugins(db, sources, PLUGINS);
  server = buildApp({ db, runner: { leaseSeconds: 30, pollMs: 100 }, accounts: settings, sources });
});
afterAll(async () => {
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
  await stopPlugins?.();
});

describe('默认什么都不装、步骤器推荐（M2v-7）', () => {
  it('新空间什么都没装，官方集成也一样；没有补装的排队项', async () => {
    const items = await market();
    expect(items.every((m) => m.state === 'not_installed')).toBe(true);
    expect(
      items
        .filter((m) => m.official)
        .map((m) => m.id)
        .sort(),
    ).toEqual([GL, JR, TT, UNDO].sort());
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
    const left = (await market()).filter((m) => m.state === 'enabled').map((m) => m.id);
    expect(left).toEqual([GL]);
  });
});
