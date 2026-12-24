import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { remove, removeOrSay } from './files.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-files-'));
const outside = path.join(root, 'outside');
const dir = path.join(root, 'dir');
beforeEach(() => {
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'kept'), 'x');
  fs.mkdirSync(path.join(dir, 'a/b'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a/file'), 'x', { mode: 0o444 });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('删目录时只摘掉里面的链接，链接指向的文件不动', () => {
  // a junction on Windows, which needs no rights to make; an ordinary link elsewhere
  fs.symlinkSync(outside, path.join(dir, 'a/b/link'), 'junction');
  fs.symlinkSync(path.join(root, 'gone'), path.join(dir, 'a/broken'), 'junction');
  remove(dir);
  expect(fs.existsSync(dir)).toBe(false);
  expect(fs.readFileSync(path.join(outside, 'kept'), 'utf8')).toBe('x');
});

it('要删的本身就是链接时只删链接；文件和不存在的路径也能删', () => {
  const link = path.join(root, 'link');
  fs.symlinkSync(outside, link, 'junction');
  remove(link);
  expect(fs.readdirSync(root)).not.toContain('link');
  expect(fs.existsSync(path.join(outside, 'kept'))).toBe(true);
  remove(path.join(dir, 'a/file'));
  expect(fs.existsSync(path.join(dir, 'a/file'))).toBe(false);
  remove(path.join(root, 'never-was'));
});

it('删不掉时写进日志，不抛错', () => {
  const said: string[] = [];
  // no path has a zero byte in it: refused on every system
  removeOrSay('bad\0path', (l) => said.push(l));
  expect(said).toHaveLength(1);
});
