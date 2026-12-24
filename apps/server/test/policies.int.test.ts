// 角色策略 in /admin (docs/06 §2.3, 01 §10.7): allow and deny rules on one member, workspace-wide or
// in one project. A deny wins over every allow, the owner's "every core key" included; nobody rules
// on themselves, on someone holding more than they do, or with a key they may not grant; every write
// is in the security audit, and the desktop's buttons and the API follow at once.
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { projects, roleBindings, roles, users, workspaceMembers } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { membersWith } from '../src/service/iam-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
type Who = 'owner' | 'owner2' | 'admin' | 'keeper';
const tok = {} as Record<Who, string>;
const uid = {} as Record<Who, string>;
let projectB = '';

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'policy-a');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  uid.owner = A.userId;
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const roleId = async (key: string) =>
      (await tx.select().from(roles).where(eq(roles.key, key)))[0]!.id;
    // may enter /admin, but not change roles or rules
    const keeper = await insertRow(tx, ctx, roles, {
      key: 'keeper',
      permissions: ['core:workspace:manage', 'core:members:view'],
    });
    const who: [Who, string][] = [
      ['owner2', await roleId('ws_owner')],
      ['admin', await roleId('ws_admin')],
      ['keeper', keeper.id],
    ];
    for (const [name, rid] of who) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}@policy.test`, displayName: name })
        .returning();
      uid[name] = u!.id;
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: rid,
        scopeType: 'workspace',
      });
    }
    projectB = (await insertRow(tx, ctx, projects, { name: 'policy-b project', slug: 'b' })).id;
  });
  for (const w of Object.keys(uid) as Who[]) tok[w] = signAccessToken(settings, uid[w]);
});
afterAll(async () => {
  await su?.end();
  await server?.close();
  await db?.close();
  await t?.drop();
});

async function inject(
  method: string,
  url: string,
  headers: Record<string, string>,
  payload?: unknown,
) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers,
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;
const desk = (who: Who, method: string, url: string, payload?: unknown) =>
  inject(method, url, { authorization: `Bearer ${tok[who]}` }, payload);

/** a signed-in /admin of `who` */
async function admin(who: Who) {
  const h = await desk(who, 'POST', `${ws()}/admin-handoff`);
  const res = await server.inject({
    method: 'POST',
    url: '/v1/auth/admin-handoff/exchange',
    payload: { token: h.body.token as string },
  });
  const cookie = `cc_admin=${/cc_admin=([^;]+)/.exec(res.headers['set-cookie'] as string)![1]}`;
  const csrf = (res.json() as { csrf_token: string }).csrf_token;
  return (method: string, url: string, payload?: unknown, o: { csrf?: boolean } = {}) =>
    inject(
      method,
      `/admin/api${url}`,
      o.csrf === false ? { cookie } : { cookie, 'x-csrf-token': csrf },
      payload,
    );
}
type Admin = Awaited<ReturnType<typeof admin>>;

const rule = (user: Who, effect: 'allow' | 'deny', key: string, project: string | null = null) => ({
  user_id: uid[user],
  effect,
  permission_key: key,
  project_id: project,
  expires_at: null,
});
const createTicket = (who: Who, project: string) =>
  desk(who, 'POST', `${ws()}/requests`, {
    text: '列表排序反了\n点表头两次',
    fields: { project_id: project },
  });
const check = async (a: Admin, user: Who, project?: string) => {
  const q = `?user_id=${uid[user]}${project ? `&project_id=${project}` : ''}`;
  const items = (await a('GET', `/policy-check${q}`)).body.items as {
    key: string;
    result: string;
    role_id: string | null;
    rule_id: string | null;
  }[];
  return Object.fromEntries(items.map((i) => [i.key, i]));
};
const audits = async () =>
  (
    await su.query(
      `select action_kind from events where workspace_id = $1 and event_category = 'security_audit'
        and entity_type = 'role_bindings' order by created_at`,
      [A.workspaceId],
    )
  ).rows.map((r: { action_kind: string }) => r.action_kind);

describe('角色策略：拒绝优先（06 §2.3）', () => {
  it('a project deny takes one key away there only; the project stays visible, the API refuses', async () => {
    const a = await admin('owner');
    // no repository is attached: allowed gets as far as that, denied stops at the permission
    expect((await createTicket('admin', A.projectId)).body.code).toBe('project.no_repos');
    const r = await a(
      'POST',
      '/policies',
      rule('admin', 'deny', 'core:tickets:create', A.projectId),
    );
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ effect: 'deny', project_id: A.projectId, suspended: false });
    // other places are open to them; this one reads as one that is not there
    expect(await createTicket('admin', A.projectId)).toMatchObject({
      status: 404,
      body: { code: 'request.place_unavailable' },
    });
    // the other project, and the project itself, are untouched
    expect((await createTicket('admin', projectB)).body.code).toBe('project.no_repos');
    const seen = (await desk('admin', 'GET', `${ws()}/projects`)).body.items as { id: string }[];
    expect(seen.map((p) => p.id)).toContain(A.projectId);
    // 权限模拟 says why
    const here = await check(a, 'admin', A.projectId);
    expect(here['core:tickets:create']).toMatchObject({ result: 'deny', rule_id: r.body.id });
    expect(here['core:tickets:view']).toMatchObject({ result: 'allow', rule_id: null });
    expect(here['core:tickets:view']!.role_id).toBeTruthy();
    expect(here['core:tickets:review']).toMatchObject({ result: 'none' });
    expect((await check(a, 'admin', projectB))['core:tickets:create']!.result).toBe('allow');

    // denying what lets one see the project's tickets hides the project altogether
    const hide = await a('POST', '/policies', rule('admin', 'deny', 'core:tickets:view', projectB));
    const after = (await desk('admin', 'GET', `${ws()}/projects`)).body.items as { id: string }[];
    expect(after.map((p) => p.id)).not.toContain(projectB);
    expect((await a('DELETE', `/policies/${hide.body.id}?rev=${hide.body.rev}`)).status).toBe(204);
    const back = (await desk('admin', 'GET', `${ws()}/projects`)).body.items as { id: string }[];
    expect(back.map((p) => p.id)).toContain(projectB);
  });

  it('a deny holds against the owner role too, and the desktop gate turns it off', async () => {
    const a = await admin('owner');
    const gates = async () =>
      ((await desk('owner2', 'GET', ws())).body.actions as Record<string, { allowed: boolean }>)
        .manage_roles!.allowed;
    expect(await gates()).toBe(true);
    const r = await a('POST', '/policies', rule('owner2', 'deny', 'core:roles:manage'));
    expect(r.status).toBe(201);
    expect(await gates()).toBe(false);
    // the rest of "every core key" is still there
    const all = await check(a, 'owner2');
    expect(all['core:roles:manage']).toMatchObject({ result: 'deny', rule_id: r.body.id });
    expect(all['core:releases:run']!.result).toBe('allow');
    // nor is owner2 among those an admin notification about roles goes to
    const told = await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx) =>
      membersWith(tx, 'core:roles:manage'),
    );
    expect(told).toContain(uid.owner);
    expect(told).not.toContain(uid.owner2);
    // the desktop is told to recompute its buttons
    const epoch = await su.query(
      `select authz_epoch from workspace_members where user_id = $1 and workspace_id = $2`,
      [uid.owner2, A.workspaceId],
    );
    expect(epoch.rows[0].authz_epoch).toBeGreaterThan(0);
    // owner2 can no longer change rules in /admin either
    const b = await admin('owner2');
    expect(
      (await b('POST', '/policies', rule('admin', 'deny', 'core:releases:run'))).body.code,
    ).toBe('auth.forbidden');

    // edited to run out tomorrow, then out of time: no longer listed nor counted
    const soon = new Date(Date.now() + 86_400_000).toISOString();
    const e = await a('PUT', `/policies/${r.body.id}`, {
      ...rule('owner2', 'deny', 'core:roles:manage'),
      expires_at: soon,
      rev: r.body.rev,
    });
    expect(e.body.expires_at).toBe(soon);
    // a stale revision is refused
    expect(
      (
        await a('PUT', `/policies/${r.body.id}`, {
          ...rule('owner2', 'deny', 'core:roles:manage'),
          rev: r.body.rev,
        })
      ).status,
    ).toBe(409);
    await su.query(
      `update role_bindings set expires_at = now() - interval '1 minute' where id = $1`,
      [r.body.id],
    );
    expect(await gates()).toBe(true);
    const listed = (await a('GET', '/policies')).body.items as { id: string }[];
    expect(listed.map((x) => x.id)).not.toContain(r.body.id);
  });

  it('an allow rule adds one key in one project; a deny beside it still wins', async () => {
    const a = await admin('owner');
    const allow = await a(
      'POST',
      '/policies',
      rule('admin', 'allow', 'core:tickets:review', projectB),
    );
    expect(allow.status).toBe(201);
    let c = await check(a, 'admin', projectB);
    expect(c['core:tickets:review']).toMatchObject({ result: 'allow', rule_id: allow.body.id });
    expect((await check(a, 'admin', A.projectId))['core:tickets:review']!.result).toBe('none');
    await a('POST', '/policies', rule('admin', 'deny', 'core:tickets:review'));
    c = await check(a, 'admin', projectB);
    expect(c['core:tickets:review']!.result).toBe('deny');
  });
});

describe('角色策略：防越权', () => {
  it('no rule on oneself, on someone holding more, or with a key one may not grant', async () => {
    const adm = await admin('admin');
    expect(
      (await adm('POST', '/policies', rule('admin', 'deny', 'core:releases:run'))).body.code,
    ).toBe('policy.self');
    // the owner holds every core key, the admin does not
    expect(
      (await adm('POST', '/policies', rule('owner2', 'deny', 'core:releases:run'))).body.code,
    ).toBe('policy.target_too_high');
    // a key the admin role does not have: neither given nor taken away
    for (const effect of ['allow', 'deny'] as const)
      expect(
        (await adm('POST', '/policies', rule('keeper', effect, 'core:tickets:complete'))).body.code,
      ).toBe('role.too_high');
    // only single, known keys
    for (const key of ['core:*', 'core:nothing', 'ext:nobody:run'])
      expect((await adm('POST', '/policies', rule('keeper', 'deny', key))).body.code).toBe(
        'role.permission_unknown',
      );
    // may enter /admin, but may not manage roles: reads only
    const kp = await admin('keeper');
    expect((await kp('GET', '/policies')).status).toBe(200);
    expect((await kp('POST', '/policies', rule('admin', 'deny', 'core:members:view'))).status).toBe(
      403,
    );
  });

  it('writes need the CSRF token; the same rule twice, a past expiry and a wrong project are refused', async () => {
    const a = await admin('owner');
    const r = rule('keeper', 'deny', 'core:members:view');
    expect((await a('POST', '/policies', r, { csrf: false })).body.code).toBe('admin.csrf_invalid');
    expect((await a('POST', '/policies', r)).status).toBe(201);
    expect((await a('POST', '/policies', r)).body.code).toBe('policy.duplicate');
    const past = {
      ...r,
      permission_key: 'core:workspace:manage',
      expires_at: '2020-01-01T00:00:00Z',
    };
    expect((await a('POST', '/policies', past)).body.code).toBe('policy.expires_past');
    const nowhere = rule(
      'keeper',
      'deny',
      'core:workspace:manage',
      '00000000-0000-4000-8000-000000000000',
    );
    expect((await a('POST', '/policies', nowhere)).body.code).toBe('project.not_found');
    // the keeper denied core:members:view in /admin can still sign in: /admin needs workspace:manage
    expect((await desk('keeper', 'POST', `${ws()}/admin-handoff`)).status).toBe(201);
  });

  it('every change of a rule is in the security audit', async () => {
    const kinds = await audits();
    expect(kinds.filter((k) => k === 'create').length).toBeGreaterThanOrEqual(6);
    expect(kinds).toContain('update');
    expect(kinds).toContain('soft_delete');
  });
});
