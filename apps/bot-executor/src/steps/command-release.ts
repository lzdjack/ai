// Command release (docs/06 §12.5 item 2): a release with no release platform. Publishing has nothing to
// upload; releasing builds the reviewed commit and runs the environment's deploy command in the sandbox
// with network but no credential of the core's (whatever the command needs comes with the repository
// or the executor's host); what runs now is that commit. Output goes to the ticket's execution log.
import fs from 'node:fs';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import type { StepAssignment } from '@cloudcraft/core-protocol';
import type { GitAuth } from '../runner/credentials.ts';
import type { StepHandler, StepResult } from '../runner/loop.ts';
import { WORK, sh, type Sandbox } from '../sandbox/sandbox.ts';
import { clone, git } from './git.ts';

const TAIL = 2000;

export interface CommandReleaseOptions {
  sandbox: Sandbox;
  workRoot: string;
  gitAuth: GitAuth;
  labels?: Record<string, string>;
}

export function commandRelease(o: CommandReleaseOptions): StepHandler {
  return async (step: StepAssignment, signal: AbortSignal): Promise<StepResult> => {
    const c = step.config as {
      action: string;
      target_repo: string;
      ref: string;
      commit: string;
      build_command: string;
      deploy_command: string;
      timeout_ms: number;
    };
    if (c.action === 'command_publish')
      return { outcome: 'done', output: { location: {}, command: '—', log_tail: '' } };
    if (c.action === 'command_verify')
      return { outcome: 'done', output: { revision: c.commit, command: '—' } };
    if (!c.deploy_command)
      return { outcome: 'failed', output: {}, error: 'no deploy command for this environment' };
    const repo = step.repos.find((r) => r.name === c.target_repo);
    if (!repo) return { outcome: 'failed', output: {}, error: `repo ${c.target_repo} not in step` };
    const dir = path.join(o.workRoot, `deploy-${step.node_run_id}-${step.fence}`);
    try {
      const work = path.join(dir, 'work');
      fs.mkdirSync(work, { recursive: true });
      const at = path.join(work, repo.name);
      await clone(repo.clone_url, c.ref, at, { ...(await o.gitAuth(step, repo)), signal });
      await git(at, ['checkout', '-q', '--detach', c.commit]);
      const r = await o.sandbox.run({
        image: 'code',
        network: 'bridge',
        mounts: [{ host: work, container: WORK.container, env: WORK.env }],
        script: `set -e\ncd "$${WORK.env}"/${sh(repo.name)}\n${c.build_command ? `${c.build_command}\n` : ''}${c.deploy_command}`,
        limits: { timeoutMs: c.timeout_ms },
        signal,
        labels: o.labels,
      });
      const text = r.output.slice(-TAIL);
      return r.ok
        ? {
            outcome: 'done',
            output: { revision: c.commit, command: c.deploy_command, log_tail: text, ms: r.ms },
          }
        : {
            outcome: 'failed',
            output: { command: c.deploy_command, log_tail: text },
            error: r.timedOut ? 'timed out' : text.trim().slice(-500) || 'deploy failed',
          };
    } finally {
      remove(dir);
    }
  };
}
