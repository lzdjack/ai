// Trial merge before an MR is opened (docs/06 §6.5, 05 step 6 / 10): the reviewed fix/ head is merged
// into the target branch in a scratch clone, nothing pushed. Into main it only reports: already in
// (another MR merged it, already_in_main), clean, or in conflict (the server opens a main_conflict
// round). Into a test branch a conflict is resolved on a port/ branch cut from fix/ by the ticket's AI
// task (06 §16.2 D6): this step reports it (`resolve`), the task merges the test branch into the port/
// branch, resolves what conflicts and pushes it, and the step runs again with the head the task
// pushed: it checks that is a real merge of the reviewed fix/ head and the test branch, and builds it.
// The test branch is never merged into fix/.
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import type { StepHandler, StepResult } from '../runner/loop.ts';
import type { GitAuth } from '../runner/credentials.ts';
import type { SlotPool } from '../runner/slots.ts';
import { WORK, sh, type Sandbox } from '../sandbox/sandbox.ts';
import { BOT_AUTHOR, clone, git } from './git.ts';
import { textSection } from './step-log.ts';
import { resolutionOf, type Workspaces } from './workspace.ts';

const TAIL = 2000;
const tail = (s: string) => (s.length > TAIL ? s.slice(-TAIL) : s);

export interface TrialMergeOptions {
  sandbox: Sandbox;
  workspaces: Workspaces;
  workRoot: string;
  gitAuth: GitAuth;
  labels?: Record<string, string>;
  slots: SlotPool;
}

interface TrialConfig {
  target_repo: string;
  fix_branch: string;
  expect_head: string;
  /** what the reviewed diff started from: is the MR's diff the very same (06 §16.20.1 U9) */
  reviewed_base?: string;
  target_branch: string;
  /** into a test branch: where a conflict is resolved */
  port_branch?: string;
  /** what the task pushed to the port/ branch: checked and built */
  port_head?: string;
  /** the files the first try found in conflict, kept with the result */
  conflict_files?: string[];
}

export function trialMerge(o: TrialMergeOptions): StepHandler {
  return async (step, signal): Promise<StepResult> => {
    const c = step.config as unknown as TrialConfig;
    const spec = step.repos.find((r) => r.name === c.target_repo);
    if (!spec) return { outcome: 'failed', output: {}, error: `repo ${c.target_repo} not in step` };
    const dir = path.join(o.workRoot, `trial-${step.node_run_id}-${step.fence}`);
    const auth = { ...(await o.gitAuth(step, spec)), signal };
    try {
      await clone(spec.clone_url, c.fix_branch, dir, auth);
      const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
      // 防绕测 (06 §6.4): what is merged is what was reviewed and tested
      if (head !== c.expect_head)
        return {
          outcome: 'failed',
          output: { head },
          error: `fix branch moved after review: ${head}`,
        };
      const into = `origin/${c.target_branch}`;
      const targetHead = (await git(dir, ['rev-parse', into])).trim();
      const base = {
        head_sha: head,
        target_head: targetHead,
        same_diff: await sameDiff(dir, c.reviewed_base, head, into),
      };
      if (c.port_branch && c.port_head)
        return await checkPort(o, step, signal, c as Required<TrialConfig>, {
          ...base,
          // what merges is the resolved branch, which nobody reviewed
          same_diff: false,
        });
      try {
        await git(dir, ['merge-base', '--is-ancestor', head, into]);
        return { outcome: 'done', output: { ...base, already_in: true, conflict: false } };
      } catch {
        /* not merged yet */
      }
      let files: string[] = [];
      try {
        await git(dir, [...BOT_AUTHOR, 'merge', '-q', '--no-ff', '--no-commit', into]);
      } catch {
        files = (await git(dir, ['diff', '--name-only', '--diff-filter=U', '-z']))
          .split('\0')
          .filter(Boolean);
      }
      if (!files.length) return { outcome: 'done', output: { ...base, conflict: false } };
      const out = { ...base, conflict: true, files: files.slice(0, 50) };
      if (!c.port_branch) return { outcome: 'done', output: out };
      // the server hands it to the ticket's task and runs this step again once that pushed
      return {
        outcome: 'done',
        output: {
          ...out,
          resolve: true,
          port_branch: c.port_branch,
          fix_branch: c.fix_branch,
          target_branch: c.target_branch,
        },
      };
    } finally {
      remove(dir);
    }
  };
}

/**
 * The MR into `into` shows byte for byte what the reviewer passed (reviewed_base..head). One that
 * cannot be told, or is too large to compare, is not the same: a person looks at it.
 */
async function sameDiff(dir: string, reviewedBase: string | undefined, head: string, into: string) {
  if (!reviewedBase) return false;
  const diff = (from: string) =>
    git(dir, ['diff', '--binary', '--full-index', '--no-renames', '--no-ext-diff', from, head]);
  try {
    const from = (await git(dir, ['merge-base', into, head])).trim();
    return from === reviewedBase || (await diff(from)) === (await diff(reviewedBase));
  } catch {
    return false;
  }
}

/**
 * The port/ branch as the task pushed it: at the head it handed in, a merge of the reviewed fix/ head
 * (first parent) and a commit of the test branch (second), then built offline.
 */
async function checkPort(
  o: TrialMergeOptions,
  step: Parameters<StepHandler>[0],
  signal: AbortSignal,
  c: Required<TrialConfig>,
  base: { head_sha: string; target_head: string; same_diff: boolean },
): Promise<StepResult> {
  const spec = step.repos.find((r) => r.name === c.target_repo)!;
  const out = {
    ...base,
    conflict: true,
    files: c.conflict_files ?? [],
    port_branch: c.port_branch,
  };
  try {
    // the port/ branch with its dependencies installed
    const { ws } = await o.workspaces.ensure(
      { ...step, repos: [spec], config: { branch: c.port_branch } },
      signal,
    );
    const repoDir = path.join(ws.workDir, spec.name);
    const portHead = (await git(repoDir, ['rev-parse', 'HEAD'])).trim();
    if (portHead !== c.port_head)
      return {
        outcome: 'failed',
        output: { ...out, port_head: portHead },
        error: `port branch moved after the task handed it in: ${portHead}`,
      };
    const parents = (await git(repoDir, ['rev-list', '--parents', '-n', '1', 'HEAD']))
      .trim()
      .split(' ');
    let merged = parents.length === 3 && parents[1] === base.head_sha;
    if (merged)
      try {
        await git(repoDir, ['merge-base', '--is-ancestor', parents[2]!, base.target_head]);
      } catch {
        merged = false;
      }
    if (!merged)
      return {
        outcome: 'failed',
        output: { ...out, port_head: portHead },
        error: `port branch is not a merge of ${c.fix_branch} and ${c.target_branch}`,
      };
    const b = await o.slots.hold('build', signal, () =>
      o.sandbox.run({
        image: 'code',
        network: 'none',
        mounts: ws.state.mounts,
        script: `cd "$${WORK.env}"/${sh(spec.name)} && ${spec.build_command}`,
        signal,
        labels: o.labels,
      }),
    );
    const log = [textSection({ kind: 'build', ok: b.ok, repo: spec.name }, tail(b.output))];
    if (!b.ok)
      return {
        outcome: 'failed',
        log,
        output: { ...out, port_head: portHead, log_tail: tail(b.output) },
        error: `build failed after resolving conflicts: ${spec.name}\n${tail(b.output)}`,
      };
    return {
      outcome: 'done',
      log,
      output: {
        ...out,
        port_head: portHead,
        resolution: (await resolutionOf(ws))[spec.name] ?? '',
      },
    };
  } finally {
    o.workspaces.release(step.flow_instance_id);
  }
}
