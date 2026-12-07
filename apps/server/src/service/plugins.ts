// Plugins on offer (docs/06 §12, §12.5): the core runs no plugin code of its own (M2u-4). Its own Git and
// command release are always there; every other connector and every plugin with code comes from the
// official integrations service (CC_INTEGRATIONS_MCP_URL). Only declarative theme plugins are still
// read here (CC_THEME_PLUGINS): their manifest, nothing to run. What a workspace has installed is
// projected from workspace_modules (module-service.ts). Plugins are told apart by manifest only.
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
  type ConnectorType,
  type ReleaseProviderConnector,
  type TicketSourceConnector,
} from '@cloudcraft/core-protocol';
import { ApiFailure } from './errors.ts';
import type { McpTarget } from './mcp-client.ts';
import { serviceCatalog } from './service-connectors.ts';
import type { ServedModule } from './served-modules.ts';

/**
 * The deployment's own connectors, the same for every workspace: the core's Git and command release
 * and, until M2w-4, the integrations service's connector types. A workspace has these and the types
 * its enabled plugins declare (workspace-connectors.ts `connectorsIn`).
 */
export type ConnectorRegistry = Map<string, ConnectorPlugin>;
/** The connectors one workspace can use, by connector type id. */
export type Connectors = ReadonlyMap<string, ConnectorPlugin>;

/** The official integrations service (06 §12.5): one for every workspace, set by deployment. */
export interface IntegrationsService {
  target: McpTarget;
  timeoutMs: number;
  /** the plugins it serves whole, by id (M2u-3b) */
  modules: ReadonlyMap<string, ServedModule>;
  /** its connector types, by id: each is a plugin of the market with that one type */
  types: ReadonlyMap<string, ConnectorType>;
}

/** Reads the service's catalog; it may still be starting next to the server. */
export async function loadService(
  target: McpTarget,
  timeoutMs: number,
): Promise<{ service: IntegrationsService; connectors: ConnectorPlugin[] }> {
  for (let i = 0; ; i++)
    try {
      const got = await serviceCatalog(target, timeoutMs);
      return {
        service: {
          target,
          timeoutMs,
          modules: new Map(got.modules.map((m) => [m.manifest.id, m])),
          types: new Map(got.types.map((t) => [t.id, t])),
        },
        connectors: got.connectors,
      };
    } catch (e) {
      if (i >= 9)
        throw new Error(`the integrations service at ${target.url} is not there`, { cause: e });
      await new Promise((r) => setTimeout(r, 1000));
    }
}

/** The core's own Git and command release, and the connector types of the integrations service. */
export function loadConnectors(served: ConnectorPlugin[] = []): ConnectorRegistry {
  const reg: ConnectorRegistry = new Map();
  for (const k of [kernelGit(), kernelCommand()]) reg.set(k.manifest.id, k);
  for (const p of served) {
    if (isKernelConnector(p.manifest.id)) continue;
    reg.set(p.manifest.id, p);
  }
  return reg;
}

/** Plugins other than connectors, by id: their manifests as offered to workspaces. */
export type ModuleManifests = Map<string, PluginManifest>;

/**
 * The theme plugins named in config (a manifest as default export, contributing themes only; nothing
 * of theirs runs), then the plugins the integrations service serves.
 */
export async function loadModules(
  themes: string[],
  service?: IntegrationsService | null,
): Promise<ModuleManifests> {
  const out: ModuleManifests = new Map();
  for (const s of themes) {
    const mod = (await import(s)) as { default?: Record<string, unknown> };
    const parsed = parseManifest(mod.default?.manifest);
    if (!parsed.ok)
      throw new Error(`${s} has an invalid plugin manifest: ${JSON.stringify(parsed.issues)}`);
    const m = parsed.manifest;
    const other = Object.keys(m.contributes ?? {}).filter((k) => k !== 'themes');
    const code = Object.keys(mod.default ?? {}).filter((k) => k !== 'manifest');
    if (!m.contributes?.themes?.length || other.length || code.length)
      throw new Error(
        `${s} is not a theme plugin: only themes are loaded here, a plugin with more is served by the integrations service`,
      );
    out.set(m.id, m);
  }
  for (const [id, m] of service?.modules ?? []) out.set(id, m.manifest);
  return out;
}

/**
 * Connector plugins seen as plugins: their connector type as their one contribution, no permissions of
 * their own.
 */
const BUILTIN_VERSION = '1.0.0';
export function catalogOf(
  connectors: ConnectorRegistry,
  modules?: ModuleManifests,
  types?: ReadonlyMap<string, ConnectorType>,
) {
  const out: ModuleManifests = new Map();
  for (const p of connectors.values()) {
    // the core's own are no plugins: nothing to install, disable or remove
    if (isKernelConnector(p.manifest.id)) continue;
    out.set(p.manifest.id, {
      id: p.manifest.id,
      name: p.manifest.name,
      version: BUILTIN_VERSION,
      ...(p.manifest.icon ? { icon: p.manifest.icon } : {}),
      contributes: {
        connectors: [types?.get(p.manifest.id) ?? { category: p.manifest.category }],
      },
      ...(p.manifest.recommend ? { recommend: p.manifest.recommend } : {}),
    });
  }
  for (const m of modules?.values() ?? []) out.set(m.id, m);
  return out;
}

export function connectorOf(reg: Connectors, pluginId: string): ConnectorPlugin {
  const p = reg.get(pluginId);
  if (!p) throw new ApiFailure(400, 'connector.plugin_not_installed', { plugin_id: pluginId });
  return p;
}

export function codeSourceOf(reg: Connectors, pluginId: string): CodeSourceConnector {
  const p = connectorOf(reg, pluginId);
  if (!isCodeSource(p))
    throw new ApiFailure(400, 'connector.not_code_source', { plugin_id: pluginId });
  return p;
}

export function releaseProviderOf(reg: Connectors, pluginId: string): ReleaseProviderConnector {
  const p = connectorOf(reg, pluginId);
  if (!isReleaseProvider(p))
    throw new ApiFailure(400, 'connector.not_release_provider', { plugin_id: pluginId });
  return p;
}

export function ticketSourceOf(reg: Connectors, pluginId: string): TicketSourceConnector {
  const p = connectorOf(reg, pluginId);
  if (!isTicketSource(p))
    throw new ApiFailure(400, 'connector.not_ticket_source', { plugin_id: pluginId });
  return p;
}
