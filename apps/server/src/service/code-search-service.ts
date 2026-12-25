// Searching and reading the code of a workspace's repositories (docs/06 §16.20.1 第 34 条, SE3a). One
// question, three ways, tried in this order:
// 1. the repository's platform searches itself (code.search@1 of its connector or bound service);
// 2. a copy on this server, of the default branch only, fetched by cc-sys alone (code-fetch-queue.ts):
//    when the repository is attached, after a push or merge that went through here, and every
//    `refreshMs`; the search is a `git grep` on it (kernel-git/search.ts);
// 3. where the server cannot reach the code — a folder on somebody's computer, a credential only an
//    executor can open (数据加密) — the executor searches and answers through its tunnel.
// A repository that could not be looked at (its copy is not there yet, no time left, its computer is not
// connected) says so (`looked: false`): it is never the same as nothing found.
//
// NOBODY'S RIGHTS ARE CHECKED HERE. The caller must first have narrowed the repositories down to those
// the person asking may see (调用前必须先按本人权限筛过); a repository id handed in is searched.
//
// The processes that call this need the master key and the copies' folder: an AI worker has neither and
// goes through cc-vault.
import {
  isKernelConnector,
  KERNEL_LOCAL,
  type CodeHit,
  type CodeSourceConnector,
} from '@cloudcraft/core-protocol';
import { errText } from '@cloudcraft/kernel-git';
import {
  codeCache,
  hitOut,
  inFolder,
  insidePath,
  isSecretFile,
  linesOf,
  readCommit,
  SEARCH_MAX_ITEMS,
  searchCommit,
  searchText,
  staleAfter,
  type CodePlace,
  type CodeRead,
  type CodeSearch,
  type NotLooked,
} from '@cloudcraft/kernel-git/search';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { setTimeout as sleep } from 'node:timers/promises';
import { withLeaseTx, type ActorCtx, type Db, type Lease, type Tx } from '../db/client.ts';
import { connectors, repos, runners, workItems } from '../db/schema/index.ts';
import { claimWork, completeWork } from '../orchestrator/queue.ts';
import { CODE_FETCH, queueCodeFetch } from './code-fetch-queue.ts';
import { callSlot } from './code-slots.ts';
import { ApiFailure } from './errors.ts';
import { credentialIn, headerFor, sealedHere } from './git-proxy.ts';
import { inWorkspace } from './iam-service.ts';
import { callFolders } from './local-folders.ts';
import { callHolder, keyHolders } from './sealed-git.ts';
import { liveWorkspaceKey } from './secrets.ts';
import type { CodeSearchSettings, SourceSettings } from './source-service.ts';

export type { CodeRead, CodeSearch } from '@cloudcraft/kernel-git/search';

const POLL_MS = 200;
/** longer than the longest fetch (5 minutes, made twice when the copy has to be started over) */
const LEASE_SECONDS = 12 * 60;

type Obj = Record<string, unknown>;
type Deps = { db: Db; sources: SourceSettings };
/**
 * as whom the repository is read (row security); see above for what is not checked. `inTx`: the caller's own
 * way in, for one nobody owns (a report collected for the whole workspace)
 */
export type As = { workspaceId: string } & ({ userId: string } | { inTx: InTx });
type InTx = <T>(fn: (tx: Tx, ctx: ActorCtx) => Promise<T>) => Promise<T>;

const enter = <T>(d: Deps, as: As, fn: (tx: Tx, ctx: ActorCtx) => Promise<T>): Promise<T> =>
  'inTx' in as ? as.inTx(fn) : inWorkspace(d.db, as.userId, as.workspaceId, fn);

// ---------- which way a repository is looked at ----------

type Way =
  | { kind: 'platform'; search: (q: Asked) => Promise<CodeHit[]>; read: ReadFile | null }
  | { kind: 'copy' }
  | { kind: 'folder'; config: Obj; online: boolean }
  | { kind: 'holder'; runnerIds: string[]; credential: () => Promise<Obj> };
type Asked = { ref: string; query: string; limit: number };
type ReadFile = (path: string, ref: string) => Promise<string | null>;

interface Opened {
  place: CodePlace;
  remoteId: string;
  way: Way;
  /** what this server's copy is fetched with; null: none is kept of this repository */
  copy: Awaited<ReturnType<typeof credentialIn>> | null;
}

/** The repository ready to be looked at (the network only after the transaction); null: detached. */
async function openRepo(
  tx: Tx,
  s: SourceSettings,
  workspaceId: string,
  repoId: string,
): Promise<Opened | null> {
  const [row] = await tx
    .select({ repo: repos, connector: connectors })
    .from(repos)
    .leftJoin(connectors, eq(connectors.id, repos.connectorId))
    .where(and(eq(repos.id, repoId), isNull(repos.deletedAt)));
  if (!row) return null;
  const { repo, connector } = row;
  if (repo.connectorId && (!connector || connector.deletedAt || connector.status === 'disabled'))
    throw new ApiFailure(409, 'connector.disabled');
  const place = {
    key: `${workspaceId}/${repo.id}`,
    url: repo.cloneUrl,
    branch: repo.defaultBranch,
  };
  const remoteId = repo.remoteRepoId ?? '';
  const config = (connector?.config ?? {}) as Obj;
  if (connector?.pluginId === KERNEL_LOCAL) {
    const [r] = await tx
      .select({
        online: sql<boolean>`${runners.status} = 'online'
          and ${runners.lastHeartbeatAt} > now() - interval '1 minute'`,
      })
      .from(runners)
      .where(and(eq(runners.id, String(config.runner_id)), isNull(runners.deletedAt)));
    const way = { kind: 'folder', config, online: r?.online === true } as const;
    return { place, remoteId, way, copy: null };
  }
  const credential = await credentialIn(tx, s, workspaceId, connector?.secretId ?? undefined);
  if (credential.kind === 'bound' && credential.svc.tools.has('code.search@1')) {
    const { svc } = credential;
    const search = async (q: Asked) =>
      (await callSlot<{ items: CodeHit[] }>(svc, 'code.search@1', { ...q })).items;
    // the service has no slot to read a file with: that is done on the copy
    return { place, remoteId, way: { kind: 'platform', search, read: null }, copy: credential };
  }
  if (credential.kind === 'plugin' && credential.plugin.searchCode) {
    const { plugin, credential: own } = credential;
    return {
      place,
      remoteId,
      way: {
        kind: 'platform',
        search: (q) => plugin.searchCode!(config, own, remoteId, q),
        read: (path, ref) => plugin.readFile(config, own, remoteId, path, ref),
      },
      copy: null,
    };
  }
  if (sealedHere(credential) && credential.kind === 'plugin') {
    const key = await liveWorkspaceKey(tx);
    const { plugin, credential: own } = credential;
    return {
      place,
      remoteId,
      way: {
        kind: 'holder',
        runnerIds: key ? await keyHolders(tx, key.id) : [],
        // a connector's service makes the header and answers it sealed; the core's Git makes it there
        credential: async () =>
          isKernelConnector(plugin.manifest.id) ? own : ((await plugin.gitAuth(own)) as Obj),
      },
      copy: null,
    };
  }
  return { place, remoteId, way: { kind: 'copy' }, copy: credential };
}

// ---------- one question ----------

const OFFLINE = new Set(['local_folder.offline', 'encryption.no_runner']);
const notLooked = (reason: NotLooked) => ({ looked: false, reason }) as const;

/** `f`'s answer, or a rejection as soon as `signal` aborts (a call that cannot be stopped is left). */
function within<T>(signal: AbortSignal, f: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    f()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', stop));
  });
}

function settingsOf(s: SourceSettings): CodeSearchSettings {
  if (!s.codeSearch) throw new Error('searching code is not set up in this process');
  return s.codeSearch;
}

/** Opens the repository and asks `f`, all of it within the time one repository may take. */
const ask = <T extends CodeSearch | CodeRead>(
  d: Deps,
  as: As,
  repoId: string,
  f: (o: Opened, signal: AbortSignal, leftMs: () => number) => Promise<T | CodeNotLooked>,
): Promise<T | CodeNotLooked> =>
  inTime(d.sources, async (signal, leftMs) => {
    const o = await enter(d, as, (tx) => openRepo(tx, d.sources, as.workspaceId, repoId));
    if (!o) throw new ApiFailure(404, 'repo.not_found');
    return f(o, signal, leftMs);
  });

/** `f`'s answer within the time one repository may take, or why it was not looked at. */
async function inTime<T extends CodeSearch | CodeRead>(
  s: SourceSettings,
  f: (signal: AbortSignal, leftMs: () => number) => Promise<T | CodeNotLooked>,
): Promise<T | CodeNotLooked> {
  const { waitMs } = settingsOf(s);
  const ends = Date.now() + waitMs;
  const signal = AbortSignal.timeout(waitMs);
  try {
    // what an executor may take: it answers a little before the wait is over
    return await within(signal, () => f(signal, () => Math.max(500, ends - Date.now() - 1000)));
  } catch (e) {
    if (signal.aborted) return notLooked('timeout');
    if (e instanceof ApiFailure) {
      if (e.code === 'repo.not_found' || e.status === 403) throw e;
      if (OFFLINE.has(e.code)) return notLooked('offline');
    }
    return notLooked('failed');
  }
}
type CodeNotLooked = { looked: false; reason: NotLooked };

/** The repository's copy, waited for while cc-sys fetches it: a repository just attached. */
async function copyOf(d: Deps, as: As, repoId: string, place: CodePlace, signal: AbortSignal) {
  const cfg = settingsOf(d.sources);
  const cache = codeCache(cfg.dir);
  const since = Date.now();
  let asked = false;
  while (!signal.aborted) {
    const c = cache.ready(place, staleAfter(cfg.refreshMs));
    if (c) return c;
    if (!asked) {
      asked = true;
      await enter(d, as, (tx, ctx) => queueCodeFetch(tx, ctx, repoId, { changed: false }));
    }
    if ((cache.failedAt(place) ?? 0) >= since) return 'failed' as const;
    await sleep(POLL_MS);
  }
  return 'preparing' as const;
}

/** Looks at a copy of this server with `f`; not there in time: `preparing`, never a timeout. */
async function onCopy<T>(
  d: Deps,
  as: As,
  repoId: string,
  place: CodePlace,
  signal: AbortSignal,
  leftMs: () => number,
  f: (dir: string, sha: string) => Promise<T>,
): Promise<T | CodeNotLooked> {
  const waiting = AbortSignal.any([signal, AbortSignal.timeout(leftMs())]);
  const c = await copyOf(d, as, repoId, place, waiting);
  return typeof c === 'string' ? notLooked(c) : f(c.dir, c.sha);
}

const copySpec = (cfg: CodeSearchSettings, p: CodePlace) => ({
  key: p.key,
  refresh_ms: cfg.refreshMs,
});

/**
 * Lines of a repository's default branch with `query` in them as it is written (its first line, at most
 * 200 characters), at most `limit` (100). Secrets are masked; binary files, files over 1 MB and .env-like
 * files are not searched. Takes at most the configured wait (10 seconds). `looked: false` means it could
 * not be looked at, not that nothing is there; a repository that is not attached is `repo.not_found`.
 * `folder`: only what is inside it, for a repository of several projects. A platform searches the whole
 * repository; when it gave all it may and none of it is in the folder, that is not "nothing found".
 *
 * 调用前必须先按本人权限筛过：这里不判断这个人能不能看这个仓库（06 §16.20.1 第 34 条）。
 */
export async function searchCode(
  d: Deps,
  as: As,
  repoId: string,
  query: string,
  limit: number,
  folder = '.',
): Promise<CodeSearch> {
  const text = searchText(query);
  const max = Math.max(1, Math.min(Math.floor(limit) || 1, SEARCH_MAX_ITEMS));
  return ask<CodeSearch>(d, as, repoId, async (o, signal, leftMs) => {
    if (!text) return { looked: true, items: [] };
    const { place, remoteId, way } = o;
    const q = { ref: place.branch, query: text, limit: max };
    const spec = copySpec(settingsOf(d.sources), place);
    const there = { ...q, folder, within_ms: leftMs(), ...spec };
    switch (way.kind) {
      case 'platform': {
        const most = folder === '.' ? max : SEARCH_MAX_ITEMS;
        const found = await way.search({ ...q, limit: most });
        const here = found.filter((h) => inFolder(h.path, folder));
        if (!here.length && found.length >= most) return notLooked('failed');
        // the platform's lines as they are: what is not given out is taken out here
        return { looked: true, items: here.flatMap((h) => hitOut(h, text) ?? []).slice(0, max) };
      }
      case 'folder':
        if (!way.online) return notLooked('offline');
        return callFolders<CodeSearch>(way.config, 'search', [remoteId, there], signal);
      case 'holder': {
        if (!way.runnerIds.length) return notLooked('offline');
        const config = { url: place.url };
        const credential = await way.credential();
        const args = [remoteId, there];
        return callHolder<CodeSearch>(way.runnerIds, 'search', config, credential, args, signal);
      }
      case 'copy':
        return onCopy(d, as, repoId, place, signal, leftMs, async (dir, sha) => ({
          looked: true as const,
          items: await searchCommit(dir, sha, text, max, signal, folder),
        }));
    }
  });
}

/**
 * Lines `from` to `to` (both included, counted from 1, at most 200) of one file of a repository's default
 * branch, secrets masked. A path that is not inside the repository is a file that is not there.
 *
 * 调用前必须先按本人权限筛过：这里不判断这个人能不能看这个仓库（06 §16.20.1 第 34 条）。
 */
export async function readCode(
  d: Deps,
  as: As,
  repoId: string,
  path: string,
  from: number,
  to: number,
): Promise<CodeRead> {
  return ask<CodeRead>(d, as, repoId, async (o, signal, leftMs) => {
    const file = insidePath(path);
    if (!file) return { looked: true, found: false, why: 'missing' };
    if (isSecretFile(file)) return { looked: true, found: false, why: 'secret_file' };
    const { place, remoteId, way } = o;
    const q = { ref: place.branch, path: file, from, to };
    const there = { ...q, within_ms: leftMs(), ...copySpec(settingsOf(d.sources), place) };
    const read = (dir: string, sha: string) => readCommit(dir, sha, file, from, to);
    switch (way.kind) {
      case 'platform': {
        if (!way.read) return onCopy(d, as, repoId, place, signal, leftMs, read);
        const text = await way.read(file, place.branch);
        return text === null
          ? { looked: true, found: false, why: 'missing' }
          : linesOf(file, text, from, to);
      }
      case 'folder':
        if (!way.online) return notLooked('offline');
        return callFolders<CodeRead>(way.config, 'readLines', [remoteId, there], signal);
      case 'holder': {
        if (!way.runnerIds.length) return notLooked('offline');
        const config = { url: place.url };
        const credential = await way.credential();
        const args = [remoteId, there];
        return callHolder<CodeRead>(way.runnerIds, 'readLines', config, credential, args, signal);
      }
      case 'copy':
        return onCopy(d, as, repoId, place, signal, leftMs, read);
    }
  });
}

// ---------- a repository not attached (第 39 条) ----------

/** One of a connector's repositories, its connector open: only its platform is asked, it is never copied. */
export interface RemoteAt {
  plugin: CodeSourceConnector;
  config: Obj;
  credential: Obj;
  remoteId: string;
  branch: string;
}

/** As `searchCode`; null: its platform has no search, so there is only its name to go by. */
export async function searchRemote(
  s: SourceSettings,
  r: RemoteAt,
  query: string,
  limit: number,
): Promise<CodeSearch | null> {
  const { plugin, config, credential, remoteId, branch } = r;
  if (!plugin.searchCode) return null;
  const text = searchText(query);
  if (!text) return { looked: true, items: [] };
  const max = Math.max(1, Math.min(Math.floor(limit) || 1, SEARCH_MAX_ITEMS));
  return inTime<CodeSearch>(s, async () => {
    const q = { ref: branch, query: text, limit: max };
    const found = await plugin.searchCode!(config, credential, remoteId, q);
    return { looked: true, items: found.flatMap((h) => hitOut(h, text) ?? []).slice(0, max) };
  });
}

/** As `readCode`. */
export async function readRemote(
  s: SourceSettings,
  r: RemoteAt,
  path: string,
  from: number,
  to: number,
): Promise<CodeRead> {
  const file = insidePath(path);
  if (!file) return { looked: true, found: false, why: 'missing' };
  if (isSecretFile(file)) return { looked: true, found: false, why: 'secret_file' };
  return inTime<CodeRead>(s, async () => {
    const text = await r.plugin.readFile(r.config, r.credential, r.remoteId, file, r.branch);
    return text === null
      ? { looked: true, found: false, why: 'missing' }
      : linesOf(file, text, from, to);
  });
}

// ---------- cc-sys: the copies ----------

/** cc-sys: starts fetching the copies that are due, at most `limit`. */
export async function startCodeFetches(
  db: Db,
  s: SourceSettings,
  owner: string,
  limit: number,
): Promise<Promise<void>[]> {
  if (limit <= 0) return [];
  const leases = await claimWork(db, {
    kinds: [CODE_FETCH],
    limit,
    owner,
    leaseSeconds: LEASE_SECONDS,
  });
  return leases.map((l) => fetchOne(db, s, l));
}

async function fetchOne(db: Db, s: SourceSettings, lease: Lease) {
  const cfg = settingsOf(s);
  const cache = codeCache(cfg.dir);
  const plan = await withLeaseTx(db, lease, async (tx) => {
    const [w] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
    const repoId = String((w!.payload as { repo_id: string }).repo_id);
    try {
      return { repoId, o: await openRepo(tx, s, lease.workspaceId, repoId), error: null };
    } catch (e) {
      // its connection cannot be used now: looked at again at the next turn
      if (!(e instanceof ApiFailure)) throw e;
      return { repoId, o: null, error: e.code };
    }
  });
  const { repoId, o } = plan;
  let { error } = plan;
  // no copy here of what is not attached, or is looked at elsewhere
  if (!error && !o?.copy) cache.drop(`${lease.workspaceId}/${repoId}`);
  try {
    if (o?.way.kind === 'holder' && o.way.runnerIds.length) {
      const credential = await o.way.credential();
      const args = [o.remoteId, { ref: o.place.branch, ...copySpec(cfg, o.place) }];
      // each executor that may be asked keeps its own
      await Promise.allSettled(
        o.way.runnerIds.map((id) =>
          callHolder([id], 'refreshCode', { url: o.place.url }, credential, args),
        ),
      );
    } else if (o?.copy) await cache.fetch(o.place, await headerFor(o.copy));
  } catch (e) {
    error = errText(e);
  }
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const [w] = await tx
      .select()
      .from(workItems)
      .where(eq(workItems.id, lease.workItemId))
      .for('update');
    await completeWork(tx, lease, 'done', error ?? undefined);
    // detached, or never fetched by the core: nothing to come back for
    if (!error && !o?.copy && o?.way.kind !== 'holder') return;
    const again = (w!.payload as { again?: boolean }).again === true;
    await queueCodeFetch(tx, ctx, repoId, {
      at: again ? new Date() : new Date(Date.now() + cfg.refreshMs),
    });
  });
}
