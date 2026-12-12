// Environment sign-in (docs/06 §2.4 env_accounts, §10.3; 01 §11 step 3–4): for each account of the
// step, fetch its secret as an envelope sealed to this executor's bot_exec key, open it here and sign
// in from the browser container (no network; the host answers the page's requests). A refused password
// or an expired cookie is a result, not a failed step: only "could not try at all" fails the step.
import { runBrowserLogin } from '@cloudcraft/browser-sandbox';
import type { EnvLoginResult, EnvLoginTarget, StepAssignment } from '@cloudcraft/core-protocol';
import type { SealedOpener } from '../runner/sealed.ts';
import type { StepHandler, StepResult } from '../runner/loop.ts';
import type { SlotPool } from '../runner/slots.ts';
import type { RunnerCredentials, RunnerTransport } from '../runner/transport.ts';
import { agentSandbox, type Sandbox } from '../sandbox/sandbox.ts';

/** The secret of an environment account the step names, opened here (sealed to bot_exec). */
export type EnvSecret = (step: StepAssignment, credentialRef: string) => Promise<string>;

export function envSecretOf(o: {
  transport: RunnerTransport;
  creds: RunnerCredentials;
  /** this executor's bot_exec private key */
  sealed: SealedOpener;
}): EnvSecret {
  return async (step, ref) => {
    const env = await o.transport.fetchCredential(o.creds, {
      work_item_id: step.work_item_id,
      lease_token: step.lease_token,
      fence: step.fence,
      secret_id: ref,
    });
    return String((await o.sealed.opened(env)).secret ?? '');
  };
}

export interface EnvLoginOptions {
  secret: EnvSecret;
  sandbox: Sandbox;
  labels?: Record<string, string>;
  /** the sign-ins wait for a browser slot (06 §5.3a) */
  slots: SlotPool;
}

export function envLogin(o: EnvLoginOptions): StepHandler {
  return async (step: StepAssignment, signal: AbortSignal): Promise<StepResult> => {
    const targets = (step.config.targets ?? []) as EnvLoginTarget[];
    const sandbox = agentSandbox(o.sandbox, {
      image: 'browser',
      network: 'none',
      mounts: [],
      workdir: '/tmp',
      labels: o.labels,
      signal,
      limits: { memory: '2g', timeoutMs: 3 * 60_000 },
    });
    const results: EnvLoginResult[] = [];
    const free = await o.slots.take('browser', signal);
    try {
      await signIn();
    } finally {
      free();
    }
    if (signal.aborted) return { outcome: 'failed', output: { results }, error: 'aborted' };
    return { outcome: 'done', output: { results } };

    async function signIn() {
      for (const t of targets) {
        if (signal.aborted) break;
        const ids = {
          credential_ref: t.credential_ref,
          ...(t.account_id ? { account_id: t.account_id } : {}),
        };
        let secret: string;
        try {
          secret = await o.secret(step, t.credential_ref);
        } catch (e) {
          results.push({
            ...ids,
            state: 'failed',
            opened: false,
            error: `credential: ${(e as Error).message}`.slice(0, 500),
            ms: 0,
          });
          continue;
        }
        const r = await runBrowserLogin({
          sandbox,
          entryUrl: t.entry_url,
          credentialType: t.credential_type,
          ...(t.account_name ? { accountName: t.account_name } : {}),
          secret,
          signal,
        });
        results.push({ ...ids, ...r });
      }
    }
  };
}
