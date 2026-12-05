// Plugins the official integrations serve whole (docs/06 §12.5, M2u-3b; contract: slot-contract
// modules.ts): 紧急回滚 and Token 费用 run in the service, the core loads no plugin code of its own
// (M2u-4). A served plugin has the manifest, keys, settings, records and Host API of any plugin; each
// call, card, interface and event goes over MCP. What the service answers is checked by the caller
// (plugin-call-service outcomeOf, plugin-view-service).
import {
  APP_HOST_META,
  CALL_META,
  EVENT_META,
  VIEW_META,
  parseManifest,
  type HostAccess,
  type HostEvent,
  type PluginCall,
  type PluginManifest,
  type PluginResourceRequest,
  type PluginViewRequest,
} from '@cloudcraft/core-protocol';
import { mcpCall, McpError, mcpResource, type McpTarget, type RemoteTool } from './mcp-client.ts';

/** a page's data (a release's history, a week of costs) is more than a tool's answer to a person */
const ANSWER_LIMIT = 1_000_000;

/** One plugin of the service: its manifest, the tool of each capability, its view and event tools. */
export interface ServedModule {
  manifest: PluginManifest;
  tools: ReadonlyMap<string, string>;
  view: string | null;
  event: string | null;
}

/** The service, as a plugin's code is reached there. */
export interface Served {
  target: McpTarget;
  timeoutMs: number;
  module: ServedModule;
}

/**
 * The catalog's plugins, each checked as any plugin's manifest is; every capability needs its tool, a
 * card view the view tool and a subscribed event the event tool.
 */
export function servedModules(raw: unknown[], tools: RemoteTool[]): ServedModule[] {
  return raw.map((x) => {
    const parsed = parseManifest(x);
    if (!parsed.ok)
      throw new Error(
        `the integrations service has an invalid plugin: ${JSON.stringify(parsed.issues)}`,
      );
    const m = parsed.manifest;
    const own = tools.filter((t) => t.module === m.id);
    const byCap = new Map(
      own.flatMap((t) => (t.capability ? [[t.capability, t.name] as const] : [])),
    );
    const caps = m.contributes?.capabilities ?? [];
    const event = own.find((t) => t.event)?.name ?? null;
    if (!event && caps.some((c) => c.kind === 'event'))
      throw new Error(`${m.id}: it subscribes to events but has no event tool`);
    const missing = caps.filter((c) => c.kind !== 'event' && !byCap.has(c.name)).map((c) => c.name);
    if (missing.length) throw new Error(`${m.id}: no tool for ${missing.join(', ')}`);
    const view = own.find((t) => t.view)?.name ?? null;
    if (!view && (m.contributes?.views ?? []).some((v) => !v.ui))
      throw new Error(`${m.id}: its cards have no view tool`);
    return { manifest: m, tools: byCap, view, event };
  });
}

/**
 * A plugin's code at work at the service: a call, a card, an interface or an event (`error` null when
 * it answered; the answer is checked by the caller). Never throws for the service's sake, always in time.
 */
export async function runServed(
  s: Served,
  work:
    | { call: PluginCall }
    | { view: PluginViewRequest }
    | { resource: PluginResourceRequest }
    | { event: HostEvent },
  host: HostAccess,
): Promise<{ error: string | null; result?: unknown }> {
  try {
    if ('event' in work) {
      if (!s.module.event) return { error: 'the plugin takes no events' };
      const r = await mcpCall(
        s.target,
        s.timeoutMs,
        s.module.event,
        {},
        {
          [APP_HOST_META]: host,
          [EVENT_META]: work.event,
        },
      );
      if (r.isError) return { error: r.content.map((c) => c.text).join('\n') || 'refused' };
      return { error: null };
    }
    if ('resource' in work) {
      const c = await mcpResource(s.target, s.timeoutMs, work.resource.uri);
      return c ? { error: null, result: c } : { error: 'the service has no such interface' };
    }
    if ('view' in work) {
      if (!s.module.view) return { error: 'the plugin draws no cards' };
      const r = await mcpCall(
        s.target,
        s.timeoutMs,
        s.module.view,
        {},
        {
          [APP_HOST_META]: host,
          [VIEW_META]: work.view,
        },
        ANSWER_LIMIT,
      );
      if (r.isError) return { error: r.content.map((c) => c.text).join('\n') || 'no card' };
      return { error: null, result: (r.structuredContent?.card as unknown) ?? null };
    }
    const tool = s.module.tools.get(work.call.tool);
    if (!tool) return { error: 'capability.not_found' };
    return {
      error: null,
      result: await mcpCall(
        s.target,
        s.timeoutMs,
        tool,
        work.call.arguments,
        {
          [APP_HOST_META]: host,
          [CALL_META]: work.call,
        },
        ANSWER_LIMIT,
      ),
    };
  } catch (e) {
    if (!(e instanceof McpError)) throw e;
    // callers tell a late answer by these words (plugin-view-service TIMEOUT)
    if (e.code === 'timeout') return { error: `no answer within ${s.timeoutMs} ms` };
    return { error: `the integrations service: ${e.message}` };
  }
}
