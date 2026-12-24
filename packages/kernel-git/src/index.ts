// The core's own code source (docs/06 §12.5 item 1): any Git repository by address and token, with
// nothing but the git protocol. There is no change request page: "opening" one only names the pair of
// branches, and merging — after review, in the release executor — is a merge commit made here and
// pushed back, only if the source head is still the reviewed one. Reads go through a bare mirror per
// address, fetched before each read. No hook, filter or helper of the repository ever runs: a fresh
// mirror has none and none is configured.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  KERNEL_COMMAND,
  KERNEL_GIT,
  KernelGitAuth,
  KernelGitConfig,
  KernelCommandTarget,
  MergeRefused,
  type CodeSourceConnector,
  type MergeRequestInfo,
  type ReleaseProviderConnector,
  type RemoteBranch,
  type RemoteRepo,
  type VerifyResult,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { remove } from './files.ts';

const exec = promisify(execFile);
const MERGER = ['-c', 'user.name=CloudCraft', '-c', 'user.email=merge@cloudcraft.local'];

/** How to reach one repository: its address and the header line that signs a request, if any. */
export interface GitReach {
  url: string;
  header: string | null;
}

export function headerOf(credential: Record<string, unknown>): string | null {
  const token = typeof credential.token === 'string' ? credential.token : '';
  if (!token) return null;
  const user =
    typeof credential.username === 'string' && credential.username ? credential.username : 'x';
  return `Authorization: Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`;
}

const reachOf = (
  config: Record<string, unknown>,
  credential: Record<string, unknown>,
): GitReach => ({
  url: String(config.url ?? ''),
  header: headerOf(credential),
});

/** The arguments and environment every git command here runs with. */
export function gitBase(header: string | null = null): {
  args: string[];
  env: Record<string, string | undefined>;
} {
  return {
    args: ['-c', 'credential.helper=', '-c', 'core.hooksPath=/dev/null'],
    env: {
      PATH: process.env.PATH,
      HOME: os.tmpdir(),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      ...(header
        ? {
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: 'http.extraHeader',
            GIT_CONFIG_VALUE_0: header,
          }
        : {}),
    },
  };
}

/** git with no system or user config, no prompt, no helper; the header only for that one command. */
export async function runGit(
  cwd: string,
  args: string[],
  header: string | null = null,
  timeoutMs = 120_000,
): Promise<string> {
  const base = gitBase(header);
  const r = await exec('git', [...base.args, ...args], {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    env: base.env as NodeJS.ProcessEnv,
  });
  return r.stdout;
}

export const errText = (e: unknown) =>
  String((e as { stderr?: string }).stderr || (e as Error).message || e)
    .trim()
    .slice(0, 500);

/** Only http(s), no user in the address, not where a cloud machine keeps its own credentials. */
export function gitUrlAllowed(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return false;
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return (
    !/^169\.254\./.test(h) && !/^0\./.test(h) && !h.startsWith('fe80:') && h !== 'fd00:ec2::254'
  );
}

/**
 * Whether a resolved address may be reached under a name; the server sets it to the same rule as calls
 * to plugin services (06 §12.7 第 9 条). Until set, every address the literal check lets through.
 */
type AddressCheck = (ip: string, host: string) => boolean;
let addressOk: AddressCheck = () => true;

export function configureGitAddresses(check: AddressCheck) {
  addressOk = check;
}

/** The repository address is not one the workspace may reach (gitUrlAllowed / configureGitAddresses). */
export class AddressRefused extends Error {
  constructor() {
    super('address refused');
  }
}

/** How long a remote may take to list its branches, or to answer the redirect probe after a failure. */
const REMOTE_TIMEOUT_MS = 30_000;

/**
 * The addresses a repository URL reaches, each judged; whoever connects goes to exactly these.
 * Throws AddressRefused.
 */
export async function addressesOf(raw: string): Promise<{ address: string; family: number }[]> {
  if (!gitUrlAllowed(raw)) throw new AddressRefused();
  const host = new URL(raw).hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host)
    ? [{ address: host, family: net.isIP(host) }]
    : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => !addressOk(a.address, host))) throw new AddressRefused();
  return addrs;
}

/**
 * The address checked as git will reach it: the name resolved now, every address it gives judged, and
 * git pinned to exactly those (no second lookup between check and connect, no redirect elsewhere).
 * Throws AddressRefused.
 */
export async function pinOf(raw: string): Promise<string[]> {
  const addrs = await addressesOf(raw);
  const u = new URL(raw);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  const to = addrs.map((a) => (a.family === 6 ? `[${a.address}]` : a.address)).join(',');
  return [
    '-c',
    'http.followRedirects=false',
    ...(net.isIP(host) ? [] : ['-c', `http.curloptResolve=${host}:${port}:${to}`]),
  ];
}

// ---------- remote refs ----------

interface Refs {
  head: string | null;
  branches: Map<string, string>;
}

export class GitRedirectError extends Error {
  readonly code = 'source.repo_url_redirect';
  constructor(readonly target: string) {
    super(`repository address redirects to ${target}`);
  }
}

/** Strip `/info/refs?service=git-upload-pack` from a redirect Location to show the repo URL. */
function repoTargetFromLocation(probeUrl: string, location: string): string | null {
  try {
    const target = new URL(location, probeUrl);
    if (!/^https?:$/.test(target.protocol)) return null;
    target.hash = '';
    if (target.pathname.endsWith('/info/refs')) {
      target.pathname = target.pathname.slice(0, -'/info/refs'.length);
      if (target.searchParams.get('service') === 'git-upload-pack')
        target.searchParams.delete('service');
    }
    const qs = target.searchParams.toString();
    return `${target.origin}${target.pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return null;
  }
}

/** True only when `targetUrl` is on the exact same origin and strictly adds `.git` to the path. */
function isSameHostDotGit(originalUrl: string, targetUrl: string): boolean {
  try {
    const orig = new URL(originalUrl);
    const target = new URL(targetUrl);
    if (orig.origin !== target.origin || orig.search !== target.search) return false;
    const origPath = orig.pathname.replace(/\/+$/, '');
    const targetPath = target.pathname.replace(/\/+$/, '');
    return !origPath.endsWith('.git') && targetPath === `${origPath}.git`;
  } catch {
    return false;
  }
}

/**
 * Checks whether the remote returned a 301/302/307/308 redirect for `/info/refs?service=git-upload-pack`
 * without following it, pinned to the exact addresses allowed by `addressesOf`.
 */
async function probeRedirect(r: GitReach): Promise<string | null> {
  const addrs = await addressesOf(r.url);
  const base = r.url.replace(/\/+$/, '');
  const probeUrl = `${base}/info/refs?service=git-upload-pack`;
  const u = new URL(probeUrl);
  const headers: Record<string, string> = {};
  if (r.header) {
    const idx = r.header.indexOf(': ');
    if (idx > 0) headers[r.header.slice(0, idx)] = r.header.slice(idx + 2);
  }
  const mod = u.protocol === 'https:' ? https : http;
  return new Promise<string | null>((resolve) => {
    const req = mod.request(
      u,
      {
        method: 'GET',
        headers,
        timeout: REMOTE_TIMEOUT_MS,
        lookup: (_host, opts, cb) => {
          const all = typeof opts === 'object' && opts !== null && opts.all;
          if (all) cb(null, addrs);
          else cb(null, addrs[0]!.address, addrs[0]!.family);
        },
      },
      (res) => {
        res.resume();
        const code = res.statusCode ?? 0;
        const loc = typeof res.headers.location === 'string' ? res.headers.location : null;
        if ((code === 301 || code === 302 || code === 307 || code === 308) && loc)
          resolve(repoTargetFromLocation(probeUrl, loc));
        else resolve(null);
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

export async function lsRemote(r: GitReach): Promise<Refs> {
  const pin = await pinOf(r.url);
  const out = await runGit(
    os.tmpdir(),
    [...pin, 'ls-remote', '--symref', r.url, 'HEAD', 'refs/heads/*'],
    r.header,
    REMOTE_TIMEOUT_MS,
  );
  const branches = new Map<string, string>();
  let head: string | null = null;
  for (const line of out.split('\n')) {
    const sym = /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(line);
    if (sym) head = sym[1]!;
    const m = /^([0-9a-f]{40,64})\trefs\/heads\/(\S+)$/.exec(line);
    if (m) branches.set(m[2]!, m[1]!);
  }
  return { head, branches };
}

/**
 * Runs `lsRemote` with `http.followRedirects=false`. On failure, inspects whether the server
 * returned a 301/302 redirect:
 * - same origin with only `.git` appended → retries once with that URL and returns `normalizedUrl`;
 * - cross-host / different path / retry failure → throws `GitRedirectError(target)`.
 */
export async function lsRemoteWithNormalize(
  r: GitReach,
): Promise<{ refs: Refs; normalizedUrl?: string }> {
  try {
    return { refs: await lsRemote(r) };
  } catch (e) {
    if (e instanceof AddressRefused) throw e;
    const target = await probeRedirect(r).catch(() => null);
    if (!target) throw e;
    if (isSameHostDotGit(r.url, target)) {
      const normalized = `${new URL(r.url).origin}${new URL(r.url).pathname.replace(/\/+$/, '')}.git`;
      try {
        return { refs: await lsRemote({ ...r, url: normalized }), normalizedUrl: normalized };
      } catch {
        throw new GitRedirectError(normalized);
      }
    }
    throw new GitRedirectError(target);
  }
}

// ---------- the mirror ----------

const locks = new Map<string, Promise<unknown>>();
async function serial<T>(key: string, f: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(f, f);
  locks.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

/**
 * A bare mirror of the address with every branch (and tag, for the Git proxy: a pushed thin pack may
 * build on any ref the remote shows), fetched now.
 */
export async function mirror(
  cacheDir: string,
  r: GitReach,
  o: { tags?: boolean } = {},
): Promise<string> {
  const pin = await pinOf(r.url);
  const dir = path.join(
    cacheDir,
    crypto.createHash('sha256').update(r.url).digest('hex').slice(0, 24),
  );
  return serial(dir, async () => {
    if (!fs.existsSync(path.join(dir, 'HEAD'))) {
      fs.mkdirSync(dir, { recursive: true });
      await runGit(dir, ['init', '-q', '--bare']);
    }
    await runGit(
      dir,
      [
        ...pin,
        'fetch',
        '-q',
        '--prune',
        '--no-tags',
        r.url,
        '+refs/heads/*:refs/heads/*',
        ...(o.tags ? ['+refs/tags/*:refs/tags/*'] : []),
      ],
      r.header,
    );
    return dir;
  });
}

export async function revOf(dir: string, ref: string): Promise<string | null> {
  try {
    return (await runGit(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])).trim() || null;
  } catch {
    return null;
  }
}

// ---------- change requests without a page ----------

/** The pair of branches a "change request" is: its number is the pair, written so it reads back. */
export const mrIid = (source: string, target: string) =>
  Buffer.from(JSON.stringify([source, target])).toString('base64url');
export function pairOf(iid: string): [string, string] {
  try {
    const p = JSON.parse(Buffer.from(iid, 'base64url').toString()) as unknown;
    if (Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === 'string'))
      return p as [string, string];
  } catch {
    /* fall through */
  }
  throw new Error('not a change request of this repository');
}

export async function isAncestorIn(dir: string, a: string, d: string) {
  try {
    await runGit(dir, ['merge-base', '--is-ancestor', a, d]);
    return true;
  } catch {
    return false;
  }
}

async function mrState(cacheDir: string, r: GitReach, iid: string): Promise<MergeRequestInfo> {
  const [source, target] = pairOf(iid);
  const dir = await mirror(cacheDir, r);
  const head = await revOf(dir, `refs/heads/${source}`);
  const into = await revOf(dir, `refs/heads/${target}`);
  if (!head || !into)
    return { iid, state: 'closed', head_sha: head, merge_sha: null, web_url: null };
  if (await isAncestorIn(dir, head, into))
    return { iid, state: 'merged', head_sha: head, merge_sha: into, web_url: null };
  return { iid, state: 'open', head_sha: head, merge_sha: null, web_url: null };
}

/**
 * Merges source into target with a merge commit and pushes target, only if source is still at
 * expected_sha and target did not move meanwhile (the push is refused then and it is tried once more).
 */
export async function mergeBranches(
  r: GitReach & {
    /** a repository on this computer by its path (本机代码目录, M3k): no address to check */
    local?: boolean;
  },
  o: { source: string; target: string; expected_sha: string; message: string },
  workRoot = os.tmpdir(),
): Promise<{ merge_sha: string }> {
  let pin: string[] = [];
  try {
    if (!r.local) pin = await pinOf(r.url);
  } catch {
    throw new MergeRefused('other', 'address refused');
  }
  for (let attempt = 0; ; attempt++) {
    const dir = fs.mkdtempSync(path.join(workRoot, 'cc-merge-'));
    try {
      await runGit(dir, ['init', '-q']);
      try {
        await runGit(
          dir,
          [
            ...pin,
            'fetch',
            '-q',
            '--no-tags',
            r.url,
            `+refs/heads/${o.target}:refs/remotes/o/target`,
            `+refs/heads/${o.source}:refs/remotes/o/source`,
          ],
          r.header,
        );
      } catch (e) {
        const t = errText(e);
        throw new MergeRefused(
          /403|401|denied|Authentication/i.test(t) ? 'forbidden' : 'not_open',
          t,
        );
      }
      const head = (await runGit(dir, ['rev-parse', 'refs/remotes/o/source'])).trim();
      if (head !== o.expected_sha)
        throw new MergeRefused('head_changed', `source is at ${head}, not ${o.expected_sha}`);
      await runGit(dir, ['checkout', '-q', '-B', 'target', 'refs/remotes/o/target']);
      try {
        await runGit(dir, [
          ...MERGER,
          'merge',
          '-q',
          '--no-ff',
          '--no-edit',
          '-m',
          o.message,
          'refs/remotes/o/source',
        ]);
      } catch (e) {
        throw new MergeRefused('conflict', errText(e));
      }
      const sha = (await runGit(dir, ['rev-parse', 'HEAD'])).trim();
      // a folder with the target checked out is updated with it, only if nothing there is uncommitted
      if (r.local) await cleanCheckout(r.url, o.target);
      const into = r.local ? [`--receive-pack=${UPDATE_CHECKOUT}`] : [];
      try {
        await runGit(
          dir,
          [...pin, 'push', '-q', ...into, r.url, `HEAD:refs/heads/${o.target}`],
          r.header,
        );
        return { merge_sha: sha };
      } catch (e) {
        const t = errText(e);
        if (r.local && /working directory|would be overwritten|not clean/i.test(t))
          throw new MergeRefused('dirty_checkout', t);
        if (/403|401|denied|protected|Authentication/i.test(t))
          throw new MergeRefused('forbidden', t);
        if (attempt === 0 && /rejected|non-fast-forward|fetch first/i.test(t)) continue;
        throw new MergeRefused('other', t);
      }
    } finally {
      remove(dir);
    }
  }
}

/** Deletes a branch of the remote (06 §6.5 port/ cleanup); one that is gone already is fine. */
export async function deleteRemoteBranch(r: GitReach, branch: string, workRoot = os.tmpdir()) {
  const pin = await pinOf(r.url);
  const dir = fs.mkdtempSync(path.join(workRoot, 'cc-delete-'));
  try {
    await runGit(dir, ['init', '-q']);
    await runGit(dir, [...pin, 'push', '-q', r.url, `:refs/heads/${branch}`], r.header);
  } catch (e) {
    if (!/remote ref does not exist|unable to delete .*: remote ref/i.test(errText(e))) throw e;
  } finally {
    remove(dir);
  }
}

/**
 * How a push reaches a repository on this computer: its own hooks never run (the push is ours, not a
 * person's). For the remote of a clone of such a repository too (`remote.<name>.receivepack`).
 */
export const LOCAL_RECEIVE_PACK = 'git -c core.hooksPath=/dev/null receive-pack';
/** a pushed branch that is checked out there takes its files along, refused if any is changed */
const UPDATE_CHECKOUT =
  'git -c core.hooksPath=/dev/null -c receive.denyCurrentBranch=updateInstead receive-pack';

/** Refuses when `branch` is checked out in the repository at `dir` with changes not committed. */
async function cleanCheckout(dir: string, branch: string) {
  let changed: string;
  try {
    if ((await runGit(dir, ['rev-parse', '--is-bare-repository'])).trim() === 'true') return;
    const head = (await runGit(dir, ['symbolic-ref', '-q', 'HEAD'])).trim();
    if (head !== `refs/heads/${branch}`) return;
    changed = await runGit(dir, [
      '--no-optional-locks',
      'status',
      '--porcelain',
      '--untracked-files=no',
    ]);
  } catch {
    return; // detached or unreadable: the push says what it finds
  }
  if (changed.trim())
    throw new MergeRefused(
      'dirty_checkout',
      `${branch} is checked out there with changes not committed`,
    );
}

// ---------- the connector ----------

function repoOf(url: string, defaultBranch: string): RemoteRepo {
  const u = new URL(url);
  const p = u.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '') || u.hostname;
  return {
    remote_id: url,
    path: p,
    name: p.split('/').pop()!,
    description: null,
    default_branch: defaultBranch,
    clone_url: url,
    web_url: null,
  };
}

const failedVerify = (t0: number, e: unknown): VerifyResult => ({
  ok: false,
  latency_ms: Date.now() - t0,
  identity: null,
  scopes: [],
  has_merge_perm: null,
  visible_repo_count: null,
  error_raw: errText(e),
});

export interface KernelGitOptions {
  /** where the bare mirrors are kept (fetched before each read) */
  cacheDir?: string;
}

/** The code source the core always has: plugin id `kernel.git`, never offered as a plugin. */
export function kernelGit(o: KernelGitOptions = {}): CodeSourceConnector {
  const cacheDir = o.cacheDir ?? path.join(os.tmpdir(), 'cloudcraft-kernel-git');
  return {
    manifest: {
      id: KERNEL_GIT,
      name: 'Git',
      category: 'code_source',
      configSchema: KernelGitConfig,
      authSchema: KernelGitAuth,
    },
    async verify(config, credential) {
      const t0 = Date.now();
      try {
        const { refs, normalizedUrl } = await lsRemoteWithNormalize(reachOf(config, credential));
        return {
          ok: true,
          latency_ms: Date.now() - t0,
          identity: null,
          scopes: [],
          has_merge_perm: null,
          visible_repo_count: refs.branches.size ? 1 : 0,
          ...(normalizedUrl ? { normalized_url: normalizedUrl } : {}),
        };
      } catch (e) {
        if (e instanceof GitRedirectError) {
          return {
            ok: false,
            latency_ms: Date.now() - t0,
            identity: null,
            scopes: [],
            has_merge_perm: null,
            visible_repo_count: null,
            error_code: e.code,
            error_data: { target: e.target },
          };
        }
        return failedVerify(t0, e);
      }
    },
    async listRepos(config, credential) {
      const refs = await lsRemote(reachOf(config, credential));
      return { items: [repoOf(String(config.url), refs.head ?? 'main')], has_more: false };
    },
    async getRepo(config, credential) {
      const refs = await lsRemote(reachOf(config, credential));
      return repoOf(String(config.url), refs.head ?? 'main');
    },
    async readFile(config, credential, _remoteId, file, ref) {
      const dir = await mirror(cacheDir, reachOf(config, credential));
      const at = (await revOf(dir, `refs/heads/${ref}`)) ?? (await revOf(dir, ref));
      if (!at) return null;
      try {
        return await runGit(dir, ['show', `${at}:${file.replace(/^\/+/, '')}`]);
      } catch {
        return null;
      }
    },
    async listBranches(config, credential, _remoteId, q) {
      const refs = await lsRemote(reachOf(config, credential));
      const s = q.search?.toLowerCase() ?? '';
      return [...refs.branches]
        .filter(([n]) => !s || n.toLowerCase().includes(s))
        .slice(0, q.perPage)
        .map(([name, commit]): RemoteBranch => ({
          name,
          commit,
          default: name === refs.head,
          protected: false,
        }));
    },
    async branchHead(config, credential, _remoteId, branch) {
      return (await lsRemote(reachOf(config, credential))).branches.get(branch) ?? null;
    },
    gitAuth(credential) {
      const h = headerOf(credential);
      if (!h) return { header: 'X-CloudCraft-Anonymous', value: '1' };
      const i = h.indexOf(': ');
      return { header: h.slice(0, i), value: h.slice(i + 2) };
    },
    async openMergeRequest(config, credential, _remoteId, mr) {
      return mrState(cacheDir, reachOf(config, credential), mrIid(mr.source, mr.target));
    },
    async getMergeRequest(config, credential, _remoteId, iid) {
      return mrState(cacheDir, reachOf(config, credential), iid);
    },
    async mergeMergeRequest(config, credential, _remoteId, iid, m) {
      const [source, target] = pairOf(iid);
      const r = await mergeBranches(reachOf(config, credential), { source, target, ...m });
      return {
        iid,
        state: 'merged',
        head_sha: m.expected_sha,
        merge_sha: r.merge_sha,
        web_url: null,
      };
    },
    // a change request here is the pair of branches: there is nothing to close but the branch
    async closeMergeRequest() {},
    async deleteBranch(config, credential, _remoteId, branch) {
      await deleteRemoteBranch(reachOf(config, credential), branch);
    },
    async isAncestor(config, credential, _remoteId, ancestor, descendant) {
      const dir = await mirror(cacheDir, reachOf(config, credential));
      return isAncestorIn(dir, ancestor, descendant);
    },
  };
}

/**
 * The release provider the core always has: plugin id `kernel.command`. Its releases are commands of
 * the repository run by a Bot executor (build, then the environment's deploy command), so the release
 * executor never calls it; it is here so a release configuration can name it like any provider.
 */
export function kernelCommand(): ReleaseProviderConnector {
  const ok = async (): Promise<VerifyResult> => ({
    ok: true,
    latency_ms: 0,
    identity: null,
    scopes: [],
    has_merge_perm: null,
    visible_repo_count: null,
  });
  const notHere = () => Promise.reject(new Error('command releases run on a Bot executor'));
  return {
    manifest: {
      id: KERNEL_COMMAND,
      name: 'Command',
      category: 'release',
      configSchema: Type.Object({}),
      authSchema: Type.Object({}),
      targetSchema: KernelCommandTarget,
    },
    verify: ok,
    verifyPersonal: ok,
    publish: notHere,
    release: notHere,
    current: () => Promise.resolve(null),
  };
}
