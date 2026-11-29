// What an executor that died left on this machine (docs/06 §5.3a): its containers, round networks and
// work directories. Each carries the process that owns it; only those whose owner is gone are cleared,
// so other running executors keep theirs. Things without an owner are left alone.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const RUNNER_LABEL = 'cloudcraft.runner';
export const OWNER_LABEL = 'cloudcraft.owner';
const OWNER_FILE = '.owner';
/** `ps` derives the start time from the uptime on Linux and may be off by a second */
const START_TOLERANCE_MS = 2000;

export interface Owner {
  pid: number;
  /** when the process started (epoch ms): the system may give its pid to another one later */
  started: number;
  host: string;
}

/** When a process of this machine started; null when that cannot be told. */
function startedAt(pid: number): number | null {
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  });
  const at = r.status === 0 ? Date.parse(`${r.stdout.trim()} UTC`) : NaN;
  return Number.isNaN(at) ? null : at;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export function ownOwner(): Owner | null {
  const started = startedAt(process.pid);
  return started === null ? null : { pid: process.pid, started, host: os.hostname() };
}

export const ownerText = (o: Owner) => `${o.pid}@${o.started}@${o.host}`;

export function parseOwner(text: string): Owner | null {
  const m = /^(\d+)@(\d+)@(.+)$/.exec(text.trim());
  return m ? { pid: Number(m[1]), started: Number(m[2]), host: m[3]! } : null;
}

/** Certain that nobody owns it any more: anything else counts as still owned. */
export function ownerGone(
  o: Owner | null,
  here: {
    host: string;
    alive: (pid: number) => boolean;
    startedAt: (pid: number) => number | null;
  } = { host: os.hostname(), alive, startedAt },
): boolean {
  if (!o || o.host !== here.host) return false;
  if (!here.alive(o.pid)) return true;
  const at = here.startedAt(o.pid);
  return at !== null && Math.abs(at - o.started) > START_TOLERANCE_MS;
}

/** The work directory of this executor, marked with its owner. */
export function claimWorkRoot(workRoot: string, owner: Owner | null): void {
  fs.mkdirSync(workRoot, { recursive: true });
  if (owner) fs.writeFileSync(path.join(workRoot, OWNER_FILE), ownerText(owner));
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

/** Clears what dead executors left under `sandboxesDir` and in docker. Returns what it removed. */
export function sweepOrphans(sandboxesDir: string): { containers: number; dirs: number } {
  const containers = orphansOf(['ps', '--all', '--no-trunc']);
  if (containers.length) spawnSync('docker', ['rm', '-f', ...containers], { stdio: 'ignore' });
  const networks = orphansOf(['network', 'ls', '--no-trunc']);
  if (networks.length) spawnSync('docker', ['network', 'rm', ...networks], { stdio: 'ignore' });
  let dirs = 0;
  for (const name of fs.existsSync(sandboxesDir) ? fs.readdirSync(sandboxesDir) : []) {
    const dir = path.join(sandboxesDir, name);
    const file = path.join(dir, OWNER_FILE);
    if (!name.startsWith('runner-') || !fs.existsSync(file)) continue;
    if (!ownerGone(parseOwner(fs.readFileSync(file, 'utf8')))) continue;
    fs.rmSync(dir, { recursive: true, force: true });
    dirs += 1;
  }
  return { containers: containers.length, dirs };
}
