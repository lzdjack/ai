// host_prepare (docs/06 §5.1): the flow's workspace — repos on the fix/ branch, dependencies in.
import type { StepLogSection } from '@cloudcraft/core-protocol';
import type { StepHandler } from '../runner/loop.ts';
import { textSection } from './step-log.ts';
import { WorkspaceError, type Workspaces } from './workspace.ts';

/** What preparing did, one line per phase. */
export const prepareLog = (timings: { label: string; ms: number }[]): StepLogSection => ({
  kind: 'prepare',
  ok: true,
  lines: timings.map((x) => ({ text: `${x.label} · ${(x.ms / 1000).toFixed(1)} s` })),
  omitted: 0,
});

export function prepareStep(workspaces: Workspaces): StepHandler {
  return async (step, signal) => {
    try {
      // a person handed the branch over (06 §3.1 我来接手): the Bot's workspace here is not theirs;
      // run again: nothing the attempt before left behind (06 §5.8)
      if (step.config.human === true || step.config.fresh_workspace === true)
        workspaces.release(step.flow_instance_id);
      const { ws, timings } = await workspaces.ensure(step, signal);
      return {
        outcome: 'done',
        output: {
          branch: ws.state.branch,
          timings,
          // the server remembers the latest one of each repository (repos.atlas_snapshot_key)
          atlas: (ws.state.atlas ?? []).map(({ repo, sha, key, cached }) => ({
            repo,
            sha,
            key,
            cached,
          })),
        },
        log: [prepareLog(timings)],
      };
    } catch (e) {
      if (e instanceof WorkspaceError)
        return {
          outcome: 'failed',
          output: {},
          error: e.message,
          retryable: true,
          log: [textSection({ kind: 'prepare', ok: false }, e.output || e.message)],
        };
      throw e;
    }
  };
}
