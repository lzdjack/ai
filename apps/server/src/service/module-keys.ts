// The plugin permission keys registered in a workspace and the gate of each (docs/06 §12.2): decided
// from the plugin's state first (layer 0: installed, enabled, reviewed) and only then from the keys
// the user holds. Roles keep their keys while a plugin is disabled; keeping one opens nothing.
import {
  assistantToolsOf,
  extPluginOf,
  isReadKey,
  manifestKeys,
  type ActionGate,
  type HostScope,
  type ModuleState,
  type PluginManifest,
  type PluginRiskLevel,
} from '@cloudcraft/core-protocol';
import { isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { workspaceModules } from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';

export type ModuleEntity = typeof workspaceModules.$inferSelect;
export type Approved = Record<string, PluginRiskLevel>;

/** Plugin lifecycle writes and connecting one of a plugin's connectors take it. */
export const lockModules = (tx: Tx, ctx: ActorCtx) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:modules'), hashtext(${ctx.workspaceId}))`,
  );

/**
 * The manifest stored at install. A skin stored before skins gained a swatch and tokens no longer
 * fits the shape the lists answer with, and could not be applied anyway: it is left out until the
 * plugin is upgraded.
 */
export function manifestOf(m: ModuleEntity): PluginManifest {
  const manifest = m.manifestJson as PluginManifest;
  const themes = manifest.contributes?.themes;
  if (!themes || themes.every(fitsTheme)) return manifest;
  return {
    ...manifest,
    contributes: { ...manifest.contributes, themes: themes.filter(fitsTheme) },
  };
}

type Theme = NonNullable<NonNullable<PluginManifest['contributes']>['themes']>[number];
const fitsTheme = (t: Partial<Theme>) =>
  Array.isArray(t.swatch) && t.swatch.length === 2 && typeof t.tokens?.light === 'object';
export const approvedOf = (m: ModuleEntity) => m.approvedPermissions as Approved;

/** The Host API scopes in force: approved here and still asked for by the installed version. */
export const scopesOf = (m: ModuleEntity): HostScope[] =>
  (manifestOf(m).host_scopes ?? []).filter((x) => m.approvedHostScopes.includes(x));

/** Tools the global assistant may run without a card: still declared reading, for this very manifest. */
export function assistantReadsOf(m: ModuleEntity): string[] {
  const kept = m.assistantReads;
  if (kept?.manifest_sha256 !== m.manifestSha256) return [];
  return assistantToolsOf(manifestOf(m))
    .filter((c) => c.read_only && kept.tools.includes(c.name))
    .map((c) => c.name);
}

export function moduleRows(tx: Tx): Promise<ModuleEntity[]> {
  return tx.select().from(workspaceModules).where(isNull(workspaceModules.deletedAt));
}

/** Declared keys whose current risk level nobody reviewed: an upgrade added or raised them. */
export function pendingKeys(m: ModuleEntity): Set<string> {
  const approved = approvedOf(m);
  return new Set(
    [...manifestKeys(manifestOf(m))]
      .filter(([k, risk]) => !approved[k] || (risk === 'high' && approved[k] !== 'high'))
      .map(([k]) => k),
  );
}

const NO_PLUGIN: ActionGate = {
  visible: false,
  allowed: false,
  reason_code: 'PLUGIN_NOT_INSTALLED',
};

/** What holding `perms` allows with a plugin key while its plugin is in `state`. */
export function keyGate(
  state: ModuleState,
  row: ModuleEntity | null,
  key: string,
  perms: ReadonlySet<string>,
): ActionGate {
  if (!row || state === 'not_installed' || state === 'uninstalled') return NO_PLUGIN;
  // history stays readable while disabled, to whoever may still read it
  if (state === 'disabled' && !isReadKey(key))
    return { visible: true, allowed: false, reason_code: 'PLUGIN_DISABLED' };
  const registered = manifestKeys(manifestOf(row)).has(key) && !pendingKeys(row).has(key);
  const allowed = registered && perms.has(key);
  return { visible: true, allowed, reason_code: allowed ? null : 'RBAC_DENIED' };
}

/**
 * Plugin keys put on or taken off a role (06 §12.2): only reviewed keys of an enabled plugin are
 * given. A disabled plugin locks its keys as they are.
 */
export async function assertGrantable(tx: Tx, ext: { added: string[]; removed: string[] }) {
  if (!ext.added.length && !ext.removed.length) return;
  const byId = new Map((await moduleRows(tx)).map((m) => [m.moduleId, m]));
  const of = (key: string) => byId.get(extPluginOf(key)!);
  const locked = [...ext.added, ...ext.removed].filter((k) => of(k)?.status === 'disabled');
  if (locked.length) throw new ApiFailure(409, 'module.disabled', { keys: locked });
  const unknown = ext.added.filter((k) => {
    const m = of(k);
    return m?.status !== 'enabled' || !manifestKeys(manifestOf(m)).has(k);
  });
  if (unknown.length) throw new ApiFailure(400, 'role.permission_unknown', { keys: unknown });
  const pending = ext.added.filter((k) => pendingKeys(of(k)!).has(k));
  if (pending.length) throw new ApiFailure(409, 'module.review_pending', { keys: pending });
}

/** Connecting through a plugin the workspace switched off (call in the writing transaction). */
export async function assertConnectable(tx: Tx, ctx: ActorCtx, pluginId: string) {
  await lockModules(tx, ctx);
  const row = (await moduleRows(tx)).find((m) => m.moduleId === pluginId);
  if (row?.status === 'disabled') throw new ApiFailure(403, 'module.disabled');
}
