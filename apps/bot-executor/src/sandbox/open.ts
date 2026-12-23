// The executor's sandbox from its config (docs/06 §5.3): hardened Docker containers by default, or
// host processes (「个人本机 Runner」) in the system's own sandbox (sandbox-exec on macOS, an
// AppContainer on Windows). Chosen once, when the executor
// starts, and handed to every step; drills that run steps themselves open it the same way.
import fs from 'node:fs';
import path from 'node:path';
import { dockerSandbox } from './docker.ts';
import { missingTools, processSandbox } from './process.ts';
import { REMOVE, sh, type Sandbox } from './sandbox.ts';

export interface IsolationConfig {
  isolation: 'docker' | 'process';
  /** process mode: wrap every run in the system's own sandbox (macOS, Windows) */
  osSandbox: boolean;
  /** process mode with sandbox-exec: what no run may read besides the user's keys and logins */
  denyRead: string[];
  /**
   * process mode with sandbox-exec: directories of every workspace and executor on this machine, read
   * by a run only where they are its own (06 §5.3a)
   */
  shared: string[];
  /** process mode: a browser on this machine that browser steps launch (Chrome, Edge; M3j) */
  browserExecutable?: string;
}

/** Commands steps call that the code image would bring; the engine's own is the engine's to need. */
const HOST_TOOLS = ['node', 'git', 'pnpm', 'rg'];

export async function openSandbox(
  c: IsolationConfig,
  at: {
    /** the executors' working directories; process runs keep their records below it */
    sandboxesDir: string;
    /** infra/sandbox: the code image's Dockerfile */
    contextDir: string;
  },
): Promise<Sandbox> {
  if (c.isolation === 'docker') return dockerSandbox(at.contextDir);
  const missing = missingTools(HOST_TOOLS);
  if (missing.length)
    throw new Error(`process isolation needs these commands on PATH: ${missing.join(', ')}`);
  const make = (osSandbox: boolean) =>
    processSandbox({
      // shared by the executors of this machine: each run's record carries its executor's labels
      root: path.join(at.sandboxesDir, 'proc'),
      osSandbox,
      denyRead: c.denyRead,
      shared: c.shared,
      ...(c.browserExecutable ? { browserExecutable: c.browserExecutable } : {}),
    });
  const sandbox = make(c.osSandbox);
  if (process.platform !== 'win32' || !c.osSandbox) return sandbox;
  const why = await containerProblem(sandbox, path.join(at.sandboxesDir, 'proc'));
  return why === null ? sandbox : { ...make(false), weaker: why };
}

/**
 * Whether runs start and stay in an AppContainer on this computer: company policy, the Secondary Logon
 * service switched off or a sh that emulates Unix can each prevent it. Null when all is well.
 */
async function containerProblem(sandbox: Sandbox, root: string): Promise<string | null> {
  const outside = path.join(root, `outside-${process.pid}.txt`);
  fs.writeFileSync(outside, 'outside');
  try {
    const r = await sandbox.run({
      image: 'code',
      network: 'none',
      mounts: [],
      script: [
        'set -e',
        `if cat ${sh(outside.replaceAll('\\', '/'))} >/dev/null 2>&1; then echo 'it reads files it was not given'; exit 1; fi`,
        'echo x > "$TMPDIR/x"',
        `node -e "require('node:crypto').randomBytes(8); require('node:fs').readFileSync(process.env.TMPDIR + '/x')" || { echo 'node does not work there'; exit 1; }`,
        "git --version || { echo 'git does not work there'; exit 1; }",
      ].join('\n'),
      limits: { timeoutMs: 60_000 },
    });
    if (r.ok) return null;
    const last = r.output.trim().split('\n').slice(-3).join(' / ');
    return r.timedOut ? 'the check did not finish in a minute' : last || `exit code ${r.exitCode}`;
  } finally {
    fs.rmSync(outside, REMOVE);
  }
}
