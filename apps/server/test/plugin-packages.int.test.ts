// Plugins as packages (docs/06 §12.6 第 1、2 条; M2v-2): a workspace's own plugin is a package on the
// platform with its versions; its author picks who sees it — themself, named members or departments, the
// workspace, every tenant — and nobody approves. Each level takes its key; installing it elsewhere is
// that workspace's install, which keeps its version until it upgrades.
import type { CustomPlugin, ModuleRow } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  orgUnitMembers,
  orgUnits,
  roleBindings,
  roles,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { installedRow, yamlOf } from '../src/service/custom-plugins.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

const file = (version: string) => `name: 预发环境一键发布
version: ${version}
commands:
  publish: ./deploy.sh {{app}}
steps:
  - run: publish
`;

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let B: Space;
let C: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
/** A: author (owner), maker (may make and share, not publish), named, inDept, plain; B, C: other tenants */
type Who = 'author' | 'maker' | 'named' | 'inDept' | 'plain' | 'b' | 'c';
const userId = {} as Record<Who, string>;
const token = {} as Record<Who, string>;
let dept: string;
const wsOf = (who: Who) =>
  who === 'b' ? B.workspaceId : who === 'c' ? C.workspaceId : A.workspaceId;

async function call(who: Who, method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${wsOf(who)}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${token[who]}` },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}
async function ok<T>(who: Who, method: string, url: string, payload?: unknown): Promise<T> {
  const r = await call(who, method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const market = async (who: Who) => (await ok<{ items: ModuleRow[] }>(who, 'GET', '/modules')).items;
const sees = async (who: Who, id: string) => (await market(who)).some((m) => m.id === id);
const show = (who: Who, id: string, body: object) =>
  call(who, 'PUT', `/own-plugins/${id}/visibility`, body);

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'pkg-a');
  B = await seedSpace(db, 'pkg-b');
  C = await seedSpace(db, 'pkg-c');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  userId.author = A.userId;
  userId.b = B.userId;
  userId.c = C.userId;
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const maker = await insertRow(tx, ctx, roles, {
      key: 'maker',
      name: '插件作者',
      permissions: ['core:plugins:create', 'core:plugins:share'],
    });
    const viewer = await insertRow(tx, ctx, roles, {
      key: 'viewer',
      name: '只看',
      permissions: ['core:tickets:view'],
    });
    dept = (await insertRow(tx, ctx, orgUnits, { name: '运维部' })).id;
    for (const who of ['maker', 'named', 'inDept', 'plain'] as const) {
      const [u] = await tx
        .insert(users)
        .values({ email: `${who}@pkg.test`, displayName: who })
        .returning();
      userId[who] = u!.id;
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: who === 'maker' ? maker.id : viewer.id,
        scopeType: 'workspace',
      });
    }
    await insertRow(tx, ctx, orgUnitMembers, {
      orgUnitId: dept,
      userId: userId.inDept,
      isPrimary: true,
    });
  });
  for (const who of Object.keys(userId) as Who[])
    token[who] = signAccessToken(settings, userId[who]);
}, 60_000);
afterAll(async () => {
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

describe('插件包与可见范围（M2v-2）', () => {
  let id: string;

  it('新建的插件只有作者看得见；装进本空间后人人在列表里看到它，卸载后又只剩作者', async () => {
    const made = await ok<CustomPlugin>('author', 'POST', '/own-plugins/yaml', {
      source: file('1.0.0'),
      place: 'both',
    });
    id = made.id;
    expect(made).toMatchObject({ visibility: 'self', version: '1.0.0', by_me: true });
    // saved by someone who may manage plugins: installed here at once, granted to no role
    expect((await market('plain')).find((m) => m.id === id)).toMatchObject({
      state: 'enabled',
      custom: null,
      package: { visibility: 'self', from_here: true, by_me: false },
    });
    expect((await market('author')).find((m) => m.id === id)).toMatchObject({
      custom: { kind: 'yaml' },
      package: { by_me: true },
    });
    await ok('author', 'DELETE', `/modules/${id}`);
    expect(await sees('author', id)).toBe(true);
    for (const who of ['maker', 'named', 'inDept', 'plain', 'b'] as const)
      expect([who, await sees(who, id)]).toEqual([who, false]);
    // not seen is not there: no reading, no installing, no changing
    expect((await call('maker', 'GET', `/own-plugins/${id}`)).status).toBe(404);
    expect((await call('b', 'POST', `/modules/${id}/install`, {})).status).toBe(404);
  });

  it('指定的人或部门：点名的人和部门里的人看得见，别人看不见；点的人不是本空间的不行', async () => {
    expect((await show('author', id, { visibility: 'people' })).status).toBe(400);
    const stranger = await show('author', id, { visibility: 'people', user_ids: [userId.b] });
    expect([stranger.status, stranger.body.code]).toEqual([400, 'custom.share_unknown']);
    const r = await show('author', id, {
      visibility: 'people',
      user_ids: [userId.named],
      department_ids: [dept],
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ visibility: 'people', share_user_ids: [userId.named] });
    expect(await sees('named', id)).toBe(true);
    expect(await sees('inDept', id)).toBe(true);
    expect(await sees('plain', id)).toBe(false);
    expect(await sees('b', id)).toBe(false);
  });

  it('没有那一档的权限键就发不了，也撤不回', async () => {
    // the maker may share but not publish to the workspace
    const mine = await ok<CustomPlugin>('maker', 'POST', '/own-plugins/yaml', {
      source: file('2.0.0'),
      place: 'flow',
    });
    // who may not manage plugins only makes it: nothing is installed
    expect((await market('author')).some((m) => m.id === mine.id)).toBe(false);
    expect((await market('maker')).find((m) => m.id === mine.id)).toMatchObject({
      state: 'not_installed',
      package: { visibility: 'self', by_me: true },
    });
    // the 发布 drawer greys out the levels whose key the caller lacks
    expect(mine.levels).toEqual({ self: true, people: true, workspace: false, public: false });
    const refused = await show('maker', mine.id, { visibility: 'workspace' });
    expect([refused.status, refused.body.data]).toEqual([
      403,
      { permission: 'core:plugins:publish' },
    ]);
    expect(
      (await show('maker', mine.id, { visibility: 'people', user_ids: [userId.plain] })).status,
    ).toBe(200);
    expect(await sees('plain', mine.id)).toBe(true);
    // one the caller does not see is not there for them, owner or not
    expect((await show('author', mine.id, { visibility: 'public' })).status).toBe(404);
    // shown to the owner, who puts it in the public list; taking it back takes that key too
    await ok('maker', 'PUT', `/own-plugins/${mine.id}/visibility`, {
      visibility: 'people',
      user_ids: [userId.plain, userId.author],
    });
    await ok('author', 'PUT', `/own-plugins/${mine.id}/visibility`, { visibility: 'public' });
    const back = await show('maker', mine.id, { visibility: 'self' });
    expect([back.status, back.body.data]).toEqual([
      403,
      { permission: 'core:plugins:publish_public' },
    ]);
    // nobody but who makes plugins changes them
    expect((await call('plain', 'POST', '/own-plugins/yaml/check', { source: 'x' })).status).toBe(
      403,
    );
  });

  it('本工作区：空间里人人看得见，别的租户看不见', async () => {
    await ok('author', 'PUT', `/own-plugins/${id}/visibility`, { visibility: 'workspace' });
    for (const who of ['maker', 'named', 'inDept', 'plain'] as const)
      expect([who, await sees(who, id)]).toEqual([who, true]);
    expect(await sees('b', id)).toBe(false);
    expect((await call('b', 'POST', `/modules/${id}/install`, {})).status).toBe(404);
  });

  it('公共目录：别的租户看得见、装得上；作者发新版本，装了的空间收到升级提示', async () => {
    await ok('author', 'PUT', `/own-plugins/${id}/visibility`, { visibility: 'public' });
    const offered = (await market('b')).find((m) => m.id === id);
    expect(offered).toMatchObject({
      state: 'not_installed',
      custom: null,
      package: { visibility: 'public', from_here: false, by_me: false },
    });
    expect((await call('b', 'GET', `/own-plugins/${id}`)).status).toBe(404);
    const installed = await ok<ModuleRow>('b', 'POST', `/modules/${id}/install`, {});
    expect(installed).toMatchObject({ state: 'enabled', installed_version: '1.0.0' });
    // a new version waits for B's upgrade; until then B calls the version it installed
    const was = await ok<CustomPlugin>('author', 'GET', `/own-plugins/${id}`);
    await ok('author', 'PUT', `/own-plugins/yaml/${id}`, {
      source: file('1.0.1'),
      place: 'both',
      rev: was.rev,
    });
    expect((await market('b')).find((m) => m.id === id)).toMatchObject({
      version: '1.0.1',
      installed_version: '1.0.0',
      upgradable: true,
    });
    const calledInB = () =>
      withWorkspaceTx(
        db,
        { userId: B.userId, workspaceId: B.workspaceId },
        async (tx) => yamlOf((await installedRow(tx, id))!).version,
      );
    expect(await calledInB()).toBe('1.0.0');
    const up = await ok<ModuleRow>('b', 'POST', `/modules/${id}/upgrade`, {});
    expect(up.installed_version).toBe('1.0.1');
    expect(await calledInB()).toBe('1.0.1');
  });

  it('撤回：别的租户不再看得到，已经装了的照旧；作者删掉后也一样', async () => {
    await ok('author', 'PUT', `/own-plugins/${id}/visibility`, { visibility: 'self' });
    expect(await sees('c', id)).toBe(false);
    expect((await market('b')).find((m) => m.id === id)).toMatchObject({ state: 'enabled' });
    // uninstalled here since the first case: its makers may remove it
    expect((await call('author', 'DELETE', `/own-plugins/${id}`)).status).toBe(204);
    expect(await sees('author', id)).toBe(false);
    expect((await market('b')).find((m) => m.id === id)).toMatchObject({ state: 'enabled' });
  });

  it('发布、分享、撤回都进操作记录；平台级的表里没有任何租户的配置', async () => {
    const { rows } = await su.query<{ action_kind: string; after: { visibility: string } }>(
      `select action_kind, after_snapshot as after from events
       where workspace_id = $1 and entity_type = 'plugin_packages' order by created_at, id`,
      [A.workspaceId],
    );
    const trail = rows.map((r) => `${r.action_kind}:${r.after.visibility}`);
    expect(trail).toEqual(
      expect.arrayContaining([
        'create:self',
        'update:people',
        'update:workspace',
        'update:public',
        'soft_delete:self',
      ]),
    );
    // only what the makers wrote: no other tenant, setting or secret
    const leak = await su.query(
      `select 1 from plugin_packages p join plugin_versions v on v.package_id = p.id
       where p::text || v::text ~ $1`,
      [`${B.workspaceId}|${C.workspaceId}|module_configs|secret`],
    );
    expect(leak.rows).toEqual([]);
  });
});
