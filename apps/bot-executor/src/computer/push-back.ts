// A task's change back into the member's code folder (AC6-7f, docs/06 §16.2 D4「本机代码目录的任务」).
// In its sandbox the task can only push to a holding repository in its own folder; when it hands the
// change in, the server asks for this: outside the sandbox, the executor takes the task branch from the
// holding repository into a scratch repository of its own, checks it against the push rules on what the
// folder already has (pushRefusals, the same the Git proxy uses) and pushes it into the folder.
//
// The holding repository is the task's, so nothing of it is trusted: git only reads it over the
// file:// transport (no hooks, its config not read), and every git run here is in the scratch
// repository, with hooks off.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { remove } from '@cloudcraft/kernel-git/files';
import type { GitPushParams, GitPushResult } from '@cloudcraft/core-protocol/computer';
import { pushRefusals } from '@cloudcraft/kernel-git/push';

const run = promisify(execFile);
const ZERO = '0'.repeat(40);
/** a branch name the server may ask for (checked before anything runs) */
export const PUSH_BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;

async function git(dir: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

/** the folder's object store: the scratch repository borrows it, so nothing of the folder is copied */
async function objectsOf(folder: string): Promise<string> {
  const common = (await git(folder, ['rev-parse', '--git-common-dir'])).trim();
  return path.resolve(folder, common, 'objects');
}

/** `p` checked already: the branch a name, `to` one of the task's code folders */
export async function pushBack(
  from: string,
  p: GitPushParams,
  scratchRoot: string,
): Promise<GitPushResult> {
  const ref = `refs/heads/${p.branch}`;
  const scratch = fs.mkdtempSync(path.join(scratchRoot, 'push-'));
  try {
    await git(scratch, ['init', '-q', '--bare', '.']);
    fs.writeFileSync(path.join(scratch, 'objects/info/alternates'), `${await objectsOf(p.to)}\n`);
    // what the folder has: the fast-forward and CI-path checks look only beyond it
    await git(scratch, ['fetch', '-q', `file://${p.to}`, '+refs/heads/*:refs/seen/*']);
    try {
      await git(scratch, ['fetch', '-q', `file://${from}`, `+${ref}:refs/pushed`]);
    } catch {
      return { update: null };
    }
    const sha = (await git(scratch, ['rev-parse', 'refs/pushed^{commit}'])).trim();
    const seen = await git(scratch, ['rev-parse', '--verify', '--quiet', `refs/seen/${p.branch}`])
      .then((s) => s.trim())
      .catch(() => ZERO);
    const update = { ref, old: seen, new: sha };
    if (seen === sha) return { update };
    const [refused] = await pushRefusals(scratch, [update], p.policy, {
      known: ['--glob=refs/seen/*'],
    });
    if (refused)
      return {
        update,
        refused: { reason: refused.reason, ...(refused.paths ? { paths: refused.paths } : {}) },
      };
    await git(scratch, ['push', '-q', `file://${p.to}`, `refs/pushed:${ref}`]);
    return { update };
  } finally {
    remove(scratch);
  }
}
