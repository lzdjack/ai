// How the executor authenticates git for a repo of a step (docs/06 §2.10): a repo with a credential
// reference gets it as an envelope sealed to this executor's bot_exec key, opened here with the
// private key that never leaves this host, and used as an HTTP header for one command. Repos without
// a reference (local drills) fall back to the executor's own token, if configured. Under 数据加密 the
// token inside is sealed to the workspace key: opened here too and made into the header here.
import type { RepoSpec, StepAssignment } from '@cloudcraft/core-protocol';
import { headerOf } from '@cloudcraft/kernel-git';
import type { SealedOpener } from './sealed.ts';
import type { RunnerCredentials, RunnerTransport } from './transport.ts';

export interface GitCredential {
  /** full header line, e.g. "Authorization: Basic …" */
  header?: string;
  token?: string;
}
export type GitAuth = (step: StepAssignment, repo: RepoSpec) => Promise<GitCredential>;

export function gitAuthSource(o: {
  transport: RunnerTransport;
  creds: RunnerCredentials;
  sealed: SealedOpener;
  fallbackToken?: string;
}): GitAuth {
  return async (step, repo) => {
    if (!repo.credential_ref) return o.fallbackToken ? { token: o.fallbackToken } : {};
    const env = await o.transport.fetchCredential(o.creds, {
      work_item_id: step.work_item_id,
      lease_token: step.lease_token,
      fence: step.fence,
      secret_id: repo.credential_ref,
    });
    const p = await o.sealed.opened(env);
    if (p.git_credential) {
      const header = headerOf(p.git_credential as Record<string, unknown>);
      if (!header) throw new Error('the repository credential gives no way in');
      return { header };
    }
    if (p.git_auth) {
      const a = p.git_auth as { header: string; value: string };
      return { header: `${a.header}: ${a.value}` };
    }
    return { header: String(p.git_http_header) };
  };
}
