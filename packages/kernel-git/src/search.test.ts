// 搜代码的底层（docs/06 §16.20.1 第 34 条、第 50 条第 17 项）：真实的 git，不经网络。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerLocalCall, localFolders } from './local.ts';
import { hitOut, readCommit, searchCommit, type CodeRead } from './search.ts';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-search-')));
const dir = path.join(root, 'web');
const git = (...a: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir })
    .toString()
    .trim();
const put = (file: string, text: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const never = new AbortController().signal;
let sha = '';
const search = (q: string, limit = 50) => searchCommit(dir, sha, q, limit, never);
const read = (file: string, from = 1, to = 200) => readCommit(dir, sha, file, from, to);

beforeAll(() => {
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(root, 'outside.txt'), 'needle outside\n');
  git('init', '-q', '-b', 'main');
  put('src/页面 列表.tsx', 'const a = 1;\r\n<Button>导出报表</Button>\r\n');
  put('src/re.ts', 'a.*b\naxxb\n--open-files-in-pager=touch PWNED\n$(touch PWNED)\n');
  put('many.txt', Array.from({ length: 500 }, (_, i) => `row ${i + 1} many`).join('\n'));
  put('conf.json', '{\n  "password": "hunter2 needle",\n  "name": "needle"\n}\n');
  put('conf.ts', "const api_key = 'sk-needle-123';\nexport const label = 'needle';\n");
  put(
    'key.ts',
    `x\n-----BEGIN PRIVATE KEY-----\nMIIneedle${'A'.repeat(55)}\n-----END PRIVATE KEY-----\nneedle\n`,
  );
  put('.env.local', 'needle=1\n');
  put('packages/a/many.ts', 'same words\n'.repeat(150));
  put('packages/b/own.ts', 'same words\n');
  put('packages/b-old/x.ts', 'same words\n');
  put('deploy/prod.pem', 'needle\n');
  put('logo.bin', Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from('needle\n')]));
  put('bundle.js', `needle\n${'x'.repeat(1024 * 1024)}\n`);
  put('long.js', `${'y'.repeat(5000)}far away${'z'.repeat(5000)}\n`);
  fs.symlinkSync('../outside.txt', path.join(dir, 'link.txt'));
  git('add', '-A', '-f');
  git('commit', '-qm', 'x');
  sha = git('rev-parse', 'HEAD');
  // what is only in the working tree is not the branch's
  put('src/draft.ts', 'needle in a draft\n');
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('搜', () => {
  it('返回文件、行号、那一行；中文、空格的文件名照原样', async () => {
    expect(await search('  导出报表\n第二行不看')).toEqual([
      { path: 'src/页面 列表.tsx', line: 2, text: '<Button>导出报表</Button>' },
    ]);
    expect(await search('哪里都没有的字')).toEqual([]);
    expect(await search(' \n ')).toEqual([]);
  });

  it('查询词按原文找，不当正则、不当命令行参数、不进 shell', async () => {
    expect((await search('a.*b')).map((h) => h.line)).toEqual([1]);
    expect((await search('--open-files-in-pager=touch PWNED')).map((h) => h.line)).toEqual([3]);
    expect((await search('$(touch PWNED)')).map((h) => h.line)).toEqual([4]);
    expect(await search('-f/etc/passwd')).toEqual([]);
    expect((await search('a.*b\0')).length).toBe(1);
    expect(fs.existsSync(path.join(dir, 'PWNED'))).toBe(false);
  });

  it('二进制、超过 1 MB 的、.env 和密钥文件不搜；密钥打码，只命中密钥的那一行不给', async () => {
    const hits = await search('needle');
    expect(hits.map((h) => [h.path, h.line])).toEqual([
      ['conf.json', 3],
      ['conf.ts', 2],
      // 第 3 行在私钥里，不给
      ['key.ts', 5],
    ]);
    const one = await search('password');
    expect(one).toEqual([{ path: 'conf.json', line: 2, text: '  "password": "********",' }]);
  });

  it('够数就停；很长的行只给匹配附近一段', async () => {
    expect((await search('many', 7)).map((h) => h.line)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect((await search('many', 9999)).length).toBe(100);
    const [h] = await search('far away');
    expect(h!.text).toContain('far away');
    expect(h!.text.length).toBeLessThan(410);
  });

  it('给了目录就只搜它里面的：别处命中再多也不占名额，名字像的目录、特殊写法都不算', async () => {
    const inside = (folder: string, limit = 5) =>
      searchCommit(dir, sha, 'same words', limit, never, folder);
    expect((await inside('packages/b')).map((h) => h.path)).toEqual(['packages/b/own.ts']);
    expect(await inside('packages/*')).toEqual([]);
    expect(await inside('packages/none')).toEqual([]);
    expect((await inside('.')).every((h) => h.path === 'packages/a/many.ts')).toBe(true);
  });

  it('时间到了就停下并报出来，不当成没找到', async () => {
    await expect(searchCommit(dir, sha, 'needle', 5, AbortSignal.abort())).rejects.toThrow();
  });

  it('平台自己搜的结果也过同一道：.env 类文件去掉，密钥打码', () => {
    const at = (p: string, text: string) => hitOut({ path: p, line: 1, text }, 'abc');
    expect(at('a/.env', 'abc')).toBeNull();
    expect(at('a.ts', 'token=abc')).toBeNull();
    expect(at('a.ts', 'abc token=xyz')?.text).toBe('abc token=********');
  });
});

describe('按行读', () => {
  const why = (r: CodeRead) => (r.looked && !r.found ? r.why : r);

  it('给的行号从 1 起，两头都含，最多 200 行', async () => {
    expect(await read('many.txt', 3, 4)).toEqual({
      looked: true,
      found: true,
      path: 'many.txt',
      from: 3,
      lines: ['row 3 many', 'row 4 many'],
      total: 500,
    });
    const all = await read('./many.txt', 1, 100000);
    expect(all).toMatchObject({ found: true, from: 1, total: 500 });
    expect(all.looked && all.found && all.lines.length).toBe(200);
    expect(await read('many.txt', 900, 950)).toMatchObject({ found: true, lines: [] });
  });

  it('跳不出仓库：.. 、绝对路径、指到外面的链接、文件夹、git 的特殊写法，都是没有这个文件', async () => {
    for (const p of [
      '../outside.txt',
      'src/../../outside.txt',
      path.join(root, 'outside.txt'),
      'link.txt',
      'src',
      ':(top)many.txt',
      '*.txt',
      'src/draft.ts',
      '',
    ])
      expect(why(await read(p)), p).toBe('missing');
  });

  it('打码；.env 类、二进制、超过 1 MB 的不给，说明原因', async () => {
    const lines = (r: CodeRead) => (r.looked && r.found ? r.lines : []);
    expect(lines(await read('conf.json'))[1]).toBe('  "password": "********",');
    expect(lines(await read('conf.ts'))[0]).not.toContain('needle');
    // 从私钥中间读起也打码
    expect(lines(await read('key.ts', 3, 5))).toEqual(['********', '********', 'needle']);
    expect(why(await read('.env.local'))).toBe('secret_file');
    expect(why(await read('.env.nothing'))).toBe('secret_file');
    expect(why(await read('logo.bin'))).toBe('binary');
    expect(why(await read('bundle.js'))).toBe('too_large');
  });
});

it('本机代码目录：执行器上直接搜那个仓库的分支；没选过的目录 403；分支没有了是没看成', async () => {
  const c = localFolders({ allowed: () => [dir] });
  const ask = async (repo: string, ref: string) =>
    answerLocalCall(
      c,
      '/search',
      Buffer.from(
        JSON.stringify({
          config: {},
          args: [repo, { ref, query: '导出报表', limit: 5, within_ms: 5000 }],
        }),
      ),
    );
  expect(await ask(dir, 'main')).toMatchObject({
    status: 200,
    body: { result: { looked: true, items: [{ line: 2 }] } },
  });
  expect(await ask(dir, 'gone')).toMatchObject({
    body: { result: { looked: false, reason: 'failed' } },
  });
  expect((await ask(root, 'main')).status).toBe(403);
  expect((await answerLocalCall(c, '/refreshCode', Buffer.from('{}'))).status).toBe(404);
});
