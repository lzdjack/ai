// 「交了复现证据才能改代码」 (docs/06 §5.1): the model hands in what shows the bug before it changes any
// code (submit_repro). An engine's own tools can always write to the checkout, so the order is not
// taken from the model: the host looks at git, nothing but the repro tests may differ from the code
// the round started from, and runs the tests, which must fail on it. A browser repro is replayed by
// the machine check after the step (replay.ts), before and after the fix.
import path from 'node:path';
import type { RepoSpec } from '@cloudcraft/core-protocol';
import type { Repro, ToolResult } from '@cloudcraft/mcp-tool-host';
import { WORK, sh, type Sandbox } from '../sandbox/sandbox.ts';
import { git } from './git.ts';
import { baseOf, type Workspace } from './workspace.ts';

/** below the five minutes an engine's HTTP client waits for an answer */
const RUN_MS = 4 * 60_000;
const TAIL = 1500;
const NAMES = 20;

/** What the checkout changes against the code the round started from, committed or not. */
async function changedFiles(ws: Workspace): Promise<string[]> {
  const out: string[] = [];
  for (const r of ws.repos) {
    const dir = path.join(ws.workDir, r.name);
    const listed = await Promise.all([
      git(dir, ['diff', '--name-only', '--no-renames', '-z', await baseOf(ws, r)]),
      git(dir, ['ls-files', '--others', '--exclude-standard', '-z']),
    ]);
    out.push(...listed.flatMap((x) => x.split('\0').filter(Boolean)).map((f) => `${r.name}/${f}`));
  }
  return [...new Set(out)];
}

export async function checkRepro(o: {
  ws: Workspace;
  repro: Repro;
  sandbox: Sandbox;
  labels?: Record<string, string>;
  signal: AbortSignal;
}): Promise<ToolResult> {
  const { ws } = o;
  const tests = o.repro.repro_tests;
  const other = (await changedFiles(ws)).filter((f) => !tests.includes(f));
  if (other.length)
    return {
      ok: false,
      text:
        'The repro comes before the fix, but these files are changed too. Undo them (a file you ' +
        `added: delete it), then call this again: ${other.slice(0, NAMES).join(', ')}${
          other.length > NAMES ? ` and ${other.length - NAMES} more` : ''
        }`,
    };
  const accepted = 'Repro accepted. Now fix the bug.';
  if (!tests.length)
    return {
      ok: true,
      text: `${accepted} The host replays the browser steps without and with your fix afterwards.`,
    };

  const byRepo = new Map<string, string[]>();
  for (const p of tests) {
    const [repo, ...rest] = p.split('/');
    byRepo.set(repo!, [...(byRepo.get(repo!) ?? []), rest.join('/')]);
  }
  const spec = new Map<string, RepoSpec>(ws.repos.map((r) => [r.name, r]));
  const missing = [...byRepo.keys()].filter((r) => !spec.get(r)?.test_command);
  if (missing.length)
    return { ok: false, text: `the host has no test command for ${missing.join(', ')}` };
  const repos = [...byRepo];
  const r = await o.sandbox.run({
    image: 'code',
    network: 'none',
    mounts: ws.state.mounts,
    script: repos
      .map(
        ([repo, files], i) =>
          `(cd "$${WORK.env}"/${sh(repo)} && ${spec.get(repo)!.test_command} ${files.map(sh).join(' ')} ` +
          `>"\${TMPDIR:-/tmp}/r${i}.log" 2>&1); echo "RESULT ${i} $?"; ` +
          `tail -c ${TAIL} "\${TMPDIR:-/tmp}/r${i}.log" | sed 's/^/LOG ${i} /'; echo`,
      )
      .join('\n'),
    signal: o.signal,
    labels: o.labels,
    limits: { timeoutMs: RUN_MS },
  });
  const codes = new Map(
    [...r.output.matchAll(/^RESULT (\d+) (\d+)$/gm)].map((m) => [Number(m[1]), Number(m[2])]),
  );
  const logs = [...r.output.matchAll(/^LOG \d+ (.*)$/gm)].map((m) => m[1]).join('\n');
  if (codes.size < repos.length)
    return {
      ok: false,
      text: r.timedOut
        ? `the repro tests did not finish within ${RUN_MS / 60_000} minutes; make them quicker\n${logs}`
        : `the repro tests could not be run: ${r.output.slice(-TAIL)}`,
    };
  const passing = repos
    .filter((_, i) => codes.get(i) === 0)
    .flatMap(([x, fs]) => fs.map((f) => `${x}/${f}`));
  if (passing.length)
    return {
      ok: false,
      text:
        `These tests pass on the code as it is, so they do not show the bug: ${passing.join(', ')}. ` +
        'Follow the report more closely and assert what it says should happen.',
    };
  return {
    ok: true,
    text: `${accepted} What the tests said on the code as it is (make sure they fail because of the bug, not because they do not load):\n${logs}`,
  };
}
