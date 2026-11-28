// Built-in roles follow the code (docs/06 §2.3; 02 「内置角色权限现算」). A workspace created before a
// core key was added still stores the old copy of its built-in roles; the key must reach them anyway,
// a key the code no longer grants must stop counting, plugin keys granted on top must stay, and custom
// roles must grant exactly what they store.
import { BUILTIN_ROLES } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import pg from 'pg';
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
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
type Who = 'admin' | 'member' | 'custom';
const token: Record<Who, string> = { admin: '', member: '', custom: '' };
const userId: Record<Who, string> = { admin: '', member: '', custom: '' };

const builtin = (key: string) => BUILTIN_ROLES.find((r) => r.key === key)!.permissions;
const NEW_KEYS = ['core:connectors:manage', 'core:projects:view_all'];
const PLUGIN_KEY = 'ext:plugin-demo:run';
/** a custom role cloned from the admin role before NEW_KEYS existed */
const CUSTOM = builtin('ws_admin').filter((k) => !NEW_KEYS.includes(k));

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'roles-a');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const custom = await insertRow(tx, ctx, roles, { key: 'ops', permissions: CUSTOM });
    const roleId = async (key: string) =>
      (await tx.select().from(roles).where(eq(roles.key, key)))[0]!.id;
    const who = {
      admin: await roleId('ws_admin'),
      member: await roleId('member'),
      custom: custom.id,
    };
    for (const [name, rid] of Object.entries(who)) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}@roles.test`, displayName: name })
        .returning();
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: rid,
        scopeType: 'workspace',
      });
      token[name as Who] = signAccessToken(settings, u!.id);
      userId[name as Who] = u!.id;
    }
  });
  // what an older workspace stores: built-in roles copied before NEW_KEYS existed, a plugin key
  // granted on top of the admin role, and a core key the member role no longer has in the code
  await su.query(`update roles set permissions = $1 where workspace_id = $2 and key = 'ws_admin'`, [
    [...CUSTOM, PLUGIN_KEY],
    A.workspaceId,
  ]);
  await su.query(`update roles set permissions = $1 where workspace_id = $2 and key = 'member'`, [
    ['core:workspace:manage', ...builtin('member')],
    A.workspaceId,
  ]);
});
afterAll(async () => {
  await su?.end();
  await server?.close();
  await db?.close();
  await t?.drop();
});

async function call(method: string, url: string, tok: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: { authorization: `Bearer ${tok}` },
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;
const permissionsOf = async (tok: string) =>
  (await call('GET', ws(), tok)).body.permissions as string[];

describe('built-in roles follow the code (06 §2.3)', () => {
  it('core keys added after the workspace was created reach its built-in roles; custom roles keep what they store', async () => {
    // the stored copy lacks NEW_KEYS, yet the admin has them; the plugin key granted on top stays
    expect(await permissionsOf(token.admin)).toEqual([...builtin('ws_admin'), PLUGIN_KEY].sort());
    // a core key left in the stored copy that the code no longer grants does not count
    expect(await permissionsOf(token.member)).toEqual([...builtin('member')].sort());
    // the custom role cloned before NEW_KEYS existed does not gain them
    expect(await permissionsOf(token.custom)).toEqual([...CUSTOM].sort());

    // 设置 → 来源采集 / 连接器: the admin gets past the permission check, the custom role does not
    const verify = { plugin_id: 'connector-none', config: {}, credential: { token: 'x' } };
    const asAdmin = await call('POST', `${ws()}/connectors/verify`, token.admin, verify);
    expect(asAdmin.body.code).toBe('connector.plugin_not_installed');
    const asCustom = await call('POST', `${ws()}/connectors/verify`, token.custom, verify);
    expect([asCustom.status, asCustom.body.code]).toEqual([403, 'auth.forbidden']);
    const asMember = await call('POST', `${ws()}/connectors/verify`, token.member, verify);
    expect(asMember.status).toBe(403);

    // the visible projects (app_resolve_visibility, in SQL) follow too: core:projects:view_all came
    // with the code, so the admin sees every project without a binding; the custom role sees none
    const visible = async (who: Who) =>
      (
        await su.query<{ ids: string[] }>(`select app_resolve_visibility($1, $2)::text[] as ids`, [
          userId[who],
          A.workspaceId,
        ])
      ).rows[0]!.ids;
    expect(await visible('admin')).toEqual([A.projectId]);
    expect(await visible('custom')).toEqual([]);
  });

  it('new workspaces store no copy of the built-in core keys', async () => {
    const r = await su.query<{ key: string; permissions: string[] }>(
      `select key, permissions from roles where workspace_id = $1 and is_builtin and key <> all($2)`,
      [A.workspaceId, ['ws_admin', 'member']],
    );
    expect(r.rows.map((x) => x.key).sort()).toEqual(['external_collab', 'proj_lead', 'ws_owner']);
    expect(r.rows.every((x) => x.permissions.length === 0)).toBe(true);
  });
});
