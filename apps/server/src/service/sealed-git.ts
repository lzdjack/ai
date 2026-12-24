// The core's Git with a sealed token (数据加密, docs/06 §2.10 end-to-end tier, M3r). The platform can't
// open the token, so a call with one goes down the tunnel of an executor a holder gave the workspace
// key (runner-relay.ts) and is made there (bot-executor KERNEL_GIT, answerLocalCall with the token
// opened); the answer comes back as for local folders. A token the platform keeps is used here as ever.
import {
  isSealed,
  KERNEL_GIT,
  MERGE_REFUSALS,
  MergeRefused,
  type CodeSourceConnector,
  type MergeRefusal,
} from '@cloudcraft/core-protocol';
import { type LocalCall } from '@cloudcraft/kernel-git/local';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { runnerKeys, runners } from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';
import { relayCall } from './runner-relay.ts';

const READ_MS = 60_000;
const MERGE_MS = 180_000;

type Obj = Record<string, unknown>;

/** Executors holding the live workspace key, connected ones first. */
export async function keyHolders(tx: Tx, keyId: string): Promise<string[]> {
  const rows = await tx
    .select({
      id: runners.id,
      online: sql<boolean>`coalesce(${runners.status} = 'online'
        and ${runners.lastHeartbeatAt} > now() - interval '1 minute', false)`,
    })
    .from(runners)
    .innerJoin(
      runnerKeys,
      and(
        eq(runnerKeys.runnerId, runners.id),
        eq(runnerKeys.status, 'active'),
        ne(runnerKeys.keyRole, 'attest'),
        eq(runnerKeys.workspaceKeyId, keyId),
      ),
    )
    .where(and(isNull(runners.deletedAt), ne(runners.status, 'revoked')));
  return rows.filter((r) => r.online).map((r) => r.id);
}

/** One call to the first of `runnerIds` that does it; `signal` for a wait of its own. */
export async function callHolder<T>(
  runnerIds: string[],
  method: LocalCall,
  config: Obj,
  credential: Obj,
  args: unknown[],
  signal?: AbortSignal,
): Promise<T> {
  const body = Buffer.from(JSON.stringify({ config, credential, args }));
  for (const id of runnerIds) {
    let a;
    try {
      a = await relayCall(
        id,
        {
          moduleId: KERNEL_GIT,
          path: `/${method}`,
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        },
        signal ?? AbortSignal.timeout(method === 'mergeMergeRequest' ? MERGE_MS : READ_MS),
      );
    } catch {
      continue;
    }
    // not connected, still starting, or one that does not do this (the release executor): the next one
    if (a.status === 502 || a.status === 503 || a.status === 404) continue;
    let b: Obj = {};
    try {
      b = JSON.parse(a.body.toString('utf8')) as Obj;
    } catch {
      /* said nothing readable */
    }
    if (a.status === 200) return b.result as T;
    if (a.status === 409) {
      const reason = (MERGE_REFUSALS as readonly string[]).includes(String(b.refusal))
        ? (b.refusal as MergeRefusal)
        : 'other';
      throw new MergeRefused(reason, String(b.message ?? ''));
    }
    throw new Error(String(b.error ?? `the executor answered ${a.status}`));
  }
  throw new ApiFailure(409, 'encryption.no_runner');
}

/**
 * The core's Git for a workspace with the tier on: a call with a sealed token is made on one of
 * `runnerIds`, any other here.
 */
export function sealedGit(k: CodeSourceConnector, runnerIds: string[]): CodeSourceConnector {
  const on =
    <M extends LocalCall & keyof CodeSourceConnector>(method: M) =>
    (config: Obj, credential: Obj, ...args: unknown[]) =>
      isSealed(credential)
        ? callHolder(runnerIds, method, config, credential, args)
        : (k[method] as (...a: unknown[]) => Promise<unknown>).call(k, config, credential, ...args);
  return {
    ...k,
    verify: on('verify') as never,
    listRepos: on('listRepos') as never,
    getRepo: on('getRepo') as never,
    readFile: on('readFile') as never,
    listBranches: on('listBranches') as never,
    branchHead: on('branchHead') as never,
    openMergeRequest: on('openMergeRequest') as never,
    getMergeRequest: on('getMergeRequest') as never,
    mergeMergeRequest: on('mergeMergeRequest') as never,
    closeMergeRequest: on('closeMergeRequest') as never,
    deleteBranch: on('deleteBranch') as never,
    isAncestor: on('isAncestor') as never,
    // the header is made on the executor the step runs on (git-proxy.ts fetchGitAccess, sealed spaces)
    gitAuth: (credential) => {
      if (isSealed(credential)) throw new ApiFailure(409, 'encryption.sealed_here');
      return k.gitAuth(credential);
    },
  };
}
