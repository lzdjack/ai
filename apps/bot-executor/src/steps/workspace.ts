// A flow's workspace on this executor (docs/06 §5.1 host_prepare, §5.3): the repos cloned on the
// host on the flow's fix/ branch, dependencies installed in two phases, kept while the flow's
// segment of execution nodes runs here (06 §2.12) and removed when the segment ends. A step that
// finds no workspace (another executor started the segment, or this one restarted) prepares it
// again from the pushed fix/ branch, or from the base ref when nothing was pushed yet.
import fs from 'node:fs';
import path from 'node:path';
import type { RepoSpec, StepAssignment } from '@cloudcraft/core-protocol';
import type { Repro, SubmitDelivery, SubmitDiagnosis } from '@cloudcraft/mcp-tool-host';
import type { GitAuth } from '../runner/credentials.ts';
import { installRoundDeps } from '../sandbox/deps.ts';
import type { Mount, Sandbox } from '../sandbox/sandbox.ts';
import { repoAtlas, type Atlas, type AtlasLimits } from './atlas.ts';
import { BOT_AUTHOR, clone, git } from './git.ts';
import { SECTION_BYTES } from './step-log.ts';

export interface RepoChange {
  repo: string;
  base_sha: string;
  head_sha: string;
  /** git name-status against base, e.g. "M src/a.ts" */
  files: string[];
  /** lines added / deleted against base (risk level, 06 §5.7) */
  added: number;
  deleted: number;
}

export interface WorkspaceState {
  branch: string;
  mounts: Mount[];
  /** the fix branch had no commit of its own when the workspace was prepared */
  clean?: boolean;
  /** the bug was shown before any code changed (repro-gate.ts) */
  repro?: Repro;
  /** set by the AI node: what the model delivered and what the host committed */
  delivery?: SubmitDelivery;
  /** the AI step the delivery or diagnosis is of */
  by?: string;
  /** instead of a delivery: no code has to change */
  diagnosis?: SubmitDiagnosis;
  changes?: RepoChange[];
  /** the Repo Atlas of each repository as it was checked out */
  atlas?: Atlas[];
}

export interface Workspace {
  dir: string;
  /** the workspace mount ($CC_WORK) */
  workDir: string;
  repos: RepoSpec[];
  state: WorkspaceState;
  save(): void;
}

export interface WorkspaceOptions {
  sandbox: Sandbox;
  root: string;
  cacheRoot: string;
  gitAuth: GitAuth;
  labels?: Record<string, string>;
  /** the Repo Atlas of the checked-out repositories (06 §5.7 item 4); without it none is made */
  atlas?: { dir: string; limits: AtlasLimits };
}

export class WorkspaceError extends Error {
  /** the whole output of what failed; the message only carries its end */
  readonly output: string;
  constructor(message: string, output = '') {
    super(message);
    this.output = output;
  }
}

/** E2 names the branch after the flow; P4 switches to fix/<slug>/<no> from the ticket. */
export const branchFor = (flowId: string) => `fix/${flowId.slice(0, 8)}`;

export class Workspaces {
  constructor(private o: WorkspaceOptions) {}

  private dirOf(flowId: string) {
    return path.join(this.o.root, `flow-${flowId}`);
  }

  private open(dir: string, repos: RepoSpec[]): Workspace | null {
    const file = path.join(dir, 'state.json');
    if (!fs.existsSync(file)) return null;
    const ws: Workspace = {
      dir,
      workDir: path.join(dir, 'work'),
      repos,
      state: JSON.parse(fs.readFileSync(file, 'utf8')) as WorkspaceState,
      save: () => fs.writeFileSync(file, JSON.stringify(ws.state, null, 2)),
    };
    return ws;
  }

  /** The workspace if this executor holds it (no preparing). */
  get(step: StepAssignment): Workspace | null {
    return this.open(this.dirOf(step.flow_instance_id), step.repos);
  }

  async ensure(
    step: StepAssignment,
    signal: AbortSignal,
  ): Promise<{ ws: Workspace; timings: { label: string; ms: number }[] }> {
    const dir = this.dirOf(step.flow_instance_id);
    const held = this.open(dir, step.repos);
    if (held) return { ws: held, timings: [] };

    fs.rmSync(dir, { recursive: true, force: true });
    const workDir = path.join(dir, 'work');
    fs.mkdirSync(workDir, { recursive: true });
    // P4: the round's branch comes with the plan (fix/<project>/<ticket no>); drills fall back
    const wanted =
      typeof step.config.branch === 'string'
        ? step.config.branch
        : branchFor(step.flow_instance_id);
    const timings: { label: string; ms: number }[] = [];
    const t0 = Date.now();
    const auths = new Map<string, Awaited<ReturnType<GitAuth>> & { signal?: AbortSignal }>();
    for (const r of step.repos) {
      const auth = { ...(await this.o.gitAuth(step, r)), signal };
      auths.set(r.name, auth);
      // a retried step finds what the failed try already cloned
      fs.rmSync(path.join(workDir, r.name), { recursive: true, force: true });
      await clone(r.clone_url, r.ref, path.join(workDir, r.name), auth);
    }
    const onRemote = async (name: string) => {
      const hits: string[] = [];
      for (const r of step.repos)
        if (
          (
            await git(
              path.join(workDir, r.name),
              ['ls-remote', '--heads', 'origin', name],
              auths.get(r.name)!,
            )
          ).trim()
        )
          hits.push(r.name);
      return hits;
    };
    // a first round never builds on a branch that is already there (another space or project may
    // use the same repo and ticket number): it takes the first free name, fix/…/M-5-2, -3 …;
    // later rounds continue on the branch the first one pushed
    let branch = wanted;
    if (step.config.fresh === true)
      for (let n = 2; (await onRemote(branch)).length; n++) branch = `${wanted}-${n}`;
    const pushed = await onRemote(branch);
    for (const r of step.repos) {
      const repoDir = path.join(workDir, r.name);
      if (pushed.includes(r.name)) {
        await git(repoDir, ['fetch', '-q', 'origin', branch], auths.get(r.name)!);
        await git(repoDir, ['checkout', '-qb', branch, 'FETCH_HEAD']);
      } else await git(repoDir, ['checkout', '-qb', branch]);
    }
    timings.push({ label: 'clone', ms: Date.now() - t0 });

    const atlas: Atlas[] = [];
    if (this.o.atlas) {
      const t1 = Date.now();
      for (const repo of step.repos) {
        const a = await repoAtlas({
          repo,
          dir: path.join(workDir, repo.name),
          cacheDir: this.o.atlas.dir,
          limits: this.o.atlas.limits,
          signal,
        });
        if (a) atlas.push(a);
      }
      timings.push({ label: 'atlas', ms: Date.now() - t1 });
    }

    const deps = await installRoundDeps({
      sandbox: this.o.sandbox,
      workDir,
      repos: step.repos.map((r) => r.name),
      cacheRoot: this.o.cacheRoot,
      roundDir: dir,
      signal,
      labels: this.o.labels,
    });
    timings.push(...deps.steps);
    if (!deps.ok) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new WorkspaceError(
        `${deps.label}: ${deps.result.output.slice(-2000)}`,
        deps.result.output.slice(-SECTION_BYTES),
      );
    }
    // keep node_modules and caches out of the change set
    for (const r of step.repos)
      fs.appendFileSync(path.join(workDir, r.name, '.git', 'info', 'exclude'), '\nnode_modules/\n');
    fs.writeFileSync(
      path.join(dir, 'state.json'),
      JSON.stringify({
        branch,
        mounts: deps.mounts,
        atlas,
        clean: !pushed.length,
      } satisfies WorkspaceState),
    );
    return { ws: this.open(dir, step.repos)!, timings };
  }

  release(flowId: string) {
    fs.rmSync(this.dirOf(flowId), { recursive: true, force: true });
  }
}

/** The commit the round's changes are measured from: where the fix branch left the base ref. */
export async function baseOf(ws: Workspace, r: RepoSpec): Promise<string> {
  const dir = path.join(ws.workDir, r.name);
  return (await git(dir, ['merge-base', 'HEAD', `origin/${r.ref}`])).trim();
}

/** Commits whatever the agent left in the work tree, per repo; returns each repo's change set. */
export async function commitChanges(ws: Workspace, message: string): Promise<RepoChange[]> {
  for (const r of ws.repos) {
    const dir = path.join(ws.workDir, r.name);
    if ((await git(dir, ['status', '--porcelain', '--untracked-files=all'])).trim()) {
      await git(dir, ['add', '-A']);
      await git(dir, [...BOT_AUTHOR, 'commit', '-qm', message]);
    }
  }
  return changesOf(ws);
}

/** The commit each repo is at. */
export async function headsOf(ws: Workspace): Promise<Record<string, string>> {
  const heads: Record<string, string> = {};
  for (const r of ws.repos)
    heads[r.name] = (await git(path.join(ws.workDir, r.name), ['rev-parse', 'HEAD'])).trim();
  return heads;
}

/**
 * Puts the repos back to `heads`: a step that may not change code leaves none behind, whatever its
 * engine wrote or committed. Returns the files that were changed.
 */
export async function undoChanges(ws: Workspace, heads: Record<string, string>): Promise<string[]> {
  const undone: string[] = [];
  for (const r of ws.repos) {
    const dir = path.join(ws.workDir, r.name);
    const head = heads[r.name]!;
    const listed = [
      await git(dir, ['diff', '--name-only', '--no-renames', '-z', head]),
      await git(dir, ['ls-files', '--others', '--exclude-standard', '-z']),
    ];
    const files = [...new Set(listed.flatMap((x) => x.split('\0').filter(Boolean)))];
    await git(dir, ['checkout', '-q', '-f', '-B', ws.state.branch, head]);
    await git(dir, ['clean', '-fdq']);
    undone.push(...files.map((f) => `${r.name}/${f}`));
  }
  return undone;
}

/** What the fix branch changes against the base ref, per repo; repos without a change are left out. */
export async function changesOf(ws: Workspace): Promise<RepoChange[]> {
  const out: RepoChange[] = [];
  for (const r of ws.repos) {
    const dir = path.join(ws.workDir, r.name);
    const base = await baseOf(ws, r);
    const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
    if (head === base) continue;
    const files = (await git(dir, ['diff', '--name-status', '--no-renames', base, head]))
      .split('\n')
      .filter(Boolean)
      .map((l) => l.replace(/\t/, ' '));
    let added = 0;
    let deleted = 0;
    for (const l of (await git(dir, ['diff', '--numstat', '--no-renames', base, head])).split(
      '\n',
    )) {
      const [a, d] = l.split('\t');
      if (a && a !== '-') added += Number(a);
      if (d && d !== '-') deleted += Number(d);
    }
    out.push({
      repo: r.name,
      base_sha: base,
      head_sha: head,
      files: files.slice(0, 200),
      added,
      deleted,
    });
  }
  return out;
}

const TEST_FILE = /(^|\/)(__tests__\/|[^/]+\.(test|spec)\.[cm]?[jt]sx?$)/;
const TEST_CONFIG =
  /(^|\/)((vitest|vite|jest|playwright)\.config\.[cm]?[jt]s|setupTests?\.[cm]?[jt]sx?)$/;

/** Existing tests or test config the change touched (06 §5.7: counts as L2, never silently). */
export function touchedTests(changes: RepoChange[], reproTests: string[]): string[] {
  return changes.flatMap((c) =>
    c.files
      .map((f) => [f.slice(0, 1), f.slice(2)] as const)
      .filter(
        ([st, p]) =>
          (TEST_CONFIG.test(p) || (TEST_FILE.test(p) && st !== 'A')) &&
          !reproTests.includes(`${c.repo}/${p}`),
      )
      .map(([st, p]) => `${st} ${c.repo}/${p}`),
  );
}

export const isTestConfig = (p: string) => TEST_CONFIG.test(p);

/** What a diagnosis changed beside the new test files it brought: no code may change with it. */
export const diagnosisChanges = (changes: RepoChange[], tests: string[]) =>
  changes.flatMap((c) =>
    c.files
      .filter((f) => !(f.startsWith('A ') && tests.includes(`${c.repo}/${f.slice(2)}`)))
      .map((f) => `${c.repo}/${f.slice(2)}`),
  );

const MERGING = (dir: string) => fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'));
const conflicted = async (dir: string) =>
  (await git(dir, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean);

/**
 * Merges another branch into the checkout without committing it (06 §6.5): main into fix/ after a
 * main_conflict, or the test branch into a port/ branch. `from` maps a repo to the branch (as fetched
 * with the clone, origin/<branch>). Returns the files left in conflict per repo; a repo the branch is
 * already in is left out, one merged before this run (a step run again) keeps its merge.
 */
export async function startMerge(
  ws: Workspace,
  from: Record<string, string>,
): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const r of ws.repos) {
    const ref = from[r.name];
    if (!ref) continue;
    const dir = path.join(ws.workDir, r.name);
    if (!MERGING(dir)) {
      try {
        await git(dir, ['merge-base', '--is-ancestor', `origin/${ref}`, 'HEAD']);
        continue;
      } catch {
        /* not in yet */
      }
      try {
        await git(dir, [...BOT_AUTHOR, 'merge', '-q', '--no-ff', '--no-commit', `origin/${ref}`]);
      } catch {
        /* conflicts stay in the work tree for the engine */
      }
    }
    out[r.name] = await conflicted(dir);
  }
  return out;
}

const MARKER = /^(<{7}|>{7}) /m;

/**
 * Commits the merges startMerge left, once nothing is in conflict any more: the files the engine left
 * with a conflict marker in them, as repo/path (nothing committed then).
 */
export async function finishMerge(ws: Workspace, message: string): Promise<string[]> {
  const left: string[] = [];
  for (const r of ws.repos) {
    const dir = path.join(ws.workDir, r.name);
    if (!MERGING(dir)) continue;
    const files = (await git(dir, ['diff', '--name-only', '-z', 'HEAD'])).split('\0');
    for (const f of [...new Set([...files, ...(await conflicted(dir))])].filter(Boolean)) {
      const file = path.join(dir, f);
      if (fs.existsSync(file) && MARKER.test(fs.readFileSync(file, 'utf8')))
        left.push(`${r.name}/${f}`);
    }
  }
  if (left.length) return left;
  for (const r of ws.repos) {
    const dir = path.join(ws.workDir, r.name);
    if (!MERGING(dir)) continue;
    await git(dir, ['add', '-A']);
    await git(dir, [...BOT_AUTHOR, 'commit', '-qm', message]);
  }
  return [];
}

/** What resolving the conflicts changed against git's own merge (git show --remerge-diff), per repo. */
export async function resolutionOf(ws: Workspace, limit = 60_000): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const r of ws.repos) {
    const dir = path.join(ws.workDir, r.name);
    const parents = (await git(dir, ['rev-list', '--parents', '-n', '1', 'HEAD']))
      .trim()
      .split(' ');
    if (parents.length < 3) continue;
    const d = await git(dir, ['show', '--remerge-diff', '--format=', 'HEAD']);
    if (d.trim()) out[r.name] = d.length > limit ? `${d.slice(0, limit)}\n…` : d;
  }
  return out;
}
