// 代码来源（docs/06 §12.5，07 M2u-1、M2u-2）：内置的通用 Git 直接连一个真实的 Git 服务器（本机 git
// http-backend），拉分支、合并都是真的 git；绑定到一个 MCP 服务的仓库，服务补了的能力槽在服务上调，
// 没补的由内置 Git 用服务给的临时凭据做。命令发布的发布节点交给 Bot 执行器。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  KERNEL_GIT,
  SLOT_SCHEMAS,
  type CodeService,
  type CodeSourceConnector,
  type CodeSourceCheck,
  type ConnectorPlugin,
  type CustomPlugin,
  type ModuleRow,
  type RemoteBranch,
  type RemoteRepo,
  type RepoRow,
} from '@cloudcraft/core-protocol';
import { kernelCommand, kernelGit } from '@cloudcraft/kernel-git';
import { Value } from 'typebox/value';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  startGitHttp,
  startMcpCodeService,
  type GitHttpServer,
  type McpCodeService,
} from '../../../fixtures/mcp-code-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { workKindFor } from '../src/orchestrator/flow.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { opened } from '../src/service/source-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

/** real git over HTTP, a few fetches and pushes per test: slower than the default under a full run */
const GIT_TIMEOUT = 30_000;

/** 和集成服务一样：分支列表的参数不合能力槽契约就拒（07 DP13f，「再试一下」曾经每页要 500 个） */
const strict = (p: CodeSourceConnector): CodeSourceConnector => ({
  ...p,
  listBranches(config, credential, repo, q) {
    const args = { repo, ...(q.search ? { search: q.search } : {}), per_page: q.perPage };
    if (!Value.Check(SLOT_SCHEMAS['code.list_branches@1'][0], args))
      throw new Error('arguments do not fit code.list_branches@1');
    return p.listBranches(config, credential, repo, q);
  },
});

let t: TestDb;
let db: Db;
let A: Space;
let server: ReturnType<typeof buildApp>;
let git: GitHttpServer;
let svc: McpCodeService;
let owner = '';
const { settings } = testAccounts();
const sources = testSources(
  new Map<string, ConnectorPlugin>([
    [
      KERNEL_GIT,
      strict(kernelGit({ cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc-kgit-')) })),
    ],
    ['kernel.command', kernelCommand()],
  ]),
);
const plugins: PluginSettings = {
  hostUrl: 'http://127.0.0.1:9/v1/host',
  timeoutMs: 5000,
  attempts: 1,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 4000,
  stepAttempts: 1,
};

async function call(method: string, url: string, body?: unknown) {
  const r = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    headers: { authorization: `Bearer ${owner}` },
    ...(body === undefined ? {} : { payload: body as object }),
  });
  return { status: r.statusCode, body: r.json() as Record<string, unknown> };
}
async function ok<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await call(method, url, body);
  if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
/** the repository's connection as the core uses it (between transactions, like the services do) */
const conn = (connectorId: string) =>
  withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx) =>
    opened(tx, sources, connectorId),
  );

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  A = await seedSpace(db, 'codesrc-a');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  owner = signAccessToken(settings, A.userId);
  git = await startGitHttp();
  git.createRepo('okr/web', { test: 'master' });
  git.tokens.add('tok-1');
  svc = await startMcpCodeService({ token: 'svc-key', git });
});
afterAll(async () => {
  await server?.close();
  await db?.close();
  await svc?.close();
  await git?.close();
  await t?.drop();
});

let repoId = '';
let connectorId = '';

describe('通用 Git（内置）', () => {
  it(
    '接进来、换令牌、试连：分支直接从 Git 服务器读',
    async () => {
      const c = await ok<{ id: string }>('POST', '/connectors', {
        plugin_id: KERNEL_GIT,
        name: 'okr-web',
        config: { url: git.urlOf('okr/web') },
        credential: { token: 'tok-1' },
      });
      connectorId = c.id;
      const remote = await ok<{ items: RemoteRepo[] }>('GET', `/connectors/${c.id}/remote-repos`);
      expect(remote.items[0]).toMatchObject({
        default_branch: 'master',
        clone_url: git.urlOf('okr/web'),
      });
      const attached = await ok<{ items: RepoRow[] }>('POST', '/repos/batch-attach', {
        connector_id: c.id,
        remote_ids: [remote.items[0]!.remote_id],
      });
      repoId = attached.items[0]!.id;

      // a token the server does not take is not saved
      const bad = await call('PUT', `/repos/${repoId}/code-source`, {
        kind: 'git',
        url: git.urlOf('okr/web'),
        token: 'wrong',
      });
      expect(bad.status).toBeGreaterThanOrEqual(400);
      git.tokens.add('tok-2');
      const row = await ok<RepoRow>('PUT', `/repos/${repoId}/code-source`, {
        kind: 'git',
        url: git.urlOf('okr/web'),
        token: 'tok-2',
      });
      // its own connection is changed in place
      expect(row.connector_id).toBe(connectorId);
      git.tokens.delete('tok-1');
      const check = await ok<CodeSourceCheck>('POST', `/repos/${repoId}/code-source/check`);
      expect([check.ok, check.branches]).toEqual([true, 2]);
      const branches = await ok<{ items: RemoteBranch[] }>('GET', `/repos/${repoId}/branches`);
      expect(branches.items.map((b) => b.name).sort()).toEqual(['master', 'test']);
    },
    GIT_TIMEOUT,
  );

  it(
    '合并：源分支在审核期间变了就不合；没变就用合并提交合进目标分支，再推回去',
    async () => {
      const before = git.head('okr/web', 'test')!;
      // the fix: one commit on test, merged into master
      git.commit('okr/web', 'test', 'a.txt', 'shared change');
      const testHead = git.head('okr/web', 'test')!;
      expect(testHead).not.toBe(before);
      const o = await conn(connectorId);
      const remote = String(o.config.url);
      const target = 'master';
      const source = 'test';
      const mr = await o.plugin.openMergeRequest(o.config, o.credential, remote, {
        source,
        target,
        title: 'fix',
        description: '',
      });
      expect(mr.state).toBe('open');
      await expect(
        o.plugin.mergeMergeRequest(o.config, o.credential, remote, mr.iid, {
          expected_sha: before,
          message: 'merge fix',
        }),
      ).rejects.toMatchObject({ reason: 'head_changed' });
      const merged = await o.plugin.mergeMergeRequest(o.config, o.credential, remote, mr.iid, {
        expected_sha: testHead,
        message: 'merge fix',
      });
      expect(merged.state).toBe('merged');
      expect(git.head('okr/web', 'master')).toBe(merged.merge_sha);
      expect(git.parents('okr/web', merged.merge_sha!)).toHaveLength(2);
      expect(
        await o.plugin.isAncestor(o.config, o.credential, remote, testHead, merged.merge_sha!),
      ).toBe(true);
    },
    GIT_TIMEOUT,
  );
});

describe('接入的服务（能力槽）', () => {
  let moduleId = '';

  it('登记：补能力槽的工具不进按钮和助手；能当代码来源的服务列出来，带它补了哪些槽', async () => {
    const p = await ok<CustomPlugin>('POST', '/own-plugins/mcp', {
      url: svc.url,
      who: 'shared',
      how: 'token',
      token: 'svc-key',
      name: '公司代码平台',
      look: 'service',
      place: 'both',
    });
    moduleId = p.id;
    const m = (await ok<{ items: ModuleRow[] }>('GET', '/modules')).items.find(
      (x) => x.id === moduleId,
    )!;
    // only the tool that fills no slot becomes a capability (a button, a step, the assistant's)
    const caps = (m.contributes as { capabilities?: { name: string }[] }).capabilities ?? [];
    expect(caps.map((c) => c.name)).toEqual(['ping']);
    const list = await ok<{ items: CodeService[] }>('GET', '/code-services');
    expect(list.items).toEqual([
      {
        module_id: moduleId,
        name: '公司代码平台',
        who: 'shared',
        slots: ['code.git_access@1', 'code.list_branches@1'],
      },
    ]);
  });

  it(
    '绑定：分支在服务上读；合并服务没补，由内置 Git 用服务给的临时凭据合',
    async () => {
      const row = await ok<RepoRow>('PUT', `/repos/${repoId}/code-source`, {
        kind: 'service',
        module_id: moduleId,
        repo: 'okr/web',
      });
      expect(row.clone_url).toBe(git.urlOf('okr/web'));
      expect(svc.calls.some((c) => c.tool === 'repo_access' && c.args.repo === 'okr/web')).toBe(
        true,
      );

      const n = svc.calls.length;
      const branches = await ok<{ items: RemoteBranch[] }>('GET', `/repos/${repoId}/branches`);
      expect(branches.items.map((b) => b.name).sort()).toEqual(['master', 'test']);
      expect(svc.calls.slice(n).map((c) => c.tool)).toContain('branches');

      git.commit('okr/web', 'test', 'b.txt', 'via service');
      const testHead = git.head('okr/web', 'test')!;
      const o = await conn(row.connector_id!);
      const mr = await o.plugin.openMergeRequest(o.config, o.credential, row.remote_repo_id!, {
        source: 'test',
        target: 'master',
        title: 'fix',
        description: '',
      });
      const seen = git.seen.length;
      const merged = await o.plugin.mergeMergeRequest(
        o.config,
        o.credential,
        row.remote_repo_id!,
        mr.iid,
        {
          expected_sha: testHead,
          message: 'merge fix',
        },
      );
      expect(merged.iid).toBe(mr.iid);
      expect(git.head('okr/web', 'master')).toBe(merged.merge_sha);
      // the push went with a short-lived token the service gave, not the one saved before
      expect(git.seen.slice(seen).every((x) => x.startsWith('tmp-'))).toBe(true);
      const again = await o.plugin.getMergeRequest(
        o.config,
        o.credential,
        row.remote_repo_id!,
        mr.iid,
      );
      expect(again.state).toBe('merged');
    },
    GIT_TIMEOUT,
  );

  it('服务停用后，绑定它的仓库读不了，报的是服务停用', async () => {
    await ok('PUT', `/modules/${moduleId}/state`, { state: 'disabled' });
    const r = await call('GET', `/repos/${repoId}/branches`);
    expect([r.status, r.body.code]).toEqual([409, 'module.disabled']);
    await ok('PUT', `/modules/${moduleId}/state`, { state: 'enabled' });
  });
});

describe('命令发布', () => {
  it('发测试、发正式、验证交给 Bot 执行器跑命令；用发布平台时仍由发布执行器调平台', () => {
    for (const slot of ['publish', 'release', 'verify'])
      expect(
        workKindFor({
          id: 'n',
          node_kind: 'release_deploy',
          config: { slot, by_command: true },
        } as never),
      ).toBe(
        workKindFor({ id: 'b', node_kind: 'release_deploy', config: { slot: 'build' } } as never),
      );
    expect(
      workKindFor({ id: 'n', node_kind: 'release_deploy', config: { slot: 'release' } } as never),
    ).not.toBe(
      workKindFor({ id: 'b', node_kind: 'release_deploy', config: { slot: 'build' } } as never),
    );
  });
});
