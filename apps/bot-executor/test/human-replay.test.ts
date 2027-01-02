// A branch a person handed over (docs/06 §3.1 我来接手) and a diagnosis (§5.7 no_code_fix), as the replay
// reads them: real git repositories, no container — the walk-through of the whole check needs one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HumanDelivery, RepoSpec, StepAssignment } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultSlots, SlotPool } from '../src/runner/slots.ts';
import { replayStep } from '../src/steps/replay.ts';
import { Workspaces, changesOf, diagnosisChanges, touchedTests } from '../src/steps/workspace.ts';
import type { Sandbox } from '../src/sandbox/sandbox.ts';

/** these paths start nothing in a sandbox */
const noSandbox = {} as Sandbox;
const slots = new SlotPool(defaultSlots(4, 8));

const FLOW = '0f0f0f0f-0000-4000-8000-000000000001';
let root = '';
let repoDir = '';
let workspaces: Workspaces;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd: repoDir,
    encoding: 'utf8',
  }).trim();
const spec = { id: 'r', name: 'demo', ref: 'main', build_command: 'true' } as RepoSpec;
const replay = (heads: Record<string, string>) => {
  const human: HumanDelivery = { root_cause: 'a', summary: 'b', verification: 'c', heads };
  const step = {
    flow_instance_id: FLOW,
    node_key: 'verify',
    attempt_no: 1,
    config: { action: 'replay', human_delivery: human },
    repos: [spec],
  } as unknown as StepAssignment;
  return replayStep({ sandbox: noSandbox, slots, workspaces, gitAuth: async () => ({}) as never })(
    step,
    new AbortController().signal,
  );
};

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-human-'));
  const flowDir = path.join(root, `flow-${FLOW}`);
  repoDir = path.join(flowDir, 'work', 'demo');
  fs.mkdirSync(repoDir, { recursive: true });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repoDir, 'a.test.ts'), 'old\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-qb', 'fix/demo/M-1');
  fs.writeFileSync(
    path.join(flowDir, 'state.json'),
    JSON.stringify({ branch: 'fix/demo/M-1', mounts: [] }),
  );
  workspaces = new Workspaces({
    sandbox: noSandbox,
    root,
    cacheRoot: root,
    gitAuth: async () => ({}) as never,
  });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('人工交付：分支没有改动、提交后又推过都不收；改动和动到的已有测试由执行器自己从 git 读', async () => {
  const base = git('rev-parse', 'HEAD');
  expect(await replay({ demo: base })).toMatchObject({
    outcome: 'failed',
    error: 'human.no_changes',
  });

  fs.writeFileSync(path.join(repoDir, 'a.ts'), 'fixed\n');
  fs.writeFileSync(path.join(repoDir, 'a.test.ts'), 'new\n');
  git('add', '-A');
  git('commit', '-qm', 'by hand');
  expect(await replay({ demo: base })).toMatchObject({
    outcome: 'failed',
    error: 'human.head_moved:demo',
  });

  const ws = workspaces.get({ flow_instance_id: FLOW, repos: [spec] } as never)!;
  const changes = await changesOf(ws);
  expect(changes).toEqual([
    {
      repo: 'demo',
      base_sha: base,
      head_sha: git('rev-parse', 'HEAD'),
      files: ['M a.test.ts', 'A a.ts'],
      added: 2,
      deleted: 1,
    },
  ]);
  expect(touchedTests(changes, [])).toEqual(['M demo/a.test.ts']);
});

it('代码目录不在了：没法检查，标可重跑；分支上的结论不标', async () => {
  const gone = await replayStep({
    sandbox: noSandbox,
    slots,
    workspaces,
    gitAuth: async () => ({}) as never,
  })(
    {
      flow_instance_id: '0f0f0f0f-0000-4000-8000-000000000002',
      node_key: 'verify',
      attempt_no: 1,
      config: { action: 'replay' },
      repos: [spec],
    } as unknown as StepAssignment,
    new AbortController().signal,
  );
  expect(gone).toMatchObject({ outcome: 'failed', retryable: true });
  expect(gone.error).toMatch(/^workspace_lost/);
  const moved = await replay({ demo: 'f'.repeat(40) });
  expect(moved.error).toBe('human.head_moved:demo');
  expect(moved.retryable).toBeUndefined();
});

it('诊断结论：只许新增它带的测试文件；没带测试直接交给人定，不推分支', async () => {
  const changes = [
    {
      repo: 'demo',
      base_sha: 'b',
      head_sha: 'h',
      files: ['A x.test.ts', 'M a.ts', 'M a.test.ts'],
      added: 1,
      deleted: 1,
    },
  ];
  expect(diagnosisChanges(changes, ['demo/x.test.ts', 'demo/a.test.ts'])).toEqual([
    'demo/a.ts',
    'demo/a.test.ts',
  ]);
  // an earlier round's change that was undone again: nothing is left of it
  expect(diagnosisChanges([{ ...changes[0]!, files: [] }], [])).toEqual([]);

  // the task concluded no code has to change and pushed nothing
  const step = {
    flow_instance_id: FLOW,
    node_key: 'verify',
    attempt_no: 2,
    config: {
      action: 'replay',
      task_delivery: {
        task_id: 't',
        branch: 'fix/demo/M-1',
        heads: {},
        root_cause: '回调域名没加白名单',
        summary: '代码没有问题',
        verification: '照原单点提交：返回 403',
        repro_tests: [],
        model: null,
        claims: [],
        decisions: [],
        not_done: [],
        diagnosis: { category: 'config', attempts: ['照原单点提交：返回 403'] },
      },
    },
    repos: [spec],
  } as unknown as StepAssignment;
  const r = await replayStep({
    sandbox: noSandbox,
    slots,
    workspaces,
    gitAuth: () => Promise.reject(new Error('pushes nothing')),
  })(step, new AbortController().signal);
  expect(r).toEqual({
    outcome: 'done',
    output: { network: 'none', diagnosis: true, verdict: {} },
  });
});
