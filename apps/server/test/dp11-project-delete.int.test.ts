// Integration tests for DELETE /v1/workspaces/:ws/projects/:id and oplog restore
// (docs/06 §17.1 items 11, 16.9).
import type { CodeSourceConnector } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  environments,
  projects,
  repoTargets,
  roleBindings,
  roles,
  rounds,
  tickets,
  users,
  workflowTemplates,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { newTicket } from './new-ticket.ts';

const fakeGit: CodeSourceConnector = {
  manifest: {
    id: 'connector-del-fake',
    name: 'FakeGit',
    category: 'code_source',
    configSchema: {} as never,
    authSchema: {} as never,
  },
  async verify() {
    return {
      ok: true,
      latency_ms: 1,
      identity: '@bot',
      scopes: [],
      has_merge_perm: false,
      visible_repo_count: 1,
    };
  },
  async listRepos() {
    return {
      items: [
        {
          remote_id: '1',
          path: 'org/app',
          name: 'app',
          description: null,
          default_branch: 'main',
          clone_url: 'http://fake.local/org/app.git',
          web_url: null,
        },
      ],
      has_more: false,
    };
  },
  async getRepo() {
    return {
      remote_id: '1',
      path: 'org/app',
      name: 'app',
      description: null,
      default_branch: 'main',
      clone_url: 'http://fake.local/org/app.git',
      web_url: null,
    };
  },
  async readFile(_c, _k, _id, file) {
    if (file === 'package.json') return JSON.stringify({ scripts: { build: 'echo ok' } });
    return null;
  },
  async listBranches() {
    return [{ name: 'main', commit: 'a'.repeat(40), default: true, protected: true }];
  },
  async branchHead() {
    return 'a'.repeat(40);
  },
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer ok' }),
  openMergeRequest: () => Promise.reject(new Error('unused')),
  getMergeRequest: () => Promise.reject(new Error('unused')),
  mergeMergeRequest: () => Promise.reject(new Error('unused')),
  closeMergeRequest: () => Promise.reject(new Error('unused')),
  deleteBranch: () => Promise.reject(new Error('unused')),
  isAncestor: () => Promise.reject(new Error('unused')),
};

describe('DP11d 删项目（权限、rev、在修拦截、软删与操作记录恢复）', () => {
  let tdb: TestDb;
  let db: Db;
  let space: Space;
  let app: ReturnType<typeof buildApp>;
  let adminToken: string;
  let memberId: string;
  let memberToken: string;

  const { settings: accounts } = testAccounts();

  beforeAll(async () => {
    tdb = await createTestDb();
    db = createDb(tdb.appUrl);
    space = await seedSpace(db, 'dp11del');
    adminToken = signAccessToken(accounts, space.userId);

    // Add a regular member without core:projects:manage
    const [member] = await db.orm
      .insert(users)
      .values({ email: 'member@dp11del.local', displayName: 'Member' })
      .returning();
    await withWorkspaceTx(
      db,
      { userId: space.userId, workspaceId: space.workspaceId },
      async (tx, ctx) => {
        await insertRow(tx, ctx, workspaceMembers, { userId: member!.id });
        const viewer = await insertRow(tx, ctx, roles, {
          key: 'viewer_only',
          name: '只看',
          permissions: ['core:tickets:view'],
        });
        await insertRow(tx, ctx, roleBindings, {
          userId: member!.id,
          roleId: viewer.id,
          scopeType: 'workspace',
          scopeId: space.workspaceId,
        });
      },
    );
    memberId = member!.id;
    memberToken = signAccessToken(accounts, memberId);

    app = buildApp({
      db,
      runner: { leaseSeconds: 30, pollMs: 100 },
      accounts,
      sources: testSources(new Map([[fakeGit.manifest.id, fakeGit]])),
    });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    await tdb.drop();
  });

  const ws = () => `/v1/workspaces/${space.workspaceId}`;
  async function call<T = unknown>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    tok: string,
    body?: unknown,
  ) {
    const r = await app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${tok}` },
      payload: body as never,
    });
    return { status: r.statusCode, body: r.json() as T };
  }

  it('没权限 403；在修单 409 project.busy 带单号；结单后软删进回收站；操作记录恢复带回仓库/环境/流程', async () => {
    // 1. Setup a project with repo_target, environment, and published workflow
    const conn = await call<{ id: string }>('POST', `${ws()}/connectors`, adminToken, {
      plugin_id: fakeGit.manifest.id,
      name: 'fake',
      config: {},
      credential: { token: 'ok' },
    });
    const attached = await call<{ items: { id: string }[] }>(
      'POST',
      `${ws()}/repos/batch-attach`,
      adminToken,
      { connector_id: conn.body.id, remote_ids: ['1'] },
    );
    const repoId = attached.body.items[0]!.id;
    const up = await call<{ project_id: string }>('PATCH', `${ws()}/repos/${repoId}`, adminToken, {
      access_mode: 'read_write',
    });
    const projectId = up.body.project_id;

    await call('POST', `${ws()}/projects/${projectId}/environments`, adminToken, {
      env_code: 'test',
      env_tier: 'test_gate',
      name: '测试环境',
      entry_url: 'http://test.local',
    });
    // Ensure workflow template is initialized
    const wf = await call<{ rev: number }>(
      'GET',
      `${ws()}/projects/${projectId}/workflow`,
      adminToken,
    );
    expect(wf.status).toBe(200);

    const list1 = await call<{ items: { id: string; rev: number }[] }>(
      'GET',
      `${ws()}/projects`,
      adminToken,
    );
    const proj = list1.body.items.find((x) => x.id === projectId)!;
    expect(typeof proj.rev).toBe('number');

    // 2. Not told a project is there that they cannot see -> 404; sees it, without permission -> 403
    const remove = () =>
      call('DELETE', `${ws()}/projects/${projectId}?rev=${proj.rev}`, memberToken);
    expect((await remove()).status).toBe(404);
    await withWorkspaceTx(db, space, (tx, ctx) =>
      insertRow(tx, ctx, roleBindings, {
        userId: memberId,
        permissionKey: 'core:tickets:view',
        scopeType: 'project',
        scopeId: projectId,
      }),
    );
    expect((await remove()).status).toBe(403);

    // 3. Stale rev -> 409 common.rev_conflict
    const stale = await call(
      'DELETE',
      `${ws()}/projects/${projectId}?rev=${proj.rev + 99}`,
      adminToken,
    );
    expect(stale.status).toBe(409);

    // 4. Create a ticket with an active round -> 409 project.busy with ticket key
    const created = await newTicket(
      db,
      { ...space, projectId },
      { title: '修复中的单', body: 'test' },
    );
    const ticketId = created.id;

    const busy = await call<{ code: string; data: { tickets: { id: string; key: string }[] } }>(
      'DELETE',
      `${ws()}/projects/${projectId}?rev=${proj.rev}`,
      adminToken,
    );
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe('project.busy');
    expect(busy.body.data.tickets).toEqual([{ id: ticketId, key: created.no }]);

    // 5. Approved, release not started (round delivered, nothing running) -> still busy:
    //    deleting the project would leave it unable to release or close (06 §17.1 item 11)
    await withWorkspaceTx(
      db,
      { userId: space.userId, workspaceId: space.workspaceId },
      async (tx) => {
        await tx.update(rounds).set({ status: 'delivered' }).where(eq(rounds.ticketId, ticketId));
        await tx.update(tickets).set({ status: 'approved' }).where(eq(tickets.id, ticketId));
      },
    );
    const approvedBusy = await call<{ code: string; data: { tickets: { id: string }[] } }>(
      'DELETE',
      `${ws()}/projects/${projectId}?rev=${proj.rev}`,
      adminToken,
    );
    expect(approvedBusy.status).toBe(409);
    expect(approvedBusy.body.data.tickets.map((x) => x.id)).toEqual([ticketId]);

    // 6. Mark round stopped & ticket done -> now deletion succeeds!
    await withWorkspaceTx(
      db,
      { userId: space.userId, workspaceId: space.workspaceId },
      async (tx) => {
        await tx.update(rounds).set({ status: 'stopped' }).where(eq(rounds.ticketId, ticketId));
        await tx.update(tickets).set({ status: 'done' }).where(eq(tickets.id, ticketId));
      },
    );

    const del = await call<{ ok: true; event_id: string }>(
      'DELETE',
      `${ws()}/projects/${projectId}?rev=${proj.rev}`,
      adminToken,
    );
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);
    expect(del.body.event_id).toBeTruthy();

    // Project is no longer listed, children are soft-deleted, closed ticket remains
    const listAfter = await call<{ items: { id: string }[] }>(
      'GET',
      `${ws()}/projects`,
      adminToken,
    );
    expect(listAfter.body.items.some((x) => x.id === projectId)).toBe(false);

    await withWorkspaceTx(
      db,
      { userId: space.userId, workspaceId: space.workspaceId },
      async (tx) => {
        const [pRow] = await tx.select().from(projects).where(eq(projects.id, projectId));
        expect(pRow?.deletedAt).not.toBeNull();
        const [tRow] = await tx.select().from(tickets).where(eq(tickets.id, ticketId));
        expect(tRow?.deletedAt).toBeNull();
        const targets = await tx
          .select()
          .from(repoTargets)
          .where(eq(repoTargets.projectId, projectId));
        expect(targets.every((x) => x.deletedAt !== null)).toBe(true);
        const envs = await tx
          .select()
          .from(environments)
          .where(eq(environments.projectId, projectId));
        expect(envs.every((x) => x.deletedAt !== null)).toBe(true);
        const wfs = await tx
          .select()
          .from(workflowTemplates)
          .where(eq(workflowTemplates.projectId, projectId));
        expect(wfs.every((x) => x.deletedAt !== null)).toBe(true);
      },
    );

    // 6. Preview & Restore from 操作记录 -> project, repo_target, environment, workflow all come back!
    const preview = await call<{ state_digest: string; event: { restorable: boolean } }>(
      'GET',
      `${ws()}/operation-logs/${del.body.event_id}/restore-preview`,
      adminToken,
    );
    expect(preview.status).toBe(200);
    expect(preview.body.event.restorable).toBe(true);

    const restoreRes = await app.inject({
      method: 'POST',
      url: `${ws()}/operation-logs/${del.body.event_id}/restore`,
      headers: {
        authorization: `Bearer ${adminToken}`,
        'idempotency-key': `restore-${del.body.event_id}`,
      },
      payload: { state_digest: preview.body.state_digest },
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.json().restored_children).toBeGreaterThanOrEqual(3);

    const listRestored = await call<{ items: { id: string }[] }>(
      'GET',
      `${ws()}/projects`,
      adminToken,
    );
    expect(listRestored.body.items.some((x) => x.id === projectId)).toBe(true);

    const envsRestored = await call<{ items: unknown[] }>(
      'GET',
      `${ws()}/projects/${projectId}/environments`,
      adminToken,
    );
    expect(envsRestored.body.items.length).toBe(1);

    const reposRestored = await call<{ items: { id: string; project_id: string | null }[] }>(
      'GET',
      `${ws()}/repos`,
      adminToken,
    );
    expect(reposRestored.body.items.find((r) => r.id === repoId)?.project_id).toBe(projectId);

    const wfRestored = await call('GET', `${ws()}/projects/${projectId}/workflow`, adminToken);
    expect(wfRestored.status).toBe(200);
  });
});
