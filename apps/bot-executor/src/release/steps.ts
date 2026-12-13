// What the release executor runs (docs/06 §1.2, §3.3, §6.3, §7.1, §7.4): merge an MR, craft publish,
// craft release, craft verify — each through a fixed, trusted connector plugin with the acting
// person's own account, opened here with the release_exec key. No repository code ever runs here.
//
// Every step that changes the outside world looks first when the server says an earlier attempt
// ended without an outcome (read_back_first), and the release step never goes backwards (不倒退):
// it refuses when the environment runs something that is not in this build.
import {
  isCodeSource,
  isReleaseProvider,
  type ConnectorManifest,
  type ConnectorPlugin,
  type ProviderCallMethod,
  type ReleaseContext,
  type ReleaseProviderConnector,
  type StepAssignment,
  type StepSecrets,
} from '@cloudcraft/core-protocol';
import type { SealedOpener } from '../runner/sealed.ts';
import { rollbackHandlers } from './rollback-steps.ts';
import type { StepHandler, StepResult } from '../runner/loop.ts';
import type { RunnerCredentials, RunnerTransport } from '../runner/transport.ts';

export interface ReleaseStepDeps {
  transport: RunnerTransport;
  creds: RunnerCredentials;
  sealed: SealedOpener;
  plugins: Map<string, ConnectorPlugin>;
}

const lease = (s: StepAssignment) => ({
  work_item_id: s.work_item_id,
  lease_token: s.lease_token,
  fence: s.fence,
});

/**
 * A connector of a connector service (06 §12.5): only the server may call it, so this stands for it and
 * has the server do each call, with the account of the step it holds. A merge on it goes to
 * mergeOnServer before anything here is called.
 */
function relayed(
  d: ReleaseStepDeps,
  step: StepAssignment,
  s: StepSecrets & { served: NonNullable<StepSecrets['served']> },
): ConnectorPlugin {
  const manifest = {
    id: s.plugin_id,
    name: s.plugin_id,
    category: s.served.category,
    configSchema: {},
    authSchema: {},
  } as unknown as ConnectorManifest;
  if (s.served.category === 'code_source') return { manifest } as unknown as ConnectorPlugin;
  const call = async <T>(method: ProviderCallMethod, args: Record<string, unknown>) =>
    (await d.transport.providerCall(d.creds, { ...lease(step), method, args })).result as T;
  const no = () => Promise.reject(new Error('checked by the server'));
  const p: ReleaseProviderConnector = {
    manifest,
    verify: no,
    verifyPersonal: no,
    // the server hands the service short-lived links to the files: their bytes never come here
    publish: (_ctx, a) =>
      call('publish', {
        version: a.version,
        commit: a.commit,
        files: a.files.map((f) => ({ path: f.path, sha256: f.sha256 })),
      }),
    release: (_ctx, r) => call('release', r),
    current: (_ctx, env) => call('current', { env }),
    rollback: {
      scopeOf: () => {
        throw new Error('checked by the server');
      },
      history: (_ctx, env, limit) => call('history', { env, limit }),
      snapshot: (_ctx, env, revision) => call('snapshot', { env, revision }),
      rollback: (_ctx, r) => call('rollback', r),
    },
  };
  return p;
}

export async function secretsOf(d: ReleaseStepDeps, step: StepAssignment) {
  const env = await d.transport.fetchStepSecrets(d.creds, lease(step));
  const s = (await d.sealed.opened(env)) as unknown as StepSecrets;
  if (s.served) return { s, plugin: relayed(d, step, { ...s, served: s.served }) };
  const plugin = d.plugins.get(s.plugin_id);
  if (!plugin)
    throw new Error(
      `${s.plugin_id} is neither the core's own Git nor served by the integrations service`,
    );
  return { s, plugin };
}

export const failed = (error: string, output: Record<string, unknown> = {}): StepResult => ({
  outcome: 'failed',
  output,
  error: error.slice(0, 4000),
});

/** 合入 (05 steps 6, 10): with the merger's own token, only if the source head is the reviewed one. */
function merge(d: ReleaseStepDeps): StepHandler {
  return async (step) => {
    // 06 §6.5 already_in_main: the trial merge found it merged already, there is no MR to merge
    const pre = step.config as { already_merged?: boolean; merge_sha?: string | null };
    if (pre.already_merged)
      return {
        outcome: 'done',
        output: { merge_sha: pre.merge_sha ?? null, read_back: true, already_merged: true },
      };
    const { s, plugin } = await secretsOf(d, step);
    if (!isCodeSource(plugin)) return failed(`${s.plugin_id} is not a code source`);
    // bound to a service, or a connector of one: only the server may call it, so it merges there
    // (06 §12.5)
    if (s.config.service || s.served) {
      const r = await d.transport.mergeOnServer(d.creds, lease(step));
      if (r.refusal)
        return failed(`merge refused (${r.refusal}): ${r.error ?? ''}`, { refusal: r.refusal });
      return {
        outcome: 'done',
        output: { merge_sha: r.merge_sha, ...(r.read_back ? { read_back: true } : {}) },
      };
    }
    const c = step.config as {
      remote_id: string;
      mr_iid: string;
      expected_sha: string;
      message: string;
    };
    // a merge that happened before the executor could report it counts as done (06 §3.3)
    const now = await plugin.getMergeRequest(s.config, s.personal, c.remote_id, c.mr_iid);
    if (now.state === 'merged')
      return { outcome: 'done', output: { merge_sha: now.merge_sha, read_back: true } };
    try {
      const r = await plugin.mergeMergeRequest(s.config, s.personal, c.remote_id, c.mr_iid, {
        expected_sha: c.expected_sha,
        message: c.message,
      });
      return { outcome: 'done', output: { merge_sha: r.merge_sha } };
    } catch (e) {
      const reason = (e as { reason?: string }).reason ?? 'other';
      return failed(`merge refused (${reason}): ${(e as Error).message}`, { refusal: reason });
    }
  };
}

export function releaseCtx(s: StepSecrets, step: StepAssignment): ReleaseContext {
  return {
    config: s.config,
    credential: s.credential,
    personal: s.personal,
    target: (step.config.target ?? {}) as Record<string, unknown>,
  };
}

/** craft publish: the build's files by sha256, uploaded with the provider's key. */
function publish(d: ReleaseStepDeps): StepHandler {
  return async (step) => {
    const { s, plugin } = await secretsOf(d, step);
    if (!isReleaseProvider(plugin)) return failed(`${s.plugin_id} is not a release provider`);
    const c = step.config as {
      version: string;
      commit: string;
      files: { path: string; sha256: string }[];
    };
    const files = [];
    for (const f of c.files) {
      // a served connector gets links to the files from the server, not the files from here
      if (s.served) {
        files.push({ ...f, data: Buffer.alloc(0) });
        continue;
      }
      const r = await d.transport.fetchArtifact(d.creds, { ...lease(step), sha256: f.sha256 });
      files.push({ path: f.path, sha256: f.sha256, data: Buffer.from(r.data_base64, 'base64') });
    }
    const r = await plugin.publish(releaseCtx(s, step), {
      version: c.version,
      commit: c.commit,
      files,
    });
    return {
      outcome: 'done',
      output: {
        ...r,
        command: 'craft publish',
        log_tail: `uploaded ${r.uploaded}, skipped ${r.skipped}`,
      },
    };
  };
}

async function contains(
  d: ReleaseStepDeps,
  step: StepAssignment,
  ancestor: string,
  descendant: string,
) {
  if (ancestor === descendant) return true;
  const r = await d.transport.checkAncestry(d.creds, {
    ...lease(step),
    repo_id: String(step.config.repo_id),
    ancestor,
    descendant,
  });
  return r.is_ancestor;
}

/** craft release --env: 三段写回 with the clicker's account, never backwards (06 §7.4.2). */
function release(d: ReleaseStepDeps): StepHandler {
  return async (step) => {
    const { s, plugin } = await secretsOf(d, step);
    if (!isReleaseProvider(plugin)) return failed(`${s.plugin_id} is not a release provider`);
    const c = step.config as {
      provider_env: string;
      version: string;
      commit: string;
      location: Record<string, unknown>;
      title: string;
    };
    const ctx = releaseCtx(s, step);
    const live = await plugin.current(ctx, c.provider_env);
    if (live?.commit === c.commit)
      // released before the executor could report it (or by an earlier attempt): nothing to redo
      return { outcome: 'done', output: { revision: live.revision, read_back: true } };
    if (live && !(await contains(d, step, live.commit, c.commit))) {
      if (await contains(d, step, c.commit, live.commit))
        return {
          outcome: 'done',
          output: { revision: live.revision, already_contained: live.version },
        };
      return failed(
        `superseded: ${c.provider_env} runs ${live.version} (${live.commit.slice(0, 7)}), which is not in this build`,
      );
    }
    const r = await plugin.release(ctx, {
      env: c.provider_env,
      version: c.version,
      commit: c.commit,
      location: c.location,
      title: c.title,
    });
    return { outcome: 'done', output: { revision: r.revision, command: r.command } };
  };
}

/** craft verify --env: the environment's CommitId is this build, or a later one that contains it. */
function verify(d: ReleaseStepDeps): StepHandler {
  return async (step) => {
    const { s, plugin } = await secretsOf(d, step);
    if (!isReleaseProvider(plugin)) return failed(`${s.plugin_id} is not a release provider`);
    const c = step.config as { provider_env: string; expect_commit: string };
    const live = await plugin.current(releaseCtx(s, step), c.provider_env);
    if (!live) return failed(`verify: nothing is released on ${c.provider_env}`);
    const out = { version: live.version, commit: live.commit, revision: live.revision };
    if (live.commit === c.expect_commit) return { outcome: 'done', output: out };
    if (await contains(d, step, c.expect_commit, live.commit))
      return { outcome: 'done', output: { ...out, contains_this_build: true } };
    return failed(
      `superseded: ${c.provider_env} runs ${live.version} (${live.commit.slice(0, 7)}), expected ${c.expect_commit.slice(0, 7)}`,
      out,
    );
  };
}

export function releaseHandlers(d: ReleaseStepDeps): Record<string, StepHandler> {
  return {
    merge: merge(d),
    publish: publish(d),
    release: release(d),
    verify: verify(d),
    ...rollbackHandlers(d),
  };
}
