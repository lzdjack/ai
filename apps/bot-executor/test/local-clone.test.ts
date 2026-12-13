// 本机代码目录 (M3k): a repository in a folder picked on this computer is cloned by its path as a copy
// (never hard-linked), pushes back to it run none of its hooks, and a path outside the picked folders is
// refused.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { allowLocalClones, clone, git } from '../src/steps/git.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-lclone-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
const g = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString();

it('只从选过的目录克隆副本，修复分支推回原仓库时不跑它的钩子', async () => {
  const picked = path.join(base, 'picked');
  const repo = path.join(picked, 'app');
  fs.mkdirSync(repo, { recursive: true });
  g(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(repo, '.git/hooks/pre-receive'), '#!/bin/sh\nexit 1\n', {
    mode: 0o755,
  });
  const outside = path.join(base, 'outside');
  fs.mkdirSync(outside);
  g(outside, 'init', '-q', '-b', 'main');
  g(outside, 'commit', '-q', '--allow-empty', '-m', 'x');

  // nothing picked yet, then only `picked`
  await expect(clone(repo, 'main', path.join(base, 'c0'))).rejects.toThrow(
    /not in a folder picked/,
  );
  allowLocalClones(() => [picked]);
  await expect(clone(outside, 'main', path.join(base, 'c1'))).rejects.toThrow(
    /not in a folder picked/,
  );
  await expect(
    clone(path.join(picked, '..', 'outside'), 'main', path.join(base, 'c2')),
  ).rejects.toThrow(/not in a folder picked/);

  const copy = path.join(base, 'copy');
  await clone(repo, 'main', copy);
  // its own objects, not links to the folder's
  const obj = g(repo, 'rev-parse', 'HEAD').trim();
  const file = path.join(copy, '.git/objects', obj.slice(0, 2), obj.slice(2));
  expect(fs.existsSync(file) ? fs.statSync(file).nlink : 1).toBe(1);
  fs.writeFileSync(path.join(copy, 'a.txt'), 'changed in the copy\n');
  expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('one\n');

  g(copy, 'checkout', '-qb', 'fix/x');
  g(copy, 'commit', '-qam', 'fix');
  await git(copy, ['push', '-q', 'origin', 'fix/x']);
  expect(g(repo, 'branch', '--list', 'fix/x').trim()).toBe('fix/x');
});
