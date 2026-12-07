// The executor's sandbox from its config (docs/06 §5.3): hardened Docker containers by default, or
// host processes (「个人本机 Runner」) with sandbox-exec on macOS. Chosen once, when the executor
// starts, and handed to every step; drills that run steps themselves open it the same way.
import path from 'node:path';
import { dockerSandbox } from './docker.ts';
import { missingTools, processSandbox } from './process.ts';
import type { Sandbox } from './sandbox.ts';

export interface IsolationConfig {
  isolation: 'docker' | 'process';
  /** process mode on macOS: wrap every run in sandbox-exec */
  seatbelt: boolean;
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

export function openSandbox(
  c: IsolationConfig,
  at: {
    /** the executors' working directories; process runs keep their records below it */
    sandboxesDir: string;
    /** infra/sandbox: the code image's Dockerfile and relay.mjs */
    contextDir: string;
  },
): Sandbox {
  if (c.isolation === 'docker') return dockerSandbox(at.contextDir);
  const missing = missingTools(HOST_TOOLS);
  if (missing.length)
    throw new Error(`process isolation needs these commands on PATH: ${missing.join(', ')}`);
  return processSandbox({
    // shared by the executors of this machine: each run's record carries its executor's labels
    root: path.join(at.sandboxesDir, 'proc'),
    contextDir: at.contextDir,
    seatbelt: c.seatbelt,
    denyRead: c.denyRead,
    shared: c.shared,
    ...(c.browserExecutable ? { browserExecutable: c.browserExecutable } : {}),
  });
}
