// 集团 (M3q, docs/06 §10.1): a group above several enterprise workspaces sees their numbers only.
// A workspace admin creates one from 所属集团 or is invited by name and admin address; the workspace
// accepts, refuses or leaves on its own. Group admins come from the members of the group's workspaces,
// count once they accept on the handoff page, and one always stays. A group session reaches the
// group's pages only, a workspace session never them, and every request is checked again.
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
let B: Space;
let C: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
let memberId = '';
const tok = (userId: string) => signAccessToken(settings, userId);

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'grp-a');
  B = await seedSpace(db, 'grp-b');
  C = await seedSpace(db, 'grp-c');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  // a plain member of A
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const [m] = await db.orm
      .insert(users)
      .values({ email: 'zhou@grp.test', displayName: 'zhou' })
      .returning();
    memberId = m!.id;
    const [r] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    await insertRow(tx, ctx, workspaceMembers, { userId: memberId });
    await insertRow(tx, ctx, roleBindings, {
      userId: memberId,
      roleId: r!.id,
      scopeType: 'workspace',
    });
  });
});
afterAll(async () => {
  await su?.end();
  await server?.close();
  await db?.close();
  await t?.drop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each test reads the fields it checks
type Body = Record<string, any>;
type Res = { status: number; body: Body; cookie: string | undefined };
type Session = { cookie: string; csrf: string };
async function call(
  method: string,
  url: string,
  o: { bearer?: string; as?: Session; payload?: unknown } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (o.bearer) headers.authorization = `Bearer ${o.bearer}`;
  if (o.as) {
    headers.cookie = `cc_admin=${o.as.cookie}`;
    headers['x-csrf-token'] = o.as.csrf;
  }
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: o.payload as object,
    headers,
  });
  return {
    status: res.statusCode,
    body: (res.body ? res.json() : {}) as Body,
    cookie: res.headers['set-cookie'] as string | undefined,
  };
}

async function exchange(token: string, accept?: boolean): Promise<Res> {
  return call('POST', '/v1/auth/admin-handoff/exchange', { payload: { token, accept } });
}
const sessionOf = (r: Res): Session => ({
  cookie: /cc_admin=([^;]+)/.exec(r.cookie!)![1]!,
  csrf: r.body.csrf_token as string,
});
/** the workspace's own /admin */
async function wsAdmin(s: Space): Promise<Session> {
  const h = await call('POST', `/v1/workspaces/${s.workspaceId}/admin-handoff`, {
    bearer: tok(s.userId),
  });
  const r = await exchange(h.body.token);
  expect(r.status).toBe(200);
  return sessionOf(r);
}
const groupHandoff = (orgId: string, userId: string) =>
  call('POST', `/v1/groups/${orgId}/admin-handoff`, { bearer: tok(userId) });
const told = async (userId: string, type: string) =>
  (
    await su.query(
      `select workspace_id, title from notifications where user_id = $1 and event_type = $2`,
      [userId, type],
    )
  ).rows as { workspace_id: string; title: string }[];

describe('集团（M3q，06 §10.1）', () => {
  let orgId = '';
  let aWs: Session;
  let bWs: Session;
  let grp: Session;

  it('企业空间管理员新建集团，自己是第一位集团管理员；集团会话只进集团页面', async () => {
    aWs = await wsAdmin(A);
    expect(await call('GET', '/admin/api/group-membership', { as: aWs })).toMatchObject({
      status: 200,
      body: { group: null, invites: [] },
    });
    const made = await call('POST', '/admin/api/group-membership', {
      as: aWs,
      payload: { name: '华东集团' },
    });
    expect(made.status).toBe(201);
    expect(made.body.group).toMatchObject({
      name: '华东集团',
      workspace_names: ['grp-a'],
      admin_names: ['grp-a'],
    });
    orgId = made.body.group.id;
    expect(
      (
        await call('POST', '/admin/api/group-membership', {
          as: aWs,
          payload: { name: '再来一个' },
        })
      ).body.code,
    ).toBe('group.already_in_group');
    const audit = await su.query(
      `select after_snapshot from events where workspace_id = $1 and entity_type = 'workspaces' and event_category = 'security_audit'`,
      [A.workspaceId],
    );
    expect(audit.rows).toEqual([{ after_snapshot: { organization_id: orgId } }]);

    expect((await call('GET', '/v1/me/groups', { bearer: tok(A.userId) })).body.items).toEqual([
      { id: orgId, name: '华东集团', status: 'active' },
    ]);
    const h = await groupHandoff(orgId, A.userId);
    const p = await call('POST', '/v1/auth/admin-handoff/preview', {
      payload: { token: h.body.token },
    });
    expect(p.body.organization).toMatchObject({ id: orgId, name: '华东集团', pending: false });
    const r = await exchange(h.body.token);
    expect(r.body).toMatchObject({
      organization: { id: orgId, name: '华东集团', rev: 0 },
      enterprise: true,
      can_audit: false,
    });
    grp = sessionOf(r);

    // a group session never reaches a workspace's pages, a workspace session never the group's
    expect((await call('GET', '/admin/api/members', { as: grp })).body.code).toBe(
      'admin.forbidden',
    );
    expect((await call('GET', '/admin/api/group-membership', { as: grp })).body.code).toBe(
      'admin.forbidden',
    );
    expect((await call('GET', '/admin/api/group/summary', { as: aWs })).body.code).toBe(
      'group.forbidden',
    );
    // someone not in the group gets no code
    expect((await groupHandoff(orgId, C.userId)).body.code).toBe('group.forbidden');
    expect((await call('GET', '/v1/me/groups', { bearer: tok(C.userId) })).body.items).toEqual([]);
  });

  it('按空间名称加该空间管理员邮箱邀请；对方同意后集团只看到数字', async () => {
    // a name and address that don't belong together say nothing about either
    for (const payload of [
      { workspace_name: 'grp-b', admin_email: 'grp-c@test.local' },
      { workspace_name: 'grp-b', admin_email: 'zhou@grp.test' },
      { workspace_name: 'nope', admin_email: 'grp-b@test.local' },
    ])
      expect((await call('POST', '/admin/api/group/invites', { as: grp, payload })).body.code).toBe(
        'group.invite_no_match',
      );
    const inv = await call('POST', '/admin/api/group/invites', {
      as: grp,
      payload: { workspace_name: 'grp-b', admin_email: 'grp-b@test.local' },
    });
    expect(inv.status).toBe(201);
    expect(await told(B.userId, 'group_invited')).toEqual([
      expect.objectContaining({ workspace_id: B.workspaceId }),
    ]);
    // asking again keeps the one invitation
    const again = await call('POST', '/admin/api/group/invites', {
      as: grp,
      payload: { workspace_name: 'grp-b', admin_email: 'grp-b@test.local' },
    });
    expect(again.body.id).toBe(inv.body.id);
    expect(
      (await call('POST', `/admin/api/group/invites/${inv.body.id}/resend`, { as: grp })).status,
    ).toBe(204);
    expect(await told(B.userId, 'group_invited')).toHaveLength(2);

    bWs = await wsAdmin(B);
    const m = await call('GET', '/admin/api/group-membership', { as: bWs });
    expect(m.body).toMatchObject({
      group: null,
      invites: [
        {
          id: inv.body.id,
          organization_name: '华东集团',
          invited_by_name: 'grp-a',
          invited_by_email: 'grp-a@test.local',
          workspace_names: ['grp-a'],
        },
      ],
    });
    // C cannot answer B's invitation
    const cWs = await wsAdmin(C);
    expect(
      (await call('POST', `/admin/api/group-membership/invites/${inv.body.id}/accept`, { as: cWs }))
        .body.code,
    ).toBe('group.invite_not_found');
    const ok = await call('POST', `/admin/api/group-membership/invites/${inv.body.id}/accept`, {
      as: bWs,
    });
    expect(ok.body.group).toMatchObject({ id: orgId, workspace_names: ['grp-a', 'grp-b'] });
    expect(await told(A.userId, 'group_joined')).toHaveLength(1);

    const sum = await call('GET', '/admin/api/group/summary?period=7d', { as: grp });
    expect(sum.status).toBe(200);
    expect(sum.body).toMatchObject({ period: '7d', invites: [], member_total: 3 });
    expect(sum.body.workspaces.map((w: { name: string }) => w.name).sort()).toEqual([
      'grp-a',
      'grp-b',
    ]);
    // numbers and names only: no tickets, members, connectors or records
    expect(Object.keys(sum.body.workspaces[0]).sort()).toEqual(
      [
        'admin_count',
        'admin_name',
        'fix_seconds',
        'fixed_count',
        'id',
        'last_active_at',
        'member_count',
        'name',
        'open_count',
        'runners_online',
        'runners_total',
      ].sort(),
    );
    // a group admin is no member of B: B's own data stays closed to them
    expect(
      (await call('GET', `/v1/workspaces/${B.workspaceId}/members`, { bearer: tok(A.userId) }))
        .status,
    ).toBeGreaterThanOrEqual(403);
  });

  it('集团管理员来自集团内空间的成员，确认后才生效；至少保留一位', async () => {
    expect(
      (
        await call('POST', '/admin/api/group/admins', {
          as: grp,
          payload: { email: 'grp-c@test.local' },
        })
      ).body.code,
    ).toBe('group.admin_not_member');
    const added = await call('POST', '/admin/api/group/admins', {
      as: grp,
      payload: { email: 'zhou@grp.test' },
    });
    expect(added.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: 'zhou@grp.test', status: 'pending' }),
      ]),
    );
    expect(
      (
        await call('POST', '/admin/api/group/admins', {
          as: grp,
          payload: { email: 'zhou@grp.test' },
        })
      ).body.code,
    ).toBe('group.admin_exists');
    expect(await told(memberId, 'group_admin_invited')).toEqual([
      expect.objectContaining({ workspace_id: A.workspaceId }),
    ]);
    expect((await call('GET', '/v1/me/groups', { bearer: tok(memberId) })).body.items).toEqual([
      { id: orgId, name: '华东集团', status: 'pending' },
    ]);

    // the confirmation page: not accepted is not in
    let h = await groupHandoff(orgId, memberId);
    const p = await call('POST', '/v1/auth/admin-handoff/preview', {
      payload: { token: h.body.token },
    });
    expect(p.body.organization).toMatchObject({ pending: true, invited_by: 'grp-a' });
    expect((await exchange(h.body.token)).body.code).toBe('group.admin_not_accepted');
    h = await groupHandoff(orgId, memberId);
    const r = await exchange(h.body.token, true);
    expect(r.status).toBe(200);
    const zhou = sessionOf(r);
    expect(await told(A.userId, 'group_admin_added')).toHaveLength(1);
    const list = await call('GET', '/admin/api/group/admins', { as: zhou });
    expect(list.body.items.map((x: { status: string }) => x.status)).toEqual(['active', 'active']);

    // removing one of two is fine, the last one stays; the removed session is closed at once
    const zid = list.body.items.find((x: { email: string }) => x.email === 'zhou@grp.test').id;
    const aid = list.body.items.find((x: { email: string }) => x.email === 'grp-a@test.local').id;
    expect((await call('DELETE', `/admin/api/group/admins/${zid}`, { as: grp })).status).toBe(200);
    expect((await call('GET', '/admin/api/group/summary', { as: zhou })).body.code).toBe(
      'group.forbidden',
    );
    expect((await call('DELETE', `/admin/api/group/admins/${aid}`, { as: grp })).body.code).toBe(
      'group.last_admin',
    );

    // declining from the confirmation page tells the one who asked
    await call('POST', '/admin/api/group/admins', { as: grp, payload: { email: 'zhou@grp.test' } });
    h = await groupHandoff(orgId, memberId);
    expect(
      (await call('POST', '/v1/auth/admin-handoff/decline', { payload: { token: h.body.token } }))
        .status,
    ).toBe(204);
    expect(await told(A.userId, 'group_admin_declined')).toHaveLength(1);
    expect((await call('GET', '/v1/me/groups', { bearer: tok(memberId) })).body.items).toEqual([]);
  });

  it('集团管理员改名：各处显示新名称、记进审计并通知其他人；没权限的人改不了也看不到名称', async () => {
    // zhou is a second group admin again
    await call('POST', '/admin/api/group/admins', { as: grp, payload: { email: 'zhou@grp.test' } });
    const zhou = sessionOf(await exchange((await groupHandoff(orgId, memberId)).body.token, true));
    const rename = (as: Session, name: string, rev: number) =>
      call('PATCH', '/admin/api/group', { as, payload: { name, rev } });
    const nameNow = async () =>
      (await su.query(`select name, rev from organizations where id = $1`, [orgId])).rows[0];

    for (const bad of ['', '   ', 'x'.repeat(61)])
      expect((await rename(grp, bad, 0)).status).toBe(400);
    expect((await rename(grp, ' 华东科技集团 ', 0)).status).toBe(204);
    expect(await nameNow()).toEqual({ name: '华东科技集团', rev: 1 });

    // the same new name for the group's session, the avatar menu and the workspaces' own page
    expect((await call('GET', '/admin/api/session', { as: zhou })).body.organization).toEqual({
      id: orgId,
      name: '华东科技集团',
      rev: 1,
    });
    expect((await call('GET', '/v1/me/groups', { bearer: tok(memberId) })).body.items[0].name).toBe(
      '华东科技集团',
    );
    expect((await call('GET', '/admin/api/group-membership', { as: bWs })).body.group.name).toBe(
      '华东科技集团',
    );
    const renames = async () =>
      (
        await su.query(
          `select workspace_id, actor_user_id, before_snapshot, after_snapshot from events
           where entity_type = 'organizations' and event_category = 'security_audit'`,
        )
      ).rows;
    expect(await renames()).toEqual([
      {
        workspace_id: A.workspaceId,
        actor_user_id: A.userId,
        before_snapshot: { name: '华东集团' },
        after_snapshot: { name: '华东科技集团' },
      },
    ]);
    expect(await told(memberId, 'group_renamed')).toEqual([
      expect.objectContaining({ workspace_id: A.workspaceId }),
    ]);
    expect(await told(A.userId, 'group_renamed')).toEqual([]);

    // read before that change: refused with the name and rev it has now, which then go through
    const late = await rename(zhou, '华东控股', 0);
    expect(late).toMatchObject({
      status: 409,
      body: { code: 'group.name_changed', data: { name: '华东科技集团', rev: 1 } },
    });
    // two at once with the same rev: one wins
    const both = await Promise.all([rename(zhou, '甲集团', 1), rename(grp, '乙集团', 1)]);
    expect(both.map((r) => r.status).sort()).toEqual([204, 409]);
    const kept = await nameNow();
    expect(kept.rev).toBe(2);
    // the name it already has records nothing
    expect((await rename(grp, kept.name, 2)).status).toBe(204);
    expect(await renames()).toHaveLength(2);
    expect((await nameNow()).rev).toBe(2);

    // a workspace admin inside the group, someone outside it, one just removed: no way in, and the
    // refusal names neither the group nor its workspaces
    const list = await call('GET', '/admin/api/group/admins', { as: grp });
    const zid = list.body.items.find((x: { email: string }) => x.email === 'zhou@grp.test').id;
    const unused = await groupHandoff(orgId, memberId);
    await call('DELETE', `/admin/api/group/admins/${zid}`, { as: grp });
    const refused = [
      await rename(bWs, '改掉', 2),
      await rename(await wsAdmin(C), '改掉', 2),
      await rename(zhou, '改掉', 2),
      await call('GET', '/admin/api/session', { as: zhou }),
      await call('GET', '/admin/api/group/summary', { as: zhou }),
      await call('GET', '/admin/api/group/admins', { as: zhou }),
      await call('POST', '/v1/auth/admin-handoff/preview', {
        payload: { token: unused.body.token },
      }),
      await exchange(unused.body.token),
      await groupHandoff(orgId, C.userId),
      // a group that does not exist reads the same as one the person is not in
      await groupHandoff('00000000-0000-4000-8000-000000000000', C.userId),
    ];
    for (const r of refused) {
      expect(r.status).toBe(403);
      expect(r.body).toEqual({ code: 'group.forbidden', message: '你不是集团管理员' });
    }
    expect(
      (await call('PATCH', '/admin/api/group', { payload: { name: '改掉', rev: 2 } })).status,
    ).toBe(401);
    expect(await nameNow()).toEqual(kept);
  });

  it('空间退出后集团立刻看不到它；只有在集团里的空间能退出', async () => {
    const left = await call('POST', '/admin/api/group-membership/leave', { as: bWs });
    expect(left.body.group).toBeNull();
    expect(await told(A.userId, 'group_left')).toHaveLength(1);
    const sum = await call('GET', '/admin/api/group/summary?period=quarter', { as: grp });
    expect(sum.body.workspaces.map((w: { name: string }) => w.name)).toEqual(['grp-a']);
    expect((await call('POST', '/admin/api/group-membership/leave', { as: bWs })).body.code).toBe(
      'group.not_in_group',
    );

    // an invitation can be refused or withdrawn
    const inv = await call('POST', '/admin/api/group/invites', {
      as: grp,
      payload: { workspace_name: 'grp-b', admin_email: 'grp-b@test.local' },
    });
    expect(
      (await call('POST', `/admin/api/group-membership/invites/${inv.body.id}/reject`, { as: bWs }))
        .status,
    ).toBe(200);
    expect(await told(A.userId, 'group_invite_rejected')).toHaveLength(1);
    const inv2 = await call('POST', '/admin/api/group/invites', {
      as: grp,
      payload: { workspace_name: 'grp-b', admin_email: 'grp-b@test.local' },
    });
    expect(
      (await call('DELETE', `/admin/api/group/invites/${inv2.body.id}`, { as: grp })).status,
    ).toBe(204);
    expect((await call('GET', '/admin/api/group-membership', { as: bWs })).body.invites).toEqual(
      [],
    );
  });
});
