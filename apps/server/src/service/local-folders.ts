// 本机代码目录 (M3k, docs/06 §10, §13.6 第 3 项): kernel.local on the server. Its repositories are in
// folders of one computer, so every call goes down that computer's Bot executor tunnel (runner-relay.ts)
// and is answered there (kernel-git/local.ts), only for folders picked on it. A computer that is not
// connected answers local_folder.offline. Like a service's connector it is merged here (served), so the
// release executor never needs that computer; the repositories' steps go to its Bot executor only
// (localRunnersOf, runner-service.ts).
import {
  KERNEL_LOCAL,
  KernelLocalConfig,
  MERGE_REFUSALS,
  MergeRefused,
  type CodeSourceConnector,
  type MergeRefusal,
} from '@cloudcraft/core-protocol';
import { type LocalCall } from '@cloudcraft/kernel-git/local';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { Type } from 'typebox';
import Value from 'typebox/value';
import type { Tx } from '../db/client.ts';
import { connectors, repos, runnerKeys, runners } from '../db/schema/index.ts';
import { inPersonalSpace } from '../repo/runner-repo.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { relayCall } from './runner-relay.ts';
import { serveOnServer } from './service-connectors.ts';

/** reads answer at once; a merge clones, merges and pushes on that computer */
const READ_MS = 30_000;
const MERGE_MS = 120_000;

type Obj = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One call to the computer the folders are on; `signal` for a wait of its own. */
export async function callFolders<T>(
  config: Obj,
  method: LocalCall,
  args: unknown[],
  signal?: AbortSignal,
): Promise<T> {
  const computer = String(config.computer ?? '');
  const offline = () => new ApiFailure(409, 'local_folder.offline', { computer });
  let a;
  try {
    a = await relayCall(
      String(config.runner_id ?? ''),
      {
        moduleId: KERNEL_LOCAL,
        path: `/${method}`,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ config: { roots: config.roots }, args })),
      },
      signal ?? AbortSignal.timeout(method === 'mergeMergeRequest' ? MERGE_MS : READ_MS),
    );
  } catch {
    throw offline();
  }
  // not connected, or still starting
  if (a.status === 502 || a.status === 503) throw offline();
  let body: Obj = {};
  try {
    body = JSON.parse(a.body.toString('utf8')) as Obj;
  } catch {
    /* said nothing readable */
  }
  if (a.status === 200) return body.result as T;
  if (a.status === 409) {
    const reason = (MERGE_REFUSALS as readonly string[]).includes(String(body.refusal))
      ? (body.refusal as MergeRefusal)
      : 'other';
    throw new MergeRefused(
      reason,
      reason === 'dirty_checkout'
        ? tr('local_folder.dirty_checkout', { computer })
        : String(body.message ?? ''),
    );
  }
  if (a.status === 403) throw new ApiFailure(409, 'local_folder.not_picked', { computer });
  throw new Error(String(body.error ?? `the computer answered ${a.status}`));
}

/** kernel.local as the server has it: each method is the same method on the computer. */
export function kernelLocal(): CodeSourceConnector {
  const p: CodeSourceConnector = {
    manifest: {
      id: KERNEL_LOCAL,
      name: 'Local folders',
      category: 'code_source',
      configSchema: KernelLocalConfig,
      authSchema: Type.Object({}),
    },
    verify: (config) => callFolders(config, 'verify', []),
    listRepos: (config, _c, q) => callFolders(config, 'listRepos', [q]),
    getRepo: (config, _c, id) => callFolders(config, 'getRepo', [id]),
    readFile: (config, _c, id, file, ref) => callFolders(config, 'readFile', [id, file, ref]),
    listBranches: (config, _c, id, q) => callFolders(config, 'listBranches', [id, q]),
    branchHead: (config, _c, id, branch) => callFolders(config, 'branchHead', [id, branch]),
    gitAuth: () => ({ header: 'X-CloudCraft-Anonymous', value: '1' }),
    openMergeRequest: (config, _c, id, mr) => callFolders(config, 'openMergeRequest', [id, mr]),
    getMergeRequest: (config, _c, id, iid) => callFolders(config, 'getMergeRequest', [id, iid]),
    mergeMergeRequest: (config, _c, id, iid, m) =>
      callFolders(config, 'mergeMergeRequest', [id, iid, m]),
    closeMergeRequest: (config, _c, id, iid) => callFolders(config, 'closeMergeRequest', [id, iid]),
    deleteBranch: (config, _c, id, branch) => callFolders(config, 'deleteBranch', [id, branch]),
    isAncestor: (config, _c, id, a, d) => callFolders(config, 'isAncestor', [id, a, d]),
  };
  return serveOnServer(p);
}

/**
 * Who may add folders (M3k): only in a personal space, only of a computer whose Bot executor is the
 * caller's own there and still in use.
 */
export async function assertOwnComputer(tx: Tx, userId: string, config: Obj) {
  if (!Value.Check(KernelLocalConfig, config)) throw new ApiFailure(400, 'local_folder.bad_config');
  if (!(await inPersonalSpace(tx))) throw new ApiFailure(409, 'local_folder.personal_only');
  const [r] = await tx
    .select({ id: runners.id })
    .from(runners)
    .innerJoin(
      runnerKeys,
      and(
        eq(runnerKeys.runnerId, runners.id),
        eq(runnerKeys.keyRole, 'bot_exec'),
        eq(runnerKeys.status, 'active'),
      ),
    )
    .where(
      and(
        eq(runners.id, config.runner_id),
        eq(runners.scope, 'personal'),
        eq(runners.ownerUserId, userId),
        eq(runners.status, 'online'),
        isNull(runners.deletedAt),
      ),
    );
  if (!r) throw new ApiFailure(409, 'local_folder.not_your_computer');
}

/** The Bot executors the local repositories among `repoIds` are on (none for other repositories). */
export async function localRunnersOf(tx: Tx, repoIds: string[]): Promise<Set<string>> {
  // a plan may name its repositories otherwise (no repository row then, so nothing local)
  const ids = repoIds.filter((id) => UUID.test(id));
  if (!ids.length) return new Set();
  const rows = await tx
    .select({ config: connectors.config })
    .from(repos)
    .innerJoin(connectors, eq(connectors.id, repos.connectorId))
    .where(and(inArray(repos.id, ids), eq(repos.sourceType, 'local')));
  return new Set(rows.map((r) => String((r.config as Obj).runner_id ?? '')));
}
