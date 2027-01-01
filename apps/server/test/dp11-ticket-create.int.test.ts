// DP11a 测试 1（06 §17.1 第 1 条、第 16 条第 1 项）：
// - GET /projects/:id/fixers 返回这个项目里有 core:tickets:review 权限的成员及手上未结单数
// - 手动建单传别人当修复人 → 修复人是他；传不能修单的人（无 core:tickets:review 或被 deny）→ 422 ticket.assignee_not_fixer
// - 传 kind: 'requirement' → 列表筛 kind=requirement 能看到、kind=bug 看不到；不传默认 bug
import type {
  CodeSourceConnector,
  ProjectFixerList,
  TicketDetail,
} from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

const fake: CodeSourceConnector = {
  manifest: {
    id: 'connector-fake',
    name: 'Fake',
    category: 'code_source',
    configSchema: {} as never,
    authSchema: {} as never,
  },
  verify: async () => ({
    ok: true,
    latency_ms: 1,
    identity: '@bot',
    scopes: [],
    has_merge_perm: false,
    visible_repo_count: 1,
  }),
  listRepos: async () => ({ items: [], has_more: false }),
  getRepo: async (_c, _k, id) => ({
    remote_id: id,
    path: 'demo/demo-web',
    name: 'demo-web',
    description: null,
    default_branch: 'main',
    clone_url: 'http://git.test/demo/demo-web.git',
    web_url: null,
  }),
  readFile: async (_c, _k, _id, p) =>
    ({
      'package.json': JSON.stringify({
        scripts: { build: 'vite build' },
        dependencies: { react: '19' },
        devDependencies: { vite: '8', vitest: '5', typescript: '6' },
      }),
      'pnpm-lock.yaml': 'x',
      'tsconfig.json': '{}',
    })[p] ?? null,
  listBranches: async () => [],
  branchHead: async () => null,
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer x' }),
  openMergeRequest: () => Promise.reject(new Error('not used')),
  getMergeRequest: () => Promise.reject(new Error('not used')),
  mergeMergeRequest: () => Promise.reject(new Error('not used')),
  closeMergeRequest: () => Promise.resolve(),
  deleteBranch: () => Promise.resolve(),
  isAncestor: () => Promise.resolve(false),
};

let t: TestDb;
let db: Db;
let A: Space;
let server: ReturnType<typeof buildApp>;
let ownerAuth = '';
const { settings } = testAccounts();
const sources = testSources(new Map([['connector-fake', fake]]));

async function call(method: string, url: string, payload?: unknown, auth = ownerAuth) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: { authorization: auth },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;

async function adminCall(method: string, url: string, payload?: unknown) {
  const h = await call('POST', `${ws()}/admin-handoff`);
  const ex = await server.inject({
    method: 'POST',
    url: '/v1/auth/admin-handoff/exchange',
    payload: { token: h.body.token as string },
  });
  const cookie = `cc_admin=${/cc_admin=([^;]+)/.exec(ex.headers['set-cookie'] as string)![1]}`;
  const csrf = (ex.json() as { csrf_token: string }).csrf_token;
  const res = await server.inject({
    method: method as 'GET',
    url: `/admin/api${url}`,
    payload: payload as object,
    headers: { cookie, 'x-csrf-token': csrf },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}

async function invite(slug: string, roleKey: string, projectIds: string[] = []) {
  const person = await seedSpace(db, slug);
  const auth = `Bearer ${signAccessToken(settings, person.userId)}`;
  const inv = await call('POST', `${ws()}/invitations`, {
    role_key: roleKey,
    project_ids: projectIds,
  });
  expect(inv.status).toBe(201);
  const ok = await call('POST', '/v1/invitations/accept', { invitation: inv.body.token }, auth);
  expect(ok.status).toBe(200);
  return { userId: person.userId, auth };
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  A = await seedSpace(db, 'dp11-create');
  ownerAuth = `Bearer ${signAccessToken(settings, A.userId)}`;
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
  });
  await server.ready();

  // 挂一个可写仓库以便手动建单
  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake',
    name: 'Fake',
    config: {},
    credential: { token: 'tok-1' },
  });
  expect(conn.status).toBe(201);
  const att = await call('POST', `${ws()}/repos/batch-attach`, {
    connector_id: conn.body.id,
    remote_ids: ['101'],
  });
  expect(att.status).toBe(201);
  const repoId = (att.body.items as { id: string }[])[0]!.id;
  const upd = await call('PATCH', `${ws()}/repos/${repoId}`, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });
  expect(upd.status).toBe(200);
}, 30_000);

afterAll(async () => {
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('DP11a 手动建单补字段与项目修复人列表（06 §17.1 第 1 条）', () => {
  it('可选修复人列表只含项目内有 core:tickets:review 的在职成员，且统计未结单数', async () => {
    const fixer = await invite('dp11-fixer', 'member', [A.projectId]);
    const adminNoReview = await invite('dp11-admin', 'ws_admin', [A.projectId]);
    const deniedFixer = await invite('dp11-denied', 'member', [A.projectId]);
    const outsider = await invite('dp11-outsider', 'member', []);

    // 给 deniedFixer 加上本项目的 core:tickets:review 拒绝规则
    const deny = await adminCall('POST', '/policies', {
      user_id: deniedFixer.userId,
      effect: 'deny',
      permission_key: 'core:tickets:review',
      project_id: A.projectId,
      expires_at: null,
    });
    expect(deny.status).toBe(201);

    const before = await call('GET', `${ws()}/projects/${A.projectId}/fixers`);
    expect(before.status).toBe(200);
    const ids = (before.body as unknown as ProjectFixerList).items.map((x) => x.user_id);
    expect(ids).toContain(A.userId);
    expect(ids).toContain(fixer.userId);
    expect(ids).not.toContain(adminNoReview.userId);
    expect(ids).not.toContain(deniedFixer.userId);
    expect(ids).not.toContain(outsider.userId);

    // 1. 传别人当修复人 + kind: requirement → 修复人是他，列表按「需求」筛能看到
    const reqTicket = await call('POST', `${ws()}/requests`, {
      text: '连点两次会导出两份文件',
      fields: {
        project_id: A.projectId,
        title: '给导出按钮加防抖',
        kind: 'requirement',
        assignee_user_id: fixer.userId,
      },
    });
    expect(reqTicket.status).toBe(201);
    const reqId = (reqTicket.body.ticket as { id: string }).id;

    const detail = (await call('GET', `${ws()}/tickets/${reqId}`)).body as unknown as TicketDetail;
    expect(detail.kind).toBe('requirement');
    expect(detail.assignees.map((a) => a.user_id)).toEqual([fixer.userId]);

    const onlyReq = await call('GET', `${ws()}/tickets?kind=requirement`);
    expect((onlyReq.body.items as { id: string }[]).map((x) => x.id)).toContain(reqId);
    const onlyBug = await call('GET', `${ws()}/tickets?kind=bug`);
    expect((onlyBug.body.items as { id: string }[]).map((x) => x.id)).not.toContain(reqId);

    // 固定三种：Bug 和需求都不是的记成「其他」，别的不收
    const other = await call('POST', `${ws()}/requests`, {
      text: '查一下对账脚本为什么每天跑两次',
      fields: { project_id: A.projectId, kind: 'other' },
    });
    expect(other.status).toBe(201);
    const onlyOther = await call('GET', `${ws()}/tickets?kind=other`);
    expect((onlyOther.body.items as { id: string }[]).map((x) => x.id)).toEqual([
      (other.body.ticket as { id: string }).id,
    ]);
    const unknown = await call('POST', `${ws()}/requests`, {
      text: '页面慢',
      fields: { project_id: A.projectId, kind: 'perf' },
    });
    expect(unknown.status).toBe(400);
    expect((await call('GET', `${ws()}/tickets?kind=perf`)).status).toBe(400);

    // 修复人手上未结单数 +1
    const after = (await call('GET', `${ws()}/projects/${A.projectId}/fixers`))
      .body as unknown as ProjectFixerList;
    expect(after.items.find((x) => x.user_id === fixer.userId)?.open_count).toBe(1);

    // 2. 不传 kind 和 assignee_user_id → 默认 bug、修复人是建单人
    const defTicket = await call('POST', `${ws()}/requests`, {
      text: '横向滚动后表头错位',
      fields: { project_id: A.projectId },
    });
    expect(defTicket.status).toBe(201);
    const defDetail = (
      await call('GET', `${ws()}/tickets/${(defTicket.body.ticket as { id: string }).id}`)
    ).body as unknown as TicketDetail;
    expect(defDetail.kind).toBe('bug');
    expect(defDetail.assignees.map((a) => a.user_id)).toEqual([A.userId]);

    // 3. 传不能修单的人（ws_admin 无 review 权限 / 被 deny / 看不到该项目）→ 422 ticket.assignee_not_fixer
    for (const badId of [adminNoReview.userId, deniedFixer.userId, outsider.userId]) {
      const bad = await call('POST', `${ws()}/requests`, {
        text: '非法修复人测试',
        fields: { project_id: A.projectId, assignee_user_id: badId },
      });
      expect(bad.status).toBe(422);
      expect(bad.body.code).toBe('ticket.assignee_not_fixer');
    }
  });
});
