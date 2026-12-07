// Cross-repo version upgrades (04 §5 rules ②③, 06 §7.4.3).
//
// package_publish: a component package in a bundle is built from its reviewed fix/ head and
//   published to the team's npm registry. The version is never committed: max(registry latest,
//   package.json) + patch, set only inside the sandbox. A version already published from the same
//   commit (its gitHead) is reused, so a retried step publishes nothing twice.
// dep_upgrade: a unit that depends on that package by version gets a pure upgrade commit on its own
//   fix/ branch: the range in package.json keeps its ^ / ~, the lockfile is updated in an online
//   container, only those two files may change, the result is built offline, then pushed.
//
// The registry token stays on the host (the PUT is made here); containers only read the registry.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GitAuth } from '../runner/credentials.ts';
import type { StepHandler, StepResult } from '../runner/loop.ts';
import type { SlotPool } from '../runner/slots.ts';
import { installRoundDeps, LOCKFILE } from '../sandbox/deps.ts';
import { WORK, sh, type Sandbox } from '../sandbox/sandbox.ts';
import { BOT_AUTHOR, clone, git } from './git.ts';

const TAIL = 2000;
const tail = (s: string) => (s.length > TAIL ? s.slice(-TAIL) : s);

// ---------- pure helpers ----------

type Triple = [number, number, number];
const parse = (v: string | null | undefined): Triple | null => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
const cmp = (a: Triple, b: Triple) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The next patch above both the registry's latest and the version in package.json. */
export function nextVersion(latest: string | null, current: string | undefined): string {
  const xs = [parse(latest), parse(current)].filter((x): x is Triple => !!x);
  const top = xs.sort(cmp).pop() ?? [0, 0, 0];
  return `${top[0]}.${top[1]}.${top[2] + 1}`;
}

/** The new range for a dependency: keeps a leading ^ or ~, otherwise pins the version. */
export function bumpRange(range: string, version: string): string {
  const m = /^\s*([~^])/.exec(range);
  return `${m?.[1] ?? ''}${version}`;
}

export interface Manifest {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [k: string]: unknown;
}

/** Rewrites the ranges of the bumped packages; returns what changed (from: the old range). */
export function applyBumps(
  m: Manifest,
  bumps: { package: string; version: string }[],
): { package: string; from: string; to: string }[] {
  const out: { package: string; from: string; to: string }[] = [];
  for (const b of bumps)
    for (const field of ['dependencies', 'devDependencies'] as const) {
      const deps = m[field];
      const was = deps?.[b.package];
      if (!deps || was === undefined) continue;
      const to = bumpRange(was, b.version);
      if (to === was) continue;
      deps[b.package] = to;
      out.push({ package: b.package, from: was, to });
    }
  return out;
}

/** A pure upgrade commit touches the manifest and the lockfile only. */
export function strayFiles(porcelain: string): string[] {
  return porcelain
    .split('\n')
    .map((l) => l.slice(3).trim())
    .filter((f) => f && f !== 'package.json' && f !== LOCKFILE);
}

export interface Packument {
  'dist-tags'?: Record<string, string>;
  versions?: Record<string, { gitHead?: string }>;
}

/** A version of the package already published from this commit. */
export function publishedFrom(p: Packument | null, commit: string): string | null {
  for (const [v, x] of Object.entries(p?.versions ?? {})) if (x.gitHead === commit) return v;
  return null;
}

// ---------- registry ----------

export interface NpmRegistry {
  url: string;
  packument(name: string): Promise<Packument | null>;
  publish(o: {
    manifest: Manifest;
    version: string;
    tarball: Buffer;
    gitHead: string;
  }): Promise<void>;
}

/** The npm registry protocol, enough to read a packument and publish one version. */
export function npmRegistry(o: { url: string; token?: string; fetch?: typeof fetch }): NpmRegistry {
  const f = o.fetch ?? fetch;
  const base = o.url.replace(/\/+$/, '');
  const at = (name: string) => `${base}/${name.replace('/', '%2f')}`;
  const auth: Record<string, string> = o.token ? { authorization: `Bearer ${o.token}` } : {};
  return {
    url: base,
    async packument(name) {
      const r = await f(at(name), { headers: { accept: 'application/json', ...auth } });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`registry ${r.status}: GET ${name}`);
      return (await r.json()) as Packument;
    },
    async publish({ manifest, version, tarball, gitHead }) {
      const name = String(manifest.name);
      const body = {
        _id: name,
        name,
        'dist-tags': { latest: version },
        versions: {
          [version]: {
            ...manifest,
            name,
            version,
            gitHead,
            _id: `${name}@${version}`,
            dist: {
              shasum: crypto.createHash('sha1').update(tarball).digest('hex'),
              integrity: `sha512-${crypto.createHash('sha512').update(tarball).digest('base64')}`,
              tarball: `${at(name)}/-/${name.split('/').pop()}-${version}.tgz`,
            },
          },
        },
        _attachments: {
          [`${name}-${version}.tgz`]: {
            content_type: 'application/octet-stream',
            data: tarball.toString('base64'),
            length: tarball.length,
          },
        },
      };
      const r = await f(at(name), {
        method: 'PUT',
        headers: { 'content-type': 'application/json', ...auth },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`registry ${r.status}: PUT ${name}@${version}`);
    },
  };
}

// ---------- steps ----------

export interface NpmStepOptions {
  sandbox: Sandbox;
  cacheRoot: string;
  workRoot: string;
  gitAuth: GitAuth;
  /** null: no registry configured on this executor (CC_NPM_REGISTRY) */
  registry: NpmRegistry | null;
  labels?: Record<string, string>;
  /** each build waits for a build slot (06 §5.3a) */
  slots: SlotPool;
}

const readManifest = (dir: string) =>
  JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as Manifest;

export function packagePublish(o: NpmStepOptions): StepHandler {
  return async (step, signal): Promise<StepResult> => {
    if (!o.registry) return { outcome: 'failed', output: {}, error: 'no npm registry configured' };
    const target = String(step.config.target_repo);
    const spec = step.repos.find((r) => r.name === target);
    if (!spec) return { outcome: 'failed', output: {}, error: `repo ${target} not in step` };
    const dir = path.join(o.workRoot, `pkg-${step.node_run_id}-${step.fence}`);
    const workDir = path.join(dir, 'work');
    try {
      fs.mkdirSync(workDir, { recursive: true });
      for (const r of step.repos)
        await clone(
          r.clone_url,
          r.name === target ? String(step.config.ref) : r.ref,
          path.join(workDir, r.name),
          { ...(await o.gitAuth(step, r)), signal },
        );
      const repoDir = path.join(workDir, target);
      const commit = (await git(repoDir, ['rev-parse', 'HEAD'])).trim();
      const expect = step.config.expect_head as string | null | undefined;
      if (expect && expect !== commit)
        return { outcome: 'failed', output: { commit }, error: `fix branch moved: ${commit}` };
      const manifest = readManifest(repoDir);
      const name = String(step.config.package ?? manifest.name);
      const existing = await o.registry.packument(name);
      const latest = existing?.['dist-tags']?.latest ?? null;
      const from = latest ?? manifest.version ?? null;
      const again = publishedFrom(existing, commit);
      if (again)
        return { outcome: 'done', output: { package: name, version: again, from, commit } };

      const deps = await installRoundDeps({
        sandbox: o.sandbox,
        workDir,
        repos: step.repos.map((r) => r.name),
        cacheRoot: o.cacheRoot,
        roundDir: dir,
        signal,
        labels: o.labels,
      });
      if (!deps.ok)
        return {
          outcome: 'failed',
          output: { commit, log_tail: tail(deps.result.output) },
          error: `${deps.label}: ${tail(deps.result.output)}`,
        };
      const version = nextVersion(latest, manifest.version);
      const b = await o.slots.hold('build', signal, () =>
        o.sandbox.run({
          image: 'code',
          network: 'none',
          mounts: deps.mounts,
          script: [
            'set -e',
            `cd "$${WORK.env}"/${sh(target)}`,
            spec.build_command,
            `npm version ${version} --no-git-tag-version --allow-same-version >/dev/null`,
            `mkdir -p "$${WORK.env}/.pack"`,
            `npm pack --ignore-scripts --pack-destination "$${WORK.env}/.pack" >/dev/null`,
          ].join('\n'),
          signal,
          labels: o.labels,
        }),
      );
      if (!b.ok)
        return {
          outcome: 'failed',
          output: { commit, log_tail: tail(b.output) },
          error: `build failed: ${target}\n${tail(b.output)}`,
        };
      const packDir = path.join(workDir, '.pack');
      const packed = fs.existsSync(packDir)
        ? fs.readdirSync(packDir).find((f) => f.endsWith('.tgz'))
        : undefined;
      if (!packed)
        return { outcome: 'failed', output: { commit }, error: 'npm pack wrote nothing' };
      await o.registry.publish({
        manifest: { ...readManifest(repoDir), name },
        version,
        tarball: fs.readFileSync(path.join(packDir, packed)),
        gitHead: commit,
      });
      return { outcome: 'done', output: { package: name, version, from, commit } };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

export function depUpgrade(o: NpmStepOptions): StepHandler {
  return async (step, signal): Promise<StepResult> => {
    const target = String(step.config.target_repo);
    const spec = step.repos.find((r) => r.name === target);
    if (!spec) return { outcome: 'failed', output: {}, error: `repo ${target} not in step` };
    const branch = String(step.config.branch);
    const bumps = (step.config.bumps ?? []) as {
      repo: string;
      package: string;
      version: string;
    }[];
    const dir = path.join(o.workRoot, `upg-${step.node_run_id}-${step.fence}`);
    const workDir = path.join(dir, 'work');
    const repoDir = path.join(workDir, target);
    try {
      fs.mkdirSync(workDir, { recursive: true });
      const auth = { ...(await o.gitAuth(step, spec)), signal };
      // the unit's fix/ branch, or a new one from the default branch when it has no fix of its own
      const exists = (
        await git(process.cwd(), ['ls-remote', '--heads', spec.clone_url, branch], auth)
      ).trim();
      await clone(spec.clone_url, exists ? branch : String(step.config.base_ref), repoDir, auth);
      if (!exists) await git(repoDir, ['checkout', '-q', '-b', branch]);
      const base = (await git(repoDir, ['rev-parse', 'HEAD'])).trim();
      const expect = step.config.expect_head as string | null | undefined;
      if (exists && expect && expect !== base)
        return {
          outcome: 'failed',
          output: { base_sha: base },
          error: `fix branch moved: ${base}`,
        };

      const manifest = readManifest(repoDir);
      const changed = applyBumps(manifest, bumps);
      const out = (head: string) => ({
        head_sha: head,
        base_sha: base,
        changed: changed.length > 0,
        bumps: bumps.map((b) => ({
          repo: b.repo,
          package: b.package,
          from: changed.find((c) => c.package === b.package)?.from ?? null,
          to: b.version,
        })),
      });
      // already on these versions: nothing to commit, the head stays
      if (!changed.length) return { outcome: 'done', output: out(base) };
      fs.writeFileSync(
        path.join(repoDir, 'package.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );

      // the lockfile, online, reading the registry without credentials
      const reg = o.registry ? ` --registry=${o.registry.url}` : '';
      const lock = await o.sandbox.run({
        image: 'code',
        network: 'bridge',
        mounts: [{ host: repoDir, container: '/src', env: 'CC_SRC' }],
        workdir: '/src',
        script: `pnpm install --lockfile-only --ignore-scripts --ignore-workspace --reporter=append-only${reg}`,
        signal,
        labels: o.labels,
      });
      if (!lock.ok)
        return {
          outcome: 'failed',
          output: { base_sha: base, log_tail: tail(lock.output) },
          error: `lockfile update failed\n${tail(lock.output)}`,
        };
      const stray = strayFiles(await git(repoDir, ['status', '--porcelain']));
      if (stray.length)
        return {
          outcome: 'failed',
          output: { base_sha: base, stray },
          error: `not a pure upgrade: ${stray.join(', ')}`,
        };

      // trial build, offline, before anything is pushed
      const deps = await installRoundDeps({
        sandbox: o.sandbox,
        workDir,
        repos: [target],
        cacheRoot: o.cacheRoot,
        roundDir: dir,
        signal,
        labels: o.labels,
      });
      if (!deps.ok)
        return {
          outcome: 'failed',
          output: { base_sha: base, log_tail: tail(deps.result.output) },
          error: `${deps.label}: ${tail(deps.result.output)}`,
        };
      const b = await o.slots.hold('build', signal, () =>
        o.sandbox.run({
          image: 'code',
          network: 'none',
          mounts: deps.mounts,
          script: `cd "$${WORK.env}"/${sh(target)} && ${spec.build_command}`,
          signal,
          labels: o.labels,
        }),
      );
      if (!b.ok)
        return {
          outcome: 'failed',
          output: { base_sha: base, log_tail: tail(b.output) },
          error: `build failed: ${target}\n${tail(b.output)}`,
        };

      await git(repoDir, ['add', 'package.json', LOCKFILE]);
      await git(repoDir, [...BOT_AUTHOR, 'commit', '-q', '-m', String(step.config.message)]);
      const head = (await git(repoDir, ['rev-parse', 'HEAD'])).trim();
      await git(repoDir, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`], auth);
      return { outcome: 'done', output: out(head) };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}
