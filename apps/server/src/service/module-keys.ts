// The plugin permission keys registered in a workspace and the gate of each (docs/06 §12.2): decided
// from the plugin's state first (layer 0: installed, enabled, reviewed) and only then from the keys
// the user holds. Roles keep their keys while a plugin is disabled; keeping one opens nothing.
import {
  assistantToolsOf,
  pluginToolKind,
  type AlwaysAsked,
  type ModuleAiTool,
  type ModuleFlowTool,
  extPluginOf,
  isReadKey,
  extKey,
  manifestKeys,
  PERSON_SCOPES,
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
export const lockModules = (tx: Tx, ctx: Pick<ActorCtx, 'workspaceId'>) =>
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

/** The same for values that say the same: the order of keys does not count. */
export function canonical(v: unknown): string {
  const sorted = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(sorted)
      : x && typeof x === 'object'
        ? Object.fromEntries(
            Object.entries(x)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([k, y]) => [k, sorted(y)]),
          )
        : x;
  return JSON.stringify(sorted(v));
}

type Theme = NonNullable<NonNullable<PluginManifest['contributes']>['themes']>[number];
const fitsTheme = (t: Partial<Theme>) =>
  Array.isArray(t.swatch) && t.swatch.length === 2 && typeof t.tokens?.light === 'object';
export const approvedOf = (m: ModuleEntity) => m.approvedPermissions as Approved;

/** The Host API scopes in force: approved here and still asked for by the installed version. */
export const scopesOf = (m: ModuleEntity): HostScope[] =>
  (manifestOf(m).host_scopes ?? []).filter((x) => m.approvedHostScopes.includes(x));

/** Tools the global assistant may run without a card: still declared reading, for this very manifest. */
/**
 * What the AI colleague may do with each of the plugin's tools (06 §16.13): off until given. A tool that
 * no longer only reads drops from 「直接用」 to 「要确认」; tools an upgrade brought are marked.
 */
export function aiToolsOf(m: ModuleEntity): ModuleAiTool[] {
  const kept = m.aiTools;
  return assistantToolsOf(manifestOf(m)).map((c) => {
    const kind = pluginToolKind(c);
    const given = kept?.tools[c.name] ?? 'off';
    return {
      name: c.name,
      title: c.title ?? c.name,
      kind,
      mode: given === 'direct' && kind !== 'read' ? 'ask' : given,
      added: !!kept && !kept.known.includes(c.name),
    };
  });
}

type Capability = NonNullable<NonNullable<PluginManifest['contributes']>['capabilities']>[number];

/** Why a tool is asked about every time, whatever anybody ticked; null: the card may be waived. */
function alwaysAsked(m: PluginManifest, c: Capability, declared: boolean): AlwaysAsked | null {
  if (!declared) return 'undeclared';
  if (c.destructive) return 'delete';
  if (m.host_scopes?.some((x) => PERSON_SCOPES.includes(x))) return 'person';
  return c.required_permission &&
    manifestKeys(m).get(extKey(m.id, c.required_permission)) === 'high'
    ? 'high_risk'
    : null;
}

/** It has something to ask the core for during a call, so it is told where to reach the Host API. */
export function callsBack(m: ModuleEntity): boolean {
  const man = manifestOf(m);
  return scopesOf(m).length > 0 || !!man.needs?.length || !!man.item_data?.length;
}

/**
 * 「流程里免确认」 of an installed plugin (06 §12.7 第 4 条): the tools a flow's step asks about first.
 * `declared`: its service gave its manifest; of one that did not, nothing it says of its tools is taken.
 */
export function flowToolsOf(m: ModuleEntity, declared: boolean): ModuleFlowTool[] {
  const man = manifestOf(m);
  return (man.contributes?.capabilities ?? [])
    .filter((c) => c.kind !== 'event' && !c.app_only && !c.read_only)
    .map((c) => {
      const locked = alwaysAsked(man, c, declared);
      return {
        name: c.name,
        title: c.title ?? c.name,
        kind: pluginToolKind(c),
        no_confirm: !locked && m.noConfirm[c.name] === 'on',
        always_asked: locked,
        changed: !locked && m.noConfirm[c.name] === 'changed',
      };
    });
}

/** What an upgrade leaves of it: a tool that is gone is forgotten, one that changed is asked about again. */
export function noConfirmAfter(m: ModuleEntity, next: PluginManifest): ModuleEntity['noConfirm'] {
  const was = manifestOf(m);
  const of = (man: PluginManifest, name: string) => {
    const c = man.contributes?.capabilities?.find((x) => x.name === name);
    // what the tool is, and how risky the key it needs is
    return c && canonical([c, manifestKeys(man).get(extKey(man.id, c.required_permission ?? ''))]);
  };
  return Object.fromEntries(
    Object.entries(m.noConfirm)
      .filter(([name]) => of(next, name) !== undefined)
      .map(([name, state]) => [name, of(was, name) === of(next, name) ? state : 'changed']),
  );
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
