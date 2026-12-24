// A command of a workspace's own YAML plugin (docs/06 §12.1 L1): its repo is cloned on the host and the
// command runs in the sandbox with that checkout and nothing else — no credential of any kind, not even
// the repo's. The core handed the command out once and never hands it out again by itself.
import fs from 'node:fs';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import type { StepAssignment } from '@cloudcraft/core-protocol';
import type { GitAuth } from '../runner/credentials.ts';
import type { StepHandler, StepResult } from '../runner/loop.ts';
import { WORK, sh, type Sandbox } from '../sandbox/sandbox.ts';
import { clone } from './git.ts';

const TAIL = 2000;

export interface PluginCommandOptions {
  sandbox: Sandbox;
  workRoot: string;
  gitAuth: GitAuth;
  labels?: Record<string, string>;
}

export function pluginCommand(o: PluginCommandOptions): StepHandler {
  return async (step: StepAssignment, signal: AbortSignal): Promise<StepResult> => {
    const dir = path.join(o.workRoot, `${step.node_run_id}-${step.fence}`);
    const repo = step.repos[0]!;
    try {
      const work = path.join(dir, 'work');
      fs.mkdirSync(work, { recursive: true });
      await clone(repo.clone_url, repo.ref, path.join(work, repo.name), {
        ...(await o.gitAuth(step, repo)),
        signal,
      });
      const r = await o.sandbox.run({
        image: 'code',
        network: 'bridge',
        mounts: [{ host: work, container: WORK.container, env: WORK.env }],
        script: `set -e\ncd "$${WORK.env}"/${sh(repo.name)}\n${String(step.config.script)}`,
        signal,
        labels: o.labels,
      });
      const text = r.output.slice(-TAIL);
      return {
        outcome: r.ok ? 'done' : 'failed',
        output: { repo: repo.name, ms: r.ms, text },
        ...(r.ok ? {} : { error: r.timedOut ? 'timed out' : text.trim().slice(-500) || 'failed' }),
      };
    } finally {
      remove(dir);
    }
  };
}
