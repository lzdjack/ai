// The folders logs may be read from on this computer (docs/06 §16.23.1 第 8、9 条): a file in the executor's
// own directory that only the command here writes (logs-cli.ts). The server cannot change it, only see it.
// Empty until somebody at this computer allows a folder; read anew for every call.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allowedFolders, allowFolders } from '@cloudcraft/kernel-git/local';

export const LOG_ROOTS_FILE = 'log-roots.json';
/** as many as a heartbeat carries */
export const MAX_ROOTS = 20;

export const logRoots = (dir: string) => allowedFolders(dir, LOG_ROOTS_FILE);
export const saveLogRoots = (dir: string, roots: string[]) =>
  allowFolders(dir, roots, LOG_ROOTS_FILE);

/** the real path; the path itself while there is nothing at it */
export const realOf = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
export const within = (p: string, folder: string) =>
  p === folder || p.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);

/** where a Linux install keeps the executor's environment, its token in it (runner-install/install.sh) */
const CONFIG = '/etc/cloudcraft-runner';
/** The executor's own directories: no log is there, its keys are. */
export const ownFolders = (dir: string, dataDir: string) => [dir, dataDir, CONFIG];

/** Why a folder is never allowed, as the word its message goes by; null: it may be. */
export function refusal(folder: string, own: string[]): 'root' | 'home' | 'own' | null {
  if (path.dirname(folder) === folder) return 'root';
  const homes = [os.homedir(), '/root'].map(realOf);
  const people = ['/home', '/Users', 'C:\\Users'];
  if (homes.includes(folder) || people.includes(folder) || people.includes(path.dirname(folder)))
    return 'home';
  // nor one its own directory is in: its key would be a file like any other
  if (own.map(realOf).some((o) => within(folder, o) || within(o, folder))) return 'own';
  return null;
}

/** installed as a service on Linux, a command of its own (runner-install/install.sh) */
const COMMAND = '/usr/local/bin/cloudcraft-runner';

/** What to run on this computer to allow a folder, the folder left out. */
export function logCommand(dir: string, dataDir: string): string {
  const executor = path.resolve(import.meta.dirname, '../../../..');
  const run = path.join(executor, '..', 'run');
  if (fs.existsSync(COMMAND) && within(executor, '/usr/local/lib/cloudcraft-runner'))
    return `sudo ${path.basename(COMMAND)} logs allow`;
  if (fs.existsSync('/.dockerenv') && fs.existsSync(run))
    return `docker exec cloudcraft-runner-bot ${run} logs allow`;
  const env = {
    CC_RUNNER_DIR: dir,
    CC_DATA_DIR: dataDir,
    ...(process.env.ELECTRON_RUN_AS_NODE ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  };
  const windows = process.platform === 'win32';
  const quoted = (s: string) =>
    windows ? `'${s.replaceAll("'", "''")}'` : `'${s.replaceAll("'", `'\\''`)}'`;
  const start = fs.existsSync(run)
    ? quoted(run)
    : [
        quoted(process.execPath),
        '--import',
        quoted(import.meta.resolve('tsx')),
        quoted(path.join(executor, 'apps/bot-executor/src/logs-cli.ts')),
      ].join(' ');
  return windows
    ? `${Object.entries(env)
        .map(([k, v]) => `$env:${k}=${quoted(v)}; `)
        .join('')}& ${start} logs allow`
    : `${Object.entries(env)
        .map(([k, v]) => `${k}=${quoted(v)} `)
        .join('')}${start} logs allow`;
}
