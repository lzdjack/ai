// The container sandbox (docs/06 §5.3): every run in its own container — non-root, all capabilities
// dropped, read-only rootfs, resource limits, no network unless the step's phase allows it. On Linux's
// own Docker containers run as the executor's own user, so they can write what the executor made
// (Docker Desktop maps owners itself, Linux does not). Calling docker, the code image and the lock-down
// flags are the Docker base the server's `docker` provider uses too (@cloudcraft/docker-sandbox).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { BROWSER_IMAGE } from '@cloudcraft/browser-sandbox';
import {
  LOCKED_DOWN,
  containerUser,
  ensureSandboxImage,
  nativeLinuxDocker,
} from '@cloudcraft/docker-sandbox';
import { OWNER_LABEL, RUNNER_LABEL, ownerGone, parseOwner } from './orphans.ts';
import {
  DEFAULT_LIMITS,
  WORK,
  mountEnv,
  type RunOptions,
  type RunResult,
  type Sandbox,
  type StartedContainer,
} from './sandbox.ts';

const MAX_OUTPUT = 1024 * 1024;
/**
 * The container ends itself this long after the host should have killed it: when the executor is gone,
 * nobody else would. The host's kill comes first, so what it reports does not change.
 */
const SELF_LIMIT_MARGIN_S = 60;

/** `timeout` in front of a container's command (coreutils, in the sandbox and the browser image). */
const selfLimited = (timeoutMs: number) => [
  'timeout',
  '--kill-after=10',
  String(Math.ceil(timeoutMs / 1000) + SELF_LIMIT_MARGIN_S),
];

function orphansOf(args: string[]): string[] {
  const r = spawnSync(
    'docker',
    [
      ...args,
      '--filter',
      `label=${RUNNER_LABEL}`,
      '--format',
      `{{.ID}}\t{{.Label "${OWNER_LABEL}"}}`,
    ],
    { encoding: 'utf8' },
  );
  return (r.stdout ?? '').split('\n').flatMap((l) => {
    const [id, owner] = l.split('\t');
    return id && ownerGone(parseOwner(owner ?? '')) ? [id] : [];
  });
}

export interface DockerSandbox extends Sandbox {
  /** how long building the code image took when this sandbox was made (0: it was there) */
  readonly builtMs: number;
}

/** @param contextDir infra/sandbox: the code image's Dockerfile */
export async function dockerSandbox(contextDir: string): Promise<DockerSandbox> {
  const code = await ensureSandboxImage(contextDir);
  const user = containerUser(nativeLinuxDocker());
  let browserReady = false;
  const imageOf = (o: RunOptions) => {
    if (o.image === 'code') return code.tag;
    // a public image, pulled when a browser step first needs it; later runs find it locally
    if (!browserReady && spawnSync('docker', ['image', 'inspect', BROWSER_IMAGE]).status !== 0) {
      const r = spawnSync('docker', ['pull', '-q', BROWSER_IMAGE], { encoding: 'utf8' });
      if (r.status !== 0)
        throw new Error(`docker pull ${BROWSER_IMAGE} failed: ${r.stderr.trim()}`);
    }
    browserReady = true;
    return BROWSER_IMAGE;
  };

  const containerArgs = (o: RunOptions, name: string, interactive: boolean): string[] => {
    const limits = { ...DEFAULT_LIMITS, ...o.limits };
    const env: Record<string, string> = {
      CI: 'true',
      NODE_OPTIONS: `--max-old-space-size=${limits.nodeMaxOldSpaceMb}`,
      ...o.env,
      ...mountEnv(o.mounts, (m) => m.container),
    };
    return [
      'run',
      '--rm',
      // timeout does not reap what its command leaves behind, an init does
      '--init',
      ...(interactive ? ['-i'] : []),
      '--name',
      name,
      `--network=${o.network}`,
      `--user=${user}`,
      ...LOCKED_DOWN,
      '--tmpfs=/tmp:rw,exec,size=1g',
      '--tmpfs=/home/node:rw,size=256m',
      `--memory=${limits.memory}`,
      `--memory-swap=${limits.memory}`,
      `--cpus=${limits.cpus}`,
      `--pids-limit=${limits.pids}`,
      ...Object.entries(o.labels ?? {}).map(([k, v]) => `--label=${k}=${v}`),
      ...o.mounts.map((m) => `--volume=${m.host}:${m.container}${m.readonly ? ':ro' : ''}`),
      ...Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]),
      `--workdir=${o.workdir ?? WORK.container}`,
      imageOf(o),
      ...selfLimited(limits.timeoutMs),
      'sh',
      '-c',
      o.script,
    ];
  };

  const launch = (o: RunOptions, interactive: boolean) => {
    const limits = { ...DEFAULT_LIMITS, ...o.limits };
    const name = `cc-sbx-${crypto.randomBytes(6).toString('hex')}`;
    const started = Date.now();
    const child = spawn('docker', containerArgs(o, name, interactive), {
      stdio: [interactive ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT);
    };
    const kill = () => void spawnSync('docker', ['kill', name], { stdio: 'ignore' });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, limits.timeoutMs);
    if (o.signal?.aborted) kill();
    o.signal?.addEventListener('abort', kill, { once: true });
    const done = new Promise<RunResult>((resolve) => {
      child.on('close', (code) => {
        clearTimeout(timer);
        o.signal?.removeEventListener('abort', kill);
        resolve({
          ok: code === 0 && !timedOut,
          exitCode: code,
          timedOut,
          output,
          ms: Date.now() - started,
        });
      });
    });
    return { name, child, collect, done, kill };
  };

  return {
    isolation: 'container',
    cacheTag: code.tag,
    builtMs: code.builtMs,
    at: (_mounts, p) => p,
    run(o) {
      const r = launch(o, false);
      r.child.stdout!.on('data', r.collect);
      r.child.stderr!.on('data', r.collect);
      return r.done;
    },
    start(o) {
      const r = launch(o, true);
      r.child.stderr!.on('data', r.collect);
      return {
        name: r.name,
        child: r.child as StartedContainer['child'],
        done: r.done,
        kill: r.kill,
      };
    },
    killLabeled(label, value) {
      const r = spawnSync('docker', ['ps', '-q', '--filter', `label=${label}=${value}`], {
        encoding: 'utf8',
      });
      const ids = r.stdout.split('\n').filter(Boolean);
      if (ids.length) spawnSync('docker', ['kill', ...ids], { stdio: 'ignore' });
      return ids.length;
    },
    sweepOrphans() {
      const containers = orphansOf(['ps', '--all', '--no-trunc']);
      if (containers.length) spawnSync('docker', ['rm', '-f', ...containers], { stdio: 'ignore' });
      const networks = orphansOf(['network', 'ls', '--no-trunc']);
      if (networks.length) spawnSync('docker', ['network', 'rm', ...networks], { stdio: 'ignore' });
      return containers.length;
    },
  };
}
