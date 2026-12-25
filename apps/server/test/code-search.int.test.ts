// 搜代码的底座（docs/06 §16.20.1 第 34 条、第 50 条第 17 项，SE3a）：真实的 git 走 http，cc-sys 的抓取由测试
// 触发。平台自己能搜的用平台的；不能的在服务端的副本上搜；开了数据加密的交给拿着钥匙的执行器搜（这里用
// 执行器自己的代码经隧道应答）。没看成和没找到分开。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  KERNEL_GIT,
  RUNNER_PATHS,
  importPrivate,
  keyHash,
  newKeyPair,
  newRecoveryCode,
  openWith,
  sealTo,
  sealedId,
  unsealDeep,
  vouch,
  wrapWithCode,
  type CodeHit,
  type CodeSourceConnector,
  type ConnectorPlugin,
  type CustomPlugin,
  type EncryptionStatus,
  type RepoRow,
} from '@cloudcraft/core-protocol';
import { kernelGit } from '@cloudcraft/kernel-git';
import { answerLocalCall } from '@cloudcraft/kernel-git/local';
import { codeCache, keptCode } from '@cloudcraft/kernel-git/search';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  startGitHttp,
  startMcpCodeService,
  type GitHttpServer,
  type McpCodeService,
} from '../../../fixtures/mcp-code-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { codeMoved } from '../src/service/code-fetch-queue.ts';
import { readCode, searchCode, startCodeFetches } from '../src/service/code-search-service.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import type { SourceSettings } from '../src/service/source-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { answeringTunnel, runnerKeys } from './runner-rpc.ts';

const GIT_TIMEOUT = 30_000;
const TOKEN = 'tok-of-the-repository';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-code-search-'));
const copies = path.join(tmp, 'copies');

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
let git: GitHttpServer;
let svc: McpCodeService;
const { settings } = testAccounts();
const kernel: CodeSourceConnector = kernelGit({ cacheDir: path.join(tmp, 'kgit') });
const sources: SourceSettings = {
  ...testSources(new Map<string, ConnectorPlugin>([[KERNEL_GIT, kernel]])),
  codeSearch: { dir: copies, waitMs: 10_000, refreshMs: 600_000 },
};
/** the same, with less time for one repository */
const hurried = (waitMs: number): SourceSettings => ({
  ...sources,
  codeSearch: { ...sources.codeSearch!, waitMs },
});
const plugins: PluginSettings = {
  hostUrl: 'http://127.0.0.1:9/v1/host',
  timeoutMs: 5000,
  attempts: 1,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 4000,
  stepAttempts: 1,
};
/** what the service's own search answers */
let answer: (args: Record<string, unknown>) => unknown[] | Promise<unknown[]> = () => [];

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'codesearch-a');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  await server.ready();
  git = await startGitHttp();
  git.tokens.add(TOKEN);
  svc = await startMcpCodeService({ token: 'svc-key', git, search: (a) => answer(a) });
}, 60_000);
afterAll(async () => {
  await su?.end();
  await server?.close();
  await db?.close();
  await svc?.close();
  await git?.close();
  await t?.drop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(method: string, url: string, body?: unknown) {
  const r = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    headers: { authorization: `Bearer ${signAccessToken(settings, A.userId)}` },
    ...(body === undefined ? {} : { payload: body as object }),
  });
  return { status: r.statusCode, body: r.body ? (r.json() as Record<string, unknown>) : {} };
}
async function ok<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await call(method, url, body);
  if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}

/** a repository on the Git server, connected and attached; nothing is fetched yet */
async function attach(repo: string, files: Record<string, string>): Promise<string> {
  git.createRepo(repo);
  for (const [f, text] of Object.entries(files)) git.commit(repo, 'master', f, text);
  const c = await ok<{ id: string }>('POST', '/connectors', {
    plugin_id: KERNEL_GIT,
    name: repo,
    config: { url: git.urlOf(repo) },
    credential: { token: TOKEN },
  });
  const made = await ok<{ items: RepoRow[] }>('POST', '/repos/batch-attach', {
    connector_id: c.id,
    remote_ids: [git.urlOf(repo)],
  });
  return made.items[0]!.id;
}

const as = () => ({ workspaceId: A.workspaceId, userId: A.userId });
const search = (id: string, q: string, limit = 20, s = sources) =>
  searchCode({ db, sources: s }, as(), id, q, limit);
const read = (id: string, file: string, from: number, to: number, s = sources) =>
  readCode({ db, sources: s }, as(), id, file, from, to);
/** what cc-sys does at each turn */
const sysTurn = async () => {
  const runs = await startCodeFetches(db, sources, 'test-sys', 10);
  await Promise.all(runs);
  return runs.length;
};
const sysUntil = async (stop: Promise<unknown>) => {
  let over = false;
  const done = stop.finally(() => (over = true)).catch(() => undefined);
  while (!over) {
    await sysTurn();
    await new Promise((r) => setTimeout(r, 50));
  }
  await done;
};
const fetches = async (id: string) =>
  (
    await su.query(
      `select status, run_after > now() + interval '9 minutes' as later, last_error
         from work_items where kind = 'code_fetch' and singleton_key = $1 order by created_at`,
      [`code:${id}`],
    )
  ).rows as { status: string; later: boolean; last_error: string | null }[];
const hitsOf = (r: Awaited<ReturnType<typeof search>>) => {
  if (!r.looked) throw new Error(`not looked at: ${r.reason}`);
  return r.items;
};

describe('服务端的副本', () => {
  let web = '';

  it(
    '接进来就排上抓取；两个人同时搜只抓一次，都等到结果；密钥打码，.env 不搜；按行读',
    async () => {
      web = await attach('okr/web', {
        'list.ts': "export const title = '导出报表';\nconst api_key = 'sk-导出报表-1';\n",
        '.env': '导出报表=1\n',
      });
      expect(await fetches(web)).toMatchObject([{ status: 'queued' }]);
      expect(fs.existsSync(copies)).toBe(false);

      // both ask before anything is fetched
      const both = Promise.all([search(web, '导出报表'), search(web, 'title')]);
      await sysUntil(both);
      const [a, b] = await both;
      expect(hitsOf(a)).toEqual([
        { path: 'list.ts', line: 1, text: "export const title = '导出报表';" },
      ]);
      expect(hitsOf(b)).toHaveLength(1);
      expect(await fetches(web)).toMatchObject([
        { status: 'done', last_error: null },
        { status: 'queued', later: true },
      ]);

      // looked at, and nothing there: not the same as not looked at
      expect(await search(web, '哪里都没有')).toEqual({ looked: true, items: [] });
      expect(await read(web, 'list.ts', 2, 9)).toMatchObject({
        found: true,
        from: 2,
        lines: [expect.not.stringContaining('sk-')],
        total: 2,
      });
      expect(await read(web, '../../../../etc/passwd', 1, 5)).toEqual({
        looked: true,
        found: false,
        why: 'missing',
      });
      expect(await read(web, '.env', 1, 5)).toMatchObject({ found: false, why: 'secret_file' });
      // only the default branch, and no token left behind
      const [dir] = fs.readdirSync(copies).filter((f) => !f.includes('.'));
      const config = fs.readFileSync(path.join(copies, dir!, 'config'), 'utf8');
      expect(config).not.toContain(TOKEN);
      expect(config).not.toContain('http');
    },
    GIT_TIMEOUT,
  );

  it(
    '默认分支有推送就再抓一次，推别的分支不抓',
    async () => {
      git.commit('okr/web', 'master', 'new.ts', 'const added = 1;\n');
      const moved = (ref: string) =>
        withWorkspaceTx(db, as(), (tx, ctx) => codeMoved(tx, ctx, web, ref));
      await moved('refs/heads/fix/one');
      expect(await sysTurn()).toBe(0);
      expect(hitsOf(await search(web, 'added'))).toEqual([]);
      await moved('refs/heads/master');
      expect(await sysTurn()).toBe(1);
      expect(hitsOf(await search(web, 'added'))).toHaveLength(1);
      await sysTurn();
    },
    GIT_TIMEOUT,
  );

  it(
    '没抓好、抓不下来都说「还没看」，不说没找到',
    async () => {
      const slow = await attach('okr/slow', { 'a.ts': 'needle\n' });
      // cc-sys has not come to it
      const at = Date.now();
      expect(await search(slow, 'needle', 5, hurried(1500))).toEqual({
        looked: false,
        reason: 'preparing',
      });
      expect(Date.now() - at).toBeLessThan(3000);
      git.tokens.delete(TOKEN);
      try {
        const asked = search(slow, 'needle');
        await sysUntil(asked);
        expect(await asked).toEqual({ looked: false, reason: 'failed' });
      } finally {
        git.tokens.add(TOKEN);
      }
      const rows = await fetches(slow);
      expect(rows.at(-2)!.last_error).toBeTruthy();
      expect(JSON.stringify(rows)).not.toContain(TOKEN);
      expect(rows.at(-1)).toMatchObject({ status: 'queued' });
    },
    GIT_TIMEOUT,
  );

  it('没接进来的不克隆，也搜不了；移走的仓库把副本删掉', async () => {
    const before = fs.readdirSync(copies).length;
    const nobody = '00000000-0000-4000-8000-000000000000';
    await expect(search(nobody, 'x')).rejects.toMatchObject({ code: 'repo.not_found' });
    await expect(read(nobody, 'a', 1, 2)).rejects.toMatchObject({ code: 'repo.not_found' });
    expect(await fetches(nobody)).toEqual([]);
    expect(fs.readdirSync(copies).length).toBe(before);

    await su.query('update repos set deleted_at = now() where id = $1', [web]);
    await expect(search(web, 'title')).rejects.toMatchObject({ code: 'repo.not_found' });
    await su.query(
      `update work_items set run_after = now() where singleton_key = $1 and status = 'queued'`,
      [`code:${web}`],
    );
    await sysTurn();
    expect(fs.readdirSync(copies).length).toBeLessThan(before);
    expect((await fetches(web)).some((w) => w.status === 'queued')).toBe(false);
  });
});

describe('平台自己能搜（code.search@1）', () => {
  it(
    '用槽，不在副本上搜；结果照样打码、去掉 .env；搜不动、太慢都说「还没看」；读文件用副本',
    async () => {
      const id = await attach('okr/api', { 'a.ts': 'needle on the copy\nsecond\n' });
      const p = await ok<CustomPlugin>('POST', '/own-plugins/mcp', {
        url: svc.url,
        who: 'shared',
        how: 'token',
        token: 'svc-key',
        name: '公司代码平台',
        look: 'service',
        place: 'both',
      });
      await ok('PUT', `/repos/${id}/code-source`, {
        kind: 'service',
        module_id: p.id,
        repo: 'okr/api',
      });
      answer = () => [
        { path: 'b.ts', line: 7, text: 'needle password=hunter2' },
        { path: 'conf/.env', line: 1, text: 'needle=1' },
        { path: 'c.ts', line: 1, text: 'token=needle' },
      ];
      expect(hitsOf(await search(id, 'needle', 30))).toEqual([
        { path: 'b.ts', line: 7, text: 'needle password=********' },
      ]);
      expect(svc.calls.filter((c) => c.tool === 'search_code').map((c) => c.args)).toEqual([
        { repo: 'okr/api', ref: 'master', query: 'needle', limit: 30 },
      ]);

      answer = () => {
        throw new Error('rate limited');
      };
      expect(await search(id, 'needle')).toEqual({ looked: false, reason: 'failed' });
      let letGo: (items: unknown[]) => void = () => undefined;
      answer = () => new Promise((done) => (letGo = done));
      const at = Date.now();
      expect(await search(id, 'needle', 5, hurried(1000))).toEqual({
        looked: false,
        reason: 'timeout',
      });
      expect(Date.now() - at).toBeLessThan(2500);
      letGo([]);

      const lines = read(id, 'a.ts', 1, 1);
      await sysUntil(lines);
      expect(await lines).toMatchObject({ found: true, lines: ['needle on the copy'], total: 2 });
    },
    GIT_TIMEOUT,
  );

  it(
    '连接器自己能搜的：不留副本，读文件也经它',
    async () => {
      const id = await attach('okr/own', { 'a.ts': 'one\npassword=hunter2\n' });
      const seen: unknown[] = [];
      kernel.searchCode = (_c, credential, repo, q) => {
        seen.push([credential, repo, q]);
        return Promise.resolve<CodeHit[]>([{ path: 'a.ts', line: 1, text: 'one' }]);
      };
      try {
        expect(hitsOf(await search(id, 'one', 3))).toHaveLength(1);
        expect(seen).toEqual([
          [{ token: TOKEN }, git.urlOf('okr/own'), { ref: 'master', query: 'one', limit: 3 }],
        ]);
        expect(await read(id, 'a.ts', 2, 2)).toMatchObject({ lines: ['password=********'] });
        // 只要一个目录里的：平台搜的是整个仓库，给满了又没有这个目录的，不能说「没有」
        const at = (path: string, n: number) =>
          Array.from({ length: n }, (_, i): CodeHit => ({ path, line: i + 1, text: 'one' }));
        const inside = () => searchCode({ db, sources }, as(), id, 'one', 3, 'packages/a');
        kernel.searchCode = (_c, _k, _r, q) => Promise.resolve(at('packages/ab/x.ts', q.limit));
        expect(await inside()).toEqual({ looked: false, reason: 'failed' });
        kernel.searchCode = () => Promise.resolve(at('packages/ab/x.ts', 9));
        expect(hitsOf(await inside())).toEqual([]);
        kernel.searchCode = () =>
          Promise.resolve([...at('packages/ab/x.ts', 90), ...at('packages/a/x.ts', 10)]);
        expect(hitsOf(await inside()).map((h) => h.path)).toEqual(Array(3).fill('packages/a/x.ts'));
        const before = fs.readdirSync(copies).length;
        await sysTurn();
        expect(fs.readdirSync(copies).length).toBe(before);
      } finally {
        delete kernel.searchCode;
      }
    },
    GIT_TIMEOUT,
  );
});

describe('开了数据加密', () => {
  it('拿着钥匙的执行器在自己的副本上搜，令牌全程密文；服务端不再留副本；执行器不在线说「还没看」', async () => {
    const id = await attach('okr/sealed', { 'a.ts': 'const needle = 1;\npassword=hunter2\n' });
    const first = search(id, 'needle');
    await sysUntil(first);
    expect(hitsOf(await first)).toHaveLength(1);
    const kept = fs.readdirSync(copies).length;

    // the owner turns it on: the tokens the platform kept are sealed to the workspace key
    const ws = A.workspaceId;
    const admin = await owner();
    const key = await newKeyPair();
    const mine = await newKeyPair();
    await admin('POST', '/enable', {
      public_key: key.publicKey,
      holder_public_key: mine.publicKey,
      holder_private_key: await wrapWithCode(newRecoveryCode(), mine.privateKey),
      escrow: await sealTo(mine.publicKey, sealedId(ws, 'workspace_key'), {
        private_key: key.privateKey,
      }),
    });
    // nobody has the key yet
    expect(await search(id, 'needle')).toEqual({ looked: false, reason: 'offline' });

    const wsPriv = await importPrivate(key.privateKey);
    const asked: { path: string; body: string }[] = [];
    const executor = async (name: string, dir: string | null) => {
      const { token } = await withWorkspaceTx(db, as(), (tx, ctx) =>
        issueEnrollToken(tx, ctx, { name }),
      );
      const rk = runnerKeys();
      const reg = await server.inject({
        method: 'POST',
        url: RUNNER_PATHS.registerRunner,
        payload: { enroll_token: token, ...rk.fields },
      });
      const r = { id: (reg.json() as { runner_id: string }).runner_id, secret: rk.secret };
      const row = ((await admin('GET', '')) as unknown as EncryptionStatus).runners.find(
        (x) => x.runner_id === r.id,
      )!;
      await admin('POST', `/runners/${r.id}/grant`, {
        key_id: row.key_id!,
        envelope: await sealTo(row.public_key!, sealedId(ws, 'workspace_key'), {
          private_key: key.privateKey,
        }),
        vouch: await vouch(key.privateKey, await keyHash(row.public_key!)),
      });
      const c = dir ? { ...kernel, ...keptCode(codeCache(dir)) } : kernel;
      const tunnel = await answeringTunnel(server, r, (head, body) => {
        expect(head.module_id).toBe(KERNEL_GIT);
        if (dir) asked.push({ path: head.path, body: body.toString() });
        return answerLocalCall(
          c,
          head.path,
          body,
          async (b) =>
            (await unsealDeep(b.credential ?? {}, (e) => openWith(wsPriv, e))) as Record<
              string,
              unknown
            >,
        );
      });
      await tunnel.heartbeat();
    };
    // one that holds the key and does not search (as the release executor), one that does
    await executor('r-release', null);
    const there = path.join(tmp, 'on-the-executor');
    await executor('r-bot', there);

    expect(hitsOf(await search(id, 'needle'))).toEqual([
      { path: 'a.ts', line: 1, text: 'const needle = 1;' },
    ]);
    expect(await read(id, 'a.ts', 2, 2)).toMatchObject({ lines: ['password=********'] });
    expect(asked.map((x) => x.path)).toEqual(['/search', '/readLines']);
    expect(JSON.stringify(asked)).not.toContain(TOKEN);
    expect(asked[0]!.body).toContain('cloudcraft/sealed');
    expect(fs.readdirSync(there).length).toBeGreaterThan(0);

    // cc-sys at its next turn: the server's copy goes, the executor's is fetched again
    git.commit('okr/sealed', 'master', 'b.ts', 'const later = 2;\n');
    await su.query(
      `update work_items set run_after = now() where singleton_key = $1 and status = 'queued'`,
      [`code:${id}`],
    );
    await sysTurn();
    expect(fs.readdirSync(copies).length).toBeLessThan(kept);
    expect(asked.at(-1)!.path).toBe('/refreshCode');
    // (it answers at once and fetches behind that)
    await expect
      .poll(async () => hitsOf(await search(id, 'later')).length, { timeout: 10_000 })
      .toBe(1);

    await su.query(`update runners set last_heartbeat_at = now() - interval '5 minutes'`);
    expect(await search(id, 'needle')).toEqual({ looked: false, reason: 'offline' });
  }, 60_000);
});

/** the owner signed in to /admin */
async function owner() {
  const h = await ok<{ token: string }>('POST', '/admin-handoff');
  const res = await server.inject({
    method: 'POST',
    url: '/v1/auth/admin-handoff/exchange',
    payload: { token: h.token },
  });
  const cookie = `cc_admin=${/cc_admin=([^;]+)/.exec(res.headers['set-cookie'] as string)![1]}`;
  const csrf = (res.json() as { csrf_token: string }).csrf_token;
  return async (method: string, url: string, payload?: unknown) => {
    const r = await server.inject({
      method: method as 'GET',
      url: `/admin/api/encryption${url}`,
      payload: payload as object,
      headers: { cookie, 'x-csrf-token': csrf },
    });
    if (r.statusCode >= 300) throw new Error(`${url} → ${r.statusCode} ${r.body}`);
    return r.body ? (r.json() as Record<string, unknown>) : {};
  };
}
