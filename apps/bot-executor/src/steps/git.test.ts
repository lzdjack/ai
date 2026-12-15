// Pushing directly under 数据加密 (06 §16.13): the executor checks the step's rules on its own clone
// before it pushes and reports what it pushed; what the rules refuse never reaches the remote.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CI_PATHS } from '@cloudcraft/core-protocol';
import type { RefUpdate } from '@cloudcraft/kernel-git/push';
import { afterAll, describe, expect, it } from 'vitest';
import { BOT_AUTHOR, git, pushBranch, PushRefused } from './git.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-direct-push-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const BRANCH = 'fix/web/M-1';
const origin = path.join(root, 'origin.git');
const work = path.join(root, 'work');
const reported: RefUpdate[] = [];
const direct = {
  policy: { branches: [BRANCH], numbered: BRANCH, ci_paths: [...DEFAULT_CI_PATHS] },
  report: async (u: RefUpdate) => void reported.push(u),
};
const head = async (dir: string, ref = 'HEAD') => (await git(dir, ['rev-parse', ref])).trim();
const remoteHead = async (branch: string) =>
  (
    await git(origin, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).catch(() => '')
  ).trim();
async function commit(dir: string, file: string, text = file) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
  await git(dir, ['add', file]);
  await git(dir, [...BOT_AUTHOR, 'commit', '-q', '-m', file]);
  return head(dir);
}
const push = (branch: string) => pushBranch(work, 'HEAD', branch, 'web', { direct });
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof PushRefused ? e.message : `not refused: ${String(e)}`),
  );

describe('数据加密下执行器直推', () => {
  it('本单分支往后加照推并上报；强推、改流水线配置、推别的分支在本机就拦下，远端不动；合进主分支已有的流水线改动不算', async () => {
    await git(root, ['init', '-q', '--bare', '-b', 'main', origin]);
    await git(root, ['clone', '-q', origin, work]);
    await commit(work, 'README.md');
    await git(work, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
    await git(work, ['checkout', '-q', '-b', BRANCH]);

    // new branch, then a commit on top: both pushed and reported
    const a = await commit(work, 'src/a.ts');
    await push(BRANCH);
    const b = await commit(work, 'src/b.ts');
    await push(BRANCH);
    expect(await remoteHead(BRANCH)).toBe(b);
    expect(reported.map((u) => [u.old, u.new])).toEqual([
      ['0'.repeat(40), a],
      [a, b],
    ]);

    // a CI file in a new commit: refused here, with the path
    await commit(work, '.gitlab-ci.yml', 'stages: [deploy]');
    expect(await refusal(push(BRANCH))).toBe('push_refused:ci_path:web:.gitlab-ci.yml');
    await git(work, ['reset', '-q', '--hard', b]);

    // history rewritten: refused as a force push
    await git(work, ['reset', '-q', '--hard', a]);
    await commit(work, 'src/c.ts');
    expect(await refusal(push(BRANCH))).toBe('push_refused:force:web');
    await git(work, ['reset', '-q', '--hard', b]);

    // another branch: refused; a numbered one beside the ticket's may be made
    expect(await refusal(push('main'))).toBe('push_refused:not_task_branch:web');
    expect(await refusal(push('release'))).toBe('push_refused:not_task_branch:web');
    await push(`${BRANCH}-2`);
    expect(await remoteHead(`${BRANCH}-2`)).toBe(b);
    expect(await remoteHead(BRANCH)).toBe(b);

    // a person changed the pipeline on main; merging main in brings it along without changing it
    const other = path.join(root, 'other');
    await git(root, ['clone', '-q', '-b', 'main', origin, other]);
    await commit(other, '.github/workflows/ci.yml', 'on: push');
    await git(other, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
    await git(work, ['fetch', '-q', 'origin']);
    await git(work, [...BOT_AUTHOR, 'merge', '-q', '--no-edit', 'origin/main']);
    await push(BRANCH);
    expect(await remoteHead(BRANCH)).toBe(await head(work));
    expect(reported).toHaveLength(4);
  });
});
