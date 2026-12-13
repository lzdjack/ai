// 机器检查没过时的两种设置（docs/06 §5.7）：「停下来回去重修」照旧失败、不推分支；「只提醒」照样推分支，
// 带上没过的检查交给审核。真实的 git 仓库，容器换成按行回结果的替身。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StepAssignment } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultSlots, SlotPool } from '../src/runner/slots.ts';
import type { RunResult, Sandbox } from '../src/sandbox/sandbox.ts';
import { replayStep } from '../src/steps/replay.ts';
import { Workspaces } from '../src/steps/workspace.ts';

const FLOW = '0f0f0f0f-0000-4000-8000-000000000003';
const BRANCH = 'fix/demo/M-3';
const spec = {
  id: 'r',
  name: 'demo',
  ref: 'main',
  typecheck_command: 'tsc',
  test_command: 'vitest',
};
let root = '';
let repoDir = '';
let origin = '';
let head = '';
let workspaces: Workspaces;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
const pushed = () => git(origin, 'branch', '--list', BRANCH) !== '';

const GOOD = {
  'base-repro-demo': 1,
  'head-repro-demo': 0,
  'head-typecheck-demo': 0,
  'head-tests-demo': 0,
};
const TYPE_ERROR = "src/money.ts(18,9): error TS2322: Type 'string' is not assignable";

const replay = (gate: string, results: Record<string, number>, run: Partial<RunResult> = {}) => {
  const sandbox = {
    run: async () => ({
      ok: true,
      exitCode: 0,
      timedOut: false,
      ms: 1,
      output: [
        'LOG head-typecheck-demo > tsc',
        `LOG head-typecheck-demo ${TYPE_ERROR}`,
        ...Object.entries(results).map(([k, v]) => `RESULT ${k} ${v}`),
      ].join('\n'),
      ...run,
    }),
  } as unknown as Sandbox;
  return replayStep({
    sandbox,
    slots: new SlotPool(defaultSlots(4, 8)),
    workspaces,
    gitAuth: async () => ({}) as never,
  })(
    {
      flow_instance_id: FLOW,
      node_key: 'verify',
      attempt_no: 1,
      config: { action: 'replay', gate },
      repos: [spec],
    } as unknown as StepAssignment,
    new AbortController().signal,
  );
};

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-soft-'));
  origin = path.join(root, 'origin.git');
  fs.mkdirSync(origin);
  git(origin, 'init', '-q', '--bare');
  const flowDir = path.join(root, `flow-${FLOW}`);
  repoDir = path.join(flowDir, 'work', 'demo');
  fs.mkdirSync(repoDir, { recursive: true });
  const write = (name: string, text: string) => {
    fs.writeFileSync(path.join(repoDir, name), text);
    git(repoDir, 'add', '-A');
    git(repoDir, 'commit', '-qm', name);
    return git(repoDir, 'rev-parse', 'HEAD');
  };
  git(repoDir, 'init', '-q', '-b', 'main');
  git(repoDir, 'remote', 'add', 'origin', origin);
  const base = write('a.ts', 'old\n');
  git(repoDir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(repoDir, 'checkout', '-qb', BRANCH);
  fs.writeFileSync(path.join(repoDir, 'a.ts'), 'fixed\n');
  head = write(
    'a.test.ts',
    "import { expect, it } from 'vitest';\nit('a', () => expect(1 + 1).toBe(2));\n",
  );
  fs.writeFileSync(
    path.join(flowDir, 'state.json'),
    JSON.stringify({
      branch: BRANCH,
      mounts: [],
      delivery: {
        root_cause: 'r',
        summary: 's',
        verification: 'v',
        repro_tests: ['demo/a.test.ts'],
      },
      changes: [
        {
          repo: 'demo',
          base_sha: base,
          head_sha: head,
          files: ['M a.ts', 'A a.test.ts'],
          added: 3,
          deleted: 1,
        },
      ],
    }),
  );
  workspaces = new Workspaces({
    sandbox: {} as Sandbox,
    root,
    cacheRoot: root,
    gitAuth: async () => ({}) as never,
  });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('停下来回去重修：没过就失败、不推分支；只提醒：推分支，带上哪项没过、哪个仓、报了什么错', async () => {
  const bad = { ...GOOD, 'head-typecheck-demo': 2 };
  expect(await replay('hard', bad)).toMatchObject({
    outcome: 'failed',
    error: 'replay failed: head-typecheck-demo',
  });
  expect(pushed()).toBe(false);

  // the run itself broke, or ran out of time: nothing was learnt about the change, so it still stops
  for (const run of [
    { ok: false, timedOut: true, exitCode: null },
    { ok: false, exitCode: 1 },
  ])
    expect(await replay('soft', bad, run)).toMatchObject({ outcome: 'failed' });
  expect(await replay('soft', { ...bad, 'base-build-demo': 1 })).toMatchObject({
    outcome: 'failed',
  });
  expect(pushed()).toBe(false);

  const soft = await replay('soft', bad);
  expect(soft).toMatchObject({
    outcome: 'done',
    output: {
      verdict: {
        repro_fails_before: true,
        repro_passes_after: true,
        typecheck: false,
        tests: true,
      },
      failed_checks: [{ key: 'typecheck', repo: 'demo', line: TYPE_ERROR }],
      pushed: [{ repo: 'demo', branch: BRANCH, head_sha: head }],
    },
  });
  expect(soft.error).toBeUndefined();
  expect(git(origin, 'rev-parse', BRANCH)).toBe(head);

  // the repro still failing after the fix is let through the same way; all held: nothing to tell
  expect((await replay('soft', { ...GOOD, 'head-repro-demo': 1 })).output).toMatchObject({
    failed_checks: [{ key: 'repro_passes_after', repo: 'demo' }],
  });
  expect((await replay('soft', GOOD)).output).not.toHaveProperty('failed_checks');
});
