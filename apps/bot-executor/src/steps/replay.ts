// Host replay verdict (docs/06 §5.7): the repro tests the bot delivered must fail on the base commit
// and pass on the fix, then the changed repos' typecheck and tests must pass, all in a
// sandbox with no network. A browser repro (06 §5.2) is replayed on the test environment with the
// repo's base build, then its fix build swapped in: it must stop on an assertion before and pass
// after, with the four replacement invariants holding both times. One that could not tell (no browser,
// the environment down, a step that does not work) only says why: it neither fails the round nor sends
// it back (06 §16.21 第 9 条). The repro files and the test config
// are fingerprinted (sha256) at this first replay so later rounds can tell when the bot touched them.
// The Bot's tests may not have got weaker (test-guard), and the repro tests frozen in earlier rounds must
// still pass (ratchet); a person's change is not held to either, it counts as high risk instead.
// Which of the general checks run (build, typecheck, tests, the browser replay) is the template's choice
// (config.checks); the repro tests and the frozen ones always run.
// Only a passing replay pushes the fix/ branch (checks before push). A diagnosis (no code has to change)
// pushes nothing: its tests, if any, must pass on the code as it is.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import {
  runBrowserRepro,
  type BrowserRunResult,
  type Encode,
  type SignInAccount,
} from '@cloudcraft/browser-sandbox';
import {
  type AcceptanceHandover,
  type BotEnvAccount,
  EVIDENCE_TYPES,
  RECORDING_NAMES,
  WORKSPACE_LOST,
  browserOutcome,
  deliveryRejected,
  diffName,
  evidenceName,
  type BrowserOutcome,
  type FailedCheck,
  type HumanDelivery,
  type PageUnproven,
  type RatchetTest,
  type RepoSpec,
  type StepAssignment,
  type StepLogSection,
  type TaskDelivery,
  type VerifyCheck,
} from '@cloudcraft/core-protocol';
import type { StepHandler, StepResult } from '../runner/loop.ts';
import { OUT, WORK, agentSandbox, sh, type Sandbox } from '../sandbox/sandbox.ts';
import type { GitAuth } from '../runner/credentials.ts';
import type { SlotPool } from '../runner/slots.ts';
import { diffSnapshot } from './diff-snapshot.ts';
import type { EnvSecret } from './env-login.ts';
import { git } from './git.ts';
import { runRatchet } from './ratchet.ts';
import { browserSection, SECTION_BYTES, textSection } from './step-log.ts';
import { isTest, weakenedError, weakenedTests } from './test-guard.ts';
import {
  changesOf,
  diagnosisChanges,
  isTestConfig,
  touchedTests,
  type RepoChange,
  type Workspace,
  type Workspaces,
  WorkspaceError,
} from './workspace.ts';

export interface ReplayOptions {
  sandbox: Sandbox;
  workspaces: Workspaces;
  gitAuth: GitAuth;
  labels?: Record<string, string>;
  /** sends a file to the server under the step's lease (06 §6.2); a failure only loses that file */
  uploadEvidence?: (
    step: StepAssignment,
    name: string,
    contentType: string,
    data: Buffer,
  ) => Promise<void>;
  /** encodes the browser runs' videos (06 §5.2); replay.json does not need it */
  encode?: Encode;
  /** builds and browsers wait for their slots (06 §5.3a) */
  slots: SlotPool;
  /** the secret of the environment account a browser repro signs in as */
  envSecret?: EnvSecret;
}

const TAIL = 1500;

/** What the replay needs of a delivery; a person's hand-over brings no repro. */
type Delivered = HumanDelivery | TaskDelivery;

/** What the task of a workflow AI step handed over, and the branch it pushed it to (06 §16.12 step 4). */
type TaskHandover = TaskDelivery & { branch: string };

/**
 * What a branch someone else pushed changes — a person's hand-over or an AI colleague's task — or
 * why it cannot be checked: pushed to again after it was handed over, or no change against the base.
 */
async function branchChanges(
  ws: Workspace,
  by: 'human' | 'task',
  heads: Record<string, string>,
): Promise<RepoChange[] | string> {
  for (const r of ws.repos) {
    const want = heads[r.name];
    if (!want) continue;
    const head = (await git(path.join(ws.workDir, r.name), ['rev-parse', 'HEAD'])).trim();
    if (head !== want) return `${by}.head_moved:${r.name}`;
  }
  const changes = await changesOf(ws);
  return changes.length ? changes : `${by}.no_changes`;
}

/**
 * The workspace on what the task pushed: the round's workspace here, or a new one when this executor
 * has none, each repository the task changed reset to the task branch as the platform has it.
 */
async function onTaskBranch(
  o: ReplayOptions,
  step: StepAssignment,
  task: TaskHandover,
  signal: AbortSignal,
): Promise<Workspace> {
  const ws =
    o.workspaces.get(step) ??
    (
      await o.workspaces.ensure(
        { ...step, config: { ...step.config, branch: task.branch } },
        signal,
      )
    ).ws;
  for (const r of ws.repos) {
    if (!task.heads[r.name]) continue;
    const dir = path.join(ws.workDir, r.name);
    const auth = { ...(await o.gitAuth(step, r)), signal };
    await git(dir, ['fetch', '-q', 'origin', task.branch], auth);
    await git(dir, ['checkout', '-q', '-f', '-B', task.branch, 'FETCH_HEAD']);
  }
  ws.state.branch = task.branch;
  ws.save();
  return ws;
}

/** The verdict a run of the replay decides. */
const CHECK_OF: Record<string, string> = {
  'base-repro': 'repro_fails_before',
  'head-repro': 'repro_passes_after',
  'head-build': 'build',
  'head-typecheck': 'typecheck',
  'head-tests': 'tests',
  'head-ratchet': 'ratchet',
  'reverse-repro': 'repro_fails_reversed',
  'base-accept': 'acceptance_fails_before',
  'head-accept': 'acceptance_passes_after',
  'reverse-accept': 'acceptance_fails_reversed',
};

/** A run's tag: when (base, head, reverse: the fix taken back out), what, and the repo. */
const TAG = /^((?:base|head|reverse)-[a-z]+)-(.+)$/;
/**
 * the runs that must fail: the repro and the acceptance check before the fix, and again once the fix
 * is taken back out
 */
const mustFail = (tag: string) => /^(base|reverse)-(repro|accept)-/.test(tag);
/**
 * Verdicts that say the acceptance check itself does not hold, not the fix (06 §16.12 第 3 步): it
 * does not fail on the base for the reason it gives, or passes with the fix taken out. A person
 * decides; the round does not go back to the AI for them.
 */
const CHECK_DOUBTS = ['acceptance_fails_before', 'acceptance_fails_reversed'];

/**
 * The acceptance check written blind for the ticket, fetched next to the fix: its files per repo, or
 * what is wrong with it. Its commit may add test files named in it and nothing else.
 */
async function acceptanceFiles(
  o: ReplayOptions,
  step: StepAssignment,
  ws: Workspace,
  a: AcceptanceHandover,
  changes: RepoChange[],
  signal: AbortSignal,
): Promise<{ files: Map<string, string[]>; wrong: string[] }> {
  const want = new Map<string, string[]>();
  for (const p of a.tests) {
    const [repo, ...rest] = p.split('/');
    want.set(repo!, [...(want.get(repo!) ?? []), rest.join('/')]);
  }
  const files = new Map<string, string[]>();
  const wrong: string[] = [];
  for (const [repo, names] of want) {
    const sha = a.heads[repo];
    const spec = ws.repos.find((r) => r.name === repo);
    if (!sha || !spec) {
      wrong.push(`missing ${repo}`);
      continue;
    }
    const dir = path.join(ws.workDir, repo);
    // a repo the fix did not change stays as it was checked out: it may use one that did change
    const base =
      changes.find((x) => x.repo === repo)?.base_sha ??
      (await git(dir, ['rev-parse', 'HEAD'])).trim();
    await git(dir, ['fetch', '-q', 'origin', a.branch], {
      ...(await o.gitAuth(step, spec)),
      signal,
    });
    try {
      const from = (await git(dir, ['merge-base', base, sha])).trim();
      const lines = (await git(dir, ['diff', '--name-status', '--no-renames', from, sha]))
        .split('\n')
        .filter(Boolean);
      for (const l of lines) {
        const [st, f] = l.split('\t');
        if (st !== 'A' || !names.includes(f!) || !isTest(f!)) wrong.push(`${st} ${repo}/${f}`);
      }
      for (const f of names) if (!lines.includes(`A\t${f}`)) wrong.push(`missing ${repo}/${f}`);
    } catch {
      wrong.push(`missing ${repo}@${sha}`);
    }
    files.set(repo, names);
  }
  return { files: wrong.length ? new Map() : files, wrong };
}

/** What did not hold, as the reviewer reads it: the check, its repo and what its log says first. */
function failedChecks(bad: string[], log: StepLogSection[], page: string | null): FailedCheck[] {
  return bad.map((name) => {
    const [, kind, repo] = TAG.exec(name) ?? [];
    const section = log.find((s) =>
      kind
        ? s.kind === kind && s.repo === repo && s.ok === false
        : s.kind === (name === 'browser_fails_before' ? 'browser-base' : 'browser-head'),
    );
    const lines = section?.lines ?? [];
    const said = (
      lines.find((l) => l.level === 'error') ?? lines.findLast((l) => l.text.trim())
    )?.text.trim();
    return {
      key: kind ? CHECK_OF[kind]! : name,
      repo: repo ?? page,
      line: said ? said.slice(0, 300) : null,
    };
  });
}

export function replayStep(o: ReplayOptions): StepHandler {
  return async (step, signal): Promise<StepResult> => {
    // the task of the AI step pushed its change through the Git proxy (06 §16.2 D6): check that
    const task = (step.config as { task_delivery?: TaskHandover }).task_delivery;
    // it concluded no code has to change and wrote no test for it: nothing to run
    if (task?.diagnosis && !Object.keys(task.heads).length)
      return { outcome: 'done', output: { network: 'none', diagnosis: true, verdict: {} } };
    let ws: Workspace | null;
    try {
      ws = task ? await onTaskBranch(o, step, task, signal) : o.workspaces.get(step);
    } catch (e) {
      if (!(e instanceof WorkspaceError)) throw e;
      return { outcome: 'failed', output: {}, error: e.message, retryable: true, log: [] };
    }
    const fail = (
      error: string,
      output: Record<string, unknown> = {},
      log: StepLogSection[] = [],
      retryable = false,
    ): StepResult => ({
      outcome: 'failed',
      output,
      error,
      log,
      ...(retryable ? { retryable } : {}),
    });
    // a person handed the branch over (06 §3.1 我来接手): their words, and what git says they changed
    const human = (step.config as { human_delivery?: HumanDelivery }).human_delivery;
    const own =
      ws && human
        ? await branchChanges(ws, 'human', human.heads)
        : ws && task
          ? await branchChanges(ws, 'task', task.heads)
          : null;
    if (typeof own === 'string') return fail(own);
    if (task?.diagnosis && ws && own) {
      // a diagnosis brings its new tests and nothing else (06 §5.7 no_code_fix)
      const code = diagnosisChanges(own, task.repro_tests);
      if (code.length) return fail(`task.diagnosis_changed:${code.join(', ')}`);
      return replayDiagnosis(o, step, ws, task.repro_tests, signal);
    }
    // a round that keeps an earlier round's AI step (skipped_inherited) brings that task's delivery
    const delivery: Delivered | undefined = human ?? task;
    const changes = own;
    if (!ws || !delivery || !changes)
      return fail(`${WORKSPACE_LOST}: no delivery here`, {}, [], true);
    const spec = new Map<string, RepoSpec>(ws.repos.map((r) => [r.name, r]));
    // the checks the template picked; a plan that names none runs all of them
    const picked = (step.config as { checks?: VerifyCheck[] }).checks;
    const wants = (c: VerifyCheck) => !picked || picked.includes(c);
    const pageRepro = wants('replay') ? task?.browser_repro : undefined;
    const target = pageRepro ? spec.get(pageRepro.repo) : undefined;
    const envUrl = (step.config as { env_url?: string }).env_url;
    /** why the page repro says nothing about the fix, once that is known (06 §16.21 第 9 条) */
    let unproven: PageUnproven | null = null;
    let login: SignInAccount | undefined;
    if (pageRepro) {
      if (
        target?.verify_strategy !== 'browser_dist_replace' ||
        !target.dist_dir ||
        !target.asset_url_patterns?.length
      )
        unproven = 'assets';
      else if (!envUrl) unproven = 'env';
      else if (pageRepro.account) {
        // the account the repro signs in as: its secret is fetched for the runs
        const account = (
          (step.config as { env_accounts?: BotEnvAccount[] }).env_accounts ?? []
        ).find((a) => a.role === pageRepro.account);
        const secret = account
          ? await o.envSecret?.(step, account.credential_ref).catch(() => '')
          : '';
        if (account && secret)
          login = {
            credentialType: account.credential_type,
            ...(account.account_name ? { accountName: account.account_name } : {}),
            secret,
          };
        else unproven = 'account';
      }
    }
    // the repro that can be tried: its repo is built before and after the fix, and the page opened
    const browser = unproven ? undefined : pageRepro;

    const frozen = human ? [] : ((step.config as { ratchet?: RatchetTest[] }).ratchet ?? []);
    const weakened = human ? [] : await weakenedTests(ws, changes, frozen);
    if (weakened.length)
      return fail(weakenedError(weakened), { weakened_tests: weakened.slice(0, 50) }, [
        textSection(
          { kind: 'test-guard', ok: false },
          weakened
            .map(
              (w) =>
                `error: ${w.file} · ${w.by === 'deleted' ? 'deleted' : `${w.by} ${w.from} -> ${w.to}`}`,
            )
            .join('\n'),
        ),
      ]);

    const repro = new Map<string, string[]>();
    for (const p of (delivery as { repro_tests?: string[] }).repro_tests ?? []) {
      const [repo, ...rest] = p.split('/');
      repro.set(repo!, [...(repro.get(repo!) ?? []), rest.join('/')]);
    }
    const missing = [...repro.keys()].filter((r) => !spec.get(r)?.test_command);
    if (missing.length) return fail(`no test command for ${missing.join(', ')}`);

    // the acceptance check written blind for the ticket (06 §16.12 第 2 步): laid over the base, the
    // fix and the fix taken back out
    const acceptance = (step.config as { acceptance?: AcceptanceHandover }).acceptance;
    let accept = new Map<string, string[]>();
    let acceptWrong: string[] = [];
    if (acceptance) {
      try {
        ({ files: accept, wrong: acceptWrong } = await acceptanceFiles(
          o,
          step,
          ws,
          acceptance,
          changes,
          signal,
        ));
      } catch (e) {
        return fail(
          `the acceptance check could not be fetched: ${(e as Error).message}`,
          {},
          [],
          true,
        );
      }
      for (const r of accept.keys())
        if (!spec.get(r)?.test_command) return fail(`no test command for ${r}`);
    }

    // fingerprints of what decides the verdict, taken from the fix commit
    const digests: Record<string, string> = {};
    for (const c of changes) {
      const dir = path.join(ws.workDir, c.repo);
      const tracked = (await git(dir, ['ls-tree', '-r', '--name-only', c.head_sha])).split('\n');
      const files = [...(repro.get(c.repo) ?? []), ...tracked.filter(isTestConfig)];
      for (const f of files) {
        const blob = await git(dir, ['show', `${c.head_sha}:${f}`]).catch(() => null);
        if (blob !== null)
          digests[`${c.repo}/${f}`] = crypto.createHash('sha256').update(blob).digest('hex');
      }
    }

    const run = (tag: string, repo: string, cmd: string) =>
      `(cd "$${WORK.env}"/${sh(repo)} && ${cmd} >"\${TMPDIR:-/tmp}/${tag}.log" 2>&1); echo "RESULT ${tag} $?"; ` +
      `grep -q AssertionError "\${TMPDIR:-/tmp}/${tag}.log" && echo "ASSERT ${tag}"; ` +
      `tail -c ${TAIL} "\${TMPDIR:-/tmp}/${tag}.log" | sed 's/^/LOG ${tag} /'; ` +
      `tail -c ${SECTION_BYTES} "\${TMPDIR:-/tmp}/${tag}.log" >"$${OUT.env}/logs/${tag}.log"`;
    const acceptRun = (when: string, repo: string) =>
      `${run(`${when}-accept-${repo}`, repo, `${spec.get(repo)!.test_command} ${accept.get(repo)!.map(sh).join(' ')}`)}; ` +
      `grep -qF -- ${sh(acceptance!.expected)} "\${TMPDIR:-/tmp}/${when}-accept-${repo}.log" && echo "EXPECT ${when}-accept-${repo}"`;
    /** the acceptance check's files, from its own commit, over what is checked out */
    const layAccept = (repo: string) =>
      `git checkout -q ${acceptance!.heads[repo]} -- ${accept.get(repo)!.map(sh).join(' ')}`;
    // a browser repro needs the repo's build output at base and at the fix, copied out
    const outDir = path.join(ws.dir, 'replay', `${step.node_key}-${step.attempt_no}`);
    remove(outDir);
    fs.mkdirSync(path.join(outDir, 'logs'), { recursive: true });
    const build = (when: string) =>
      browser
        ? [
            run(`${when}-build-${browser.repo}`, browser.repo, target!.build_command),
            `cp -R "$${WORK.env}"/${sh(browser.repo)}/${sh(target!.dist_dir!)} "$${OUT.env}/${when}-dist"`,
          ]
        : [];
    const reproRuns = (when: string) =>
      [...repro].map(([repo, files]) =>
        run(
          `${when}-repro-${repo}`,
          repo,
          `${spec.get(repo)!.test_command} ${files.map(sh).join(' ')}`,
        ),
      );
    /** what the acceptance check is about but the fix left as it was, e.g. the app of a fixed library */
    const untouched = [...accept.keys()].filter((x) => !changes.some((c) => c.repo === x));
    // the fix's own code in each repo a repro is in, or in all of them for the acceptance check, which
    // may see the fix from another repo: what is not a test, a test config or a repro test
    const reversible = changes.flatMap((c) => {
      const own = [...(repro.get(c.repo) ?? []), ...(accept.get(c.repo) ?? [])];
      const files =
        own.length || accept.size
          ? c.files
              .map((f) => f.slice(2))
              .filter((f) => !isTest(f) && !isTestConfig(f) && !own.includes(f))
          : [];
      return files.length ? [[c, files] as const] : [];
    });
    const typechecks = (r: RepoSpec) => wants('typecheck') && !!r.typecheck_command;
    const tests = (r: RepoSpec) => wants('unit') && !!r.test_command;
    const builds = (r: RepoSpec) => wants('build') && !!r.build_command;
    const script = [
      `git config --global --add safe.directory '*'`,
      // base: the code before the fix, with only the bot's repro tests taken from the fix
      ...changes.map(
        (c) =>
          `cd "$${WORK.env}"/${sh(c.repo)} && git checkout -q --detach ${c.base_sha} && ${
            repro.has(c.repo)
              ? `git checkout -q ${c.head_sha} -- ${repro.get(c.repo)!.map(sh).join(' ')}`
              : 'true'
          }`,
      ),
      ...reproRuns('base'),
      ...[...accept.keys()].map(
        (repo) =>
          `cd "$${WORK.env}"/${sh(repo)} && ${layAccept(repo)} && ${acceptRun('base', repo)}`,
      ),
      // the base build is of the base code alone, without the repro tests
      ...(browser
        ? [
            ...changes.map(
              (c) => `cd "$${WORK.env}"/${sh(c.repo)} && git reset -q --hard && git clean -fdq`,
            ),
            ...build('base'),
          ]
        : []),
      // head: the fix
      ...changes.map((c) => `cd "$${WORK.env}"/${sh(c.repo)} && git checkout -q -f ${c.head_sha}`),
      ...reproRuns('head'),
      ...build('head'),
      ...changes.flatMap((c) => {
        const r = spec.get(c.repo)!;
        return [
          ...(typechecks(r) ? [run(`head-typecheck-${c.repo}`, c.repo, r.typecheck_command!)] : []),
          ...(tests(r) ? [run(`head-tests-${c.repo}`, c.repo, r.test_command!)] : []),
          // the repo of a browser repro is built already
          ...(builds(r) && c.repo !== browser?.repo
            ? [run(`head-build-${c.repo}`, c.repo, r.build_command)]
            : []),
        ];
      }),
      // the acceptance check on the fix, after its own tests ran without it
      ...[...accept.keys()].map(
        (repo) =>
          `cd "$${WORK.env}"/${sh(repo)} && ${layAccept(repo)} && ${acceptRun('head', repo)}`,
      ),
      // reverse (06 §16.12 第 5 步): the fix's code taken back out, its tests kept, the repro must fail
      // again, and so must the acceptance check once every repo is without the fix; a fix that only
      // touched tests has nothing to take out
      'taken_out=1',
      ...reversible.map(
        ([c, files]) =>
          `cd "$${WORK.env}"/${sh(c.repo)} && git checkout -q -f ${c.head_sha} && ` +
          `if git diff --binary ${c.base_sha} ${c.head_sha} -- ${files.map(sh).join(' ')} | git apply -R; then ` +
          (repro.has(c.repo)
            ? run(
                `reverse-repro-${c.repo}`,
                c.repo,
                `${spec.get(c.repo)!.test_command} ${repro.get(c.repo)!.map(sh).join(' ')}`,
              )
            : 'true') +
          '; else taken_out=; fi',
      ),
      ...(reversible.length
        ? [...accept.keys()].map(
            (repo) =>
              `if [ -n "$taken_out" ]; then cd "$${WORK.env}"/${sh(repo)} && ${layAccept(repo)} && ${acceptRun('reverse', repo)}; fi`,
          )
        : []),
      ...untouched.map(
        (repo) => `cd "$${WORK.env}"/${sh(repo)} && git reset -q --hard && git clean -fdq`,
      ),
      // leave the work tree on the branch again, without what a build wrote
      ...changes.map(
        (c) =>
          `cd "$${WORK.env}"/${sh(c.repo)} && git checkout -q -f ${sh(ws.state.branch)} && git clean -fdq`,
      ),
    ].join('\n');
    // tests and builds at base and at the fix: one run, under a build slot (06 §5.3a)
    const r = await o.slots.hold('build', signal, () =>
      o.sandbox.run({
        image: 'code',
        network: 'none',
        mounts: [...ws.state.mounts, { host: outDir, container: OUT.container, env: OUT.env }],
        script,
        signal,
        labels: o.labels,
      }),
    );

    const results: Record<string, number> = {};
    const asserted: string[] = [];
    /** the acceptance runs whose log says what the check said it would */
    const expected: string[] = [];
    const logs: Record<string, string> = {};
    for (const l of r.output.split('\n')) {
      const m = /^RESULT (\S+) (\d+)$/.exec(l);
      if (m) results[m[1]!] = Number(m[2]);
      const a = /^ASSERT (\S+)$/.exec(l);
      if (a) asserted.push(a[1]!);
      const x = /^EXPECT (\S+)$/.exec(l);
      if (x) expected.push(x[1]!);
      const g = /^LOG (\S+) (.*)$/.exec(l);
      if (g) logs[g[1]!] = `${logs[g[1]!] ?? ''}${g[2]}\n`;
    }
    const fails = (k: string) => k in results && results[k] !== 0;
    const passes = (k: string) => results[k] === 0;
    const repos = [...repro.keys()];

    // the browser runs, once per build, in the sandbox with no network (06 §5.2)
    let runs: { base: BrowserRunResult; head: BrowserRunResult } | null = null;
    /** the fix builds: what the page repro says is then its own, else the build is what does not hold */
    const built = !!browser && passes(`head-build-${browser.repo}`);
    if (built && !passes(`base-build-${browser.repo}`)) unproven = 'base_build';
    // built, but the output is not where the repository says it is
    else if (built && ['base', 'head'].some((w) => !fs.existsSync(path.join(outDir, `${w}-dist`))))
      unproven = 'assets';
    else if (built) {
      digests[`browser_repro:${browser.repo}`] = crypto
        .createHash('sha256')
        .update(JSON.stringify(browser))
        .digest('hex');
      const sandbox = agentSandbox(o.sandbox, {
        image: 'browser',
        network: 'none',
        mounts: [],
        workdir: '/tmp',
        labels: o.labels,
        signal,
        limits: { memory: '2g', timeoutMs: 5 * 60_000 },
      });
      // each browser run under a browser slot, its video encoded under a transcode slot
      const runOn = (when: 'base' | 'head') =>
        o.slots.hold('browser', signal, () =>
          runBrowserRepro({
            sandbox,
            repro: browser,
            distDir: path.join(outDir, `${when}-dist`),
            envUrl: envUrl!,
            assetUrlPatterns: target!.asset_url_patterns!,
            outDir: path.join(outDir, 'shots'),
            prefix: when,
            signal,
            mockRules: browser.mock_rules ?? [],
            ...(login ? { login } : {}),
            ...(o.encode ? { record: o.encode } : {}),
            // the bug shows before the fix and is gone after it; a trace is kept when not
            expectPass: when === 'head',
          }),
        );
      runs = { base: await runOn('base'), head: await runOn('head') };
      const upload = (side: 'base' | 'head', name: string, type: string, file?: string) =>
        file
          ? o
              .uploadEvidence?.(step, evidenceName(side, name), type, fs.readFileSync(file))
              .catch(() => {})
          : undefined;
      for (const side of ['base', 'head'] as const) {
        const run = runs[side];
        for (const shot of run.screenshots)
          await upload(side, shot.name, EVIDENCE_TYPES.screenshot, shot.file);
        await upload(side, RECORDING_NAMES.video, EVIDENCE_TYPES.video, run.video?.file);
        await upload(side, RECORDING_NAMES.replay, EVIDENCE_TYPES.replay, run.replay?.file);
        await upload(side, RECORDING_NAMES.trace, EVIDENCE_TYPES.trace, run.trace?.file);
      }
    }
    const outcome: BrowserOutcome | null = runs && browserOutcome(runs.base, runs.head);
    if (outcome?.kind === 'unproven') unproven = outcome.code;

    // last, and only when the rest could be run: the work tree is on the branch again
    const ratchet =
      frozen.length && r.exitCode === 0
        ? await runRatchet({
            ws,
            tests: frozen,
            sandbox: o.sandbox,
            outDir,
            labels: o.labels,
            signal,
            auth: (repo) => o.gitAuth(step, repo),
          })
        : null;

    // what was not run, not picked or without a command, is not claimed
    const general = (kind: 'build' | 'typecheck' | 'tests', runs: (r: RepoSpec) => boolean) => {
      const on = changes.filter((c) => runs(spec.get(c.repo)!));
      return on.length ? { [kind]: on.every((c) => passes(`head-${kind}-${c.repo}`)) } : {};
    };
    const verdict: Record<string, boolean> = {
      ...(repos.length
        ? {
            repro_fails_before: repos.every((x) => fails(`base-repro-${x}`)),
            repro_passes_after: repos.every((x) => passes(`head-repro-${x}`)),
          }
        : {}),
      ...(reversible.some(([c]) => repro.has(c.repo))
        ? {
            repro_fails_reversed: reversible
              .filter(([c]) => repro.has(c.repo))
              .every(([c]) => fails(`reverse-repro-${c.repo}`)),
          }
        : {}),
      // before: it fails on an assertion, saying what it said it would; after: it passes, and fails
      // again without the fix, in every repo it checks, those the fix did not change included
      ...(acceptance && !acceptWrong.length
        ? {
            acceptance_fails_before: [...accept.keys()].every((x) =>
              [asserted, expected].every((l) => l.includes(`base-accept-${x}`)),
            ),
            acceptance_passes_after: [...accept.keys()].every((x) => passes(`head-accept-${x}`)),
            ...(reversible.length
              ? {
                  acceptance_fails_reversed: [...accept.keys()].every((x) =>
                    fails(`reverse-accept-${x}`),
                  ),
                }
              : {}),
          }
        : {}),
      ...(outcome && outcome.kind !== 'unproven'
        ? {
            browser_fails_before: true,
            browser_passes_after: outcome.kind === 'proved',
            replacement_invariants: true,
          }
        : {}),
      ...general('build', builds),
      // built for the page even when the template picked no build: it does not hold all the same
      ...(browser && !built ? { build: false } : {}),
      ...general('typecheck', typechecks),
      ...general('tests', tests),
      ...(ratchet && ratchet.ok !== null ? { ratchet: ratchet.ok } : {}),
    };
    // an acceptance check that does not fail before says nothing about the fix either
    const doubts =
      verdict.acceptance_fails_before === false
        ? [...CHECK_DOUBTS, 'acceptance_passes_after']
        : CHECK_DOUBTS;
    const ok =
      r.exitCode !== null && Object.entries(verdict).every(([k, v]) => v || doubts.includes(k));
    let notHeld: FailedCheck[] = [];
    const output: Record<string, unknown> = {
      network: 'none',
      verdict,
      results,
      ...(pageRepro && (runs || unproven)
        ? {
            browser: {
              repo: pageRepro.repo,
              env_url: envUrl ?? '',
              ...(unproven ? { unproven } : {}),
              ...(runs ? { base: summary(runs.base), head: summary(runs.head) } : {}),
            },
          }
        : {}),
      // a repro that fails before the fix only because it does not compile proves little
      repro_failed_on_assertion: repos.filter((x) => asserted.includes(`base-repro-${x}`)),
      ...(acceptance
        ? {
            acceptance_id: acceptance.id,
            ...(acceptWrong.length ? { acceptance_wrong: acceptWrong.slice(0, 50) } : {}),
          }
        : {}),
      digests,
      ms: r.ms,
    };
    /** the build before the fix, only there for the page: broken on its own, it is not the fix's doing */
    const aside = (tag: string) => built && tag === `base-build-${browser.repo}`;
    const pages = runs
      ? (['base', 'head'] as const).map((side) =>
          browserSection(side, runs[side], browser!.steps, !unproven),
        )
      : [];
    const log = [
      ...Object.entries(results).map(([tag, code]) => {
        const [, kind, repo] = TAG.exec(tag)!;
        const file = path.join(outDir, 'logs', `${tag}.log`);
        const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : (logs[tag] ?? '');
        return textSection(
          {
            kind: kind!,
            repo,
            exit_code: code,
            ...(aside(tag) ? {} : { ok: mustFail(tag) ? code !== 0 : code === 0 }),
          },
          text,
        );
      }),
      ...(acceptWrong.length
        ? [textSection({ kind: 'accept-guard', ok: false }, acceptWrong.join('\n'))]
        : []),
      ...(ratchet?.log ?? []),
      ...pages,
      // what stopped the run itself: a time limit, a git error
      ...(r.ok
        ? []
        : [
            textSection(
              { kind: 'container', ok: false, ...(r.exitCode ? { exit_code: r.exitCode } : {}) },
              `${r.timedOut ? `timed out after ${Math.round(r.ms / 1000)} s\n` : ''}${r.output
                .split('\n')
                .filter((l) => !/^(RESULT|ASSERT|LOG) /.test(l))
                .join('\n')
                .slice(-SECTION_BYTES)}`,
            ),
          ]),
    ];
    /** for the AI: where the page stopped with the fix, what was expected, what was there */
    const pageLog = () =>
      pages[1]!.lines
        .slice(runs!.head.failed_step ?? 0)
        .map((l) => l.text)
        .join('\n')
        .slice(0, TAIL);
    if (!ok) {
      const bad = [
        ...Object.keys(results).filter(
          (k) =>
            (mustFail(k) ? !fails(k) : !passes(k)) &&
            !aside(k) &&
            !doubts.includes(CHECK_OF[TAG.exec(k)?.[1] ?? '']!),
        ),
        ...Object.entries(verdict)
          .filter(([k, v]) => !v && k.startsWith('browser_'))
          .map(([k]) => k),
        ...(ratchet?.failed ?? []).map((x) => `head-ratchet-${x}`),
      ];
      const error = `replay failed: ${bad.join(', ') || 'container error'}`;
      // a gate set to only remind (06 §5.7), or nothing but the page left to hold and no more rounds
      // for it (06 §16.21 第 11 条), with a test that shows the fix: the reviewer gets the change with
      // what did not hold, as long as every check ran to its end and says something about the change
      const shown =
        (verdict.repro_fails_before && verdict.repro_passes_after) ||
        (verdict.acceptance_fails_before && verdict.acceptance_passes_after);
      const soft =
        step.config.gate === 'soft' ||
        (step.config.page_soft === true && shown && bad.every((k) => k === 'browser_passes_after'));
      if (!soft || !r.ok || ratchet?.broken || !deliveryRejected(error))
        return fail(
          error,
          {
            ...output,
            logs: Object.fromEntries(
              bad.map((k) => [
                k,
                k === 'browser_passes_after' ? pageLog() : (logs[k]?.slice(-TAIL) ?? ''),
              ]),
            ),
          },
          log,
          // the run broke before the checks could tell; one that ran out of time may be the fix's doing
          !bad.length && !r.timedOut && !ratchet?.broken,
        );
      notHeld = failedChecks(bad, log, browser?.repo ?? null);
    }

    // a person's or a task's commits are on the platform already: the check only reads them
    const pushed = changes.map((c) => ({
      repo: c.repo,
      branch: ws.state.branch,
      head_sha: c.head_sha,
    }));
    // what the reviewer reads (06 §6.2): the change against the base, and against the last delivery
    const prev = (step.config as { prev_heads?: Record<string, string> }).prev_heads ?? {};
    for (const [i, c] of changes.entries()) {
      const dir = path.join(ws.workDir, c.repo);
      for (const [vs, from] of [
        ['base', c.base_sha],
        ['prev', prev[c.repo]],
      ] as const) {
        if (!from) continue;
        try {
          const snap = await diffSnapshot(dir, { repo: c.repo, vs, from, to: c.head_sha });
          const data = Buffer.from(JSON.stringify(snap));
          const send = () =>
            o.uploadEvidence?.(step, diffName(vs, i), EVIDENCE_TYPES.diff, data) ??
            Promise.resolve();
          // the server keeps one file per name, so sending again is safe
          await send().catch(send);
        } catch {
          // the page says this change is not loaded; the delivery itself stands
        }
      }
    }
    const read = {
      delivery: {
        root_cause: delivery.root_cause,
        summary: delivery.summary,
        verification: delivery.verification,
        ...(task ? { repro_tests: task.repro_tests } : {}),
      },
      changes,
      touched_tests: touchedTests(changes, task?.repro_tests ?? []),
    };
    return {
      outcome: 'done',
      output: {
        ...output,
        ...read,
        pushed,
        ...(notHeld.length ? { failed_checks: notHeld } : {}),
      },
      log,
    };
  };
}

/**
 * The Bot concluded that no code has to change: the tests it wrote for the expected behavior must pass
 * on the code as it is. One that fails shows the bug is there, so the conclusion does not hold. Nothing
 * is pushed. The tests themselves go into the log, for whoever decides on the conclusion.
 */
async function replayDiagnosis(
  o: ReplayOptions,
  step: StepAssignment,
  ws: Workspace,
  tests: string[],
  signal: AbortSignal,
): Promise<StepResult> {
  if (!tests.length)
    return { outcome: 'done', output: { network: 'none', diagnosis: true, verdict: {} } };
  const spec = new Map<string, RepoSpec>(ws.repos.map((r) => [r.name, r]));
  const byRepo = new Map<string, string[]>();
  const digests: Record<string, string> = {};
  const log: StepLogSection[] = [];
  for (const p of tests) {
    const [repo, ...rest] = p.split('/');
    byRepo.set(repo!, [...(byRepo.get(repo!) ?? []), rest.join('/')]);
    // from git, not the disk: the sandbox may have left a link there
    const text = await git(path.join(ws.workDir, repo!), ['show', `HEAD:${rest.join('/')}`]).catch(
      () => '',
    );
    digests[p] = crypto.createHash('sha256').update(text).digest('hex');
    log.push(textSection({ kind: 'diagnosis-file', repo: p }, text.slice(0, SECTION_BYTES)));
  }
  const missing = [...byRepo.keys()].filter((r) => !spec.get(r)?.test_command);
  if (missing.length)
    return { outcome: 'failed', output: {}, error: `no test command for ${missing.join(', ')}` };
  const outDir = path.join(ws.dir, 'replay', `${step.node_key}-${step.attempt_no}`);
  remove(outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const repos = [...byRepo];
  const r = await o.sandbox.run({
    image: 'code',
    network: 'none',
    mounts: [...ws.state.mounts, { host: outDir, container: OUT.container, env: OUT.env }],
    script: repos
      .map(
        ([repo, files], i) =>
          `(cd "$${WORK.env}"/${sh(repo)} && ${spec.get(repo)!.test_command} ${files.map(sh).join(' ')} ` +
          `>"\${TMPDIR:-/tmp}/d${i}.log" 2>&1); echo "RESULT ${i} $?"; ` +
          `tail -c ${SECTION_BYTES} "\${TMPDIR:-/tmp}/d${i}.log" >"$${OUT.env}/${i}.log"`,
      )
      .join('\n'),
    signal,
    labels: o.labels,
  });
  const codes = new Map(
    [...r.output.matchAll(/^RESULT (\d+) (\d+)$/gm)].map((m) => [Number(m[1]), Number(m[2])]),
  );
  for (const [i, [repo]] of repos.entries()) {
    const code = codes.get(i);
    if (code === undefined) continue;
    const file = path.join(outDir, `${i}.log`);
    log.push(
      textSection(
        { kind: 'diagnosis-tests', repo, exit_code: code, ok: code === 0 },
        fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '',
      ),
    );
  }
  const output = {
    network: 'none',
    diagnosis: true,
    verdict: { diagnosis_tests: repos.every((_, i) => codes.get(i) === 0) },
    digests,
    ms: r.ms,
  };
  const bad = repos.filter((_, i) => (codes.get(i) ?? 0) !== 0).map(([repo]) => repo);
  if (bad.length)
    return {
      outcome: 'failed',
      output,
      error: `diagnosis contradicted: ${bad.join(', ')}`,
      log,
    };
  if (!r.ok || codes.size < repos.length)
    return {
      outcome: 'failed',
      output,
      error: 'replay failed: container error',
      log: [
        ...log,
        textSection(
          { kind: 'container', ok: false },
          `${r.timedOut ? `timed out after ${Math.round(r.ms / 1000)} s\n` : ''}${r.output.slice(-SECTION_BYTES)}`,
        ),
      ],
      // one that ran out of time may be the tests' doing
      ...(r.timedOut ? {} : { retryable: true }),
    };
  return { outcome: 'done', output, log };
}

/** What the node output keeps of a browser run: verdict facts, evidence files, redacted errors. */
function summary(r: BrowserRunResult) {
  return {
    passed: r.passed,
    failed_step: r.failed_step,
    failed_on_assert: r.failed_on_assert,
    steps: r.steps,
    invariants: r.invariants,
    screenshots: r.screenshots,
    ...(r.replay
      ? {
          recording: {
            duration_ms: r.replay.duration_ms,
            video: !!r.video,
            ...(r.no_video ? { no_video: r.no_video } : {}),
            trace: !!r.trace,
          },
        }
      : {}),
    console_errors: r.console_errors.slice(0, 20),
    network_errors: r.network_errors.slice(0, 20),
    stale: r.stale.slice(0, 20),
    denied: r.denied.slice(0, 20),
    ...(r.error ? { error: r.error } : {}),
    ms: r.ms,
  };
}
