// Looking for words in a repository's code (docs/06 §16.20.1 第 34 条, SE3a): `git grep` for a fixed
// string on one commit, and lines of one file of it. Everything is read from the commit's objects, never
// from a working tree, so no path reaches outside the repository. The commit is the default branch's,
// in a copy kept for this alone (`codeCache`: the default branch only, one commit deep) or in the
// repository itself where the code is a folder of this computer. Binary files, files over 1 MB and files
// that are there to hold secrets (.env, keys) are left out, and secrets in other files are masked,
// before anything leaves here. No hook, filter or helper of the repository runs.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { maskSecrets, SECRET_MASK, type CodeHit } from '@cloudcraft/core-protocol';
import { remove } from './files.ts';
import { errText, gitBase, headerOf, pinOf, revOf, runGit } from './index.ts';

export const SEARCH_MAX_QUERY = 200;
export const SEARCH_MAX_ITEMS = 100;
export const READ_MAX_LINES = 200;
/** a larger file is generated or data, not code somebody reads */
const MAX_FILE_BYTES = 1024 * 1024;
/** how much of a line is given back, around what was looked for */
const MAX_LINE = 400;

/** Why a repository was not looked at: never to be told as "nothing found". */
export type NotLooked =
  /** its copy is not fetched yet */
  | 'preparing'
  /** it did not finish in time */
  | 'timeout'
  /** the computer the code is on, or the executor that can open its credential, is not connected */
  | 'offline'
  /** its platform or its connection refused or failed */
  | 'failed';

export type CodeSearch = { looked: true; items: CodeHit[] } | { looked: false; reason: NotLooked };

export type CodeRead =
  | {
      looked: true;
      found: true;
      path: string;
      /** the first line given, counted from 1 */
      from: number;
      lines: string[];
      /** how many lines the file has */
      total: number;
    }
  | {
      looked: true;
      found: false;
      /** no such file (or not a path inside the repository), or one that is not given out */
      why: 'missing' | 'secret_file' | 'binary' | 'too_large';
    }
  | { looked: false; reason: NotLooked };

// ---------- what is never given out ----------

const SECRET_FILE =
  /^(\.env.*|.+\.env|.+\.(pem|key|p12|pfx|jks|keystore|ppk)|id_(rsa|dsa|ecdsa|ed25519).*|\.(npmrc|pypirc|netrc|htpasswd|git-credentials|dockercfg))$/i;

/** A file that is there to hold secrets, by its name. */
export const isSecretFile = (file: string) => SECRET_FILE.test(file.split('/').pop() ?? '');

/** `"password": "x"`, `'api_key' => 'x'`: how code and settings files write what maskSecrets looks for */
const QUOTED =
  /((["'`])[\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\2\s*(?::|=>?)\s*)(["'`])((?:(?!\3).)+)\3/gi;

/** Secrets in lines of code masked; the number of lines stays. */
export function maskCode(text: string): string {
  let inKey = false;
  return text
    .split('\n')
    .map((line) => {
      // a private key pasted into a file: its lines say nothing by themselves
      if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) {
        inKey = !/-----END [A-Z ]*PRIVATE KEY-----/.test(line);
        return SECRET_MASK;
      }
      if (inKey) {
        if (/-----END [A-Z ]*PRIVATE KEY-----/.test(line)) inKey = false;
        return SECRET_MASK;
      }
      return maskSecrets(
        line.replace(QUOTED, (_m, k: string, _q, q: string) => `${k}${q}${SECRET_MASK}${q}`),
      ).text;
    })
    .join('\n');
}

/** What is looked for: the first line with something in it; empty when there is nothing to look for. */
export const searchText = (query: string): string =>
  (
    query
      .split(/[\r\n]+/)
      // git takes no NUL in an argument
      .map((l) => l.replaceAll('\0', '').trim())
      .find(Boolean) ?? ''
  )
    .slice(0, SEARCH_MAX_QUERY)
    .trim();

/** a line that is nothing but encoded data, as the lines inside a private key are */
const ENCODED = /^[\s"'`+]*[A-Za-z0-9+/=]{48,}(?:\\n)?[\s"'`+,;]*$/;

/**
 * One found line as it is given out: null when its file is not given out, or when only a masked part of
 * it matched (that a secret is there is not told either).
 */
export function hitOut(h: CodeHit, query: string): CodeHit | null {
  if (isSecretFile(h.path) || ENCODED.test(h.text)) return null;
  const text = maskCode(h.text);
  const at = text.indexOf(query);
  if (at < 0) return null;
  if (text.length <= MAX_LINE) return { ...h, text };
  const start = Math.max(0, Math.min(at - 100, text.length - MAX_LINE));
  const end = start + MAX_LINE;
  return {
    ...h,
    text: `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`,
  };
}

// ---------- git, read as it answers ----------

/**
 * Runs git and hands its output over as it comes; `on` returns what it did not use yet, or null to stop.
 * Resolves with git's exit code (0 when stopped), rejects when `signal` aborts.
 */
function stream(
  dir: string,
  args: string[],
  signal: AbortSignal,
  on: (b: Buffer) => Buffer | null,
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error);
    const base = gitBase();
    const p = spawn('git', [...base.args, ...args], {
      cwd: dir,
      env: base.env as NodeJS.ProcessEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let left: Buffer = Buffer.alloc(0);
    let stopped = false;
    let stderr = '';
    const abort = () => p.kill('SIGKILL');
    signal.addEventListener('abort', abort, { once: true });
    p.stdout.on('data', (d: Buffer) => {
      if (stopped) return;
      const rest = on(left.length ? Buffer.concat([left, d]) : d);
      if (rest) left = rest;
      else {
        stopped = true;
        p.kill('SIGKILL');
      }
    });
    p.stderr.on('data', (d: Buffer) => {
      if (stderr.length < 2000) stderr += d.toString('utf8');
    });
    p.on('error', (e) => {
      signal.removeEventListener('abort', abort);
      reject(e);
    });
    p.on('close', (code) => {
      signal.removeEventListener('abort', abort);
      if (stopped) resolve({ code: 0, stderr });
      else if (signal.aborted) reject(signal.reason as Error);
      else resolve({ code: code ?? -1, stderr });
    });
  });
}

/** The files over the limit of the last commits looked at: listing a tree again for each search is slow. */
const largeOf = new Map<string, Set<string>>();

async function largeFiles(dir: string, sha: string, signal: AbortSignal): Promise<Set<string>> {
  const key = `${dir}\0${sha}`;
  const known = largeOf.get(key);
  if (known) return known;
  const out = new Set<string>();
  // `<mode> <type> <object> <size>\t<path>\0`
  const r = await stream(dir, ['ls-tree', '-r', '-l', '-z', sha], signal, (b) => {
    let from = 0;
    for (let end; (end = b.indexOf(0, from)) >= 0; from = end + 1) {
      const tab = b.indexOf(9, from);
      const size = Number(b.toString('latin1', from, tab).split(/ +/)[3]);
      if (size > MAX_FILE_BYTES) out.add(b.toString('utf8', tab + 1, end));
    }
    return b.subarray(from);
  });
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'git ls-tree failed');
  if (largeOf.size >= 50) largeOf.delete(largeOf.keys().next().value!);
  largeOf.set(key, out);
  return out;
}

/** The large files git need not even open, as far as they fit in a command line (Windows: 32 K). */
function notOpened(large: Set<string>): string[] {
  const out: string[] = [];
  let chars = 0;
  for (const f of large) {
    chars += f.length + 24;
    if (chars > 8000) break;
    out.push(`:(top,exclude,literal)${f}`);
  }
  return out;
}

/** Whether a path of the repository is inside `folder` of it ('.': the whole repository). */
export const inFolder = (file: string, folder: string) =>
  folder === '.' || file.startsWith(`${folder}/`);

/**
 * The lines of commit `sha` with `query` in them as it is written, at most `limit`, in `folder` alone when
 * one is given.
 */
export async function searchCommit(
  dir: string,
  sha: string,
  query: string,
  limit: number,
  signal: AbortSignal,
  folder = '.',
): Promise<CodeHit[]> {
  const text = searchText(query);
  const max = Math.max(1, Math.min(limit, SEARCH_MAX_ITEMS));
  if (!text) return [];
  const large = await largeFiles(dir, sha, signal);
  const items: CodeHit[] = [];
  // `<commit>:<path>\0<line>\0<text>\n`; `-e`: what is looked for is never read as an option
  const r = await stream(
    dir,
    [
      'grep',
      '--no-color',
      '--no-column',
      '--no-textconv',
      '--no-recurse-submodules',
      '--full-name',
      '-n',
      '-I',
      '-F',
      '-z',
      '-e',
      text,
      sha,
      '--',
      ...(folder === '.' ? [] : [`:(top,literal)${folder}`]),
      ...notOpened(large),
    ],
    signal,
    (b) => {
      let from = 0;
      for (;;) {
        const a = b.indexOf(0, from);
        const l = a < 0 ? -1 : b.indexOf(0, a + 1);
        const end = l < 0 ? -1 : b.indexOf(10, l + 1);
        if (end < 0) return b.subarray(from);
        const file = b.toString('utf8', from + sha.length + 1, a);
        const line = Number(b.toString('latin1', a + 1, l));
        const found = b.toString('utf8', l + 1, end).replace(/\r$/, '');
        from = end + 1;
        const hit = large.has(file) ? null : hitOut({ path: file, line, text: found }, text);
        if (hit && items.push(hit) >= max) return null;
      }
    },
  );
  // 1: nothing found
  if (r.code > 1 || r.code < 0) throw new Error(r.stderr.trim() || 'git grep failed');
  return items;
}

/** A path inside the repository as git names it; null when it is not one. */
export function insidePath(file: string): string | null {
  if (!file || file.includes('\0') || file.startsWith('/')) return null;
  const parts = file.split('/').filter((s) => s !== '.');
  return parts.length && parts.every((s) => s && s !== '..') ? parts.join('/') : null;
}

/** The lines asked for of a file's text, masked: at most READ_MAX_LINES, `from` and `to` included. */
export function linesOf(file: string, text: string, from: number, to: number): CodeRead {
  if (isSecretFile(file)) return { looked: true, found: false, why: 'secret_file' };
  if (Buffer.byteLength(text) > MAX_FILE_BYTES)
    return { looked: true, found: false, why: 'too_large' };
  if (text.includes('\0')) return { looked: true, found: false, why: 'binary' };
  // masked whole: a private key's lines are told by the line it begins with
  const all = maskCode(text.replace(/\r\n/g, '\n')).split('\n');
  if (all.at(-1) === '') all.pop();
  const first = Math.max(1, Math.floor(from) || 1);
  const last = Math.min(Math.floor(to) || first, first + READ_MAX_LINES - 1);
  return {
    looked: true,
    found: true,
    path: file,
    from: first,
    lines: all
      .slice(first - 1, Math.max(first - 1, last))
      .map((l) => (l.length > 2 * MAX_LINE ? `${l.slice(0, 2 * MAX_LINE)}…` : l)),
    total: all.length,
  };
}

/** Lines of one file of commit `sha`. */
export async function readCommit(
  dir: string,
  sha: string,
  file: string,
  from: number,
  to: number,
): Promise<CodeRead> {
  const missing = { looked: true, found: false, why: 'missing' } as const;
  const p = insidePath(file);
  if (!p) return missing;
  // the name decides before anything is said about the file being there
  if (isSecretFile(p)) return { looked: true, found: false, why: 'secret_file' };
  const entry = await runGit(dir, [
    '--literal-pathspecs',
    'ls-tree',
    '--full-tree',
    '-l',
    '-z',
    sha,
    '--',
    p,
  ]);
  // an ordinary file: not a folder, a link or a submodule
  const m = /^100\d{3} blob ([0-9a-f]{40,64}) +(\d+)\t/.exec(entry);
  if (!m) return missing;
  if (Number(m[2]) > MAX_FILE_BYTES) return { looked: true, found: false, why: 'too_large' };
  return linesOf(p, await runGit(dir, ['cat-file', 'blob', m[1]!]), from, to);
}

// ---------- the copy searched ----------

/** A repository's code as a copy is kept of it. */
export interface CodePlace {
  /** one copy per workspace and repository: nobody reads what another's credential fetched */
  key: string;
  url: string;
  branch: string;
}

interface Kept {
  url: string;
  branch: string;
  sha: string;
  /** when it was fetched (ms) */
  at: number;
}

const FETCH_MS = 5 * 60_000;
const REF = 'refs/heads/code';

/** The copies under `root`, one folder each: the default branch only, one commit deep. */
export function codeCache(root: string) {
  const dirOf = (key: string) =>
    path.join(root, crypto.createHash('sha256').update(key).digest('hex').slice(0, 24));
  const read = <T>(file: string): T | null => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
    } catch {
      return null;
    }
  };
  const write = (file: string, v: unknown) => {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(v));
    fs.renameSync(`${file}.tmp`, file);
  };
  /** the fetch running in each folder: who asks for the same meanwhile waits for it */
  const running = new Map<string, { id: string; done: Promise<void> }>();

  async function fetchInto(dir: string, p: CodePlace, header: string | null) {
    const pin = await pinOf(p.url);
    if (!fs.existsSync(path.join(dir, 'HEAD'))) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      await runGit(dir, ['init', '-q', '--bare']);
    }
    await runGit(
      dir,
      [
        ...pin,
        // what is not the branch any more goes soon; done before fetch returns, not behind its back
        ...['-c', 'gc.autoDetach=false', '-c', 'gc.autoPackLimit=20'],
        ...['-c', 'gc.pruneExpire=1.hour.ago'],
        'fetch',
        '-q',
        '--no-tags',
        '--depth=1',
        p.url,
        `+refs/heads/${p.branch}:${REF}`,
      ],
      header,
      FETCH_MS,
    );
    const sha = await revOf(dir, REF);
    if (!sha) throw new Error('nothing was fetched');
    write(`${dir}.json`, { url: p.url, branch: p.branch, sha, at: Date.now() } satisfies Kept);
    fs.rmSync(`${dir}.failed`, { force: true });
  }

  return {
    /** The copy of this place, when there is one fetched at most `maxAgeMs` ago. */
    ready(p: CodePlace, maxAgeMs: number): { dir: string; sha: string; at: number } | null {
      const dir = dirOf(p.key);
      const k = read<Kept>(`${dir}.json`);
      return k && k.url === p.url && k.branch === p.branch && Date.now() - k.at <= maxAgeMs
        ? { dir, sha: k.sha, at: k.at }
        : null;
    },
    /** When its last fetch failed (ms), if it did. */
    failedAt: (p: CodePlace): number | null =>
      read<{ at: number }>(`${dirOf(p.key)}.failed`)?.at ?? null,
    /** Fetches the branch now, or waits for the fetch of it already running here. */
    fetch(p: CodePlace, header: string | null): Promise<void> {
      const dir = dirOf(p.key);
      const id = JSON.stringify([p.url, p.branch]);
      const before = running.get(dir);
      if (before?.id === id) return before.done;
      const done = (async () => {
        // one at a time in a folder: the address just changed
        await before?.done.catch(() => undefined);
        try {
          await fetchInto(dir, p, header).catch(async (e: unknown) => {
            // left by a process that went down in the middle: the copy is made again
            if (!/\.lock/.test(errText(e))) throw e;
            this.drop(p.key);
            await fetchInto(dir, p, header);
          });
        } catch (e) {
          fs.mkdirSync(root, { recursive: true, mode: 0o700 });
          write(`${dir}.failed`, { at: Date.now() });
          throw e;
        }
      })().finally(() => {
        if (running.get(dir)?.done === done) running.delete(dir);
      });
      running.set(dir, { id, done });
      return done;
    },
    drop(key: string) {
      const dir = dirOf(key);
      for (const f of [`${dir}.json`, `${dir}.failed`]) fs.rmSync(f, { force: true });
      if (fs.existsSync(dir)) remove(dir);
    },
  };
}
export type CodeCache = ReturnType<typeof codeCache>;

/** a copy older than this is not searched: what it does not have may well be there now */
export const staleAfter = (refreshMs: number) => Math.max(6 * refreshMs, 10 * 60_000);

// ---------- on an executor ----------

/** The calls an executor answers beside its connector's (LOCAL_CALLS). */
export interface CodeReads {
  /** lines with `query` in them on the branch `ref`, in `folder` of the repository ('.': all of it) */
  search(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    q: { ref: string; query: string; folder: string; limit: number; within_ms: number } & CopySpec,
  ): Promise<CodeSearch>;
  readLines(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    q: { ref: string; path: string; from: number; to: number; within_ms: number } & CopySpec,
  ): Promise<CodeRead>;
  /** fetches the copy again in the background */
  refreshCode(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    q: { ref: string } & CopySpec,
  ): Promise<{ started: true }>;
}
/** what a copy kept here is known by, and how often it is fetched; unused where the code is itself here */
export interface CopySpec {
  key: string;
  refresh_ms: number;
}

/**
 * Searching with a credential only this executor can open (数据加密): on a copy it keeps itself. The
 * credential is the core's Git's, or the header a connector's service made of it.
 */
export function keptCode(cache: CodeCache): CodeReads {
  const headerFrom = (c: Record<string, unknown>) =>
    typeof c.header === 'string' && typeof c.value === 'string'
      ? `${c.header}: ${c.value}`
      : headerOf(c);
  async function at<T extends CodeSearch | CodeRead>(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    q: { ref: string; within_ms: number } & CopySpec,
    f: (dir: string, sha: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T | { looked: false; reason: NotLooked }> {
    const p = { key: q.key, url: String(config.url ?? ''), branch: q.ref };
    const signal = AbortSignal.timeout(q.within_ms);
    let c = cache.ready(p, staleAfter(q.refresh_ms));
    if (!c || Date.now() - c.at > q.refresh_ms) {
      const fetched = cache.fetch(p, headerFrom(credential)).then(
        () => 'done' as const,
        () => 'failed' as const,
      );
      if (!c) {
        const r = await Promise.race([fetched, aborted(signal)]);
        if (r !== 'done') return { looked: false, reason: r === 'failed' ? 'failed' : 'preparing' };
        c = cache.ready(p, staleAfter(q.refresh_ms));
        if (!c) return { looked: false, reason: 'preparing' };
      }
    }
    try {
      return await f(c.dir, c.sha, signal);
    } catch (e) {
      if (signal.aborted) return { looked: false, reason: 'timeout' };
      throw e;
    }
  }
  return {
    search: (config, credential, _repo, q) =>
      at<CodeSearch>(config, credential, q, async (dir, sha, signal) => ({
        looked: true,
        items: await searchCommit(dir, sha, q.query, q.limit, signal, q.folder),
      })),
    readLines: (config, credential, _repo, q) =>
      at<CodeRead>(config, credential, q, (dir, sha) => readCommit(dir, sha, q.path, q.from, q.to)),
    async refreshCode(config, credential, _repo, q) {
      const p = { key: q.key, url: String(config.url ?? ''), branch: q.ref };
      cache.fetch(p, headerFrom(credential)).catch(() => undefined);
      return { started: true };
    },
  };
}

const aborted = (signal: AbortSignal) =>
  new Promise<'aborted'>((resolve) => {
    if (signal.aborted) resolve('aborted');
    else signal.addEventListener('abort', () => resolve('aborted'), { once: true });
  });
