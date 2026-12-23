// The plugin market a page at a time (docs/06 §12.6 第 2 条; M2v-8): whatever the page size, every plugin
// the caller may see comes once and in the same order; search and filter hold for all of them, not for
// the page read; what a caller may not see is in no page, count or group.
import type { CustomPlugin, ModuleList, ModuleRow } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, users, workspaceMembers } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
type Who = 'author' | 'plain' | 'b';
const token = {} as Record<Who, string>;
/** by name; two are both called 同名 */
const made: { id: string; name: string }[] = [];

async function call(who: Who, method: string, url: string, payload?: unknown, lang = 'zh-CN') {
  const ws = who === 'b' ? B.workspaceId : A.workspaceId;
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${ws}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${token[who]}`, 'accept-language': lang },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}
async function ok<T>(who: Who, method: string, url: string, payload?: unknown): Promise<T> {
  const r = await call(who, method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const page = (who: Who, q: Record<string, string | number> = {}) =>
  ok<ModuleList>(
    who,
    'GET',
    `/modules?${new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)]))}`,
  );
async function walk(who: Who, limit: number, q: Record<string, string> = {}) {
  const rows: ModuleRow[] = [];
  let r = await page(who, { ...q, limit });
  for (;;) {
    rows.push(...r.items);
    expect(r.has_more).toBe(r.next_cursor !== null);
    if (!r.next_cursor) return { rows, last: r };
    expect(r.items).toHaveLength(limit);
    r = await page(who, { ...q, limit, cursor: r.next_cursor });
  }
}
const ids = (rows: ModuleRow[]) => rows.map((m) => m.id);
async function make(name: string, visibility: 'self' | 'workspace' | 'public') {
  const x = await ok<CustomPlugin>('author', 'POST', '/own-plugins/yaml', {
    source: `name: ${name}\nversion: 1.0.0\ncommands:\n  go: ./go.sh {{app}}\nsteps:\n  - run: go\n`,
    place: 'both',
  });
  // saved by its admin it is installed at once
  await ok('author', 'DELETE', `/modules/${x.id}`);
  if (visibility !== 'self')
    await ok('author', 'PUT', `/own-plugins/${x.id}/visibility`, { visibility });
  made.push({ id: x.id, name });
  return x.id;
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  A = await seedSpace(db, 'page-a');
  B = await seedSpace(db, 'page-b');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  token.author = signAccessToken(settings, A.userId);
  token.b = signAccessToken(settings, B.userId);
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const viewer = await insertRow(tx, ctx, roles, {
      key: 'viewer',
      name: '只看',
      permissions: ['core:tickets:view'],
    });
    const [u] = await tx
      .insert(users)
      .values({ email: 'plain@page.test', displayName: 'plain' })
      .returning();
    await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
    await insertRow(tx, ctx, roleBindings, {
      userId: u!.id,
      roleId: viewer.id,
      scopeType: 'workspace',
    });
    token.plain = signAccessToken(settings, u!.id);
  });
  for (let i = 0; i < 12; i++) await make(`公开 ${String(i).padStart(2, '0')}`, 'public');
  await make('同名', 'public');
  await make('同名', 'public');
  await make('空间内 甲', 'workspace');
  await make('空间内 乙', 'workspace');
  await make('只有我 甲', 'self');
}, 60_000);
afterAll(async () => {
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('插件市场分页（M2v-8）', () => {
  it('每页多大都一样：不重不漏、顺序不变；总数和组数是全部的', async () => {
    for (const who of ['author', 'plain', 'b'] as const) {
      const { rows: whole, last } = await walk(who, 200);
      expect(new Set(ids(whole)).size).toBe(whole.length);
      expect(last.total).toBe(whole.length);
      expect(last.counts.all).toBe(whole.length);
      expect(last.groups.reduce((n, g) => n + g.count, 0)).toBe(whole.length);
      for (const limit of [1, 3, 7]) {
        const paged = await walk(who, limit);
        expect(ids(paged.rows)).toEqual(ids(whole));
        expect(paged.last).toMatchObject({ total: whole.length, groups: last.groups });
      }
      // the rows stand in the order of the groups
      const inOrder = last.groups.flatMap((g) => Array<string>(g.count).fill(g.key));
      expect(whole.map((m) => m.origin)).toEqual(inOrder);
    }
  });

  it('可见范围和租户隔离：看不见的不在任何一页、总数和组里，按编号也读不到', async () => {
    const idOf = (name: string) => made.find((x) => x.name === name)!.id;
    const [own, here, open] = [idOf('只有我 甲'), idOf('空间内 甲'), idOf('公开 00')];
    const sees = async (who: Who) => {
      const seen = ids((await walk(who, 5)).rows);
      const one = async (id: string) => (await call(who, 'GET', `/modules/${id}`)).status === 200;
      const by = [];
      for (const id of [own, here, open]) {
        expect(await one(id)).toBe(seen.includes(id));
        by.push(seen.includes(id));
      }
      return by;
    };
    expect(await sees('author')).toEqual([true, true, true]);
    expect(await sees('plain')).toEqual([false, true, true]);
    expect(await sees('b')).toEqual([false, false, true]);
    // a search says nothing of them either
    expect(await page('b', { q: '空间内' })).toMatchObject({ items: [], total: 0, groups: [] });
    expect((await page('author')).counts.mine).toBe(made.length);
    expect((await page('plain')).counts.mine).toBe(0);
    expect((await page('author')).manage.allowed).toBe(true);
    expect((await page('plain')).manage.allowed).toBe(false);
  });

  it('搜索和分段对全部结果生效，能一起用、能翻页', async () => {
    const found = await walk('b', 5, { q: '公开' });
    expect(found.rows).toHaveLength(12);
    expect(found.last.total).toBe(12);
    // the counts of the segments do not follow the search
    expect(found.last.counts.all).toBe((await page('b')).counts.all);
    expect((await page('b', { q: '公开 11', limit: 1 })).items.map((m) => m.name)).toEqual([
      '公开 11',
    ]);
    // the line that says what it adds, in the reader's language
    const kind = (lang: string, q: string) =>
      call('author', 'GET', `/modules?q=${encodeURIComponent(q)}`, undefined, lang).then(
        (r) => (r.body as unknown as ModuleList).total,
      );
    const zh = (await import('../../../i18n/zh-CN.json', { with: { type: 'json' } })).default;
    const en = (await import('../../../i18n/en-US.json', { with: { type: 'json' } })).default;
    expect(await kind('zh-CN', zh['mk.own.kind.yaml'])).toBe(made.length);
    expect(await kind('en-US', en['mk.own.kind.yaml'])).toBe(made.length);

    const id = made.find((x) => x.name === '公开 05')!.id;
    await ok('b', 'POST', `/modules/${id}/install`, {});
    const on = await walk('b', 2, { filter: 'installed' });
    expect(ids(on.rows)).toContain(id);
    expect(on.last.total).toBe(on.last.counts.installed);
    expect(ids((await walk('b', 2, { filter: 'installed', q: '公开' })).rows)).toEqual([id]);
    expect((await walk('author', 4, { filter: 'mine' })).rows).toHaveLength(made.length);
  });

  it('翻到一半有增有删：留着的不重不漏，游标指的那个删了也能接着翻', async () => {
    const before = ids((await walk('author', 200, { q: '公开' })).rows);
    const first = await page('author', { q: '公开', limit: 5 });
    expect(ids(first.items)).toEqual(before.slice(0, 5));
    // the last one read goes, one comes in front of it and one behind
    expect((await call('author', 'DELETE', `/own-plugins/${before[4]}`)).status).toBe(204);
    const front = await make('公开 00 前', 'public');
    const back = await make('公开 99', 'public');
    const rest = ids(
      (await page('author', { q: '公开', limit: 200, cursor: first.next_cursor! })).items,
    );
    expect(rest).toEqual([...before.slice(5), back]);
    expect(rest).not.toContain(front);
  });

  it('不是我们给的游标、超出范围的页大小：400', async () => {
    for (const q of ['cursor=xx', `cursor=${btoa('[1,2]')}`, 'limit=0', 'limit=201', 'filter=no'])
      expect([q, (await call('author', 'GET', `/modules?${q}`)).status]).toEqual([q, 400]);
  });
});
