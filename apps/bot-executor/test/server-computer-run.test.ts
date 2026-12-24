// The environment of a run on a server computer (docs/06 §16.8): the executor is root there and runs are
// another user's, with an environment of their own instead of the executor's.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProcessReadResult } from '@cloudcraft/core-protocol/computer';
import { expect, it } from 'vitest';
import { computerWorkspace } from '../src/computer/workspace.ts';

it.skipIf(process.platform === 'win32')(
  '命令拿得到 PATH（npm 这类用 env 找 node 的脚本才能跑），拿不到执行器自己的环境变量',
  async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-server-run-')));
    fs.mkdirSync(path.join(base, 'root'));
    process.env.CC_TEST_EXECUTOR_ONLY = 'secret';
    const ws = computerWorkspace({
      root: path.join(base, 'root'),
      dir: path.join(base, 'me'),
      isolation: 'container',
      runAs: { uid: process.getuid!(), gid: process.getgid!(), home: base },
      runEnv: { CC_TEST_GIVEN: 'yes' },
    });
    try {
      await ws.handle('process.start', { call_id: 'env', command: 'env', timeout_ms: 20_000 });
      let out = '';
      for (let offset = 0; ;) {
        const r = (await ws.handle('process.read', {
          call_id: 'env',
          after_offset: offset,
          wait_ms: 5_000,
        })) as ProcessReadResult;
        out += r.data;
        offset = r.offset;
        if (r.exited) break;
      }
      const env = out.split('\n');
      expect(env).toContain(`PATH=${process.env.PATH}`);
      expect(env).toContain('CC_TEST_GIVEN=yes');
      expect(out).not.toContain('CC_TEST_EXECUTOR_ONLY');
    } finally {
      delete process.env.CC_TEST_EXECUTOR_ONLY;
      await ws.close();
      fs.rmSync(base, { recursive: true, force: true });
    }
  },
);

it('电脑里的程序不经转译、由 Node 直接从源码起得来（服务端电脑的容器里就是这样起的）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-server-start-'));
  try {
    // no tsx, unlike this test: whatever main.ts imports has to survive Node's own type stripping
    const r = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../src/computer/main.ts', import.meta.url))],
      {
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          CC_COMPUTER_ROOT: dir,
          CC_COMPUTER_DIR: path.join(dir, 'me'),
          CC_COMPUTER_ISOLATION: 'host',
        },
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    // it got as far as asking for a code, so every module loaded
    expect(r.stderr).toContain('this computer is not connected yet');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
