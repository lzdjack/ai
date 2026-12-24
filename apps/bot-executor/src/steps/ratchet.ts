// The verifier ratchet (docs/06 §5.7 item 3): the repro tests of rounds that were sent back keep being
// run. The plan names them with the commit they were delivered in and the sha256 the host took when it
// replayed them; the host takes them from git again, checks the fingerprint and mounts them read-only
// over the checkout, so whatever is on the branch now, the frozen text is what runs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import type { RatchetTest, RepoSpec, StepLogSection } from '@cloudcraft/core-protocol';
import { OUT, WORK, sh, type Mount, type Sandbox } from '../sandbox/sandbox.ts';
import { git, type GitOptions } from './git.ts';
import { SECTION_BYTES, textSection } from './step-log.ts';
import type { Workspace } from './workspace.ts';

export interface RatchetResult {
  /** null: there was nothing that could be run */
  ok: boolean | null;
  /** repositories whose frozen tests failed */
  failed: string[];
  /** the run itself broke or ran out of time */
  broken: boolean;
  log: StepLogSection[];
}

export async function runRatchet(o: {
  ws: Workspace;
  tests: RatchetTest[];
  sandbox: Sandbox;
  outDir: string;
  labels?: Record<string, string>;
  signal: AbortSignal;
  auth: (repo: RepoSpec) => Promise<GitOptions>;
}): Promise<RatchetResult> {
  const { ws } = o;
  const spec = new Map(ws.repos.map((r) => [r.name, r]));
  // outside what the runs can write to
  const home = path.join(ws.dir, 'ratchet');
  remove(home);
  const log: StepLogSection[] = [];
  const notRun: string[] = [];
  const failed = new Set<string>();
  let broken = false;
  let ran = 0;
  const rounds = [...new Set(o.tests.map((t) => t.round_no))].sort((a, b) => a - b);
  for (const no of rounds) {
    const mounts: Mount[] = [];
    const byRepo = new Map<string, string[]>();
    for (const t of o.tests.filter((x) => x.round_no === no)) {
      const repo = spec.get(t.repo);
      const name = `${t.repo}/${t.path} (round ${t.round_no})`;
      if (!repo?.test_command) {
        notRun.push(`${name}: no test command`);
        continue;
      }
      const dir = path.join(ws.workDir, t.repo);
      const read = () => git(dir, ['show', `${t.commit}:${t.path}`]).catch(() => null);
      let text = await read();
      if (text === null) {
        // a person replaced the branch: the commit may still be on the platform
        await git(dir, ['fetch', '-q', 'origin', t.commit], {
          ...(await o.auth(repo)),
          signal: o.signal,
        }).catch(() => '');
        text = await read();
      }
      if (text === null) {
        notRun.push(`${name}: its commit is gone`);
        continue;
      }
      if (crypto.createHash('sha256').update(text).digest('hex') !== t.sha256) {
        failed.add(t.repo);
        log.push(
          textSection(
            { kind: 'head-ratchet', repo: t.repo, ok: false },
            `error: ${name} is not what the host replayed`,
          ),
        );
        continue;
      }
      const host = path.join(home, String(no), `${mounts.length}`);
      fs.mkdirSync(path.dirname(host), { recursive: true });
      fs.writeFileSync(host, text, { mode: 0o444 });
      // laid over the checkout for this run only (the sandbox puts back what was there)
      mounts.push({ host, container: `${WORK.container}/${t.repo}/${t.path}`, readonly: true });
      byRepo.set(t.repo, [...(byRepo.get(t.repo) ?? []), t.path]);
    }
    if (!byRepo.size) continue;
    const out = path.join(o.outDir, `ratchet-${no}`);
    fs.mkdirSync(out, { recursive: true });
    const list = [...byRepo];
    const r = await o.sandbox.run({
      image: 'code',
      network: 'none',
      mounts: [
        ...ws.state.mounts,
        { host: out, container: OUT.container, env: OUT.env },
        ...mounts,
      ],
      script: list
        .map(
          ([repo, files], i) =>
            `(cd "$${WORK.env}"/${sh(repo)} && ${spec.get(repo)!.test_command} ${files.map(sh).join(' ')} ` +
            `>"\${TMPDIR:-/tmp}/r${i}.log" 2>&1); echo "RESULT ${i} $?"; ` +
            `tail -c ${SECTION_BYTES} "\${TMPDIR:-/tmp}/r${i}.log" >"$${OUT.env}/${i}.log"`,
        )
        .join('\n'),
      signal: o.signal,
      labels: o.labels,
    });
    const codes = new Map(
      [...r.output.matchAll(/^RESULT (\d+) (\d+)$/gm)].map((m) => [Number(m[1]), Number(m[2])]),
    );
    for (const [i, [repo, files]] of list.entries()) {
      const code = codes.get(i);
      if (code === undefined) {
        broken = true;
        continue;
      }
      ran++;
      if (code !== 0) failed.add(repo);
      const file = path.join(out, `${i}.log`);
      log.push(
        textSection(
          { kind: 'head-ratchet', repo, exit_code: code, ok: code === 0 },
          `round ${no}: ${files.join(', ')}\n${fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''}`,
        ),
      );
    }
    if (broken)
      log.push(
        textSection(
          { kind: 'container', ok: false },
          `${r.timedOut ? `timed out after ${Math.round(r.ms / 1000)} s\n` : ''}${r.output.slice(-SECTION_BYTES)}`,
        ),
      );
  }
  if (notRun.length)
    log.push(textSection({ kind: 'head-ratchet' }, notRun.map((x) => `not run: ${x}`).join('\n')));
  return {
    ok: failed.size || broken ? false : ran ? true : null,
    failed: [...failed],
    broken,
    log,
  };
}
