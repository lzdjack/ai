// 外部市场与官方认证 (docs/06 §12.6 第 2 条; 07 M2v-5). Workspace B's admin imports a market from a git
// repository (a real one over HTTP, behind a token): its plugins show in B's market, nowhere else, and
// cannot be edited or shared there. The repository changes; the next day's read takes the new version,
// leaves out a plugin that changed without one and takes a removed plugin off the market. A public
// package of another tenant is 「社区」 until the operators mark it 「官方认证」.
import type {
  CustomPlugin,
  ModuleRow,
  PluginMarket,
  PluginMarketList,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMcpAppService, type McpAppService } from '../../../fixtures/mcp-app-service/index.ts';
import { startGitHttp, type GitHttpServer } from '../../../fixtures/mcp-code-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, tickets, workItems } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { MARKET_SYNC, runMarketSyncs } from '../src/service/plugin-market-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

const KEY = 'board-key';
const GIT_TOKEN = 'git-read-token';
const REPO = 'group/plugins';

let t: TestDb;
let db: Db;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
let git: GitHttpServer;
let board: McpAppService;
let ticketB = '';
const { settings } = testAccounts();
const sources = testSources();
const token = { a: '', b: '' };
const plugins: PluginSettings = {
  hostUrl: '',
  timeoutMs: 2000,
  attempts: 1,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 4000,
  stepAttempts: 1,
};

const yaml = (version: string, step = 'echo 发版') => `name: 集团统一发版
version: ${version}
commands:
  publish: ${step} {{app}}
steps:
  - run: publish
`;
const boardEntry = (version: string, title = '看清单') => ({
  id: 'board',
  kind: 'mcp',
  name: '集团看板',
  version,
  url: board.url,
  who: 'shared',
  look: 'service',
  place: 'ticket',
  tools: [
    {
      name: 'list_items',
      title,
      annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', properties: {} },
    },
  ],
});
const market = (plugins: object[]) =>
  JSON.stringify({ name: '集团插件库', plugins }, null, 2) + '\n';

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
const list = async (who: 'a' | 'b') =>
  (await ok<{ items: ModuleRow[] }>(who, 'GET', '/modules')).items;
const fromMarket = async (who: 'a' | 'b') => (await list(who)).filter((m) => m.origin === 'market');

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  A = await seedSpace(db, 'mk-a');
  B = await seedSpace(db, 'mk-b');
  board = await startMcpAppService({ token: KEY });
  git = await startGitHttp();
  git.tokens.add(GIT_TOKEN);
  git.createRepo(REPO);
  git.commit(REPO, 'master', 'release.yaml', yaml('1.0.0'));
  git.commit(
    REPO,
    'master',
    'cloudcraft-market.json',
    market([
      { id: 'release', kind: 'yaml', source: 'release.yaml', place: 'ticket' },
      boardEntry('1.0.0'),
    ]),
  );
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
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
  await board?.close();
  await git?.close();
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('外部市场（M2v-5）', () => {
  let m: PluginMarket;

  it('管理员填 git 仓库地址导入：看得到它的插件，别的空间看不到，读不了的仓库当场说', async () => {
    const url = git.urlOf(REPO);
    // a private repository needs its token
    expect(await call('b', 'POST', '/plugin-markets', { url })).toMatchObject({
      status: 400,
      body: { code: 'market.unreachable' },
    });
    expect(
      await call('b', 'POST', '/plugin-markets', { url, branch: 'nope', token: GIT_TOKEN }),
    ).toMatchObject({ status: 400, body: { code: 'market.no_branch' } });
    m = await ok<PluginMarket>('b', 'POST', '/plugin-markets', { url, token: GIT_TOKEN });
    expect(m).toMatchObject({ name: '集团插件库', plugin_count: 2, problems: [], branch: null });
    expect(m.token_hint).not.toBeNull();
    // once a day from now
    const next = Date.parse(m.next_sync_at!) - Date.now();
    expect(next).toBeGreaterThan(23 * 3_600_000);
    expect(next).toBeLessThanOrEqual(24 * 3_600_000);
    expect(await call('b', 'POST', '/plugin-markets', { url, token: GIT_TOKEN })).toMatchObject({
      status: 409,
      body: { code: 'market.exists' },
    });

    const rows = await fromMarket('b');
    expect(rows.map((r) => [r.name, r.version, r.market?.name]).sort()).toEqual([
      ['集团看板', '1.0.0', '集团插件库'],
      ['集团统一发版', '1.0.0', '集团插件库'],
    ]);
    // not edited or shared here: changed in its repository
    for (const r of rows) expect(r).toMatchObject({ custom: null, official: false });
    // data goes through whoever runs the board's service
    expect(rows.find((r) => r.name === '集团看板')!.service).toMatchObject({ hosted: true });
    const id = rows.find((r) => r.name === '集团看板')!.id;
    expect(
      await call('b', 'PUT', `/own-plugins/${id}/visibility`, { visibility: 'public' }),
    ).toMatchObject({ status: 409, body: { code: 'custom.from_market' } });
    expect(await fromMarket('a')).toEqual([]);
    const listed = await ok<PluginMarketList>('b', 'GET', '/plugin-markets');
    expect(listed.items.map((x) => x.id)).toEqual([m.id]);
    expect(listed.import.allowed).toBe(true);
  });

  it('一次一个往后翻：市场的插件跨页也不重不漏，组头是整组的数', async () => {
    type Page = {
      items: ModuleRow[];
      next_cursor: string | null;
      groups: { key: string; count: number }[];
    };
    const all = await list('b');
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const at: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      const page: Page = await ok<Page>('b', 'GET', `/modules?limit=1${at}`);
      seen.push(...page.items.map((m) => m.id));
      expect(page.groups.find((g) => g.key === 'market')?.count).toBe(
        all.filter((m) => m.origin === 'market').length,
      );
      cursor = page.next_cursor;
    } while (cursor && seen.length <= all.length);
    expect(seen).toEqual(all.map((m) => m.id));
  });

  it('装上就能用', async () => {
    const id = (await fromMarket('b')).find((r) => r.name === '集团看板')!.id;
    expect(
      (await call('b', 'POST', `/modules/${id}/install`, { settings: { token: KEY } })).status,
    ).toBe(201);
    await withWorkspaceTx(db, { userId: B.userId, workspaceId: B.workspaceId }, async (tx, ctx) => {
      const r = await insertRow(tx, ctx, roles, {
        key: 'board',
        name: '看板',
        permissions: [`ext:${id}:view`],
      });
      await insertRow(tx, ctx, roleBindings, {
        userId: B.userId,
        roleId: r.id,
        scopeType: 'workspace',
      });
    });
    const r = await call('b', 'POST', `/modules/${id}/tools/list-items/call`, {
      ticket_id: ticketB,
      arguments: {},
    });
    expect(r.status).toBe(200);
    expect(board.calls.some((c) => c.tool === 'list_items')).toBe(true);
  });

  it('仓库改了第二天同步过来：新版本、改了内容没升版本的不收、删掉的下架', async () => {
    git.commit(REPO, 'master', 'release.yaml', yaml('1.1.0', 'echo 新发版'));
    git.commit(
      REPO,
      'master',
      'cloudcraft-market.json',
      market([
        { id: 'release', kind: 'yaml', source: 'release.yaml', place: 'ticket' },
        boardEntry('1.0.0', '看全部清单'),
        { id: 'notes', kind: 'yaml', source: 'missing.yaml', place: 'flow' },
        // what only the deployment's own market may list (M2w-4)
        {
          id: 'skin',
          kind: 'declarative',
          manifest: { id: 'skin', name: 'Skin', version: '1.0.0' },
        },
      ]),
    );
    // not before its day
    await runMarketSyncs(db, sources, 'test');
    expect((await fromMarket('b')).find((r) => r.name === '集团统一发版')!.version).toBe('1.0.0');

    // the next day (a minute back: the database's clock may be a little behind this one)
    await withWorkspaceTx(db, { userId: B.userId, workspaceId: B.workspaceId }, (tx) =>
      tx
        .update(workItems)
        .set({ runAfter: new Date(Date.now() - 60_000) })
        .where(eq(workItems.kind, MARKET_SYNC)),
    );
    await runMarketSyncs(db, sources, 'test');
    const rows = await fromMarket('b');
    expect(rows.find((r) => r.name === '集团统一发版')!.version).toBe('1.1.0');
    const boardRow = rows.find((r) => r.name === '集团看板')!;
    expect(boardRow).toMatchObject({ version: '1.0.0', upgradable: false });
    expect(boardRow.contributes.capabilities?.[0]?.title).toBe('看清单');
    const after = (await ok<PluginMarketList>('b', 'GET', '/plugin-markets')).items[0]!;
    expect(after.problems.map((p) => [p.id, p.code]).sort()).toEqual([
      ['board', 'market.same_version'],
      ['notes', 'market.no_source'],
      ['skin', 'market.preset_only'],
    ]);
    expect(after.problems.find((p) => p.id === 'board')!.message).toContain('1.0.0');
    expect(Date.parse(after.next_sync_at!) - Date.now()).toBeGreaterThan(23 * 3_600_000);

    // read again with nothing changed (the commit was not kept, so the whole file is read): the same
    // problems, nothing taken as changed
    const again = await ok<PluginMarket>('b', 'POST', `/plugin-markets/${m.id}/sync`);
    expect(again.problems.map((p) => p.id).sort()).toEqual(['board', 'notes', 'skin']);

    // taken out of the file: off the market, the workspace keeps what it installed
    git.commit(
      REPO,
      'master',
      'cloudcraft-market.json',
      market([boardEntry('1.0.1', '看全部清单')]),
    );
    const now = await ok<PluginMarket>('b', 'POST', `/plugin-markets/${m.id}/sync`);
    expect(now).toMatchObject({ plugin_count: 1, problems: [] });
    const left = await fromMarket('b');
    expect(left.map((r) => r.name)).toEqual(['集团看板']);
    expect(left[0]).toMatchObject({
      version: '1.0.1',
      installed_version: '1.0.0',
      upgradable: true,
    });
  });

  it('移除市场：插件下架，装了的照旧能用', async () => {
    const r = (await ok<PluginMarketList>('b', 'GET', '/plugin-markets')).items[0]!;
    expect((await call('b', 'DELETE', `/plugin-markets/${m.id}?rev=${r.rev}`)).status).toBe(204);
    expect((await ok<PluginMarketList>('b', 'GET', '/plugin-markets')).items).toEqual([]);
    const left = await fromMarket('b');
    expect(left.map((x) => [x.name, x.state])).toEqual([['集团看板', 'enabled']]);
  });
});

describe('官方认证（M2v-5）', () => {
  it('别的租户的公共插件标「社区」，运营方打上标记后归到官方认证', async () => {
    const made = await ok<CustomPlugin>('a', 'POST', '/own-plugins/mcp', {
      url: board.url,
      who: 'shared',
      how: 'token',
      token: KEY,
      name: '社区看板',
      look: 'service',
      place: 'ticket',
    });
    await ok('a', 'PUT', `/own-plugins/${made.id}/visibility`, { visibility: 'public' });
    const seen = async () => (await list('b')).find((r) => r.id === made.id)!;
    expect(await seen()).toMatchObject({ origin: 'community', official: false, market: null });
    // its makers see it as theirs
    expect((await list('a')).find((r) => r.id === made.id)).toMatchObject({ origin: 'here' });

    // what `pnpm plugins:verify <id>` does
    const su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    await su.query(`update plugin_packages set verified_at = now() where module_id = $1`, [
      made.id,
    ]);
    await su.end();
    expect(await seen()).toMatchObject({ origin: 'official', official: true });
  });
});
