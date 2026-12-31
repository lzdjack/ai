// Plugins in a workspace (docs/06 §12.2): the market's packages seen through workspace_modules, the
// four-state lifecycle, upgrades held for review, and a plugin's own records (module_records). New
// keys are granted to no role; uninstalling takes the grants away and keeps a snapshot, from which a
// reinstall puts back the deny rules only. Every change of authorisation is recorded as
// events(security_audit) in the same transaction. Lifecycle writes take cc:modules and cc:roles.
import { breaksOf, dropLinks, linksOf, placesOf, usedBy } from './plugin-links.ts';
import { resumeSteps, waitsFor } from './plugin-waits.ts';
import {
  assistantToolsOf,
  extKey,
  isReadKey,
  manifestKeys,
  moduleKinds,
  MODULE_GROUPS,
  reviewOf,
  secretFieldsOf,
  SEALED,
  isSealed,
  type AddModuleRecordRequest,
  type CredentialEnvelope,
  type ApproveModulePermissionsRequest,
  type HostScope,
  type InstallModuleRequest,
  type ModuleExecutorList,
  type ModuleFilter,
  type ModuleGroup,
  type ModuleList,
  type ModuleListQuery,
  type ModuleRecordList,
  type ModuleRecordQuery,
  type ModuleRecordRow,
  type ModuleOrigin,
  type ModuleRow,
  type ModuleState,
  type PluginManifest,
  type RecommendedModule,
  type RecommendedModuleList,
  type SetAiToolsRequest,
  type SetNoConfirmRequest,
  type SetInstallPolicyRequest,
  type SetModuleStateRequest,
  type SetModuleRuntimeRequest,
  type RunBy,
  type UpgradeModuleRequest,
  CALL_LIMIT_DEFAULTS,
  executorDeployable,
} from '@cloudcraft/core-protocol';
import { addressKind } from '@cloudcraft/egress-net';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import net from 'node:net';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  connectors,
  moduleRecords,
  moduleUserInstalls,
  roleBindings,
  roles,
  tickets,
  workspaceModules,
  pluginMarkets,
  runners,
  secretItems,
} from '../db/schema/index.ts';
import { insertRow, recordEvent, softDelete, updateRow } from '../db/write.ts';
import { sha256 } from './auth-crypto.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { tr, type Locale } from './i18n.ts';
import { gate, inWorkspace, permissionsOf, rolePermissions } from './iam-service.ts';
import {
  approvedOf,
  aiToolsOf,
  canonical,
  flowToolsOf,
  noConfirmAfter,
  keyGate,
  lockModules,
  manifestOf,
  moduleRows,
  pendingKeys,
  scopesOf,
  type Approved,
  type ModuleEntity,
} from './module-keys.ts';
import {
  assertPolicy,
  EVERYBODY,
  forMe,
  named,
  personOf,
  policyOf,
  type Person,
} from './install-policy.ts';
import { recordPage, wireRecord } from './module-records.ts';
import { saveSettingsIn, unfilled, type SealedFields } from './plugin-settings-service.ts';
import { bumpEpoch } from './org-service.ts';
import { mcpUrlAllowed } from './mcp-client.ts';
import { credentialOf, secretColumns, type SecretColumns } from './secrets.ts';
import { executorsSeen, pluginExecutors } from '../repo/runner-repo.ts';
import {
  customOffers,
  executorRuns,
  mcpOf,
  installedRow,
  installedRows,
  placeOf,
  viewerOf,
  visibleTo,
  type CustomEntity,
  type Viewer,
} from './custom-plugins.ts';
import { actorPerms, lockRoles } from './role-service.ts';
import type { SourceSettings } from './source-service.ts';
import { typeOwners } from './workspace-connectors.ts';

const MANAGE = 'core:plugins:manage';
const SNAPSHOT_DAYS = 30;

/** A deny rule as kept over an uninstall; a denied role is spelled out key by key. */
interface DenyRule {
  user_id: string;
  permission_key: string;
  scope_type: string;
  scope_id: string | null;
  expires_at: string | null;
}
interface GrantsSnapshot {
  manifest_sha256: string;
  roles: { role_id: string; keys: string[] }[];
  allows: DenyRule[];
  denies: DenyRule[];
}

/** One plugin as this workspace sees it. */
interface Module {
  id: string;
  /** on offer (its package's newest version); null when a once installed plugin was taken off its market */
  offer: PluginManifest | null;
  row: ModuleEntity | null;
  state: ModuleState;
  /** its package (06 §12.6), at its newest version; null once the package is gone */
  pkg: CustomEntity | null;
  /** the same at the version installed here, the one calls go to */
  here: CustomEntity | null;
}

/**
 * Key order does not change what a manifest says, so it does not change its hash; nor does the wizard's
 * suggestion, which grants nothing and is no reason to upgrade.
 */
export function manifestHash(full: PluginManifest): string {
  const m = { ...full };
  delete m.recommend;
  return sha256(canonical(m));
}

/** The deployment's settings a plugin's lifecycle goes by; no keys among them. */
export type ModuleSettings = Pick<
  SourceSettings,
  'moduleSnapshotDays' | 'callTimeoutMs' | 'marketSyncHours'
>;

const snapshotExpiry = (s: ModuleSettings, row: ModuleEntity) =>
  row.uninstalledAt
    ? new Date(row.uninstalledAt.getTime() + (s.moduleSnapshotDays ?? SNAPSHOT_DAYS) * 86_400_000)
    : null;

/** Connector plugins with live shared connectors count as installed (06 §12.2, §13.6 item 5). */
async function connectedPlugins(tx: Tx): Promise<Set<string>> {
  const rows = await tx
    .selectDistinct({ id: connectors.pluginId })
    .from(connectors)
    .where(and(isNull(connectors.deletedAt), eq(connectors.scope, 'workspace')));
  // a connector type a plugin declares (06 §12.7 第 6 条) counts for the plugin
  const owners = await typeOwners(tx);
  return new Set(rows.map((r) => owners.get(r.id) ?? r.id));
}

function stateOf(s: ModuleSettings, row: ModuleEntity | null, offered: boolean) {
  // a plugin taken off its market cannot act; its history stays readable
  if (row?.status === 'enabled') return offered ? 'enabled' : 'disabled';
  if (row?.status === 'disabled') return 'disabled';
  return row && snapshotExpiry(s, row)!.getTime() > Date.now() ? 'uninstalled' : 'not_installed';
}

/**
 * What the market offers this workspace, seen through workspace_modules. `only`: just that plugin,
 * without reading the whole public catalog.
 */
async function modulesOf(tx: Tx, s: ModuleSettings, only?: string): Promise<Map<string, Module>> {
  const own = await customOffers(tx, only);
  const offers = new Map([...own].map(([id, x]) => [id, x.manifest]));
  const rows = new Map((await moduleRows(tx)).map((m) => [m.moduleId, m]));
  if (only) {
    for (const id of [...offers.keys()]) if (id !== only) offers.delete(id);
    for (const id of [...rows.keys()]) if (id !== only) rows.delete(id);
  }
  const here = new Map(
    (only ? [await installedRow(tx, only)] : await installedRows(tx)).flatMap((r) =>
      r ? [[r.moduleId, r]] : [],
    ),
  );
  const out = new Map<string, Module>();
  for (const id of [...new Set([...offers.keys(), ...rows.keys()])].sort()) {
    const offer = offers.get(id) ?? null;
    const row = rows.get(id) ?? null;
    const state = stateOf(s, row, !!offer);
    const pkg = own.get(id)?.row ?? null;
    // one its makers removed: nothing left to install
    if (!offer && row?.status === 'uninstalled') continue;
    out.set(id, {
      id,
      offer,
      row,
      state,
      pkg,
      here: here.get(id) ?? null,
    });
  }
  return out;
}

async function moduleOf(tx: Tx, s: ModuleSettings, id: string): Promise<Module> {
  const m = (await modulesOf(tx, s, id)).get(id);
  if (!m) throw new ApiFailure(404, 'module.not_found');
  return m;
}

const GATE_CODE = {
  PLUGIN_NOT_INSTALLED: 'module.not_installed',
  PLUGIN_DISABLED: 'module.disabled',
} as const;

/** 403 unless the gate of the plugin key is open. */
function need(m: Module, key: string, perms: ReadonlySet<string>) {
  const g = keyGate(m.state, m.row, key, perms);
  if (g.allowed) return;
  const layer0 = GATE_CODE[g.reason_code as keyof typeof GATE_CODE];
  throw new ApiFailure(403, layer0 ?? 'auth.forbidden', layer0 ? { gate: g } : { permission: key });
}

const installedHere = (m: Module) => m.state === 'enabled' || m.state === 'disabled';

/**
 * Who sees a plugin in the list: an installed one is the workspace's, so everybody; a package that is
 * not installed here only those it is shown to (06 §12.6 第 2 条).
 */
const listedFor = (m: Module, v: Viewer) => !m.pkg || installedHere(m) || visibleTo(m.pkg, v);

/**
 * Who asks, read once: their keys, what of the market they see, for whom installed plugins are on, and
 * the names of the workspace's external markets (removed ones too: what was installed from them keeps
 * its group).
 */
interface Seen {
  perms: Set<string>;
  v: Viewer;
  who: Person;
  markets: Map<string, string>;
  /** how the services the workspace's executors run are doing (M3t) */
  executors: Awaited<ReturnType<typeof executorsSeen>>;
}

const seenBy = async (tx: Tx, userId: string): Promise<Seen> => ({
  executors: await executorsSeen(tx, await executorRuns(tx)),
  perms: await permissionsOf(tx, userId),
  v: await viewerOf(tx, userId),
  who: await personOf(tx, userId),
  markets: new Map(
    (await tx.select({ id: pluginMarkets.id, name: pluginMarkets.name }).from(pluginMarkets)).map(
      (r) => [r.id, r.name],
    ),
  ),
});

/** Which group of the market a plugin is in (06 §12.6 第 2 条). */
function originOf(official: boolean, p: CustomEntity | null, v: Viewer): ModuleOrigin {
  if (official || !p) return 'official';
  if (p.marketId) return 'market';
  if (p.workspaceId !== v.workspaceId) return 'community';
  return p.visibility === 'people' && p.ownerUserId !== v.userId ? 'shared' : 'here';
}

/** what is in force here once installed, else what is on offer */
const shownOf = (m: Module) =>
  installedHere(m) && m.row ? manifestOf(m.row) : (m.offer ?? manifestOf(m.row!));

const marketOf = (p: CustomEntity | null, markets: Seen['markets']) =>
  p?.marketId ? { id: p.marketId, name: markets.get(p.marketId) ?? '' } : null;

const madeByMe = (p: CustomEntity | null, v: Viewer) =>
  !!p && p.workspaceId === v.workspaceId && p.ownerUserId === v.userId;

/** its makers edit it in the workspace it was made in, if they see it */
const customOf = (p: CustomEntity | null, v: Viewer): ModuleRow['custom'] =>
  p && p.kind !== 'declarative' && p.workspaceId === v.workspaceId && !p.marketId && visibleTo(p, v)
    ? { kind: p.kind, place: placeOf(p) }
    : null;

/** Only a service's tools are asked about before a flow runs them; one kept to tickets is in no flow. */
function flowTools(m: Module): ModuleRow['flow_tools'] {
  if (!installedHere(m) || !m.row || m.here?.kind !== 'mcp' || placeOf(m.here) === 'ticket')
    return null;
  const tools = flowToolsOf(m.row, !!mcpOf(m.here).declared);
  return tools.length ? tools : null;
}

function toWire(
  s: ModuleSettings,
  m: Module,
  { perms, v, who, markets, executors }: Seen,
): ModuleRow {
  const p = m.pkg;
  const fromHere = !!p && p.workspaceId === v.workspaceId;
  const installed = installedHere(m);
  const shown = shownOf(m);
  const pending = m.row && installed ? pendingKeys(m.row) : new Set<string>();
  const expires =
    m.state === 'uninstalled' && m.row ? snapshotExpiry(s, m.row)!.toISOString() : null;
  const official = !!p?.verified;
  return {
    id: m.id,
    name: shown.name,
    icon: shown.icon ?? null,
    version: (m.offer ?? shown).version,
    installed_version: installed ? shown.version : null,
    state: m.state,
    official,
    origin: originOf(official, p, v),
    market: marketOf(p, markets),
    contributes: shown.contributes ?? {},
    permissions: (shown.permissions ?? []).map((p) => {
      const key = extKey(m.id, p.action);
      return {
        key,
        name: p.name,
        risk_level: p.risk_level ?? 'normal',
        pending: pending.has(key),
        gate: keyGate(m.state, m.row, key, perms),
      };
    }),
    host_scopes: (shown.host_scopes ?? []).map((scope) => ({
      scope,
      approved: !!m.row && installed && scopesOf(m.row).includes(scope),
    })),
    ai_tools: assistantToolsOf(shown).length ? (installed && m.row ? aiToolsOf(m.row) : []) : null,
    flow_tools: flowTools(m),
    snapshot_expires_at: expires,
    upgradable: upgradable(m),
    review: upgradable(m) ? reviewOf(manifestOf(m.row!), m.offer!) : null,
    undeclared: !!p && p.kind === 'mcp' && !mcpOf(p).declared,
    approved_secrets: installed && m.row ? m.row.approvedSecrets : null,
    manage: gate(perms, MANAGE),
    install_policy: installed && m.row ? policyOf(m.row) : null,
    for_me: installed && m.row ? forMe(m.row, who) : null,
    custom: customOf(p, v),
    package: p && {
      visibility: p.visibility,
      from_here: fromHere,
      by_me: madeByMe(p, v),
    },
    service:
      p && remoteElsewhere(p, v.workspaceId)
        ? serviceOf(m, p, installed ? m.row : null, gate(perms, MANAGE).allowed, executors)
        : null,
    call_limits: installed && m.row ? (m.row.callLimits ?? CALL_LIMIT_DEFAULTS) : null,
    rev: m.row?.rev ?? null,
  };
}

const upgradable = (m: Module) =>
  !!m.row && installedHere(m) && !!m.offer && manifestHash(m.offer) !== m.row.manifestSha256;

/** What the version on offer brings that this workspace's admin has to agree to first (06 §12.7 第 2 条). */
export async function reviewOn(tx: Tx, s: ModuleSettings, id: string) {
  const m = await moduleOf(tx, s, id);
  return upgradable(m) ? reviewOf(manifestOf(m.row!), m.offer!) : [];
}

/**
 * A remote MCP package made somewhere else — another workspace, or whoever wrote the external market it
 * came from: whose service it uses is chosen here (06 §12.6 第 4 条).
 */
const remoteElsewhere = (p: CustomEntity, ws: string) =>
  p.kind === 'mcp' && (p.workspaceId !== ws || !!p.marketId);

/** The version whose deployment notes hold here: the one installed, else the one on offer. */
const deployOf = (m: Module) => {
  const p = installedHere(m) ? (m.here ?? m.pkg) : m.pkg;
  return p?.kind === 'mcp' ? (mcpOf(p).deploy ?? null) : null;
};

/** What the version on offer is started with by an executor here, each marked if new; null: nothing new. */
function upgradeEnvOf(m: Module) {
  if (m.row?.runBy !== 'executor' || !upgradable(m) || m.pkg?.kind !== 'mcp') return null;
  const had = new Set((deployOf(m)?.env ?? []).map((e) => e.name));
  const env = (mcpOf(m.pkg).deploy?.env ?? []).map((e) => ({
    name: e.name,
    description: e.description,
    secret: !!e.secret,
    added: !had.has(e.name),
  }));
  return env.some((e) => e.added) ? env : null;
}

/** The variables the version on offer adds. */
const addedEnv = (m: Module) => (upgradeEnvOf(m) ?? []).filter((e) => e.added).map((e) => e.name);

/** The workspace's own address is for those who manage plugins. */
function serviceOf(
  m: Module,
  p: CustomEntity,
  row: ModuleEntity | null,
  manager: boolean,
  executors: Seen['executors'],
) {
  const spec = mcpOf(p);
  return {
    hosted: spec.hosted ?? true,
    deploy: deployOf(m),
    run_by: row ? (row.runBy as RunBy) : null,
    service_url: manager ? (row?.serviceUrl ?? null) : null,
    executor:
      row?.runBy === 'executor' && row.runnerId ? executors(row.runnerId, p.moduleId) : null,
    deploy_hosts: row?.runBy === 'executor' ? row.deployHosts : [],
    upgrade_env: upgradeEnvOf(m),
  };
}

interface ServiceChoice {
  runBy: RunBy;
  serviceUrl: string | null;
  runnerId: string | null;
}

/**
 * The installer's addresses for a service run by an executor (AC4d-3c): only then, and never this
 * machine or a cloud metadata address — the executor's egress would not let them out anyway (AC4d-3b).
 */
function deployHostsOf(runBy: RunBy, hosts: string[]): string[] {
  if (!hosts.length) return [];
  if (runBy !== 'executor') throw new ApiFailure(400, 'module.deploy_hosts_executor_only');
  const local = hosts.filter((h) => {
    const name = h.replace(/:\d+$/, '');
    if (name === 'localhost' || name.endsWith('.localhost')) return true;
    return (
      net.isIP(name) !== 0 && addressKind(name) !== 'public' && addressKind(name) !== 'private'
    );
  });
  if (local.length)
    throw new ApiFailure(400, 'module.deploy_host_local', { hosts: local.join(', ') });
  return [...new Set(hosts.map((h) => h.toLowerCase()))];
}

/**
 * Whose service is used, checked against what the package offers: the author's only if they host it,
 * one's own only after their deployment notes and at an address that may be called, one of the
 * workspace's executors only after notes that say the port (M3t) and only a code executor of its own
 * that is not unbound. Anything else uses no service of its own to choose.
 */
async function serviceChoice(
  tx: Tx,
  m: Module,
  ws: string,
  runBy: RunBy,
  url: string | null | undefined,
  runnerId: string | null | undefined,
): Promise<ServiceChoice> {
  const none = { serviceUrl: null, runnerId: null };
  if (!m.pkg || !remoteElsewhere(m.pkg, ws)) {
    if (runBy !== 'author' || url || runnerId)
      throw new ApiFailure(400, 'module.no_service_choice');
    return { runBy: 'author', ...none };
  }
  const spec = mcpOf(m.pkg);
  if (runBy === 'author') {
    if (spec.hosted === false) throw new ApiFailure(409, 'module.not_hosted');
    return { runBy, ...none };
  }
  const deploy = deployOf(m);
  if (!deploy) throw new ApiFailure(409, 'module.no_deploy');
  if (runBy === 'executor') {
    if (!executorDeployable(deploy)) throw new ApiFailure(409, 'module.no_executor_deploy');
    if (!runnerId) throw new ApiFailure(400, 'module.runner_required');
    const [r] = await tx
      .select({ id: runners.id })
      .from(runners)
      .where(
        and(
          eq(runners.id, runnerId),
          isNull(runners.deletedAt),
          ne(runners.status, 'revoked'),
          sql`'bot' = any(${runners.runnerRoles})`,
        ),
      );
    if (!r) throw new ApiFailure(404, 'module.runner_not_found');
    return { runBy, serviceUrl: null, runnerId };
  }
  if (!url) throw new ApiFailure(400, 'module.service_url_required');
  if (!mcpUrlAllowed(url)) throw new ApiFailure(400, 'custom.url_refused');
  return { runBy, serviceUrl: url, runnerId: null };
}

/** The environment an executor starts the service with, as it is kept; null: it needs none. */
export type SealedEnv = SecretColumns | null;

/**
 * The environment an executor starts the service with (M3t): every variable of the deployment notes,
 * sealed as a workspace secret (`envToKeep`); a new secret each time it is set, the one before removed.
 * Left out when the service already ran on an executor: the values kept. Not run on an executor: none.
 */
async function deployEnvOf(
  tx: Tx,
  ctx: ActorCtx,
  m: Module,
  choice: ServiceChoice,
  env: SealedEnv | undefined,
): Promise<string | null> {
  const was = m.row?.deploySecretId ?? null;
  const names = envNames(m);
  if (choice.runBy === 'executor' && env === undefined) {
    if (m.row?.runBy === 'executor' && (was || !names.length)) return was;
    if (names.length)
      throw new ApiFailure(400, 'module.deploy_env_required', { names: names.join(', ') });
  }
  return storeEnv(tx, ctx, was, choice.runBy === 'executor' ? (env ?? null) : null);
}

const envNames = (m: Module) => (deployOf(m)?.env ?? []).map((e) => e.name);

async function storeEnv(tx: Tx, ctx: ActorCtx, was: string | null, env: SealedEnv) {
  if (was) await softDelete(tx, ctx, secretItems, was);
  if (!env) return null;
  return (await insertRow(tx, ctx, secretItems, { credentialClass: 'workspace_secret', ...env }))
    .id;
}

/** What a person filled in for the service's environment, and what it is for. */
export interface EnvAsk {
  id: string;
  /** who runs it after this; left out: as now */
  run_by?: RunBy;
  /** the executor it is to run on */
  runner_id?: string;
  /** upgrading: the variables of the version on offer, on top of the values kept */
  upgrade?: boolean;
  deploy_env?: Record<string, string>;
  sealed_deploy_env?: CredentialEnvelope;
}

/**
 * The values of the variables of the deployment notes, all of them and no others, sealed; done where the
 * master key is, before the write. Upgrading (06 §12.6 第 4 条): the values kept plus those of the
 * variables the new version adds; what it no longer lists is dropped. Kept values sealed on a client
 * (数据加密) cannot be added to here: then all of them come sealed anew. undefined: nothing to change.
 */
export function envToKeep(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  { id, run_by, runner_id, upgrade, deploy_env: values, sealed_deploy_env: sealedEnv }: EnvAsk,
): Promise<SealedEnv | undefined> {
  return inWorkspace(db, userId, ws, async (tx) => {
    await actorPerms(tx, userId, MANAGE);
    const m = await moduleOf(tx, s, id);
    const given = values !== undefined || sealedEnv !== undefined;
    if (upgrade) {
      if (m.row?.runBy !== 'executor' || m.pkg?.kind !== 'mcp') {
        if (given) throw new ApiFailure(400, 'module.deploy_env_not_run');
        return undefined;
      }
      if (!given && !upgradeEnvOf(m)) return undefined;
    } else if (!given || (run_by ?? m.row?.runBy) !== 'executor') return undefined;
    // the executor first: which values it needs is asked only once it can run there
    else await serviceChoice(tx, m, ws, 'executor', null, runner_id ?? m.row?.runnerId);
    if (sealedEnv && values !== undefined) throw new ApiFailure(400, 'module.deploy_env_twice');
    const names = upgrade ? (mcpOf(m.pkg!).deploy?.env ?? []).map((e) => e.name) : envNames(m);
    // 数据加密 on: `{ env }` sealed on the client; its names are checked there
    if (sealedEnv) return secretColumns(tx, s.masterKey, { [SEALED]: sealedEnv });
    const all = { ...(upgrade ? await keptEnv(tx, s.masterKey, m, names) : {}), ...values };
    const strays = Object.keys(all).filter((k) => !names.includes(k));
    if (strays.length)
      throw new ApiFailure(400, 'module.deploy_env_not_declared', { names: strays.join(', ') });
    const missing = names.filter((n) => !all[n]);
    if (missing.length)
      throw new ApiFailure(400, 'module.deploy_env_required', { names: missing.join(', ') });
    return names.length ? secretColumns(tx, s.masterKey, { env: all }) : null;
  });
}

async function keptEnv(tx: Tx, masterKey: Buffer, m: Module, names: string[]) {
  const was = m.row!.deploySecretId;
  const [secret] = was ? await tx.select().from(secretItems).where(eq(secretItems.id, was)) : [];
  const old = secret ? credentialOf(masterKey, secret) : null;
  const env = old && !isSealed(old) ? ((old.env ?? {}) as Record<string, string>) : {};
  return Object.fromEntries(Object.entries(env).filter(([k]) => names.includes(k)));
}

/** A plugin as whoever acts on it by name or id sees it. */
export interface PluginSeen {
  /** its row here once it was installed, else its package: what an action is recorded on */
  id: string;
  moduleId: string;
  name: string;
  state: ModuleState;
  origin: ModuleOrigin;
  market: string | null;
  row: ModuleEntity | null;
  /** what is in force here once installed, else what is on offer */
  shown: PluginManifest;
  offer: PluginManifest | null;
  upgradable: boolean;
  flowTools: NonNullable<ModuleRow['flow_tools']>;
  /** made here and seen by the caller: they may go on editing it */
  custom: ModuleRow['custom'];
  pkg: CustomEntity | null;
}

/** The plugins the caller sees in the market; `only`: just the one of that id. */
export async function pluginsSeen(tx: Tx, userId: string, only?: string): Promise<PluginSeen[]> {
  const { v, markets } = await seenBy(tx, userId);
  return [...(await modulesOf(tx, {}, only)).values()]
    .filter((m) => listedFor(m, v))
    .map((m) => ({
      id: (m.row ?? m.pkg)!.id,
      moduleId: m.id,
      name: shownOf(m).name,
      state: m.state,
      origin: originOf(!!m.pkg?.verified, m.pkg, v),
      market: marketOf(m.pkg, markets)?.name ?? null,
      row: m.row,
      shown: shownOf(m),
      offer: m.offer,
      upgradable: upgradable(m),
      flowTools: flowTools(m) ?? [],
      custom: customOf(m.pkg, v),
      pkg: m.pkg,
    }));
}

/** One plugin as its manager sees it, in the caller's transaction. */
export const moduleState = async (tx: Tx, s: ModuleSettings, id: string) =>
  (await moduleOf(tx, s, id)).state;

/** The executors a plugin's service may be run on (M3t), for whoever manages plugins. */
export function listModuleExecutors(
  db: Db,
  userId: string,
  ws: string,
): Promise<ModuleExecutorList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    if (!gate(await permissionsOf(tx, userId), MANAGE).allowed)
      throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
    return { items: await pluginExecutors(tx), next_cursor: null, has_more: false };
  });
}

const PAGE = 50;
/** one order for everybody, whatever the server's own language */
const byName = new Intl.Collator('zh-CN');

/** Extensions first, then connectors, engines, themes. */
const rankOf = (c: NonNullable<PluginManifest['contributes']>) =>
  c.views?.length || c.capabilities?.length
    ? 0
    : c.connectors?.length
      ? 1
      : c.runtimes?.length
        ? 2
        : 3;

/**
 * Where a plugin stands in the list: its group, the external market's name and id, what it is, its name
 * and its id, so no two stand alike. A cursor is the last row's: the next page is what stands after it,
 * whether or not that row is still there.
 */
type Standing = [
  group: number,
  market: string,
  marketId: string,
  rank: number,
  name: string,
  id: string,
];
const byStanding = (a: Standing, b: Standing): number => {
  for (const [i, x] of a.entries()) {
    const y = b[i]!;
    const d =
      typeof x === 'number'
        ? x - (y as number)
        : byName.compare(x, y as string) || (x < (y as string) ? -1 : x > (y as string) ? 1 : 0);
    if (d) return d;
  }
  return 0;
};
const cursorOf = (at: Standing) => Buffer.from(JSON.stringify(at)).toString('base64url');
function standingOf(cursor: string): Standing {
  try {
    const at = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as unknown;
    if (
      Array.isArray(at) &&
      at.length === 6 &&
      at.every((x, i) => typeof x === (i === 0 || i === 3 ? 'number' : 'string'))
    )
      return at as Standing;
  } catch {
    // not one of ours
  }
  throw new ApiFailure(400, 'common.invalid_request');
}

/** The market, a page at a time. Every member sees it; what they may do is in the gates. */
export function listModules(
  db: Db,
  s: ModuleSettings,
  userId: string,
  ws: string,
  q: ModuleListQuery = {},
  locale: Locale = 'zh-CN',
): Promise<ModuleList> {
  const word = q.q?.trim().toLowerCase();
  return inWorkspace(db, userId, ws, async (tx) => {
    // read after the membership check: someone else's workspace is not found, whatever the cursor
    const after = q.cursor ? standingOf(q.cursor) : null;
    const seen = await seenBy(tx, userId);
    const { v } = seen;
    const all = [...(await modulesOf(tx, s)).values()].filter((m) => listedFor(m, v));
    const holds: Record<ModuleFilter, (m: Module) => boolean> = {
      all: () => true,
      installed: installedHere,
      mine: (m) => madeByMe(m.pkg, v),
    };
    const matches = (m: Module) => {
      if (!word) return true;
      const c = shownOf(m);
      const kinds = moduleKinds(
        { contributes: c.contributes ?? {}, custom: customOf(m.pkg, v) },
        (key, values) => tr(key, values, locale),
      );
      return `${c.name} ${m.id} ${kinds}`.toLowerCase().includes(word);
    };
    const onExecutor = (m: Module) =>
      !!q.by_executor &&
      installedHere(m) &&
      !!m.pkg &&
      remoteElsewhere(m.pkg, v.workspaceId) &&
      m.row?.runBy === 'executor' &&
      !!m.row.runnerId;
    const found = all
      .filter((m) => holds[q.filter ?? 'all'](m) && matches(m))
      .map((m) => {
        const c = shownOf(m);
        const key: ModuleGroup['key'] = onExecutor(m)
          ? 'executor'
          : originOf(!!m.pkg?.verified, m.pkg, v);
        const market = key === 'market' ? marketOf(m.pkg, seen.markets) : null;
        const at: Standing = [
          MODULE_GROUPS.indexOf(key),
          market?.name ?? '',
          market?.id ?? '',
          rankOf(c.contributes ?? {}),
          c.name,
          m.id,
        ];
        return { m, key, market, at };
      })
      .sort((a, b) => byStanding(a.at, b.at));
    const groups: ModuleGroup[] = [];
    for (const { key, market } of found) {
      const g = groups.at(-1);
      if (g?.key === key && g.market?.id === market?.id) g.count++;
      else groups.push({ key, market, count: 1 });
    }
    const rest = after ? found.filter((x) => byStanding(x.at, after) > 0) : found;
    const page = rest.slice(0, q.limit ?? PAGE);
    const more = rest.length > page.length;
    return {
      items: page.map((x) => toWire(s, x.m, seen)),
      next_cursor: more ? cursorOf(page.at(-1)!.at) : null,
      has_more: more,
      total: found.length,
      groups,
      counts: {
        all: all.length,
        installed: all.filter(holds.installed).length,
        mine: all.filter(holds.mine).length,
      },
      manage: gate(seen.perms, MANAGE),
    };
  });
}

/** One plugin as the list would show it: the open one, whichever page it is on. */
export function getModule(
  db: Db,
  s: ModuleSettings,
  userId: string,
  ws: string,
  id: string,
): Promise<ModuleRow> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const seen = await seenBy(tx, userId);
    const m = await moduleOf(tx, s, id);
    if (!listedFor(m, seen.v)) throw new ApiFailure(404, 'module.not_found');
    return toWire(s, m, seen);
  });
}

/**
 * The plugin after a change, for whoever made it; null: uninstalled, and no longer on the market. Unlike
 * `getModule` it does not ask whether the caller would find it there.
 */
export function moduleAfter(
  db: Db,
  s: ModuleSettings,
  userId: string,
  ws: string,
  id: string,
): Promise<ModuleRow | null> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const m = (await modulesOf(tx, s, id)).get(id);
    return m ? toWire(s, m, await seenBy(tx, userId)) : null;
  });
}

/** Host names of the workspace's code sources, for a plugin's `recommend.when.code_hosts`. */
async function codeHosts(tx: Tx): Promise<string[]> {
  const rows = await tx
    .select({ config: connectors.config })
    .from(connectors)
    .where(and(isNull(connectors.deletedAt), eq(connectors.category, 'code_source')));
  const hosts: string[] = [];
  for (const r of rows) {
    const config = (r.config ?? {}) as Record<string, unknown>;
    for (const v of [config.base_url, config.url]) {
      if (typeof v !== 'string') continue;
      // scp-like git@host:path as well as URLs
      const host = URL.canParse(v) ? new URL(v).hostname : /^[^@]+@([^:/]+)[:/]/.exec(v)?.[1];
      if (host) hosts.push(host.toLowerCase());
    }
  }
  return hosts;
}

/**
 * The first-run wizard's suggestions (06 §12.6 第 3 条): official plugins that say when they fit, and
 * whose condition what the team filled in meets; those it meets first. Installed ones stay on the list,
 * so the wizard can show them as installed and take them back.
 */
export function recommendModules(
  db: Db,
  s: ModuleSettings,
  userId: string,
  ws: string,
): Promise<RecommendedModuleList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const seen = await seenBy(tx, userId);
    const hosts = await codeHosts(tx);
    const items: RecommendedModule[] = [];
    for (const m of (await modulesOf(tx, s)).values()) {
      const r = m.offer?.recommend;
      if (!r || !m.pkg?.verified) continue;
      const words = r.when?.code_hosts;
      const matched = !!words?.some((w) => hosts.some((h) => h.includes(w)));
      if (words && !matched) continue;
      items.push({ module: toWire(s, m, seen), reason: r.reason, matched });
    }
    items.sort((a, b) => Number(b.matched) - Number(a.matched));
    return { items, next_cursor: null, has_more: false };
  });
}

// ---------- lifecycle ----------

type Binding = typeof roleBindings.$inferSelect;
const prefixOf = (id: string) => extKey(id, '');

const toRule = (b: Binding, key: string): DenyRule => ({
  user_id: b.userId,
  permission_key: key,
  scope_type: b.scopeType,
  scope_id: b.scopeId,
  expires_at: b.expiresAt?.toISOString() ?? null,
});

/** Live roles and bindings that carry a key of the plugin, by role or by single key. */
async function grantsOf(tx: Tx, id: string) {
  const prefix = prefixOf(id);
  const own = (keys: readonly string[]) => keys.filter((k) => k.startsWith(prefix));
  const rs = (
    await tx
      .select({ id: roles.id, stored: roles.permissions, perms: rolePermissions })
      .from(roles)
      .where(isNull(roles.deletedAt))
  ).filter((r) => own(r.stored).length);
  const keysOfRole = new Map(rs.map((r) => [r.id, own(r.perms)]));
  const bs = (await tx.select().from(roleBindings).where(isNull(roleBindings.deletedAt))).filter(
    (b) => (b.roleId ? keysOfRole.has(b.roleId) : b.permissionKey!.startsWith(prefix)),
  );
  return { roles: rs, keysOfRole, bindings: bs, holders: new Set(bs.map((b) => b.userId)) };
}

/**
 * Takes the plugin's keys off every role and single-key binding and returns what there was. With
 * `keys` only those go, and only where they are allowed: a deny rule outlives the key (upgrade).
 */
async function takeGrants(
  tx: Tx,
  ctx: ActorCtx,
  id: string,
  sha: string,
  keys?: ReadonlySet<string>,
): Promise<{ snapshot: GrantsSnapshot; holders: Set<string> }> {
  const g = await grantsOf(tx, id);
  const hit = (k: string) => k.startsWith(prefixOf(id)) && (!keys || keys.has(k));
  const snapshot: GrantsSnapshot = { manifest_sha256: sha, roles: [], allows: [], denies: [] };
  for (const b of g.bindings) {
    const ruled = (b.roleId ? g.keysOfRole.get(b.roleId)! : [b.permissionKey!]).filter(hit);
    if (b.effect === 'deny') snapshot.denies.push(...ruled.map((k) => toRule(b, k)));
    else if (!b.roleId) snapshot.allows.push(...ruled.map((k) => toRule(b, k)));
    if (!b.roleId && ruled.length && (!keys || b.effect === 'allow'))
      await softDelete(tx, ctx, roleBindings, b.id);
  }
  for (const r of g.roles) {
    const gone = r.stored.filter(hit);
    if (!gone.length) continue;
    snapshot.roles.push({ role_id: r.id, keys: gone });
    await updateRow(tx, ctx, roles, r.id, { permissions: r.stored.filter((k) => !hit(k)) });
  }
  return { snapshot, holders: g.holders };
}

/** Deny rules come back as they were, unless their time ran out; allowed keys never do. */
async function restoreDenies(tx: Tx, ctx: ActorCtx, denies: DenyRule[]) {
  const back = denies.filter((d) => !d.expires_at || new Date(d.expires_at) > new Date());
  for (const d of back)
    await insertRow(tx, ctx, roleBindings, {
      userId: d.user_id,
      permissionKey: d.permission_key,
      scopeType: d.scope_type,
      scopeId: d.scope_id,
      effect: 'deny',
      expiresAt: d.expires_at ? new Date(d.expires_at) : null,
    });
  return back;
}

type Write = (
  tx: Tx,
  ctx: ActorCtx,
  m: Module,
) => Promise<{
  row: ModuleEntity;
  change: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  affected: Iterable<string>;
}>;

/** Runs one lifecycle write: permission, locks, the write, the audit event, the change push. */
async function lifecycle(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  write: Write,
): Promise<ModuleEntity> {
  await actorPerms(tx, userId, MANAGE);
  await lockModules(tx, ctx);
  await lockRoles(tx, ctx);
  return written(tx, ctx, s, id, write);
}

/** The write, its audit event and the change push; the caller holds the locks. */
async function written(tx: Tx, ctx: ActorCtx, s: ModuleSettings, id: string, write: Write) {
  const m = await moduleOf(tx, s, id);
  const done = await write(tx, ctx, m);
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: m.row ? 'update' : 'create',
    entityType: 'workspace_modules',
    entityId: done.row.id,
    display: manifestOf(done.row).name,
    before: { state: m.state, ...done.before },
    after: {
      state: done.row.status,
      change: done.change,
      module_id: id,
      version: done.row.version,
      manifest_sha256: done.row.manifestSha256,
      ...done.after,
    },
  });
  await bumpEpoch(tx, ctx, done.affected);
  if (done.row.status === 'enabled') await resumeSteps(tx, ctx, id);
  await publish(tx, ctx, {
    entity: 'module',
    entityId: done.row.id,
    op: 'upsert',
    rev: done.row.rev,
    row: { module_id: id, status: done.row.status },
  });
  return done.row;
}

const offered = (m: Module): PluginManifest => {
  if (!m.offer) throw new ApiFailure(409, 'module.not_offered');
  return m.offer;
};

/** Scopes the manifest does not ask for cannot be approved. */
function assertDeclared(m: PluginManifest, scopes: readonly HostScope[]) {
  const stray = scopes.filter((x) => !m.host_scopes?.includes(x));
  if (stray.length) throw new ApiFailure(400, 'module.scope_not_declared', { scopes: stray });
}

/**
 * Not installed or uninstalled → enabled, with every declared key registered and none granted. Of the
 * Host API scopes it asks for, only the ones named in the request are approved. On for whom the policy
 * says (everybody when left out); the 本空间填 settings are filled in on the way, every required one of
 * them (06 §12.6 第 3 条).
 */
export const installModule = (
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  req: InstallModuleRequest,
  sealed: Sealed = { fields: {} },
): Promise<ModuleEntity> =>
  lifecycle(tx, ctx, s, userId, id, installing(userId, id, req, sealed, true));

/** What a person filled in while installing, sealed: the settings by their key, the environment. */
export interface Sealed {
  fields: SealedFields;
  env?: SealedEnv;
}

/**
 * The same for a package saved by who may install it: on for everybody, its settings filled in later in
 * 「插件设置」 — a call still checks them. It brings the host scopes its maker agreed to in the manifest
 * editor.
 */
export const installSaved = (
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  req: InstallModuleRequest = {},
): Promise<ModuleEntity> =>
  lifecycle(tx, ctx, s, userId, id, installing(userId, id, req, { fields: {} }, false));

const installing =
  (userId: string, id: string, req: InstallModuleRequest, sealed: Sealed, filled: boolean): Write =>
  async (tx, ctx, m) => {
    // a package is installed only by those it is shown to
    if (m.pkg && !installedHere(m) && !visibleTo(m.pkg, await viewerOf(tx, userId)))
      throw new ApiFailure(404, 'module.not_found');
    const manifest = offered(m);
    if (installedHere(m)) throw new ApiFailure(409, 'module.already_installed');
    const hostScopes = req.host_scopes ?? [];
    assertDeclared(manifest, hostScopes);
    const policy = req.policy ?? EVERYBODY;
    await assertPolicy(tx, policy);
    const service = await serviceChoice(
      tx,
      m,
      ctx.workspaceId,
      req.run_by ?? 'author',
      req.service_url,
      req.runner_id,
    );
    const deploySecretId = await deployEnvOf(tx, ctx, m, service, sealed.env);
    const deployHosts = deployHostsOf(service.runBy, req.deploy_hosts ?? []);
    // the secrets agreed to, each named by the manifest (06 §12.7 第 8 条)
    const secrets = req.secrets ?? (filled ? [] : secretFieldsOf(manifest).map((f) => f.key));
    const strays = secrets.filter((k) => !secretFieldsOf(manifest).some((f) => f.key === k));
    if (strays.length)
      throw new ApiFailure(400, 'module.secret_not_declared', {
        keys: strays,
        names: strays.join(', '),
      });
    // anything left over in a role from before is not a grant of this install
    const { holders } = await takeGrants(tx, ctx, id, '');
    const kept =
      m.state === 'uninstalled' ? (m.row!.grantsSnapshot as GrantsSnapshot | null) : null;
    const values = {
      version: manifest.version,
      status: 'enabled',
      manifestJson: manifest,
      manifestSha256: manifestHash(manifest),
      approvedPermissions: Object.fromEntries(manifestKeys(manifest)) as Approved,
      approvedHostScopes: hostScopes as string[],
      approvedSecrets: secrets,
      aiTools: null,
      noConfirm: {},
      installedBy: userId,
      uninstalledAt: null,
      grantsSnapshot: null,
      installPolicy: policy,
      runBy: service.runBy,
      serviceUrl: service.serviceUrl,
      runnerId: service.runnerId,
      deploySecretId,
      deployHosts,
    };
    const row = m.row
      ? await updateRow(tx, ctx, workspaceModules, m.row.id, values)
      : await insertRow(tx, ctx, workspaceModules, { moduleId: id, ...values });
    if (req.settings && Object.keys(req.settings).length)
      await saveSettingsIn(tx, ctx, sealed.fields, userId, id, {
        scope: 'workspace',
        values: req.settings,
      });
    // what was kept from an earlier install counts as filled in
    if (filled) await assertWorkspaceFilled(tx, row);
    const denies = kept ? await restoreDenies(tx, ctx, kept.denies) : [];
    return {
      row,
      change: kept ? 'reinstall' : 'install',
      after: {
        registered: values.approvedPermissions,
        host_scopes: hostScopes,
        secrets,
        policy,
        run_by: service.runBy,
        restored_denies: denies,
      },
      affected: [...holders, ...denies.map((d) => d.user_id)],
    };
  };

/** 400 naming the required 本空间填 settings left empty. */
async function assertWorkspaceFilled(tx: Tx, row: ModuleEntity) {
  const missing = await unfilled(tx, row);
  if (missing.length)
    throw new ApiFailure(400, 'module.settings_required', {
      keys: missing.map((f) => f.key),
      names: missing.map((f) => f.title).join(', '),
    });
}

/** 谁能用上 changed: roles and departments named anew, or between 自动装好 and 可安装. */
export function setInstallPolicy(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  req: SetInstallPolicyRequest,
): Promise<ModuleEntity> {
  return lifecycle(tx, ctx, s, userId, id, async (tx, ctx, m) => {
    if (!m.row || !installedHere(m)) throw new ApiFailure(409, 'module.not_installed');
    await assertPolicy(tx, req.policy);
    const before = policyOf(m.row);
    const row = await updateRow(
      tx,
      ctx,
      workspaceModules,
      m.row.id,
      { installPolicy: req.policy },
      { expectedRev: req.rev },
    );
    return {
      row,
      change: 'policy',
      before: { policy: before },
      after: { policy: req.policy },
      affected: [],
    };
  });
}

/**
 * 由谁运行 and 调用配额 changed (06 §12.6 第 4、5 条): the author's service or the workspace's own, and how
 * long, how many at once and how many a minute its calls may be. Limits left out stay; null: the defaults.
 */
export function setModuleRuntime(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  req: SetModuleRuntimeRequest,
  env?: SealedEnv,
): Promise<ModuleEntity> {
  return lifecycle(tx, ctx, s, userId, id, async (tx, ctx, m) => {
    if (!m.row || !installedHere(m)) throw new ApiFailure(409, 'module.not_installed');
    const runBy = req.run_by ?? (m.row.runBy as RunBy);
    const url = runBy === 'self' ? (req.service_url ?? m.row.serviceUrl) : req.service_url;
    const runner = runBy === 'executor' ? (req.runner_id ?? m.row.runnerId) : req.runner_id;
    const service = await serviceChoice(tx, m, ctx.workspaceId, runBy, url, runner);
    const deploySecretId = await deployEnvOf(tx, ctx, m, service, env);
    const deployHosts = deployHostsOf(
      service.runBy,
      req.deploy_hosts ?? (service.runBy === 'executor' ? m.row.deployHosts : []),
    );
    const callLimits = req.call_limits === undefined ? m.row.callLimits : req.call_limits;
    // a longer one would be cut to it without a word (timeoutOf)
    const most = Math.floor((s.callTimeoutMs ?? Infinity) / 1000);
    if (req.call_limits && req.call_limits.timeout_seconds > most)
      throw new ApiFailure(400, 'module.timeout_over_server', { n: most });
    const row = await updateRow(
      tx,
      ctx,
      workspaceModules,
      m.row.id,
      {
        runBy: service.runBy,
        serviceUrl: service.serviceUrl,
        runnerId: service.runnerId,
        deploySecretId,
        deployHosts,
        callLimits,
      },
      { expectedRev: req.rev },
    );
    // the address and the environment are the workspace's own, but stay out of the log like the
    // package's; which executor runs it is said
    return {
      row,
      change: 'runtime',
      before: {
        run_by: m.row.runBy,
        runner_id: m.row.runnerId,
        deploy_hosts: m.row.deployHosts,
        call_limits: m.row.callLimits,
      },
      after: {
        run_by: service.runBy,
        runner_id: service.runnerId,
        deploy_hosts: deployHosts,
        call_limits: callLimits,
      },
      affected: [],
    };
  });
}

/** The caller's own 「装给自己」 of a plugin; null: not installed for themselves. */
export async function installedForMe(tx: Tx, userId: string, id: string) {
  const [mine] = await tx
    .select()
    .from(moduleUserInstalls)
    .where(
      and(
        eq(moduleUserInstalls.moduleId, id),
        eq(moduleUserInstalls.userId, userId),
        isNull(moduleUserInstalls.deletedAt),
      ),
    );
  return mine ?? null;
}

/**
 * 可安装: a member installs it for themselves, or takes it off again (06 §12.6 第 3 条). Only an installed,
 * enabled plugin whose policy names them; it needs no key, what it may do still goes by their roles.
 */
export async function installForMe(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  on: boolean,
): Promise<void> {
  const m = await moduleOf(tx, s, id);
  if (!m.row || m.state !== 'enabled') throw new ApiFailure(409, 'module.not_installed');
  const p = policyOf(m.row);
  if (p.mode !== 'self' || !named(p, await personOf(tx, userId)))
    throw new ApiFailure(403, 'module.not_for_me');
  const mine = await installedForMe(tx, userId, id);
  if (on && !mine) await insertRow(tx, ctx, moduleUserInstalls, { moduleId: id, userId });
  if (!on && mine) await softDelete(tx, ctx, moduleUserInstalls, mine.id);
}

/** Connectors are stopped and removed in 设置 → 连接器 first, so nothing in use goes dark here. */
async function assertNotConnected(tx: Tx, id: string) {
  if ((await connectedPlugins(tx)).has(id)) throw new ApiFailure(409, 'module.in_use');
}

/** What would stop at a step of this plugin were it turned off or removed (docs/10 §13.6). */
export const moduleWaits = (db: Db, userId: string, ws: string, id: string) =>
  inWorkspace(db, userId, ws, async (tx) => {
    await actorPerms(tx, userId, MANAGE);
    return { ...(await waitsFor(tx, id)), used_by: await usedBy(tx, id) };
  });

/** 「和谁配合」 of a plugin's page, with what the version on offer would break (docs/10 §7.4). */
export const moduleLinks = (db: Db, s: ModuleSettings, userId: string, ws: string, id: string) =>
  inWorkspace(db, userId, ws, async (tx) => {
    const places = await placesOf(tx, userId);
    const m = await moduleOf(tx, s, id);
    return linksOf(tx, id, places.everywhere && upgradable(m) ? m.offer : null, places);
  });

/** What of that the version on offer would break, in the caller's transaction. */
export async function breaksOn(tx: Tx, s: ModuleSettings, id: string) {
  const m = await moduleOf(tx, s, id);
  return upgradable(m) ? breaksOf(tx, m.offer!) : [];
}

/** Enabled ⇄ disabled; roles and bindings stay as they are. */
export function setModuleState(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  req: SetModuleStateRequest,
): Promise<ModuleEntity> {
  return lifecycle(tx, ctx, s, userId, id, async (tx, ctx, m) => {
    if (!m.row || m.row.status === 'uninstalled') throw new ApiFailure(409, 'module.not_installed');
    if (req.state === 'enabled') offered(m);
    else await assertNotConnected(tx, id);
    const row = await updateRow(
      tx,
      ctx,
      workspaceModules,
      m.row.id,
      { status: req.state },
      { expectedRev: req.rev },
    );
    return {
      row,
      change: req.state === 'enabled' ? 'enable' : 'disable',
      affected: (await grantsOf(tx, id)).holders,
    };
  });
}

/** Grants go, their snapshot stays for CC_MODULE_SNAPSHOT_DAYS; the plugin's records stay. */
export function uninstallModule(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  rev?: number,
): Promise<ModuleEntity> {
  return lifecycle(tx, ctx, s, userId, id, async (tx, ctx, m) => {
    if (!m.row || m.row.status === 'uninstalled') throw new ApiFailure(409, 'module.not_installed');
    await assertNotConnected(tx, id);
    const { snapshot, holders } = await takeGrants(tx, ctx, id, m.row.manifestSha256);
    await dropLinks(tx, ctx, id);
    const row = await updateRow(
      tx,
      ctx,
      workspaceModules,
      m.row.id,
      {
        status: 'uninstalled',
        uninstalledAt: sql`now()` as never,
        approvedPermissions: {},
        approvedHostScopes: [],
        aiTools: null,
        noConfirm: {},
        grantsSnapshot: snapshot,
      },
      { expectedRev: rev },
    );
    return { row, change: 'uninstall', before: { grants: snapshot }, affected: holders };
  });
}

/**
 * Takes the version on offer. Keys it adds or raises to high wait for a review (pendingKeys); keys it
 * drops lose their allowed grants now, so a later version bringing one back starts from nothing.
 * Host API scopes go the same way: dropped ones are taken back, new ones wait for the review.
 */
export const upgradeModule = (
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  req: UpgradeModuleRequest = {},
  env?: SealedEnv,
): Promise<ModuleEntity> => lifecycle(tx, ctx, s, userId, id, upgrading(id, req, env));

/**
 * What only waits after an upgrade (pendingKeys, scopes to approve); anything else a version brings that
 * needs the review is agreed to before it is taken (06 §12.7 第 2 条).
 */
const WAITS = new Set(['permission', 'host_scope', 'capability']);

const upgrading =
  (id: string, req: UpgradeModuleRequest, env: SealedEnv | undefined): Write =>
  async (tx, ctx, m) => {
    const { rev, approve = false } = req;
    if (!m.row || m.row.status === 'uninstalled') throw new ApiFailure(409, 'module.not_installed');
    const manifest = offered(m);
    const sha = manifestHash(manifest);
    if (sha === m.row.manifestSha256) throw new ApiFailure(409, 'module.up_to_date');
    const review = reviewOf(manifestOf(m.row), manifest);
    const held = review.filter((x) => !WAITS.has(x.kind));
    const breaks = await breaksOf(tx, manifest);
    if ((held.length || breaks.length) && !approve)
      throw new ApiFailure(409, 'module.review_required', {
        items: [...held.map((x) => x.name), ...breaks.map((b) => b.need)],
      });
    const agreed = approve ? review : [];
    const next = manifestKeys(manifest);
    const before = approvedOf(m.row);
    const dropped = new Set(
      [...manifestKeys(manifestOf(m.row)).keys()].filter((k) => !next.has(k)),
    );
    const { snapshot, holders } = await takeGrants(tx, ctx, id, sha, dropped);
    // the values kept go on with a version that adds none; one that does brings them all (envToKeep)
    if (env === undefined && upgradeEnvOf(m))
      throw new ApiFailure(400, 'module.deploy_env_required', { names: addedEnv(m).join(', ') });
    const deploySecretId =
      env === undefined ? m.row.deploySecretId : await storeEnv(tx, ctx, m.row.deploySecretId, env);
    const row = await updateRow(
      tx,
      ctx,
      workspaceModules,
      m.row.id,
      {
        version: manifest.version,
        manifestJson: manifest,
        manifestSha256: sha,
        deploySecretId,
        noConfirm: noConfirmAfter(m.row, manifest),
        // a reviewed key keeps the level it was reviewed at; a lowered risk needs no new review.
        // 同意并升级: every key of the new version as it is
        approvedPermissions: approve
          ? (Object.fromEntries(next) as Approved)
          : Object.fromEntries(
              Object.entries(before)
                .filter(([k]) => next.has(k))
                .map(([k, risk]) => [k, next.get(k) === 'normal' ? 'normal' : risk]),
            ),
        approvedHostScopes: [
          ...m.row.approvedHostScopes,
          ...agreed.filter((x) => x.kind === 'host_scope').map((x) => x.name),
        ].filter((x) => manifest.host_scopes?.includes(x as HostScope)),
        approvedSecrets: [
          ...m.row.approvedSecrets,
          ...agreed.filter((x) => x.kind === 'secret').map((x) => x.name),
        ].filter((k) => secretFieldsOf(manifest).some((f) => f.key === k)),
      },
      { expectedRev: rev },
    );
    return {
      row,
      change: 'upgrade',
      before: { version: m.row.version, manifest_sha256: m.row.manifestSha256 },
      after: {
        pending: [...pendingKeys(row)],
        agreed: agreed.map((x) => `${x.kind}:${x.name}`),
        dropped: [...dropped],
        taken: snapshot.roles,
        host_scopes: row.approvedHostScopes,
      },
      affected: holders,
    };
  };

/**
 * What the AI colleague may do with each tool (06 §16.13): off, after a card, or at once (reading tools
 * only). Tools left out stay as they are; saving marks every tool there is now as seen.
 */
export function setAiTools(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  req: SetAiToolsRequest,
): Promise<ModuleEntity> {
  return lifecycle(tx, ctx, s, userId, id, async (tx, ctx, m) => {
    if (m.state !== 'enabled' || !m.row)
      throw new ApiFailure(
        409,
        m.state === 'disabled' ? 'module.disabled' : 'module.not_installed',
      );
    const now = aiToolsOf(m.row);
    const stray = Object.keys(req.tools).filter((x) => !now.some((t) => t.name === x));
    if (stray.length) throw new ApiFailure(400, 'module.tool_not_found', { tools: stray });
    const writing = now.filter((t) => req.tools[t.name] === 'direct' && t.kind !== 'read');
    if (writing.length)
      throw new ApiFailure(400, 'module.not_a_reading_tool', { tools: writing.map((t) => t.name) });
    const before = Object.fromEntries(now.map((t) => [t.name, t.mode]));
    const after = { ...before, ...req.tools };
    const row = await updateRow(
      tx,
      ctx,
      workspaceModules,
      m.row.id,
      { aiTools: { tools: after, known: now.map((t) => t.name) } },
      { expectedRev: req.rev },
    );
    return {
      row,
      change: 'ai_tools',
      before: { ai_tools: before },
      after: { ai_tools: after },
      affected: [],
    };
  });
}

/**
 * 「流程里免确认」 (06 §12.7 第 4 条): which tools a flow's step runs without asking. Only the card is
 * waived: the keys, the install policy and the project are checked for each step as before.
 */
export function setNoConfirm(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  req: SetNoConfirmRequest,
): Promise<ModuleEntity> {
  return lifecycle(tx, ctx, s, userId, id, async (tx, ctx, m) => {
    if (m.state !== 'enabled' || !m.row)
      throw new ApiFailure(
        409,
        m.state === 'disabled' ? 'module.disabled' : 'module.not_installed',
      );
    const now = new Map((flowTools(m) ?? []).map((t) => [t.name, t]));
    const stray = Object.keys(req.tools).filter((x) => !now.has(x));
    if (stray.length) throw new ApiFailure(400, 'module.tool_not_found', { tools: stray });
    const locked = Object.keys(req.tools).filter((x) => req.tools[x] && now.get(x)!.always_asked);
    if (locked.length) throw new ApiFailure(400, 'module.tool_always_asks', { tools: locked });
    const before = m.row.noConfirm;
    const after = Object.fromEntries([
      ...Object.entries(before).filter(([x]) => !(x in req.tools)),
      ...Object.entries(req.tools).flatMap(([x, on]) => (on ? [[x, 'on'] as const] : [])),
    ]);
    const row = await updateRow(
      tx,
      ctx,
      workspaceModules,
      m.row.id,
      { noConfirm: after },
      { expectedRev: req.rev },
    );
    return {
      row,
      change: 'no_confirm',
      before: { no_confirm: before },
      after: { no_confirm: after },
      affected: [],
    };
  });
}

/**
 * The review of what an upgrade added or raised: from now on roles may be given the keys and the
 * plugin may call the Host API scopes. Scopes left out at install are approved here too.
 */
export function approvePermissions(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  req: ApproveModulePermissionsRequest,
): Promise<ModuleEntity> {
  return lifecycle(tx, ctx, s, userId, id, async (tx, ctx, m) => {
    if (m.state !== 'enabled' || !m.row)
      throw new ApiFailure(
        409,
        m.state === 'disabled' ? 'module.disabled' : 'module.not_installed',
      );
    const keys = req.keys ?? [];
    const scopes = req.host_scopes ?? [];
    if (!keys.length && !scopes.length) throw new ApiFailure(400, 'module.nothing_to_approve');
    assertDeclared(manifestOf(m.row), scopes);
    const pending = pendingKeys(m.row);
    const stray = keys.filter((k) => !pending.has(k));
    if (stray.length) throw new ApiFailure(400, 'module.key_not_pending', { keys: stray });
    const risk = manifestKeys(manifestOf(m.row));
    const approved = Object.fromEntries(keys.map((k) => [k, risk.get(k)!]));
    const row = await updateRow(tx, ctx, workspaceModules, m.row.id, {
      approvedPermissions: { ...approvedOf(m.row), ...approved },
      approvedHostScopes: [...new Set([...m.row.approvedHostScopes, ...scopes])],
    });
    return {
      row,
      change: 'approve',
      after: { approved, host_scopes: scopes },
      affected: (await grantsOf(tx, id)).holders,
    };
  });
}

// ---------- the plugin's own records (06 §12.3) ----------

/** The caller's keys where the record is: in the ticket's project, else the workspace. */
async function recordScope(tx: Tx, userId: string, ticketId: string | undefined) {
  if (!ticketId) return { projectId: null, perms: await permissionsOf(tx, userId) };
  const [t] = await tx
    .select({ projectId: tickets.projectId })
    .from(tickets)
    .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)));
  if (!t) throw new ApiFailure(404, 'ticket.not_found');
  return { projectId: t.projectId, perms: await permissionsOf(tx, userId, t.projectId) };
}

/**
 * Reading needs one of the plugin's reading keys; a plugin that declares none is read by whoever
 * holds any key of it. Open while the plugin is disabled.
 */
function needRead(m: Module, perms: ReadonlySet<string>) {
  const keys = m.row ? [...manifestKeys(manifestOf(m.row)).keys()] : [];
  const reading = keys.filter(isReadKey);
  if (m.state === 'enabled' || m.state === 'disabled') {
    const open = reading.length
      ? reading.some((k) => keyGate(m.state, m.row, k, perms).allowed)
      : keys.some((k) => perms.has(k));
    if (open) return;
    throw new ApiFailure(403, 'auth.forbidden', { permission: reading[0] ?? keys[0] ?? null });
  }
  throw new ApiFailure(403, 'module.not_installed');
}

export function listRecords(
  db: Db,
  s: ModuleSettings,
  userId: string,
  ws: string,
  id: string,
  q: ModuleRecordQuery,
): Promise<ModuleRecordList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const m = await moduleOf(tx, s, id);
    const { perms } = await recordScope(tx, userId, q.ticket_id);
    needRead(m, perms);
    // the plugin's cards and badges are the core's to show
    return recordPage(tx, id, q);
  });
}

/** Writing goes under one of the plugin's writing keys, refused at layer 0 while it is disabled. */
export async function addRecord(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  req: AddModuleRecordRequest,
): Promise<ModuleRecordRow> {
  const m = await moduleOf(tx, s, id);
  const key = extKey(id, req.action);
  if (isReadKey(key)) throw new ApiFailure(400, 'module.action_read_only');
  const { projectId, perms } = await recordScope(tx, userId, req.ticket_id);
  need(m, key, perms);
  const [row] = await tx
    .insert(moduleRecords)
    .values({
      workspaceId: ctx.workspaceId,
      moduleId: id,
      projectId,
      ticketId: req.ticket_id ?? null,
      entityType: req.entity_type,
      data: req.data,
      createdBy: userId,
    })
    .returning();
  return wireRecord(row!);
}
