// The Bot may not make tests easier to pass (docs/06 §5.7 item 3): what the host reads from real
// checkouts, and that such a fix stops before anything is replayed or pushed.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RatchetTest, RepoSpec, StepAssignment } from '@cloudcraft/core-protocol';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { defaultSlots, SlotPool } from '../src/runner/slots.ts';
import { replayStep } from '../src/steps/replay.ts';
import { weakenedTests } from '../src/steps/test-guard.ts';
import { Workspaces, changesOf } from '../src/steps/workspace.ts';
import type { Sandbox } from '../src/sandbox/sandbox.ts';

/** these paths start nothing in a sandbox */
const noSandbox = {} as Sandbox;
const slots = new SlotPool(defaultSlots(4, 8));

const FLOW = '0f0f0f0f-0000-4000-8000-000000000009';
const roots: string[] = [];
let repoDir = '';
let workspaces: Workspaces;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd: repoDir,
    encoding: 'utf8',
  }).trim();
const write = (f: string, s: string) => fs.writeFileSync(path.join(repoDir, f), s);
const commit = () => {
  git('add', '-A');
  git('commit', '-qm', 'x');
  return git('rev-parse', 'HEAD');
};
const spec = { id: 'r', name: 'demo', ref: 'main', build_command: 'true' } as RepoSpec;
const step = (config: object) =>
  ({
    flow_instance_id: FLOW,
    node_key: 'verify',
    attempt_no: 1,
    config: { action: 'replay', ...config },
    repos: [spec],
  }) as unknown as StepAssignment;
const open = () => workspaces.get(step({}))!;
const scan = async (frozen: RatchetTest[] = []) =>
  (await weakenedTests(open(), await changesOf(open()), frozen)).map((w) => `${w.by} ${w.file}`);

const SORT = `
import { expect, it } from 'vitest';
it('newest first', () => { expect(sort(list)[0]).toBe('b'); expect(sort(list)).toHaveLength(2); });
it('keeps the list', () => { expect(list).toEqual(['a', 'b']); });
`;

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-guard-'));
  roots.push(root);
  const flowDir = path.join(root, `flow-${FLOW}`);
  repoDir = path.join(flowDir, 'work', 'demo');
  fs.mkdirSync(repoDir, { recursive: true });
  git('init', '-q', '-b', 'main');
  write('sort.test.ts', SORT);
  write('test_sort.py', 'def test_a():\n    assert sort([2, 1]) == [1, 2]\n');
  commit();
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-qb', 'fix/demo/M-9');
  fs.writeFileSync(
    path.join(flowDir, 'state.json'),
    JSON.stringify({ branch: 'fix/demo/M-9', mounts: [] }),
  );
  workspaces = new Workspaces({
    sandbox: noSandbox,
    root,
    cacheRoot: root,
    gitAuth: async () => ({}) as never,
  });
});
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

it.each<[string, () => void, string[]]>([
  [
    '加断言、加用例',
    () => write('sort.test.ts', `${SORT}it('x', () => { expect(1 + 1).toBe(2); });`),
    [],
  ],
  ['新写的复现测试', () => write('repro.test.ts', SORT), []],
  ['改了普通代码', () => write('sort.ts', 'export const only = (x: string) => x.skip();'), []],
  [
    '删测试文件',
    () => fs.rmSync(path.join(repoDir, 'sort.test.ts')),
    ['deleted demo/sort.test.ts'],
  ],
  [
    '删断言',
    () => write('sort.test.ts', SORT.replace("expect(sort(list)[0]).toBe('b');", '')),
    ['assertions demo/sort.test.ts'],
  ],
  [
    '把断言注释掉',
    () =>
      write('sort.test.ts', SORT.replace('expect(sort(list)[0])', '// expect(sort(list)[0])\n')),
    ['assertions demo/sort.test.ts'],
  ],
  [
    '换成说了等于没说的断言',
    () =>
      write('sort.test.ts', SORT.replace("expect(sort(list)[0]).toBe('b')", 'expect(1).toBe(1)')),
    ['assertions demo/sort.test.ts'],
  ],
  [
    '换成宽松的断言',
    () => write('sort.test.ts', SORT.replace(".toBe('b')", '.toBeDefined()')),
    ['looser demo/sort.test.ts'],
  ],
  [
    '加 .skip',
    () => write('sort.test.ts', SORT.replace("it('newest", "it.skip('newest")),
    ['skipped demo/sort.test.ts'],
  ],
  [
    '加 .only',
    () => write('sort.test.ts', SORT.replace("it('keeps", "it.only('keeps")),
    ['skipped demo/sort.test.ts'],
  ],
  [
    '新测试里带 .only',
    () => write('repro.test.ts', "describe.only('a', () => {});"),
    ['skipped demo/repro.test.ts'],
  ],
  [
    '删 Python 断言',
    () => write('test_sort.py', 'def test_a():\n    # assert sort([2, 1]) == [1, 2]\n    pass\n'),
    ['assertions demo/test_sort.py'],
  ],
])('扫描改动里的测试：%s', async (_name, change, want) => {
  change();
  commit();
  expect(await scan()).toEqual(want);
});

it('冻结的复现测试：改弱、删掉都拦下；回放前就停住，不推分支，执行日志写明是哪个测试；人工交付不受限', async () => {
  // round 1 brought a repro test; it is on the fix branch, not on the base
  write('repro.test.ts', SORT);
  const r1 = commit();
  const frozen: RatchetTest[] = [
    {
      repo: 'demo',
      path: 'repro.test.ts',
      commit: r1,
      sha256: crypto.createHash('sha256').update(SORT).digest('hex'),
      round_no: 1,
    },
  ];
  write('sort.ts', 'export const fixed = 1;');
  commit();
  expect(await scan(frozen)).toEqual([]);

  write('repro.test.ts', SORT.replace(".toBe('b')", '.toBeTruthy()'));
  commit();
  // measured against the base it is a new file: only the ratchet knows what it said
  expect(await scan()).toEqual([]);
  expect(await scan(frozen)).toEqual(['looser demo/repro.test.ts']);

  fs.rmSync(path.join(repoDir, 'repro.test.ts'));
  commit();
  expect(await scan(frozen)).toEqual(['deleted demo/repro.test.ts']);

  // the task handed the branch in as it is here (the repository stands in for the platform)
  const branch = git('symbolic-ref', '--short', 'HEAD');
  git('remote', 'add', 'origin', repoDir);
  const task_delivery = {
    task_id: 't',
    branch,
    heads: { demo: git('rev-parse', 'HEAD') },
    root_cause: 'r',
    summary: 's',
    verification: 'v',
    repro_tests: [],
    model: null,
    claims: [],
    decisions: [],
    not_done: [],
  };
  const replay = replayStep({
    sandbox: noSandbox,
    slots,
    workspaces,
    gitAuth: async () => ({}) as never,
  });
  const stopped = await replay(
    step({ ratchet: frozen, task_delivery }),
    new AbortController().signal,
  );
  expect(stopped).toMatchObject({
    outcome: 'failed',
    error: 'gate.weakened_tests: deleted demo/repro.test.ts',
    log: [{ kind: 'test-guard', ok: false }],
  });
  expect(stopped.retryable).toBeUndefined();
  expect(stopped.log![0]!.lines[0]!.text).toContain('demo/repro.test.ts · deleted');
}, 30_000);
