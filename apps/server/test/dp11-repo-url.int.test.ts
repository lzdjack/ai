// Integration tests for repository URL `.git` auto-append and cross-host redirect rejection
// (docs/06 §17.1 items 9, 16.7).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { KERNEL_GIT } from '@cloudcraft/core-protocol';
import { kernelGit, runGit } from '@cloudcraft/kernel-git';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

async function makeBareRepo(dir: string) {
  const work = path.join(dir, 'work');
  const bare = path.join(dir, 'demo.git');
  fs.mkdirSync(work, { recursive: true });
  await runGit(work, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(
    path.join(work, 'package.json'),
    JSON.stringify({ scripts: { build: 'echo ok' } }),
  );
  await runGit(work, ['add', '.']);
  await runGit(work, [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '-m',
    'init',
  ]);
  await runGit(dir, ['clone', '-q', '--bare', work, bare]);
  await runGit(bare, ['update-server-info']);
  return bare;
}

describe('DP11d 仓库地址自动补 .git 与跨主机跳转拦截', () => {
  let tdb: TestDb;
  let db: Db;
  let space: Space;
  let app: ReturnType<typeof buildApp>;
  let adminToken: string;
  let tmp: string;
  let server: http.Server;
  let baseUrl: string;

  const { settings: accounts } = testAccounts();

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-dp11-url-'));
    const bare = await makeBareRepo(tmp);
    server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (u.pathname.startsWith('/team/demo/')) {
        const suffix = u.pathname.slice('/team/demo'.length);
        res.statusCode = 301;
        res.setHeader('Location', `${baseUrl}/team/demo.git${suffix}${u.search}`);
        res.end();
        return;
      }
      if (u.pathname.startsWith('/team/other-host/')) {
        const suffix = u.pathname.slice('/team/other-host'.length);
        res.statusCode = 301;
        res.setHeader(
          'Location',
          `https://elsewhere.example/team/other-host.git${suffix}${u.search}`,
        );
        res.end();
        return;
      }
      if (u.pathname.startsWith('/team/demo.git/')) {
        const rel = u.pathname.slice('/team/demo.git/'.length);
        const full = path.resolve(bare, rel);
        if (full.startsWith(bare) && fs.existsSync(full) && fs.statSync(full).isFile()) {
          res.statusCode = 200;
          fs.createReadStream(full).pipe(res);
          return;
        }
      }
      res.statusCode = 404;
      res.end('not found');
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    tdb = await createTestDb();
    db = createDb(tdb.appUrl);
    space = await seedSpace(db, 'dp11url');
    adminToken = signAccessToken(accounts, space.userId);
    const gitPlugin = kernelGit({ cacheDir: path.join(tmp, 'cache') });
    app = buildApp({
      db,
      runner: { leaseSeconds: 30, pollMs: 100 },
      accounts,
      sources: testSources(new Map([[gitPlugin.manifest.id, gitPlugin]])),
    });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    await tdb.drop();
    await new Promise<void>((ok) => server.close(() => ok()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function call(method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) {
    const r = await app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: body as never,
    });
    return { status: r.statusCode, body: r.json() };
  }

  const ws = () => `/v1/workspaces/${space.workspaceId}`;

  it('301 同主机补 .git：verify 和 createConnector 返回 normalized_url 并写回补好的地址', async () => {
    const v = await call('POST', `${ws()}/connectors/verify`, {
      plugin_id: KERNEL_GIT,
      config: { url: `${baseUrl}/team/demo` },
      credential: {},
    });
    expect(v.status).toBe(200);
    expect(v.body.ok).toBe(true);
    expect(v.body.normalized_url).toBe(`${baseUrl}/team/demo.git`);

    const created = await call('POST', `${ws()}/connectors`, {
      plugin_id: KERNEL_GIT,
      name: 'demo-git',
      config: { url: `${baseUrl}/team/demo` },
      credential: {},
    });
    expect(created.status).toBe(201);
    expect(created.body.normalized_url).toBe(`${baseUrl}/team/demo.git`);
    expect(created.body.config.url).toBe(`${baseUrl}/team/demo.git`);

    // Attaching and calling PUT /repos/:id/code-source with URL without `.git` also normalizes & persists
    const attached = await call('POST', `${ws()}/repos/batch-attach`, {
      connector_id: created.body.id,
      remote_ids: [`${baseUrl}/team/demo.git`],
    });
    expect(attached.status).toBe(201);
    const repoId = attached.body.items[0].id as string;

    const updated = await call('PUT', `${ws()}/repos/${repoId}/code-source`, {
      kind: 'git',
      url: `${baseUrl}/team/demo`,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.normalized_url).toBe(`${baseUrl}/team/demo.git`);
    expect(updated.body.clone_url).toBe(`${baseUrl}/team/demo.git`);
  });

  it('301 跳到别的主机：报 400 source.repo_url_redirect 并带跳转目标，不透出原始错误', async () => {
    const v = await call('POST', `${ws()}/connectors/verify`, {
      plugin_id: KERNEL_GIT,
      config: { url: `${baseUrl}/team/other-host` },
      credential: {},
    });
    expect(v.status).toBe(200);
    expect(v.body.ok).toBe(false);
    expect(v.body.error_code).toBe('source.repo_url_redirect');
    expect(v.body.error_data).toEqual({ target: 'https://elsewhere.example/team/other-host.git' });
    expect(v.body.error_raw).toBeUndefined();

    const bad = await call('POST', `${ws()}/connectors`, {
      plugin_id: KERNEL_GIT,
      name: 'evil-git',
      config: { url: `${baseUrl}/team/other-host` },
      credential: {},
    });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('source.repo_url_redirect');
    expect(bad.body.data).toEqual({ target: 'https://elsewhere.example/team/other-host.git' });
    expect(bad.body.message).toContain('https://elsewhere.example/team/other-host.git');
  });
});
