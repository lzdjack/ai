// Departments (docs/06 §2.3, 01 §10.7): the tree never takes a cycle; a department's package lets
// its members see a project (read) or also work in it (write); secondments count until they end; a
// department invitation link puts the newcomer in that department; changing what a member gets bumps
// their authz_epoch.
import type { Member as MemberSchema, OrgUnitRow } from '@cloudcraft/core-protocol';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import type { Static } from 'typebox';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { projects, roleBindings, roles, users, workspaceMembers } from '../src/db/schema/index.ts';
import { findUnmatchedProbes, insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let other: string;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
type Member = Static<typeof MemberSchema>;
type Who = 'owner' | 'reader' | 'writer' | 'newcomer';
const token = {} as Record<Who, string>;
const userId = {} as Record<Who, string>;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'org-a');
  token.owner = signAccessToken(settings, A.userId);
  userId.owner = A.userId;
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    other = (await insertRow(tx, ctx, projects, { name: 'other', slug: 'other' })).id;
    const [member] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    for (const name of ['reader', 'writer'] as const) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}@org.test`, displayName: name })
        .returning();
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: member!.id,
        scopeType: 'workspace',
      });
      token[name] = signAccessToken(settings, u!.id);
      userId[name] = u!.id;
    }
  });
  const [n] = await db.orm
    .insert(users)
    .values({ email: 'newcomer@org.test', displayName: 'newcomer' })
    .returning();
  token.newcomer = signAccessToken(settings, n!.id);
  userId.newcomer = n!.id;
});
afterAll(async () => {
  await su?.end();
  await server?.close();
  await db?.close();
  await t?.drop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each test reads the fields it checks
type Body = Record<string, any>;
async function call(who: Who, method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: { authorization: `Bearer ${token[who]}` },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : null) as Body };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;
/** the projects RLS lets the user's transactions reach (app_resolve_visibility) */
const visible = (who: Who) =>
  withWorkspaceTx(db, { userId: userId[who], workspaceId: A.workspaceId }, async (tx) =>
    String(
      (
        await tx.execute<{ ids: string }>(
          sql`select current_setting('app.visible_project_ids', true) as ids`,
        )
      ).rows[0]!.ids,
    ),
  );
const newTicket = (who: Who) =>
  call(who, 'POST', `${ws()}/requests`, {
    text: 'x',
    fields: { project_id: A.projectId, title: `by ${who}` },
  });
const epoch = async (who: Who) =>
  (
    await su.query<{ e: number }>(
      'select authz_epoch as e from workspace_members where workspace_id = $1 and user_id = $2',
      [A.workspaceId, userId[who]],
    )
  ).rows[0]!.e;

describe('departments (06 §2.3)', () => {
  it('builds a tree without cycles; grants read or write through the package; joins by department link', async () => {
    const dev = (await call('owner', 'POST', `${ws()}/org-units`, { name: '研发' }))
      .body as OrgUnitRow;
    const fe = (
      await call('owner', 'POST', `${ws()}/org-units`, { name: '前端', parent_id: dev.id })
    ).body as OrgUnitRow;
    expect(fe.parent_id).toBe(dev.id);
    // same name under the same parent; moving a department under its own child
    expect(
      (await call('owner', 'POST', `${ws()}/org-units`, { name: '前端', parent_id: dev.id })).body
        .code,
    ).toBe('org_unit.name_taken');
    expect(
      (
        await call('owner', 'PATCH', `${ws()}/org-units/${dev.id}`, {
          rev: dev.rev,
          parent_id: fe.id,
        })
      ).body.code,
    ).toBe('org_unit.cycle');
    // members manage nothing here
    expect((await call('reader', 'POST', `${ws()}/org-units`, { name: 'x' })).status).toBe(403);

    // no department yet: the plain member sees no project and cannot create tickets in it
    expect(await visible('reader')).not.toContain(A.projectId);
    expect((await call('reader', 'GET', `${ws()}/projects`)).body.items).toEqual([]);
    expect((await newTicket('reader')).status).not.toBe(201);

    const setPkg = async (u: OrgUnitRow, access: string) =>
      (
        await call('owner', 'PATCH', `${ws()}/org-units/${u.id}`, {
          rev: u.rev,
          default_package: { projects: [{ project_id: A.projectId, access }] },
        })
      ).body as OrgUnitRow;
    const feRead = await setPkg(fe, 'read');
    expect(feRead.default_package.projects[0]?.access).toBe('read');
    await setPkg(dev, 'write');

    const before = await epoch('reader');
    expect(
      (
        await call('owner', 'PUT', `${ws()}/members/${userId.reader}/org-units`, {
          primary_org_unit_id: fe.id,
          secondments: [],
        })
      ).status,
    ).toBe(204);
    expect(await epoch('reader')).toBe(before + 1);
    // the writer is in 前端 and seconded to 研发 for a while
    const until = new Date(Date.now() + 86_400_000).toISOString();
    await call('owner', 'PUT', `${ws()}/members/${userId.writer}/org-units`, {
      primary_org_unit_id: fe.id,
      secondments: [{ org_unit_id: dev.id, expires_at: until }],
    });

    // read: sees the project, not the other one, and may not create tickets there
    expect(await visible('reader')).toContain(A.projectId);
    expect(await visible('reader')).not.toContain(other);
    // the project list holds only that project; the owner (core:*) lists both
    const listed = async (who: Who) =>
      ((await call(who, 'GET', `${ws()}/projects`)).body.items as { id: string }[]).map(
        (x) => x.id,
      );
    expect(await listed('reader')).toEqual([A.projectId]);
    expect((await listed('owner')).sort()).toEqual([A.projectId, other].sort());
    const denied = await newTicket('reader');
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('auth.forbidden');
    // write (through the secondment) wins over read: past the permission check, the project without
    // repositories is what stops it
    expect((await newTicket('writer')).body.code).toBe('project.no_repos');

    const members = (await call('owner', 'GET', `${ws()}/members`)).body.items as Member[];
    const writer = members.find((m) => m.user_id === userId.writer)!;
    expect(writer.org_units.map((o) => [o.org_unit_id, o.is_primary])).toEqual([
      [fe.id, true],
      [dev.id, false],
    ]);
    const units = (await call('reader', 'GET', `${ws()}/org-units`)).body.items as OrgUnitRow[];
    expect(units.find((u) => u.id === fe.id)!.member_count).toBe(2);

    // the secondment ends: write is gone with it
    await su.query(
      `update org_unit_members set expires_at = now() - interval '1 minute'
       where workspace_id = $1 and user_id = $2 and org_unit_id = $3`,
      [A.workspaceId, userId.writer, dev.id],
    );
    expect((await newTicket('writer')).status).toBe(403);

    // a department invitation link
    const inv = (
      await call('owner', 'POST', `${ws()}/invitations`, { role_key: 'member', org_unit_id: fe.id })
    ).body;
    expect(
      (await call('newcomer', 'POST', '/v1/invitations/accept', { invitation: inv.token })).status,
    ).toBeLessThan(300);
    const joined = ((await call('owner', 'GET', `${ws()}/members`)).body.items as Member[]).find(
      (m) => m.user_id === userId.newcomer,
    )!;
    expect(joined.org_units).toEqual([{ org_unit_id: fe.id, is_primary: true, expires_at: null }]);
    expect(await visible('newcomer')).toContain(A.projectId);

    // a department with members or children cannot go
    expect((await call('owner', 'DELETE', `${ws()}/org-units/${dev.id}`)).body.code).toBe(
      'org_unit.not_empty',
    );
    // taking the project out of the package takes it from the members at once
    const e = await epoch('reader');
    await setPkg(feRead, 'none');
    expect(await epoch('reader')).toBe(e + 1);
    expect(await visible('reader')).not.toContain(A.projectId);

    expect(await findUnmatchedProbes(db.orm as never)).toEqual([]);
  });
});
