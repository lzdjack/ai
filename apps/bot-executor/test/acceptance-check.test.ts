// 盲写的验收检查（docs/06 §16.12 第 2、3、5 步）：写它的任务看不到改动，只在原代码上加测试文件、推到自己的分支；
// 回放把它叠到改之前、改之后、撤掉修复三处各跑一次：改之前要失败（失败输出里有它说的那句），改之后要通过，撤掉
// 修复要重新失败。改之后没过退回给 AI；检查自己靠不住（改之前不失败、分支上改了别的文件）交给人。真实的 git 仓库，
// 检查在本机进程里真的跑。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AcceptanceHandover, StepAssignment, TaskDelivery } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultSlots, SlotPool } from '../src/runner/slots.ts';
import { processSandbox } from '../src/sandbox/process.ts';
import { WORK } from '../src/sandbox/sandbox.ts';
import { replayStep } from '../src/steps/replay.ts';
import { Workspaces } from '../src/steps/workspace.ts';

const spec = { id: 'r', name: 'demo', ref: 'main', build_command: 'true', test_command: 'sh' };
const EXPECTED = 'expected a.txt to say fixed';
/** the check the blind task writes: it asserts what the ticket asks, a.txt saying fixed */
const CHECK = `grep -q fixed a.txt || { echo "AssertionError: ${EXPECTED}"; exit 1; }\n`;
let root = '';
let origin = '';
let workspaces: Workspaces;
const acceptance: Record<string, AcceptanceHandover> = {};
const handed: Record<string, TaskDelivery & { branch: string }> = {};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
const write = (dir: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
};

/**
 * A flow on a.txt = old: the blind task's branch adds `check` from the base and pushes it, then the
 * fix changes `fix` on the round's branch, with its own repro test check.test.sh.
 */
function flow(id: string, check: Record<string, string>, fix: Record<string, string>) {
  const flowDir = path.join(root, `flow-${id}`);
  const workDir = path.join(flowDir, 'work');
  const repoDir = path.join(workDir, 'demo');
  fs.mkdirSync(repoDir, { recursive: true });
  git(repoDir, 'init', '-q', '-b', 'main');
  git(repoDir, 'remote', 'add', 'origin', origin);
  write(repoDir, { 'a.txt': 'old\n' });
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-qm', 'base');
  const base = git(repoDir, 'rev-parse', 'HEAD');
  git(repoDir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  // the blind task: from the base, its own branch, pushed
  const blind = `ai/${id.slice(-8)}`;
  git(repoDir, 'checkout', '-qb', blind);
  write(repoDir, check);
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-qm', 'acceptance check');
  const acc = git(repoDir, 'rev-parse', 'HEAD');
  git(repoDir, 'push', '-q', 'origin', blind);
  // the fix, on the round's branch; the blind branch is not kept here
  const branch = `fix/demo/${id}`;
  git(repoDir, 'checkout', '-qb', branch, base);
  git(repoDir, 'branch', '-qD', blind);
  git(repoDir, 'update-ref', '-d', `refs/remotes/origin/${blind}`);
  git(repoDir, 'gc', '-q', '--prune=now');
  write(repoDir, { ...fix, 'check.test.sh': 'test -f b.txt || grep -q fixed a.txt\n' });
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-qm', 'fix');
  // the fixing task pushed its branch and handed it in
  git(repoDir, 'push', '-q', 'origin', branch);
  acceptance[id] = {
    id,
    branch: blind,
    heads: { demo: acc },
    tests: ['demo/accept/a.test.ts'],
    expected: EXPECTED,
  };
  handed[id] = {
    task_id: 't',
    branch,
    heads: { demo: git(repoDir, 'rev-parse', 'HEAD') },
    root_cause: 'r',
    summary: 's',
    verification: 'v',
    repro_tests: ['demo/check.test.sh'],
    model: null,
    claims: [],
    decisions: [],
    not_done: [],
  };
  fs.writeFileSync(
    path.join(flowDir, 'state.json'),
    JSON.stringify({
      branch,
      mounts: [{ host: workDir, container: WORK.container, env: WORK.env }],
    }),
  );
}

/**
 * The same flow with an app next to demo that reads demo's a.txt, as an app does a library it links:
 * the check is in the app, which the fix leaves as it was.
 */
function flowInApp(id: string, fix: Record<string, string>) {
  flow(id, { 'accept/a.test.ts': CHECK }, fix);
  const appOrigin = path.join(root, `app-${id}.git`);
  const dir = path.join(root, `flow-${id}`, 'work', 'app');
  fs.mkdirSync(appOrigin);
  git(appOrigin, 'init', '-q', '--bare');
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'remote', 'add', 'origin', appOrigin);
  write(dir, { 'app.txt': 'app\n' });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'app');
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const { branch } = acceptance[id]!;
  git(dir, 'checkout', '-qb', branch);
  write(dir, { 'accept/app.test.ts': CHECK.replace('a.txt', '../demo/a.txt') });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'acceptance check');
  acceptance[id] = {
    ...acceptance[id]!,
    heads: { app: git(dir, 'rev-parse', 'HEAD') },
    tests: ['app/accept/app.test.ts'],
  };
  git(dir, 'push', '-q', 'origin', branch);
  git(dir, 'checkout', '-q', 'main');
}

const replay = (id: string, repos = [spec]) =>
  replayStep({
    sandbox: processSandbox({
      root: path.join(root, 'runs'),
      osSandbox: false,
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
      config: {
        action: 'replay',
        checks: ['replay'],
        acceptance: acceptance[id],
        task_delivery: handed[id],
      },
      repos,
    } as unknown as StepAssignment,
    new AbortController().signal,
  );

const FIXED = '0f0f0f0f-0000-4000-8000-000000000021';
const NOT_FIXED = '0f0f0f0f-0000-4000-8000-000000000022';
const WEAK = '0f0f0f0f-0000-4000-8000-000000000023';
const WROTE_CODE = '0f0f0f0f-0000-4000-8000-000000000024';
const IN_APP = '0f0f0f0f-0000-4000-8000-000000000025';
const IN_APP_NOT_FIXED = '0f0f0f0f-0000-4000-8000-000000000026';
const both = [spec, { ...spec, id: 'a', name: 'app' }];

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-accept-'));
  origin = path.join(root, 'origin.git');
  fs.mkdirSync(origin);
  git(origin, 'init', '-q', '--bare');
  flow(FIXED, { 'accept/a.test.ts': CHECK }, { 'a.txt': 'fixed\n' });
  // the fix makes its own repro pass, not what the ticket asks
  flow(NOT_FIXED, { 'accept/a.test.ts': CHECK }, { 'a.txt': 'old\n', 'b.txt': 'x\n' });
  // a check that passes on the code before the change proves nothing
  flow(WEAK, { 'accept/a.test.ts': 'true\n' }, { 'a.txt': 'fixed\n' });
  // the blind task changed the code, too
  flow(WROTE_CODE, { 'accept/a.test.ts': CHECK, 'a.txt': 'fixed\n' }, { 'a.txt': 'fixed\n' });
  flowInApp(IN_APP, { 'a.txt': 'fixed\n' });
  flowInApp(IN_APP_NOT_FIXED, { 'a.txt': 'old\n', 'b.txt': 'x\n' });
  workspaces = new Workspaces({
    sandbox: {} as never,
    root,
    cacheRoot: root,
    gitAuth: async () => ({}) as never,
  });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('验收检查改之前失败、改之后通过、撤掉修复重新失败；改之后没过退回给 AI', async () => {
  const fixed = await replay(FIXED);
  expect(fixed).toMatchObject({
    outcome: 'done',
    output: {
      acceptance_id: FIXED,
      verdict: {
        acceptance_fails_before: true,
        acceptance_passes_after: true,
        acceptance_fails_reversed: true,
      },
      results: { 'base-accept-demo': 1, 'head-accept-demo': 0, 'reverse-accept-demo': 1 },
    },
  });
  expect(fixed.log).toContainEqual(
    expect.objectContaining({ kind: 'base-accept', repo: 'demo', ok: true }),
  );
  // the work tree is back on the branch, without the check's files
  const repoDir = path.join(root, `flow-${FIXED}`, 'work', 'demo');
  expect(fs.existsSync(path.join(repoDir, 'accept'))).toBe(false);
  expect(git(repoDir, 'status', '--porcelain')).toBe('');

  const notFixed = await replay(NOT_FIXED);
  expect(notFixed).toMatchObject({
    outcome: 'failed',
    error: 'replay failed: head-accept-demo',
    output: {
      verdict: {
        repro_fails_before: true,
        repro_passes_after: true,
        acceptance_fails_before: true,
        acceptance_passes_after: false,
      },
    },
  });
});

it('验收检查写在修复没改的仓库里（改公共库、检查在用它的项目）：照样三处各跑一次，没过时有日志', async () => {
  const fixed = await replay(IN_APP, both);
  expect(fixed).toMatchObject({
    outcome: 'done',
    output: {
      verdict: {
        acceptance_fails_before: true,
        acceptance_passes_after: true,
        acceptance_fails_reversed: true,
      },
      results: { 'base-accept-app': 1, 'head-accept-app': 0, 'reverse-accept-app': 1 },
    },
  });
  // the app is as it was, without the check's files
  const appDir = path.join(root, `flow-${IN_APP}`, 'work', 'app');
  expect(fs.existsSync(path.join(appDir, 'accept'))).toBe(false);
  expect(git(appDir, 'status', '--porcelain')).toBe('');

  const notFixed = await replay(IN_APP_NOT_FIXED, both);
  expect(notFixed).toMatchObject({ outcome: 'failed', error: 'replay failed: head-accept-app' });
  const section = notFixed.log!.find((l) => l.kind === 'head-accept' && l.repo === 'app');
  expect(JSON.stringify(section)).toContain(EXPECTED);
});

it('检查自己靠不住的交给人，不退回给 AI：改之前就通过、写检查的分支改了代码', async () => {
  const weak = await replay(WEAK);
  expect(weak).toMatchObject({
    outcome: 'done',
    output: {
      verdict: { acceptance_fails_before: false, acceptance_passes_after: true },
      results: { 'base-accept-demo': 0 },
    },
  });

  const wrote = await replay(WROTE_CODE);
  expect(wrote.outcome).toBe('done');
  expect(wrote.output).toMatchObject({
    acceptance_id: WROTE_CODE,
    acceptance_wrong: ['M demo/a.txt'],
  });
  expect(Object.keys(wrote.output.verdict as object)).not.toContain('acceptance_fails_before');
  expect(wrote.log).toContainEqual(expect.objectContaining({ kind: 'accept-guard', ok: false }));
});
