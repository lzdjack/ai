// Runs one plugin's event handler in a thread of its own (docs/06 §12.3): the thread is ended when it
// takes too long, so a plugin that hangs or runs away takes nothing else with it. The thread gets no
// environment variables and no database; the plugin reaches the core over the Host API only.
import { parentPort, workerData } from 'node:worker_threads';
import type { HostAccess, HostEvent, PluginEntry } from '@cloudcraft/core-protocol';

const { specifier, event, host } = workerData as {
  specifier: string;
  event: HostEvent;
  host: HostAccess;
};

try {
  const mod = (await import(specifier)) as { default?: PluginEntry };
  if (!mod.default?.onEvent) throw new Error('the plugin handles no events');
  await mod.default.onEvent(event, host);
  parentPort!.postMessage({ ok: true });
} catch (e) {
  parentPort!.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) });
}
