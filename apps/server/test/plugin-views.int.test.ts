// What plugins show (docs/06 §12.2 views, §12.3 item 5; M2b-4). The test plugin hangs a view in every
// slot; a view behind a key shows only to who holds it; a view that does not answer in time fails
// alone while the others draw. A top-bar view reads every project its viewer sees, and only reads
// (M2s-4). 「插件设置」 keeps three levels, each changed only by who may, a secret
// only sealed; a plugin run gets them merged. A plugin's confirmation card in the bell is answered
// once, by someone who may run the action, and runs as them.
import type {
  NotificationList,
  PluginAppResource,
  PluginSettingsView,
  PluginViewList,
  RenderViewResult,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSandboxApp } from '../src/app-sandbox.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  changeStream,
  projects,
  roleBindings,
  roles,
  tickets,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { tr } from '../src/service/i18n.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import type { SourceSettings } from '../src/service/source-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space, servePlugins } from './fixtures.ts';

const ID = 'test-plugin';
const PLUGIN = path.resolve(import.meta.dirname, '../../../fixtures/plugins/test-plugin/index.ts');
const ext = (a: string) => `ext:${ID}:${a}`;

let t: TestDb;
let db: Db;
let A: Space;
let sources: SourceSettings;
let server: ReturnType<typeof buildApp>;
let ticketId = '';
const { settings } = testAccounts();
type Who = 'owner' | 'ops' | 'member';
const token = {} as Record<Who, string>;
const userId = {} as Record<Who, string>;
const plugins: PluginSettings = {
  hostUrl: '',
  timeoutMs: 1500,
  attempts: 2,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 2000,
  stepAttempts: 2,
};

let stopPlugins: (() => Promise<void>) | undefined;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  A = await seedSpace(db, 'view-a');
  sources = testSources();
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
  userId.owner = A.userId;
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const [member] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    const ops = await insertRow(tx, ctx, roles, {
      key: 'ops',
      name: '运维',
      permissions: ['core:tickets:view'],
    });
    for (const [who, roleId] of [
      ['ops', ops.id],
      ['member', member!.id],
    ] as const) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${who}@views.test`, displayName: who })
        .returning();
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, { userId: u!.id, roleId, scopeType: 'workspace' });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId,
        scopeType: 'project',
        scopeId: A.projectId,
      });
      token[who] = signAccessToken(settings, u!.id);
      userId[who] = u!.id;
    }
    ticketId = (await insertRow(tx, ctx, tickets, { projectId: A.projectId, title: 'x', seqNo: 7 }))
      .id;
  });
  await ok('owner', 'POST', `/modules/${ID}/install`, {
    host_scopes: ['tickets:read', 'tickets.requestConfirm'],
    // agreed to go to the plugin's service (06 §12.7 第 8 条)
    secrets: ['token', 'my_token'],
  });
  const ops = (
    (await ok('owner', 'GET', '/roles')).items as {
      id: string;
      key: string;
      rev: number;
      permissions: string[];
    }[]
  ).find((r) => r.key === 'ops')!;
  await ok('owner', 'PATCH', `/roles/${ops.id}`, {
    rev: ops.rev,
    permissions: [...ops.permissions, ext('records:view'), ext('records:write'), ext('deploy')],
  });
});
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
async function ok(who: Who, method: string, url: string, payload?: unknown) {
  const r = await call(who, method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const render = (who: Who, view: string, ticket = true) =>
  call(who, 'POST', `/modules/${ID}/views/${view}/render`, ticket ? { ticket_id: ticketId } : {});
const content = async (who: Who, view: string, ticket = true) => {
  const r = await render(who, view, ticket);
  if (r.status !== 200) throw new Error(`${view}: ${r.status} ${JSON.stringify(r.body)}`);
  return (r.body as RenderViewResult).content;
};
const settingsOf = async (who: Who, project = false) =>
  (await ok(
    who,
    'GET',
    `/modules/${ID}/settings${project ? `?project_id=${A.projectId}` : ''}`,
  )) as PluginSettingsView;
const save = (who: Who, body: object) => call(who, 'PUT', `/modules/${ID}/settings`, body);

describe('plugin views, settings and confirmation cards', () => {
  it('every slot shows its view; a view behind a key only to who holds it', async () => {
    const seen = async (who: Who) =>
      ((await ok(who, 'GET', '/views')) as PluginViewList).items.map(
        (v) => `${v.slot}/${v.view_id}`,
      );
    const all = await seen('ops');
    expect(all).toEqual([
      'dock.items/board',
      'dock.items/board2',
      'dock.items/board3',
      'dock.items/board4',
      'dock.items/board5',
      'ticket.tabs/status',
      'ticket.tabs/slow',
      'ticket.tabs/app',
      'ticket.tabs/app-bad',
      'ticket.sidebar.cards/summary',
      'ticket.timeline.cards/timeline',
      'ticket.actions/actions',
      'ticket.header.banner/banner',
      'topbar.widgets/usage',
      'topbar.widgets/usage2',
      'topbar.widgets/usage3',
    ]);
    expect(await seen('member')).toEqual(
      all.filter((x) => x !== 'ticket.tabs/status' && x !== 'ticket.tabs/app'),
    );
    const tab = ((await ok('ops', 'GET', '/views')) as PluginViewList).items[5]!;
    expect(tab).toMatchObject({ title: '测试状态', module_name: '测试插件', has_settings: true });

    expect(await content('ops', 'status')).toMatchObject({
      title: '测试状态',
      text: 'M-7 一切正常',
      fields: [
        { label: '环境', value: '测试' },
        { label: '密钥', value: '没配' },
      ],
    });
    expect((await render('member', 'status')).body).toMatchObject({
      code: 'auth.forbidden',
      data: { permission: ext('records:view') },
    });
    expect(await content('member', 'usage', false)).toEqual({ text: '测试 12', tone: 'info' });
    expect(await content('member', 'banner', false)).toBeNull();
    expect(await content('member', 'banner')).toMatchObject({ tone: 'warning' });
    expect((await call('member', 'POST', `/modules/${ID}/views/nope/render`, {})).status).toBe(404);
  });

  it('a top-bar view reads every project its viewer sees at once, and only reads (M2s-4)', async () => {
    // the member sees project A; the owner A and one more
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      const p2 = await insertRow(tx, ctx, projects, { name: 'P2', slug: 'view-p2' });
      await insertRow(tx, ctx, tickets, { projectId: p2.id, title: 'y', seqNo: 8 });
    });
    const queue = async (who: Who) => {
      const c = (await content(who, 'usage2', false))!;
      return [c.text, ...(c.fields ?? []).map((f) => `${f.label} ${f.value}`)];
    };
    // the member's one project: it reads it, and still can't ask anyone for anything
    expect(await queue('member')).toEqual(['队列 1', '项目 1', '确认 403 host.read_only']);
    // the owner's two, together
    expect(await queue('owner')).toEqual(['队列 2', '项目 2', '确认 403 host.read_only']);
    // inside a ticket it is about the ticket's project, and may ask
    const inTicket = (await content('owner', 'usage2'))!;
    expect(inTicket.fields).toEqual([
      { label: '项目', value: '1' },
      { label: '确认', value: '200 ' },
    ]);
  });

  it("a plugin's own interface: handed over behind its key, only an app, opened in the sandbox page", async () => {
    const list = (await ok('ops', 'GET', '/views')) as PluginViewList;
    expect(list.app_sandbox_url).toBe('http://{id}.apps.localhost:4140/');
    expect(list.items.find((v) => v.view_id === 'app')?.ui).toBe('ui://test-plugin/app');
    expect(list.items.find((v) => v.view_id === 'status')?.ui).toBeNull();
    // one relay origin for each plugin (M2t-3)
    const relay = list.items.find((v) => v.view_id === 'app')!.app_url!;
    expect(relay).toMatch(/^http:\/\/[0-9a-f]{24}\.apps\.localhost:4140\/$/);
    expect(list.items.find((v) => v.view_id === 'status')?.app_url).toBeNull();

    const app = (who: Who, view: string) =>
      call(who, 'GET', `/modules/${ID}/views/${view}/app?ticket_id=${ticketId}`);
    const got = await app('ops', 'app');
    expect(got.status).toBe(200);
    const res = got.body as PluginAppResource;
    expect(res).toMatchObject({ uri: 'ui://test-plugin/app', prefers_border: false });
    expect(res.html).toContain('test app');
    // sent compressed, once; asked again it is not sent, but the caller is still checked
    const again = (who: Who, headers: Record<string, string>) =>
      server.inject({
        method: 'GET',
        url: `/v1/workspaces/${A.workspaceId}/modules/${ID}/views/app/app?ticket_id=${ticketId}`,
        headers: { authorization: `Bearer ${token[who]}`, ...headers },
      });
    const plain = await again('ops', {});
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers).toMatchObject({
      'cache-control': 'private, no-cache',
      vary: 'accept-encoding',
    });
    for (const [accept, coding, open] of [
      ['gzip, deflate, br, zstd', 'br', zlib.brotliDecompressSync],
      ['br;q=0, gzip', 'gzip', zlib.gunzipSync],
    ] as const) {
      const r = await again('ops', { 'accept-encoding': accept });
      expect([r.headers['content-encoding'], r.headers.etag]).toEqual([coding, plain.headers.etag]);
      expect(JSON.parse(open(r.rawPayload).toString())).toEqual(res);
    }
    const held = { 'if-none-match': String(plain.headers.etag) };
    const same = await again('ops', held);
    expect([same.statusCode, same.body]).toEqual([304, '']);
    expect((await again('ops', { 'if-none-match': 'W/"older"' })).statusCode).toBe(200);
    expect((await again('member', held)).statusCode).toBe(403);
    // behind the view's key, as its card would be
    expect((await app('member', 'app')).body).toMatchObject({
      code: 'auth.forbidden',
      data: { permission: ext('records:view') },
    });
    // what is not an MCP App is not handed over; a view without an interface has none
    expect([(await app('ops', 'app-bad')).status, (await app('ops', 'app-bad')).body.code]).toEqual(
      [502, 'view.failed'],
    );
    expect((await app('ops', 'app-bad')).body.data).toMatchObject({
      error: tr('mcp.err.bad_view'),
    });
    expect((await app('ops', 'status')).body.code).toBe('view.no_app');

    // the sandbox page: only the workbench may frame it; nothing it holds may reach the network
    const box = buildSandboxApp({ hosts: ['http://127.0.0.1:4100'] });
    const page = await box.inject({ method: 'GET', url: '/' });
    const csp = String(page.headers['content-security-policy']);
    expect(csp).toContain('frame-ancestors http://127.0.0.1:4100');
    expect(csp).toContain("connect-src 'none'");
    expect(page.body).toContain(`data-hosts='["http://127.0.0.1:4100"]'`);
    expect((await box.inject({ method: 'GET', url: '/proxy.js' })).statusCode).toBe(200);
    await box.close();
    // with {id} in the address only the names it makes are answered (M2t-3)
    const named = buildSandboxApp({
      hosts: ['http://127.0.0.1:4100'],
      url: 'http://{id}.apps.localhost:4140/',
    });
    const at = (host: string) => named.inject({ method: 'GET', url: '/', headers: { host } });
    expect((await at(relay.slice(7, -1))).statusCode).toBe(200);
    expect((await at('evil.apps.localhost:4140')).statusCode).toBe(404);
    expect((await at('127.0.0.1:4140')).statusCode).toBe(404);
    await named.close();
  });

  it('a role edited: its holders are told, and their views follow at once', async () => {
    const seen = async () =>
      ((await ok('ops', 'GET', '/views')) as PluginViewList).items.map((v) => v.view_id);
    const told = () =>
      withWorkspaceTx(db, { userId: userId.ops, workspaceId: A.workspaceId }, async (tx) =>
        (
          await tx
            .select({ entityId: changeStream.entityId })
            .from(changeStream)
            .where(eq(changeStream.entity, 'member'))
        ).filter((c) => c.entityId === userId.ops),
      );
    const setKeys = async (change: (keys: string[]) => string[]) => {
      const role = (
        (await ok('owner', 'GET', '/roles')).items as {
          id: string;
          key: string;
          rev: number;
          permissions: string[];
        }[]
      ).find((r) => r.key === 'ops')!;
      await ok('owner', 'PATCH', `/roles/${role.id}`, {
        rev: role.rev,
        permissions: change(role.permissions),
      });
    };
    const before = (await told()).length;
    expect(await seen()).toContain('status');
    await setKeys((keys) => keys.filter((k) => k !== ext('records:view')));
    expect((await told()).length).toBe(before + 1);
    expect(await seen()).not.toContain('status');
    await setKeys((keys) => [...keys, ext('records:view')]);
    expect((await told()).length).toBe(before + 2);
    expect(await seen()).toContain('status');
  });

  it('its service stopped: said in words people read; back again, the same view opens', async () => {
    const open = () => call('ops', 'GET', `/modules/${ID}/views/app/app?ticket_id=${ticketId}`);
    await stopPlugins!();
    for (const r of [await open(), await render('ops', 'summary')]) {
      expect([r.status, r.body.code]).toEqual([502, 'view.failed']);
      expect(r.body.data).toMatchObject({ error: tr('mcp.err.unreachable') });
      expect(r.body.message).toBe(tr('error.view.failed', { error: tr('mcp.err.unreachable') }));
    }
    stopPlugins = await servePlugins(db, sources, [PLUGIN]);
    expect((await open()).status).toBe(200);
    expect(await content('ops', 'summary')).toMatchObject({ title: '测试状态' });
  });

  it('a view that does not answer fails alone, in time', async () => {
    const started = Date.now();
    const [slow, other] = await Promise.all([
      render('member', 'slow'),
      content('member', 'summary'),
    ]);
    expect([slow.status, slow.body.code]).toEqual([504, 'view.timeout']);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(other).toMatchObject({ title: '测试状态' });
  });

  it('settings: three levels, each changed by who may; a secret is only sealed', async () => {
    const view = await settingsOf('owner', true);
    expect(view.fields.map((f) => [f.key, f.scope, f.secret])).toEqual([
      ['endpoint', 'workspace', false],
      ['token', 'workspace', true],
      ['env', 'project', false],
      ['label', 'user', false],
      ['my_token', 'user', true],
      ['notify', 'user', false],
    ]);
    expect(view.fields[2]!.enum).toEqual(['测试', '正式']);
    expect([view.workspace.editable, view.project!.editable, view.user.editable]).toEqual([
      true,
      true,
      true,
    ]);
    const m = await settingsOf('member', true);
    expect([m.workspace.editable, m.project!.editable, m.user.editable]).toEqual([
      false,
      false,
      true,
    ]);
    expect(
      (await save('member', { scope: 'workspace', values: { endpoint: 'https://x' } })).body.code,
    ).toBe('auth.forbidden');

    const SECRET = 'secret-value-1234';
    const ws = (await save('owner', {
      scope: 'workspace',
      values: { endpoint: 'https://svc.test', token: SECRET },
    })) as { status: number; body: PluginSettingsView };
    expect(ws.status).toBe(200);
    expect(ws.body.workspace).toMatchObject({
      values: { endpoint: 'https://svc.test' },
      secrets: { token: '1234' },
    });
    const su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    const stored = (
      await su.query(`select config_json, secret_ids from module_configs where scope = 'workspace'`)
    ).rows[0];
    expect(JSON.stringify(stored.config_json)).not.toContain(SECRET);
    expect(stored.config_json.token.$secret).toBe(stored.secret_ids[0]);
    const sealed = (
      await su.query(`select ciphertext, credential_class from secret_items where id = $1`, [
        stored.secret_ids[0],
      ])
    ).rows[0];
    expect(sealed.credential_class).toBe('workspace_secret');
    expect(sealed.ciphertext).not.toContain(SECRET);

    expect(
      (await save('owner', { scope: 'project', project_id: A.projectId, values: { env: '正式' } }))
        .status,
    ).toBe(200);
    expect(
      (await save('owner', { scope: 'project', project_id: A.projectId, values: { env: '别的' } }))
        .body.code,
    ).toBe('plugin_settings.invalid');
    expect(
      (await save('member', { scope: 'user', values: { label: '小明', notify: true } })).status,
    ).toBe(200);
    expect((await save('member', { scope: 'user', values: { nope: 1 } })).body.code).toBe(
      'plugin_settings.unknown_field',
    );
    // 设置 → 我的账号: a person's own secret is a personal credential of theirs
    const mine = await save('member', { scope: 'user', values: { my_token: 'personal-5678' } });
    expect((mine.body as PluginSettingsView).user.secrets).toEqual({ my_token: '5678' });
    expect(
      (
        await su.query(
          `select credential_class, owner_user_id from secret_items where hint = '5678'`,
        )
      ).rows,
    ).toEqual([{ credential_class: 'personal_exec', owner_user_id: userId.member }]);
    // another person's level is not theirs
    expect((await settingsOf('ops')).user).toMatchObject({ values: {}, secrets: {} });

    // a run gets them merged: the workspace's, the project's, the person's; the secret opened
    expect(await content('member', 'summary')).toMatchObject({
      title: '小明状态',
      fields: [
        { label: '环境', value: '正式' },
        { label: '密钥', value: '已配' },
      ],
    });
    // '' keeps a secret, null takes it away (destroyed)
    await save('owner', { scope: 'workspace', values: { token: '' } });
    expect((await settingsOf('owner')).workspace.secrets).toEqual({ token: '1234' });
    await save('owner', { scope: 'workspace', values: { token: null } });
    expect((await settingsOf('owner')).workspace.secrets).toEqual({});
    expect(
      (await su.query(`select ciphertext from secret_items where id = $1`, [stored.secret_ids[0]]))
        .rows[0].ciphertext,
    ).toBeNull();
    // emptied, the level goes to the recycle bin
    await save('member', { scope: 'user', values: { label: null, notify: null, my_token: null } });
    expect(
      (
        await su.query(
          `select count(*)::int as n from module_configs where scope = 'user' and deleted_at is not null`,
        )
      ).rows[0].n,
    ).toBe(1);
    await su.end();
  });

  it('a confirmation card is answered once, run as who confirms it', async () => {
    const asked = await call('ops', 'POST', `/modules/${ID}/tools/ask/call`, {
      ticket_id: ticketId,
      arguments: { user_ids: [userId.ops, userId.member] },
    });
    expect(asked.status).toBe(200);
    const card = async (who: Who) => {
      const list = (await ok(who, 'GET', '/notifications')) as NotificationList;
      return list.items.find((n) => n.confirm)!;
    };
    const m = await card('member');
    expect(m).toMatchObject({
      title: '测试插件想部署到正式环境',
      actionable: true,
      confirm: { state: 'pending', confirm_label: '确认部署', decided_by: null },
    });
    const decide = (who: Who, approve: boolean) =>
      call(who, 'POST', `/confirmations/${m.confirm!.id}/decide`, { approve });
    // the member may not deploy: refused, and the card waits again
    expect((await decide('member', true)).body).toMatchObject({
      code: 'auth.forbidden',
      data: { permission: ext('deploy') },
    });
    expect((await card('member')).confirm!.state).toBe('pending');
    const done = await decide('ops', true);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      state: 'approved',
      result: { content: [{ type: 'text', text: '已执行 prod' }] },
    });
    expect(await card('member')).toMatchObject({
      actionable: false,
      confirm: { state: 'approved', decided_by: 'ops' },
    });
    expect((await decide('member', false)).body).toMatchObject({
      code: 'confirm.already_decided',
      data: { by: 'ops' },
    });
    expect(
      (await call('owner', 'POST', `/confirmations/${m.confirm!.id}/decide`, { approve: false }))
        .status,
    ).toBe(404);
  });

  it('点了同意、插件没回话：停在「不确定」，谁再点同意都不会再调；看过说再做一次才调', async () => {
    const asked = await call('ops', 'POST', `/modules/${ID}/tools/ask/call`, {
      ticket_id: ticketId,
      arguments: { user_ids: [userId.ops, userId.owner], args: { hang: true } },
    });
    expect(asked.status).toBe(200);
    const card = async (who: Who, id?: string) =>
      ((await ok(who, 'GET', '/notifications')) as NotificationList).items.find((n) =>
        id ? n.confirm?.id === id : n.confirm?.state === 'pending',
      )!;
    const { id } = (await card('ops')).confirm!;
    const decide = (who: Who, body: object) =>
      call(who, 'POST', `/confirmations/${id}/decide`, body);
    const su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    const calls = async () =>
      (
        await su.query(
          `select count(*)::int n from work_items where kind = 'plugin_call'
            and payload->'arguments'->>'hang' = 'true'`,
        )
      ).rows[0].n as number;

    const first = await decide('ops', { approve: true });
    for (const who of ['ops', 'owner'] as const) await decide(who, { approve: true });
    expect(await calls()).toBe(1);
    expect(first).toMatchObject({ status: 200, body: { state: 'unsure', result: null } });
    for (const approve of [true, false])
      expect((await decide('owner', { approve })).body).toMatchObject({
        code: 'confirm.unsure',
        data: { by: 'ops' },
      });
    // still theirs to settle, for the one who pressed it too
    for (const who of ['ops', 'owner'] as const)
      expect(await card(who, id)).toMatchObject({
        actionable: true,
        read_at: null,
        confirm: { state: 'unsure', decided_by: 'ops' },
      });

    expect((await decide('ops', { approve: true, looked: 'again' })).body.state).toBe('unsure');
    expect(await calls()).toBe(2);
    expect((await decide('ops', { approve: true, looked: 'done' })).body.state).toBe('approved');
    expect(await calls()).toBe(2);
    expect((await decide('owner', { approve: true, looked: 'again' })).body.code).toBe(
      'confirm.already_decided',
    );
    await su.end();
  }, 20_000);

  it('a disabled plugin shows nothing and draws nothing', async () => {
    await ok('owner', 'PUT', `/modules/${ID}/state`, { state: 'disabled' });
    expect(((await ok('ops', 'GET', '/views')) as PluginViewList).items).toEqual([]);
    expect((await render('ops', 'summary')).body.code).toBe('module.disabled');
    expect((await save('owner', { scope: 'workspace', values: { endpoint: 'x' } })).body.code).toBe(
      'module.disabled',
    );
  });
});
