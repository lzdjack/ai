// 谁能用上、整插件启用与要填的配置 (docs/06 §12.6 第 3 条; M2v-3). An admin installs a plugin for some
// roles or departments (自动装好) or lets them install it for themselves (可安装): views, tools and the
// assistant follow, the others get nothing. What the manifest asks to fill (`contributes.configuration`)
// is filled after install, the workspace's by the admin, a person's by each — and a person's is theirs
// alone. A company MCP service is registered whole: a tool it adds later is on after a refresh, still
// behind the roles' keys; a key a new version brings stays off until reviewed.
import type {
  CapabilityList,
  CustomPlugin,
  ModuleRow,
  PluginViewList,
} from '@cloudcraft/core-protocol';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMcpAppService, type McpAppService } from '../../../fixtures/mcp-app-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  orgUnitMembers,
  orgUnits,
  roleBindings,
  roles,
  tickets,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, servePlugins, testAccounts, testSources, type Space } from './fixtures.ts';

const ID = 'policy-probe';
const PLUGIN = path.resolve(import.meta.dirname, '../../../fixtures/plugins/policy-probe/index.ts');

let t: TestDb;
let db: Db;
let A: Space;
let server: ReturnType<typeof buildApp>;
let stopPlugins: (() => Promise<void>) | undefined;
let ticketId = '';
const sources = testSources();
const { settings } = testAccounts();
/** fe: role 前端; qa: role 测试, in the department 测试组; out: role 其他, in no department */
type Who = 'owner' | 'fe' | 'qa' | 'out';
const token = {} as Record<Who, string>;
const role = {} as Record<'fe' | 'qa' | 'out', string>;
let qaDept = '';
const plugins: PluginSettings = {
  hostUrl: '',
  timeoutMs: 2000,
  attempts: 2,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 2000,
  stepAttempts: 2,
};

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  A = await seedSpace(db, 'policy-a');
  stopPlugins = await servePlugins(db, sources, [PLUGIN]);
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  await server.listen({ host: '127.0.0.1', port: 0 });
  plugins.hostUrl = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}/v1/host`;
  token.owner = signAccessToken(settings, A.userId);
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    qaDept = (await insertRow(tx, ctx, orgUnits, { name: '测试组' })).id;
    for (const [who, name] of [
      ['fe', '前端'],
      ['qa', '测试'],
      ['out', '其他'],
    ] as const) {
      role[who] = (
        await insertRow(tx, ctx, roles, { key: who, name, permissions: ['core:tickets:view'] })
      ).id;
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${who}@policy.test`, displayName: who })
        .returning();
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      for (const at of [
        { scopeType: 'workspace' },
        { scopeType: 'project', scopeId: A.projectId },
      ] as const)
        await insertRow(tx, ctx, roleBindings, { userId: u!.id, roleId: role[who], ...at });
      if (who === 'qa')
        await insertRow(tx, ctx, orgUnitMembers, {
          orgUnitId: qaDept,
          userId: u!.id,
          isPrimary: true,
        });
      token[who] = signAccessToken(settings, u!.id);
    }
    ticketId = (await insertRow(tx, ctx, tickets, { projectId: A.projectId, title: 'x', seqNo: 3 }))
      .id;
  });
}, 60_000);
afterAll(async () => {
  await stopPlugins?.();
  await server?.close();
  await db?.close();
  await t?.drop();
});

async function call(who: Who, method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${token[who]}` },
  });
  return {
    status: res.statusCode,
    body: (res.body ? res.json() : {}) as Record<string, unknown>,
  };
}
async function ok<T>(who: Who, method: string, url: string, payload?: unknown): Promise<T> {
  const r = await call(who, method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const row = async (who: Who, id = ID) =>
  (await ok<{ items: ModuleRow[] }>(who, 'GET', '/modules')).items.find((m) => m.id === id)!;
const press = (who: Who, id: string, tool: string) =>
  call(who, 'POST', `/modules/${id}/tools/${tool}/call`, { ticket_id: ticketId, arguments: {} });
const text = (r: { body: Record<string, unknown> }) =>
  ((r.body.content ?? []) as { text?: string }[]).map((c) => c.text).join('');
const tabs = async (who: Who) =>
  (await ok<PluginViewList>(who, 'GET', '/views')).items
    .filter((v) => v.module_id === ID)
    .map((v) => v.view_id);
const tools = async (who: Who) =>
  (await ok<CapabilityList>(who, 'GET', `/capabilities?project_id=${A.projectId}`)).items
    .filter((c) => c.module_id === ID)
    .map((c) => c.id);
async function grant(roleKey: 'fe' | 'qa' | 'out', ...keys: string[]) {
  const { items } = await ok<{
    items: { id: string; key: string; rev: number; permissions: string[] }[];
  }>('owner', 'GET', '/roles');
  const r = items.find((x) => x.key === roleKey)!;
  return call('owner', 'PATCH', `/roles/${r.id}`, {
    rev: r.rev,
    permissions: [...r.permissions, ...keys],
  });
}

describe('谁能用上（自动装好 / 可安装）与要填的配置', () => {
  it('安装：本空间必填的没填装不上；策略里的角色、部门要是本空间的', async () => {
    expect(await call('owner', 'POST', `/modules/${ID}/install`, {})).toMatchObject({
      status: 400,
      body: { code: 'module.settings_required', data: { keys: ['base_url'] } },
    });
    const stray = '00000000-0000-4000-8000-000000000001';
    expect(
      await call('owner', 'POST', `/modules/${ID}/install`, {
        settings: { base_url: 'http://svc.test' },
        policy: { mode: 'auto', role_ids: [stray], department_ids: [] },
      }),
    ).toMatchObject({
      status: 400,
      body: { code: 'module.policy_unknown', data: { ids: [stray] } },
    });
    // nothing was left behind by the refused tries
    expect((await row('owner')).installed_version).toBeNull();

    const m = await ok<ModuleRow>('owner', 'POST', `/modules/${ID}/install`, {
      settings: { base_url: 'http://svc.test' },
      policy: { mode: 'auto', role_ids: [role.fe], department_ids: [qaDept] },
      // agreed to go to the plugin's service (06 §12.7 第 8 条)
      secrets: ['my_token'],
    });
    expect(m.install_policy).toEqual({
      mode: 'auto',
      role_ids: [role.fe],
      department_ids: [qaDept],
    });
  });

  it('自动装好：只落到选中角色和部门的人，别人看不到标签页、工具，也调不了', async () => {
    expect((await row('fe')).for_me).toBe('on');
    expect((await row('qa')).for_me).toBe('on'); // by the department
    expect((await row('out')).for_me).toBe('off');
    expect(await tabs('fe')).toEqual(['card']);
    expect(await tabs('out')).toEqual([]);
    expect(await tools('qa')).toEqual([`${ID}.whoami`]);
    expect(await tools('out')).toEqual([]);
    expect(await press('out', ID, 'whoami')).toMatchObject({
      status: 403,
      body: { code: 'module.not_for_me' },
    });
    expect(
      (await call('out', 'POST', `/modules/${ID}/views/card/render`, { ticket_id: ticketId }))
        .status,
    ).toBe(403);
  });

  it('本人填的配置：没填用不了；别人填的不会被带上', async () => {
    expect(await press('fe', ID, 'whoami')).toMatchObject({
      status: 409,
      body: { code: 'plugin_settings.missing', data: { keys: ['my_token'], mine: true } },
    });
    await ok('qa', 'PUT', `/modules/${ID}/settings`, {
      scope: 'user',
      values: { my_token: 'qa-secret' },
    });
    expect((await press('fe', ID, 'whoami')).status).toBe(409);
    expect(text(await press('qa', ID, 'whoami'))).toBe('http://svc.test · qa-secret');

    await ok('fe', 'PUT', `/modules/${ID}/settings`, {
      scope: 'user',
      values: { my_token: 'fe-secret' },
    });
    const mine = await press('fe', ID, 'whoami');
    expect(mine.status).toBe(200);
    expect(text(mine)).toBe('http://svc.test · fe-secret');
    // nobody reads another's back, the admin included
    const theirs = await ok<{ user: { secrets: Record<string, string> } }>(
      'owner',
      'GET',
      `/modules/${ID}/settings`,
    );
    expect(JSON.stringify(theirs)).not.toMatch(/fe-secret|qa-secret/);
  });

  it('可安装：选中的人在市场里自己装，只对自己生效；没选中的装不了', async () => {
    const m = await ok<ModuleRow>('owner', 'PUT', `/modules/${ID}/install-policy`, {
      policy: { mode: 'self', role_ids: [role.out], department_ids: [] },
    });
    expect(m.install_policy?.mode).toBe('self');
    expect((await row('out')).for_me).toBe('available');
    expect((await row('fe')).for_me).toBe('off');
    expect((await press('fe', ID, 'whoami')).status).toBe(403);
    expect(await call('fe', 'POST', `/modules/${ID}/self-install`)).toMatchObject({
      status: 403,
      body: { code: 'module.not_for_me' },
    });
    expect((await press('out', ID, 'whoami')).status).toBe(403);

    expect((await ok<ModuleRow>('out', 'POST', `/modules/${ID}/self-install`)).for_me).toBe('on');
    await ok('out', 'PUT', `/modules/${ID}/settings`, {
      scope: 'user',
      values: { my_token: 'out-secret' },
    });
    expect(text(await press('out', ID, 'whoami'))).toBe('http://svc.test · out-secret');
    expect(await tabs('out')).toEqual(['card']);
    // the admin is not named: still off for them
    expect((await row('owner')).for_me).toBe('off');

    expect((await ok<ModuleRow>('out', 'DELETE', `/modules/${ID}/self-install`)).for_me).toBe(
      'available',
    );
    expect((await press('out', ID, 'whoami')).status).toBe(403);
    // only who manages plugins changes the policy
    expect(
      (
        await call('out', 'PUT', `/modules/${ID}/install-policy`, {
          policy: { mode: 'auto', role_ids: [], department_ids: [] },
        })
      ).status,
    ).toBe(403);
  });
});

describe('企业 MCP 服务整插件启用（06 §12.2「企业的界面」）', () => {
  let board: McpAppService;
  let own: CustomPlugin;
  const body = () => ({
    url: board.url,
    who: 'shared',
    how: 'token',
    token: 'board-key',
    name: '团队看板',
    look: 'service',
    place: 'ticket',
  });
  beforeAll(async () => {
    board = await startMcpAppService({ token: 'board-key' });
  });
  afterAll(() => board?.close());

  it('登记不用勾工具：服务给的全都进来；没写清单的一律当会改东西，要角色授权', async () => {
    own = await ok<CustomPlugin>('owner', 'POST', '/own-plugins/mcp', body());
    expect(own.mcp!.tools).toEqual(['list_items', 'add_item', 'move_item']);
    expect(own.mcp!.declared).toBe(false);
    const m = await row('owner', own.id);
    expect(m.undeclared).toBe(true);
    // the service says list_items only reads; a draft does not take its word (06 §12.7 第 7 条)
    expect(m.permissions.map((p) => p.key)).toEqual(
      ['do_list_items', 'do_add_item', 'do_move_item'].map((k) => `ext:${own.id}:${k}`),
    );
    expect((await press('fe', own.id, 'list-items')).status).toBe(403);
    expect((await grant('fe', `ext:${own.id}:do_list_items`)).status).toBe(200);
    expect((await press('fe', own.id, 'list-items')).status).toBe(200);
    expect((await press('fe', own.id, 'add-item')).status).toBe(403);
  });

  it('服务新加的工具：刷新后等复核，旧版本照跑；同意并升级后给了角色才能用', async () => {
    board.grow();
    own = await ok<CustomPlugin>('owner', 'PUT', `/own-plugins/mcp/${own.id}`, {
      ...body(),
      rev: own.rev,
    });
    expect(own.mcp!.tools).toContain('count_items');
    // new capabilities need the review (06 §12.7 第 2 条): the version installed runs till then
    const m = await row('owner', own.id);
    expect(m.upgradable).toBe(true);
    expect(m.review!.map((x) => `${x.kind}:${x.name}`).sort()).toEqual([
      'capability:clear-items',
      'capability:count-items',
    ]);
    expect((await press('fe', own.id, 'count-items')).status).toBe(404);
    expect((await press('fe', own.id, 'list-items')).status).toBe(200);

    await ok('owner', 'POST', `/modules/${own.id}/upgrade`, { approve: true });
    const clear = `ext:${own.id}:do_clear_items`;
    expect((await row('owner', own.id)).review).toBeNull();
    expect((await press('fe', own.id, 'clear-items')).status).toBe(403);
    expect((await grant('fe', clear)).status).toBe(200);
    expect((await press('fe', own.id, 'clear-items')).status).toBe(200);
    expect(board.items).toEqual([]);
    expect((await press('qa', own.id, 'clear-items')).status).toBe(403);
  });
});
