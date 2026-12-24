// A task on the member's own computer for a code folder (AC6-7f, docs/06 §16.2 D4「本机代码目录的任务」):
// its runs write only its own folder, read nothing else of the working folder and leave the code folder
// alone; its push stays in the holding repository there, and git.push takes it into the code folder only
// under the push rules (fast-forward, no CI paths).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GitPushResult, ProcessReadResult } from '@cloudcraft/core-protocol/computer';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { computerWorkspace, type Workspace } from '../src/computer/workspace.ts';

const sandboxed = process.platform === 'darwin' || process.platform === 'win32';
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

let base = '';
let src = '';
let ws: Workspace;
const scope = `tasks/${crypto.randomUUID()}`;
const branch = 'fix/ai-12345678';
const policy = { branches: [branch], ci_paths: ['.gitlab-ci.yml'] };

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-task-folder-')));
  src = path.join(base, 'code', 'app');
  fs.mkdirSync(src, { recursive: true });
  git(src, 'init', '-q', '-b', 'main');
  git(src, 'config', 'user.email', 'me@example.test');
  git(src, 'config', 'user.name', 'Me');
  fs.writeFileSync(path.join(src, 'a.txt'), 'one\n');
  git(src, 'add', '.');
  git(src, 'commit', '-qm', 'first');
  fs.mkdirSync(path.join(base, 'root'));
  fs.writeFileSync(path.join(base, 'root', 'personal.txt'), 'not for tasks');
  ws = computerWorkspace({
    root: path.join(base, 'root'),
    dir: path.join(base, 'me'),
    isolation: sandboxed ? 'sandbox' : 'host',
  });
});
afterAll(async () => {
  await ws.close();
  fs.rmSync(base, { recursive: true, force: true });
});

/** every call of the task carries its folder and the code folder (set once beforeAll ran) */
const at = () => ({ scope, sources: [src] });
let n = 0;
async function sh(command: string) {
  const call_id = `run-${++n}`;
  await ws.handle('process.start', { ...at(), call_id, command, timeout_ms: 60_000 });
  let out = '';
  let offset = 0;
  for (;;) {
    const r = (await ws.handle('process.read', {
      call_id,
      after_offset: offset,
      wait_ms: 5_000,
    })) as ProcessReadResult;
    out += r.data;
    offset = r.offset;
    if (r.exited) return { code: r.exited.code, out };
  }
}
const push = (id: string) =>
  ws.handle('git.push', {
    ...at(),
    call_id: id,
    from: '.cc-outbox/app.git',
    to: src,
    branch,
    policy,
  }) as Promise<GitPushResult>;

it('the task works in its own folder from the code folder, and its push goes back only under the rules', async () => {
  // checkout as the server's script does it: clone the folder, push to the holding repository
  const ready = await sh(
    [
      'set -e',
      `git clone -q 'file://${src}' app`,
      'git init -q --bare .cc-outbox/app.git',
      'echo ../../../app/.git/objects > .cc-outbox/app.git/objects/info/alternates',
      'git -C app remote set-url --push origin "${PWD%/}/.cc-outbox/app.git"',
      `git -C app checkout -qb ${branch}`,
      'git -C app config user.email ai@example.test',
      'git -C app config user.name AI',
      'echo two >> app/a.txt',
      'git -C app commit -qam fix',
      `git -C app push -q origin ${branch}`,
      'git -C app rev-parse HEAD',
    ].join('\n'),
  );
  expect(ready.code, ready.out).toBe(0);
  const fixed = ready.out.trim().split('\n').at(-1)!;
  expect(fs.existsSync(path.join(base, 'root', scope, 'app', 'a.txt'))).toBe(true);

  if (sandboxed) {
    // the code folder is read only, the rest of the working folder unread
    expect((await sh(`touch '${src}/x'`)).code).not.toBe(0);
    expect((await sh(`git -C '${src}' branch evil`)).code).not.toBe(0);
    expect((await sh('cat ../../personal.txt')).code).not.toBe(0);
  }
  await expect(ws.handle('fs.read', { ...at(), path: '../../personal.txt' })).rejects.toThrow(
    /outside the working folder/,
  );
  await expect(
    ws.handle('git.push', { ...at(), call_id: 'x', from: 'app', to: base, branch, policy }),
  ).rejects.toThrow(/not a folder this task reads from/);

  // nothing in the folder until it is handed in; then the task branch, the folder's own branch untouched
  expect(git(src, 'branch', '--list', branch)).toBe('');
  const first = await push('hand-in-1');
  expect(first).toEqual({
    update: { ref: `refs/heads/${branch}`, old: '0'.repeat(40), new: fixed },
  });
  expect(git(src, 'rev-parse', branch)).toBe(fixed);
  expect(git(src, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
  expect(git(src, 'status', '--porcelain')).toBe('');
  // the same call again is the same answer
  expect(await push('hand-in-1')).toEqual(first);

  // a CI file changed: refused, the folder keeps what it had
  const ci = await sh(
    'echo "x: 1" > app/.gitlab-ci.yml && git -C app add . && git -C app commit -qm ci && git -C app push -q origin HEAD',
  );
  expect(ci.code, ci.out).toBe(0);
  const refusedCi = await push('hand-in-2');
  expect(refusedCi.refused).toEqual({ reason: 'ci_path', paths: ['.gitlab-ci.yml'] });
  expect(git(src, 'rev-parse', branch)).toBe(fixed);

  // history rewritten: refused as a force push
  const force = await sh(
    'git -C app reset -q --hard HEAD~2 && echo other >> app/a.txt && git -C app commit -qam other && git -C app push -qf origin HEAD',
  );
  expect(force.code, force.out).toBe(0);
  expect((await push('hand-in-3')).refused).toEqual({ reason: 'force' });
  expect(git(src, 'rev-parse', branch)).toBe(fixed);
}, 60_000);
