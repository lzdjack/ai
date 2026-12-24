// What an executor that died left on this machine (docs/06 §5.3a): its containers or processes, round
// networks and work directories. Each carries the process that owns it; only those whose owner is gone are cleared,
// so other running executors keep theirs. Things without an owner are left alone.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import type { Sandbox } from './sandbox.ts';
import { processStarted } from './windows-api.ts';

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
  if (process.platform === 'win32') return processStarted(pid);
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

/**
 * Clears what dead executors left under `sandboxesDir` and in the sandbox (containers, processes).
 * Returns what it removed.
 */
export function sweepOrphans(
  sandboxesDir: string,
  sandbox: Pick<Sandbox, 'sweepOrphans'>,
): { runs: number; dirs: number } {
  const runs = sandbox.sweepOrphans();
  let dirs = 0;
  for (const name of fs.existsSync(sandboxesDir) ? fs.readdirSync(sandboxesDir) : []) {
    const dir = path.join(sandboxesDir, name);
    const file = path.join(dir, OWNER_FILE);
    if (!name.startsWith('runner-') || !fs.existsSync(file)) continue;
    if (!ownerGone(parseOwner(fs.readFileSync(file, 'utf8')))) continue;
    remove(dir);
    dirs += 1;
  }
  return { runs, dirs };
}
