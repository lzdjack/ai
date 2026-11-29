// What the executor tells about its machine with each heartbeat (docs/06 §5.3a; 设置 → 执行器): system,
// size, how busy it is, the version it runs and the engine it loaded. No paths, no accounts.
import fs from 'node:fs';
import os from 'node:os';
import type { AgentRuntimePlugin, RunnerHost } from '@cloudcraft/core-protocol';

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

export function hostInfo(o: { slots: number; runtime?: AgentRuntimePlugin }): () => RunnerHost {
  const cpus = os.cpus().length;
  const engine = o.runtime
    ? {
        id: o.runtime.manifest.id,
        name: o.runtime.manifest.name,
        version: o.runtime.manifest.version,
      }
    : null;
  return () => ({
    os: SYSTEMS[process.platform] ?? process.platform,
    arch: process.arch,
    cpus,
    memory_gb: Math.round(os.totalmem() / GB),
    // the one-minute load over the cores; systems without a load average report 0
    cpu_used: share(cpus ? (os.loadavg()[0] ?? 0) / cpus : 0),
    memory_used: process.platform === 'darwin' ? null : share(1 - os.freemem() / os.totalmem()),
    slots: o.slots,
    version,
    engine,
  });
}
