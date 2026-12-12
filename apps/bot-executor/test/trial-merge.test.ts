// 合并冲突 (docs/06 §6.5) on real git repositories, no container: the trial merge before an MR (clean,
// already in, in conflict), a test branch's conflict resolved on a port/ branch cut from fix/ — fix/
// never gets the test branch — and the merge helpers the AI step uses (a conflict marker left in a
// file commits nothing; the resolution is what the merge commit changed against git's own merge).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RepoSpec, StepAssignment } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { StepHandler } from '../src/runner/loop.ts';
import { defaultSlots, SlotPool } from '../src/runner/slots.ts';
import type { Sandbox } from '../src/sandbox/sandbox.ts';
import { allowLocalClones } from '../src/steps/git.ts';
import { trialMerge } from '../src/steps/trial-merge.ts';
import { finishMerge, startMerge, Workspaces } from '../src/steps/workspace.ts';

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

/** The AI step as far as merging goes: merges, resolves keeping both sides, commits the merge. */
let resolveWith = 'return list.filter(visible).sort(byName)\n';
const conflicted: Record<string, string[]>[] = [];
const fix: StepHandler = async (step) => {
  const ws = workspaces.get(step)!;
  const merge = (step.config.material as { merge: Record<string, string> }).merge;
  conflicted.push(await startMerge(ws, merge));
  fs.writeFileSync(path.join(ws.workDir, 'demo', FILE), resolveWith);
  const left = await finishMerge(ws, 'Merge test into port');
  return left.length
    ? { outcome: 'failed', output: { left }, error: 'conflicts left' }
    : { outcome: 'done', output: { delivery: { summary: 'kept both' } } };
};

let n = 0;
const trial = (config: Record<string, unknown>) =>
  trialMerge({
    sandbox,
    workspaces: flowWorkspaces,
    fix,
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

it('和测试分支冲突：在 port/ 分支上合入测试分支、解冲突、试构建、推送；修复分支不动', async () => {
  const r = await trial({ target_branch: 'test', port_branch: 'port/M-1-r1-1-test', fix: {} });
  expect(r).toMatchObject({
    outcome: 'done',
    output: { conflict: true, files: [FILE], port_branch: 'port/M-1-r1-1-test' },
  });
  expect(conflicted.at(-1)).toEqual({ demo: [FILE] });
  const portHead = String(r.output.port_head);
  expect(g(origin, 'rev-parse', 'port/M-1-r1-1-test')).toBe(portHead);
  // a merge of the reviewed fix/ head and the test branch, nothing else
  expect(g(origin, 'rev-list', '--parents', '-n', '1', portHead).split(' ').slice(1)).toEqual([
    fixHead,
    testHead,
  ]);
  expect(g(origin, 'rev-parse', 'fix/demo/M-1')).toBe(fixHead);
  expect(g(origin, 'show', `${portHead}:${FILE}`)).toBe('return list.filter(visible).sort(byName)');
  // what resolving changed against git's own merge, for the reviewer
  expect(r.output.resolution).toContain('+return list.filter(visible).sort(byName)');
  expect(builds.at(-1)).toContain("/'demo' && true");
});

it('冲突标记没删干净：什么都不提交，port/ 分支不推', async () => {
  resolveWith =
    '<<<<<<< HEAD\nreturn list.filter(visible)\n=======\nreturn list.sort(byName)\n>>>>>>> test\n';
  const r = await trial({ target_branch: 'test', port_branch: 'port/M-1-r1-2-test', fix: {} });
  expect(r).toMatchObject({ outcome: 'failed', output: { fix: { left: [`demo/${FILE}`] } } });
  expect(() => g(origin, 'rev-parse', '--verify', '-q', 'port/M-1-r1-2-test')).toThrow();
});
