// 本机代码目录 (M3k, docs/06 §10): Git repositories in folders on the computer a personal space's desktop
// client runs on. Its Bot executor answers the server's calls for them (through its tunnel) with this
// connector, and works only in the folders the person picked on that computer: the desktop writes them
// to LOCAL_FOLDERS_FILE in the executor's own folder, which no step can read or change. A repository is
// known by its path. Reads go to the repository itself; a merge is made in a temporary clone and pushed
// back with no hook of the repository running, and a checked-out target is updated along with it only
// when nothing there is uncommitted (else `dirty_checkout`).
import fs from 'node:fs';
import path from 'node:path';
import {
  KERNEL_LOCAL,
  KernelLocalConfig,
  MergeRefused,
  type CodeSourceConnector,
  type LocalFolder,
  type LocalRepo,
  type MergeRequestInfo,
  type RemoteRepo,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { isAncestorIn, mergeBranches, mrIid, pairOf, revOf, runGit } from './index.ts';
import { readCommit, searchCommit, type CodeReads } from './search.ts';

/** the folders the executor may work in, next to its identity */
export const LOCAL_FOLDERS_FILE = 'local-folders.json';
/** folders not looked into for repositories */
const SKIP = new Set(['node_modules', 'Library', 'vendor', 'dist', 'build']);
const DEPTH = 3;
const MAX_REPOS = 300;

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

/** What was allowed on this computer, as real paths of folders that are still there. */
export function allowedFolders(runnerDir: string, list = LOCAL_FOLDERS_FILE): string[] {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(runnerDir, list), 'utf8')) as {
      roots?: unknown;
    };
    return Array.isArray(j.roots)
      ? j.roots.flatMap((r) => (typeof r === 'string' && path.isAbsolute(r) ? (real(r) ?? []) : []))
      : [];
  } catch {
    return [];
  }
}

export function allowFolders(runnerDir: string, roots: string[], list = LOCAL_FOLDERS_FILE) {
  fs.mkdirSync(runnerDir, { recursive: true, mode: 0o700 });
  const file = path.join(runnerDir, list);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ roots }, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

/** The real path of `p` when it is one of `allowed` or inside one; null otherwise. */
export function insideAllowed(p: string, allowed: string[]): string | null {
  if (!path.isAbsolute(p)) return null;
  const r = real(p);
  return r && allowed.some((a) => r === a || r.startsWith(a + path.sep)) ? r : null;
}

const isRepo = (dir: string) => fs.existsSync(path.join(dir, '.git'));

async function repoInfo(dir: string): Promise<LocalRepo> {
  const read = async (args: string[]) => {
    try {
      return (await runGit(dir, args, null, 15_000)).trim() || null;
    } catch {
      return null;
    }
  };
  return {
    path: dir,
    name: path.basename(dir),
    branch: await read(['symbolic-ref', '-q', '--short', 'HEAD']),
    last_commit_at: await read(['log', '-1', '--format=%cI']),
  };
}

/** The repositories in each folder: the folder itself when it is one, else those up to 3 levels in. */
export async function scanFolders(roots: string[]): Promise<LocalFolder[]> {
  const out: LocalFolder[] = [];
  let left = MAX_REPOS;
  for (const root of roots) {
    const found: string[] = [];
    const walk = (dir: string, depth: number) => {
      if (found.length >= left) return;
      if (isRepo(dir)) return void found.push(dir);
      if (depth >= DEPTH) return;
      let names: fs.Dirent[];
      try {
        names = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const d of names.sort((a, b) => a.name.localeCompare(b.name)))
        if (d.isDirectory() && !d.name.startsWith('.') && !SKIP.has(d.name))
          walk(path.join(dir, d.name), depth + 1);
    };
    if (fs.existsSync(root)) walk(root, 0);
    left -= found.length;
    out.push({ root, repos: await Promise.all(found.map(repoInfo)) });
  }
  return out;
}

/** The branch a fix starts from: the one origin points at, else main / master, else the checked-out one. */
async function defaultBranch(dir: string, checkedOut: string | null): Promise<string> {
  try {
    const o = (await runGit(dir, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']))
      .trim()
      .replace(/^origin\//, '');
    if (o && (await revOf(dir, `refs/heads/${o}`))) return o;
  } catch {
    /* no origin */
  }
  for (const b of ['main', 'master']) if (await revOf(dir, `refs/heads/${b}`)) return b;
  return checkedOut ?? 'main';
}

const remoteOf = async (r: LocalRepo): Promise<RemoteRepo> => ({
  remote_id: r.path,
  path: r.path,
  name: r.name,
  description: null,
  default_branch: await defaultBranch(r.path, r.branch),
  clone_url: r.path,
  web_url: null,
});

/** A path the server named, as a repository in an allowed folder; refused otherwise. */
class NotAllowed extends Error {}
export const isNotAllowed = (e: unknown) => e instanceof NotAllowed;

/** The connector the Bot executor answers kernel.local calls with; `allowed` is read at each call. */
export function localFolders(o: {
  allowed: () => string[];
}): CodeSourceConnector & Pick<CodeReads, 'search' | 'readLines'> {
  const repo = (p: string) => {
    const r = insideAllowed(p, o.allowed());
    if (!r || !isRepo(r)) throw new NotAllowed('this folder was not picked on this computer');
    return r;
  };
  const rootsOf = (config: Record<string, unknown>) => {
    const allowed = o.allowed();
    const roots = Array.isArray(config.roots) ? config.roots.map(String) : [];
    return roots.filter((r) => insideAllowed(r, allowed));
  };
  const state = async (dir: string, iid: string): Promise<MergeRequestInfo> => {
    const [source, target] = pairOf(iid);
    const head = await revOf(dir, `refs/heads/${source}`);
    const into = await revOf(dir, `refs/heads/${target}`);
    if (!head || !into)
      return { iid, state: 'closed', head_sha: head, merge_sha: null, web_url: null };
    if (await isAncestorIn(dir, head, into))
      return { iid, state: 'merged', head_sha: head, merge_sha: into, web_url: null };
    return { iid, state: 'open', head_sha: head, merge_sha: null, web_url: null };
  };
  return {
    manifest: {
      id: KERNEL_LOCAL,
      name: 'Local folders',
      category: 'code_source',
      configSchema: KernelLocalConfig,
      authSchema: Type.Object({}),
    },
    async verify(config) {
      const t0 = Date.now();
      const roots = Array.isArray(config.roots) ? config.roots.map(String) : [];
      const ok = rootsOf(config);
      const base = { latency_ms: 0, identity: null, scopes: [], has_merge_perm: null };
      if (!roots.length || ok.length !== roots.length)
        return {
          ...base,
          ok: false,
          visible_repo_count: null,
          error_raw: 'a folder was not picked on this computer',
        };
      const n = (await scanFolders(ok)).reduce((a, f) => a + f.repos.length, 0);
      return { ...base, ok: true, latency_ms: Date.now() - t0, visible_repo_count: n };
    },
    async listRepos(config, _credential, q) {
      const s = q.search?.toLowerCase() ?? '';
      const all = (await scanFolders(rootsOf(config)))
        .flatMap((f) => f.repos)
        .filter((r) => !s || r.path.toLowerCase().includes(s));
      const from = (q.page - 1) * q.perPage;
      return {
        items: await Promise.all(all.slice(from, from + q.perPage).map(remoteOf)),
        has_more: all.length > from + q.perPage,
      };
    },
    async getRepo(_config, _credential, remoteId) {
      return remoteOf(await repoInfo(repo(remoteId)));
    },
    async readFile(_config, _credential, remoteId, file, ref) {
      const dir = repo(remoteId);
      const at = (await revOf(dir, `refs/heads/${ref}`)) ?? (await revOf(dir, ref));
      if (!at) return null;
      try {
        return await runGit(dir, ['show', `${at}:${file.replace(/^\/+/, '')}`]);
      } catch {
        return null;
      }
    },
    // the repository itself is here: no copy is kept of it, its branch is searched as it is now
    async search(_config, _credential, remoteId, q) {
      const dir = repo(remoteId);
      const at = await revOf(dir, `refs/heads/${q.ref}`);
      if (!at) return { looked: false, reason: 'failed' };
      const signal = AbortSignal.timeout(q.within_ms);
      try {
        const items = await searchCommit(dir, at, q.query, q.limit, signal, q.folder);
        return { looked: true, items };
      } catch (e) {
        if (signal.aborted) return { looked: false, reason: 'timeout' };
        throw e;
      }
    },
    async readLines(_config, _credential, remoteId, q) {
      const dir = repo(remoteId);
      const at = await revOf(dir, `refs/heads/${q.ref}`);
      if (!at) return { looked: false, reason: 'failed' };
      return readCommit(dir, at, q.path, q.from, q.to);
    },
    async listBranches(_config, _credential, remoteId, q) {
      const dir = repo(remoteId);
      const out = await runGit(dir, [
        'for-each-ref',
        '--format=%(objectname) %(refname:short)',
        'refs/heads',
      ]);
      const def = await defaultBranch(dir, null);
      const s = q.search?.toLowerCase() ?? '';
      return out
        .split('\n')
        .flatMap((l) => {
          const m = /^([0-9a-f]{40,64}) (.+)$/.exec(l);
          return m && (!s || m[2]!.toLowerCase().includes(s)) ? [[m[2]!, m[1]!] as const] : [];
        })
        .slice(0, q.perPage)
        .map(([name, commit]) => ({ name, commit, default: name === def, protected: false }));
    },
    async branchHead(_config, _credential, remoteId, branch) {
      return revOf(repo(remoteId), `refs/heads/${branch}`);
    },
    gitAuth() {
      return { header: 'X-CloudCraft-Anonymous', value: '1' };
    },
    async openMergeRequest(_config, _credential, remoteId, mr) {
      return state(repo(remoteId), mrIid(mr.source, mr.target));
    },
    async getMergeRequest(_config, _credential, remoteId, iid) {
      return state(repo(remoteId), iid);
    },
    async mergeMergeRequest(_config, _credential, remoteId, iid, m) {
      const [source, target] = pairOf(iid);
      const r = await mergeBranches(
        { url: repo(remoteId), header: null, local: true },
        { source, target, ...m },
      );
      return {
        iid,
        state: 'merged',
        head_sha: m.expected_sha,
        merge_sha: r.merge_sha,
        web_url: null,
      };
    },
    async closeMergeRequest() {},
    async deleteBranch(_config, _credential, remoteId, branch) {
      const dir = repo(remoteId);
      if (await revOf(dir, `refs/heads/${branch}`)) await runGit(dir, ['branch', '-D', branch]);
    },
    async isAncestor(_config, _credential, remoteId, ancestor, descendant) {
      return isAncestorIn(repo(remoteId), ancestor, descendant);
    },
  };
}

/**
 * What the server may call on the executor for kernel.local: the connector's methods by name, and the
 * reads of its code (search.ts), which an executor that does not do them answers with 404.
 */
export const LOCAL_CALLS = [
  'verify',
  'listRepos',
  'getRepo',
  'readFile',
  'listBranches',
  'branchHead',
  'openMergeRequest',
  'getMergeRequest',
  'mergeMergeRequest',
  'closeMergeRequest',
  'deleteBranch',
  'isAncestor',
  'search',
  'readLines',
  'refreshCode',
] as const;
export type LocalCall = (typeof LOCAL_CALLS)[number];
/**
 * a call's body: the connector's settings and the arguments after its credential; the credential for
 * the core's Git called on an executor because only it can open the token (数据加密, M3r)
 */
export interface LocalCallBody {
  config: Record<string, unknown>;
  credential?: Record<string, unknown>;
  args: unknown[];
}

/**
 * Answers one call (`/<method>`, JSON body) as the executor sends it back through its tunnel: 200 with
 * `{result}`, 409 `{refusal, message}` for a refused merge, 403 for a folder not picked here.
 */
export async function answerLocalCall(
  c: CodeSourceConnector & Partial<CodeReads>,
  callPath: string,
  body: Buffer,
  /** what the call's credential is here (kernel Git: the sealed token opened); none for local folders */
  credentialOf: (b: LocalCallBody) => Promise<Record<string, unknown>> = async () => ({}),
): Promise<{ status: number; body: unknown }> {
  const method = callPath.replace(/^\/+/, '') as LocalCall;
  if (!(LOCAL_CALLS as readonly string[]).includes(method) || !c[method])
    return { status: 404, body: { error: 'no such call' } };
  let b: LocalCallBody;
  try {
    b = JSON.parse(body.toString('utf8')) as LocalCallBody;
    if (!b || typeof b.config !== 'object' || !Array.isArray(b.args)) throw new Error();
  } catch {
    return { status: 400, body: { error: 'not a call' } };
  }
  try {
    const f = c[method] as (...a: unknown[]) => Promise<unknown>;
    const credential = await credentialOf(b);
    return { status: 200, body: { result: await f.call(c, b.config, credential, ...b.args) } };
  } catch (e) {
    if (e instanceof MergeRefused)
      return { status: 409, body: { refusal: e.reason, message: e.message } };
    if (e instanceof NotAllowed) return { status: 403, body: { error: e.message } };
    return { status: 500, body: { error: String((e as Error).message ?? e).slice(0, 500) } };
  }
}
