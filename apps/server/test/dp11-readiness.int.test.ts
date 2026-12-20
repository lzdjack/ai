// Integration tests for projectReadiness and structured probe.notes (docs/06 §17.1 items 10, 16.8).
import {
  RUNNER_PATHS,
  type CodeSourceConnector,
  type ProjectReadiness,
} from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { probeRepo } from '../src/service/probe.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { runnerKeys } from './runner-rpc.ts';

const FILES: Record<string, Record<string, string>> = {
  // Backend / test_suite-only repo
  '1': {
    'package.json': JSON.stringify({
      scripts: { build: 'tsc -p .', test: 'vitest run' },
      devDependencies: { vitest: '5.1.0', typescript: '6.0.3' },
    }),
    'pnpm-lock.yaml': 'lockfileVersion: 9',
    'tsconfig.json': '{}',
  },
  // Frontend / browser_dist_replace repo
  '2': {
    'package.json': JSON.stringify({
      scripts: { build: 'vite build', test: 'vitest run' },
      dependencies: { react: '19.3.1' },
      devDependencies: { vite: '8.3.8', vitest: '5.1.0' },
    }),
    'pnpm-lock.yaml': 'lockfileVersion: 9',
    'index.html': '<div id="root"></div>',
  },
};

const fakeGit: CodeSourceConnector = {
  manifest: {
    id: 'connector-readiness-fake',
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
      visible_repo_count: 2,
    };
  },
  async listRepos() {
    return {
      items: ['1', '2'].map((id) => ({
        remote_id: id,
        path: id === '1' ? 'org/sdk-lib' : 'org/web-app',
        name: id === '1' ? 'sdk-lib' : 'web-app',
        description: null,
        default_branch: 'main',
        clone_url: `http://fake.local/org/${id}.git`,
        web_url: null,
      })),
      has_more: false,
    };
  },
  async getRepo(_c, _k, id) {
    return {
      remote_id: id,
      path: id === '1' ? 'org/sdk-lib' : 'org/web-app',
      name: id === '1' ? 'sdk-lib' : 'web-app',
      description: null,
      default_branch: 'main',
      clone_url: `http://fake.local/org/${id}.git`,
      web_url: null,
    };
  },
  async readFile(_c, _k, id, file) {
    return FILES[id]?.[file] ?? null;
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

describe('DP11d projectReadiness 与结构化 probe.notes', () => {
  let tdb: TestDb;
  let db: Db;
  let space: Space;
  let app: ReturnType<typeof buildApp>;
  let token: string;

  const { settings: accounts } = testAccounts();

  beforeAll(async () => {
    tdb = await createTestDb();
    db = createDb(tdb.appUrl);
    space = await seedSpace(db, 'dp11ready');
    token = signAccessToken(accounts, space.userId);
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
  async function call<T = unknown>(method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) {
    const r = await app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      payload: body as never,
    });
    return { status: r.statusCode, body: r.json() as T };
  }

  it('probeRepo 输出结构化 { code, params } 说明而非英文原始句', async () => {
    const noPkg = await probeRepo(async () => null, 'main');
    expect(noPkg.notes).toEqual([{ code: 'probe.no_package_json' }]);

    const web = await probeRepo(async (p) => FILES['2']![p] ?? null, 'main');
    expect(web.settings.verify_strategy).toBe('browser_dist_replace');
    expect(web.notes.every((n) => typeof n.code === 'string' && n.code.startsWith('probe.'))).toBe(
      true,
    );
    expect(web.notes.some((n) => n.code === 'probe.verify_browser')).toBe(true);
  });

  it('只跑测试的仓库 + 单主干流程不要求测试环境；有合回主分支且没发布执行器时 release_runner 缺；页面验证仓库要求测试环境', async () => {
    // Connect fake code source and attach both repos
    const conn = await call<{ id: string }>('POST', `${ws()}/connectors`, {
      plugin_id: fakeGit.manifest.id,
      name: 'fake',
      config: {},
      credential: { token: 'ok' },
    });
    expect(conn.status).toBe(201);
    const attached = await call<{ items: { id: string; remote_repo_id: string }[] }>(
      'POST',
      `${ws()}/repos/batch-attach`,
      { connector_id: conn.body.id, remote_ids: ['1', '2'] },
    );
    expect(attached.status).toBe(201);
    const sdkRepo = attached.body.items.find((x) => x.remote_repo_id === '1')!;
    const webRepo = attached.body.items.find((x) => x.remote_repo_id === '2')!;

    // 1. Make sdk-lib writable (auto-creates its project) and switch workflow to single_trunk (no test release)
    const sdkUp = await call<{
      project_id: string;
      probe: { notes: { code: string }[] };
    }>('PATCH', `${ws()}/repos/${sdkRepo.id}`, { access_mode: 'read_write' });
    expect(sdkUp.status).toBe(200);
    const sdkProject = sdkUp.body.project_id;
    expect(sdkUp.body.probe.notes.length).toBeGreaterThan(0);
    expect(sdkUp.body.probe.notes.every((n) => n.code.startsWith('probe.'))).toBe(true);

    const wf0 = await call<{ rev: number }>('GET', `${ws()}/projects/${sdkProject}/workflow`);
    const presetRes = await call('POST', `${ws()}/projects/${sdkProject}/workflow/preset`, {
      preset_key: 'single_trunk',
      rev: wf0.body.rev,
    });
    expect(presetRes.status).toBe(200);
    const wf1 = await call<{ rev: number }>('GET', `${ws()}/projects/${sdkProject}/workflow`);
    const pub = await call('POST', `${ws()}/projects/${sdkProject}/workflow/publish`, {
      rev: wf1.body.rev,
    });
    expect(pub.status).toBe(200);

    // Check readiness for sdk-lib (test_suite + single_trunk, no release runner yet)
    const r1 = await call<ProjectReadiness>('GET', `${ws()}/projects/${sdkProject}/readiness`);
    expect(r1.status).toBe(200);
    const byKey = (r: ProjectReadiness) => Object.fromEntries(r.items.map((i) => [i.key, i]));
    const m1 = byKey(r1.body);
    expect(m1.code).toMatchObject({ ok: true, required: true });
    expect(m1.build).toMatchObject({ ok: true, required: true });
    expect(m1.test_env).toMatchObject({ ok: false, required: false });
    expect(m1.release_runner).toMatchObject({ ok: false, required: true });
    expect(r1.body.ready).toBe(false);

    // 2. Make web-app writable (browser_dist_replace -> requires test_env even on single_trunk!)
    const webUp = await call<{ project_id: string }>('PATCH', `${ws()}/repos/${webRepo.id}`, {
      access_mode: 'read_write',
    });
    const webProject = webUp.body.project_id;
    const wfW0 = await call<{ rev: number }>('GET', `${ws()}/projects/${webProject}/workflow`);
    await call('POST', `${ws()}/projects/${webProject}/workflow/preset`, {
      preset_key: 'single_trunk',
      rev: wfW0.body.rev,
    });
    const wfW1 = await call<{ rev: number }>('GET', `${ws()}/projects/${webProject}/workflow`);
    await call('POST', `${ws()}/projects/${webProject}/workflow/publish`, { rev: wfW1.body.rev });

    const rWeb = await call<ProjectReadiness>('GET', `${ws()}/projects/${webProject}/readiness`);
    const mWeb = byKey(rWeb.body);
    expect(mWeb.test_env).toMatchObject({ ok: false, required: true });
    expect(rWeb.body.ready).toBe(false);

    // Add a test_gate environment to webProject -> test_env becomes ok
    const envRes = await call('POST', `${ws()}/projects/${webProject}/environments`, {
      env_code: 'test',
      env_tier: 'test_gate',
      name: '测试环境',
      entry_url: 'http://test.local',
    });
    expect(envRes.status).toBe(201);

    // 3. Register a `--role release` executor -> release_runner becomes ok, both projects become ready
    const enroll = await withWorkspaceTx(
      db,
      { userId: space.userId, workspaceId: space.workspaceId },
      (tx, ctx) => issueEnrollToken(tx, ctx, { name: 'rel-box', roles: ['release'] }),
    );
    const reg = await app.inject({
      method: 'POST',
      url: RUNNER_PATHS.registerRunner,
      payload: {
        enroll_token: enroll.token,
        ...runnerKeys('release_exec').fields,
      },
    });
    expect(reg.statusCode).toBe(200);

    const r1After = await call<ProjectReadiness>('GET', `${ws()}/projects/${sdkProject}/readiness`);
    expect(r1After.body.ready).toBe(true);
    expect(byKey(r1After.body).release_runner).toMatchObject({ ok: true, required: true });

    const rWebAfter = await call<ProjectReadiness>(
      'GET',
      `${ws()}/projects/${webProject}/readiness`,
    );
    expect(rWebAfter.body.ready).toBe(true);
    expect(byKey(rWebAfter.body).test_env).toMatchObject({ ok: true, required: true });
  });
});
