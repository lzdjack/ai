// Built-in plugin provider (docs/06 §12, §13; StaticBuiltinPluginProvider): plugins are loaded by
// module name from config, never imported statically by core code. M1 ships connector-gitlab (code
// source) and connector-tita-apollo (release provider), P7 connector-jira (ticket source); other
// plugins come with a manifest (06 §12.2). What a workspace has installed is projected from
// workspace_modules (module-service.ts). Plugins are told apart by manifest.category only.
import { kernelCommand, kernelGit } from '@cloudcraft/kernel-git';
import {
  isKernelConnector,
  parseManifest,
  type PluginManifest,
  isCodeSource,
  isReleaseProvider,
  isTicketSource,
  type CodeSourceConnector,
  type ConnectorPlugin,
  type ReleaseProviderConnector,
  type TicketSourceConnector,
} from '@cloudcraft/core-protocol';
import { ApiFailure } from './errors.ts';
import type { McpTarget } from './mcp-client.ts';
import { serviceConnectors } from './service-connectors.ts';

export type ConnectorRegistry = Map<string, ConnectorPlugin>;

/**
 * The core's own Git and command release are always there (06 §12.5); plugins come on top, and the
 * connector types of the official integrations service over them (same ids: connectors made with the
 * in-process plugin keep working).
 */
export async function loadConnectors(
  specifiers: string[],
  service?: { target: McpTarget; timeoutMs: number } | null,
): Promise<ConnectorRegistry> {
  const reg: ConnectorRegistry = new Map();
  for (const k of [kernelGit(), kernelCommand()]) reg.set(k.manifest.id, k);
  for (const s of specifiers) {
    const mod = (await import(s)) as { default?: ConnectorPlugin };
    const p = mod.default;
    if (!p?.manifest?.id || typeof p.verify !== 'function')
      throw new Error(`${s} is not a connector plugin (a connector as default export)`);
    reg.set(p.manifest.id, p);
  }
  if (service) {
    let got: ConnectorPlugin[] | null = null;
    // the service may still be starting next to the server
    for (let i = 0; !got; i++)
      try {
        got = await serviceConnectors(service.target, service.timeoutMs);
      } catch (e) {
        if (i >= 9)
          throw new Error(`the integrations service at ${service.target.url} is not there`, {
            cause: e,
          });
        await new Promise((r) => setTimeout(r, 1000));
      }
    for (const p of got) {
      if (isKernelConnector(p.manifest.id)) continue;
      reg.set(p.manifest.id, p);
    }
  }
  return reg;
}

/** Plugins other than connectors, by id: their manifests as offered to workspaces. */
export type ModuleManifests = Map<string, PluginManifest>;

/** What is loaded: the manifests on offer, and where each plugin's code is (its event handler). */
export interface LoadedModules {
  manifests: ModuleManifests;
  entries: Map<string, string>;
}

export async function loadModules(specifiers: string[]): Promise<LoadedModules> {
  const out: LoadedModules = { manifests: new Map(), entries: new Map() };
  for (const s of specifiers) {
    const mod = (await import(s)) as { default?: { manifest?: unknown } };
    const parsed = parseManifest(mod.default?.manifest);
    if (!parsed.ok)
      throw new Error(`${s} has an invalid plugin manifest: ${JSON.stringify(parsed.issues)}`);
    out.manifests.set(parsed.manifest.id, parsed.manifest);
    out.entries.set(parsed.manifest.id, s);
  }
  return out;
}

/** Connector plugins seen as plugins: one `connectors` contribution, no permissions of their own. */
const BUILTIN_VERSION = '1.0.0';
export function catalogOf(connectors: ConnectorRegistry, modules?: ModuleManifests) {
  const out: ModuleManifests = new Map();
  for (const p of connectors.values()) {
    // the core's own are no plugins: nothing to install, disable or remove
    if (isKernelConnector(p.manifest.id)) continue;
    out.set(p.manifest.id, {
      id: p.manifest.id,
      name: p.manifest.name,
      version: BUILTIN_VERSION,
      ...(p.manifest.icon ? { icon: p.manifest.icon } : {}),
      contributes: { connectors: [{ category: p.manifest.category }] },
    });
  }
  for (const m of modules?.values() ?? []) out.set(m.id, m);
  return out;
}

export function connectorOf(reg: ConnectorRegistry, pluginId: string): ConnectorPlugin {
  const p = reg.get(pluginId);
  if (!p) throw new ApiFailure(400, 'connector.plugin_not_installed', { plugin_id: pluginId });
  return p;
}

export function codeSourceOf(reg: ConnectorRegistry, pluginId: string): CodeSourceConnector {
  const p = connectorOf(reg, pluginId);
  if (!isCodeSource(p))
    throw new ApiFailure(400, 'connector.not_code_source', { plugin_id: pluginId });
  return p;
}

export function releaseProviderOf(
  reg: ConnectorRegistry,
  pluginId: string,
): ReleaseProviderConnector {
  const p = connectorOf(reg, pluginId);
  if (!isReleaseProvider(p))
    throw new ApiFailure(400, 'connector.not_release_provider', { plugin_id: pluginId });
  return p;
}

export function ticketSourceOf(reg: ConnectorRegistry, pluginId: string): TicketSourceConnector {
  const p = connectorOf(reg, pluginId);
  if (!isTicketSource(p))
    throw new ApiFailure(400, 'connector.not_ticket_source', { plugin_id: pluginId });
  return p;
}
