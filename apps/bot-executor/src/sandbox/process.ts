// The process sandbox (docs/06 §5.3 「个人本机 Runner」): runs are host processes, without Docker.
// Each run gets a clean environment (PATH, language and time zone only — no tokens, no model key, no
// proxies) and its own HOME, temp dir, git and npm config, so a browser it starts gets a fresh profile
// too. Mounts stay where they are on the host: the run finds them through their variables. A file
// mounted inside another mount (a frozen test) is laid over its place for the run and put back after,
// also after a crash. On macOS each run can be wrapped in sandbox-exec: the user's keys and the
// executor's own identity unreadable, writes in the user's home only to the run's own directories,
// read-only mounts unwritable, and the network shut unless the phase allows it (a round reaches its
// relay's port only).
// Honest boundary (D11): same user, no container — this keeps steps off the host's keys and cookies
// by mistake; it does not stop a script that sets out to do harm. Untrusted repos go to a container
// executor.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { OWNER_LABEL, ownerGone, parseOwner } from './orphans.ts';
import {
  DEFAULT_LIMITS,
  WORK,
  mountEnv,
  type Mount,
  type RoundNetwork,
  type RunOptions,
  type RunResult,
  type Sandbox,
  type StartedContainer,
} from './sandbox.ts';

export interface ProcessSandboxOptions {
  /** where each run's own HOME and temp dir live, with one record per running run */
  root: string;
  /** infra/sandbox: relay.mjs */
  contextDir: string;
  /** wrap every run in macOS sandbox-exec (ignored elsewhere) */
  seatbelt: boolean;
  /** files and directories a run must not read besides the built-in list: the executor's identity, … */
  denyRead: string[];
  /**
   * directories shared by the executors of this machine — every workspace's caches, every executor's
   * work dirs (06 §5.3a): a run reads in them only its own directories and what it mounts
   */
  shared: string[];
  /** a browser on this machine that browser steps launch instead of Playwright's own (M3j) */
  browserExecutable?: string;
}

const MAX_OUTPUT = 1024 * 1024;

/** What the code image sets for every run (infra/sandbox/Dockerfile), engines aside. */
export const BASE_ENV = {
  CI: 'true',
  NPM_CONFIG_UPDATE_NOTIFIER: 'false',
  PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS: 'false',
};

/** Host variables a run keeps; everything else stays out. */
export const KEEP_ENV = [
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'SystemRoot',
  'COMSPEC',
  'PATHEXT',
];

/** The user's own keys and logins (under HOME) a run never reads. */
export const HOME_SECRETS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.npmrc',
  '.yarnrc',
  '.gitconfig',
  '.git-credentials',
  '.netrc',
  '.docker',
  '.kube',
  '.config/gh',
  '.config/git',
  'Library/Keychains',
  'Library/Cookies',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/Firefox',
  'Library/Safari',
];

/** Where Playwright keeps its browsers; a run's HOME is not the user's, so it is named. */
export function playwrightBrowsers(): string {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library/Caches/ms-playwright');
  if (process.platform === 'win32')
    return path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData/Local'), 'ms-playwright');
  return path.join(home, '.cache/ms-playwright');
}

/** corepack's cache of package managers (pnpm here is often its shim); same reason. */
function corepackHome(): string {
  if (process.env.COREPACK_HOME) return process.env.COREPACK_HOME;
  const home = os.homedir();
  if (process.platform === 'win32')
    return path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData/Local'), 'node/corepack');
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(home, '.cache'), 'node/corepack');
}

const inside = (p: string, m: Mount) => p === m.container || p.startsWith(`${m.container}/`);

/** The mounts that are not inside another one: they are where they are on the host. */
function outerMounts(mounts: readonly Mount[]): Mount[] {
  return mounts.filter(
    (m) =>
      !mounts.some(
        (o) => o !== m && o.container.length < m.container.length && inside(m.container, o),
      ),
  );
}

/** Where container path `p` is on the host, through the outermost mount holding it. */
function hostPath(mounts: readonly Mount[], p: string): string | null {
  const m = outerMounts(mounts).find((o) => inside(p, o));
  return m ? m.host + p.slice(m.container.length) : null;
}

const sbString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const realOr = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};
const subpaths = (ps: string[]) =>
  [...new Set(ps.flatMap((p) => [p, realOr(p)]))].map((p) => `(subpath ${sbString(p)})`).join(' ');

const literals = (ps: string[]) =>
  [...new Set(ps.flatMap((p) => [p, realOr(p)]))].map((p) => `(literal ${sbString(p)})`).join(' ');
const under = (p: string, root: string) => p === root || p.startsWith(root + path.sep);
/** the folders above each of `own` that lie inside one of `shared`, the shared folder included */
function ancestorsWithin(own: string[], shared: string[]): string[] {
  const out: string[] = [];
  for (const p of own)
    for (let d = path.dirname(p); d !== path.dirname(d); d = path.dirname(d))
      if (shared.some((s) => under(d, s))) out.push(d);
  return out;
}

/** sandbox-exec profile; the last matching rule wins. */
export function seatbeltProfile(o: {
  denyRead: string[];
  shared: string[];
  /** its own directories and mounts: readable inside `shared` */
  own: string[];
  writable: string[];
  readonly: string[];
  network: string;
}): string {
  const rules = ['(version 1)', '(allow default)'];
  if (o.shared.length) {
    rules.push(`(deny file-read* ${subpaths(o.shared)})`);
    if (o.own.length) rules.push(`(allow file-read* ${subpaths(o.own)})`);
    // the folders down to its own may be looked at (stat, as `mkdir -p` does), not listed
    const above = ancestorsWithin(o.own, o.shared);
    if (above.length) rules.push(`(allow file-read-metadata ${literals(above)})`);
  }
  // after the run's own: nothing it mounts opens the user's keys again
  rules.push(`(deny file-read* ${subpaths(o.denyRead)})`);
  rules.push(`(deny file-write* ${subpaths([os.homedir()])})`);
  if (o.writable.length) rules.push(`(allow file-write* ${subpaths(o.writable)})`);
  if (o.readonly.length) rules.push(`(deny file-write* ${subpaths(o.readonly)})`);
  if (o.network !== 'bridge') {
    // of the local sockets only name lookups: any other (Docker's above all) is a way round the network rules
    rules.push(
      '(deny network-outbound)',
      '(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))',
    );
    const port = /^localhost:(\d+)$/.exec(o.network)?.[1];
    if (port) rules.push(`(allow network-outbound (remote ip "localhost:${port}"))`);
  }
  return rules.join('\n');
}

/** What a run laid over a mount, so it can be put back even after the executor died. */
interface Overlay {
  dest: string;
  /** where what was there waits meanwhile; null: nothing was there */
  saved: string | null;
}

interface RunRecord {
  pid?: number;
  labels: Record<string, string>;
  overlays: Overlay[];
}

function restore(overlays: Overlay[]) {
  for (const o of overlays) {
    // recorded, but the executor stopped before it moved what was there: that is still in place
    if (o.saved && !fs.existsSync(o.saved)) continue;
    try {
      fs.chmodSync(o.dest, 0o644);
    } catch {
      // gone already
    }
    fs.rmSync(o.dest, { recursive: true, force: true });
    if (o.saved && fs.existsSync(o.saved)) fs.renameSync(o.saved, o.dest);
  }
}

/** kills a run's whole process tree (it leads its own group) */
export function killTree(pid: number | undefined) {
  if (!pid) return;
  try {
    if (process.platform === 'win32')
      spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** Commands steps call on the host when there is no image to bring them; the missing ones. */
export function missingTools(tools: string[]): string[] {
  const which = process.platform === 'win32' ? 'where' : 'which';
  return tools.filter((t) => spawnSync(which, [t], { stdio: 'ignore' }).status !== 0);
}

export function processSandbox(o: ProcessSandboxOptions): Sandbox {
  fs.mkdirSync(o.root, { recursive: true });
  const seatbelt = o.seatbelt && process.platform === 'darwin';
  const denyRead = [...HOME_SECRETS.map((s) => path.join(os.homedir(), s)), ...o.denyRead];

  const recordFile = (name: string) => path.join(o.root, `${name}.json`);
  const writeRecord = (name: string, r: RunRecord) =>
    fs.writeFileSync(recordFile(name), JSON.stringify(r));

  /** Ends a recorded run, puts back what it laid over, removes its directories. */
  const clear = (name: string, r: RunRecord) => {
    killTree(r.pid);
    restore(r.overlays ?? []);
    fs.rmSync(path.join(o.root, name), { recursive: true, force: true });
    fs.rmSync(recordFile(name), { force: true });
  };

  const records = (): Array<[string, RunRecord]> =>
    fs.readdirSync(o.root).flatMap((f): Array<[string, RunRecord]> => {
      if (!f.endsWith('.json')) return [];
      try {
        return [
          [f.slice(0, -'.json'.length), JSON.parse(fs.readFileSync(path.join(o.root, f), 'utf8'))],
        ];
      } catch {
        return [];
      }
    });

  const launch = (opts: RunOptions, stdin: 'pipe' | 'ignore') => {
    const name = `cc-proc-${crypto.randomBytes(6).toString('hex')}`;
    const runDir = path.join(o.root, name);
    const home = path.join(runDir, 'home');
    const tmp = path.join(runDir, 'tmp');
    for (const d of [home, tmp, path.join(home, '.config'), path.join(home, '.cache')])
      fs.mkdirSync(d, { recursive: true });
    const gitConfig = path.join(home, '.gitconfig');
    const npmrc = path.join(home, '.npmrc');
    fs.writeFileSync(gitConfig, '');
    fs.writeFileSync(npmrc, '');

    // a mount inside another one: laid over its place for this run, recorded before it is
    const outer = outerMounts(opts.mounts);
    const nested = opts.mounts.filter((m) => !outer.includes(m));
    const overlays: Overlay[] = nested.map((m, i) => {
      const dest = hostPath(opts.mounts, m.container)!;
      return { dest, saved: fs.existsSync(dest) ? path.join(runDir, `saved-${i}`) : null };
    });
    const record: RunRecord = { labels: opts.labels ?? {}, overlays };
    writeRecord(name, record);
    nested.forEach((m, i) => {
      const ov = overlays[i]!;
      if (ov.saved) fs.renameSync(ov.dest, ov.saved);
      fs.mkdirSync(path.dirname(ov.dest), { recursive: true });
      fs.cpSync(m.host, ov.dest, { recursive: true });
      if (m.readonly && fs.statSync(ov.dest).isFile()) fs.chmodSync(ov.dest, 0o444);
    });

    // the container's /tmp is this run's own temp dir
    const where = (p: string) =>
      p === '/tmp' || p.startsWith('/tmp/') ? tmp + p.slice(4) : hostPath(opts.mounts, p);
    const limits = { ...DEFAULT_LIMITS, ...opts.limits };
    const env: Record<string, string> = {
      ...Object.fromEntries(KEEP_ENV.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
      ...BASE_ENV,
      HOME: home,
      USERPROFILE: home,
      TMPDIR: tmp,
      TMP: tmp,
      TEMP: tmp,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_CACHE_HOME: path.join(home, '.cache'),
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      NPM_CONFIG_USERCONFIG: npmrc,
      NPM_CONFIG_GLOBALCONFIG: npmrc,
      PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsers(),
      ...(o.browserExecutable ? { CC_BROWSER_EXECUTABLE: o.browserExecutable } : {}),
      COREPACK_HOME: corepackHome(),
      COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      NODE_OPTIONS: `--max-old-space-size=${limits.nodeMaxOldSpaceMb}`,
      ...opts.env,
      ...mountEnv(opts.mounts, (m) => where(m.container) ?? m.host),
    };
    const workdir = opts.workdir ?? WORK.container;
    const cwd = where(workdir) ?? (opts.workdir ? null : tmp);
    if (!cwd) {
      clear(name, record);
      throw new Error(`working directory ${workdir} is not in a mount`);
    }

    const shell = process.platform === 'win32' ? ['cmd', '/d', '/s', '/c'] : ['sh', '-c'];
    let argv = [...shell, opts.script];
    if (seatbelt) {
      const profile = seatbeltProfile({
        denyRead,
        shared: o.shared,
        own: [runDir, ...outer.map((m) => m.host)],
        writable: [
          runDir,
          ...outer.filter((m) => !m.readonly).map((m) => m.host),
          // the prepare phase (network on) may fetch the repo's package manager; others only use it
          ...(opts.network === 'bridge' ? [corepackHome()] : []),
        ],
        readonly: [
          ...outer.filter((m) => m.readonly).map((m) => m.host),
          ...nested.filter((m) => m.readonly).map((m) => hostPath(opts.mounts, m.container)!),
        ],
        network: opts.network,
      });
      argv = ['sandbox-exec', '-p', profile, ...argv];
    }
    const [command, ...args] = argv as [string, ...string[]];
    const child = spawn(command, args, {
      cwd,
      env,
      detached: process.platform !== 'win32',
      stdio: [stdin, 'pipe', 'pipe'],
    });
    record.pid = child.pid;
    writeRecord(name, record);

    const started = Date.now();
    let output = '';
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT);
    };
    const kill = () => killTree(child.pid);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, limits.timeoutMs);
    if (opts.signal?.aborted) kill();
    opts.signal?.addEventListener('abort', kill, { once: true });
    const done = new Promise<RunResult>((resolve) => {
      let finished = false;
      const finish = (code: number | null) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', kill);
        // what the script left in the background goes with it, as with a container
        clear(name, record);
        resolve({
          ok: code === 0 && !timedOut,
          exitCode: code,
          timedOut,
          output,
          ms: Date.now() - started,
        });
      };
      child.on('error', (e) => {
        output += `${e.message}\n`;
        finish(127);
      });
      child.on('close', finish);
    });
    return { name, child, collect, done, kill };
  };

  return {
    isolation: seatbelt ? 'process_sandboxed' : 'process',
    // installed packages depend on the system, the CPU and node
    cacheTag: `host-${process.platform}-${process.arch}-node${process.versions.node}`,
    at(mounts, p) {
      const h = hostPath(mounts, p);
      if (!h) throw new Error(`${p} is not in a mount`);
      return h;
    },
    run(opts) {
      const r = launch(opts, 'ignore');
      r.child.stdout!.on('data', r.collect);
      r.child.stderr!.on('data', r.collect);
      return r.done;
    },
    start(opts) {
      const r = launch(opts, 'pipe');
      r.child.stderr!.on('data', r.collect);
      return {
        name: r.name,
        child: r.child as StartedContainer['child'],
        done: r.done,
        kill: r.kill,
      };
    },
    async openRoundNetwork(opts): Promise<RoundNetwork> {
      // the relay is a host process on a free port; the run may reach that port and nothing else
      const token = opts.token ?? crypto.randomBytes(32).toString('hex');
      const routes = Object.entries(opts.routes)
        .map(([prefix, port]) => `${prefix}=http://127.0.0.1:${port}`)
        .join(',');
      const port = await freePort();
      const relay: ChildProcess = spawn(process.execPath, [path.join(o.contextDir, 'relay.mjs')], {
        env: {
          // in the desktop client the executor runs on Electron as Node (06 §5.3a M3j): without
          // this a package's program would start another client instead of the relay
          ELECTRON_RUN_AS_NODE: '1',
          RELAY_TOKEN: token,
          RELAY_ROUTES: routes,
          RELAY_HOST: '127.0.0.1',
          RELAY_PORT: String(port),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const timer = setTimeout(
        () => relay.kill('SIGKILL'),
        opts.timeoutMs ?? DEFAULT_LIMITS.timeoutMs,
      );
      timer.unref();
      const close = () => {
        clearTimeout(timer);
        relay.kill('SIGKILL');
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
      return { network: `localhost:${port}`, relayUrl: `http://127.0.0.1:${port}`, token, close };
    },
    killLabeled(label, value) {
      let n = 0;
      for (const [name, r] of records()) {
        if (r.labels?.[label] !== value) continue;
        clear(name, r);
        n++;
      }
      return n;
    },
    sweepOrphans() {
      let n = 0;
      for (const [name, r] of records()) {
        if (!ownerGone(parseOwner(r.labels?.[OWNER_LABEL] ?? ''))) continue;
        clear(name, r);
        n++;
      }
      return n;
    },
  };
}
