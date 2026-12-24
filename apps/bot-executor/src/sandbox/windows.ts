// What a run on Windows is given (docs/06 §5.3), worked out before anything is started: its drives, its
// capabilities and the access its AppContainer needs. Plain data and Windows paths only, so it is the
// same on every system; windows-launch.ts carries it out.
//
// Access goes by capability, one per directory and kind (read, write), not by container: a directory
// keeps its access list from run to run, and a run carries the capabilities of what it mounts.
import crypto from 'node:crypto';
import path from 'node:path';

const w = path.win32;

export interface Grant {
  path: string;
  sid: string;
  /** read and execute, or also change and delete */
  rights: 'RX' | 'M';
}

/** What windows-launch.ts reads. */
export interface Launch {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  /** null: as much as the computer has */
  limits: { memoryBytes: number; processes: number } | null;
  /** null: no container, the limits only */
  container: {
    name: string;
    /** letter → directory, for this run only */
    drives: Record<string, string>;
    capabilities: string[];
    grants: Grant[];
    /** inside something the run may write, but not to be written */
    locks: { path: string; sid: string }[];
  } | null;
}

/** Windows' own: out to the internet, and to the local network (a company's registry). */
const NETWORK = ['S-1-15-3-1', 'S-1-15-3-3'];

const fold = (p: string) => w.resolve(p).toLowerCase();
const within = (p: string, dir: string) => {
  const [a, b] = [fold(p), fold(dir)];
  return a === b || a.startsWith(b.endsWith('\\') ? b : `${b}\\`);
};

/** One end of a pipe the executor opened to a run (windows-channel.ts), and the capability for it. */
export interface PipeEnd {
  pipe: string;
  sid: string;
}

/** What a run is connected by; it gets a relay in front of its program (windows-relay.mjs). */
export interface RunChannel {
  /** the way out: a port in there, put for RELAY_PORT in the run's variables */
  out?: PipeEnd;
  /** the way in, to the port the run's service listens on */
  serve?: PipeEnd & { port: number };
}

/** Stands in the run's variables for the port of its way out, known only once it runs. */
export const RELAY_PORT = '{cc-relay-port}';

/** A capability of ours; anyone can work it out, only the executor can put it in a run. */
export function capabilityNamed(name: string): string {
  const h = crypto.createHash('sha256').update(`cloudcraft ${name}`).digest();
  return `S-1-15-3-1024-${Array.from({ length: 8 }, (_, i) => h.readUInt32LE(i * 4)).join('-')}`;
}

/** The capability that opens `dir`. */
export const capabilityOf = (dir: string, rights: Grant['rights']) =>
  capabilityNamed(`${rights} ${fold(dir)}`);

/** '3g', '512m' (as docker takes them) in bytes */
export function bytesOf(size: string): number {
  const m = /^(\d+(?:\.\d+)?)([bkmg]?)$/i.exec(size.trim());
  if (!m) throw new Error(`not a size: ${size}`);
  return Math.floor(
    Number(m[1]) * 1024 ** ['b', 'k', 'm', 'g'].indexOf((m[2] || 'b').toLowerCase()),
  );
}

export interface ContainerDir {
  /** what it is to the run: a container path, or a name of ours; decides the letter */
  id: string;
  host: string;
  writable: boolean;
}

const FIXED: Record<string, string> = { '/work': 'W', '/out': 'O', '/src': 'S', run: 'T' };
const POOL = 'DEFGHIJKLMNPQRUVXYZ';

/**
 * A letter for each directory. The workspace and the dependency caches keep theirs through a round,
 * whatever else a run mounts, as pnpm writes the paths it installed under into node_modules: known
 * ones have their own, the caches (the same ones in every run after the install) go first among the
 * others, each from the place its id gives. `taken`: letters the run needs as they are.
 */
export function letters(ids: string[], taken: Iterable<string>): Map<string, string> {
  const used = new Set([...taken].map((x) => x.toUpperCase()));
  const out = new Map<string, string>();
  const give = (id: string, x: string) => {
    used.add(x);
    out.set(id, x);
  };
  for (const id of ids) if (FIXED[id] && !used.has(FIXED[id])) give(id, FIXED[id]);
  const cache = (id: string) => (id.startsWith('/deps/') ? 0 : 1);
  const rest = ids.filter((x) => !out.has(x));
  for (const id of rest.sort((x, y) => cache(x) - cache(y) || (x < y ? -1 : 1))) {
    const from = crypto.createHash('sha256').update(id).digest().readUInt32LE(0) % POOL.length;
    const free = [...POOL.slice(from), ...POOL.slice(0, from)].find((x) => !used.has(x));
    if (!free) throw new Error('more directories than drive letters');
    give(id, free);
  }
  return out;
}

/** The letters of the system's own directories and of the disks the run's directories are on. */
const lettersOf = (dirs: string[]) =>
  dirs.flatMap((d) => /^([a-z]):/i.exec(d)?.[1]?.toUpperCase() ?? []);

/**
 * The directory a command's own files are in, from where its program is: `…\bin`, `…\cmd` and Git's
 * `…\ucrt64\bin` belong to the directory above. Never the user's home or anything above it: then
 * only the program's directory.
 */
export function toolDir(program: string, home: string): string {
  const dir = w.dirname(program);
  let root = dir;
  if (/^(bin|cmd)$/i.test(w.basename(root))) root = w.dirname(root);
  if (/^(ucrt64|mingw64|clangarm64|usr)$/i.test(w.basename(root))) root = w.dirname(root);
  return within(home, root) || w.dirname(root) === root ? dir : root;
}

export interface ContainerPlan {
  /** where a path of the host is as the run sees it; null: not given to it */
  at(host: string): string | null;
  path: string;
  container: NonNullable<Launch['container']>;
}

export function planContainer(o: {
  name: string;
  dirs: ContainerDir[];
  /** programs the steps call, where they are */
  programs: string[];
  /** SystemRoot, the program directories: open to every app, and left where they are */
  system: string[];
  home: string;
  path: string;
  locks: string[];
  network: boolean;
  /** capabilities besides those of its directories (the pipes it is connected by) */
  more?: string[];
}): ContainerPlan {
  const natural = (p: string) => o.system.some((s) => within(p, s));
  const tools: string[] = [];
  for (const dir of o.programs.filter((p) => !natural(p)).map((p) => toolDir(p, o.home)))
    if (!tools.some((t) => within(dir, t))) {
      tools.splice(0, tools.length, ...tools.filter((t) => !within(t, dir)), dir);
    }
  const dirs: ContainerDir[] = [
    ...o.dirs,
    ...tools.map((host) => ({ id: `tool ${fold(host)}`, host, writable: false })),
  ];
  const letter = letters(
    dirs.map((d) => d.id),
    lettersOf([...o.system, ...dirs.map((d) => d.host)]),
  );
  const drives = Object.fromEntries(dirs.map((d) => [letter.get(d.id)!, w.resolve(d.host)]));

  const at = (host: string) => {
    let best: ContainerDir | null = null;
    for (const d of dirs)
      if (within(host, d.host) && (!best || fold(d.host).length > fold(best.host).length)) best = d;
    if (best)
      return `${letter.get(best.id)}:\\${w.relative(w.resolve(best.host), w.resolve(host))}`;
    return natural(host) ? w.resolve(host) : null;
  };
  const grants = dirs.map((d): Grant => {
    const rights = d.writable ? 'M' : 'RX';
    return { path: w.resolve(d.host), sid: capabilityOf(d.host, rights), rights };
  });
  return {
    at,
    // directories the run cannot read are of no use on its PATH
    path: [
      ...new Set(
        o.path
          .split(';')
          .filter((p) => w.isAbsolute(p))
          .flatMap((p) => at(p) ?? []),
      ),
    ].join(';'),
    container: {
      name: o.name,
      drives,
      capabilities: [
        ...new Set(grants.map((g) => g.sid)),
        ...(o.more ?? []),
        ...(o.network ? NETWORK : []),
      ],
      grants,
      locks: o.locks.flatMap((p) => {
        const d = dirs.find((x) => x.writable && within(p, x.host));
        return d ? [{ path: w.resolve(p), sid: capabilityOf(d.host, 'M') }] : [];
      }),
    },
  };
}

/** A path as a script gets it: sh and the programs it calls all take forward slashes. */
export const forScript = (p: string) => p.replaceAll('\\', '/');

/**
 * The sh that runs the scripts: busybox-w32 as its author builds it, a plain Windows program; else, for
 * runs that are not contained, Git's own, which emulates Unix and does not start in an AppContainer.
 * Never the BusyBox of Git for Windows (MinGit-busybox): it reaches no file by a relative path at the
 * top of a drive, which a run's folder is, and ends at `CDPATH=`, which every command pnpm installs says.
 */
export function findShell(
  busybox: string | null,
  git: string | null,
  sh: string | null,
  exists: (p: string) => boolean,
): string[] | null {
  // -X: the variables it was started with keep their backslashes, which it would turn into slashes
  if (busybox) return [busybox, 'sh', '-X'];
  const root = git ? toolDir(git, w.parse(git).root) : null;
  const plain = [
    ...(sh ? [sh] : []),
    ...(root ? [w.join(root, 'usr', 'bin', 'sh.exe'), w.join(root, 'bin', 'sh.exe')] : []),
  ].find(exists);
  return plain ? [plain] : null;
}
