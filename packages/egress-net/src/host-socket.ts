// How a relay container reaches a service that listens only on this machine's loopback (docs/06 §16.8,
// §16.13): the server's gateway and egress proxy for a server computer, an executor's plugin egress for
// a plugin. Docker Desktop / OrbStack put the host's loopback behind host.docker.internal; Linux's own
// Docker does not, so there the service is put on a Unix socket in a directory of the relay's own
// (0700), mounted into the relay alone, and the relay runs as this process's user so it can open it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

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

export interface HostSockets {
  /** the directory holding the sockets: mount it into the relay, nothing else */
  dir: string;
  close(): Promise<void>;
}

/**
 * Unix sockets in a new directory only this process's user can enter, each passed byte for byte to an
 * address on this machine.
 * @param to socket file name → where its connections go
 */
export async function hostSockets(
  prefix: string,
  to: Record<string, { host: string; port: number }>,
): Promise<HostSockets> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  const servers: net.Server[] = [];
  const close = async () => {
    await Promise.all(servers.map((s) => new Promise((done) => s.close(done))));
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    for (const [name, { host, port }] of Object.entries(to)) {
      const server = net.createServer((client) => {
        const up = net.connect(port, host);
        const end = () => {
          client.destroy();
          up.destroy();
        };
        client.on('error', end).on('close', end);
        up.on('error', end).on('close', end);
        client.pipe(up);
        up.pipe(client);
      });
      servers.push(server);
      const sock = path.join(dir, name);
      await new Promise<void>((done, reject) => server.once('error', reject).listen(sock, done));
      fs.chmodSync(sock, 0o600);
    }
  } catch (e) {
    await close();
    throw e;
  }
  return { dir, close };
}
