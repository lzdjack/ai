// What the executor tells about its machine with each heartbeat (docs/06 §5.3a; 设置 → 执行器): system,
// size, how busy it is and the version it runs. No paths, no accounts.
import fs from 'node:fs';
import os from 'node:os';
import type { IsolationTier, RunnerHost, RunnerHostComputers } from '@cloudcraft/core-protocol';

const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'macOS',
  linux: 'Linux',
  win32: 'Windows',
};

const { version } = JSON.parse(
  fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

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
    };
  };
}
