// The Repo Atlas (docs/06 §5.7 item 4) from real checkouts: what it holds, that a repo@sha is read once,
// and that a repository too large for it is cut instead of failing.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RepoSpec } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ATLAS_DEFAULTS, atlasPrompt, atlasTokens, repoAtlas } from '../src/steps/atlas.ts';

let root = '';
const dirOf = (name: string) => path.join(root, name);
const git = (name: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd: dirOf(name),
    encoding: 'utf8',
  }).trim();
function repo(name: string, files: Record<string, string>) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dirOf(name), f)), { recursive: true });
    fs.writeFileSync(path.join(dirOf(name), f), text);
  }
  if (!fs.existsSync(path.join(dirOf(name), '.git'))) git(name, 'init', '-q');
  git(name, 'add', '-A');
  git(name, 'commit', '-qm', 'x');
}
const atlas = (name: string, limits = ATLAS_DEFAULTS) =>
  repoAtlas({
    repo: { id: `id-${name}`, name } as RepoSpec,
    dir: dirOf(name),
    cacheDir: path.join(root, 'cache'),
    limits,
  });

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-atlas-'));
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('图谱：路由、导出的接口和函数；测试、构建产物、软链接不进；同一提交第二次用缓存，新提交重新提取', async () => {
  fs.writeFileSync(path.join(root, 'secret.ts'), 'export const outside = 1;');
  repo('web', {
    'src/routes.tsx': `
      export const routes = [{ path: '/approvals', element: <List /> }];
      export function App() { return <Route path="/new" element={<New />} />; }`,
    'src/server.ts': `
      app.get('/api/approvals', list);
      client.get('/api/not-a-route');
      app.route({ method: 'POST', url: '/api/approvals', handler });`,
    'src/types.ts':
      'export interface Approval { id: string; amount: number }\ninterface Hidden { x: 1 }',
    'src/sort.ts':
      'export function sortApprovals(list: Approval[]): Approval[] { const secret = 42; return list; }',
    'src/sort.test.ts': 'export const inTest = 1;',
    'src/broken.ts': 'export function half(a: string) { if (',
    'dist/out.js': 'export const built = 1;',
    'tool/build.py': 'class Builder:\n    pass\n',
  });
  fs.symlinkSync(path.join(root, 'secret.ts'), path.join(dirOf('web'), 'src/link.ts'));
  repo('web', {});
  const first = (await atlas('web'))!;
  expect(first).toMatchObject({ repo: 'web', sha: git('web', 'rev-parse', 'HEAD'), cached: false });
  expect(first.key).toBe(`v1/id-web/${first.sha}`);
  for (const want of [
    'page /approvals',
    'page /new',
    'GET /api/approvals',
    'POST /api/approvals',
    'interface Approval { id: string; amount: number }',
    'function sortApprovals(list: Approval[]): Approval[]',
    'function half(a: string)',
    'class Builder',
  ])
    expect(first.text).toContain(want);
  for (const not of ['not-a-route', 'Hidden', 'secret', 'inTest', 'built', 'outside'])
    expect(first.text).not.toContain(not);

  expect(await atlas('web')).toEqual({ ...first, cached: true });
  repo('web', { 'src/more.ts': 'export function added(): void {}' });
  const next = (await atlas('web'))!;
  expect(next.cached).toBe(false);
  expect(next.text).toContain('function added(): void');
  expect(atlasPrompt([next])).toContain(`<atlas repo="web" commit="${next.sha.slice(0, 12)}">`);
});

it('太长时按行数和 token 截断、写明没列出的数量，不报错；只留最近几个提交；读不到代码时没有图谱', async () => {
  repo('big', {
    'src/big.ts': Array.from(
      { length: 2000 },
      (_, i) =>
        `export interface T${i} { a: string; 名称: string }\nexport function f${i}(x: T${i}): void {}`,
    ).join('\n'),
  });
  const a = (await atlas('big'))!;
  expect(a.text.split('\n').length).toBeLessThanOrEqual(200);
  expect(atlasTokens(a.text)).toBeLessThanOrEqual(2000);
  expect(a.text).toMatch(/… \d+ more not shown$/);
  expect(a.text).toContain('# Exported types');
  expect(a.text).toContain('# Exported code');
  const short = (await atlas('big', { ...ATLAS_DEFAULTS, maxLines: 10 }))!;
  expect(short).toMatchObject({ cached: false });
  expect(short.text.split('\n').length).toBeLessThanOrEqual(10);

  for (const n of [1, 2, 3]) {
    repo('big', { 'src/n.ts': `export const n: ${n} = ${n};` });
    await atlas('big', { ...ATLAS_DEFAULTS, keep: 2 });
  }
  expect(fs.readdirSync(path.join(root, 'cache', 'v1', 'id-big'))).toHaveLength(2);

  fs.mkdirSync(dirOf('none'));
  expect(await atlas('none')).toBeNull();
  expect(await atlas('web', { ...ATLAS_DEFAULTS, maxLines: 0 })).toBeNull();
}, 20_000); // many git calls: over 5 s when the whole suite runs at once
