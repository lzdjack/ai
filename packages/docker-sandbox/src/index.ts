// The Docker base (docs/06 §5.3, §16.8, §16.16): what the server's `docker` provider and the executor's
// container sandbox and plugin services share. Calling docker, the code image (infra/sandbox), the
// flags every container is locked down with, the egress relay container (infra/sandbox/egress-relay.mjs),
// and who a container runs as on Linux's own Docker.
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Runs docker; what it printed. Says why when it failed: not on PATH (a service gets a short one), or its own words. */
export async function docker(args: string[]): Promise<string> {
  try {
    return (await run('docker', args, { maxBuffer: 4 * 1024 * 1024 })).stdout.trim();
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string };
    const why =
      err.code === 'ENOENT'
        ? `no docker command on PATH (${process.env.PATH ?? ''})`
        : (err.stderr ?? err.message).trim();
    throw new Error(`docker ${args[0]} failed: ${why}`, { cause: e });
  }
}

/** Every container: no capabilities, no gaining any, nothing written outside its mounts and tmpfs. */
export const LOCKED_DOWN = [
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--read-only',
] as const;

/** The code image's tag: from its Dockerfile's content, so an edited Dockerfile is a new image. */
export function sandboxImageTag(contextDir: string): string {
  const content = fs.readFileSync(path.join(contextDir, 'Dockerfile'));
  return `cloudcraft/sandbox:${crypto.createHash('sha256').update(content).digest('hex').slice(0, 12)}`;
}

const building = new Map<string, Promise<number>>();

/**
 * The code image in this machine's Docker, built when it is not there (development; a deployment gets
 * it from its registry). How long building took: 0 when it was there.
 */
export async function ensureSandboxImage(
  contextDir: string,
): Promise<{ tag: string; builtMs: number }> {
  const tag = sandboxImageTag(contextDir);
  let p = building.get(tag);
  if (!p) {
    p = docker(['image', 'inspect', tag]).then(
      () => 0,
      async () => {
        const started = Date.now();
        await docker(['build', '-q', '-t', tag, contextDir]);
        return Date.now() - started;
      },
    );
    building.set(tag, p);
    // a failed build is tried again next time
    p.catch(() => building.delete(tag));
  }
  return { tag, builtMs: await p };
}

/**
 * `docker run` arguments for an egress relay: the code image running egress-relay.mjs, forwarding
 * `RELAY_FORWARDS` (port=address, …), locked down and small.
 * @param place where it runs and what it reaches: network, aliases, mounts, published ports, labels
 */
export function egressRelayArgs(o: {
  name: string;
  contextDir: string;
  image: string;
  user: string;
  forwards: string;
  /** the first line every connection must send (the server computer's relay) */
  token?: string;
  place: string[];
}): string[] {
  return [
    'run',
    '-d',
    '--rm',
    '--init',
    '--name',
    o.name,
    ...o.place,
    `--user=${o.user}`,
    ...LOCKED_DOWN,
    '--memory=128m',
    '--pids-limit=128',
    `--volume=${path.join(o.contextDir, 'egress-relay.mjs')}:/relay.mjs:ro`,
    '--env',
    `RELAY_FORWARDS=${o.forwards}`,
    ...(o.token ? ['--env', `RELAY_TOKEN=${o.token}`] : []),
    o.image,
    'node',
    '/relay.mjs',
  ];
}

let native: boolean | undefined;
/**
 * Linux's own Docker: no VM between this process and its containers, so a host Unix socket can be
 * mounted into one, and files keep the owner a container writes them with.
 */
export function nativeLinuxDocker(): boolean {
  if (process.platform !== 'linux') return false;
  native ??= !/docker desktop/i.test(
    execFileSync('docker', ['info', '--format', '{{.OperatingSystem}}'], {
      encoding: 'utf8',
      timeout: 30_000,
    }),
  );
  return native;
}

/** Who containers run as: the image's user, or this process's own on Linux's own Docker. */
export function containerUser(native: boolean): string {
  if (!native) return '1000:1000';
  const uid = process.getuid!();
  // a root process would make every container root on the host's files
  if (uid === 0) throw new Error('do not run as root with Linux Docker: use a user of its own');
  return `${uid}:${process.getgid!()}`;
}

export * from './env-provider.ts';
export * from './computer-inside.ts';
export * from './docker-provider.ts';
