// How the executor reaches a repository of a step (docs/06 §2.10, §16.13). Git goes through the
// server's Git proxy: the executor gets a token good for a few minutes and that step only, and the
// proxy adds the repository's credential and checks every push against the step's rules. Under
// 数据加密 the server cannot open the credential: it comes sealed to this executor's bot_exec key as
// before, with the same rules, which the executor checks itself before it pushes and then reports
// the push. A 本机代码目录 repository is on this computer: the executor checks the same rules and
// reports the push. Repos without a credential reference (local drills) fall back to the executor's own
// token, if configured.
import type { GitPushPolicy, RepoSpec, StepAssignment } from '@cloudcraft/core-protocol';
import { headerOf } from '@cloudcraft/kernel-git';
import type { RefUpdate } from '@cloudcraft/kernel-git/push';
import type { SealedOpener } from './sealed.ts';
import type { RunnerCredentials, RunnerTransport } from './transport.ts';

export interface GitCredential {
  /** full header line, e.g. "Authorization: Bearer …" */
  header?: string;
  token?: string;
  /** the proxy's address stands in for the repository's own (`url.<proxy>.insteadOf=<url>`) */
  via?: { proxy: string; url: string };
  /** 数据加密: pushed directly; checked here against these rules first, reported after */
  direct?: { policy: GitPushPolicy; report: (u: RefUpdate) => Promise<void> };
}
export type GitAuth = (step: StepAssignment, repo: RepoSpec) => Promise<GitCredential>;

export function gitAuthSource(o: {
  transport: RunnerTransport;
  creds: RunnerCredentials;
  sealed: SealedOpener;
  /** the server's address, where the Git proxy is */
  server: string;
  fallbackToken?: string;
}): GitAuth {
  return async (step, repo) => {
    const lease = {
      work_item_id: step.work_item_id,
      lease_token: step.lease_token,
      fence: step.fence,
    };
    const fallback = o.fallbackToken ? { token: o.fallbackToken } : {};
    if (!repo.credential_ref) return fallback;
    const a = await o.transport.fetchGitAccess(o.creds, { ...lease, repo_id: repo.id });
    if (a.mode === 'none') return fallback;
    if (a.mode === 'proxy')
      return {
        header: a.header,
        via: { proxy: new URL(a.path, o.server).href, url: repo.clone_url },
      };
    const direct = {
      policy: a.policy,
      report: (u: RefUpdate) =>
        o.transport
          .reportPush(o.creds, {
            ...lease,
            repo_id: repo.id,
            ref: u.ref,
            old_sha: u.old,
            new_sha: u.new,
          })
          .then(() => undefined),
    };
    // 本机代码目录: the folder is on this computer, reached as it is
    if (a.mode === 'local') return { direct };
    const p = await o.sealed.opened(a.envelope);
    let header: string | null;
    if (p.git_credential) header = headerOf(p.git_credential as Record<string, unknown>);
    else {
      const h = p.git_auth as { header: string; value: string };
      header = `${h.header}: ${h.value}`;
    }
    if (!header) throw new Error('the repository credential gives no way in');
    return { header, direct };
  };
}
