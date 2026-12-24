// What a push may do (06 §16.2 D9, §16.13; AC4d-2). The Git proxy reads a push as git sends it (the
// smart-HTTP receive-pack request), takes its objects into a scratch object directory beside the
// mirror of the repository, and checks each ref update against the step's rules before anything goes
// upstream; a refused push is answered the way git reports a refused ref. An executor that pushes
// directly (数据加密) runs the same check on its own clone.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GitPushPolicy } from '@cloudcraft/core-protocol';
import { remove } from './files.ts';

const exec = promisify(execFile);
export const ZERO_SHA = /^0+$/;

export interface RefUpdate {
  old: string;
  new: string;
  ref: string;
}

/** Why a ref update is refused; `paths` for ci_path. */
export type PushRefusalReason = 'tag' | 'not_task_branch' | 'delete' | 'force' | 'ci_path';
export interface PushRefusal {
  ref: string;
  reason: PushRefusalReason;
  paths?: string[];
}

// ---------- the request ----------

/** A receive-pack request: its ref updates, the capabilities the client asked for, and the pack. */
export interface ReceivePack {
  updates: RefUpdate[];
  caps: string[];
  pack: Buffer;
}

export function parseReceivePack(body: Buffer): ReceivePack {
  const updates: RefUpdate[] = [];
  let caps: string[] = [];
  let at = 0;
  for (;;) {
    if (at + 4 > body.length) throw new Error('truncated request');
    const len = parseInt(body.subarray(at, at + 4).toString(), 16);
    if (Number.isNaN(len)) throw new Error('not a receive-pack request');
    at += 4;
    if (len === 0) break;
    if (len < 4 || at + len - 4 > body.length) throw new Error('truncated request');
    let line = body.subarray(at, at + len - 4).toString();
    at += len - 4;
    if (line.startsWith('shallow ')) continue;
    if (line.startsWith('push-cert')) throw new Error('signed pushes are not taken');
    const nul = line.indexOf('\0');
    if (nul >= 0) {
      caps = line
        .slice(nul + 1)
        .trim()
        .split(' ')
        .filter(Boolean);
      line = line.slice(0, nul);
    }
    const m = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) (\S+)\n?$/.exec(line);
    if (!m) throw new Error('not a ref update');
    updates.push({ old: m[1]!, new: m[2]!, ref: m[3]! });
  }
  return { updates, caps, pack: body.subarray(at) };
}

// ---------- the answer to a refused push ----------

const pkt = (data: Buffer | string) => {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return Buffer.concat([Buffer.from((b.length + 4).toString(16).padStart(4, '0')), b]);
};
const FLUSH = Buffer.from('0000');

/**
 * What git shows for a push the proxy refused: every ref rejected, each with its reason (or that
 * another ref of the push was refused), and the message as remote output.
 */
export function refusedAnswer(p: ReceivePack, refused: PushRefusal[], message: string): Buffer {
  const why = (ref: string) => {
    const r = refused.find((x) => x.ref === ref);
    return r ? [r.reason, ...(r.paths ?? [])].join(' ') : 'refused_with_others';
  };
  const status = Buffer.concat([
    pkt('unpack ok\n'),
    ...p.updates.map((u) => pkt(`ng ${u.ref} ${why(u.ref)}\n`)),
    FLUSH,
  ]);
  const band = p.caps.includes('side-band-64k') ? 65515 : p.caps.includes('side-band') ? 995 : 0;
  if (!band) return status;
  const out: Buffer[] = [];
  for (const line of message.split('\n').filter(Boolean))
    out.push(pkt(Buffer.concat([Buffer.from([2]), Buffer.from(`${line}\n`)])));
  for (let i = 0; i < status.length; i += band)
    out.push(pkt(Buffer.concat([Buffer.from([1]), status.subarray(i, i + band)])));
  out.push(FLUSH);
  return Buffer.concat(out);
}

/** The refusal git printed for a ref (`! [remote rejected] … (ci_path .gitlab-ci.yml)`), if any. */
export function refusalIn(stderr: string): PushRefusal | null {
  // `! [remote rejected] <src> -> <dst> (<reason>)`, or `<dst> (<reason>)` for a deletion
  const m =
    /\[remote rejected\] (\S+)(?: -> (\S+))? \((tag|not_task_branch|delete|force|ci_path)(?: ([^)]*))?\)/.exec(
      stderr,
    );
  if (!m) return null;
  return {
    ref: m[2] ?? m[1]!,
    reason: m[3] as PushRefusalReason,
    ...(m[4] ? { paths: m[4].split(' ') } : {}),
  };
}

// ---------- the check ----------

const envOf = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  HOME: os.tmpdir(),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  ...env,
});

async function git(dir: string, args: string[], env: NodeJS.ProcessEnv = {}, input?: string) {
  const run = exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir,
    maxBuffer: 32 * 1024 * 1024,
    env: envOf(env),
  });
  if (input !== undefined) run.child.stdin!.end(input);
  return (await run).stdout;
}

/** The pack, completed from the mirror if thin, written into the object directory `env` names. */
function indexPack(dir: string, pack: Buffer, env: NodeJS.ProcessEnv) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      'git',
      ['-c', 'core.hooksPath=/dev/null', 'index-pack', '--fix-thin', '--stdin'],
      { cwd: dir, env: envOf(env), stdio: ['pipe', 'ignore', 'pipe'] },
    );
    let err = '';
    child.stderr.on('data', (b: Buffer) => void (err = (err + b.toString()).slice(-2000)));
    child.on('error', reject);
    child.on('close', (c) =>
      c === 0 ? resolve() : reject(new Error(`unpack failed: ${err.trim()}`)),
    );
    child.stdin.on('error', () => undefined);
    child.stdin.end(pack);
  });
}

/**
 * The pushed objects, in a scratch object directory that borrows the mirror's; `fn` reads them with
 * the env it is given, and nothing of the push stays in the mirror.
 */
export async function withPushedObjects<T>(
  mirrorDir: string,
  pack: Buffer,
  fn: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-push-'));
  try {
    const objects = path.join(tmp, 'objects');
    fs.mkdirSync(path.join(objects, 'pack'), { recursive: true });
    const env = {
      GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: path.resolve(mirrorDir, 'objects'),
    };
    // a thin pack's bases are in the mirror; the completed pack goes to the scratch directory
    if (pack.length) await indexPack(mirrorDir, pack, env);
    return await fn(env);
  } finally {
    remove(tmp);
  }
}

const isAncestor = (dir: string, a: string, b: string, env: NodeJS.ProcessEnv) =>
  git(dir, ['merge-base', '--is-ancestor', a, b], env).then(
    () => true,
    () => false,
  );

/**
 * The updates the rules refuse. `known` are rev-list arguments for what the remote has already (the
 * mirror: `--all`; an executor's clone: `--remotes`): only commits beyond them are looked at for CI
 * paths, a merge only for what it changes beyond all its parents.
 */
export async function pushRefusals(
  dir: string,
  updates: RefUpdate[],
  policy: GitPushPolicy,
  o: { known: string[]; env?: NodeJS.ProcessEnv },
): Promise<PushRefusal[]> {
  const env = o.env ?? {};
  const out: PushRefusal[] = [];
  const numbered = policy.numbered
    ? new RegExp(`^${policy.numbered.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[0-9]+$`)
    : null;
  for (const u of updates) {
    const created = ZERO_SHA.test(u.old);
    if (u.ref.startsWith('refs/tags/')) out.push({ ref: u.ref, reason: 'tag' });
    else if (!u.ref.startsWith('refs/heads/')) out.push({ ref: u.ref, reason: 'not_task_branch' });
    else if (ZERO_SHA.test(u.new)) out.push({ ref: u.ref, reason: 'delete' });
    else {
      const branch = u.ref.slice('refs/heads/'.length);
      if (!policy.branches.includes(branch) && !(created && numbered?.test(branch)))
        out.push({ ref: u.ref, reason: 'not_task_branch' });
      else if (!created && !(await isAncestor(dir, u.old, u.new, env)))
        out.push({ ref: u.ref, reason: 'force' });
      else if (policy.ci_paths.length) {
        const commits = await git(
          dir,
          ['rev-list', u.new, '--not', ...(created ? [] : [u.old]), ...o.known],
          env,
        );
        if (!commits.trim()) continue;
        const paths = await git(
          dir,
          [
            'diff-tree',
            '--stdin',
            '-r',
            '-c',
            '--root',
            '--no-commit-id',
            '--name-only',
            '--',
            ...policy.ci_paths.map((p) => `:(glob)${p}`),
          ],
          env,
          commits,
        );
        const hit = [...new Set(paths.split('\n').filter(Boolean))].sort();
        if (hit.length) out.push({ ref: u.ref, reason: 'ci_path', paths: hit.slice(0, 5) });
      }
    }
  }
  return out;
}
