// Where the executor's steps run (docs/06 §5.3): one interface, chosen once when the executor starts and
// handed to every step. Two implementations: a hardened Docker container per run (docker.ts), or a
// host process with a clean environment and its own HOME, optionally under macOS sandbox-exec
// (process.ts, 「个人本机 Runner」). Steps never ask which one they got.
//
// Paths: a step mounts host directories at fixed container paths (/work, /out, …). Inside a container
// they are those paths; for a host process they are the host directories. So a step never writes a
// container path into a script: a mount names an environment variable (`env`), the run gets it set to
// wherever the mount is as the run sees it, and scripts say "$CC_WORK/…". Text that is not a shell
// script (the AI's system prompt, paths the model hands back) asks the sandbox: `sandbox.at(mounts, p)`.
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { AgentSandbox, SandboxMount } from '@cloudcraft/core-protocol';

/** Defaults follow the compact tier build slot in 06 §5.3a; callers override per executor config. */
export interface SandboxLimits {
  memory: string;
  cpus: number;
  pids: number;
  nodeMaxOldSpaceMb: number;
  timeoutMs: number;
}

export const DEFAULT_LIMITS: SandboxLimits = {
  memory: '3g',
  cpus: 2,
  pids: 1024,
  nodeMaxOldSpaceMb: 2560,
  timeoutMs: 15 * 60_000,
};

/**
 * host directory or file → container path. `env`: the variable that holds where it is as the run
 * sees it. A mount inside another mount (a frozen test file inside /work) lays over what is there for
 * the run only.
 */
export type Mount = SandboxMount;

/** The repositories of a workspace; a run's default working directory. */
export const WORK = { container: '/work', env: 'CC_WORK' } as const;
/** Where a run leaves files for the host. */
export const OUT = { container: '/out', env: 'CC_OUT' } as const;

/**
 * code: node, git, pnpm, ripgrep and the engine (infra/sandbox/Dockerfile);
 * browser: Playwright's browsers (packages/browser-sandbox).
 */
export type SandboxImage = 'code' | 'browser';

export interface RunOptions {
  image: SandboxImage;
  /**
   * 'none' for the execute phase; 'bridge' only for the prepare phase; otherwise a round network
   * from openRoundNetwork (only its relay is reachable).
   */
  network: 'none' | 'bridge' | (string & {});
  mounts: Mount[];
  /** sh -c; paths only through the mounts' variables, temp files under "${TMPDIR:-/tmp}" */
  script: string;
  /** a container path inside one of the mounts; default /work */
  workdir?: string;
  env?: Record<string, string>;
  limits?: Partial<SandboxLimits>;
  /** aborting kills the run (e.g. the runner lost its lease) */
  signal?: AbortSignal;
  /** e.g. which executor started it, so leftovers can be found after a crash */
  labels?: Record<string, string>;
}

export interface RunResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  ms: number;
}

export interface StartedContainer {
  name: string;
  /** stdin/stdout belong to the caller (e.g. a JSONL RPC client); stderr is collected into `done` */
  child: ChildProcessWithoutNullStreams;
  done: Promise<RunResult>;
  kill(): void;
}

export interface RoundNetwork {
  /** pass as RunOptions.network for the run it serves */
  network: string;
  /** base URL of the relay as seen from inside that run */
  relayUrl: string;
  /** 256-bit token the run must send on every request (round_ephemeral_token) */
  token: string;
  close(): void;
}

/**
 * How strongly a run is kept apart from the machine (06 §5.3, recorded as `isolation_tier`):
 * container: Docker, non-root, no capabilities, its own network; process_sandboxed: a host process
 * under the OS sandbox (keys unreadable, writes and network fenced); process: a host process with a
 * clean environment and its own HOME only.
 */
export type IsolationTier = 'container' | 'process_sandboxed' | 'process';

export interface Sandbox {
  readonly isolation: IsolationTier;
  /** part of every dependency cache key: what installed packages were built against */
  readonly cacheTag: string;
  /** where container path `p` of these mounts is, as a run sees it */
  at(mounts: readonly Mount[], p: string): string;
  run(o: RunOptions): Promise<RunResult>;
  /** long-running, stdin attached; used to drive an AI engine or a browser over stdio */
  start(o: RunOptions): StartedContainer;
  /**
   * A network for one run that reaches only a relay, which checks the round token and forwards path
   * prefixes to host ports, e.g. { '/llm': 5001, '/tools': 5002 }.
   */
  openRoundNetwork(o: {
    routes: Record<string, number>;
    /** the round token, when the caller already handed it to the host services; random otherwise */
    token?: string;
    labels?: Record<string, string>;
    /** how long the run it serves may take; the relay ends itself after that too */
    timeoutMs?: number;
  }): Promise<RoundNetwork>;
  /** ends what a run carrying this label left behind (a previous life of this executor). How many. */
  killLabeled(label: string, value: string): number;
  /** ends what executors that are gone left behind (06 §5.3a). How many. */
  sweepOrphans(): number;
}

/** The variables a run gets for its mounts, given where each mount is as the run sees it. */
export function mountEnv(mounts: readonly Mount[], where: (m: Mount) => string) {
  return Object.fromEntries(mounts.flatMap((m) => (m.env ? [[m.env, where(m)]] : [])));
}

/** A container path inside a mount: the mount, and the rest of the path. */
export function mountOf(mounts: readonly Mount[], p: string): [Mount, string] | null {
  let best: Mount | null = null;
  for (const m of mounts)
    if (
      (p === m.container || p.startsWith(`${m.container}/`)) &&
      (!best || m.container.length > best.container.length)
    )
      best = m;
  return best ? [best, p.slice(best.container.length)] : null;
}

/** Single-quotes a value for sh. */
export const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * What an engine or the browser starts (core-protocol AgentSandbox) as runs of this sandbox: the
 * mounts and variables it asks for come on top of `base`.
 */
export function agentSandbox(sandbox: Sandbox, base: Omit<RunOptions, 'script'>): AgentSandbox {
  return {
    start(s) {
      const c = sandbox.start({
        ...base,
        mounts: [...base.mounts, ...(s.mounts ?? [])],
        env: { ...base.env, ...s.env },
        script: s.command,
      });
      return {
        stdin: c.child.stdin,
        stdout: c.child.stdout,
        exited: c.done.then((r) => r.exitCode),
        kill: c.kill,
      };
    },
  };
}
