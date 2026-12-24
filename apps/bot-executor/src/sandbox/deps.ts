// Two-phase dependencies (docs/06 §5.3): prepare online into a shared cache keyed by lockfile hash,
// then install offline in a run with no network.
//
// pnpm 12 keeps its store index in SQLite, which cannot be opened on a read-only mount. So the shared
// cache is never mounted into a run: each round gets a copy-on-write clone (APFS clonefile /
// reflink, falling back to a plain copy), mounted at the same container path the cache was prepared
// under; scripts reach it through the mount's variable, wherever the sandbox puts it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import {
  WORK,
  sh,
  type Mount,
  type RunResult,
  type Sandbox,
  type SandboxLimits,
} from './sandbox.ts';

export const LOCKFILE = 'pnpm-lock.yaml';

/**
 * Cache key = what the sandbox runs on (Sandbox.cacheTag: the image, or the host's system, CPU and
 * node) + lockfile; another one may resolve different native binaries.
 */
export function depsKey(repoDir: string, cacheTag: string): string {
  const lock = fs.readFileSync(path.join(repoDir, LOCKFILE));
  return crypto
    .createHash('sha256')
    .update(cacheTag)
    .update('\n')
    .update(lock)
    .digest('hex')
    .slice(0, 16);
}

/** In capitals: BusyBox's sh on Windows takes every variable by its name in capitals. */
const depsVar = (key: string) => `CC_DEPS_${key.toUpperCase()}`;

/** The dependency cache's mount, the same in both phases. */
const depsMount = (key: string, host: string): Mount => ({
  host,
  container: `/deps/${key}`,
  env: depsVar(key),
});

const pnpmDirs = (key: string) =>
  `--store-dir "$${depsVar(key)}/store" --cache-dir "$${depsVar(key)}/cache"`;

export interface PreparedDeps {
  key: string;
  dir: string;
  cached: boolean;
  result: RunResult | null;
}

/**
 * Phase 1 (network on): install from package.json + lockfile only, in a scratch dir of the run, with
 * lifecycle scripts disabled. The repo is mounted read-only.
 */
export async function prepareDeps(opts: {
  sandbox: Sandbox;
  repoDir: string;
  cacheRoot: string;
  limits?: Partial<SandboxLimits>;
  signal?: AbortSignal;
  labels?: Record<string, string>;
}): Promise<PreparedDeps> {
  const key = depsKey(opts.repoDir, opts.sandbox.cacheTag);
  const dir = path.join(opts.cacheRoot, key);
  if (fs.existsSync(path.join(dir, '.ready'))) return { key, dir, cached: true, result: null };

  fs.mkdirSync(opts.cacheRoot, { recursive: true });
  const tmp = `${dir}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.mkdirSync(tmp);
  const result = await opts.sandbox.run({
    image: 'code',
    network: 'bridge',
    mounts: [
      { host: opts.repoDir, container: '/src', readonly: true, env: 'CC_SRC' },
      depsMount(key, tmp),
    ],
    workdir: '/tmp',
    script: [
      'set -e',
      'prepare="${TMPDIR:-/tmp}/prepare"',
      'mkdir -p "$prepare"',
      `cp "$CC_SRC/package.json" "$CC_SRC/${LOCKFILE}" "$prepare/"`,
      'cd "$prepare"',
      // pnpm 12 overflows its stack on Windows when what a link: leads to is not there
      ...linked(opts.repoDir).map((to) => `mkdir -p ${sh(to)} || true`),
      `pnpm install --frozen-lockfile --ignore-scripts --ignore-workspace --reporter=append-only ${pnpmDirs(key)}`,
    ].join('\n'),
    limits: opts.limits,
    signal: opts.signal,
    labels: opts.labels,
  });
  if (!result.ok) {
    remove(tmp);
    return { key, dir, cached: false, result };
  }
  remove(dir);
  fs.renameSync(tmp, dir);
  fs.writeFileSync(path.join(dir, '.ready'), new Date().toISOString());
  return { key, dir, cached: false, result };
}

/** Where the repo's link: dependencies lead, from the repo. */
function linked(repoDir: string): string[] {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8')) as Record<
    string,
    Record<string, string> | undefined
  >;
  return ['dependencies', 'devDependencies', 'optionalDependencies']
    .flatMap((k) => Object.values(pkg[k] ?? {}))
    .filter((v) => v.startsWith('link:'))
    .map((v) => v.slice('link:'.length));
}

/** Per-round writable clone of a prepared cache; returns the mount for the execute phase. */
export function cloneDepsForRound(prepared: PreparedDeps, roundDir: string): Mount {
  const host = path.join(roundDir, 'deps', prepared.key);
  fs.mkdirSync(path.dirname(host), { recursive: true });
  // without pnpm's own list of who uses the store (store/v11/projects): links to directories long gone,
  // and on Windows Node's cpSync ends the whole process on one it cannot read
  const users = path.join(prepared.dir, 'store') + path.sep;
  fs.cpSync(prepared.dir, host, {
    recursive: true,
    mode: fs.constants.COPYFILE_FICLONE,
    filter: (from) => !(from.startsWith(users) && path.basename(from) === 'projects'),
  });
  return depsMount(prepared.key, host);
}

/** Shell lines that install one repo of the workspace offline (phase 2) from its cloned cache. */
export function offlineInstallScript(repo: string, key: string): string {
  return `cd "$${WORK.env}"/${sh(repo)} && pnpm install --offline --frozen-lockfile --ignore-scripts --ignore-workspace --reporter=append-only ${pnpmDirs(key)}`;
}

export interface RoundDepsStep {
  label: string;
  ms: number;
}

/**
 * Both phases for one round, for repos already cloned under `workDir` (the workspace mount):
 * prepare each repo's cache (skipped when cached), clone the caches for this round, then install
 * offline with no network. Returns the mounts the round's later runs need.
 */
export async function installRoundDeps(opts: {
  sandbox: Sandbox;
  workDir: string;
  repos: readonly string[];
  cacheRoot: string;
  roundDir: string;
  limits?: Partial<SandboxLimits>;
  signal?: AbortSignal;
  labels?: Record<string, string>;
}): Promise<
  | { ok: true; mounts: Mount[]; steps: RoundDepsStep[] }
  | { ok: false; label: string; result: RunResult; steps: RoundDepsStep[] }
> {
  const steps: RoundDepsStep[] = [];
  const prepared: Array<[string, PreparedDeps]> = [];
  for (const repo of opts.repos) {
    const p = await prepareDeps({
      sandbox: opts.sandbox,
      repoDir: path.join(opts.workDir, repo),
      cacheRoot: opts.cacheRoot,
      limits: opts.limits,
      signal: opts.signal,
      labels: opts.labels,
    });
    const label = `prepare ${repo}${p.cached ? ' (cached)' : ''}`;
    steps.push({ label, ms: p.result?.ms ?? 0 });
    if (p.result && !p.result.ok) return { ok: false, label, result: p.result, steps };
    prepared.push([repo, p]);
  }

  const cloneStart = Date.now();
  const mounts: Mount[] = [
    { host: opts.workDir, container: WORK.container, env: WORK.env },
    ...prepared.map(([, p]) => cloneDepsForRound(p, opts.roundDir)),
  ];
  steps.push({ label: 'clone caches for this round', ms: Date.now() - cloneStart });

  const install = await opts.sandbox.run({
    image: 'code',
    network: 'none',
    mounts,
    script: ['set -e', ...prepared.map(([repo, p]) => offlineInstallScript(repo, p.key))].join(
      '\n',
    ),
    limits: opts.limits,
    signal: opts.signal,
    labels: opts.labels,
  });
  steps.push({ label: 'offline install', ms: install.ms });
  if (!install.ok) return { ok: false, label: 'offline install', result: install, steps };
  return { ok: true, mounts, steps };
}
