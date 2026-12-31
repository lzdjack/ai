// External markets (docs/06 §12.6 第 2 条, 07 M2v-5): an admin gives a git repository whose
// `cloudcraft-market.json` lists plugins; they become packages of the workspace shown to all of it, and
// follow the repository once a day (the plugin_market.sync work item) or when someone reads it now.
// The repository is read outside any transaction: a shallow clone with no hook, filter or helper, then
// only the market file and the YAML files it names, never through a link. A plugin whose file changed
// without a new version keeps the version taken before: installed workspaces upgrade by version only.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  MARKET_FILE,
  MARKET_FILE_LIMIT,
  MarketFile,
  type AddMarketRequest,
  type CustomPlace,
  type MarketDeclarativeEntry,
  type MarketDeclaredEntry,
  type MarketEntry,
  type MarketMcpEntry,
  type MarketProblem,
  type PluginManifest,
  type PluginMarket,
  type PluginMarketList,
  type PackageKind,
  parseManifest,
} from '@cloudcraft/core-protocol';
import { gitUrlAllowed, headerOf, lsRemote, runGit } from '@cloudcraft/kernel-git';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { Value } from 'typebox/value';
import { withLeaseTx, type ActorCtx, type Db, type Lease, type Tx } from '../db/client.ts';
import {
  pluginMarkets,
  pluginPackages,
  pluginVersions,
  secretItems,
  workItems,
} from '../db/schema/index.ts';
import { insertRow, recordEvent, RevConflictError, updateRow } from '../db/write.ts';
import { cancelWork, claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { declaredSpecOf, logged, rolesByName, writtenManifest } from './custom-plugin-service.ts';
import {
  mcpManifest,
  packageTaken,
  toolNames,
  yamlManifest,
  type McpSpec,
} from './custom-plugins.ts';
import { readYaml } from './custom-yaml.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { gate, inWorkspace, permissionsOf } from './iam-service.ts';
import { mcpUrlAllowed, toolsOf } from './mcp-client.ts';
import { hostedUrlAllowed } from './outbound.ts';
import { actorPerms } from './role-service.ts';
import { openSecret, sealSecret, type SecretColumns } from './secrets.ts';
import type { ModuleSettings } from './module-service.ts';
import type { SourceSettings } from './source-service.ts';

export const MARKET_SYNC = 'plugin_market.sync';
const IMPORT = 'core:plugins:import';
const DEFAULT_HOURS = 24;
const LEASE_SECONDS = 300;

type MarketRow = typeof pluginMarkets.$inferSelect;
type PackageRow = typeof pluginPackages.$inferSelect;
/** what is kept of a problem: its text is rendered in the reader's language */
export interface Problem {
  id: string | null;
  code: string;
  params?: Record<string, string>;
}

const hoursOf = (s: ModuleSettings) => s.marketSyncHours ?? DEFAULT_HOURS;
export const errText = (e: unknown) =>
  String((e as { stderr?: string }).stderr || (e as Error).message || e)
    .trim()
    .slice(0, 300);

// ---------- reading the repository ----------

interface Reach {
  url: string;
  branch: string | null;
  header: string | null;
}

/** What the repository holds now: its commit and either the market file with its YAML files or why not. */
export type Read =
  | { sha: string; same: true }
  | { sha: string | null; problem: Problem }
  | { sha: string; file: MarketFile; sources: Record<string, string>; problems: Problem[] };

/** A file of the checkout by its path in the repository: inside it, a plain file, not too large. */
function fileIn(root: string, rel: string): string | null {
  const at = path.resolve(root, rel);
  if (path.isAbsolute(rel) || !at.startsWith(root + path.sep)) return null;
  try {
    // a link could point anywhere on this machine: never followed
    const st = fs.lstatSync(at);
    if (!st.isFile() || st.size > MARKET_FILE_LIMIT) return null;
    return fs.readFileSync(at, 'utf8');
  } catch {
    return null;
  }
}

/** The market file read: what it lists, or why it cannot be taken. */
export function fileOf(raw: string): MarketFile | Problem {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    return { id: null, code: 'market.invalid', params: { error: errText(e) } };
  }
  if (Value.Check(MarketFile, json)) return json;
  const first = [...Value.Errors(MarketFile, json)][0];
  return {
    id: null,
    code: 'market.invalid',
    params: { error: `${first?.instancePath || '/'} ${first?.message ?? ''}`.trim() },
  };
}

async function readRepo(r: Reach, seen: string | null): Promise<Read> {
  if (!gitUrlAllowed(r.url))
    return { sha: null, problem: { id: null, code: 'market.url_refused' } };
  let sha: string | undefined;
  try {
    const refs = await lsRemote({ url: r.url, header: r.header });
    const branch = r.branch ?? refs.head;
    sha = branch ? refs.branches.get(branch) : undefined;
  } catch (e) {
    return {
      sha: null,
      problem: { id: null, code: 'market.unreachable', params: { error: errText(e) } },
    };
  }
  if (!sha) return { sha: null, problem: { id: null, code: 'market.no_branch' } };
  if (sha === seen) return { sha, same: true };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-market-'));
  try {
    await runGit(
      dir,
      [
        'clone',
        '-q',
        '--depth',
        '1',
        '--no-tags',
        ...(r.branch ? ['--branch', r.branch] : []),
        r.url,
        'repo',
      ],
      r.header,
    );
    const root = fs.realpathSync(path.join(dir, 'repo'));
    sha = (await runGit(root, ['rev-parse', 'HEAD'])).trim();
    const raw = fileIn(root, MARKET_FILE);
    if (raw === null) return { sha, problem: { id: null, code: 'market.no_file' } };
    const file = fileOf(raw);
    if ('code' in file) return { sha, problem: file };
    const sources: Record<string, string> = {};
    const problems: Problem[] = [];
    for (const e of file.plugins) {
      if (e.kind !== 'yaml') continue;
      const text = fileIn(root, e.source);
      if (text === null)
        problems.push({ id: e.id, code: 'market.no_source', params: { file: e.source } });
      else sources[e.source] = text;
    }
    return { sha, file, sources, problems };
  } catch (e) {
    return {
      sha: sha ?? null,
      problem: { id: null, code: 'market.unreachable', params: { error: errText(e) } },
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- taking the plugins ----------

/** The package id a plugin of a market gets: the same at every sync, unique on the platform. */
export const marketModuleId = (marketId: string, entryId: string) =>
  `own-${crypto.createHash('sha256').update(`${marketId}:${entryId}`).digest('hex').slice(0, 8)}`;

interface Made {
  kind: PackageKind;
  source: string | null;
  spec: object;
  place: CustomPlace;
  manifest: PluginManifest;
}

/** What one plugin of the file is as a package; a problem when it cannot be taken. */
async function makeOf(
  tx: Tx,
  shelf: Shelf,
  moduleId: string,
  e: MarketEntry,
  sources: Record<string, string>,
  was: { pkg: PackageRow; source: string | null; spec: unknown } | null,
): Promise<Made | Problem> {
  if (was && was.pkg.kind !== e.kind) return { id: e.id, code: 'market.kind_changed' };
  if ('manifest' in e) {
    // signed calls and themes: the deployment's market only, for now (06 §12.7 第 5 条)
    if (shelf.m) return { id: e.id, code: 'market.preset_only' };
    return e.kind === 'declarative' ? declarativeOf(e) : declaredOf(e);
  }
  if (e.kind === 'yaml') {
    const text = sources[e.source]!;
    const { spec, issues } = readYaml(text, {
      roles: [...(await rolesByName(tx)).keys()],
      // a changed file needs a higher version, like one written here
      was: was && was.source ? { source: was.source, version: was.pkg.version } : null,
    });
    if (!spec) {
      const i = issues[0]!;
      return i.code === 'version_same'
        ? { id: e.id, code: 'market.same_version', params: { version: was!.pkg.version } }
        : { id: e.id, code: 'market.yaml_invalid', params: { line: String(i.line) } };
    }
    return {
      kind: 'yaml',
      source: text,
      spec,
      place: e.place,
      manifest: yamlManifest(moduleId, spec, e.place),
    };
  }
  return mcpOf(moduleId, e, was && (was.spec as McpSpec));
}

function mcpOf(moduleId: string, e: MarketMcpEntry, was: McpSpec | null): Made | Problem {
  if (!mcpUrlAllowed(e.url)) return { id: e.id, code: 'custom.url_refused' };
  if (e.hosted === false && !e.deploy) return { id: e.id, code: 'custom.deploy_required' };
  // others use the author's service across networks (06 §12.7 第 9 条)
  if (e.hosted !== false && !hostedUrlAllowed(e.url))
    return { id: e.id, code: 'custom.https_required' };
  const found = toolsOf(e.tools);
  if (!found.length) return { id: e.id, code: 'market.no_tools' };
  const shown = new Set(found.flatMap((t) => (t.ui ? [t.ui] : [])));
  if ((e.apps ?? []).some((a) => !shown.has(a.uri))) return { id: e.id, code: 'custom.app_gone' };
  const names = toolNames(found.map((t) => t.name));
  // one that is already here keeps its name: steps and buttons go by it
  const kept = new Map((was?.tools ?? []).map((t) => [t.remote, t.name]));
  const spec: McpSpec = {
    url: e.url,
    who: e.who,
    how: 'token',
    look: e.look,
    tools: found.map((t) => ({
      ...t,
      remote: t.name,
      name: kept.get(t.name) ?? names.get(t.name)!,
    })),
    kid: null,
    apps: e.apps ?? [],
    hostScopes: e.host_scopes ?? [],
    hosted: e.hosted ?? true,
    deploy: e.deploy ?? null,
  };
  return {
    kind: 'mcp',
    source: null,
    spec,
    place: e.place,
    manifest: mcpManifest(moduleId, e.name, e.version, spec, e.place),
  };
}

/** A problem in the words of a refusal: its code, its parameters as text. */
function problemOf(id: string, e: unknown): Problem {
  if (!(e instanceof ApiFailure)) throw e;
  const data = (e.data ?? {}) as Record<string, unknown>;
  const params = Object.fromEntries(
    Object.entries(data).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)]),
  );
  return { id, code: e.code, params };
}

/** The plugin is its author's manifest, under the id the market lists it with. */
function declaredOf(e: MarketDeclaredEntry): Made | Problem {
  if (!mcpUrlAllowed(e.url)) return { id: e.id, code: 'custom.url_refused' };
  if (e.hosted === false && !e.deploy) return { id: e.id, code: 'custom.deploy_required' };
  let d: ReturnType<typeof declaredSpecOf>;
  try {
    d = declaredSpecOf(e.manifest, toolsOf(e.tools));
  } catch (x) {
    return problemOf(e.id, x);
  }
  if (d.manifest.id !== e.id)
    return { id: e.id, code: 'market.id_mismatch', params: { id: d.manifest.id } };
  const spec: McpSpec = {
    url: e.url,
    who: 'none',
    how: 'signed',
    look: 'service',
    tools: d.tools,
    kid: e.kid,
    apps: [],
    hostScopes: d.manifest.host_scopes ?? [],
    hosted: e.hosted ?? true,
    deploy: e.deploy ?? null,
    declared: true,
  };
  return { kind: 'mcp', source: null, spec, place: 'both', manifest: d.manifest };
}

/** A manifest with nothing to run: what it contributes is only looks (06 §12.7 第 1 条). */
function declarativeOf(e: MarketDeclarativeEntry): Made | Problem {
  let m: PluginManifest;
  try {
    m = writtenManifest(e.manifest);
  } catch (x) {
    return problemOf(e.id, x);
  }
  if (m.id !== e.id) return { id: e.id, code: 'market.id_mismatch', params: { id: m.id } };
  const c = m.contributes ?? {};
  if (c.capabilities?.length || c.connectors?.length || c.views?.length || c.runtimes?.length)
    return { id: e.id, code: 'market.runs_nothing' };
  return { kind: 'declarative', source: null, spec: {}, place: 'both', manifest: m };
}

const isProblem = (x: Made | Problem): x is Problem => 'code' in x;
/** the same JSON, whatever order its keys are in */
const plain = (x: unknown): unknown => JSON.parse(JSON.stringify(x ?? null));
const same = (a: unknown, b: unknown) => isDeepStrictEqual(plain(a), plain(b));
/**
 * The same plugin, wherever its service is now and whichever key it checks: a service moved or its
 * key changed is no new version (a secret given for the old address is not sent to the new one).
 */
const sameRun = (a: unknown, b: unknown) => {
  const rest = (x: unknown) => {
    const r = { ...((plain(x) ?? {}) as Record<string, unknown>) };
    delete r.url;
    delete r.kid;
    return r;
  };
  return isDeepStrictEqual(rest(a), rest(b));
};

/**
 * Where a market's plugins are kept. A workspace's market (`m`): packages of the workspace, shown to
 * all of it, under ids of their own, written by its sync (`ctx`). The deployment's (null): packages of
 * nobody, public and certified, under the ids the file gives; its changes go to the server's log.
 */
export type Shelf = { m: MarketRow; ctx: ActorCtx } | { m: null; ctx: null };
export type FileRead = Exclude<Read, { same: true } | { problem: Problem }>;

/**
 * Writes what was read: new plugins, new versions, plugins no longer in the file taken off the market
 * (installed workspaces keep their version). A plugin that cannot be taken keeps what it had.
 */
export async function apply(tx: Tx, shelf: Shelf, read: FileRead): Promise<Problem[]> {
  const { m, ctx } = shelf;
  const note = (ev: Parameters<typeof recordEvent>[2]) => (ctx ? recordEvent(tx, ctx, ev) : null);
  const problems = [...read.problems];
  const mine = await tx
    .select()
    .from(pluginPackages)
    .where(m ? eq(pluginPackages.marketId, m.id) : isNull(pluginPackages.ownerWorkspaceId));
  const byEntry = new Map(mine.map((p) => [p.marketEntry ?? p.moduleId, p]));
  const listed = new Set<string>();
  for (const e of read.file.plugins) {
    if (listed.has(e.id)) {
      problems.push({ id: e.id, code: 'market.duplicate' });
      continue;
    }
    listed.add(e.id);
    if (problems.some((x) => x.id === e.id)) continue;
    const pkg = byEntry.get(e.id) ?? null;
    const [cur] = pkg
      ? await tx
          .select()
          .from(pluginVersions)
          .where(and(eq(pluginVersions.packageId, pkg.id), eq(pluginVersions.version, pkg.version)))
      : [];
    const moduleId = pkg?.moduleId ?? (m ? marketModuleId(m.id, e.id) : e.id);
    const made = await makeOf(
      tx,
      shelf,
      moduleId,
      e,
      read.sources,
      pkg && cur ? { pkg, source: cur.source, spec: cur.spec } : null,
    );
    if (isProblem(made)) {
      problems.push(made);
      continue;
    }
    const parsed = parseManifest(made.manifest, { draft: true });
    if (!parsed.ok) {
      problems.push({ id: e.id, code: 'custom.invalid' });
      continue;
    }
    const { version, name } = made.manifest;
    const content = {
      source: made.source,
      spec: made.spec,
      place: made.place,
      manifestJson: made.manifest,
    };
    if (pkg && cur && pkg.version === version) {
      if (!same(cur.manifestJson, made.manifest) || !sameRun(cur.spec, made.spec)) {
        problems.push({ id: e.id, code: 'market.same_version', params: { version } });
        continue;
      }
      if (!same(cur.spec, made.spec))
        await tx
          .update(pluginVersions)
          .set({ spec: made.spec })
          .where(eq(pluginVersions.id, cur.id));
      if (!pkg.deletedAt) continue;
    }
    if (pkg) {
      const [old] = await tx
        .select()
        .from(pluginVersions)
        .where(and(eq(pluginVersions.packageId, pkg.id), eq(pluginVersions.version, version)));
      // a version taken before is what it was: going back to it must be the same plugin
      if (old && !same(old.manifestJson, made.manifest)) {
        problems.push({ id: e.id, code: 'market.same_version', params: { version } });
        continue;
      }
      if (!old) await tx.insert(pluginVersions).values({ packageId: pkg.id, version, ...content });
      else if (!same(old.spec, made.spec))
        await tx
          .update(pluginVersions)
          .set({ spec: made.spec })
          .where(eq(pluginVersions.id, old.id));
      const [after] = await tx
        .update(pluginPackages)
        .set({
          version,
          deletedAt: null,
          rev: sql`${pluginPackages.rev} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(pluginPackages.id, pkg.id))
        .returning();
      await note({
        action: 'update',
        entityType: 'plugin_packages',
        entityId: pkg.id,
        display: name,
        before: logged(pkg, name),
        after: logged(after!, name),
      });
      continue;
    }
    // the deployment's ids are the file's: one somebody took first is not overwritten
    if (!m && (await packageTaken(tx, moduleId))) {
      problems.push({ id: e.id, code: 'market.id_taken' });
      continue;
    }
    const [made_] = await tx
      .insert(pluginPackages)
      .values(
        m
          ? {
              moduleId,
              kind: made.kind,
              ownerWorkspaceId: ctx.workspaceId,
              ownerUserId: m.createdBy,
              visibility: 'workspace',
              version,
              marketId: m.id,
              marketEntry: e.id,
            }
          : { moduleId, kind: made.kind, visibility: 'public', version, verifiedAt: sql`now()` },
      )
      .returning();
    await tx.insert(pluginVersions).values({ packageId: made_!.id, version, ...content });
    await note({
      action: 'create',
      entityType: 'plugin_packages',
      entityId: made_!.id,
      display: name,
      after: logged(made_!, name),
    });
  }
  for (const p of mine)
    if (!p.deletedAt && !listed.has(p.marketEntry ?? p.moduleId)) await offMarket(tx, ctx, p);
  return problems;
}

/** Off the market: installed workspaces keep the version they installed (like an author removing it). */
async function offMarket(tx: Tx, ctx: ActorCtx | null, p: PackageRow) {
  const [v] = await tx
    .select({ manifest: pluginVersions.manifestJson })
    .from(pluginVersions)
    .where(and(eq(pluginVersions.packageId, p.id), eq(pluginVersions.version, p.version)));
  const name = (v?.manifest as PluginManifest | undefined)?.name ?? p.moduleId;
  const [after] = await tx
    .update(pluginPackages)
    .set({ deletedAt: sql`now()`, rev: sql`${pluginPackages.rev} + 1`, updatedAt: sql`now()` })
    .where(eq(pluginPackages.id, p.id))
    .returning();
  if (ctx)
    await recordEvent(tx, ctx, {
      action: 'soft_delete',
      entityType: 'plugin_packages',
      entityId: p.id,
      display: name,
      before: logged(p, name),
      after: logged(after!, name),
    });
}

/** Records one read: what it took and what went wrong; the commit only once its file was taken. */
async function settle(tx: Tx, ctx: ActorCtx, m: MarketRow, read: Read) {
  if ('same' in read) {
    // nothing new in the repository: only when it was looked at
    await tx
      .update(pluginMarkets)
      .set({ syncedAt: sql`now()` })
      .where(eq(pluginMarkets.id, m.id));
    return;
  }
  if ('problem' in read) {
    await tx
      .update(pluginMarkets)
      .set({ problems: [read.problem] })
      .where(eq(pluginMarkets.id, m.id));
    return;
  }
  const problems = await apply(tx, { m, ctx }, read);
  // a file read whole whose plugins were not all taken is read again next time
  await tx
    .update(pluginMarkets)
    .set({
      name: read.file.name,
      syncedAt: sql`now()`,
      syncedSha: problems.length ? null : read.sha,
      problems,
    })
    .where(eq(pluginMarkets.id, m.id));
}

/** The next read in `hours`; a queued one is moved there. */
async function schedule(tx: Tx, ctx: ActorCtx, marketId: string, hours: number) {
  const runAfter = new Date(Date.now() + hours * 3_600_000);
  const key = `market:${marketId}`;
  const queued = await enqueueWork(tx, ctx, {
    kind: MARKET_SYNC,
    singletonKey: key,
    payload: { market_id: marketId },
    runAfter,
  });
  if (!queued)
    await tx
      .update(workItems)
      .set({ runAfter, updatedAt: sql`now()` })
      .where(
        and(
          eq(workItems.kind, MARKET_SYNC),
          eq(workItems.singletonKey, key),
          eq(workItems.status, 'queued'),
        ),
      );
}

async function reachOf(tx: Tx, s: SourceSettings, m: MarketRow): Promise<Reach> {
  let header: string | null = null;
  if (m.secretId) {
    const [sec] = await tx.select().from(secretItems).where(eq(secretItems.id, m.secretId));
    if (sec?.ciphertext && sec.wrappedDek)
      header = headerOf(
        openSecret(s.masterKey, { ciphertext: sec.ciphertext, wrappedDek: sec.wrappedDek }),
      );
  }
  return { url: m.url, branch: m.branch, header };
}

// ---------- the loop ----------

/** cc-sys: the markets due for their daily read. */
export async function runMarketSyncs(db: Db, s: SourceSettings, owner: string) {
  const leases = await claimWork(db, {
    kinds: [MARKET_SYNC],
    limit: 5,
    owner,
    leaseSeconds: LEASE_SECONDS,
  });
  for (const lease of leases) await syncOne(db, s, lease);
}

async function syncOne(db: Db, s: SourceSettings, lease: Lease) {
  const plan = await withLeaseTx(db, lease, async (tx) => {
    const [w] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
    const id = String((w!.payload as { market_id: string }).market_id);
    const [m] = await tx.select().from(pluginMarkets).where(eq(pluginMarkets.id, id));
    if (!m || m.deletedAt) {
      await completeWork(tx, lease);
      return null;
    }
    return { m, reach: await reachOf(tx, s, m) };
  });
  if (!plan) return;
  const read = await readRepo(plan.reach, plan.m.syncedSha);
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const [m] = await tx
      .select()
      .from(pluginMarkets)
      .where(eq(pluginMarkets.id, plan.m.id))
      .for('update');
    if (m && !m.deletedAt) await settle(tx, ctx, m, read);
    await completeWork(tx, lease);
    if (m && !m.deletedAt) await schedule(tx, ctx, m.id, hoursOf(s));
  });
}

// ---------- the API ----------

async function wireOf(tx: Tx, m: MarketRow): Promise<PluginMarket> {
  const [count] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(pluginPackages)
    .where(and(eq(pluginPackages.marketId, m.id), isNull(pluginPackages.deletedAt)));
  const [next] = await tx
    .select({ at: workItems.runAfter })
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, MARKET_SYNC),
        eq(workItems.singletonKey, `market:${m.id}`),
        sql`${workItems.status} in ('queued', 'leased')`,
      ),
    );
  const [sec] = m.secretId
    ? await tx
        .select({ hint: secretItems.hint })
        .from(secretItems)
        .where(eq(secretItems.id, m.secretId))
    : [];
  return {
    id: m.id,
    name: m.name,
    url: m.url,
    branch: m.branch,
    token_hint: sec ? sec.hint : null,
    synced_at: m.syncedAt?.toISOString() ?? null,
    synced_sha: m.syncedSha,
    next_sync_at: next?.at ? new Date(next.at).toISOString() : null,
    plugin_count: count?.n ?? 0,
    problems: (m.problems as Problem[]).map((p): MarketProblem => ({
      id: p.id,
      code: p.code,
      message: tr(`error.${p.code}`, p.params),
    })),
    rev: m.rev,
  };
}

export function listMarkets(db: Db, userId: string, ws: string): Promise<PluginMarketList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const may = gate(await permissionsOf(tx, userId), IMPORT);
    const rows = may.allowed
      ? await tx
          .select()
          .from(pluginMarkets)
          .where(isNull(pluginMarkets.deletedAt))
          .orderBy(pluginMarkets.createdAt)
      : [];
    const items: PluginMarket[] = [];
    for (const m of rows) items.push(await wireOf(tx, m));
    return { items, next_cursor: null, has_more: false, import: may };
  });
}

/** What was read of a repository, and the token given for it, sealed; for the write that follows. */
export interface MarketRead {
  read: Read;
  token: SecretColumns | null;
}

/**
 * 导入外部市场, the reading: done where the master key is, outside any write, so a repository that cannot
 * be read is told at once and nothing is kept.
 */
export async function readNewMarket(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  req: AddMarketRequest,
): Promise<MarketRead> {
  await inWorkspace(db, userId, ws, async (tx) => {
    await actorPerms(tx, userId, IMPORT);
    await assertNewMarket(tx, req);
  });
  const header = req.token ? headerOf({ token: req.token }) : null;
  const read = await readRepo({ url: req.url, branch: req.branch ?? null, header }, null);
  if ('problem' in read && read.problem.id === null)
    throw new ApiFailure(400, read.problem.code, read.problem.params);
  const sealed = req.token ? sealSecret(s.masterKey, { token: req.token }) : null;
  return {
    read,
    token: sealed && { ...sealed, protection: 'platform', recoveryKeyId: null },
  };
}

/** One repository and branch is one market. */
export async function assertNewMarket(tx: Tx, { url, branch }: { url: string; branch?: string }) {
  const [dup] = await tx
    .select({ id: pluginMarkets.id })
    .from(pluginMarkets)
    .where(
      and(
        eq(pluginMarkets.url, url),
        sql`coalesce(${pluginMarkets.branch}, '') = ${branch ?? ''}`,
        isNull(pluginMarkets.deletedAt),
      ),
    );
  if (dup) throw new ApiFailure(409, 'market.exists');
}

/** The market, its plugins and its next read, in one go. */
export async function addMarket(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  req: Omit<AddMarketRequest, 'token'>,
  { read, token }: MarketRead,
): Promise<MarketRow> {
  await actorPerms(tx, userId, IMPORT);
  await assertNewMarket(tx, req);
  const secret =
    token &&
    (await insertRow(tx, ctx, secretItems, { credentialClass: 'workspace_secret', ...token }));
  const m = await insertRow(tx, ctx, pluginMarkets, {
    name: 'file' in read ? read.file.name : req.url,
    url: req.url,
    branch: req.branch ?? null,
    secretId: secret?.id ?? null,
  });
  await settle(tx, ctx, m, read);
  await schedule(tx, ctx, m.id, hoursOf(s));
  return m;
}

/** One market as its managers see it. */
export function getMarket(db: Db, userId: string, ws: string, id: string): Promise<PluginMarket> {
  return inWorkspace(db, userId, ws, async (tx) => {
    await actorPerms(tx, userId, IMPORT);
    return wireOf(tx, await marketOf(tx, id));
  });
}

async function marketOf(tx: Tx, id: string, rev?: number): Promise<MarketRow> {
  const [m] = await tx
    .select()
    .from(pluginMarkets)
    .where(and(eq(pluginMarkets.id, id), isNull(pluginMarkets.deletedAt)));
  if (!m) throw new ApiFailure(404, 'market.not_found');
  if (rev !== undefined && m.rev !== rev) throw new RevConflictError(m.rev);
  return m;
}

/** 立即同步, the reading: whatever was read last. Done where the master key is, outside any write. */
export async function readMarket(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  id: string,
): Promise<Read> {
  const reach = await inWorkspace(db, userId, ws, async (tx) => {
    await actorPerms(tx, userId, IMPORT);
    return reachOf(tx, s, await marketOf(tx, id));
  });
  return readRepo(reach, null);
}

/** Takes what was just read; the daily read starts over from now. */
export async function syncMarketNow(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
  read: Read,
): Promise<MarketRow> {
  await actorPerms(tx, userId, IMPORT);
  const [m] = await tx
    .select()
    .from(pluginMarkets)
    .where(and(eq(pluginMarkets.id, id), isNull(pluginMarkets.deletedAt)))
    .for('update');
  if (!m) throw new ApiFailure(404, 'market.not_found');
  await settle(tx, ctx, m, read);
  await schedule(tx, ctx, m.id, hoursOf(s));
  return marketOf(tx, id);
}

/**
 * 移除: its plugins leave the market; workspaces keep what they installed from it until they uninstall
 * it, like a plugin its author removed. Its token goes with it.
 */
export async function removeMarket(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  id: string,
  rev?: number,
): Promise<void> {
  await actorPerms(tx, userId, IMPORT);
  const m = await marketOf(tx, id, rev);
  const live = await tx
    .select()
    .from(pluginPackages)
    .where(and(eq(pluginPackages.marketId, m.id), isNull(pluginPackages.deletedAt)));
  for (const p of live) await offMarket(tx, ctx, p);
  // not restorable from the operation log: its plugins and its daily read are gone with it
  await updateRow(
    tx,
    ctx,
    pluginMarkets,
    m.id,
    { deletedAt: sql`now()` },
    { action: 'soft_delete', revertMode: 'non_revertible' },
  );
  if (m.secretId)
    await updateRow(tx, ctx, secretItems, m.secretId, {
      ciphertext: null,
      wrappedDek: null,
      rotationState: 'revoked_purged',
    });
  await cancelWork(tx, {
    singletonKey: `market:${m.id}`,
    kinds: [MARKET_SYNC],
    queuedOnly: true,
  });
}
