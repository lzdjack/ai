// The connectors a workspace can use (docs/06 §12.7 第 6 条, M2w-3): the deployment's own (the core's Git
// and command release, the integrations service's types until M2w-4) and the connector types its
// enabled plugins declare in `contributes.connectors`. Read for each request, never built once at
// start: what a workspace installs, disables or upgrades shows at its next call. A plugin's connector
// calls go to its service like any call of it, with a credential signed for the plugin and workspace.
import {
  connectorTypesOf,
  isCodeSource,
  KERNEL_GIT,
  type ConnectorManifest,
  type PluginManifest,
} from '@cloudcraft/core-protocol';
import type { ActorCtx, Tx } from '../db/client.ts';
import { currentWorkspace, installedRows, mcpOf, signedTarget } from './custom-plugins.ts';
import { ApiFailure } from './errors.ts';
import { lockModules, moduleRows } from './module-keys.ts';
import { kernelConnectors, type ConnectorRegistry, type Connectors } from './plugins.ts';
import { keyHolders, sealedGit } from './sealed-git.ts';
import { liveWorkspaceKey } from './secrets.ts';
import { typeConnectors } from './service-connectors.ts';

/** how long a plugin's service may take for one slot (a page of reports is large) */
const SLOT_TIMEOUT_MS = 120_000;

export interface ConnectorSources {
  masterKey: Buffer;
  connectors: ConnectorRegistry;
  /** how long one call of a plugin's connector may take (default 120 s) */
  connectorTimeoutMs?: number;
}

/** The enabled plugins that may bring connector types. */
async function connectorPlugins(tx: Tx) {
  const enabled = new Set(
    (await moduleRows(tx)).filter((m) => m.status === 'enabled').map((m) => m.moduleId),
  );
  return (await installedRows(tx)).filter(
    (r) => r.kind === 'mcp' && enabled.has(r.moduleId) && mcpOf(r).declared,
  );
}

/** What each connector type says of itself, for whoever does not call one (no master key needed). */
export async function connectorManifests(
  tx: Tx,
  own: Connectors,
): Promise<Map<string, Pick<ConnectorManifest, 'capabilities'>>> {
  const out = new Map<string, Pick<ConnectorManifest, 'capabilities'>>(
    (await connectorPlugins(tx)).flatMap((r) =>
      connectorTypesOf(r.manifestJson as PluginManifest).map((t) => [t.id, t] as const),
    ),
  );
  for (const [id, p] of own) out.set(id, p.manifest);
  return out;
}

/**
 * This workspace's connectors (the transaction's): a type the deployment has wins over a plugin's of
 * the same id. A plugin's types count only while it is enabled and its manifest is its author's word
 * (a draft declares none).
 */
export async function connectorsIn(tx: Tx, s: ConnectorSources): Promise<Connectors> {
  const out = new Map(s.connectors);
  // 数据加密 on: the core's Git opens a sealed token on an executor holding the workspace key
  const key = await liveWorkspaceKey(tx);
  const git = out.get(KERNEL_GIT);
  if (key && git && isCodeSource(git))
    out.set(KERNEL_GIT, sealedGit(git, await keyHolders(tx, key.id)));
  const rows = await connectorPlugins(tx);
  if (!rows.length) return out;
  const ws = await currentWorkspace(tx);
  for (const r of rows) {
    const types = connectorTypesOf(r.manifestJson as PluginManifest);
    if (!types.length) continue;
    const spec = mcpOf(r);
    const reach = () => signedTarget(s.masterKey, ws, r.moduleId, spec, r.workspaceId, null);
    const tools = spec.tools.map((t) => ({ name: t.remote, slot: t.slot, connector: t.connector }));
    for (const p of typeConnectors(types, tools, reach, s.connectorTimeoutMs ?? SLOT_TIMEOUT_MS))
      if (!out.has(p.manifest.id)) out.set(p.manifest.id, p);
  }
  return out;
}

/** 只看装了哪几种连接器、各要填什么，不去连它们，所以用不到主密钥 */
export const typesIn = (tx: Tx, connectors: ConnectorRegistry = kernelConnectors()) =>
  connectorsIn(tx, { masterKey: Buffer.alloc(0), connectors });

/** The plugin each of the workspace's connector types belongs to: itself for a deployment's own. */
export async function typeOwners(tx: Tx): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const r of await installedRows(tx))
    for (const t of connectorTypesOf(r.manifestJson as PluginManifest)) out.set(t.id, r.moduleId);
  return out;
}

/**
 * Connecting through a connector type whose plugin the workspace switched off. In the writing
 * transaction (`ctx`), the plugins' states are locked until it ends.
 */
export async function assertConnectable(tx: Tx, typeId: string, ctx?: ActorCtx) {
  if (ctx) await lockModules(tx, ctx);
  const owner = (await typeOwners(tx)).get(typeId) ?? typeId;
  const row = (await moduleRows(tx)).find((m) => m.moduleId === owner);
  if (row?.status === 'disabled') throw new ApiFailure(403, 'module.disabled');
}
