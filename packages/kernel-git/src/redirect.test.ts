// Unit tests for kernel-git same-host `.git` redirect normalization (docs/06 §17.1 items 9, 16.7).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitRedirectError, kernelGit, lsRemoteWithNormalize, runGit } from './index.ts';

/** Creates a bare git repository with one commit and `update-server-info` so dumb HTTP serves it. */
async function makeBareRepo(dir: string) {
  const work = path.join(dir, 'work');
  const bare = path.join(dir, 'demo.git');
  fs.mkdirSync(work, { recursive: true });
  await runGit(work, ['init', '-q', '-b', 'main']);
  await runGit(work, [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '--allow-empty',
    '-m',
    'init',
  ]);
  await runGit(dir, ['clone', '-q', '--bare', work, bare]);
  await runGit(bare, ['update-server-info']);
  return bare;
}

describe('kernel-git 301/302 redirect handling', () => {
  let tmp: string;
  let bare: string;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-git-redir-'));
    bare = await makeBareRepo(tmp);
    server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      // 1. Same-host redirect: /org/demo -> /org/demo.git
      if (u.pathname.startsWith('/org/demo/')) {
        const suffix = u.pathname.slice('/org/demo'.length);
        res.statusCode = 301;
        res.setHeader('Location', `${baseUrl}/org/demo.git${suffix}${u.search}`);
        res.end();
        return;
      }
      // 2. Same-host redirect to a broken `.git` target: /org/broken -> /org/broken.git (404)
      if (u.pathname.startsWith('/org/broken/')) {
        const suffix = u.pathname.slice('/org/broken'.length);
        res.statusCode = 302;
        res.setHeader('Location', `${baseUrl}/org/broken.git${suffix}${u.search}`);
        res.end();
        return;
      }
      // 3. Cross-host redirect: /org/evil -> http://evil.example/org/evil.git
      if (u.pathname.startsWith('/org/evil/')) {
        const suffix = u.pathname.slice('/org/evil'.length);
        res.statusCode = 301;
        res.setHeader('Location', `http://evil.example/org/evil.git${suffix}${u.search}`);
        res.end();
        return;
      }
      // 4. Actual bare repo served at /org/demo.git/*
      if (u.pathname.startsWith('/org/demo.git/')) {
        const rel = u.pathname.slice('/org/demo.git/'.length);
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
  });

  afterAll(async () => {
    await new Promise<void>((ok) => server.close(() => ok()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('auto-appends .git on same-host 301 and returns normalized_url', async () => {
    const res = await lsRemoteWithNormalize({ url: `${baseUrl}/org/demo`, header: null });
    expect(res.normalizedUrl).toBe(`${baseUrl}/org/demo.git`);
    expect(res.refs.head).toBe('main');
    expect(res.refs.branches.has('main')).toBe(true);

    const git = kernelGit();
    const v = await git.verify({ url: `${baseUrl}/org/demo` }, {});
    expect(v.ok).toBe(true);
    expect(v.normalized_url).toBe(`${baseUrl}/org/demo.git`);
  });

  it('rejects cross-host 301 with source.repo_url_redirect and target (no raw git error)', async () => {
    await expect(
      lsRemoteWithNormalize({ url: `${baseUrl}/org/evil`, header: null }),
    ).rejects.toMatchObject({
      code: 'source.repo_url_redirect',
      target: 'http://evil.example/org/evil.git',
    });

    const git = kernelGit();
    const v = await git.verify({ url: `${baseUrl}/org/evil` }, {});
    expect(v.ok).toBe(false);
    expect(v.error_code).toBe('source.repo_url_redirect');
    expect(v.error_data).toEqual({ target: 'http://evil.example/org/evil.git' });
    expect(v.error_raw).toBeUndefined();
  });

  it('reports source.repo_url_redirect when same-host .git retry still fails', async () => {
    await expect(
      lsRemoteWithNormalize({ url: `${baseUrl}/org/broken`, header: null }),
    ).rejects.toBeInstanceOf(GitRedirectError);

    const git = kernelGit();
    const v = await git.verify({ url: `${baseUrl}/org/broken` }, {});
    expect(v.ok).toBe(false);
    expect(v.error_code).toBe('source.repo_url_redirect');
    expect(v.error_data).toEqual({ target: `${baseUrl}/org/broken.git` });
    expect(v.error_raw).toBeUndefined();
  });
});
