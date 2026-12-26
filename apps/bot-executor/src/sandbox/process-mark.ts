// Which process a pid meant when it was written down: the system gives the pid of one that ended to
// another later (docs/06 §5.3a, §16.25.1). Node builtins only: computer/wrapper.ts runs without the
// executor's loader.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

/** when a process started as `ps` says it, in UTC to the second; null when that cannot be told */
export function psStarted(pid: number): string | null {
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    timeout: 5_000,
  });
  return (r.status === 0 && r.stdout.trim()) || null;
}

/**
 * The same for as long as the process lives, another for the next one with its pid; null when that
 * cannot be told (Windows: see processStarted in windows-api.ts). On Linux it is the kernel's own count
 * since the machine started, which setting the clock does not change; and computers there have no `ps`.
 */
export function processMark(pid: number): string | null {
  if (process.platform === 'win32') return null;
  if (process.platform !== 'linux') return psStarted(pid);
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // the name, in brackets, may hold anything; the start time is the 22nd field, the 20th after it
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch {
    return null;
  }
}
