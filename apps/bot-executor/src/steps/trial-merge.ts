// Trial merge before an MR is opened (docs/06 §6.5, 05 step 6 / 10): the reviewed fix/ head is merged
// into the target branch in a scratch clone, nothing pushed. Into main it only reports: already in
// (another MR merged it, already_in_main), clean, or in conflict (the server opens a main_conflict
// round). Into a test branch a conflict is resolved on a port/ branch cut from fix/: the test branch
// is merged into it, the Bot resolves what conflicts, the build gate runs again and the port/ branch
// is pushed. The test branch is never merged into fix/.
import fs from 'node:fs';
import path from 'node:path';
import type { StepHandler, StepResult } from '../runner/loop.ts';
import type { GitAuth } from '../runner/credentials.ts';
import type { SlotPool } from '../runner/slots.ts';
import { WORK, sh, type Sandbox } from '../sandbox/sandbox.ts';
import { BOT_AUTHOR, clone, git, pushBranch } from './git.ts';
import { textSection } from './step-log.ts';
import { resolutionOf, type Workspaces } from './workspace.ts';

const TAIL = 2000;
const tail = (s: string) => (s.length > TAIL ? s.slice(-TAIL) : s);

export interface TrialMergeOptions {
  sandbox: Sandbox;
  workspaces: Workspaces;
  /** the AI step that resolves the conflicts on the port/ branch */
  fix: StepHandler;
  workRoot: string;
  gitAuth: GitAuth;
  labels?: Record<string, string>;
  slots: SlotPool;
}

export function trialMerge(o: TrialMergeOptions): StepHandler {
  return async (step, signal, io): Promise<StepResult> => {
    const c = step.config as {
      target_repo: string;
      fix_branch: string;
      expect_head: string;
      target_branch: string;
      /** into a test branch: where a conflict is resolved */
      port_branch?: string;
      /** the AI step's settings for resolving it */
      fix?: Record<string, unknown>;
    };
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
      const base = { head_sha: head, target_head: targetHead };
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
      if (!c.port_branch)
        return { outcome: 'done', output: { ...base, conflict: true, files: files.slice(0, 50) } };
      return await port(o, step, signal, io, { ...c, port_branch: c.port_branch }, base, files);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function port(
  o: TrialMergeOptions,
  step: Parameters<StepHandler>[0],
  signal: AbortSignal,
  io: Parameters<StepHandler>[2],
  c: {
    target_repo: string;
    fix_branch: string;
    target_branch: string;
    port_branch: string;
    fix?: Record<string, unknown>;
  },
  base: { head_sha: string; target_head: string },
  files: string[],
): Promise<StepResult> {
  const spec = step.repos.find((r) => r.name === c.target_repo)!;
  const fixCfg = c.fix ?? {};
  const material = (fixCfg.material ?? {}) as Record<string, unknown>;
  const at = {
    ...step,
    repos: [spec],
    config: {
      ...fixCfg,
      branch: c.fix_branch,
      allowed_tools: ['submit_delivery'],
      material: { ...material, merge: { [spec.name]: c.target_branch } },
    },
  };
  const out = { ...base, conflict: true, files: files.slice(0, 50), port_branch: c.port_branch };
  try {
    // the fix/ branch with its dependencies, switched to the port/ branch before anything merges
    const { ws } = await o.workspaces.ensure(at, signal);
    const repoDir = path.join(ws.workDir, spec.name);
    // a step run again finds its workspace on the port/ branch already, maybe mid-merge
    if (ws.state.branch !== c.port_branch) {
      await git(repoDir, ['checkout', '-q', '-B', c.port_branch, base.head_sha]);
      ws.state.branch = c.port_branch;
      ws.save();
    }
    const r = await o.fix(at, signal, io);
    if (r.outcome !== 'done') return { ...r, output: { ...out, fix: r.output } };
    const portHead = (await git(repoDir, ['rev-parse', 'HEAD'])).trim();
    const parents = (await git(repoDir, ['rev-list', '--parents', '-n', '1', 'HEAD']))
      .trim()
      .split(' ');
    // a real merge: fix/ head first, the test branch second, the fix's own commits all in it
    if (parents[1] !== base.head_sha || parents[2] !== base.target_head)
      return {
        outcome: 'failed',
        output: out,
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
    const log = [
      ...(r.log ?? []),
      textSection({ kind: 'build', ok: b.ok, repo: spec.name }, tail(b.output)),
    ];
    if (!b.ok)
      return {
        outcome: 'failed',
        log,
        output: { ...out, fix: r.output, log_tail: tail(b.output) },
        error: `build failed after resolving conflicts: ${spec.name}\n${tail(b.output)}`,
      };
    const auth = { ...(await o.gitAuth(step, spec)), signal };
    // a new port branch each try (release-step-service portBranchOf): created, never forced
    await pushBranch(repoDir, 'HEAD', c.port_branch, spec.name, auth);
    return {
      outcome: 'done',
      log,
      output: {
        ...out,
        port_head: portHead,
        resolution: (await resolutionOf(ws))[spec.name] ?? '',
        fix: r.output,
      },
    };
  } finally {
    o.workspaces.release(step.flow_instance_id);
  }
}
