// 合并冲突 (docs/06 §6.5) on real git repositories, no container: the trial merge before an MR (clean,
// already in, in conflict); a test branch's conflict is handed to the task, and the port/ branch it
// pushed is checked (a real merge of the reviewed fix/ head and the test branch) and built — fix/ never
// gets the test branch; the resolution is what the merge commit changed against git's own merge.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RepoSpec, StepAssignment } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultSlots, SlotPool } from '../src/runner/slots.ts';
import type { Sandbox } from '../src/sandbox/sandbox.ts';
import { allowLocalClones } from '../src/steps/git.ts';
import { trialMerge } from '../src/steps/trial-merge.ts';
import { Workspaces } from '../src/steps/workspace.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-trial-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
const origin = path.join(base, 'picked', 'demo');
const root = path.join(base, 'work');
const g = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], {
    cwd,
    encoding: 'utf8',
  }).trim();
const FILE = 'list.ts';
const commitOn = (branch: string, from: string, text: string) => {
  g(origin, 'checkout', '-q', '-B', branch, from);
  fs.writeFileSync(path.join(origin, FILE), text);
  g(origin, 'commit', '-qam', branch);
  return g(origin, 'rev-parse', 'HEAD');
};

const spec = { id: 'r', name: 'demo', ref: 'main', clone_url: origin, build_command: 'true' };
let fixHead = '';
let testHead = '';
const builds: string[] = [];
const sandbox = {
  run: async (o: { script: string }) => (builds.push(o.script), { ok: true, output: 'built' }),
} as unknown as Sandbox;
const workspaces = new Workspaces({ sandbox, root, cacheRoot: root, gitAuth: async () => ({}) });
// the round workspace without installing anything: fix/ cloned as Workspaces.ensure leaves it
const flowWorkspaces = {
  ensure: async (step: StepAssignment) => {
    const dir = path.join(root, `flow-${step.flow_instance_id}`);
    fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
    g(path.join(dir, 'work'), 'clone', '-q', '-b', String(step.config.branch), origin, 'demo');
    fs.writeFileSync(
      path.join(dir, 'state.json'),
      JSON.stringify({ branch: step.config.branch, mounts: [] }),
    );
    return { ws: workspaces.get(step)!, timings: [] };
  },
  release: (id: string) => workspaces.release(id),
  get: (s: StepAssignment) => workspaces.get(s),
} as unknown as Workspaces;

let n = 0;
const trial = (config: Record<string, unknown>) =>
  trialMerge({
    sandbox,
    workspaces: flowWorkspaces,
    workRoot: root,
    gitAuth: async () => ({}),
    slots: new SlotPool(defaultSlots(4, 8)),
  })(
    {
      flow_instance_id: `0f0f0f0f-0000-4000-8000-00000000000${++n}`,
      node_run_id: `run-${n}`,
      fence: 1,
      node_key: 'test_mr_trial',
      attempt_no: 1,
      config: { target_repo: 'demo', fix_branch: 'fix/demo/M-1', expect_head: fixHead, ...config },
      repos: [spec as unknown as RepoSpec],
    } as unknown as StepAssignment,
    new AbortController().signal,
  );

beforeAll(() => {
  fs.mkdirSync(origin, { recursive: true });
  allowLocalClones(() => [path.dirname(origin)]);
  g(origin, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(origin, FILE), 'return list\n');
  g(origin, 'add', '.');
  g(origin, 'commit', '-qm', 'base');
  fixHead = commitOn('fix/demo/M-1', 'main', 'return list.filter(visible)\n');
  testHead = commitOn('test', 'main', 'return list.sort(byName)\n');
  // main once the fix went in by hand
  g(origin, 'checkout', '-q', '-b', 'main-merged', 'main');
  g(origin, 'merge', '-q', '--no-ff', '-m', 'by hand', 'fix/demo/M-1');
  // leave nothing checked out that a push goes to
  g(origin, 'checkout', '-q', '--detach');
});

it('差异和审核人看过的一样不一样（06 §16.20.1 U9）：目标分支往前走了也比内容，多出别人的改动、没给起点都算不一样', async () => {
  const start = g(origin, 'rev-parse', 'main');
  const same = async (config: Record<string, unknown>) => (await trial(config)).output?.same_diff;
  expect(await same({ target_branch: 'main', reviewed_base: start })).toBe(true);
  expect(await same({ target_branch: 'main' })).toBe(false);
  // main moved on, and fix/ took it in: the base differs, the change shown is still the reviewed one
  const other = 'other.ts';
  g(origin, 'checkout', '-q', '-B', 'moved', 'main');
  fs.writeFileSync(path.join(origin, other), 'x\n');
  g(origin, 'add', '.');
  g(origin, 'commit', '-qm', 'someone else');
  const moved = g(origin, 'rev-parse', 'HEAD');
  g(origin, 'checkout', '-q', '-B', 'fix/demo/M-2', moved);
  fs.writeFileSync(path.join(origin, FILE), 'return list.filter(visible)\n');
  g(origin, 'commit', '-qam', 'fix on the moved main');
  const head = g(origin, 'rev-parse', 'HEAD');
  g(origin, 'checkout', '-q', '--detach');
  const m2 = { fix_branch: 'fix/demo/M-2', expect_head: head };
  expect(await same({ ...m2, target_branch: 'moved', reviewed_base: moved })).toBe(true);
  // into a branch without that commit, the MR brings it along: not what was reviewed
  expect(await same({ ...m2, target_branch: 'main', reviewed_base: moved })).toBe(false);
});

it('试合并：干净的、已经在目标分支上的只报告；修复分支动过就停', async () => {
  expect(await trial({ target_branch: 'main' })).toMatchObject({
    outcome: 'done',
    output: { conflict: false, head_sha: fixHead },
  });
  expect(await trial({ target_branch: 'main-merged' })).toMatchObject({
    outcome: 'done',
    output: { already_in: true, conflict: false },
  });
  // into main: a conflict is only reported, the server opens a new round for it
  expect(await trial({ target_branch: 'test' })).toMatchObject({
    outcome: 'done',
    output: { conflict: true, files: [FILE], target_head: testHead },
  });
  expect(await trial({ target_branch: 'main', expect_head: testHead })).toMatchObject({
    outcome: 'failed',
  });
});

/** What the task does on its computer: the port/ branch from fix/, the test branch merged in, pushed. */
const taskPushes = (port: string, text: string, parents = ['fix/demo/M-1', 'test']) => {
  g(origin, 'checkout', '-q', '-B', port, parents[0]!);
  try {
    g(origin, 'merge', '-q', '--no-ff', '--no-commit', ...parents.slice(1));
  } catch {
    /* in conflict: resolved below */
  }
  fs.writeFileSync(path.join(origin, FILE), text);
  g(origin, 'commit', '-qam', `Merge into ${port}`);
  const head = g(origin, 'rev-parse', 'HEAD');
  g(origin, 'checkout', '-q', '--detach');
  return head;
};

it('和测试分支冲突：交给任务在 port/ 分支上解；它推上来以后核对是真合并、试构建；修复分支不动', async () => {
  const port = 'port/M-1-r1-1-test';
  const found = await trial({ target_branch: 'test', port_branch: port });
  expect(found).toMatchObject({
    outcome: 'done',
    output: { conflict: true, files: [FILE], port_branch: port, resolve: true },
  });
  expect(() => g(origin, 'rev-parse', '--verify', '-q', port)).toThrow();

  const portHead = taskPushes(port, 'return list.filter(visible).sort(byName)\n');
  const r = await trial({
    target_branch: 'test',
    port_branch: port,
    port_head: portHead,
    conflict_files: [FILE],
  });
  expect(r).toMatchObject({
    outcome: 'done',
    output: { conflict: true, files: [FILE], port_branch: port, port_head: portHead },
  });
  expect(g(origin, 'rev-parse', 'fix/demo/M-1')).toBe(fixHead);
  // what resolving changed against git's own merge, for the reviewer
  expect(r.output.resolution).toContain('+return list.filter(visible).sort(byName)');
  expect(builds.at(-1)).toContain("/'demo' && true");
});

it('任务推上来的不是修复分支和测试分支的合并、或推完又动过：不认', async () => {
  // the test branch with fix/ merged into it: parents the wrong way round
  const wrong = 'port/M-1-r1-2-test';
  const head = taskPushes(wrong, 'return list.filter(visible).sort(byName)\n', [
    'test',
    'fix/demo/M-1',
  ]);
  expect(await trial({ target_branch: 'test', port_branch: wrong, port_head: head })).toMatchObject(
    { outcome: 'failed', error: expect.stringContaining('not a merge') },
  );
  const moved = 'port/M-1-r1-3-test';
  const before = taskPushes(moved, 'return list.filter(visible).sort(byName)\n');
  g(origin, 'checkout', '-q', moved);
  fs.writeFileSync(path.join(origin, FILE), 'return []\n');
  g(origin, 'commit', '-qam', 'later');
  g(origin, 'checkout', '-q', '--detach');
  expect(
    await trial({ target_branch: 'test', port_branch: moved, port_head: before }),
  ).toMatchObject({ outcome: 'failed', error: expect.stringContaining('moved') });
});
