// The process sandbox (docs/06 §5.3 「个人本机 Runner」): runs are host processes, without Docker.
// Each run gets a clean environment (PATH, language and time zone only — no tokens, no model key, no
// proxies) and its own HOME, temp dir, git and npm config, so a browser it starts gets a fresh profile
// too. Mounts stay where they are on the host: the run finds them through their variables. A file
// mounted inside another mount (a frozen test) is laid over its place for the run and put back after,
// also after a crash. On macOS each run can be wrapped in sandbox-exec: the user's keys and the
// executor's own identity unreadable, writes in the user's home only to the run's own directories,
// read-only mounts unwritable, and the network shut unless the phase allows it. On Windows each run can
// go into an AppContainer (windows.ts, windows-launch.ts), which may touch only what it is given: its own
// directories and mounts, each on a drive letter of the run's own, and the tools. There every run, in a
// container or not, is in a job that ends with the executor and keeps to its memory and process limits.
// Honest boundary (D11): same user, no container — this keeps steps off the host's keys and cookies
// by mistake; it does not stop a script that sets out to do harm. Untrusted repos go to a container
// executor.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import { OWNER_LABEL, ownerGone, parseOwner } from './orphans.ts';
import {
  DEFAULT_LIMITS,
  WORK,
  mountEnv,
  type Mount,
  type RunOptions,
  type RunResult,
  type Sandbox,
  type StartedContainer,
} from './sandbox.ts';
import {
  RELAY_PORT,
  bytesOf,
  findShell,
  forScript,
  planContainer,
  type ContainerDir,
  type ContainerPlan,
  type Launch,
  type RunChannel,
} from './windows.ts';
import { deleteContainer } from './windows-api.ts';

export interface ProcessSandboxOptions {
  /** where each run's own HOME and temp dir live, with one record per running run */
  root: string;
  /** wrap every run in the system's own sandbox: sandbox-exec on macOS, an AppContainer on Windows */
  osSandbox: boolean;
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
const WINDOWS = process.platform === 'win32';
const REALPATH = path.join(import.meta.dirname, 'windows-realpath.cjs');
const LAUNCHER = path.join(import.meta.dirname, 'windows-launch.ts');
const RELAY = path.join(import.meta.dirname, 'windows-relay.mjs');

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
  'SystemDrive',
  'windir',
  'OS',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'CommonProgramFiles',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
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
  return m ? path.join(m.host, p.slice(m.container.length)) : null;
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
  /** the run's own directory where that is inside one it may not read (Node ends at once when it may not look at its own output file) */
  within?: string;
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
  if (o.within) rules.push(`(allow file-read* ${subpaths([o.within])})`);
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
  /** Windows: it has an AppContainer registered under its name */
  container?: boolean;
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
    remove(o.dest);
    if (o.saved && fs.existsSync(o.saved)) fs.renameSync(o.saved, o.dest);
  }
}

/** launchers of this process's runs, on Windows */
const launchers = new Set<number>();

/**
 * Kills a run's whole process tree: it leads its own group; on Windows it is in its launcher's job. A
 * launcher of an executor that is gone went with it, and its pid may be another program's by now.
 */
export function killTree(pid: number | undefined) {
  if (!pid || (WINDOWS && !launchers.has(pid))) return;
  try {
    process.kill(WINDOWS ? pid : -pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

/** Commands steps call on the host when there is no image to bring them; the missing ones. */
export function missingTools(tools: string[]): string[] {
  if (WINDOWS)
    return [...tools.filter((t) => !windowsProgram(t)), ...(windowsShell() ? [] : ['sh'])];
  return tools.filter((t) => spawnSync('which', [t], { stdio: 'ignore' }).status !== 0);
}

/** Where a command is, as Windows looks it up. */
function windowsProgram(name: string): string | null {
  const exts = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';');
  for (const dir of (process.env.PATH ?? '').split(';').filter(Boolean))
    for (const ext of exts) {
      const file = path.join(dir, name + ext.toLowerCase());
      if (fs.existsSync(file)) return realOr(file);
    }
  return null;
}

const windowsShell = () =>
  findShell(windowsProgram('busybox'), windowsProgram('git'), windowsProgram('sh'), fs.existsSync);

/** the Node a run gets: this one, or in the desktop client, which is Electron, the one on the PATH */
const nodeProgram = () =>
  (process.versions.electron ? windowsProgram('node') : null) ?? process.execPath;

const LAUNCHER_ENV = [
  ...KEEP_ENV,
  'TEMP',
  'TMP',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  // the launcher is started with the executor's own program, Electron in the desktop client
  'ELECTRON_RUN_AS_NODE',
];
const launcherEnv = (): Record<string, string> =>
  Object.fromEntries(LAUNCHER_ENV.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));

/** What a run in an AppContainer is given: its own directory, its mounts, the tools, a browser. */
function containerPlan(
  name: string,
  runDir: string,
  run: Pick<RunOptions, 'image' | 'network'>,
  outer: Mount[],
  locks: string[],
  browser?: string,
  more?: string[],
) {
  const env = process.env;
  const system = ['SystemRoot', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432'].flatMap((k) =>
    env[k] ? [env[k]] : [],
  );
  const dirs: ContainerDir[] = [{ id: 'run', host: runDir, writable: true }];
  for (const m of outer) {
    // a drive is a directory: a file comes with the one it is in
    const file = fs.existsSync(m.host) && fs.statSync(m.host).isFile();
    dirs.push({
      id: m.container,
      host: file ? path.dirname(m.host) : m.host,
      writable: !m.readonly,
    });
  }
  // the prepare phase (network on) may fetch the repo's package manager; others only use it
  if (fs.existsSync(corepackHome()))
    dirs.push({ id: 'corepack', host: corepackHome(), writable: run.network === 'bridge' });
  if (run.image === 'browser' && fs.existsSync(playwrightBrowsers()))
    dirs.push({ id: 'browsers', host: playwrightBrowsers(), writable: false });
  return planContainer({
    name,
    dirs,
    programs: [
      nodeProgram(),
      ...['git', 'pnpm', 'rg'].flatMap((t) => windowsProgram(t) ?? []),
      windowsShell()![0]!,
      ...(browser ? [browser] : []),
    ],
    system,
    home: os.homedir(),
    path: [
      ...(env.PATH ?? '').split(';').filter(Boolean).map(realOr),
      path.dirname(nodeProgram()),
    ].join(';'),
    locks,
    network: run.network === 'bridge',
    ...(more ? { more } : {}),
  });
}

/** where a run's own things are in its directory */
const homeOf = (runDir: string) => path.join(runDir, 'home');
const tmpOf = (runDir: string) => path.join(runDir, 'tmp');

/**
 * A run's clean environment, its HOME, temp dir, git and npm config in `runDir`, made here. `seen`:
 * where a path of the host is as the run sees it.
 */
function cleanEnv(o: {
  runDir: string;
  seen: (host: string) => string;
  plan: ContainerPlan | null;
  nodeOptions: string[];
  browserExecutable?: string | undefined;
}): Record<string, string> {
  const home = homeOf(o.runDir);
  const tmp = tmpOf(o.runDir);
  for (const d of [tmp, path.join(home, '.config'), path.join(home, '.cache')])
    fs.mkdirSync(d, { recursive: true });
  if (WINDOWS)
    for (const d of ['Roaming', 'Local'])
      fs.mkdirSync(path.join(home, 'AppData', d), { recursive: true });
  const gitConfig = path.join(home, '.gitconfig');
  const npmrc = path.join(home, '.npmrc');
  // npm refuses to read one file as both
  const npmGlobal = path.join(home, '.npmrc-global');
  // whose a folder is says nothing in an AppContainer: a run only has what it was given
  fs.writeFileSync(gitConfig, o.plan ? '[safe]\n\tdirectory = *\n' : '');
  fs.writeFileSync(npmrc, '');
  fs.writeFileSync(npmGlobal, '');
  const { seen, plan } = o;
  const inScript = (h: string) => (WINDOWS ? forScript(seen(h)) : h);
  return {
    ...Object.fromEntries(KEEP_ENV.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
    ...BASE_ENV,
    HOME: inScript(home),
    USERPROFILE: seen(home),
    TMPDIR: inScript(tmp),
    TMP: seen(tmp),
    TEMP: seen(tmp),
    XDG_CONFIG_HOME: inScript(path.join(home, '.config')),
    XDG_CACHE_HOME: inScript(path.join(home, '.cache')),
    GIT_CONFIG_GLOBAL: inScript(gitConfig),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    NPM_CONFIG_USERCONFIG: seen(npmrc),
    NPM_CONFIG_GLOBALCONFIG: seen(npmGlobal),
    PLAYWRIGHT_BROWSERS_PATH: plan?.at(playwrightBrowsers()) ?? playwrightBrowsers(),
    ...(o.browserExecutable ? { CC_BROWSER_EXECUTABLE: seen(o.browserExecutable) } : {}),
    COREPACK_HOME: plan?.at(corepackHome()) ?? corepackHome(),
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    ...(o.nodeOptions.length ? { NODE_OPTIONS: o.nodeOptions.join(' ') } : {}),
    ...(WINDOWS
      ? {
          APPDATA: seen(path.join(home, 'AppData', 'Roaming')),
          LOCALAPPDATA: seen(path.join(home, 'AppData', 'Local')),
        }
      : {}),
    ...(plan
      ? {
          // Windows rewrites the target of a junction made in an AppContainer to a form Node does not
          // take for a link, so what pnpm installs there must not depend on links
          pnpm_config_node_linker: 'hoisted',
          // nor does a browser there answer on the pipes it is started with (browser-sandbox runner.mjs)
          CC_BROWSER_CONNECT: 'port',
          // Git makes a repository by its real path, and each write of a ref kept in a file looks at
          // every directory above, which a run may not; refs in tables are written without that
          GIT_DEFAULT_REF_FORMAT: 'reftable',
          PATH: plan.path,
        }
      : {}),
  };
}

export interface WindowsRun {
  /** its AppContainer's name, not in use */
  name: string;
  /** the run's own directory, all of it the run's: HOME, temp files, the script */
  runDir: string;
  /** what the launcher reads; not in runDir: no run may read it, its environment is in it */
  launchFile: string;
  mounts: Mount[];
  /** files inside a mount the run may not write */
  locks?: string[];
  image?: RunOptions['image'];
  network?: RunOptions['network'];
  /** in an AppContainer, or only in a job, where it can do what this user can */
  contained: boolean;
  script: string;
  /** a directory of the host inside what it is given */
  cwd: string;
  /** on top of the clean environment */
  env?: (at: {
    seen(host: string): string;
    inScript(host: string): string;
  }) => Record<string, string>;
  /** not contained: this process's own environment instead of a clean one */
  inherit?: boolean;
  nodeMaxOldSpaceMb?: number;
  limits: Launch['limits'];
  browserExecutable?: string | undefined;
  /** contained: what it is connected by (windows-channel.ts) */
  channel?: RunChannel;
}

/**
 * Readies a run on Windows and says what to start for it: the launcher, whose end is the run's. A run
 * that is killed rather than ending leaves its AppContainer registered (deleteContainer).
 */
export function windowsRun(o: WindowsRun): { argv: string[]; env: Record<string, string> } {
  const { out, serve } = o.channel ?? {};
  fs.mkdirSync(o.runDir, { recursive: true });
  const plan = o.contained
    ? containerPlan(
        o.name,
        o.runDir,
        { image: o.image ?? 'code', network: o.network ?? 'none' },
        o.mounts,
        o.locks ?? [],
        o.browserExecutable,
        [out, serve].flatMap((e) => (e ? [e.sid] : [])),
      )
    : null;
  const seen = (h: string) => {
    const p = plan ? plan.at(h) : h;
    if (p === null) throw new Error(`${h} is not given to the run`);
    return p;
  };
  const inScript = (h: string) => forScript(seen(h));
  const nodeOptions = o.nodeMaxOldSpaceMb ? [`--max-old-space-size=${o.nodeMaxOldSpaceMb}`] : [];
  if (plan) {
    const shim = path.join(o.runDir, 'realpath.cjs');
    fs.copyFileSync(REALPATH, shim);
    fs.writeFileSync(path.join(o.runDir, 'drives.json'), JSON.stringify(plan.container.drives));
    // where Windows points an AppContainer's TEMP, whatever it is given
    fs.mkdirSync(
      path.join(homeOf(o.runDir), 'AppData', 'Local', 'Packages', o.name, 'AC', 'Temp'),
      { recursive: true },
    );
    nodeOptions.push(`--require=${inScript(shim)}`);
  }
  const ownOptions = nodeOptions.join(' ');
  const more = o.env?.({ seen, inScript }) ?? {};
  // Node in there needs its own options whatever the run asks for
  if (more.NODE_OPTIONS && plan) nodeOptions.push(more.NODE_OPTIONS);
  let env: Record<string, string> = o.inherit
    ? { ...(process.env as Record<string, string>), ...more }
    : {
        ...cleanEnv({ ...o, seen, plan, nodeOptions }),
        ...more,
        ...(plan ? { NODE_OPTIONS: nodeOptions.join(' ') } : {}),
      };
  // in a file: a Windows command line is short, and every program reads its quotes its own way
  const script = path.join(o.runDir, 'run.sh');
  fs.writeFileSync(script, `${o.script}\n`);
  const shell = windowsShell();
  if (!shell) throw new Error('no sh on this computer: busybox-w32 is one');
  const [program, ...rest] = shell;
  let argv = [seen(program!), ...rest, inScript(script)];
  if (out || serve) {
    const relay = path.join(o.runDir, 'relay.mjs');
    const config = path.join(o.runDir, 'relay.json');
    fs.copyFileSync(RELAY, relay);
    // the relay is a Node too, and what the run asks of Node or of its proxy is not for it
    fs.writeFileSync(config, JSON.stringify({ argv, out, serve, portText: RELAY_PORT, env }));
    env = {
      ...Object.fromEntries(Object.entries(env).filter(([, v]) => !v.includes(RELAY_PORT))),
      NODE_OPTIONS: ownOptions,
    };
    argv = [seen(nodeProgram()), inScript(relay), inScript(config)];
  }
  const launch: Launch = {
    argv,
    cwd: seen(o.cwd),
    env,
    limits: o.limits,
    container: plan?.container ?? null,
  };
  fs.writeFileSync(o.launchFile, JSON.stringify(launch), { mode: 0o600 });
  return { argv: [process.execPath, LAUNCHER, o.launchFile], env: launcherEnv() };
}

export function processSandbox(o: ProcessSandboxOptions): Sandbox {
  fs.mkdirSync(o.root, { recursive: true });
  const seatbelt = o.osSandbox && process.platform === 'darwin';
  const container = o.osSandbox && WINDOWS;
  const denyRead = [...HOME_SECRETS.map((s) => path.join(os.homedir(), s)), ...o.denyRead];

  const recordFile = (name: string) => path.join(o.root, `${name}.json`);
  /** what windows-launch.ts reads; the run's environment is in it, and no run may read it */
  const launchFile = (name: string) => path.join(o.root, `${name}.launch`);
  const writeRecord = (name: string, r: RunRecord) =>
    fs.writeFileSync(recordFile(name), JSON.stringify(r));

  /**
   * Ends a recorded run, puts back what it laid over, removes its directories. False when something
   * still holds a file of it: the record then stays, and a later sweep clears the rest.
   */
  const clear = (name: string, r: RunRecord): boolean => {
    killTree(r.pid);
    restore(r.overlays ?? []);
    if (r.container) deleteContainer(name);
    try {
      // first: the run's environment is in it
      if (WINDOWS) remove(launchFile(name));
      remove(path.join(o.root, name));
      remove(recordFile(name));
      return true;
    } catch {
      return false;
    }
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
    fs.mkdirSync(runDir, { recursive: true });

    // a mount inside another one: laid over its place for this run, recorded before it is
    const outer = outerMounts(opts.mounts);
    const nested = opts.mounts.filter((m) => !outer.includes(m));
    const overlays: Overlay[] = nested.map((m, i) => {
      const dest = hostPath(opts.mounts, m.container)!;
      return { dest, saved: fs.existsSync(dest) ? path.join(runDir, `saved-${i}`) : null };
    });
    const record: RunRecord = {
      labels: opts.labels ?? {},
      overlays,
      ...(container ? { container } : {}),
    };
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
      p === '/tmp' || p.startsWith('/tmp/') ? tmpOf(runDir) + p.slice(4) : hostPath(opts.mounts, p);
    const limits = { ...DEFAULT_LIMITS, ...opts.limits };
    const lockedNested = nested
      .filter((m) => m.readonly)
      .map((m) => hostPath(opts.mounts, m.container)!);
    const workdir = opts.workdir ?? WORK.container;
    const cwd = where(workdir) ?? (opts.workdir ? null : tmpOf(runDir));
    if (!cwd) {
      clear(name, record);
      throw new Error(`working directory ${workdir} is not in a mount`);
    }

    let argv = ['sh', '-c', opts.script];
    let env: Record<string, string>;
    if (WINDOWS)
      ({ argv, env } = windowsRun({
        name,
        runDir,
        launchFile: launchFile(name),
        mounts: outer,
        locks: lockedNested,
        image: opts.image,
        network: opts.network,
        contained: container,
        script: opts.script,
        cwd,
        env: ({ inScript }) => ({
          ...opts.env,
          ...mountEnv(opts.mounts, (m) => inScript(where(m.container) ?? m.host)),
        }),
        nodeMaxOldSpaceMb: limits.nodeMaxOldSpaceMb,
        limits: { memoryBytes: bytesOf(limits.memory), processes: limits.pids },
        browserExecutable: o.browserExecutable,
      }));
    else
      env = {
        ...cleanEnv({
          runDir,
          seen: (h) => h,
          plan: null,
          nodeOptions: [`--max-old-space-size=${limits.nodeMaxOldSpaceMb}`],
          browserExecutable: o.browserExecutable,
        }),
        ...opts.env,
        ...mountEnv(opts.mounts, (m) => where(m.container) ?? m.host),
      };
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
        readonly: [...outer.filter((m) => m.readonly).map((m) => m.host), ...lockedNested],
        network: opts.network,
      });
      argv = ['sandbox-exec', '-p', profile, ...argv];
    }
    const [command, ...args] = argv as [string, ...string[]];
    const child = spawn(command, args, {
      cwd: WINDOWS ? o.root : cwd,
      // on Windows the launcher's: the run's own is in the launch file
      env,
      detached: !WINDOWS,
      windowsHide: true,
      stdio: [stdin, 'pipe', 'pipe'],
    });
    record.pid = child.pid;
    if (WINDOWS && child.pid) launchers.add(child.pid);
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
        if (WINDOWS && child.pid) launchers.delete(child.pid);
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
    isolation: seatbelt || container ? 'process_sandboxed' : 'process',
    // installed packages depend on the system, the CPU and node
    cacheTag: `host-${process.platform}-${process.arch}-node${process.versions.node}`,
    at(mounts, p) {
      const h = hostPath(mounts, p);
      if (!h) throw new Error(`${p} is not in a mount`);
      if (!container) return h;
      const outer = outerMounts(mounts);
      return containerPlan('at', o.root, { image: 'code', network: 'none' }, outer, []).at(h)!;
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
    killLabeled(label, value) {
      let n = 0;
      for (const [name, r] of records()) {
        if (r.labels?.[label] !== value) continue;
        if (clear(name, r)) n++;
      }
      return n;
    },
    sweepOrphans() {
      let n = 0;
      for (const [name, r] of records()) {
        if (!ownerGone(parseOwner(r.labels?.[OWNER_LABEL] ?? ''))) continue;
        if (clear(name, r)) n++;
      }
      return n;
    },
  };
}
