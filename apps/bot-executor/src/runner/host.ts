// What the executor tells about its machine with each heartbeat (docs/06 §5.3a; 设置 → 执行器): system,
// size, how busy it is and the version it runs. No accounts, and no paths but the folders somebody there let
// logs be read from.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IsolationTier, RunnerHost, RunnerHostComputers } from '@cloudcraft/core-protocol';

const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'macOS',
  linux: 'Linux',
  win32: 'Windows',
};

/**
 * Which build this is: the VERSION of the package it runs from (the commit it was packed from, beside
 * its executor/ directory: tools/runner/pack.mjs, apps/desktop/package.mjs), or `dev-<commit>` from a
 * checkout. Read once: the code that runs is the one it started with.
 */
function buildVersion(): string {
  const root = path.resolve(import.meta.dirname, '../../../..');
  if (!fs.existsSync(path.join(root, '.git'))) {
    const file = path.join(root, '..', 'VERSION');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : 'dev';
  }
  try {
    const commit = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return `dev-${commit.trim()}`;
  } catch {
    return 'dev';
  }
}
const version = buildVersion();

const GB = 1024 ** 3;
const share = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;

/** Share of memory in use; null where the system does not tell (macOS counts its file cache as used). */
export const memoryUsed = () =>
  process.platform === 'darwin' ? null : share(1 - os.freemem() / os.totalmem());

export function hostInfo(o: {
  slots: number;
  /** null: no sandbox (the release executor) */
  isolation: IsolationTier | null;
  /** AI 同事电脑在这台机器上的能力与默认容量（AC8c） */
  computers?: () => RunnerHostComputers | undefined;
  /** folders logs may be read from, and what to run here to allow one (log-roots.ts) */
  logs?: { roots(): string[]; command: string };
}): () => RunnerHost {
  const cpus = os.cpus().length;
  return () => {
    const computers = o.computers?.();
    return {
      os: SYSTEMS[process.platform] ?? process.platform,
      arch: process.arch,
      cpus,
      memory_gb: Math.round(os.totalmem() / GB),
      // the one-minute load over the cores; systems without a load average report 0
      cpu_used: share(cpus ? (os.loadavg()[0] ?? 0) / cpus : 0),
      memory_used: memoryUsed(),
      slots: o.slots,
      isolation: o.isolation,
      version,
      ...(computers ? { computers } : {}),
      ...(o.logs
        ? {
            // never more than the heartbeat takes
            log_roots: o.logs
              .roots()
              .filter((r) => r.length <= 500)
              .slice(0, 20),
            ...(o.logs.command.length <= 500 ? { log_command: o.logs.command } : {}),
          }
        : {}),
    };
  };
}
