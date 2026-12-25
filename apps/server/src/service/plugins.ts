// Connectors (docs/06 §12.5, §12.7 第 6 条): the core runs no plugin code of its own. Its own Git and
// command release are always there, the same for every workspace; every other connector type is one a
// plugin installed in the workspace declares (workspace-connectors.ts `connectorsIn`), its plugins
// coming from a market like any (the deployment's own included, preset-market-service.ts).
import { kernelCommand, kernelGit } from '@cloudcraft/kernel-git';
import {
  isCodeSource,
  isReleaseProvider,
  isTicketSource,
  type CodeSourceConnector,
  type ConnectorPlugin,
  type ReleaseProviderConnector,
  type TicketSourceConnector,
} from '@cloudcraft/core-protocol';
import { ApiFailure } from './errors.ts';
import { kernelLocal } from './local-folders.ts';

/**
 * The deployment's own connectors, the same for every workspace: the core's Git, command release and
 * local folders (M3k).
 */
export type ConnectorRegistry = Map<string, ConnectorPlugin>;
/** The connectors one workspace can use, by connector type id. */
export type Connectors = ReadonlyMap<string, ConnectorPlugin>;

export function kernelConnectors(): ConnectorRegistry {
  return new Map([kernelGit(), kernelCommand(), kernelLocal()].map((k) => [k.manifest.id, k]));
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

/** Whether 「AI 能看哪些代码」 can be set on it: by what the connector can do, never by which one it is. */
export function listsRepos(reg: Connectors, pluginId: string): boolean {
  const p = reg.get(pluginId);
  return !!p && isCodeSource(p) && p.listsRepos === true;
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
