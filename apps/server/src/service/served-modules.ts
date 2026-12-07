// The one way a remote plugin's code is run (docs/06 §12.7 第 3 条, M2w-1): a call, a card or an event
// goes to the plugin's MCP service the same way, whoever maintains it — the official integrations or a
// plugin registered or taken from a market. A plugin has the manifest, keys, settings, records and Host
// API of any plugin; each call carries the settings filled for it. What the service answers is checked
// by the caller (plugin-call-service outcomeOf, plugin-view-service).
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
  type PluginViewRequest,
} from '@cloudcraft/core-protocol';
import { tr } from './i18n.ts';
import {
  mcpCall,
  McpError,
  type McpTarget,
  type RemoteTool,
  type ToolExpect,
} from './mcp-client.ts';

/** a page's data (a release's history, a week of costs) is more than a tool's answer to a person */
const ANSWER_LIMIT = 1_000_000;

/**
 * One plugin at its service: its manifest, the tool at the service of each capability, its view and
 * event tools (null: it draws no cards of its own / takes no events).
 */
export interface ServedModule {
  manifest: PluginManifest;
  tools: ReadonlyMap<string, string>;
  view: string | null;
  event: string | null;
  /**
   * what the manifest says of each tool at the service, checked before it is called (06 §12.7 第 2
   * 条); a tool not here is not checked
   */
  expects: ReadonlyMap<string, ToolExpect>;
}

/** The service, as a plugin's code is reached there for one call. */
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
    return { manifest: m, tools: byCap, view, event, expects: new Map() };
  });
}

/**
 * A plugin registered by its address or taken from a market, as its service is run: its capabilities
 * are the tools it was registered with, under the names its manifest gives them. Each is checked
 * against the manifest before it is called; whether it only reads, only where the manifest is the
 * author's own word (`declared`) — a draft takes every tool as writing.
 */
export function remoteModule(
  manifest: PluginManifest,
  tools: readonly {
    name: string;
    remote: string;
    view: boolean;
    event: boolean;
    slot?: string | null;
  }[],
  declared: boolean,
): ServedModule {
  const caps = new Map((manifest.contributes?.capabilities ?? []).map((c) => [c.name, c]));
  // a tool filling a slot is no capability: the core calls it as a connector or bound service
  const own = tools.filter((t) => !t.view && !t.event && !t.slot);
  return {
    manifest,
    tools: new Map(own.map((t) => [t.name, t.remote])),
    view: tools.find((t) => t.view)?.remote ?? null,
    event: tools.find((t) => t.event)?.remote ?? null,
    expects: new Map(
      own.flatMap((t) => {
        const c = caps.get(t.name);
        return c
          ? [
              [
                t.remote,
                {
                  schema: (c.input_schema as Record<string, unknown> | undefined) ?? null,
                  readOnly: declared ? !!c.read_only : null,
                },
              ] as const,
            ]
          : [];
      }),
    ),
  };
}

/**
 * A plugin's code at work at the service: a call, a card, an interface or an event (`error` null when
 * it answered; the answer is checked by the caller). Never throws for the service's sake, always in time.
 */
export async function runServed(
  s: Served,
  work: { call: PluginCall } | { view: PluginViewRequest } | { event: HostEvent },
  host: HostAccess,
): Promise<{ error: string | null; result?: unknown; timeout?: true }> {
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
        s.module.expects.get(tool),
      ),
    };
  } catch (e) {
    if (!(e instanceof McpError)) throw e;
    // the same words for every plugin, as people read them, with the reason a service gave when it
    // refused; a late answer is told apart by `timeout`
    return {
      error: e.reason
        ? tr('mcp.err.refused_because', { reason: e.reason })
        : tr(`mcp.err.${e.code}`),
      ...(e.code === 'timeout' ? { timeout: true } : {}),
    };
  }
}
