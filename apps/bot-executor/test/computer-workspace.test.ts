// What the AI's file calls and runs keep to on any computer (docs/06 §16.25.1 PI0): what a file is
// besides its text, whole characters, what git ignores, whose process a record means, how much a run
// may print. Runs without a sandbox, so on every system.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProcessReadResult } from '@cloudcraft/core-protocol/computer';
import { remove } from '@cloudcraft/kernel-git/files';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  COMPUTER_LIMITS,
  computerWorkspace,
  type ComputerLimits,
  type Workspace,
} from '../src/computer/workspace.ts';

const windows = process.platform === 'win32';
let base = '';
let open: Workspace[] = [];

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-computer-ws-')));
  fs.mkdirSync(path.join(base, 'root'));
});
afterEach(async () => {
  for (const ws of open) await ws.close();
  open = [];
  remove(base);
});

function workspace(limits: Partial<ComputerLimits> = {}) {
  const ws = computerWorkspace({
    root: path.join(base, 'root'),
    dir: path.join(base, 'me'),
    isolation: 'host',
    limits: { ...COMPUTER_LIMITS, ...limits },
  });
  open.push(ws);
  return ws;
}
const at = (rel: string) => path.join(base, 'root', rel);
function file(rel: string, content: string | Buffer, mode = 0o644) {
  fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
  fs.writeFileSync(at(rel), content);
  fs.chmodSync(at(rel), mode);
}

it.skipIf(windows)('改过、重写过的文件权限不变，新文件照旧', async () => {
  const ws = workspace();
  const mode = (rel: string) => fs.statSync(at(rel)).mode & 0o777;
  file('run.sh', '#!/bin/sh\necho one\n', 0o755);
  await ws.handle('fs.edit', { call_id: 'e', path: 'run.sh', old: 'one', new: 'two' });
  expect(mode('run.sh')).toBe(0o755);
  await ws.handle('fs.write', { call_id: 'w', path: 'run.sh', content: '#!/bin/sh\necho three\n' });
  expect(mode('run.sh')).toBe(0o755);
  // read only stays so, also over what a write cut short by a crash left behind
  file('locked', 'a', 0o444);
  file('locked.cc-tmp', 'half', 0o444);
  await ws.handle('fs.write', { call_id: 'l', path: 'locked', content: 'b' });
  expect([mode('locked'), fs.readFileSync(at('locked'), 'utf8')]).toEqual([0o444, 'b']);
  await ws.handle('fs.write', { call_id: 'n', path: 'new.txt', content: 'x' });
  fs.writeFileSync(at('plain'), '');
  expect(mode('new.txt')).toBe(mode('plain'));
});

/** a run's output as it is read piece by piece, and how many reads that took */
async function follow(ws: Workspace, call_id: string) {
  const pieces: string[] = [];
  // reads in a row that moved nothing on: how many it takes in all depends on how fast the run prints
  let stuck = 0;
  for (let offset = 0; ;) {
    const r = (await ws.handle('process.read', {
      call_id,
      after_offset: offset,
      wait_ms: 10_000,
    })) as ProcessReadResult;
    pieces.push(r.data);
    stuck = r.offset > offset ? 0 : stuck + 1;
    offset = r.offset;
    if (r.exited) return { exited: r.exited, out: pieces.join(''), reads: pieces.length };
    if (stuck > 20) throw new Error('reading gets nowhere');
  }
}

it('分段读不会切开一个字；不是文字的内容、停在半个字上的输出也读得完', async () => {
  const ws = workspace({ readBytes: 7 });
  const run = (call_id: string, command: string) =>
    ws
      .handle('process.start', { call_id, command, timeout_ms: 20_000 })
      .then(() => follow(ws, call_id));
  const text = '中文输出abc，表情🙂也完整🙂🙂。\n'.repeat(5);
  file('text', text);
  expect((await run('text', 'cat text')).out).toBe(text);

  // half a character so far: waited for, not handed out, and not asked for over and over
  const slow = await run('slow', `printf 'a\\344\\275'; sleep 1; printf '\\240b'`);
  expect(slow.out).toBe('a你b');
  expect(slow.reads).toBeLessThan(6);

  const half = await run('half', `printf 'a\\344\\275'; exit 3`);
  expect(half).toMatchObject({ out: 'a\ufffd', exited: { code: 3 } });
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => 255 - i));
  file('bytes', bytes);
  expect((await run('bytes', 'cat bytes')).out).toContain('~}|{');

  const r = (cut: string) => ws.handle('fs.read', { path: cut });
  file('cut', '中文字');
  expect(await r('cut')).toMatchObject({ content: '中文', size: 9, truncated: true });
  file('whole', 'ab中');
  expect(await r('whole')).toMatchObject({ content: 'ab中', truncated: false });
});

it('搜索跳过 git 忽略的，直接指定被忽略的目录时照样搜', async () => {
  const ws = workspace();
  const found = async (dir?: string) => {
    const r = (await ws.handle('fs.search', {
      pattern: 'needle',
      ...(dir ? { path: dir } : {}),
    })) as { hits: { path: string }[] };
    return r.hits.map((h) => h.path).sort();
  };
  file('app/.git/config', 'needle');
  file('app/.gitignore', 'dist/\n*.log\n/only-here\n');
  file('app/src/a.ts', 'needle');
  file('app/src/a.log', 'needle');
  file('app/dist/a.js', 'needle');
  file('app/dist/deep/b.js', 'needle');
  file('app/only-here', 'needle');
  file('app/src/only-here', 'needle');
  // a folder's own rules add to those above it, and may take one back
  file('app/web/.gitignore', '!keep.log\ngen\n');
  file('app/web/keep.log', 'needle');
  file('app/web/gen/c.ts', 'needle');
  file('app/src/gen/c.ts', 'needle');
  // another repository inside has rules of its own only
  file('app/lib/.git/config', '');
  file('app/lib/x.log', 'needle');
  const all = [
    'app/lib/x.log',
    'app/src/a.ts',
    'app/src/gen/c.ts',
    'app/src/only-here',
    'app/web/keep.log',
  ];
  expect(await found()).toEqual(all);
  expect(await found('app')).toEqual(all);
  expect(await found('app/web')).toEqual(['app/web/keep.log']);
  expect(await found('app/dist')).toEqual(['app/dist/a.js', 'app/dist/deep/b.js']);
  expect(await found('app/dist/deep')).toEqual(['app/dist/deep/b.js']);
});

/** waits for the run's record and returns it */
async function recordOf() {
  for (let i = 0; i < 100; i++) {
    for (const run of fs.readdirSync(path.join(base, 'me', 'runs'))) {
      const record = path.join(base, 'me', 'runs', run, 'pid.json');
      if (fs.existsSync(record)) return record;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the run never started');
}

it('编号已经是别的程序的了：不给它发信号，这个运行算没了', async () => {
  const ws = workspace();
  await ws.handle('process.start', { call_id: 'run', command: 'sleep 60', timeout_ms: 60_000 });
  const record = await recordOf();
  const { atimeMs, mtimeMs } = fs.statSync(record);
  const was = JSON.parse(fs.readFileSync(record, 'utf8')) as { pid: number; watcher: number };
  // its watcher dies without a word, and the system gives the number to a program started later
  process.kill(was.watcher, 'SIGKILL');
  process.kill(windows ? was.pid : -was.pid, 'SIGKILL');
  await new Promise((r) => setTimeout(r, 3_000));
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
    detached: true,
    stdio: 'ignore',
  });
  const ended = new Promise((r) => other.once('exit', () => r('ended')));
  try {
    fs.writeFileSync(record, JSON.stringify({ ...was, pid: other.pid, watcher: other.pid }));
    fs.utimesSync(record, atimeMs / 1000, mtimeMs / 1000);
    expect(await ws.handle('process.signal', { call_id: 'run', signal: 'KILL' })).toEqual({
      sent: false,
    });
    const still = new Promise((r) => setTimeout(() => r('still there'), 500));
    expect(await Promise.race([ended, still])).toBe('still there');
    expect(await ws.handle('process.read', { call_id: 'run' })).toMatchObject({
      exited: { code: null, signal: null, timed_out: false },
    });
  } finally {
    other.kill('SIGKILL');
  }
});

it('输出超过上限就结束这条命令，末尾写明原因', async () => {
  const ws = workspace({ outputBytes: 1024 * 1024 });
  const loop = (what: string) => `while :; do echo ${what}; done`;
  await ws.handle('process.start', {
    call_id: 'loud',
    command: `${loop('one')} & ${loop('two')}`,
    timeout_ms: 60_000,
  });
  const r = await follow(ws, 'loud');
  expect(r.exited).toEqual({ code: null, signal: 'SIGKILL', timed_out: false });
  expect(r.out.trimEnd().split('\n').at(-1)).toBe('Stopped: it printed more than 1 MB.');
  // and nothing of it goes on printing
  const log = path.join(path.dirname(await recordOf()), 'out.log');
  const size = fs.statSync(log).size;
  await new Promise((done) => setTimeout(done, 500));
  expect(fs.statSync(log).size).toBe(size);
});
