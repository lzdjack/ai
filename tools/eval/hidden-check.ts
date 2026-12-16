// The bank's hidden test on a pushed fix branch (docs/06 §8.1): the bot never sees it, it must fail on
// main and pass on the branch. Run in an offline sandbox: it runs code the AI wrote.
import fs from 'node:fs';
import path from 'node:path';
import {
  WORK,
  installRoundDeps,
  sh,
  workspaceCaches,
  type Sandbox,
} from '@cloudcraft/bot-executor';
import type { Config } from '@cloudcraft/config';
import { BUGS_DIR, DEMO_REPOS, git, type Bug } from '../fixtures/lib.ts';

export interface HiddenSetup {
  c: Config;
  /** the workspace whose dependency caches the check reuses */
  ws: string;
  simBase: string;
  /** the namespace the repos are in on the simulated GitLab */
  namespace: string;
  gitToken: string;
  sandbox: Sandbox;
  /** a scratch directory of this run (the check clones into it and removes it) */
  scratch: string;
}

export type HiddenResult =
  | { ok: true; base: number; head: number }
  | { ok: false; reason: string; base?: number; head?: number };

export async function hiddenCheck(
  s: HiddenSetup,
  bug: Bug,
  pushed: { repo: string; branch: string }[],
): Promise<HiddenResult> {
  const dir = path.join(s.scratch, `check-${bug.id}`);
  const workDir = path.join(dir, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  try {
    for (const repo of DEMO_REPOS) {
      await git(workDir, ['clone', '-q', `${s.simBase}/${s.namespace}/${repo}.git`, repo], {
        token: s.gitToken,
      });
      const p = pushed.find((x) => x.repo === repo);
      if (p) {
        await git(path.join(workDir, repo), ['fetch', '-q', 'origin', p.branch], {
          token: s.gitToken,
        });
        await git(path.join(workDir, repo), ['checkout', '-q', 'FETCH_HEAD']);
      }
    }
    const deps = await installRoundDeps({
      sandbox: s.sandbox,
      workDir,
      repos: DEMO_REPOS,
      cacheRoot: workspaceCaches(s.c.CC_DATA_DIR, s.ws).deps,
      roundDir: dir,
    });
    if (!deps.ok) return { ok: false, reason: `复核装依赖失败：${deps.label}` };
    const hidden = path.join('src', '__hidden__', `${bug.id}.test.ts`);
    fs.mkdirSync(path.join(workDir, bug.runIn, 'src', '__hidden__'), { recursive: true });
    fs.copyFileSync(path.join(BUGS_DIR, bug.verify.unit), path.join(workDir, bug.runIn, hidden));
    const test = (tag: string) =>
      `(cd "$${WORK.env}"/${sh(bug.runIn)} && pnpm exec vitest run ${hidden} >/dev/null 2>&1); echo "RESULT ${tag} $?"`;
    const check = await s.sandbox.run({
      image: 'code',
      network: 'none',
      mounts: deps.mounts,
      script: [
        `git config --global --add safe.directory '*'`,
        test('head'),
        ...pushed.map((p) => `cd "$${WORK.env}"/${sh(p.repo)} && git checkout -q origin/main`),
        test('base'),
      ].join('\n'),
    });
    const res = Object.fromEntries(
      [...check.output.matchAll(/^RESULT (\S+) (\d+)$/gm)].map((m) => [m[1], Number(m[2])]),
    );
    const base = res.base;
    const head = res.head;
    if (base !== undefined && base !== 0 && head === 0) return { ok: true, base, head };
    return {
      ok: false,
      base,
      head,
      reason: `隐藏测试复核：修前${base ? '失败' : '未失败'}，修后${head === 0 ? '通过' : '未通过'}`,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
