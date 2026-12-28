// Connectors, repositories and credential envelopes (docs/06 §2.10, §10.3; 07 P3). A scripted code
// source stands in for GitLab (no network); the executor side is a real X25519 key pair.
import crypto from 'node:crypto';
import {
  RUNNER_PATHS,
  type CodeSourceConnector,
  type CredentialEnvelope,
  type HealthCheckResponse,
  type HeartbeatResponse,
  type StepAssignment,
} from '@cloudcraft/core-protocol';
import { openFromServer } from '@cloudcraft/core-protocol/envelope';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { users, workspaceMembers, roleBindings, roles } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { projectRepoGraph } from '../src/service/source-service.ts';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { rpc, runnerKeys } from './runner-rpc.ts';
import { newTicket } from './new-ticket.ts';

const TOKEN = 'glpat-super-secret-91d0';
const FILES: Record<string, Record<string, string>> = {
  '11': {
    'package.json': JSON.stringify({
      scripts: { build: 'tsc -p . && vite build', test: 'vitest run' },
      dependencies: { react: '19.3.1', '@demo/lib': 'link:../demo-lib' },
      devDependencies: { vite: '8.3.8', vitest: '5.1.0', typescript: '6.0.3' },
    }),
    'pnpm-lock.yaml': 'lockfileVersion: 9',
    'tsconfig.json': '{}',
    'index.html': '<div id="root"></div>',
  },
  '12': {
    'package.json': JSON.stringify({
      scripts: { build: 'tsc -p .', test: 'vitest run' },
      devDependencies: { vitest: '5.1.0', typescript: '6.0.3' },
    }),
    'pnpm-lock.yaml': 'lockfileVersion: 9',
    'tsconfig.json': '{}',
  },
};
const REPOS = { '11': 'demo/demo-web', '12': 'demo/demo-lib' } as Record<string, string>;
const fake: CodeSourceConnector = {
  manifest: {
    id: 'connector-fake',
    name: 'Fake',
    category: 'code_source',
    configSchema: {} as never,
    authSchema: {} as never,
  },
  async verify(_c, cred) {
    const ok = cred.token === TOKEN;
    return {
      ok,
      latency_ms: 1,
      identity: ok ? '@cc-bot' : null,
      scopes: [],
      has_merge_perm: false,
      visible_repo_count: ok ? 2 : null,
      ...(ok ? {} : { error_raw: '401' }),
    };
  },
  async listRepos() {
    return { items: Object.keys(REPOS).map((id) => this.toRepo(id)), has_more: false };
  },
  async getRepo(_c, _k, id) {
    return this.toRepo(id);
  },
  async readFile(_c, cred, id, p) {
    if (cred.token !== TOKEN) throw new Error('401');
    return FILES[id]?.[p] ?? null;
  },
  listBranches: async (_c, cred, _id, q) => {
    if (cred.token !== TOKEN) throw new Error('401');
    return [
      { name: 'main', commit: 'a'.repeat(40), default: true, protected: true },
      { name: 'test', commit: 'b'.repeat(40), default: false, protected: false },
      { name: 'fix/M-1', commit: 'c'.repeat(40), default: false, protected: false },
    ].filter((b) => !q.search || b.name.includes(q.search));
  },
  branchHead: async () => null,
  gitAuth: (cred) => ({ header: 'Authorization', value: `Bearer ${String(cred.token)}` }),
  // merges and MRs belong to the delivery segment (delivery.int.test.ts)
  openMergeRequest: () => Promise.reject(new Error('not used here')),
  getMergeRequest: () => Promise.reject(new Error('not used here')),
  mergeMergeRequest: () => Promise.reject(new Error('not used here')),
  closeMergeRequest: () => Promise.resolve(),
  deleteBranch: () => Promise.resolve(),
  isAncestor: () => Promise.resolve(false),
  toRepo(id: string) {
    return {
      remote_id: id,
      path: REPOS[id]!,
      name: REPOS[id]!.split('/')[1]!,
      description: null,
      default_branch: 'main',
      clone_url: `http://git.test/${REPOS[id]}.git`,
      web_url: null,
    };
  },
} as CodeSourceConnector & {
  toRepo(
    id: string,
  ): ReturnType<CodeSourceConnector['getRepo']> extends Promise<infer R> ? R : never;
};

let t: TestDb;
let db: Db;
let A: Space;
let server: ReturnType<typeof buildApp>;
/** superuser: reads across RLS to check what is stored */
let su: pg.Client;
const { settings } = testAccounts();
const sources = testSources(new Map([['connector-fake', fake]]));
let owner = '';
let member = '';

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'src-a');
  server = buildApp({ db, runner: { leaseSeconds: 30, pollMs: 100 }, accounts: settings, sources });
  owner = signAccessToken(settings, A.userId);
  const [m] = await db.orm
    .insert(users)
    .values({ email: 'member@src.test', displayName: 'M' })
    .returning();
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    await insertRow(tx, ctx, workspaceMembers, { userId: m!.id });
    const [r] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    await insertRow(tx, ctx, roleBindings, {
      userId: m!.id,
      roleId: r!.id,
      scopeType: 'workspace',
    });
  });
  member = signAccessToken(settings, m!.id);
});
afterAll(async () => {
  await su?.end();
  await server?.close();
  await db?.close();
  await t?.drop();
});

async function call(method: string, url: string, token?: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: token ? { authorization: token.startsWith('Runner') ? token : `Bearer ${token}` } : {},
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;

/** Enrolls an executor with a real X25519 key pair: its auth header and private key. */
async function enrollRunner(name: string) {
  const keys = runnerKeys();
  const { token } = await withWorkspaceTx(
    db,
    { userId: A.userId, workspaceId: A.workspaceId },
    (tx, ctx) => issueEnrollToken(tx, ctx, { name }),
  );
  const reg = await call('POST', RUNNER_PATHS.registerRunner, undefined, {
    enroll_token: token,
    ...keys.fields,
  });
  return {
    id: reg.body.runner_id as string,
    auth: `Runner ${reg.body.runner_id}:${keys.secret}`,
    pem: keys.execKey,
  };
}

describe('连接器、仓库与凭据信封（P3）', () => {
  let connectorId = '';
  let web = '';
  let lib = '';
  let project = '';
  let flow = '';

  it('连接器：鉴权不通不保存；保存后库里只有密文，接口只回打码提示；成员角色不能管连接器', async () => {
    const bad = await call('POST', `${ws()}/connectors`, owner, {
      plugin_id: 'connector-fake',
      name: 'GL',
      config: {},
      credential: { token: 'wrong' },
    });
    expect([bad.status, bad.body.code]).toEqual([400, 'connector.verify_failed']);
    const byMember = await call('POST', `${ws()}/connectors/verify`, member, {
      plugin_id: 'connector-fake',
      config: {},
      credential: { token: TOKEN },
    });
    expect(byMember.status).toBe(403);
    const ok = await call('POST', `${ws()}/connectors`, owner, {
      plugin_id: 'connector-fake',
      name: 'GL',
      config: { base_url: 'http://git.test' },
      credential: { token: TOKEN },
    });
    expect(ok.status).toBe(201);
    connectorId = ok.body.id as string;
    expect(ok.body.credential_hint).toBe('•••• 91d0');
    const stored = await su.query('select ciphertext, wrapped_dek from secret_items');
    expect(JSON.stringify(stored.rows)).not.toContain(TOKEN);
    const list = await call('GET', `${ws()}/connectors`, owner);
    expect(JSON.stringify(list.body)).not.toContain(TOKEN);
  });

  it('仓库：挑进来默认仅查看；改成可修改后自动建项目并探测，互相 link 的仓自动并进同一个项目，也能移到别的项目；人工覆盖不被重新探测冲掉，可还原', async () => {
    const attached = await call('POST', `${ws()}/repos/batch-attach`, owner, {
      connector_id: connectorId,
      remote_ids: ['11', '12'],
    });
    const items = attached.body.items as { id: string; path: string; access_mode: string }[];
    expect(items.map((r) => [r.path, r.access_mode])).toEqual([
      ['demo/demo-lib', 'read_only'],
      ['demo/demo-web', 'read_only'],
    ]);
    web = items.find((r) => r.path.endsWith('web'))!.id;
    lib = items.find((r) => r.path.endsWith('lib'))!.id;
    // the name is taken by another project of the space: the new one is named after the repo's path
    const other = (
      await su.query<{ id: string }>(
        `insert into projects (workspace_id, name, slug) values ($1, 'demo-web', 'demo-web') returning id`,
        [A.workspaceId],
      )
    ).rows[0]!.id;
    const rw = await call('PATCH', `${ws()}/repos/${web}`, owner, { access_mode: 'read_write' });
    expect(rw.body).toMatchObject({
      access_mode: 'read_write',
      probe: { state: 'done' },
      settings: {
        package_manager: 'pnpm',
        build_command: 'pnpm build',
        test_command: 'pnpm exec vitest run',
        typecheck_command: 'pnpm exec tsc -p . --noEmit',
        dist_dir: 'dist',
        verify_strategy: 'browser_dist_replace',
        asset_url_patterns: ['/assets/'],
      },
    });
    project = rw.body.project_id as string;
    expect(project).not.toBe(other);
    const slug = await su.query<{ slug: string; name: string }>(
      'select slug, name from projects where id = $1',
      [project],
    );
    // named after the whole path, so the two read apart in the pickers
    expect(slug.rows[0]).toEqual({ slug: 'demo-demo-web', name: 'demo/demo-web' });
    // demo-web links to demo-lib (link:../demo-lib): they only build together, so demo-lib made
    // writable joins demo-web's project instead of one of its own
    const libRw = await call('PATCH', `${ws()}/repos/${lib}`, owner, {
      access_mode: 'read_write',
    });
    expect(libRw.body).toMatchObject({
      project_id: project,
      settings: { verify_strategy: 'test_suite', build_command: 'pnpm build' },
    });
    // it can still be moved to another project of the space, and back
    const moved = await call('PATCH', `${ws()}/repos/${lib}`, owner, { project_id: other });
    expect(moved.body.project_id).toBe(other);
    await call('PATCH', `${ws()}/repos/${lib}`, owner, { project_id: project });
    // another group's demo-lib: the link means the one already there, so it gets a project of its own
    REPOS['31'] = 'other/demo-lib';
    FILES['31'] = FILES['12']!;
    try {
      const again = await call('POST', `${ws()}/repos/batch-attach`, owner, {
        connector_id: connectorId,
        remote_ids: ['31'],
      });
      const twin = (again.body.items as { id: string }[])[0]!.id;
      const own = await call('PATCH', `${ws()}/repos/${twin}`, owner, {
        access_mode: 'read_write',
      });
      expect(own.status).toBe(200);
      expect(own.body.project_id).toBeTruthy();
      expect(own.body.project_id).not.toBe(project);
      // somebody puts the two together: each its own folder, the link still means the one there first
      const plan = async () => {
        const g = await withWorkspaceTx(
          db,
          { userId: A.userId, workspaceId: A.workspaceId },
          (tx) => projectRepoGraph(tx, project),
        );
        return { names: g.specs.map((x) => [x.id, x.name]), web: g.links[web] };
      };
      const move = (id: string, to: unknown) =>
        call('PATCH', `${ws()}/repos/${id}`, owner, { project_id: to });
      expect((await move(twin, project)).status).toBe(200);
      expect(await plan()).toEqual({
        names: [
          [lib, 'demo-lib'],
          [web, 'demo-web'],
          [twin, 'other-demo-lib'],
        ],
        web: [lib],
      });
      // one that left and came back is the later one now
      await move(twin, own.body.project_id);
      await su.query(
        `update repo_targets set created_at = now() - interval '1 year' where repo_id = $1`,
        [twin],
      );
      await move(twin, project);
      expect((await plan()).names).toContainEqual([twin, 'other-demo-lib']);
      expect((await call('DELETE', `${ws()}/repos/${twin}`, owner)).status).toBe(200);
    } finally {
      delete REPOS['31'];
      delete FILES['31'];
    }

    const over = await call('PATCH', `${ws()}/repos/${web}`, owner, {
      settings: { build_command: 'pnpm run build:ci' },
    });
    expect(over.body).toMatchObject({
      manual_overrides: ['build_command'],
      settings: { build_command: 'pnpm run build:ci' },
      detected: { build_command: 'pnpm build' },
    });
    const reprobed = await call('POST', `${ws()}/repos/${web}/probe`, owner);
    expect((reprobed.body.settings as Record<string, unknown>).build_command).toBe(
      'pnpm run build:ci',
    );
    const reset = await call('PATCH', `${ws()}/repos/${web}`, owner, {
      reset_overrides: ['build_command'],
    });
    expect(reset.body).toMatchObject({
      manual_overrides: [],
      settings: { build_command: 'pnpm build' },
    });
    expect(
      (await call('PATCH', `${ws()}/repos/${web}`, member, { access_mode: 'read_only' })).status,
    ).toBe(403);
  });

  it('编辑连接器：令牌留空沿用原密文、填新值验证通过才覆盖；还有仓库在用时不能停用或删除；远端分支下拉', async () => {
    const epoch = async () =>
      (
        await su.query(
          'select s.key_epoch from secret_items s join connectors c on c.secret_id = s.id where c.id = $1',
          [connectorId],
        )
      ).rows[0].key_epoch as number;
    const before = await epoch();
    const bad = await call('PATCH', `${ws()}/connectors/${connectorId}`, owner, {
      credential: { token: 'wrong' },
    });
    expect([bad.status, bad.body.code]).toEqual([400, 'connector.verify_failed']);
    const blank = await call('PATCH', `${ws()}/connectors/${connectorId}`, owner, {
      name: '公司 GitLab',
      config: { base_url: 'http://git2.test' },
      credential: { token: '' },
    });
    expect(blank.body).toMatchObject({
      name: '公司 GitLab',
      config: { base_url: 'http://git2.test' },
      credential_hint: '•••• 91d0',
      verify: { ok: true },
    });
    expect(await epoch()).toBe(before);
    await call('PATCH', `${ws()}/connectors/${connectorId}`, owner, {
      credential: { token: TOKEN },
    });
    expect(await epoch()).toBe(before + 1);
    expect(
      (await call('PATCH', `${ws()}/connectors/${connectorId}`, member, { name: 'x' })).status,
    ).toBe(403);

    const off = await call('PATCH', `${ws()}/connectors/${connectorId}`, owner, {
      status: 'disabled',
    });
    expect([off.status, off.body.code]).toEqual([409, 'connector.in_use']);
    expect((off.body.data as { repos: string[] }).repos).toEqual([
      'demo/demo-lib',
      'demo/demo-web',
    ]);
    const del = await call('DELETE', `${ws()}/connectors/${connectorId}`, owner);
    expect([del.status, del.body.code]).toEqual([409, 'connector.in_use']);

    // an unused connector can be disabled (and then not browsed) and deleted
    const spare = await call('POST', `${ws()}/connectors`, owner, {
      plugin_id: 'connector-fake',
      name: '备用',
      config: {},
      credential: { token: TOKEN },
    });
    const spareId = spare.body.id as string;
    expect(
      (await call('PATCH', `${ws()}/connectors/${spareId}`, owner, { status: 'disabled' })).body
        .status,
    ).toBe('disabled');
    const browse = await call('GET', `${ws()}/connectors/${spareId}/remote-repos`, owner);
    expect([browse.status, browse.body.code]).toEqual([409, 'connector.disabled']);
    expect((await call('DELETE', `${ws()}/connectors/${spareId}`, owner)).status).toBe(200);
    const names = (
      (await call('GET', `${ws()}/connectors`, owner)).body.items as { id: string }[]
    ).map((c) => c.id);
    expect(names).toEqual([connectorId]);

    const all = await call('GET', `${ws()}/repos/${web}/branches`, owner);
    expect((all.body.items as { name: string; default: boolean }[]).map((b) => b.name)).toEqual([
      'main',
      'test',
      'fix/M-1',
    ]);
    const some = await call('GET', `${ws()}/repos/${web}/branches?q=te`, owner);
    expect((some.body.items as { name: string }[]).map((b) => b.name)).toEqual(['test']);
  });

  it('试构建：按依赖顺序把项目的仓排进执行计划，只带凭据引用不带凭据', async () => {
    const r = await call('POST', `${ws()}/projects/${project}/trial-build`, owner);
    expect(r.status).toBe(202);
    flow = r.body.flow_id as string;
    const plan = (await su.query('select plan from flow_instances where id = $1', [flow])).rows[0]
      .plan;
    expect(plan.repos.map((x: { name: string }) => x.name)).toEqual(['demo-lib', 'demo-web']);
    expect(plan.repos.every((x: { credential_ref?: string }) => x.credential_ref)).toBe(true);
    expect(JSON.stringify(plan)).not.toContain(TOKEN);
  });

  it('仓库：持有租约的执行器只拿到经服务端代理的短期令牌，仓库凭据不出服务端；不在本步的仓库、租约丢了的都拿不到', async () => {
    const keys = runnerKeys();
    const { token } = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx, ctx) => issueEnrollToken(tx, ctx, { name: 'r1' }),
    );
    const reg = await call('POST', RUNNER_PATHS.registerRunner, undefined, {
      enroll_token: token,
      ...keys.fields,
    });
    const auth = `Runner ${reg.body.runner_id}:${keys.secret}`;
    const hb = (await rpc(server, auth, 'heartbeatAndPoll', { free_slots: 1, leases: [] }))
      .body as unknown as HeartbeatResponse;
    const step = hb.assigned.find((s) => s.flow_instance_id === flow) as StepAssignment;
    const lease = {
      work_item_id: step.work_item_id,
      lease_token: step.lease_token,
      fence: step.fence,
    };
    const repo = step.repos[1]!;

    const got = await rpc(server, auth, 'fetchGitAccess', { ...lease, repo_id: repo.id });
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({
      mode: 'proxy',
      path: `${RUNNER_PATHS.git}/${repo.id}`,
      header: expect.stringMatching(/^Authorization: Bearer \S+$/),
    });
    expect(JSON.stringify(got.body)).not.toContain(TOKEN);
    // the credential itself is no longer handed out for a repository
    const old = await rpc(server, auth, 'fetchCredential', {
      ...lease,
      secret_id: repo.credential_ref!,
    });
    expect([old.status, old.body.code]).toEqual([403, 'runner.credential_not_in_step']);

    const notInStep = await rpc(server, auth, 'fetchGitAccess', {
      ...lease,
      repo_id: crypto.randomUUID(),
    });
    expect([notInStep.status, notInStep.body.code]).toEqual([403, 'runner.repo_not_in_step']);
    const wrongLease = await rpc(server, auth, 'fetchGitAccess', {
      ...lease,
      repo_id: repo.id,
      lease_token: crypto.randomUUID(),
    });
    expect(wrongLease.status).toBe(409);
    // nothing secret left the server
    expect((await su.query('select runner_id from secret_deliveries')).rows).toEqual([]);
  });
  describe('环境账号与体检（P3b-3）', () => {
    const PASSWORD = 'env-pass-7c1e9a';
    let env = '';
    let account = '';
    let runner: Awaited<ReturnType<typeof enrollRunner>>;
    /** the env_login step of a flow, leased to the test executor */
    const stepOf = async (flowId: string) => {
      const hb = (
        await rpc(server, runner.auth, 'heartbeatAndPoll', {
          free_slots: 8,
          leases: [],
        })
      ).body as unknown as HeartbeatResponse;
      return hb.assigned.find((x) => x.flow_instance_id === flowId) as StepAssignment;
    };
    const secretOf = async (step: StepAssignment, ref: string) => {
      const got = await rpc(server, runner.auth, 'fetchCredential', {
        work_item_id: step.work_item_id,
        lease_token: step.lease_token,
        fence: step.fence,
        secret_id: ref,
      });
      expect(got.status).toBe(200);
      return openFromServer(runner.pem, got.body as unknown as CredentialEnvelope).secret;
    };
    const finish = (step: StepAssignment, output: Record<string, unknown>) =>
      rpc(server, runner.auth, 'completeRoundStep', {
        work_item_id: step.work_item_id,
        lease_token: step.lease_token,
        fence: step.fence,
        outcome: 'done',
        output,
      });

    it('登记账号：密码要账号名；保存后库里只有密文、接口不回任何密码；成员不能登记', async () => {
      runner = await enrollRunner('r-env');
      const e = await call('POST', `${ws()}/projects/${project}/environments`, owner, {
        env_code: 'test',
        name: '测试环境',
        env_tier: 'test_gate',
        entry_url: 'http://env.test/',
      });
      env = e.body.id as string;
      const url = `${ws()}/projects/${project}/environments/${env}/accounts`;
      const body = {
        role_name: '普通员工',
        credential_type: 'password',
        account_name: 'emp_test01',
        secret: PASSWORD,
        data_permission: 'read_write',
      };
      const noName = await call('POST', url, owner, { ...body, account_name: undefined });
      expect([noName.status, noName.body.code]).toEqual([400, 'env_account.name_required']);
      // 不在这个项目里，看不到它
      expect((await call('POST', url, member, body)).status).toBe(404);
      const ok = await call('POST', url, owner, body);
      expect(ok.status).toBe(201);
      account = (ok.body.account as { id: string }).id;
      expect(ok.body.account).toMatchObject({
        account_name: 'emp_test01',
        hint: '',
        login: { state: 'unchecked' },
      });
      expect(JSON.stringify(ok.body)).not.toContain(PASSWORD);
      const stored = await su.query(
        'select s.ciphertext, s.credential_class from secret_items s join env_accounts a on a.secret_id = s.id',
      );
      expect(stored.rows[0].credential_class).toBe('workspace_secret');
      expect(JSON.stringify(stored.rows)).not.toContain(PASSWORD);
      const plan = (
        await su.query('select plan from flow_instances where id = $1', [ok.body.flow_id])
      ).rows[0].plan;
      expect(JSON.stringify(plan)).not.toContain(PASSWORD);
      expect(
        JSON.stringify((await call('GET', `${ws()}/projects/${project}/env-accounts`, owner)).body),
      ).not.toContain(PASSWORD);

      // the Bot signs in: only the executor holding the step opens the password; the result lands on the account
      const step = await stepOf(ok.body.flow_id as string);
      const target = (step.config.targets as { credential_ref: string; account_id: string }[])[0]!;
      expect(target.account_id).toBe(account);
      expect(await secretOf(step, target.credential_ref)).toBe(PASSWORD);
      const done = await finish(step, {
        results: [
          {
            credential_ref: target.credential_ref,
            account_id: crypto.randomUUID(),
            state: 'ok',
            opened: true,
            identity: '张三 · 研发部',
            ms: 900,
          },
        ],
      });
      expect(done.status).toBe(200);
      const list = await call('GET', `${ws()}/projects/${project}/env-accounts`, owner);
      expect((list.body.items as unknown[])[0]).toMatchObject({
        id: account,
        login: { state: 'ok', identity: '张三 · 研发部' },
      });
    });

    it('Cookie 账号：不用填账号名，过期时间从 Cookie 里读；Bot 认出的人当账号名；读不出 Cookie 的不收', async () => {
      const url = `${ws()}/projects/${project}/environments/${env}/accounts`;
      const bad = await call('POST', url, owner, {
        role_name: '部门负责人',
        credential_type: 'cookie',
        secret: 'not a cookie',
        data_permission: 'read_only',
      });
      expect([bad.status, bad.body.code]).toEqual([400, 'env_account.cookie_unreadable']);
      const ok = await call('POST', url, owner, {
        role_name: '部门负责人',
        credential_type: 'cookie',
        secret: 'SESSION=6f2c9a81b; tita_uid=882041; Path=/; Expires=Sun, 27 Dec 2026 00:00:00 GMT',
        data_permission: 'read_only',
      });
      expect(ok.body.account).toMatchObject({
        account_name: null,
        login: { state: 'unchecked', expires_at: '2026-12-27T00:00:00.000Z' },
      });
      const step = await stepOf(ok.body.flow_id as string);
      const ref = (step.config.targets as { credential_ref: string }[])[0]!.credential_ref;
      expect(await secretOf(step, ref)).toContain('SESSION=6f2c9a81b');
      await finish(step, {
        results: [
          { credential_ref: ref, state: 'ok', opened: true, identity: '李娜 · 研发部', ms: 400 },
        ],
      });
      const row = (
        (await call('GET', `${ws()}/projects/${project}/env-accounts`, owner)).body.items as {
          id: string;
          account_name: string;
        }[]
      ).find((x) => x.id === (ok.body.account as { id: string }).id);
      expect(row?.account_name).toBe('李娜 · 研发部');
    });

    it('保存前试登录：不留账号，试完密文就销毁；换密码当场覆盖旧密文并重新试', async () => {
      const before = await su.query('select count(*)::int as n from env_accounts');
      const r = await call(
        'POST',
        `${ws()}/projects/${project}/environments/${env}/accounts/try`,
        owner,
        {
          role_name: '普通员工',
          credential_type: 'password',
          account_name: 'emp_test02',
          secret: 'try-only-pass-1',
          data_permission: 'read_only',
        },
      );
      expect(r.status).toBe(202);
      const step = await stepOf(r.body.flow_id as string);
      const ref = (step.config.targets as { credential_ref: string; account_id?: string }[])[0]!;
      expect(ref.account_id).toBeUndefined();
      expect(await secretOf(step, ref.credential_ref)).toBe('try-only-pass-1');
      await finish(step, {
        results: [
          {
            credential_ref: ref.credential_ref,
            state: 'failed',
            opened: true,
            error: 'the password was not accepted',
            ms: 700,
          },
        ],
      });
      const sec = await su.query(
        'select ciphertext, rotation_state from secret_items where id = $1',
        [ref.credential_ref],
      );
      expect(sec.rows[0]).toEqual({ ciphertext: null, rotation_state: 'revoked_purged' });
      expect((await su.query('select count(*)::int as n from env_accounts')).rows[0].n).toBe(
        before.rows[0].n,
      );

      const [{ secret_id: secretId, ciphertext: oldCipher }] = (
        await su.query(
          'select a.secret_id, s.ciphertext from env_accounts a join secret_items s on s.id = a.secret_id where a.id = $1',
          [account],
        )
      ).rows;
      const up = await call('PATCH', `${ws()}/projects/${project}/env-accounts/${account}`, owner, {
        secret: 'env-pass-rotated-2',
      });
      expect(up.body).toMatchObject({ account: { login: { state: 'unchecked' } } });
      expect(up.body.flow_id).toBeTruthy();
      const now = (await su.query('select ciphertext from secret_items where id = $1', [secretId]))
        .rows[0].ciphertext;
      expect(now).not.toBe(oldCipher);
    });

    it('体检：每个项目一次运行，先试登录全部账号再试构建；没探测的仓不排试构建', async () => {
      const r = await call('POST', `${ws()}/onboarding/health-check`, owner, {});
      expect(r.status).toBe(202);
      const body = r.body as unknown as HealthCheckResponse;
      expect(body.facts.environments).toEqual([
        expect.objectContaining({ id: env, name: '测试环境', accounts: 2 }),
      ]);
      expect(body.facts.repos).toMatchObject({ read_write: 2, read_only: 0 });
      const mine = body.flows.find((f) => f.project_id === project)!;
      const plan = (
        await su.query('select plan, kind from flow_instances where id = $1', [mine.flow_id])
      ).rows[0];
      expect(plan.kind).toBe('health_check');
      expect(plan.plan.nodes.map((n: { key: string }) => n.key)).toEqual([
        'env_login',
        'trial_build',
      ]);
      expect(plan.plan.nodes[0].config.targets).toHaveLength(2);
    });
  });

  describe('操作记录与回滚（P9a）', () => {
    type Item = { id: string; entity_type: string; restorable: boolean; block: string | null };
    const logs = async (q = '', token = owner) => {
      const r = await call('GET', `${ws()}/operation-logs${q}`, token);
      return r.body as { items: Item[]; deleted_count: number; recycle_keep_days: number };
    };
    const preview = async (id: string) =>
      (await call('GET', `${ws()}/operation-logs/${id}/restore-preview`, owner)).body as {
        changes: { field: string; restored: unknown; current: unknown }[];
        steps: { code: string }[];
        warnings: string[];
        state_digest: string;
      };
    const restore = async (id: string, digest: string, key?: string, token = owner) => {
      const res = await server.inject({
        method: 'POST',
        url: `${ws()}/operation-logs/${id}/restore`,
        payload: { state_digest: digest },
        headers: { authorization: `Bearer ${token}`, ...(key ? { 'idempotency-key': key } : {}) },
      });
      return { status: res.statusCode, body: res.json() as Record<string, unknown> };
    };
    const newConnector = async (name: string) =>
      (
        await call('POST', `${ws()}/connectors`, owner, {
          plugin_id: 'connector-fake',
          name,
          config: {},
          credential: { token: TOKEN },
        })
      ).body.id as string;
    const listed = async () =>
      ((await call('GET', `${ws()}/connectors`, owner)).body.items as { id: string }[]).map(
        (c) => c.id,
      );

    it('误删连接器：记下谁删、为什么，进「已删除 · 可恢复」；预览后恢复，同一键重放不重写，别人再恢复被拒', async () => {
      const c = await newConnector('误删的');
      const del = await call(
        'DELETE',
        `${ws()}/connectors/${c}?reason=${encodeURI('手滑')}`,
        owner,
      );
      expect(del.status).toBe(200);
      const eventId = del.body.event_id as string;
      const row = (
        await su.query(
          'select deleted_at, deleted_by, delete_reason, delete_batch_id from connectors where id = $1',
          [c],
        )
      ).rows[0];
      expect(row).toMatchObject({ deleted_by: A.userId, delete_reason: '手滑' });
      expect(row.deleted_at && row.delete_batch_id).toBeTruthy();
      expect(await listed()).not.toContain(c);

      const bin = await logs('?segment=deleted');
      expect(bin.items.find((x) => x.id === eventId)).toMatchObject({
        entity_type: 'connectors',
        restorable: true,
        block: null,
      });
      expect(bin.deleted_count).toBeGreaterThanOrEqual(1);
      expect(bin.recycle_keep_days).toBe(30);
      // a member reads the log but cannot restore
      expect((await logs('?segment=deleted', member)).items.map((x) => x.id)).toContain(eventId);

      const pv = await preview(eventId);
      expect(pv.steps).toEqual([{ code: 'undelete' }]);
      expect(pv.changes[0]).toMatchObject({ field: 'deleted_at', restored: null });
      expect(pv.state_digest).toHaveLength(64);
      expect((await restore(eventId, pv.state_digest, 'k-member', member)).status).toBe(403);
      expect((await restore(eventId, pv.state_digest)).body.code).toBe(
        'oplog.idempotency_key_required',
      );
      const stale = await restore(eventId, '0'.repeat(64), 'k1');
      expect([stale.status, stale.body.code]).toEqual([409, 'oplog.state_stale']);

      const ok = await restore(eventId, pv.state_digest, 'k1');
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ entity_type: 'connectors', entity_id: c });
      expect(await listed()).toContain(c);
      expect(
        (await su.query('select deleted_by, delete_batch_id from connectors where id = $1', [c]))
          .rows[0],
      ).toEqual({ deleted_by: null, delete_batch_id: null });
      const again = await restore(eventId, pv.state_digest, 'k1');
      expect(again.body.event_id).toBe(ok.body.event_id);
      const other = await restore(eventId, pv.state_digest, 'k2');
      expect([other.status, other.body.code]).toEqual([409, 'oplog.already_reverted']);
      const all = await logs();
      expect(all.items.find((x) => x.id === eventId)).toMatchObject({
        restorable: false,
        block: 'already_restored',
      });
      expect((await logs('?segment=deleted')).items.map((x) => x.id)).not.toContain(eventId);
      const restores = await su.query(
        'select count(*)::int as n from operation_reverts where target_event_id = $1',
        [eventId],
      );
      expect(restores.rows[0].n).toBe(1);
      await call('DELETE', `${ws()}/connectors/${c}`, owner);
    });

    it('凭据泄露：删除时销毁密文，恢复回来是停用的空壳、要重新填', async () => {
      const c = await newConnector('泄露的');
      const del = await call('DELETE', `${ws()}/connectors/${c}?purge_secret=true`, owner);
      const secret = (
        await su.query(
          'select s.ciphertext, s.wrapped_dek, s.rotation_state from secret_items s join connectors c on c.secret_id = s.id where c.id = $1',
          [c],
        )
      ).rows[0];
      expect(secret).toEqual({
        ciphertext: null,
        wrapped_dek: null,
        rotation_state: 'revoked_purged',
      });
      const eventId = del.body.event_id as string;
      const pv = await preview(eventId);
      expect(pv.warnings).toEqual(['secret_purged']);
      expect(pv.steps.map((x) => x.code)).toEqual(['undelete', 'needs_reauth']);
      expect((await restore(eventId, pv.state_digest, 'k-purged')).status).toBe(200);
      expect(
        (await su.query('select status, deleted_at from connectors where id = $1', [c])).rows[0],
      ).toEqual({ status: 'disabled', deleted_at: null });
      // what stays in the log never carries the secret
      const ev = await su.query(
        "select before_snapshot, after_snapshot from events where entity_type = 'secret_items'",
      );
      expect(JSON.stringify(ev.rows)).not.toMatch(/"ciphertext":"[^[]/);
      await call('DELETE', `${ws()}/connectors/${c}`, owner);
    });

    it('改坏配置：仓库的人工覆盖能写回改之前；工单只留记录、不能倒流', async () => {
      const bad = await call('PATCH', `${ws()}/repos/${web}`, owner, {
        settings: { build_command: 'pnpm run broken' },
      });
      expect(bad.body).toMatchObject({ manual_overrides: ['build_command'] });
      const change = (await logs()).items.find(
        (x) => x.entity_type === 'repo_targets' && x.restorable,
      ) as Item & { revert_mode: string; changed_fields: string[] };
      expect(change).toMatchObject({ revert_mode: 'restore_before' });
      expect(change.changed_fields).toContain('manual_overrides');
      const pv = await preview(change.id);
      expect(pv.changes).toEqual([
        {
          field: 'manual_overrides',
          restored: {},
          current: { build_command: 'pnpm run broken' },
        },
      ]);
      expect((await restore(change.id, pv.state_digest, 'k-repo')).status).toBe(200);
      const repo = (await call('GET', `${ws()}/repos`, owner)).body.items as {
        id: string;
        manual_overrides: string[];
        settings: { build_command: string };
      }[];
      expect(repo.find((r) => r.id === web)).toMatchObject({
        manual_overrides: [],
        settings: { build_command: 'pnpm build' },
      });
      // saving again without changing anything leaves no second entry
      const repoLogs = async () =>
        (await logs('?limit=100')).items.filter((x) => x.entity_type === 'repo_targets').length;
      const same = { settings: { build_command: 'pnpm run again' } };
      expect((await call('PATCH', `${ws()}/repos/${web}`, owner, same)).status).toBe(200);
      const once = await repoLogs();
      expect((await call('PATCH', `${ws()}/repos/${web}`, owner, same)).status).toBe(200);
      expect(await repoLogs()).toBe(once);

      await newTicket(
        db,
        { ...A, projectId: project },
        {
          title: '列表页白屏',
          body: '打开就白屏',
        },
      );
      const mine = (await logs()).items.filter((x) =>
        ['tickets', 'rounds', 'reviews', 'release_tasks'].includes(x.entity_type),
      );
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((x) => !x.restorable && x.block === 'record_only')).toBe(true);
      const tpv = await preview(mine[0]!.id);
      const refused = await restore(mine[0]!.id, tpv.state_digest, 'k-ticket');
      expect([refused.status, refused.body.code]).toEqual([409, 'oplog.not_restorable']);
    });

    it('默认只列人做的：流程步骤、证据、通知收起来只报条数，打开开关才列出', async () => {
      type L = {
        items: (Item & { system: boolean })[];
        system_count: { today: number; yesterday: number; earlier: number };
      };
      const read = async (q: string) =>
        (await call('GET', `${ws()}/operation-logs?limit=100${q}`, owner)).body as unknown as L;
      const people = await read('');
      expect(people.items.length).toBeGreaterThan(0);
      expect(people.items.some((x) => x.system)).toBe(false);
      expect(people.items.some((x) => x.entity_type === 'tickets')).toBe(true);
      const all = await read('&include_system=true');
      const system = all.items.filter((x) => x.system);
      expect(system.map((x) => x.entity_type)).toContain('flow_instances');
      const n = Object.values(people.system_count).reduce((a, b) => a + b, 0);
      expect(n).toBeGreaterThanOrEqual(system.length);
      expect(all.system_count).toEqual(people.system_count);
      // the reader's own midnight splits the days
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
      expect((await read(`&day_start=${tomorrow}`)).system_count).toMatchObject({ today: 0 });
    });

    it('移出仓库：还有没结束的工单在改它时不移出；移出后连同项目里的位置一起走、连接器不再算它在用，撤销一起回来；远端编号变了按路径认回原来那一行', async () => {
      type Repo = { id: string; path: string; project_id: string | null; remote_repo_id: string };
      const repoList = async () => (await call('GET', `${ws()}/repos`, owner)).body.items as Repo[];
      const before = (await repoList()).find((r) => r.id === web)!;
      expect(before.project_id).toBe(project);

      // the ticket opened above now has a round working on demo-web
      const tk = (
        await su.query<{ id: string; seq_no: number; round: string }>(
          `select t.id, t.seq_no, r.id as round from tickets t join rounds r on r.ticket_id = t.id
            where t.title = '列表页白屏' order by r.round_no desc limit 1`,
        )
      ).rows[0]!;
      await su.query(
        `insert into round_repo_slices (workspace_id, project_id, round_id, repo_id, branch, start_sha, head_sha)
         values ($1, $2, $3, $4, 'fix/1', 'a', 'b')`,
        [A.workspaceId, project, tk.round, web],
      );
      expect((await call('DELETE', `${ws()}/repos/${web}`, member)).status).toBe(403);
      const busy = await call('DELETE', `${ws()}/repos/${web}`, owner);
      expect([busy.status, busy.body.code]).toEqual([409, 'repo.in_use']);
      expect(busy.body.data).toMatchObject({ tickets: [tk.seq_no], n: 1 });
      expect(busy.body.message).toContain(`#${tk.seq_no}`);

      await su.query(`update tickets set status = 'done' where id = $1`, [tk.id]);
      const gone = await call('DELETE', `${ws()}/repos/${web}`, owner);
      expect(gone.status).toBe(200);
      expect((await repoList()).map((r) => r.path)).toEqual(['demo/demo-lib']);
      const targets = await su.query(
        'select deleted_at is not null as gone, delete_batch_id from repo_targets where repo_id = $1',
        [web],
      );
      const repoRow = await su.query('select delete_batch_id from repos where id = $1', [web]);
      expect(targets.rows.every((x) => x.gone)).toBe(true);
      expect(targets.rows[0].delete_batch_id).toBe(repoRow.rows[0].delete_batch_id);
      // the connector is no longer held by the removed repository
      const off = await call('PATCH', `${ws()}/connectors/${connectorId}`, owner, {
        status: 'disabled',
      });
      expect((off.body.data as { repos: string[] }).repos).toEqual(['demo/demo-lib']);
      expect((await call('DELETE', `${ws()}/repos/${web}`, owner)).status).toBe(404);

      // 撤销 brings the repository back in its project with its settings
      const id = gone.body.event_id as string;
      const back = await restore(id, (await preview(id)).state_digest, 'k-repo-undo');
      expect(back.status).toBe(200);
      expect((await repoList()).find((r) => r.id === web)).toMatchObject({
        project_id: project,
        settings: { build_command: 'pnpm run again' },
      });

      // demo-lib recreated on the platform under a new id: picking it again finds the same row
      REPOS['21'] = 'demo/demo-lib';
      try {
        const again = await call('POST', `${ws()}/repos/batch-attach`, owner, {
          connector_id: connectorId,
          remote_ids: ['21'],
        });
        expect((again.body.items as Repo[]).map((r) => [r.id, r.remote_repo_id])).toEqual([
          [lib, '21'],
        ]);
        expect((await repoList()).filter((r) => r.path === 'demo/demo-lib')).toHaveLength(1);
      } finally {
        delete REPOS['21'];
      }

      // removed, then picked again before anyone undid it: restoring the old row would make a
      // second demo-web, so the preview warns and the restore is refused
      const second = await call('DELETE', `${ws()}/repos/${web}`, owner);
      expect(second.status).toBe(200);
      const readded = await call('POST', `${ws()}/repos/batch-attach`, owner, {
        connector_id: connectorId,
        remote_ids: [before.remote_repo_id],
      });
      expect((readded.body.items as Repo[])[0]!.id).not.toBe(web);
      const sid = second.body.event_id as string;
      const pv = await preview(sid);
      expect(pv.warnings).toContain('key_conflict');
      const clash = await restore(sid, pv.state_digest, 'k-repo-clash');
      expect([clash.status, clash.body.code]).toEqual([409, 'oplog.key_conflict']);
      expect((await repoList()).filter((r) => r.path === before.path)).toHaveLength(1);
    });
  });
});
