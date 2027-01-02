// Connectors, repositories, the probe and the trial build (docs/06 §2.4, §10.3; 01 §11 steps 1–2).
// Credentials go through the plugin in memory and are stored sealed (secrets.ts); responses only ever
// carry a hint. New repositories are read-only until someone makes them writable, which puts them in a
// project (1:1 by default) and probes them.
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  isSealed,
  KERNEL_GIT,
  KERNEL_LOCAL,
  type ConnectorUsage,
  type DeleteConfigQuery,
  type DeleteResult,
  type ProbeNote,
  type ProjectBusyData,
  type RemoteRepo,
  type RepoUsage,
  type CreateConnectorRequest,
  type UpdateConnectorRequest,
  type RepoRow,
  type RepoSettings,
  type RepoSpec,
  type UpdateRepoRequest,
  type VerifyConnectorRequest,
  type VerifyResult,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, getTableColumns, inArray, isNull, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { SNAPSHOT_READ, withAllProjects, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import { projectFacts } from '../repo/work-repo.ts';
import { waitingByProject } from './work-list-service.ts';
import type { ClientSource } from '../db/events.ts';
import {
  connectors,
  flowInstances,
  nodeRuns,
  projects,
  releaseConfigs,
  repoTargets,
  repos,
  secretItems,
} from '../db/schema/index.ts';
import { PROJECT_CHILD_TABLES } from '../db/soft-deletable.ts';
import { insertRow, onTopOf, softDelete, updateRow } from '../db/write.ts';
import { PLAN_SCHEMA_VERSION, type Plan } from '../orchestrator/advance.ts';
import { pgOrchestrator } from '../orchestrator/flow.ts';
import { queueCodeFetch } from './code-fetch-queue.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { namedIn } from './named.ts';
import { deleteEventOf, purgeSecret } from './oplog-service.ts';
import {
  codeSourceOf,
  connectorOf,
  listsRepos,
  type ConnectorRegistry,
  type Connectors,
} from './plugins.ts';
import { probeRepo } from './probe.ts';
import { assertConnectable, connectorsIn, type ConnectorSources } from './workspace-connectors.ts';
import { bindingOf, kernelOf, slotConnector, slotServiceOf } from './code-slots.ts';
import { credentialOf, secretColumns, type SecretColumns } from './secrets.ts';
import { repoDirs } from './repo-dirs.ts';
import { policyPatch, releaseDefaults } from './scoped-config-service.ts';
import { assertOwnComputer } from './local-folders.ts';
import { grants, RELEASE_UNFINISHED, ROUND_ACTIVE } from '@cloudcraft/core-protocol';

export interface SourceSettings extends ConnectorSources {
  masterKey: Buffer;
  connectors: ConnectorRegistry;
  /**
   * where the deployment's market file is served (06 §12.7 第 5 条): its plugins are on offer to every
   * workspace, certified; null: none
   */
  presetMarket?: string | null;
  /** days an uninstalled plugin keeps its grants snapshot (default 30) */
  moduleSnapshotDays?: number;
  /** the longest one plugin call may take on this deployment: a workspace's 调用上限 only shortens it */
  callTimeoutMs?: number;
  /** hours between two reads of an external market (default 24, 06 §12.6 第 2 条) */
  marketSyncHours?: number;
  /** where a connector service fetches built files from (short-lived links, 06 §12.5) */
  artifactLinkBase?: string;
  /** how much of a platform's repository list is read for its groups (ai-access-service.ts) */
  repoGroups?: RepoGroupLimits;
  /** searching repositories' code (code-search-service.ts); without it none is fetched or searched */
  codeSearch?: CodeSearchSettings;
}

export interface RepoGroupLimits {
  maxPages: number;
  /** pages asked for at the same time once there is more than one */
  atOnce: number;
  /** the longest the whole reading is waited for; one page has the plugins' own timeout */
  waitMs: number;
}

export interface CodeSearchSettings {
  /** where the copies searched are kept; cc-sys writes them, whoever searches reads them */
  dir: string;
  /** the longest one repository is waited for */
  waitMs: number;
  /** how often a copy is fetched again */
  refreshMs: number;
}

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; value: unknown }>();

export async function need(tx: Tx, userId: string, key: string) {
  if (!grants(await permissionsOf(tx, userId), key))
    throw new ApiFailure(403, 'auth.forbidden', { permission: key });
}

/** The connector types the workspace can connect (06 §10.3), with the schemas their drawers render. */
export function listPlugins(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  category?: string,
) {
  return inWorkspace(db, userId, ws, async (tx) =>
    [...(await connectorsIn(tx, s)).values()]
      .map((p) => p.manifest)
      // local folders are picked on the computer they are on, never filled in a form (M3k)
      .filter((m) => m.id !== KERNEL_LOCAL && (!category || m.category === category))
      .map((m) => ({
        id: m.id,
        name: m.name,
        category: m.category,
        icon: m.icon ?? null,
        config_schema: m.configSchema,
        auth_schema: m.authSchema,
        personal_auth_schema: m.personalAuthSchema ?? null,
        target_schema: m.targetSchema ?? null,
        trigger_schema: 'triggerSchema' in m ? (m.triggerSchema as never) : null,
      })),
  );
}

export function verifyConnector(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  req: VerifyConnectorRequest,
) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:connectors:manage');
    await assertConnectable(tx, req.plugin_id);
    if (req.plugin_id === KERNEL_LOCAL) await assertOwnComputer(tx, userId, req.config);
    const plugin = await pluginFor(tx, s, ws, req.plugin_id, req.config);
    return plugin.verify(req.config, req.credential);
  });
}

const connectorRow = (c: typeof connectors.$inferSelect, hint: string) => ({
  id: c.id,
  plugin_id: c.pluginId,
  name: c.name,
  category: c.category,
  config: c.config as Record<string, unknown>,
  credential_hint: hint ? `•••• ${hint}` : '••••',
  status: c.status,
  rev: c.rev,
  ticket_fields: c.ticketFields,
  field_unmatched: c.fieldUnmatched,
});

function throwVerifyFailure(check: VerifyResult): never {
  if (check.error_code) throw new ApiFailure(400, check.error_code, check.error_data);
  throw new ApiFailure(400, 'connector.verify_failed', { error_raw: check.error_raw });
}

/** A connector that worked when it was tried, its credential sealed: ready to be written. */
export interface NewConnector {
  verify: VerifyResult;
  config: Record<string, unknown>;
  category: string;
  sealed: SecretColumns;
}

/** Verified outside any transaction (network); a connector whose credential does not work is not saved. */
export async function newConnector(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  req: VerifyConnectorRequest,
): Promise<NewConnector> {
  const verify = await verifyConnector(db, s, userId, ws, req);
  if (!verify.ok) throwVerifyFailure(verify);
  return inWorkspace(db, userId, ws, async (tx) => ({
    verify,
    config: verify.normalized_url ? { ...req.config, url: verify.normalized_url } : req.config,
    category: connectorOf(await connectorsIn(tx, s), req.plugin_id).manifest.category,
    sealed: await secretColumns(tx, s.masterKey, req.credential),
  }));
}

export async function insertConnector(
  tx: Tx,
  ctx: ActorCtx,
  { plugin_id, name }: Pick<CreateConnectorRequest, 'plugin_id' | 'name'>,
  made: NewConnector,
) {
  // a plugin's connector type: the plugin it came with must be on
  await assertConnectable(tx, plugin_id, ctx);
  // a release provider's credential (upload key) is a workspace secret, never a bot's
  const credentialClass = made.category === 'release' ? 'workspace_secret' : 'shared_readonly';
  const secret = await insertRow(tx, ctx, secretItems, { credentialClass, ...made.sealed });
  return insertRow(tx, ctx, connectors, {
    name,
    pluginId: plugin_id,
    category: made.category,
    config: made.config,
    credentialClass,
    secretId: secret.id,
  });
}

/** One shared connector as its page shows it. */
export function getConnector(db: Db, userId: string, ws: string, id: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:connectors:manage');
    const c = await sharedConnector(tx, id);
    const [secret] = c.secretId
      ? await tx
          .select({ hint: secretItems.hint })
          .from(secretItems)
          .where(eq(secretItems.id, c.secretId))
      : [];
    return connectorRow(c, secret?.hint ?? '');
  });
}

export function listConnectors(db: Db, s: ConnectorSources, userId: string, ws: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    const types = grants(await permissionsOf(tx, userId), 'core:connectors:manage')
      ? await connectorsIn(tx, s)
      : null;
    const rows = await tx
      .select({ c: connectors, hint: secretItems.hint })
      .from(connectors)
      .leftJoin(secretItems, eq(secretItems.id, connectors.secretId))
      // personal accounts (scope 'user') are listed under 我的账号, never here
      .where(and(isNull(connectors.deletedAt), eq(connectors.scope, 'workspace')))
      .orderBy(asc(connectors.createdAt));
    const usage = await connectorUsage(tx);
    const refused = await refusedCollectors(tx);
    return rows.map((r) => ({
      ...connectorRow(r.c, r.hint ?? ''),
      usage: usage.get(r.c.id) ?? { projects: 0, repos: 0, release_configs: 0, triggers: 0 },
      auth_failed: refused.has(r.c.id),
      ...(types && listsRepos(types, r.c.pluginId) ? { ai_access: r.c.aiAccess } : {}),
    }));
  });
}

export async function sharedConnector(tx: Tx, id: string) {
  const [c] = await tx
    .select()
    .from(connectors)
    .where(
      and(eq(connectors.id, id), eq(connectors.scope, 'workspace'), isNull(connectors.deletedAt)),
    );
  if (!c) throw new ApiFailure(404, 'connector.not_found');
  return c;
}

/** What still uses a shared connector: attached repositories and release settings (06 §10.3 item 1). */
async function usageOf(tx: Tx, id: string): Promise<ConnectorUsage | null> {
  const rs = await tx
    .select({ path: repos.path })
    .from(repos)
    .where(and(eq(repos.connectorId, id), isNull(repos.deletedAt)))
    .orderBy(asc(repos.path));
  // a release setting counts only while its repository is still in the project
  const [{ n }] = (await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(releaseConfigs)
    .innerJoin(
      repoTargets,
      and(eq(repoTargets.id, releaseConfigs.repoTargetId), isNull(repoTargets.deletedAt)),
    )
    .where(and(eq(releaseConfigs.providerConnectorId, id), isNull(releaseConfigs.deletedAt)))) as [
    { n: number },
  ];
  return rs.length || n ? { repos: rs.map((r) => r.path), release_configs: n } : null;
}

const forgetRemote = (ws: string, connectorId: string) => {
  for (const k of cache.keys()) if (k.startsWith(`${ws}:${connectorId}:`)) cache.delete(k);
};

/** 测试连接: what is stored, as it is — never sent to an address someone only typed. */
export async function testStored(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  id: string,
): Promise<VerifyResult> {
  const o = await inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:connectors:manage');
    await sharedConnector(tx, id);
    const o = await openConnector(tx, s, id);
    if (o.connector.pluginId === KERNEL_LOCAL) await assertOwnComputer(tx, userId, o.config);
    return { ...o, plugin: await pluginFor(tx, s, ws, o.connector.pluginId, o.config) };
  });
  return o.plugin.verify(o.config, o.credential);
}

/** The settings a connector can have, key → name: its type's, and what is stored besides. null: its type does not say. */
export function settingsOf(
  types: Connectors,
  c: Pick<typeof connectors.$inferSelect, 'pluginId' | 'config'>,
): Map<string, string> | null {
  const schema = types.get(c.pluginId)?.manifest.configSchema as
    { properties?: Record<string, { title?: string }> } | undefined;
  if (!schema?.properties || !Object.keys(schema.properties).length) return null;
  return new Map([
    ...Object.keys(c.config as object).map((k) => [k, k] as const),
    ...Object.entries(schema.properties).map(([k, f]) => [k, f.title ?? k] as const),
  ]);
}

/** Settings and a credential that were verified, ready to be written; the credential is sealed. */
export interface ConnectorChange {
  verify: VerifyResult;
  config: Record<string, unknown>;
  /** the settings were given, or the platform gave its address in another form */
  given: boolean;
  sealed: SecretColumns | null;
}

/**
 * Verified with what will be stored — a field left out keeps the stored value — outside any transaction
 * (network). A connector whose settings do not work is not changed. `credential` is the opened one: it
 * stays in the process that holds the key.
 */
export async function triedChange(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  id: string,
  req: Pick<UpdateConnectorRequest, 'config' | 'credential'>,
): Promise<{ change: ConnectorChange; credential: Record<string, unknown> }> {
  const o = await inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:connectors:manage');
    await sharedConnector(tx, id);
    const o = await openConnector(tx, s, id);
    const fresh = Object.fromEntries(
      Object.entries(req.credential ?? {}).filter(([, v]) => v !== '' && v != null),
    );
    const config = { ...o.config, ...(req.config ?? {}) };
    if (o.connector.pluginId === KERNEL_LOCAL) await assertOwnComputer(tx, userId, config);
    // 数据加密 on: a new credential comes sealed whole, and replaces the stored one
    if (isSealed(o.credential) && Object.keys(fresh).length && !isSealed(fresh))
      throw new ApiFailure(400, 'encryption.plaintext_refused');
    return {
      plugin: await pluginFor(tx, s, ws, o.connector.pluginId, config),
      config,
      credential: isSealed(fresh) ? fresh : { ...o.credential, ...fresh },
      rotated: Object.keys(fresh).length > 0,
    };
  });
  const verify = await o.plugin.verify(o.config, o.credential);
  if (!verify.ok) throwVerifyFailure(verify);
  const change: ConnectorChange = {
    verify,
    config: verify.normalized_url ? { ...o.config, url: verify.normalized_url } : o.config,
    given: req.config !== undefined || !!verify.normalized_url,
    sealed: o.rotated
      ? await inWorkspace(db, userId, ws, (tx) => secretColumns(tx, s.masterKey, o.credential))
      : null,
  };
  return { change, credential: o.credential };
}

/** Disabling refuses with connector.in_use while repositories or release settings use it. */
export async function assertCanDisable(tx: Tx, c: typeof connectors.$inferSelect) {
  if (c.status === 'disabled') return;
  const usage = await usageOf(tx, c.id);
  if (usage) throw new ApiFailure(409, 'connector.in_use', usage);
}

/** 编辑连接器: a new credential replaces the old ciphertext in place. */
export async function saveConnector(
  tx: Tx,
  ctx: ActorCtx,
  id: string,
  req: Pick<UpdateConnectorRequest, 'name' | 'status' | 'rev'>,
  change: ConnectorChange | null,
) {
  const c = await sharedConnector(tx, id);
  if (req.status === 'disabled') await assertCanDisable(tx, c);
  if (change?.sealed && c.secretId) {
    const [sec] = await tx.select().from(secretItems).where(eq(secretItems.id, c.secretId));
    await updateRow(tx, ctx, secretItems, c.secretId, {
      ...change.sealed,
      keyEpoch: (sec?.keyEpoch ?? 0) + 1,
    } as never);
  }
  return await updateRow(
    tx,
    ctx,
    connectors,
    id,
    {
      ...(req.name ? { name: req.name.trim() } : {}),
      ...(change?.given ? { config: change.config } : {}),
      // the groups chosen are the old platform's: one of the same name elsewhere was never granted.
      // Which setting is the address only the plugin knows, so any of them counts (06 §16.20.1 第 39 条)
      ...(change && !isDeepStrictEqual(change.config, c.config)
        ? { aiAccess: { mode: 'attached', groups: [] } }
        : {}),
      ...(req.status ? { status: req.status } : {}),
    } as never,
    { expectedRev: req.rev },
  );
}

export function readConnector(db: Db, userId: string, ws: string, id: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    const c = await sharedConnector(tx, id);
    const [sec] = c.secretId
      ? await tx
          .select({ hint: secretItems.hint })
          .from(secretItems)
          .where(eq(secretItems.id, c.secretId))
      : [];
    return connectorRow(c, sec?.hint ?? '');
  });
}

/** What goes with a shared connector when it is deleted — people's own accounts under it; refused while in use. */
export async function removableConnector(tx: Tx, id: string) {
  const usage = await usageOf(tx, id);
  if (usage) throw new ApiFailure(409, 'connector.in_use', usage);
  return tx
    .select({ id: connectors.id, secretId: connectors.secretId })
    .from(connectors)
    .where(and(eq(connectors.parentConnectorId, id), isNull(connectors.deletedAt)));
}

/**
 * Soft delete (06 §2.11), refused with connector.in_use like disabling; people's own accounts kept
 * under it go with it in one batch, and come back with it. With purge_secret (the credential leaked)
 * the secrets are destroyed now; a restore then brings back a disabled shell to re-enter.
 */
export async function deleteConnector(
  tx: Tx,
  ctx: ActorCtx,
  id: string,
  q: DeleteConfigQuery = {},
): Promise<DeleteResult> {
  const c = await sharedConnector(tx, id);
  const accounts = await removableConnector(tx, id);
  const batchId = crypto.randomUUID();
  const reason = q.reason?.trim() || null;
  for (const p of accounts) {
    if (q.purge_secret) await purgeSecret(tx, ctx, p.secretId);
    await softDelete(tx, ctx, connectors, p.id, { reason, batchId });
  }
  if (q.purge_secret) await purgeSecret(tx, ctx, c.secretId);
  await softDelete(tx, ctx, connectors, id, { reason, batchId });
  forgetRemote(ctx.workspaceId, id);
  return { ok: true as const, event_id: await deleteEventOf(tx, id) };
}

/** A shared connector with its credential opened, whatever kind of plugin it is. */
export async function openConnector(tx: Tx, s: SourceSettings, connectorId: string) {
  const [row] = await tx
    .select({ c: connectors, secret: secretItems })
    .from(connectors)
    .innerJoin(secretItems, eq(secretItems.id, connectors.secretId))
    .where(and(eq(connectors.id, connectorId), isNull(connectors.deletedAt)));
  const credential = row ? credentialOf(s.masterKey, row.secret) : null;
  if (!row || !credential) throw new ApiFailure(404, 'connector.not_found');
  // sealed (数据加密): passed on as it is, to whoever can open it
  return { connector: row.c, config: row.c.config as Record<string, unknown>, credential };
}

/**
 * A connector's plugin for these settings: a repository the core's own Git keeps bound to a service has
 * its code slots called on that service (06 §12.5, code-slots.ts).
 */
export async function pluginFor(
  tx: Tx,
  s: SourceSettings,
  ws: string,
  pluginId: string,
  config: Record<string, unknown>,
) {
  const b = pluginId === KERNEL_GIT ? bindingOf(config) : null;
  if (!b) return connectorOf(await connectorsIn(tx, s), pluginId);
  return slotConnector(await slotServiceOf(tx, s.masterKey, ws, b), kernelOf(s.connectors));
}

/** The code-source connector with its credential opened, for one call in this request. */
export async function opened(tx: Tx, s: SourceSettings, connectorId: string) {
  const o = await openConnector(tx, s, connectorId);
  if (o.connector.status === 'disabled') throw new ApiFailure(409, 'connector.disabled');
  const b = o.connector.pluginId === KERNEL_GIT ? bindingOf(o.config) : null;
  if (!b) return { ...o, plugin: codeSourceOf(await connectorsIn(tx, s), o.connector.pluginId) };
  const svc = await slotServiceOf(tx, s.masterKey, o.connector.workspaceId, b);
  return { ...o, plugin: slotConnector(svc, kernelOf(s.connectors)) };
}

export function remoteRepos(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  connectorId: string,
  q: { search?: string; page: number; refresh: boolean },
) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:projects:manage');
    const o = await opened(tx, s, connectorId);
    // its version too: settings are also changed by the AI's process, which cannot clear this one's
    const key = `${ws}:${connectorId}:${o.connector.rev}:${q.search ?? ''}:${q.page}`;
    const hit = cache.get(key);
    if (hit && !q.refresh && Date.now() - hit.at < CACHE_MS) return hit.value;
    const r = await o.plugin.listRepos(o.config, o.credential, {
      search: q.search,
      page: q.page,
      perPage: 30,
    });
    const value = {
      items: r.items,
      next_cursor: r.has_more ? String(q.page + 1) : null,
      has_more: r.has_more,
    };
    cache.set(key, { at: Date.now(), value });
    return value;
  });
}

/** 微调抽屉的主干 / 测试分支下拉 (06 §10.3 item 4): the repository's remote branches, by name. */
export function repoBranches(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  repoId: string,
  search?: string,
) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:projects:manage');
    const [repo] = await tx
      .select()
      .from(repos)
      .where(and(eq(repos.id, repoId), isNull(repos.deletedAt)));
    if (!repo) throw new ApiFailure(404, 'repo.not_found');
    if (!repo.connectorId || !repo.remoteRepoId)
      return { items: [], next_cursor: null, has_more: false };
    const o = await opened(tx, s, repo.connectorId);
    const items = await o.plugin.listBranches(o.config, o.credential, repo.remoteRepoId, {
      search,
      perPage: 50,
    });
    return { items, next_cursor: null, has_more: false };
  });
}

/** What the AI does in a person's name when it connects a repository (06 §16.20.1 第 40 条). */
export interface ConnectVia {
  clientSource?: ClientSource;
  /** throws unless that is still allowed; asked in the transaction that writes, before it does */
  still?: (tx: Tx, repo: { connectorId: string; path: string }) => Promise<void>;
}

const byWay = ({ clientSource }: ConnectVia) => (clientSource ? { clientSource } : {});

const attachedAs = (tx: Tx, connectorId: string, remoteId: string) =>
  tx
    .select()
    .from(repos)
    .where(
      and(
        eq(repos.connectorId, connectorId),
        eq(repos.remoteRepoId, remoteId),
        isNull(repos.deletedAt),
      ),
    );

/** Repositories to attach, as their platform names them now. */
export interface RemotePick {
  connectorId: string;
  /** folders on a computer (M3k), not a platform's */
  local: boolean;
  /** what was asked for; `remote` null: attached already */
  items: { id: string; remote: RemoteRepo | null }[];
}

/**
 * Asks the platform for the repositories to attach: by its ids (a page), or by names somebody said.
 * Nothing named: refused with the ones there are to choose from.
 */
export async function askRepos(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  req: { connector_id: string; remote_ids?: string[]; named?: string[] },
): Promise<RemotePick> {
  const { connector_id: connectorId } = req;
  const { o, attached } = await inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:projects:manage');
    const o = await opened(tx, s, connectorId);
    const attached = new Set<string>();
    for (const id of req.remote_ids ?? [])
      if ((await attachedAs(tx, connectorId, id)).length) attached.add(id);
    return { o, attached };
  });
  const list = async (search?: string) =>
    (await o.plugin.listRepos(o.config, o.credential, { search, page: 1, perPage: 30 })).items;
  const items: RemotePick['items'] = [];
  for (const id of req.remote_ids ?? [])
    items.push({
      id,
      remote: attached.has(id) ? null : await o.plugin.getRepo(o.config, o.credential, id),
    });
  for (const said of req.named ?? []) {
    const found = await list(said.trim());
    const all = found.length ? found : await list();
    const { id } = namedIn(
      all.map((r) => ({ id: r.remote_id, name: r.path })),
      said,
      'repo.remote',
    );
    items.push({ id, remote: all.find((r) => r.remote_id === id)! });
  }
  if (!items.length) {
    const names = (await list()).map((r) => r.path).join(tr('ob.list_sep'));
    throw new ApiFailure(409, 'repo.say_which', { names });
  }
  return { connectorId, local: o.connector.pluginId === KERNEL_LOCAL, items };
}

/** New repositories join read-only (06 §10.3: no accidental write access); two at a time for one leave one row. */
export async function saveRepos(
  tx: Tx,
  ctx: ActorCtx,
  { connectorId, local, items }: RemotePick,
  via: ConnectVia = {},
): Promise<string[]> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:attach_repos'), hashtext(${connectorId}))`,
  );
  const out: string[] = [];
  for (const { id, remote: r } of items) {
    const [existing] = await attachedAs(tx, connectorId, id);
    const path = r?.path ?? existing?.path;
    if (path) await via.still?.(tx, { connectorId, path });
    if (existing) {
      out.push(existing.id);
      continue;
    }
    // removed from the workspace since it was looked up
    if (!r) throw new ApiFailure(404, 'repo.not_found');
    // the same repository under a new remote id (recreated or moved on the platform): known by
    // its path, so it keeps its project and settings instead of becoming a second row
    const [samePath] = await tx
      .select()
      .from(repos)
      .where(
        and(eq(repos.connectorId, connectorId), eq(repos.path, r.path), isNull(repos.deletedAt)),
      );
    if (samePath) {
      await updateRow(tx, ctx, repos, samePath.id, {
        ...(local ? { localPath: r.remote_id } : {}),
        remoteRepoId: r.remote_id,
        cloneUrl: r.clone_url,
        defaultBranch: r.default_branch,
      } as never);
      out.push(samePath.id);
      continue;
    }
    const row = await insertRow(tx, ctx, repos, {
      // a folder on a computer is known by its path there too (M3k)
      ...(local ? { sourceType: 'local', localPath: r.remote_id } : {}),
      connectorId,
      remoteRepoId: r.remote_id,
      path: r.path,
      cloneUrl: r.clone_url,
      defaultBranch: r.default_branch,
    });
    out.push(row.id);
    // fetched right away, so the first question about its code need not wait
    if (!local) await queueCodeFetch(tx, ctx, row.id);
  }
  return out;
}

/** 收单时把要改的仓库接进来（find-code-attach.ts）：问平台和写库连着做 */
export async function attachRepos(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  req: { connector_id: string; remote_ids: string[] },
  via: ConnectVia = {},
) {
  const pick = await askRepos(db, s, { userId, ws }, req);
  const write = async (tx: Tx, ctx: ActorCtx) => {
    await need(tx, userId, 'core:projects:manage');
    return { items: await repoRows(tx, await saveRepos(tx, ctx, pick, via)) };
  };
  return inWorkspace(db, userId, ws, write, undefined, byWay(via));
}

/** What the probe keeps next to its guess: how the repo depends on its siblings (04 §5). */
export interface ProbedDeps {
  /** siblings linked by `link:../<name>` / `file:../<name>` */
  link_deps?: string[];
  /** package.json name */
  package_name?: string | null;
  /** package names depended on by a version range (npm registry), with the range */
  version_deps?: Record<string, string>;
}

/** The probe's guess without the bookkeeping kept next to it. */
function detectedOf(meta: unknown): RepoSettings {
  const d = { ...(meta as RepoSettings & ProbedDeps) };
  delete d.link_deps;
  delete d.package_name;
  delete d.version_deps;
  return d;
}

export function effective(
  t: Pick<typeof repoTargets.$inferSelect, 'autoDetectedMeta' | 'manualOverrides'> | undefined,
): RepoSettings | null {
  if (!t?.autoDetectedMeta) return null;
  return { ...detectedOf(t.autoDetectedMeta), ...(t.manualOverrides as Partial<RepoSettings>) };
}

export async function repoRows(tx: Tx, ids?: string[]): Promise<RepoRow[]> {
  const rs = await tx
    .select()
    .from(repos)
    .where(
      and(
        isNull(repos.deletedAt),
        ids
          ? inArray(repos.id, ids.length ? ids : ['00000000-0000-0000-0000-000000000000'])
          : undefined,
      ),
    )
    .orderBy(asc(repos.path));
  const ts = await tx.select().from(repoTargets).where(isNull(repoTargets.deletedAt));
  return rs.map((r) => {
    const t = ts.find((x) => x.repoId === r.id);
    const meta = t?.autoDetectedMeta as
      (RepoSettings & { link_deps?: string[] }) | null | undefined;
    return {
      id: r.id,
      connector_id: r.connectorId,
      remote_repo_id: r.remoteRepoId,
      path: r.path,
      clone_url: r.cloneUrl,
      access_mode: r.accessMode as RepoRow['access_mode'],
      project_id: t?.projectId ?? null,
      settings: effective(t),
      detected: meta ? detectedOf(meta) : null,
      manual_overrides: Object.keys((t?.manualOverrides as object) ?? {}),
      probe: {
        state: (t?.probeState ?? 'pending') as RepoRow['probe']['state'],
        at: t?.probedAt?.toISOString() ?? null,
        notes: t?.probeNotes ?? [],
      },
      rev: r.rev,
    };
  });
}

export function listRepos(db: Db, userId: string, ws: string) {
  return inWorkspace(db, userId, ws, async (tx) => ({
    items: await repoRows(tx),
    next_cursor: null,
    has_more: false,
  }));
}

export type ProbeResult =
  | { ok: true; settings: RepoSettings; notes: ProbeNote[]; linkDeps: string[]; deps: ProbedDeps }
  | { ok: false; notes: ProbeNote[] };

/** Reads the repo through its connector and guesses its settings and the sibling repos it links to. */
async function detectWith(
  o: Awaited<ReturnType<typeof opened>>,
  repo: typeof repos.$inferSelect,
  packageDir: string,
): Promise<ProbeResult> {
  try {
    const read = (p: string) =>
      o.plugin.readFile(
        o.config,
        o.credential,
        repo.remoteRepoId!,
        packageDir === '.' ? p : `${packageDir}/${p}`,
        repo.defaultBranch,
      );
    const r = await probeRepo(read, repo.defaultBranch);
    const raw = await read('package.json');
    const pkg = raw
      ? (JSON.parse(raw) as {
          name?: string;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        })
      : null;
    const all = { ...pkg?.devDependencies, ...pkg?.dependencies };
    const linkDeps = Object.values({ ...pkg?.dependencies })
      .map((v) => /^(?:link|file):(?:\.\.\/)+([^/]+)\/?$/.exec(v)?.[1])
      .filter((x): x is string => !!x);
    // a range a registry resolves (1.2.3, ^1.2.3, ~1.2, >=1 <2); not link:, file:, workspace:, git or urls
    const versionDeps = Object.fromEntries(
      Object.entries(all).filter(([, v]) => /^[\^~>=<\s\d.x*|-]+$/i.test(v) && /\d/.test(v)),
    );
    return {
      ok: true,
      settings: r.settings,
      notes: r.notes,
      linkDeps,
      deps: { link_deps: linkDeps, package_name: pkg?.name ?? null, version_deps: versionDeps },
    };
  } catch (e) {
    return {
      ok: false,
      notes: [{ code: 'probe.failed', params: { error: (e as Error).message.slice(0, 500) } }],
    };
  }
}

async function saveProbe(
  tx: Tx,
  ctx: ActorCtx,
  target: typeof repoTargets.$inferSelect,
  r: ProbeResult | null,
) {
  if (!r) return;
  await updateRow(
    tx,
    ctx,
    repoTargets,
    target.id,
    (r.ok
      ? {
          autoDetectedMeta: { ...r.settings, ...r.deps },
          probeState: 'done',
          probedAt: sql`now()`,
          probeNotes: r.notes,
        }
      : { probeState: 'failed', probedAt: sql`now()`, probeNotes: r.notes }) as never,
  );
}

/**
 * The project of a writable repo this one is linked with (it links to that repo, or that repo links
 * to it: `link:../<name>`): they only build together, so a repo made writable joins it instead of a
 * project of its own. Not a project that has a repo of this name already: that one is what the link
 * means. A person may still put the two together (repo-dirs.ts).
 */
async function linkedProject(
  tx: Tx,
  repo: typeof repos.$inferSelect,
  linkDeps: string[],
): Promise<string | null> {
  const name = repo.path.split('/').pop()!;
  const rows = await tx
    .select({
      path: repos.path,
      projectId: repoTargets.projectId,
      meta: repoTargets.autoDetectedMeta,
    })
    .from(repoTargets)
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .where(and(isNull(repoTargets.deletedAt), isNull(repos.deletedAt)))
    .orderBy(asc(repoTargets.createdAt));
  const full = new Set(
    rows.filter((x) => x.path.split('/').pop() === name).map((x) => x.projectId),
  );
  const hit = rows.find((x) => {
    if (full.has(x.projectId)) return false;
    const other = x.path.split('/').pop()!;
    const deps = (x.meta as { link_deps?: string[] } | null)?.link_deps ?? [];
    return linkDeps.includes(other) || deps.includes(name);
  });
  return hit?.projectId ?? null;
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30) || 'project';

const placeOf = async (tx: Tx, repoId: string) =>
  (
    await tx
      .select()
      .from(repoTargets)
      .where(and(eq(repoTargets.repoId, repoId), isNull(repoTargets.deletedAt)))
  )[0];

export async function liveRepo(tx: Tx, id: string) {
  const [repo] = await tx
    .select()
    .from(repos)
    .where(and(eq(repos.id, id), isNull(repos.deletedAt)));
  if (!repo) throw new ApiFailure(404, 'repo.not_found');
  return repo;
}

/**
 * What the repository says its settings are, read outside any transaction. null: nothing to read it
 * through, or (`joining`) it has a project already.
 */
export async function readSetup(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  { id, joining }: { id: string; joining?: boolean },
): Promise<ProbeResult | null> {
  const at = await inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:projects:manage');
    const repo = await liveRepo(tx, id);
    const target = await placeOf(tx, id);
    if (!repo.connectorId || !repo.remoteRepoId || (joining && target)) return null;
    return { repo, dir: target?.packageDir ?? '.', o: await opened(tx, s, repo.connectorId) };
  });
  return at && detectWith(at.o, at.repo, at.dir);
}

/** 重新识别: keeps what was read; what a person typed stays over it. */
export async function saveSetup(tx: Tx, ctx: ActorCtx, repoId: string, r: ProbeResult | null) {
  const target = await placeOf(tx, repoId);
  if (!target) throw new ApiFailure(409, 'repo.no_project');
  if (!r) throw new ApiFailure(409, 'repo.no_connector');
  await saveProbe(tx, ctx, target, r);
}

/** Settings change only what was said (manual_overrides); `reset` gives fields back to the probe. */
export async function saveRepoSettings(
  tx: Tx,
  ctx: ActorCtx,
  repoId: string,
  { settings, reset }: { settings?: Partial<RepoSettings>; reset?: string[] },
  was?: Partial<RepoSettings>,
) {
  const target = await placeOf(tx, repoId);
  if (!target) throw new ApiFailure(409, 'repo.no_project');
  const overrides: Record<string, unknown> = {
    ...(target.manualOverrides as Record<string, unknown>),
    ...(await onTopOf(
      tx,
      ctx,
      { type: 'repo_targets', id: target.id, rev: target.rev },
      was,
      { ...effective(target) },
      { ...settings },
    )),
  };
  for (const k of reset ?? []) delete overrides[k];
  await updateRow(tx, ctx, repoTargets, target.id, { manualOverrides: overrides } as never);
}

/**
 * Writable: joins a project (the given one, or a new one named after the repo) and gets probed; a
 * writable repo can move to another project later. Made writable twice at once, it still gets one
 * project. `probed`: what readSetup read.
 */
export async function saveRepoAccess(
  tx: Tx,
  ctx: ActorCtx,
  id: string,
  req: Pick<UpdateRepoRequest, 'access_mode' | 'project_id' | 'rev'>,
  probed: ProbeResult | null,
  via: ConnectVia = {},
) {
  const [repo] = await tx
    .select()
    .from(repos)
    .where(and(eq(repos.id, id), isNull(repos.deletedAt)))
    .for('no key update');
  if (!repo) throw new ApiFailure(404, 'repo.not_found');
  if (repo.connectorId) await via.still?.(tx, { connectorId: repo.connectorId, path: repo.path });
  let current = repo;
  if (req.access_mode && req.access_mode !== repo.accessMode)
    current = await updateRow(tx, ctx, repos, id, { accessMode: req.access_mode } as never, {
      expectedRev: req.rev,
    });
  const target = await placeOf(tx, id);
  // which projects are seen was settled when this transaction began: the one somebody made for this
  // repository since is not among them, and a second one must not be made
  const taken = !target && !req.project_id && !!(await withAllProjects(tx, () => placeOf(tx, id)));
  if (current.accessMode === 'read_write' && !target && !taken) {
    let projectId =
      req.project_id ?? (probed?.ok ? await linkedProject(tx, current, probed.linkDeps) : null);
    if (!projectId) {
      // named after the repository; when another project has that name, after its whole path
      // (demo/demo-web), so pickers such as 新建工单 tell them apart
      const short = repo.path.split('/').pop()!;
      const tries = [
        { name: short, slug: slugify(short) },
        ...(repo.path === short ? [] : [{ name: repo.path, slug: slugify(repo.path) }]),
      ];
      for (const t of tries) {
        try {
          // a savepoint: a taken slug must not abort the whole transaction before the retry
          projectId = (await tx.transaction((sp) => insertRow(sp, ctx, projects, t))).id;
          break;
        } catch (e) {
          if (pgCode(e) !== '23505') throw e;
        }
      }
      projectId ??= (
        await insertRow(tx, ctx, projects, {
          name: repo.path,
          slug: `${slugify(repo.path)}-${id.slice(0, 4)}`,
        })
      ).id;
      // the creator sees the new project for the rest of this transaction (trigger
      // cc_project_visible_to_creator, functions.sql)
    }
    const joined = await insertRow(tx, ctx, repoTargets, {
      projectId,
      repoId: id,
      ...policyPatch((await releaseDefaults(tx)).defaults),
    });
    await saveProbe(tx, ctx, joined, probed);
  }
  // joining another project of the workspace (1 project, several repos: 06 §10.3 item 4)
  if (target && req.project_id && req.project_id !== target.projectId)
    await updateRow(tx, ctx, repoTargets, target.id, {
      projectId: req.project_id,
      // it comes after the ones already there: they keep their folder names (repo-dirs.ts)
      createdAt: sql`now()`,
    } as never);
}

/** 收单时把接进来的仓库改成可以改代码（find-code-attach.ts）：读仓库和写库连着做 */
export async function makeWritable(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string,
  via: ConnectVia,
): Promise<RepoRow> {
  const probed = await readSetup(db, s, { userId, ws }, { id, joining: true });
  const write = async (tx: Tx, ctx: ActorCtx) => {
    await need(tx, userId, 'core:projects:manage');
    await saveRepoAccess(tx, ctx, id, { access_mode: 'read_write' }, probed, via);
    return (await repoRows(tx, [id]))[0]!;
  };
  return inWorkspace(db, userId, ws, write, undefined, byWay(via));
}

export const readRepo = (db: Db, userId: string, ws: string, id: string) =>
  inWorkspace(db, userId, ws, async (tx) => {
    await liveRepo(tx, id);
    return (await repoRows(tx, [id]))[0]!;
  });

export type Repo = typeof repos.$inferSelect;
export type Project = typeof projects.$inferSelect;

/** The names of the projects it is in. */
export const projectsUsing = async (tx: Tx, repoId: string) =>
  (
    await tx
      .select({ name: projects.name })
      .from(repoTargets)
      .innerJoin(projects, eq(projects.id, repoTargets.projectId))
      .where(
        and(
          eq(repoTargets.repoId, repoId),
          isNull(repoTargets.deletedAt),
          isNull(projects.deletedAt),
        ),
      )
      .orderBy(projects.name)
  ).map((p) => p.name);

/** No ticket still open changes it. */
export async function repoUnused(tx: Tx, id: string) {
  const tickets = await ticketsChangingRepo(tx, id);
  if (tickets.length)
    throw new ApiFailure(409, 'repo.in_use', {
      tickets,
      n: tickets.length,
      list: tickets.join(', '),
    } satisfies RepoUsage);
}

/**
 * 移出仓库 (01 §11 step 2 ×): the repository leaves the workspace with its places in projects, in one
 * batch, so 撤销 / 操作记录 bring them back together; its release settings stay and come back with it.
 * Refused with repo.in_use while a ticket not done yet still changes it.
 */
export async function deleteRepo(tx: Tx, ctx: ActorCtx, repo: Repo): Promise<DeleteResult> {
  const { id } = repo;
  const batchId = crypto.randomUUID();
  for (const t of await tx
    .select({ id: repoTargets.id })
    .from(repoTargets)
    .where(and(eq(repoTargets.repoId, id), isNull(repoTargets.deletedAt))))
    await softDelete(tx, ctx, repoTargets, t.id, { batchId });
  await softDelete(tx, ctx, repos, id, { batchId });
  if (repo.connectorId) forgetRemote(ctx.workspaceId, repo.connectorId);
  return { ok: true as const, event_id: await deleteEventOf(tx, id) };
}

/**
 * The project's repositories as an execution plan (dependency order: a repo another one links to
 * comes first), with each repo's credential referenced, not included.
 */
export async function projectRepoSpecs(tx: Tx, projectId: string): Promise<RepoSpec[]> {
  return (await projectRepoGraph(tx, projectId)).specs;
}

/**
 * The same, with how the repos depend on each other (repo id → ids of the project's repos): what it
 * links to (the probe's link_deps), and what it depends on by version through the package registry
 * (`pins`: its version_deps that name a sibling's package_name, 04 §5). A cross-repo bundle releases
 * a repo only after the ones it depends on either way.
 */
export async function projectRepoGraph(
  tx: Tx,
  projectId: string,
): Promise<{
  specs: RepoSpec[];
  links: Record<string, string[]>;
  pins: Record<string, string[]>;
  /** package.json name of each repo that has one */
  packages: Record<string, string>;
}> {
  const rows = await tx
    .select({ r: repos, t: repoTargets, c: connectors })
    .from(repoTargets)
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .leftJoin(connectors, eq(connectors.id, repos.connectorId))
    .where(
      and(
        eq(repoTargets.projectId, projectId),
        isNull(repoTargets.deletedAt),
        isNull(repos.deletedAt),
      ),
    )
    .orderBy(asc(repoTargets.createdAt), asc(repoTargets.id));
  const names = repoDirs(rows.map((x) => x.r.path));
  const specs = rows.map(({ r, t, c }, i) => {
    const e = effective(t);
    if (!e?.build_command) throw new ApiFailure(409, 'repo.not_probed', { repo: r.path });
    const name = names[i]!;
    const meta = t.autoDetectedMeta as ProbedDeps;
    const deps = meta.link_deps ?? [];
    const spec: RepoSpec = {
      id: r.id,
      name,
      clone_url: r.cloneUrl,
      ref: e.default_branch,
      build_command: e.build_command,
      ...(e.test_command ? { test_command: e.test_command } : {}),
      ...(e.typecheck_command ? { typecheck_command: e.typecheck_command } : {}),
      verify_strategy:
        e.verify_strategy === 'browser_dist_replace' ? 'browser_dist_replace' : 'test_suite',
      ...(e.dist_dir ? { dist_dir: e.dist_dir } : {}),
      ...(e.asset_url_patterns.length ? { asset_url_patterns: e.asset_url_patterns } : {}),
      ...(c?.secretId ? { credential_ref: c.secretId } : {}),
    };
    return { spec, deps, pkg: meta.package_name ?? null, ranges: meta.version_deps ?? {} };
  });
  const byPkg = new Map(specs.flatMap((x) => (x.pkg ? [[x.pkg, x.spec.name] as const] : [])));
  // what each repo builds after, by repo name: linked siblings and siblings pinned by version
  const before = (x: (typeof specs)[number]) => [
    ...x.deps,
    ...Object.keys(x.ranges).flatMap((p) => byPkg.get(p) ?? []),
  ];
  const ordered: RepoSpec[] = [];
  const left = [...specs];
  while (left.length) {
    const i = left.findIndex((x) => before(x).every((d) => !left.some((y) => y.spec.name === d)));
    ordered.push(left.splice(i < 0 ? 0 : i, 1)[0]!.spec);
  }
  const idOf = new Map(specs.map((x) => [x.spec.name, x.spec.id]));
  const links = Object.fromEntries(
    specs.map((x) => [x.spec.id, x.deps.flatMap((d) => idOf.get(d) ?? [])]),
  );
  const pins = Object.fromEntries(
    specs.map((x) => [
      x.spec.id,
      Object.keys(x.ranges).flatMap((p) => {
        const id = idOf.get(byPkg.get(p) ?? '');
        return id && id !== x.spec.id ? [id] : [];
      }),
    ]),
  );
  const packages = Object.fromEntries(
    specs.flatMap((x) => (x.pkg ? [[x.spec.id, x.pkg] as const] : [])),
  );
  return { specs: ordered, links, pins, packages };
}

/** 放得下几个名字 */
const PEOPLE_SHOWN = 3;

/** Projects the user can see (role_bindings decide, 06 §2.3), the last active first (10 §17.16 第 20 条). */
export function listProjects(db: Db, userId: string, ws: string) {
  return inWorkspace(
    db,
    userId,
    ws,
    async (tx) => {
      const rows = await tx
        .select({ id: projects.id, name: projects.name, slug: projects.slug, rev: projects.rev })
        .from(projects)
        .where(isNull(projects.deletedAt))
        .orderBy(asc(projects.createdAt));
      const facts = new Map((await projectFacts(tx)).map((f) => [f.id, f]));
      const waiting = await waitingByProject(tx, userId);
      const items = rows.map((p) => {
        const { people, at } = facts.get(p.id)!;
        return {
          ...p,
          needs_you: waiting.get(p.id) ?? 0,
          people: { names: people.slice(0, PEOPLE_SHOWN).map((x) => x.name), total: people.length },
          last_at: new Date(at).toISOString(),
        };
      });
      items.sort((a, b) => b.last_at.localeCompare(a.last_at));
      return { items, next_cursor: null, has_more: false };
    },
    SNAPSHOT_READ,
  );
}

/**
 * Soft-deletes a project and its live targets, environments, accounts, triggers, workflows and
 * project-scoped skills in one batch so 操作记录 can restore them together (06 §17.1 item 11).
 * Refused with 409 project.busy when a ticket is being fixed (an active round), approved and not
 * closed (its release is to come), or has a release or delivery under way. Closed tickets and
 * operation logs remain untouched.
 */
const sqlList = (xs: readonly string[]) =>
  sql.join(
    xs.map((x) => sql`${x}`),
    sql`, `,
  );

/** No ticket of it is being fixed, waits for its release or is being released. */
export async function projectIdle(tx: Tx, projectId: string) {
  const busy = await tx.execute<{
    id: string;
    external_key: string | null;
    no: string | null;
  }>(
    sql`
      select t.id, t.external_key, t.no
        from tickets t
       where t.project_id = ${projectId}
         and t.deleted_at is null
         and t.status <> 'done'
         and (
           -- approved and not closed yet: its release is to come or under way (06 §17.1 item 11)
           t.status = 'approved'
           or exists (
             select 1 from rounds r
              where r.ticket_id = t.id
                and r.deleted_at is null
                and r.status in (${sqlList(ROUND_ACTIVE)})
           )
           or exists (
             select 1 from release_tasks rt
              where rt.ticket_id = t.id
                and rt.deleted_at is null
                and rt.status in (${sqlList(RELEASE_UNFINISHED)})
           )
           or exists (
             select 1 from flow_instances f
              where f.ticket_id = t.id
                and f.kind = 'delivery'
                and f.status = 'running'
           )
         )
       order by t.seq_no nulls last, t.created_at`,
  );
  if (busy.rows.length) {
    const tickets = busy.rows.map((r) => ({
      id: r.id,
      key: r.external_key ?? r.no ?? r.id.slice(0, 8),
    }));
    throw new ApiFailure(409, 'project.busy', { tickets } satisfies ProjectBusyData);
  }
}

export async function deleteProject(
  tx: Tx,
  ctx: ActorCtx,
  proj: Project,
  q: { rev?: number; reason?: string },
): Promise<DeleteResult> {
  const projectId = proj.id;
  const batchId = crypto.randomUUID();
  const reason = q.reason?.trim() || null;
  for (const table of PROJECT_CHILD_TABLES) {
    const cols = getTableColumns(table) as unknown as Record<'projectId', PgColumn>;
    for (const row of await tx
      .select({ id: table.id })
      .from(table as PgTable)
      .where(and(eq(cols.projectId, projectId), isNull(table.deletedAt))))
      await softDelete(tx, ctx, table, row.id as string, { reason, batchId });
  }
  await softDelete(tx, ctx, projects, projectId, { expectedRev: q.rev, reason, batchId });
  return { ok: true as const, event_id: await deleteEventOf(tx, projectId) };
}

export async function trialBuild(tx: Tx, ctx: ActorCtx, projectId: string) {
  const repoSpecs = await projectRepoSpecs(tx, projectId);
  if (!repoSpecs.length) throw new ApiFailure(409, 'project.no_repos');
  const plan: Plan = {
    plan_schema_version: PLAN_SCHEMA_VERSION,
    repos: repoSpecs,
    nodes: [
      {
        key: 'trial_build',
        kind: 'auto',
        node_kind: 'deterministic_verify',
        config: { action: 'trial_build' },
      },
    ],
  };
  return {
    flow_id: await pgOrchestrator.startFlow(tx, ctx, { projectId, kind: 'trial_build', plan }),
  };
}

export function flowStatus(db: Db, userId: string, ws: string, flowId: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    const [f] = await tx.select().from(flowInstances).where(eq(flowInstances.id, flowId));
    if (!f) throw new ApiFailure(404, 'flow.not_found');
    const runs = await tx
      .select()
      .from(nodeRuns)
      .where(eq(nodeRuns.flowInstanceId, flowId))
      .orderBy(asc(nodeRuns.createdAt));
    return {
      id: f.id,
      kind: f.kind,
      status: f.status,
      nodes: runs.map((r) => ({
        key: r.nodeKey,
        status: r.status,
        attempt_no: r.attemptNo,
        output: r.structuredOutput,
        error: r.errorRaw,
      })),
    };
  });
}
import { connectorUsage, refusedCollectors, ticketsChangingRepo } from '../repo/connector-repo.ts';
