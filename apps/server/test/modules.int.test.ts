// The plugin lifecycle (docs/06 §12.2, M2b-1): the test plugin in fixtures/plugins goes install →
// disable → enable → upgrade → uninstall → reinstall, and after every step the gates say what the
// server then does. New keys are in no role; disabled refuses writes and keeps history readable; a
// reinstall brings back deny rules and nothing else; connectors already in use count as installed.
import type { ActionGate, CodeSourceConnector, ModuleRow } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  moduleConfigs,
  roleBindings,
  roles,
  tickets,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { findUnmatchedProbes, insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { installOfficials } from '../src/service/module-service.ts';
import type { SourceSettings } from '../src/service/source-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space, offerManifests } from './fixtures.ts';

const PLUGIN_DIR = path.resolve(import.meta.dirname, '../../../fixtures/plugins/test-plugin');
const ID = 'test-plugin';
const VIEW = `ext:${ID}:records:view`;
const WRITE = `ext:${ID}:records:write`;
const DEPLOY = `ext:${ID}:deploy`;
const AUDIT = `ext:${ID}:audit:run`;

/** a connector plugin the workspace may already use (its `verify` needs no network) */
const connector = {
  manifest: {
    id: 'connector-demo',
    name: 'Demo',
    category: 'code_source',
    configSchema: {},
    authSchema: {},
  },
  verify: () => Promise.resolve({ ok: true, latency_ms: 1, scopes: [] }),
} as unknown as CodeSourceConnector;

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let B: Space;
let sources: SourceSettings;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
type Who = 'owner' | 'admin' | 'member' | 'denied' | 'lead' | 'custom';
const token = {} as Record<Who, string>;
const userId = {} as Record<Who, string>;
let customRole = '';
let ticketId = '';

// only the lifecycle is tried here: the manifest on offer is enough, none of its code runs
const offer = (file: 'index.ts' | 'next.ts') =>
  offerManifests(sources, [path.join(PLUGIN_DIR, file)]);

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'mod-a');
  B = await seedSpace(db, 'mod-b');
  sources = testSources(new Map([['connector-demo', connector]]));
  await offer('index.ts');
  server = buildApp({ db, runner: { leaseSeconds: 30, pollMs: 100 }, accounts: settings, sources });
  token.owner = signAccessToken(settings, A.userId);
  userId.owner = A.userId;
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const roleId = async (key: string) =>
      (await tx.select().from(roles).where(eq(roles.key, key)))[0]!.id;
    const custom = await insertRow(tx, ctx, roles, {
      key: 'ops',
      name: '运维',
      permissions: ['core:tickets:view'],
    });
    customRole = custom.id;
    const who: [Who, string][] = [
      ['admin', await roleId('ws_admin')],
      ['member', await roleId('member')],
      ['denied', await roleId('member')],
      ['lead', await roleId('proj_lead')],
      ['custom', customRole],
    ];
    for (const [name, rid] of who) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}@modules.test`, displayName: name })
        .returning();
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: rid,
        scopeType: 'workspace',
      });
      if (name !== 'custom' && name !== 'admin')
        await insertRow(tx, ctx, roleBindings, {
          userId: u!.id,
          roleId: rid,
          scopeType: 'project',
          scopeId: A.projectId,
        });
      token[name] = signAccessToken(settings, u!.id);
      userId[name] = u!.id;
    }
    const ticket = await insertRow(tx, ctx, tickets, {
      projectId: A.projectId,
      title: 'x',
      seqNo: 1,
    });
    ticketId = ticket.id;
  });
});
afterAll(async () => {
  await su?.end();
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
/** the call must succeed */
async function ok(who: Who, method: string, url: string, payload?: unknown) {
  const r = await call(who, method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function module(who: Who, id = ID) {
  const items = (await ok(who, 'GET', '/modules')).items as ModuleRow[];
  return items.find((m) => m.id === id)!;
}
/** key → ok, or why not */
async function gates(who: Who) {
  const out: Record<string, string> = {};
  for (const p of (await module(who)).permissions) {
    const g: ActionGate = p.gate;
    expect(g.allowed).toBe(g.reason_code === null);
    out[p.key] = g.reason_code ?? 'ok';
  }
  return out;
}
const all = (reason: string) => Array<string>(3).fill(reason);
const write = (who: Who, action = 'records:write', ticket?: string) =>
  call(who, 'POST', `/modules/${ID}/records`, {
    action,
    entity_type: 'note',
    data: { by: who },
    ...(ticket ? { ticket_id: ticket } : {}),
  });
const read = (who: Who, q = '') => call(who, 'GET', `/modules/${ID}/records${q}`);
type Role = { id: string; key: string; permissions: string[]; rev: number };
async function role(key: string) {
  const items = (await ok('owner', 'GET', '/roles')).items as Role[];
  return items.find((r) => r.key === key)!;
}
async function grant(who: Who, key: string, keys: string[]) {
  const r = await role(key);
  return call(who, 'PATCH', `/roles/${r.id}`, {
    rev: r.rev,
    permissions: [...new Set([...r.permissions, ...keys])],
  });
}
/** the host scopes it asks for → approved */
const scopes = async () =>
  Object.fromEntries((await module('owner')).host_scopes.map((x) => [x.scope, x.approved]));
const approveScopes = (who: Who, host_scopes: string[]) =>
  call(who, 'POST', `/modules/${ID}/permissions/approve`, { host_scopes });
const approve = (who: Who, keys: string[]) =>
  call(who, 'POST', `/modules/${ID}/permissions/approve`, { keys });

describe('the plugin lifecycle (06 §12.2)', () => {
  /** the plugin's own switches in 设置 → 通知 */
  const notices = async () =>
    (
      (await ok('member', 'GET', '/notify-settings')).kinds as { key: string; source: string }[]
    ).filter((k) => k.source === 'plugin');

  it('not installed: nothing shows, nothing is grantable, only plugin managers install', async () => {
    const m = await module('owner');
    expect(m).toMatchObject({ state: 'not_installed', installed_version: null, projected: false });
    expect(m.permissions.every((p) => !p.gate.visible)).toBe(true);
    expect(Object.values(await gates('owner'))).toEqual(all('PLUGIN_NOT_INSTALLED'));
    const refused = await write('owner');
    expect([refused.status, refused.body.code]).toEqual([403, 'module.not_installed']);
    expect((await read('owner')).status).toBe(403);
    expect((await grant('owner', 'ops', [WRITE])).body.code).toBe('role.permission_unknown');
    expect((await call('member', 'POST', `/modules/${ID}/install`)).status).toBe(403);
    expect((await module('member')).manage.allowed).toBe(false);
    expect((await call('owner', 'POST', '/modules/nope/install')).status).toBe(404);
    const over = await call('owner', 'POST', `/modules/${ID}/install`, {
      host_scopes: ['notify.send'],
    });
    expect([over.status, over.body.code]).toEqual([400, 'module.scope_not_declared']);
  });

  it('enabled: no role is given its keys; who manages plugins grants them', async () => {
    expect(await ok('admin', 'POST', `/modules/${ID}/install`)).toMatchObject({
      state: 'enabled',
      installed_version: '1.0.0',
    });
    expect((await call('admin', 'POST', `/modules/${ID}/install`)).body.code).toBe(
      'module.already_installed',
    );
    // what it may reach is approved by name: nothing comes with the install itself
    expect(await scopes()).toEqual({
      'tickets:read': false,
      'storage.get': false,
      'tickets.requestConfirm': false,
    });
    expect((await approveScopes('member', ['tickets:read'])).status).toBe(403);
    expect((await approveScopes('owner', ['notify.send'])).body.code).toBe(
      'module.scope_not_declared',
    );
    expect((await approveScopes('admin', ['tickets:read', 'storage.get'])).status).toBe(200);
    expect(await scopes()).toEqual({
      'tickets:read': true,
      'storage.get': true,
      'tickets.requestConfirm': false,
    });
    for (const who of ['owner', 'admin', 'member', 'lead', 'custom'] as const)
      expect(Object.values(await gates(who))).toEqual(all('RBAC_DENIED'));
    expect((await write('owner')).body.code).toBe('auth.forbidden');
    for (const r of (await ok('owner', 'GET', '/roles')).items as Role[])
      expect(r.permissions.filter((k) => k.startsWith('ext:'))).toEqual([]);

    expect(await notices()).toMatchObject([
      { name: '部署结果', locked: false, desktop: true, mobile: false },
    ]);

    // the project lead manages neither roles nor plugins
    expect((await grant('lead', 'ops', [VIEW])).status).toBe(403);
    // a built-in role takes plugin keys on top; its core keys stay fixed
    expect((await grant('admin', 'member', [VIEW, WRITE])).status).toBe(200);
    expect((await grant('owner', 'member', ['core:members:manage'])).body.code).toBe(
      'role.builtin_fixed',
    );
    expect((await grant('owner', 'ops', [VIEW, WRITE, DEPLOY])).status).toBe(200);
    expect((await grant('owner', 'ops', [`ext:${ID}:none`])).body.code).toBe(
      'role.permission_unknown',
    );
    expect(await gates('member')).toEqual({ [VIEW]: 'ok', [WRITE]: 'ok', [DEPLOY]: 'RBAC_DENIED' });
    expect(await gates('custom')).toEqual({ [VIEW]: 'ok', [WRITE]: 'ok', [DEPLOY]: 'ok' });
    // the owner, who does not hold the plugin keys, may still hand out a role that carries them
    const memberRole = await role('member');
    await ok('owner', 'PUT', `/members/${userId.lead}/roles`, { role_ids: [memberRole.id] });

    // a deny on one person wins over the role (Deny-Overrides)
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx, ctx) =>
      insertRow(tx, ctx, roleBindings, {
        userId: userId.denied,
        permissionKey: WRITE,
        scopeType: 'workspace',
        effect: 'deny',
      }),
    );
    expect(await gates('denied')).toMatchObject({ [VIEW]: 'ok', [WRITE]: 'RBAC_DENIED' });
    expect((await write('denied')).status).toBe(403);

    expect((await write('member')).status).toBe(201);
    expect((await write('member', 'records:write', ticketId)).status).toBe(201);
    expect((await write('member', 'records:view')).body.code).toBe('module.action_read_only');
    // records about a ticket stay with its project
    expect((await write('custom', 'records:write', ticketId)).status).toBe(404);
    expect((await read('custom', `?ticket_id=${ticketId}`)).status).toBe(404);
    const listed = (await read('member')).body.items as { ticket_id: string | null }[];
    expect(listed.map((r) => r.ticket_id)).toEqual([null]);
    expect((await read('owner')).status).toBe(403);
  });

  it('disabled: writes are refused at layer 0, history stays readable, keys are locked', async () => {
    await ok('owner', 'PUT', `/modules/${ID}/state`, { state: 'disabled' });
    expect(await gates('member')).toEqual({
      [VIEW]: 'ok',
      [WRITE]: 'PLUGIN_DISABLED',
      [DEPLOY]: 'PLUGIN_DISABLED',
    });
    expect(await notices()).toEqual([]);
    const refused = await write('custom');
    expect([refused.status, refused.body.code]).toEqual([403, 'module.disabled']);
    const history = await read('member', `?ticket_id=${ticketId}`);
    expect([history.status, (history.body.items as unknown[]).length]).toEqual([200, 1]);
    expect((await read('owner')).status).toBe(403);
    expect((await grant('owner', 'proj_lead', [VIEW])).body.code).toBe('module.disabled');
    const ops = await role('ops');
    const less = await call('owner', 'PATCH', `/roles/${ops.id}`, {
      rev: ops.rev,
      permissions: ['core:tickets:view'],
    });
    expect(less.body.code).toBe('module.disabled');

    // the grants were kept, so enabling puts everyone back where they were
    await ok('owner', 'PUT', `/modules/${ID}/state`, { state: 'enabled' });
    expect(await gates('custom')).toEqual({ [VIEW]: 'ok', [WRITE]: 'ok', [DEPLOY]: 'ok' });
    expect(await gates('denied')).toMatchObject({ [WRITE]: 'RBAC_DENIED' });
    expect((await write('custom')).status).toBe(201);
  });

  it('upgraded: added and raised keys wait for a review, dropped keys lose their grants', async () => {
    await offer('next.ts');
    expect(await module('owner')).toMatchObject({ installed_version: '1.0.0', upgradable: true });
    await ok('owner', 'POST', `/modules/${ID}/upgrade`);
    const m = await module('owner');
    expect([m.installed_version, m.upgradable]).toEqual(['1.1.0', false]);
    expect(Object.fromEntries(m.permissions.map((p) => [p.key, p.pending]))).toEqual({
      [VIEW]: false,
      [WRITE]: true,
      [AUDIT]: true,
    });
    // a new scope waits for its review, a dropped one is taken back
    expect(await scopes()).toEqual({ 'tickets:read': true, 'notify.send': false });
    // held, but closed until the raised risk is reviewed
    expect(await gates('custom')).toEqual({
      [VIEW]: 'ok',
      [WRITE]: 'RBAC_DENIED',
      [AUDIT]: 'RBAC_DENIED',
    });
    expect((await write('custom')).status).toBe(403);
    expect((await grant('owner', 'ops', [AUDIT])).body.code).toBe('module.review_pending');
    expect((await role('ops')).permissions).not.toContain(DEPLOY);

    expect((await approve('member', [WRITE])).status).toBe(403);
    expect((await approve('owner', [VIEW])).body.code).toBe('module.key_not_pending');
    expect((await approve('owner', [WRITE, AUDIT])).status).toBe(200);
    expect(await gates('custom')).toEqual({ [VIEW]: 'ok', [WRITE]: 'ok', [AUDIT]: 'RBAC_DENIED' });
    expect((await grant('owner', 'ops', [AUDIT])).status).toBe(200);
    expect((await gates('custom'))[AUDIT]).toBe('ok');

    // back to the earlier manifest: the key it dropped is new again, and held by nobody
    await offer('index.ts');
    await ok('owner', 'POST', `/modules/${ID}/upgrade`);
    const back = await module('owner');
    expect(back.permissions.find((p) => p.key === DEPLOY)?.pending).toBe(true);
    expect(await scopes()).toEqual({
      'tickets:read': true,
      'storage.get': false,
      'tickets.requestConfirm': false,
    });
    expect((await role('ops')).permissions).not.toContain(AUDIT);
    expect((await approve('owner', [DEPLOY])).status).toBe(200);
    expect((await gates('custom'))[DEPLOY]).toBe('RBAC_DENIED');
  });

  it('uninstalled, then reinstalled: deny rules come back, allowed keys do not', async () => {
    // someone is also denied through a whole role
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx, ctx) =>
      insertRow(tx, ctx, roleBindings, {
        userId: userId.lead,
        roleId: customRole,
        scopeType: 'workspace',
        effect: 'deny',
      }),
    );
    const rev = (await module('owner')).rev!;
    expect((await call('owner', 'DELETE', `/modules/${ID}?rev=${rev - 1}`)).status).toBe(409);
    await ok('owner', 'DELETE', `/modules/${ID}?rev=${rev}`);
    const gone = await module('owner');
    expect(gone.state).toBe('uninstalled');
    const days = (new Date(gone.snapshot_expires_at!).getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(30);
    expect(Object.values(await gates('custom'))).toEqual(all('PLUGIN_NOT_INSTALLED'));
    expect(await notices()).toEqual([]);
    expect((await write('custom')).body.code).toBe('module.not_installed');
    expect((await read('custom')).body.code).toBe('module.not_installed');
    expect((await role('ops')).permissions).toEqual(['core:tickets:view']);

    await ok('owner', 'POST', `/modules/${ID}/install`);
    expect(await scopes()).toEqual({
      'tickets:read': false,
      'storage.get': false,
      'tickets.requestConfirm': false,
    });
    for (const who of ['custom', 'member', 'denied'] as const)
      expect(Object.values(await gates(who))).toEqual(all('RBAC_DENIED'));
    // what was written before is there again for whoever is given the key
    expect((await grant('owner', 'member', [VIEW, WRITE])).status).toBe(200);
    expect(await gates('member')).toMatchObject({ [VIEW]: 'ok', [WRITE]: 'ok' });
    expect(((await read('member')).body.items as unknown[]).length).toBe(2);
    // both deny rules hold again without anyone setting them
    expect(await gates('denied')).toMatchObject({ [VIEW]: 'ok', [WRITE]: 'RBAC_DENIED' });
    expect(await gates('lead')).toMatchObject({ [VIEW]: 'RBAC_DENIED', [WRITE]: 'RBAC_DENIED' });
    expect((await write('denied')).status).toBe(403);

    // past the retention the snapshot no longer counts: a fresh install
    await ok('owner', 'DELETE', `/modules/${ID}`);
    await su.query(
      `update workspace_modules set uninstalled_at = now() - interval '31 days' where workspace_id = $1`,
      [A.workspaceId],
    );
    expect(await module('owner')).toMatchObject({
      state: 'not_installed',
      snapshot_expires_at: null,
    });
    await ok('owner', 'POST', `/modules/${ID}/install`);
    expect((await grant('owner', 'member', [WRITE])).status).toBe(200);
    expect((await gates('denied'))[WRITE]).toBe('ok');
  });

  it('a plugin no longer loaded acts as disabled; changes are in events(security_audit)', async () => {
    sources.modules = new Map();
    expect((await module('member')).state).toBe('disabled');
    expect((await write('member')).body.code).toBe('module.disabled');
    await offer('index.ts');
    expect((await gates('member'))[WRITE]).toBe('ok');

    const { rows } = await su.query<{
      id: string;
      entity_type: string;
      after_snapshot: Record<string, unknown>;
    }>(
      `select id, entity_type, after_snapshot from events
       where workspace_id = $1 and event_category = 'security_audit' order by seq`,
      [A.workspaceId],
    );
    const changes = rows.filter((r) => r.entity_type === 'workspace_modules');
    expect(changes.map((r) => r.after_snapshot.change)).toEqual([
      'install',
      'approve',
      'disable',
      'enable',
      'upgrade',
      'approve',
      'upgrade',
      'approve',
      'uninstall',
      'reinstall',
      'uninstall',
      'install',
    ]);
    expect(changes[0]!.after_snapshot.manifest_sha256).toMatch(/^[0-9a-f]{64}$/);
    // the grants made above, one event each
    expect(rows.filter((r) => r.entity_type === 'roles').length).toBe(5);
    // not in the members' operation log
    const log = (await ok('owner', 'GET', '/operation-logs')).items as { id: string }[];
    expect(rows.some((r) => log.some((i) => i.id === r.id))).toBe(false);
    expect(await findUnmatchedProbes(db.orm as never)).toEqual([]);
  });
});

describe('connector plugins (06 §12.2 projection)', () => {
  it('connected ones count as installed without a row; switched off, none can be connected', async () => {
    const id = 'connector-demo';
    const connect = () =>
      call('owner', 'POST', '/connectors', {
        plugin_id: id,
        name: 'Demo',
        config: {},
        credential: { token: 'x' },
      });
    expect((await module('owner', id)).state).toBe('not_installed');
    const c = await connect();
    expect(c.status).toBe(201);
    expect(await module('owner', id)).toMatchObject({ state: 'enabled', projected: true });
    const stored = await su.query(`select 1 from workspace_modules where module_id = $1`, [id]);
    expect(stored.rowCount).toBe(0);
    for (const r of [
      await call('owner', 'PUT', `/modules/${id}/state`, { state: 'disabled' }),
      await call('owner', 'DELETE', `/modules/${id}`),
    ])
      expect([r.status, r.body.code]).toEqual([409, 'module.in_use']);
    const del = await ok('owner', 'DELETE', `/connectors/${String(c.body.id)}`);
    expect((await module('owner', id)).state).toBe('not_installed');

    await ok('owner', 'POST', `/modules/${id}/install`);
    await ok('owner', 'PUT', `/modules/${id}/state`, { state: 'disabled' });
    const refused = await connect();
    expect([refused.status, refused.body.code]).toEqual([403, 'module.disabled']);
    // nor brought back from the recycle list
    const entry = `/operation-logs/${String(del.event_id)}`;
    const preview = await ok('owner', 'GET', `${entry}/restore-preview`);
    const restored = await server.inject({
      method: 'POST',
      url: `/v1/workspaces/${A.workspaceId}${entry}/restore`,
      payload: { state_digest: preview.state_digest },
      headers: { authorization: `Bearer ${token.owner}`, 'idempotency-key': 'k1' },
    });
    expect([restored.statusCode, restored.json<{ code: string }>().code]).toEqual([
      403,
      'module.disabled',
    ]);
    await ok('owner', 'PUT', `/modules/${id}/state`, { state: 'enabled' });
    expect((await connect()).status).toBe(201);
  });
});

describe('isolation', () => {
  it('another workspace has its own state; settings rows follow their level', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/v1/workspaces/${B.workspaceId}/modules`,
      headers: { authorization: `Bearer ${signAccessToken(settings, B.userId)}` },
    });
    const row = res.json<{ items: ModuleRow[] }>().items.find((m) => m.id === ID)!;
    expect(row.state).toBe('not_installed');

    const ctxOf = (who: Who) => ({ userId: userId[who], workspaceId: A.workspaceId });
    await withWorkspaceTx(db, ctxOf('member'), async (tx, ctx) => {
      for (const v of [
        { scope: 'workspace', scopeId: null },
        { scope: 'project', scopeId: A.projectId },
        { scope: 'user', scopeId: userId.member },
      ])
        await insertRow(tx, ctx, moduleConfigs, { moduleId: ID, ...v });
    });
    const levels = async (who: Who) => {
      const rows = await withWorkspaceTx(db, ctxOf(who), (tx) => tx.select().from(moduleConfigs));
      return rows.map((r) => r.scope).sort();
    };
    expect(await levels('member')).toEqual(['project', 'user', 'workspace']);
    expect(await levels('denied')).toEqual(['project', 'workspace']);
    expect(await levels('custom')).toEqual(['workspace']);
    await expect(
      withWorkspaceTx(db, ctxOf('custom'), (tx, ctx) =>
        insertRow(tx, ctx, moduleConfigs, { moduleId: ID, scope: 'user', scopeId: userId.member }),
      ),
    ).rejects.toThrow();
  });
});

describe('official integrations (06 §12.5, M2u-3b)', () => {
  const asB = async (method: string, url: string) => {
    const res = await server.inject({
      method: method as 'GET',
      url: `/v1/workspaces/${B.workspaceId}${url}`,
      headers: { authorization: `Bearer ${signAccessToken(settings, B.userId)}` },
    });
    return res.json<Record<string, unknown>>();
  };
  const rowB = async () =>
    ((await asB('GET', '/modules')).items as ModuleRow[]).find((m) => m.id === ID)!;
  const install = () =>
    withWorkspaceTx(db, { userId: B.userId, workspaceId: B.workspaceId }, (tx, ctx) =>
      installOfficials(tx, ctx, sources),
    );

  it('installed once in a workspace that never had it: scopes approved, no role given its keys', async () => {
    const manifest = sources.modules!.get(ID)!;
    sources.integrations = {
      target: { url: 'http://127.0.0.1:9/mcp', token: 't' },
      timeoutMs: 1000,
      modules: new Map([[ID, { manifest, tools: new Map(), view: null, event: null }]]),
    };
    try {
      expect(await install()).toEqual([ID]);
      const row = await rowB();
      expect(row).toMatchObject({ state: 'enabled', official: true });
      expect(row.host_scopes.every((x) => x.approved)).toBe(true);
      const held = ((await asB('GET', '/roles')).items as Role[]).flatMap((r) => r.permissions);
      expect(held.filter((k) => k.startsWith(`ext:${ID}:`))).toEqual([]);
      // a workspace that has it, or had it, is left alone: an uninstall stays
      expect(await install()).toEqual([]);
      await asB('DELETE', `/modules/${ID}?rev=${row.rev}`);
      expect(await install()).toEqual([]);
      expect((await rowB()).state).toBe('uninstalled');
      // workspace A installed it by hand long ago: also left alone
      await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) =>
        expect(await installOfficials(tx, ctx, sources)).toEqual([]),
      );
    } finally {
      delete sources.integrations;
    }
  });
});
