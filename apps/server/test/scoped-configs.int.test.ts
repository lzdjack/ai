// 配置下发与锁定 in /admin (docs/06 §2.3 scoped_configs, 01 §10.7): the workspace hands its release
// values down to every repository's release settings. Settings that held the workspace value follow
// it; locking keeps each project's own value aside and sets the workspace's, the project can no longer
// change it, and unlocking brings the own values back. The review levels are set only here. Writes
// need core:projects:manage, carry the CSRF token, and go to the security audit.
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  connectors,
  projects,
  releaseConfigs,
  repoTargets,
  repos,
  roleBindings,
  roles,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { workspaceRiskRules } from '../src/service/scoped-config-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
type Who = 'owner' | 'keeper' | 'lin' | 'zhao' | 'sun';
const tok = {} as Record<Who, string>;
const uid = {} as Record<Who, string>;
/** project → its repository and release settings */
const prj = {} as Record<'a' | 'b' | 'c', { id: string; repo: string; target: string }>;
let relConn = '';
let spareRepo = '';

const release = {
  manifest: {
    id: 'connector-release',
    name: 'Release',
    category: 'release',
    configSchema: {},
    authSchema: {},
    personalAuthSchema: {},
  },
};

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'scoped-a');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(new Map([['connector-release', release]]) as never),
  });
  uid.owner = A.userId;
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const roleId = async (key: string) =>
      (await tx.select().from(roles).where(eq(roles.key, key)))[0]!.id;
    // may enter /admin, but not change project settings
    const keeper = await insertRow(tx, ctx, roles, {
      key: 'keeper',
      permissions: ['core:workspace:manage', 'core:members:view'],
    });
    const who: [Who, string][] = [
      ['keeper', keeper.id],
      ['lin', await roleId('member')],
      ['zhao', await roleId('member')],
      ['sun', await roleId('member')],
    ];
    for (const [name, rid] of who) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}@scoped.test`, displayName: name })
        .returning();
      uid[name] = u!.id;
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: rid,
        scopeType: 'workspace',
      });
    }
    relConn = (
      await insertRow(tx, ctx, connectors, {
        name: 'Apollo',
        pluginId: 'connector-release',
        category: 'release',
      })
    ).id;
  });
  // three projects with one repository each; b's production release is its own (sun)
  for (const k of ['a', 'b', 'c'] as const) {
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      const projectId =
        k === 'a'
          ? A.projectId
          : (await insertRow(tx, ctx, projects, { name: `project ${k}`, slug: k })).id;
      const repo = await insertRow(tx, ctx, repos, {
        path: `demo/${k}`,
        cloneUrl: `http://git.test/demo/${k}.git`,
        defaultBranch: 'main',
        accessMode: 'read_write',
      });
      const target = await insertRow(tx, ctx, repoTargets, {
        projectId,
        repoId: repo.id,
        testBranch: 'dev',
        ...(k === 'b' ? { prodDeployers: { type: 'users' as const, users: [uid.sun] } } : {}),
      });
      // c is only merged, never released: the workspace values reach it all the same
      if (k !== 'c')
        await insertRow(tx, ctx, releaseConfigs, {
          projectId,
          repoTargetId: target.id,
          providerConnectorId: relConn,
        });
      prj[k] = { id: projectId, repo: repo.id, target: target.id };
      if (k === 'a') {
        // a second repository of project a without release settings yet
        const spare = await insertRow(tx, ctx, repos, {
          path: 'demo/a-spare',
          cloneUrl: 'http://git.test/demo/a-spare.git',
          defaultBranch: 'main',
          accessMode: 'read_write',
        });
        await insertRow(tx, ctx, repoTargets, { projectId, repoId: spare.id });
        spareRepo = spare.id;
      }
    });
  }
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
  inject(method, `${ws()}${url}`, { authorization: `Bearer ${tok[who]}` }, payload);

/** a signed-in /admin of `who` */
async function admin(who: Who) {
  const h = await desk(who, 'POST', '/admin-handoff');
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

type Item = { key: string; value: unknown; locked: boolean; changed: number; rev: number };
type PrjRow = { project_id: string; value: unknown; source: string; saved: unknown };

async function production() {
  const rows = await su.query<{ id: string; p: unknown }>(
    `select id, prod_deployers as p from repo_targets where deleted_at is null`,
  );
  return new Map(rows.rows.map((r) => [r.id, r.p]));
}
const users_ = (...ids: string[]) => ({ type: 'users', users: ids });

describe('配置下发与锁定 (06 §2.3 scoped_configs)', () => {
  it('moves the followers, locks with the own values kept aside, and brings them back', async () => {
    const as = await admin('owner');
    let list = (await as('GET', '/configs')).body.items as Item[];
    expect(list.map((x) => x.key)).toHaveLength(9);
    const prod = () => list.find((x) => x.key === 'release.prod_deployers')!;
    expect(prod()).toMatchObject({ value: null, locked: false, changed: 1, rev: 0 });

    // a workspace value: the two that held the default follow, b keeps its own
    const set = await as('PUT', '/configs/release.prod_deployers', {
      value: users_(uid.lin, uid.zhao),
      locked: false,
      rev: 0,
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ changed: 1, locked: false });
    let p = await production();
    expect(p.get(prj.a.target)).toEqual(users_(uid.lin, uid.zhao));
    expect(p.get(prj.c.target)).toEqual(users_(uid.lin, uid.zhao));
    expect(p.get(prj.b.target)).toEqual(users_(uid.sun));
    let rows = (await as('GET', '/configs/release.prod_deployers/projects')).body.items as PrjRow[];
    expect(rows.find((r) => r.project_id === prj.b.id)).toMatchObject({ source: 'own' });
    expect(rows.find((r) => r.project_id === prj.a.id)).toMatchObject({ source: 'follow' });

    // a stale rev is refused
    expect(
      (await as('PUT', '/configs/release.retest', { value: null, locked: true, rev: 0 })).status,
    ).toBe(409);

    // locked: b takes the workspace value, its own is kept
    const rev = set.body.rev as number;
    const lock = await as('PUT', '/configs/release.prod_deployers', {
      value: users_(uid.lin, uid.zhao),
      locked: true,
      rev,
    });
    expect(lock.body).toMatchObject({ locked: true, changed: 0 });
    p = await production();
    expect(p.get(prj.b.target)).toEqual(users_(uid.lin, uid.zhao));
    rows = (await as('GET', '/configs/release.prod_deployers/projects')).body.items as PrjRow[];
    expect(rows.find((r) => r.project_id === prj.b.id)).toMatchObject({
      source: 'locked',
      saved: users_(uid.sun),
    });

    // the project shows it as set by the organization and cannot change it
    const view = await desk('owner', 'GET', `/projects/${prj.b.id}/release-config`);
    expect(view.body.locked).toEqual(['prod_deployers']);
    const policiesOf = async (projectId: string, repoId: string) =>
      (
        (await desk('owner', 'GET', `/projects/${projectId}/release-config`)).body.items as {
          repo_id: string;
          policies: Record<string, unknown>;
        }[]
      ).find((x) => x.repo_id === repoId)!.policies;
    expect((await policiesOf(prj.b.id, prj.b.repo)).prod_deployers).toEqual(
      users_(uid.lin, uid.zhao),
    );
    const save = (projectId: string, repoId: string, extra: object) =>
      desk('owner', 'PUT', `/projects/${projectId}/release-config`, {
        repo_id: repoId,
        provider_connector_id: relConn,
        target_ref: {},
        test_branch: 'dev',
        ...extra,
      });
    const refused = await save(prj.b.id, prj.b.repo, { prod_deployers: { type: 'anyone' } });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('release_config.locked');
    // the other fields still save, and the locked one stays
    expect(
      (await save(prj.b.id, prj.b.repo, { test_reviewers: { type: 'reporter' } })).status,
    ).toBe(200);
    // a repository without release settings holds the workspace values too, and keeps them
    expect((await save(prj.a.id, spareRepo, {})).status).toBe(200);
    const spare = await policiesOf(prj.a.id, spareRepo);
    expect(spare.prod_deployers).toEqual(users_(uid.lin, uid.zhao));
    expect(spare.retest_policy).toEqual({ type: 'reporter' });

    // unlocked: b is back to its own value, the rest keep following
    const unlock = await as('PUT', '/configs/release.prod_deployers', {
      value: users_(uid.lin, uid.zhao),
      locked: false,
      rev: lock.body.rev,
    });
    expect(unlock.body).toMatchObject({ locked: false, changed: 1 });
    p = await production();
    expect(p.get(prj.b.target)).toEqual(users_(uid.sun));
    expect(p.get(prj.a.target)).toEqual(users_(uid.lin, uid.zhao));
    expect(
      (await desk('owner', 'GET', `/projects/${prj.b.id}/release-config`)).body.locked,
    ).toEqual([]);

    // every write is in the security audit
    const audit = await su.query(
      `select action_kind, before_snapshot, after_snapshot from events
        where event_category = 'security_audit' and entity_type = 'scoped_configs' order by seq`,
    );
    expect(audit.rows).toHaveLength(3);
    expect(audit.rows[1].after_snapshot).toMatchObject({ locked: true, settings_changed: 1 });
    list = (await as('GET', '/configs')).body.items as Item[];
    expect(prod().value).toEqual(users_(uid.lin, uid.zhao));
  });

  it('没填发布配置的仓库一样有「谁来做」：选不发布只收掉发布目标，能从操作记录恢复；锁定的项回滚不动', async () => {
    const as = await admin('owner');
    const url = `/projects/${prj.a.id}/release-config`;
    const itemOf = async () => {
      const v = await desk('owner', 'GET', url);
      return (
        v.body.items as { repo_id: string; policies: Record<string, unknown>; config: unknown }[]
      ).find((x) => x.repo_id === prj.a.repo)!;
    };
    const lastEvent = async (type: string, id: string) =>
      (
        await su.query<{ id: string }>(
          `select id from events where entity_type = $1 and entity_id = $2 order by seq desc limit 1`,
          [type, id],
        )
      ).rows[0]!.id;
    const restore = async (eventId: string) => {
      const pv = await desk('owner', 'GET', `/operation-logs/${eventId}/restore-preview`);
      expect(pv.status).toBe(200);
      return inject(
        'POST',
        `${ws()}/operation-logs/${eventId}/restore`,
        { authorization: `Bearer ${tok.owner}`, 'idempotency-key': eventId },
        { state_digest: pv.body.state_digest },
      );
    };

    // released before, now only merged: who reviews it stays
    const before = await itemOf();
    expect(before.config).toMatchObject({ provider_connector_id: relConn });
    const configId = (before.config as { id: string }).id;
    const off = await desk('owner', 'PUT', url, {
      repo_id: prj.a.repo,
      provider_connector_id: null,
      main_reviewers: users_(uid.zhao),
    });
    expect(off).toMatchObject({ status: 200, body: { id: null } });
    expect(await itemOf()).toMatchObject({
      config: null,
      policies: { ...before.policies, main_reviewers: users_(uid.zhao) },
    });
    expect((await restore(await lastEvent('release_configs', configId))).status).toBe(200);
    expect((await itemOf()).config).toMatchObject({ id: configId });

    // the reviewer goes back through the log too, until the workspace locks who reviews
    const change = await lastEvent('repo_targets', prj.a.target);
    expect((await restore(change)).status).toBe(200);
    expect((await itemOf()).policies).toEqual(before.policies);
    expect(
      (
        await desk('owner', 'PUT', url, {
          repo_id: prj.a.repo,
          main_reviewers: users_(uid.sun),
        })
      ).status,
    ).toBe(200);
    const later = await lastEvent('repo_targets', prj.a.target);
    const cfg = ((await as('GET', '/configs')).body.items as Item[]).find(
      (x) => x.key === 'release.main_reviewers',
    )!;
    const lock = await as('PUT', '/configs/release.main_reviewers', {
      value: users_(uid.sun),
      locked: true,
      rev: cfg.rev,
    });
    expect(lock.status).toBe(200);
    const refused = await desk('owner', 'GET', `/operation-logs/${later}/restore-preview`);
    expect(refused).toMatchObject({ status: 409, body: { code: 'release_config.locked' } });
    expect((await itemOf()).policies.main_reviewers).toEqual(users_(uid.sun));

    // a repository taken into a project starts from the workspace values, the locked one included
    const fresh = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx, ctx) =>
        insertRow(tx, ctx, repos, {
          path: 'demo/new',
          cloneUrl: 'http://git.test/demo/new.git',
          defaultBranch: 'main',
          accessMode: 'read_write',
        }),
    );
    expect(
      (await desk('owner', 'PATCH', `/repos/${fresh.id}`, { project_id: prj.c.id })).status,
    ).toBe(200);
    const added = (
      (await desk('owner', 'GET', `/projects/${prj.c.id}/release-config`)).body.items as {
        repo_id: string;
        policies: Record<string, unknown>;
      }[]
    ).find((x) => x.repo_id === fresh.id)!;
    expect(added.policies).toMatchObject({
      prod_deployers: users_(uid.lin, uid.zhao),
      main_reviewers: users_(uid.sun),
    });

    const unlock = await as('PUT', '/configs/release.main_reviewers', {
      value: null,
      locked: false,
      rev: lock.body.rev,
    });
    expect(unlock.status).toBe(200);
    expect((await itemOf()).policies.main_reviewers).toEqual(users_(uid.sun));
    await desk('owner', 'PUT', url, {
      repo_id: prj.a.repo,
      main_reviewers: before.policies.main_reviewers,
    });
  });

  it('a member handing over is replaced in the workspace value, so the followers still follow', async () => {
    const r = await desk('owner', 'POST', `/members/${uid.zhao}/deactivate`, {
      successor_user_id: uid.owner,
    });
    expect(r.status).toBe(200);
    const as = await admin('owner');
    const list = (await as('GET', '/configs')).body.items as Item[];
    const prod = list.find((x) => x.key === 'release.prod_deployers')!;
    expect(prod.value).toEqual(users_(uid.lin, uid.owner));
    const rows = (await as('GET', '/configs/release.prod_deployers/projects')).body
      .items as PrjRow[];
    expect(rows.find((x) => x.project_id === prj.c.id)).toMatchObject({ source: 'follow' });
  });

  it('the review levels are set only here and apply to every project', async () => {
    const as = await admin('owner');
    let rev = ((await as('GET', '/configs')).body.items as Item[])[0]!.rev;
    // the small limit cannot pass the medium one; a review level is never locked
    const order = await as('PUT', '/configs/risk.l0', {
      value: { lines: 500, files: 3 },
      locked: false,
      rev,
    });
    expect(order.body.code).toBe('config.risk_order');
    expect((await as('PUT', '/configs/risk.l0', { value: null, locked: true, rev })).status).toBe(
      400,
    );
    const l0 = await as('PUT', '/configs/risk.l0', {
      value: { lines: 10, files: 2 },
      locked: false,
      rev,
    });
    expect(l0.status).toBe(200);
    rev = l0.body.rev as number;
    const paths = await as('PUT', '/configs/risk.high_risk_paths', {
      value: [' auth ', 'billing', 'auth'],
      locked: false,
      rev,
    });
    expect(paths.status).toBe(200);
    const rules = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx) => workspaceRiskRules(tx),
    );
    expect(rules).toEqual({
      l0_max_lines: 10,
      l0_max_files: 2,
      high_risk_paths: ['auth', 'billing'],
    });
  });

  it('checks values, the permission and the CSRF token', async () => {
    const as = await admin('owner');
    const rev = ((await as('GET', '/configs')).body.items as Item[])[0]!.rev;
    const put = (key: string, value: unknown, o?: { csrf?: boolean }) =>
      as('PUT', `/configs/${key}`, { value, locked: false, rev }, o);
    // retest picks one person: not "anyone"; named people are of this workspace
    expect((await put('release.retest', { type: 'anyone' })).status).toBe(400);
    expect(
      (await put('release.main_reviewers', users_('00000000-0000-4000-8000-000000000000'))).status,
    ).toBe(400);
    expect((await put('risk.l1', { lines: 0, files: 1 })).body.code).toBe('config.invalid');
    expect((await put('nothing.here', null)).status).toBe(404);
    expect((await put('release.retest', null, { csrf: false })).status).toBe(403);
    // may enter /admin but not change project settings: reads, cannot write
    const keeper = await admin('keeper');
    expect((await keeper('GET', '/configs')).status).toBe(200);
    const k = await keeper('PUT', '/configs/release.retest', { value: null, locked: true, rev });
    expect(k.status).toBe(403);
    // a member gets no /admin at all
    expect((await desk('lin', 'POST', '/admin-handoff')).status).toBe(403);
  });
});
