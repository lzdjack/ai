// The container sandbox (docs/06 §5.3): every run in its own container — non-root, all capabilities
// dropped, read-only rootfs, resource limits, no network unless the step's phase allows it.
// A round that needs the model and host tools reaches them only through a relay that checks the round
// token (§5.3 item 3). Docker Desktop / OrbStack: an --internal network whose only other member is a
// relay container, which also sits on the default bridge so it can reach the host services it forwards
// to. Linux's own Docker: the relay is a host process listening on a Unix socket in a directory of the
// round's own; the run stays --network=none, gets that directory mounted and a bridge from its
// 127.0.0.1:8080 to the socket. There containers also run as the executor's own user, so they can
// write what the executor made (Docker Desktop maps owners itself, Linux does not).
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BROWSER_IMAGE } from '@cloudcraft/browser-sandbox';
import { OWNER_LABEL, RUNNER_LABEL, ownerGone, parseOwner } from './orphans.ts';
import {
  DEFAULT_LIMITS,
  WORK,
  mountEnv,
  type RoundNetwork,
  type RunOptions,
  type RunResult,
  type Sandbox,
  type StartedContainer,
} from './sandbox.ts';

const MAX_OUTPUT = 1024 * 1024;
const RELAY_ALIAS = 'cc-relay';
const RELAY_PORT = 8080;
/** RunOptions.network of a run served by a round socket: this prefix, then the round's directory */
const ROUND_SOCKET = 'uds:';
/** where the round's directory and the bridge are inside the run */
const ROUND_DIR = '/run/cc-round';
const ROUND_BRIDGE = '/opt/cc-round-bridge.mjs';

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

function docker(args: string[]): string {
  const r = spawnSync('docker', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`docker ${args[0]} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

/**
 * Image tag is derived from the Dockerfile content, so editing the Dockerfile yields a new tag
 * and the image is rebuilt on next use.
 */
function sandboxImageTag(contextDir: string): string {
  const content = fs.readFileSync(path.join(contextDir, 'Dockerfile'));
  return `cloudcraft/sandbox:${crypto.createHash('sha256').update(content).digest('hex').slice(0, 12)}`;
}

/** Builds the code image when its Dockerfile changed; how long that took (0 when it was there). */
export function ensureSandboxImage(contextDir: string): { tag: string; builtMs: number } {
  const tag = sandboxImageTag(contextDir);
  const started = Date.now();
  if (spawnSync('docker', ['image', 'inspect', tag], { stdio: 'ignore' }).status === 0)
    return { tag, builtMs: 0 };
  const r = spawnSync('docker', ['build', '-q', '-t', tag, contextDir], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`sandbox image build failed: ${r.stderr.trim()}`);
  return { tag, builtMs: Date.now() - started };
}

/** Pulls a public image once (the browser image); later calls find it locally. */
function ensureImage(tag: string): void {
  if (spawnSync('docker', ['image', 'inspect', tag], { stdio: 'ignore' }).status === 0) return;
  const r = spawnSync('docker', ['pull', '-q', tag], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`docker pull ${tag} failed: ${r.stderr.trim()}`);
}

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

/**
 * Linux's own Docker: no VM between the executor and its containers, so a host Unix socket can be
 * mounted into one, and files keep the owner a container writes them with.
 */
let native: boolean | undefined;
export function nativeLinuxDocker(): boolean {
  if (process.platform !== 'linux') return false;
  native ??= !/docker desktop/i.test(docker(['info', '--format', '{{.OperatingSystem}}']));
  return native;
}

/** Who containers run as: the image's user, or the executor's own on Linux's own Docker. */
export function containerUser(native: boolean): string {
  if (!native) return '1000:1000';
  const uid = process.getuid!();
  // a root executor would make every container root on the host's files
  if (uid === 0)
    throw new Error('the executor must not run as root with Linux Docker: use its own user');
  return `${uid}:${process.getgid!()}`;
}

export interface DockerSandbox extends Sandbox {
  /** how long building the code image took when this sandbox was made (0: it was there) */
  readonly builtMs: number;
}

/** @param contextDir infra/sandbox: the code image's Dockerfile and relay.mjs */
export function dockerSandbox(contextDir: string): DockerSandbox {
  const code = ensureSandboxImage(contextDir);
  const native = nativeLinuxDocker();
  const user = containerUser(native);
  let browserReady = false;
  const imageOf = (o: RunOptions) => {
    if (o.image === 'code') return code.tag;
    if (!browserReady) ensureImage(BROWSER_IMAGE);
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
    const round = o.network.startsWith(ROUND_SOCKET) ? o.network.slice(ROUND_SOCKET.length) : null;
    return [
      'run',
      '--rm',
      // timeout does not reap what its command leaves behind, an init does
      '--init',
      ...(interactive ? ['-i'] : []),
      '--name',
      name,
      `--network=${round ? 'none' : o.network}`,
      `--user=${user}`,
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--read-only',
      '--tmpfs=/tmp:rw,exec,size=1g',
      '--tmpfs=/home/node:rw,size=256m',
      `--memory=${limits.memory}`,
      `--memory-swap=${limits.memory}`,
      `--cpus=${limits.cpus}`,
      `--pids-limit=${limits.pids}`,
      ...Object.entries(o.labels ?? {}).map(([k, v]) => `--label=${k}=${v}`),
      ...o.mounts.map((m) => `--volume=${m.host}:${m.container}${m.readonly ? ':ro' : ''}`),
      ...(round
        ? [
            `--volume=${round}:${ROUND_DIR}:ro`,
            `--volume=${path.join(contextDir, 'round-bridge.mjs')}:${ROUND_BRIDGE}:ro`,
          ]
        : []),
      ...Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]),
      `--workdir=${o.workdir ?? WORK.container}`,
      imageOf(o),
      ...selfLimited(limits.timeoutMs),
      ...(round ? ['node', ROUND_BRIDGE, `${ROUND_DIR}/relay.sock`] : []),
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
    async openRoundNetwork(o): Promise<RoundNetwork> {
      if (native) return roundSocket(contextDir, o);
      const id = crypto.randomBytes(6).toString('hex');
      const network = `cc-round-${id}`;
      const relay = `cc-relay-${id}`;
      const token = o.token ?? crypto.randomBytes(32).toString('hex');
      const routes = Object.entries(o.routes)
        .map(([prefix, port]) => `${prefix}=http://host.docker.internal:${port}`)
        .join(',');
      const labels = Object.entries(o.labels ?? {}).map(([k, v]) => `--label=${k}=${v}`);
      const close = () => {
        spawnSync('docker', ['rm', '-f', relay], { stdio: 'ignore' });
        spawnSync('docker', ['network', 'rm', network], { stdio: 'ignore' });
      };
      try {
        docker(['network', 'create', '--internal', ...labels, network]);
        docker([
          'run',
          '-d',
          '--rm',
          '--init',
          '--name',
          relay,
          '--network=bridge',
          '--add-host=host.docker.internal:host-gateway',
          `--user=${user}`,
          '--cap-drop=ALL',
          '--security-opt=no-new-privileges',
          '--read-only',
          '--memory=128m',
          '--pids-limit=64',
          ...labels,
          `--volume=${path.join(contextDir, 'relay.mjs')}:/relay.mjs:ro`,
          '--env',
          `RELAY_TOKEN=${token}`,
          '--env',
          `RELAY_ROUTES=${routes}`,
          code.tag,
          ...selfLimited(o.timeoutMs ?? DEFAULT_LIMITS.timeoutMs),
          'node',
          '/relay.mjs',
        ]);
        docker(['network', 'connect', '--alias', RELAY_ALIAS, network, relay]);
        for (let i = 0; i < 50; i++) {
          if (docker(['logs', relay]).includes('listening')) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      } catch (e) {
        close();
        throw e;
      }
      return { network, relayUrl: `http://${RELAY_ALIAS}:${RELAY_PORT}`, token, close };
    },
    killLabeled(label, value) {
      const r = spawnSync('docker', ['ps', '-q', '--filter', `label=${label}=${value}`], {
        encoding: 'utf8',
      });
      const ids = r.stdout.split('\n').filter(Boolean);
      if (ids.length) spawnSync('docker', ['kill', ...ids], { stdio: 'ignore' });
      // round networks carry the same label
      spawnSync('docker', ['network', 'prune', '-f', '--filter', `label=${label}=${value}`], {
        stdio: 'ignore',
      });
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

/**
 * Linux's own Docker (§5.3 item 3): the relay runs on the host and listens only on a Unix socket in a
 * directory of this round's own (0700, the executor's user); the run gets that directory, nothing else.
 */
async function roundSocket(
  contextDir: string,
  o: Parameters<Sandbox['openRoundNetwork']>[0],
): Promise<RoundNetwork> {
  const token = o.token ?? crypto.randomBytes(32).toString('hex');
  const routes = Object.entries(o.routes)
    .map(([prefix, port]) => `${prefix}=http://127.0.0.1:${port}`)
    .join(',');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-round-'));
  fs.chmodSync(dir, 0o700);
  const relay: ChildProcess = spawn(process.execPath, [path.join(contextDir, 'relay.mjs')], {
    env: {
      // the executor may run on Electron as Node (06 §5.3a M3j)
      ELECTRON_RUN_AS_NODE: '1',
      RELAY_TOKEN: token,
      RELAY_ROUTES: routes,
      RELAY_SOCKET: path.join(dir, 'relay.sock'),
      RELAY_WITH_PARENT: '1',
    },
    // stdin open: the relay ends with the executor
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const timer = setTimeout(() => relay.kill('SIGKILL'), o.timeoutMs ?? DEFAULT_LIMITS.timeoutMs);
  timer.unref();
  const close = () => {
    clearTimeout(timer);
    relay.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const ready = await new Promise<boolean>((resolve) => {
    let out = '';
    relay.stdout!.on('data', (c: Buffer) => {
      out += c.toString();
      if (out.includes('listening')) resolve(true);
    });
    relay.on('close', () => resolve(false));
  });
  if (!ready) {
    close();
    throw new Error('relay did not start');
  }
  return {
    network: `${ROUND_SOCKET}${dir}`,
    relayUrl: `http://127.0.0.1:${RELAY_PORT}`,
    token,
    close,
  };
}
