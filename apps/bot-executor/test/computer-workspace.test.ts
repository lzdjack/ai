// What the AI's file calls and runs keep to on any computer (docs/06 §16.25.1 PI0): what a file is
// besides its text, whole characters, what git ignores, whose process a record means, how much a run
// may print. Runs without a sandbox, so on every system.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
