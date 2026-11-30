// Runs one plugin's event handler or one call of its tools in a thread of its own (docs/06 §12.3): the thread is ended when it
// takes too long, so a plugin that hangs or runs away takes nothing else with it. The thread gets no
// environment variables and no database; the plugin reaches the core over the Host API only.
import { parentPort, workerData } from 'node:worker_threads';
import type {
  HostAccess,
  HostEvent,
  PluginCall,
  PluginEntry,
  PluginViewRequest,
} from '@cloudcraft/core-protocol';

const { specifier, event, call, view, host } = workerData as {
  specifier: string;
  event?: HostEvent;
  call?: PluginCall;
  view?: PluginViewRequest;
  host: HostAccess;
};

try {
  const mod = (await import(specifier)) as { default?: PluginEntry };
  const plugin = mod.default;
  let result: unknown;
  if (view) {
    if (!plugin?.onView) throw new Error('the plugin draws no views');
    result = (await plugin.onView(view, host)) ?? null;
  } else if (call) {
    if (!plugin?.onCall) throw new Error('the plugin takes no calls');
    result = await plugin.onCall(call, host);
  } else {
    if (!plugin?.onEvent) throw new Error('the plugin handles no events');
    await plugin.onEvent(event!, host);
  }
  parentPort!.postMessage({ ok: true, result });
} catch (e) {
  parentPort!.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) });
}
