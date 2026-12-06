// Process sandbox: the executor runs its steps as plain processes on this machine, without Docker
// (docs/06 §5.3 「个人本机 Runner」). Same RunOptions as the container runner, so the steps do not change:
// the container paths in the script, env and workdir are mapped to host directories, every run gets a
// clean environment and its own HOME / git / npm config / temp dir (so Chrome gets its own profile too),
// and on macOS it can be wrapped in sandbox-exec (no reads of the user's keys, writes only to the run's
// own directories, network only as the step allows).
// Honest boundary (D11): same user, no container — it keeps steps off the host's keys and cookies by
// mistake, it does not stop a script that sets out to do harm. Untrusted repos go to a container executor.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_LIMITS,
  type Mount,
  type RunOptions,
  type RunResult,
  type SandboxBackend,
  type StartedContainer,
} from './docker.ts';

export interface ProcessSandboxOptions {
  /** where each run's own HOME and temp dir live; one file per running process for crash cleanup */
  root: string;
  /** wrap every run in macOS sandbox-exec (ignored elsewhere) */
  seatbelt: boolean;
  /** files and directories a run must not read: the executor's own keys, the dev .env, … */
  secrets: string[];
}

const MAX_OUTPUT = 1024 * 1024;

/** What the sandbox image sets (infra/sandbox/Dockerfile) plus the paths of this run. */
const BASE_ENV = {
  CI: 'true',
  NPM_CONFIG_UPDATE_NOTIFIER: 'false',
  PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS: 'false',
  PI_OFFLINE: '1',
  PI_SKIP_VERSION_CHECK: '1',
  PI_TELEMETRY: '0',
};

/** Host variables a run keeps; everything else (tokens, the model key, proxies) stays out. */
const KEEP_ENV = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'SystemRoot', 'COMSPEC', 'PATHEXT'];

/** The user's own keys and logins a run never reads, whatever the executor is told. */
const HOME_SECRETS = [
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

/** Where Playwright keeps its browsers; the run's HOME is not the user's, so name it. */
export function playwrightBrowsers(): string {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library/Caches/ms-playwright');
  if (process.platform === 'win32')
    return path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData/Local'), 'ms-playwright');
  return path.join(home, '.cache/ms-playwright');
}

/** corepack's own cache of package managers (pnpm here is often its shim); same reason */
function corepackHome(): string {
  if (process.env.COREPACK_HOME) return process.env.COREPACK_HOME;
  const home = os.homedir();
  if (process.platform === 'win32')
    return path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData/Local'), 'node/corepack');
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(home, '.cache'), 'node/corepack');
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** container path → host path, longest first; nested mounts are copied into their parent's place */
interface PathMap {
  rewrite(s: string): string;
  /** the host path of a container path, if it lies in a mount */
  host(p: string): string | null;
  /** mounts written to their place before the run (a file mounted inside another mount) */
  nested: Mount[];
  writable: string[];
  readonly: string[];
}

function pathMap(mounts: Mount[]): PathMap {
  const sorted = [...mounts].sort((a, b) => b.container.length - a.container.length);
  const inside = (p: string, m: Mount) => p === m.container || p.startsWith(`${m.container}/`);
  const top = sorted.filter(
    (m) =>
      !sorted.some(
        (o) => o !== m && o.container.length < m.container.length && inside(m.container, o),
      ),
  );
  const nested = sorted.filter((m) => !top.includes(m));
  const host = (p: string) => {
    const m = top.find((t) => inside(p, t));
    return m ? m.host + p.slice(m.container.length) : null;
  };
  // only whole path segments: /work must not touch /workspace or a URL's /work
  const re = top.length
    ? new RegExp(
        `(^|[\\s'"=:(,;])(${top.map((m) => escape(m.container)).join('|')})(?=$|[\\s'"/:;),])`,
        'g',
      )
    : null;
  return {
    rewrite: (s) => (re ? s.replace(re, (_, lead: string, p: string) => lead + host(p)) : s),
    host,
    nested,
    writable: top.filter((m) => !m.readonly).map((m) => m.host),
    readonly: [...top.filter((m) => m.readonly), ...nested].map((m) => host(m.container) ?? m.host),
  };
}

const sb = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** sandbox-exec profile: last matching rule wins. */
function seatbeltProfile(o: {
  home: string;
  secrets: string[];
  writable: string[];
  readonly: string[];
  network: string;
}): string {
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  const both = (p: string) => [...new Set([p, real(p)])];
  const rules = ['(version 1)', '(allow default)'];
  const secrets = [...HOME_SECRETS.map((s) => path.join(o.home, s)), ...o.secrets].flatMap(both);
  rules.push(`(deny file-read* ${secrets.map((s) => `(subpath ${sb(s)})`).join(' ')})`);
  // writes: nothing in the user's home but this run's own directories
  rules.push(`(deny file-write* (subpath ${sb(real(o.home))}))`);
  if (o.writable.length)
    rules.push(
      `(allow file-write* ${o.writable
        .flatMap(both)
        .map((p) => `(subpath ${sb(p)})`)
        .join(' ')})`,
    );
  if (o.readonly.length)
    rules.push(
      `(deny file-write* ${o.readonly
        .flatMap(both)
        .map((p) => `(subpath ${sb(p)})`)
        .join(' ')})`,
    );
  if (o.network !== 'bridge') {
    rules.push('(deny network-outbound)', '(allow network-outbound (remote unix-socket))');
    const port = /^localhost:(\d+)$/.exec(o.network)?.[1];
    if (port) rules.push(`(allow network-outbound (remote ip "localhost:${port}"))`);
  }
  return rules.join('\n');
}

interface Prepared {
  name: string;
  runDir: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

function prepare(o: ProcessSandboxOptions, opts: RunOptions): Prepared {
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

  const map = pathMap([
    { host: tmp, container: '/tmp' },
    { host: home, container: '/home/node' },
    ...opts.mounts,
  ]);
  for (const m of map.nested) {
    const to = map.host(m.container);
    if (!to) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.cpSync(m.host, to, { recursive: true, force: true });
  }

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
    COREPACK_HOME: corepackHome(),
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    NODE_OPTIONS: `--max-old-space-size=${limits.nodeMaxOldSpaceMb}`,
    ...Object.fromEntries(Object.entries(opts.env ?? {}).map(([k, v]) => [k, map.rewrite(v)])),
  };
  const cwd = map.host(opts.workdir ?? '/work') ?? tmp;
  const script = map.rewrite(opts.script);
  const shell = process.platform === 'win32' ? ['cmd', '/d', '/s', '/c'] : ['sh', '-c'];
  const [cmd, ...shellArgs] = shell as [string, ...string[]];
  if (o.seatbelt && process.platform === 'darwin') {
    const profile = seatbeltProfile({
      home: os.homedir(),
      secrets: o.secrets,
      // the prepare phase (network on) may fetch the repo's package manager; the others only use it
      writable: [runDir, ...map.writable, ...(opts.network === 'bridge' ? [corepackHome()] : [])],
      readonly: map.readonly,
      network: opts.network,
    });
    return {
      name,
      runDir,
      command: 'sandbox-exec',
      args: ['-p', profile, cmd, ...shellArgs, script],
      cwd,
      env,
    };
  }
  return { name, runDir, command: cmd, args: [...shellArgs, script], cwd, env };
}

/** kills the run's whole process tree (it leads its own group) */
function killTree(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32')
      spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

export function processSandbox(o: ProcessSandboxOptions): SandboxBackend {
  fs.mkdirSync(o.root, { recursive: true });

  const launch = (opts: RunOptions, stdin: 'pipe' | 'ignore') => {
    const p = prepare(o, opts);
    const child = spawn(p.command, p.args, {
      cwd: p.cwd,
      env: p.env,
      detached: process.platform !== 'win32',
      stdio: [stdin, 'pipe', 'pipe'],
    });
    // so a later start of this executor can end what a crash left running
    const pidFile = `${p.runDir}.json`;
    fs.writeFileSync(pidFile, JSON.stringify({ pid: child.pid, labels: opts.labels ?? {} }));
    const limits = { ...DEFAULT_LIMITS, ...opts.limits };
    const started = Date.now();
    let output = '';
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT);
    };
    const kill = () => killTree(child);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, limits.timeoutMs);
    if (opts.signal?.aborted) kill();
    opts.signal?.addEventListener('abort', kill, { once: true });
    const done = new Promise<RunResult>((resolve) => {
      const finish = (code: number | null) => {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', kill);
        // what the script left in the background goes with it, as in a container
        killTree(child);
        fs.rmSync(p.runDir, { recursive: true, force: true });
        fs.rmSync(pidFile, { force: true });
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
    return { name: p.name, child, collect, done, kill };
  };

  return {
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
    killLabeled(label, value) {
      let n = 0;
      for (const f of fs.readdirSync(o.root)) {
        if (!f.endsWith('.json')) continue;
        const file = path.join(o.root, f);
        let rec: { pid?: number; labels?: Record<string, string> };
        try {
          rec = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {
          continue;
        }
        if (rec.labels?.[label] !== value) continue;
        if (rec.pid) {
          try {
            process.kill(process.platform === 'win32' ? rec.pid : -rec.pid, 'SIGKILL');
            n++;
          } catch {
            // already gone
          }
        }
        fs.rmSync(file, { force: true });
        fs.rmSync(file.slice(0, -'.json'.length), { recursive: true, force: true });
      }
      return n;
    },
    async openRoundNetwork(opts) {
      // the relay runs as a host process on a free port; the run may reach that port and nothing else
      const token = opts.token ?? crypto.randomBytes(32).toString('hex');
      const routes = Object.entries(opts.routes)
        .map(([prefix, port]) => `${prefix}=http://127.0.0.1:${port}`)
        .join(',');
      const port = await freePort();
      const relay = spawn(process.execPath, [path.join(opts.contextDir, 'relay.mjs')], {
        env: {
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
        relay.stdout.on('data', (c: Buffer) => {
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
  };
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

/** Commands the steps call on the host when there is no image to bring them; missing ones by name. */
export function missingTools(tools: string[]): string[] {
  const which = process.platform === 'win32' ? 'where' : 'which';
  return tools.filter((t) => spawnSync(which, [t], { stdio: 'ignore' }).status !== 0);
}
