// 反向验证（docs/06 §16.12 第 5 步）：在修好的代码上撤掉改动里不是测试的部分、留着测试，复现测试必须重新失败。
// 靠测试那边的改动才「修好」的交付在这一步被戳穿。真实的 git 仓库，检查在本机进程里真的跑。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StepAssignment } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultSlots, SlotPool } from '../src/runner/slots.ts';
import { processSandbox } from '../src/sandbox/process.ts';
import { WORK } from '../src/sandbox/sandbox.ts';
import { replayStep } from '../src/steps/replay.ts';
import { Workspaces } from '../src/steps/workspace.ts';

const RELAY_DIR = path.resolve(import.meta.dirname, '../../../infra/sandbox');
const spec = { id: 'r', name: 'demo', ref: 'main', build_command: 'true', test_command: 'sh' };
let root = '';
let origin = '';
let workspaces: Workspaces;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

/**
 * A flow whose branch changes a.txt from old to fixed and brings the repro test check.test.sh; `extra`
 * are more files of the change.
 */
function flow(id: string, repro: string, extra: Record<string, string> = {}) {
  const flowDir = path.join(root, `flow-${id}`);
  const workDir = path.join(flowDir, 'work');
  const repoDir = path.join(workDir, 'demo');
  fs.mkdirSync(repoDir, { recursive: true });
  git(repoDir, 'init', '-q', '-b', 'main');
  git(repoDir, 'remote', 'add', 'origin', origin);
  fs.writeFileSync(path.join(repoDir, 'a.txt'), 'old\n');
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-qm', 'base');
  const base = git(repoDir, 'rev-parse', 'HEAD');
  git(repoDir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const branch = `fix/demo/${id}`;
  git(repoDir, 'checkout', '-qb', branch);
  fs.writeFileSync(path.join(repoDir, 'a.txt'), 'fixed\n');
  fs.writeFileSync(path.join(repoDir, 'check.test.sh'), repro);
  for (const [f, text] of Object.entries(extra)) {
    fs.mkdirSync(path.dirname(path.join(repoDir, f)), { recursive: true });
    fs.writeFileSync(path.join(repoDir, f), text);
  }
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-qm', 'fix');
  const head = git(repoDir, 'rev-parse', 'HEAD');
  fs.writeFileSync(
    path.join(flowDir, 'state.json'),
    JSON.stringify({
      branch,
      mounts: [{ host: workDir, container: WORK.container, env: WORK.env }],
      delivery: {
        root_cause: 'r',
        summary: 's',
        verification: 'v',
        repro_tests: ['demo/check.test.sh'],
      },
      changes: [
        {
          repo: 'demo',
          base_sha: base,
          head_sha: head,
          files: ['M a.txt', 'A check.test.sh', ...Object.keys(extra).map((f) => `A ${f}`)],
          added: 2,
          deleted: 1,
        },
      ],
    }),
  );
}

const replay = (id: string) =>
  replayStep({
    sandbox: processSandbox({
      root: path.join(root, 'runs'),
      contextDir: RELAY_DIR,
      seatbelt: false,
      denyRead: [],
      shared: [],
    }),
    slots: new SlotPool(defaultSlots(4, 8)),
    workspaces,
    gitAuth: async () => ({}) as never,
  })(
    {
      flow_instance_id: id,
      node_key: 'verify',
      attempt_no: 1,
      config: { action: 'replay', checks: ['replay'] },
      repos: [spec],
    } as unknown as StepAssignment,
    new AbortController().signal,
  );

const FIXED = '0f0f0f0f-0000-4000-8000-000000000011';
const BY_TESTS = '0f0f0f0f-0000-4000-8000-000000000012';

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-reverse-'));
  origin = path.join(root, 'origin.git');
  fs.mkdirSync(origin);
  git(origin, 'init', '-q', '--bare');
  // the code's own change makes the repro pass
  flow(FIXED, 'grep -q fixed a.txt\n');
  // the repro passes on a test file the change brought, whatever the code says
  flow(BY_TESTS, 'grep -q fixed a.txt || test -f __tests__/stub.js\n', {
    '__tests__/stub.js': 'export {};\n',
  });
  workspaces = new Workspaces({
    sandbox: {} as never,
    root,
    cacheRoot: root,
    gitAuth: async () => ({}) as never,
  });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('撤掉代码改动、留着测试：复现重新失败才算修好；靠测试那边的改动通过的被拦下', async () => {
  const fixed = await replay(FIXED);
  expect(fixed).toMatchObject({
    outcome: 'done',
    output: {
      verdict: { repro_fails_before: true, repro_passes_after: true, repro_fails_reversed: true },
      results: { 'base-repro-demo': 1, 'head-repro-demo': 0, 'reverse-repro-demo': 1 },
    },
  });
  // its log section says the repro had to fail, and did
  expect(fixed.log).toContainEqual(
    expect.objectContaining({ kind: 'reverse-repro', repo: 'demo', ok: true }),
  );

  const byTests = await replay(BY_TESTS);
  expect(byTests).toMatchObject({
    outcome: 'failed',
    error: 'replay failed: reverse-repro-demo',
    output: {
      verdict: { repro_fails_before: true, repro_passes_after: true, repro_fails_reversed: false },
    },
  });
  // the work tree is back on the branch, the code it took out returned
  const repoDir = path.join(root, `flow-${BY_TESTS}`, 'work', 'demo');
  expect(fs.readFileSync(path.join(repoDir, 'a.txt'), 'utf8')).toBe('fixed\n');
  expect(git(repoDir, 'status', '--porcelain')).toBe('');
});
