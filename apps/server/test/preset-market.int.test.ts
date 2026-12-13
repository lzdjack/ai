// 预置市场（docs/06 §12.5、§12.7 第 5 条；07 M2w-4）：部署自己的市场文件（CC_PLUGIN_MARKET，默认是官方集成
// 服务的）。里面的插件不属于任何空间、公开、官方认证，各空间照常从市场装；核心签凭据调用，服务验过才答。
// 主题是声明式条目，只有清单。服务停了核心照常，只是这些插件用不上；市场读不到就下次再读，收过的不动；
// 服务换了地址、版本没变，还是同一个插件。
// 编号被别人先占了的不收。
import type { ModuleRow } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPluginService, type TestPlugin } from '../../../fixtures/plugin-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { pluginPackages } from '../src/db/schema/index.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { presetKey } from '../src/service/custom-plugins.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { syncPresetMarket } from '../src/service/preset-market-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, serveTestPlugins, testAccounts, testSources, type Space } from './fixtures.ts';

const PING = 'module-ping';
const THEME = 'theme-dim';
const PLUGINS: TestPlugin[] = [
  {
    manifest: {
      id: PING,
      name: '连通检查',
      version: '1.0.0',
      contributes: { capabilities: [{ name: 'ping', kind: 'tool', read_only: true }] },
    },
    onCall: () => ({
      content: [{ type: 'text', text: 'pong' }],
      structuredContent: { pong: true },
    }),
  },
  {
    manifest: {
      id: THEME,
      name: '暗一点',
      version: '1.0.0',
      contributes: {
        themes: [
          {
            id: 'dim',
            name: '暗一点',
            swatch: ['#333333', '#111111'],
            tokens: { light: { '--text': '#222222' }, dark: { '--text': '#EEEEEE' } },
          },
        ],
      },
    } as TestPlugin['manifest'],
  },
];

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
let stopPlugins: (() => Promise<void>) | undefined;
const { settings } = testAccounts();
const sources = testSources();
const plugins: PluginSettings = {
  hostUrl: '',
  timeoutMs: 5000,
  attempts: 1,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 5000,
  stepAttempts: 1,
};

async function call(who: Space, method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${who.workspaceId}${url}`,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { authorization: `Bearer ${signAccessToken(settings, who.userId)}` },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}
const market = async (who: Space) =>
  ((await call(who, 'GET', '/modules')).body.items as ModuleRow[]).filter((m) =>
    [PING, THEME].includes(m.id),
  );
const ping = () =>
  call(A, 'POST', `/modules/${PING}/tools/ping/call`, { project_id: A.projectId, arguments: {} });
const themes = async () =>
  ((await call(A, 'GET', '/views')).body.themes as { module_id: string }[]).map((x) => x.module_id);

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'preset-a');
  B = await seedSpace(db, 'preset-b');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
});
afterAll(async () => {
  await stopPlugins?.();
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

describe('预置市场（M2w-4）', () => {
  it('收下的插件不属于任何空间、公开、官方认证；装上就能用，主题只有清单', async () => {
    stopPlugins = await serveTestPlugins(db, sources, PLUGINS);
    const { rows } = await su.query<{ module_id: string; kind: string }>(
      `select module_id, kind from plugin_packages
       where owner_workspace_id is null and visibility = 'public' and verified_at is not null
       order by module_id`,
    );
    expect(rows).toEqual([
      { module_id: PING, kind: 'mcp' },
      { module_id: THEME, kind: 'declarative' },
    ]);
    for (const who of [A, B])
      expect((await market(who)).map((m) => [m.id, m.official, m.state])).toEqual([
        [PING, true, 'not_installed'],
        [THEME, true, 'not_installed'],
      ]);

    expect((await call(A, 'POST', `/modules/${PING}/install`, {})).status).toBe(201);
    // the service answers only what the core signed for this plugin and workspace
    const r = await ping();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ structuredContent: { pong: true } });

    expect(await themes()).toEqual([]);
    expect((await call(A, 'POST', `/modules/${THEME}/install`, {})).status).toBe(201);
    expect(await themes()).toEqual([THEME]);
    // installed in A only
    expect((await market(B)).every((m) => m.state === 'not_installed')).toBe(true);
  });

  it('服务停了核心照常，只是这些插件用不上；市场读不到下次再读，收过的不动', async () => {
    await stopPlugins!();
    stopPlugins = undefined;
    expect((await market(A)).map((m) => [m.id, m.state])).toEqual([
      [PING, 'enabled'],
      [THEME, 'enabled'],
    ]);
    const r = await ping();
    expect(r.status).toBeGreaterThanOrEqual(500);
    // a theme has nothing to run
    expect(await themes()).toEqual([THEME]);

    expect(await syncPresetMarket(db, sources)).toMatchObject({
      read: false,
      problems: [{ id: null, code: 'market.unreachable' }],
    });
    const left = await su.query(
      `select 1 from plugin_packages where owner_workspace_id is null and deleted_at is null`,
    );
    expect(left.rowCount).toBe(2);

    // back at another address, the same versions: the same plugins, called there
    const moved = await startPluginService(PLUGINS, { signingKey: presetKey(sources.masterKey) });
    stopPlugins = moved.close;
    sources.presetMarket = moved.market;
    expect(await syncPresetMarket(db, sources)).toEqual({ read: true, problems: [] });
    expect((await ping()).status).toBe(200);
    await stopPlugins();
  });

  it('编号已被某个空间的插件占了：预置市场的同名插件不收', async () => {
    await db.orm.insert(pluginPackages).values({
      moduleId: 'module-taken',
      kind: 'yaml',
      ownerWorkspaceId: A.workspaceId,
      ownerUserId: A.userId,
      visibility: 'workspace',
      version: '1.0.0',
    });
    const taken: TestPlugin = {
      ...PLUGINS[0]!,
      manifest: { ...PLUGINS[0]!.manifest, id: 'module-taken' },
    };
    await expect(serveTestPlugins(db, sources, [...PLUGINS, taken])).rejects.toThrow(
      /"id":"module-taken","code":"market.id_taken"/,
    );
    // the others are taken as before
    expect((await ping()).status).toBe(200);
  });
});
