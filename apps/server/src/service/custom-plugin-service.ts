// Making, changing, showing and removing a workspace's own plugins (docs/06 §12.1 L1, L2; §12.6). Each is a
// package on the platform with its versions (plugin_packages, plugin_versions); a new one is seen by its
// author only, who then shows it to named people, the workspace or every tenant. Saving one, for whoever
// may manage plugins, also installs it here, as installing a loaded plugin does: its keys are registered
// and granted to no role. A changed one that is installed is upgraded at once, with what is new left
// for the review.
import crypto from 'node:crypto';
import {
  CUSTOM_PREFIX,
  parseManifest,
  type CheckYamlRequest,
  type CheckYamlResult,
  type CustomKind,
  type CustomPlace,
  type CustomPlugin,
  type McpOffer,
  type PluginManifest,
  type ProbeMcpRequest,
  type ProbeMcpResult,
  type SaveMcpRequest,
  type SaveYamlRequest,
  type SetVisibilityRequest,
  grants,
  PLUGIN_VISIBILITIES,
  type PluginVisibility,
  VISIBILITY_KEYS,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  orgUnits,
  pluginPackages,
  pluginVersions,
  roles,
  workspaceMembers,
} from '../db/schema/index.ts';
import { recordEvent, RevConflictError } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { lockModules, moduleRows } from './module-keys.ts';
import { installIn, moduleState, upgradeIn } from './module-service.ts';
import {
  customRow,
  mcpManifest,
  mcpOf,
  placeOf,
  reachOf,
  signingKey,
  TOKEN_FIELD,
  tokenScope,
  toolNames,
  viewerOf,
  visibleTo,
  yamlManifest,
  yamlOf,
  type CustomEntity,
  type McpSpec,
} from './custom-plugins.ts';
import { readYaml } from './custom-yaml.ts';
import { tr } from './i18n.ts';
import {
  McpError,
  mcpTools,
  mcpUrlAllowed,
  type McpTarget,
  type RemoteTool,
} from './mcp-client.ts';
import { saveSettingsIn, settingsFor } from './plugin-settings-service.ts';
import { actorPerms } from './role-service.ts';
import type { SourceSettings } from './source-service.ts';

const MANAGE = 'core:plugins:manage';
/** making and changing one's own plugins */
const CREATE = VISIBILITY_KEYS.self;
/** how long the drawer waits for a service to say what it offers */
const PROBE_MS = 10_000;

/** The roles of the workspace by the name people know them by. */
export async function rolesByName(tx: Tx): Promise<Map<string, string>> {
  const rows = await tx.select().from(roles).where(isNull(roles.deletedAt));
  return new Map(rows.map((r) => [r.name ?? tr(`ik.role.${r.key}`), r.id]));
}

/** One made in this workspace that the caller sees; 404 otherwise, as if it were not there. */
async function existing(
  tx: Tx,
  userId: string,
  id: string,
  kind?: CustomKind,
): Promise<CustomEntity> {
  const r = await customRow(tx, id);
  if (!r || (kind && r.kind !== kind) || !visibleTo(r, await viewerOf(tx, userId)))
    throw new ApiFailure(404, 'module.not_found');
  // what an external market gives is changed in its repository, and is the market's to share
  if (r.marketId) throw new ApiFailure(409, 'custom.from_market');
  return r;
}

const wire = (
  r: CustomEntity,
  key: string | null,
  userId: string,
): Omit<CustomPlugin, 'levels'> => {
  const m = r.kind === 'mcp' ? mcpOf(r) : null;
  return {
    id: r.moduleId,
    kind: r.kind,
    name: (r.manifestJson as PluginManifest).name,
    version: r.latest,
    place: placeOf(r),
    rev: r.rev,
    visibility: r.visibility,
    share_user_ids: r.shareUserIds,
    share_department_ids: r.shareDepartmentIds,
    by_me: r.ownerUserId === userId,
    source: r.source,
    mcp: m && {
      url: m.url,
      who: m.who,
      how: m.how,
      look: m.look,
      tools: m.tools.map((t) => t.remote),
      apps: m.apps ?? [],
      host_scopes: m.hostScopes ?? [],
      hosted: m.hosted ?? true,
      deploy: m.deploy ?? null,
      signing_key: key,
    },
  };
};

const wireOf = (masterKey: Buffer, r: CustomEntity, userId: string, perms: Set<string>) => {
  const kid = r.kind === 'mcp' ? mcpOf(r).kid : null;
  return {
    ...wire(r, kid && signingKey(masterKey, r.workspaceId, r.moduleId, kid), userId),
    levels: Object.fromEntries(
      PLUGIN_VISIBILITIES.map((v) => [v, grants(perms, VISIBILITY_KEYS[v])]),
    ) as Record<PluginVisibility, boolean>,
  };
};

type PackageRow = typeof pluginPackages.$inferSelect;
/** What the operation log keeps of a package: never the spec, which may name inner addresses. */
export const logged = (p: PackageRow, name: string) => ({
  module_id: p.moduleId,
  kind: p.kind,
  name,
  version: p.version,
  visibility: p.visibility,
  share_user_ids: p.shareUserIds,
  share_department_ids: p.shareDepartmentIds,
});

/** The package row for a write: locked, and at the revision the caller saw. */
async function locked(tx: Tx, id: string, rev?: number): Promise<PackageRow> {
  const [p] = await tx.select().from(pluginPackages).where(eq(pluginPackages.id, id)).for('update');
  if (!p) throw new ApiFailure(404, 'module.not_found');
  if (rev !== undefined && p.rev !== rev) throw new RevConflictError(p.rev);
  return p;
}

/**
 * Writes the package and its version and, for whoever may manage plugins, has the workspace take it,
 * in one go. The package tables are the platform's: the operation log of the workspace that made it
 * records the change.
 */
async function put(
  tx: Tx,
  ctx: ActorCtx,
  s: SourceSettings,
  userId: string,
  was: CustomEntity | null,
  p: {
    id: string;
    kind: CustomKind;
    source: string | null;
    spec: object;
    place: CustomPlace;
    manifest: PluginManifest;
    rev?: number;
  },
): Promise<CustomEntity> {
  const parsed = parseManifest(p.manifest);
  if (!parsed.ok) throw new ApiFailure(400, 'custom.invalid', { issues: parsed.issues });
  const { name, version } = p.manifest;
  const before = was ? await locked(tx, was.id, p.rev) : null;
  const [pkg] = before
    ? await tx
        .update(pluginPackages)
        .set({ version, rev: sql`${pluginPackages.rev} + 1`, updatedAt: sql`now()` })
        .where(eq(pluginPackages.id, before.id))
        .returning()
    : await tx
        .insert(pluginPackages)
        .values({
          moduleId: p.id,
          kind: p.kind,
          ownerWorkspaceId: ctx.workspaceId,
          ownerUserId: userId,
          version,
        })
        .returning();
  const content = { source: p.source, spec: p.spec, place: p.place, manifestJson: p.manifest };
  await tx
    .insert(pluginVersions)
    .values({ packageId: pkg!.id, version, ...content })
    .onConflictDoUpdate({
      target: [pluginVersions.packageId, pluginVersions.version],
      set: content,
    });
  await recordEvent(tx, ctx, {
    action: before ? 'update' : 'create',
    entityType: 'plugin_packages',
    entityId: pkg!.id,
    display: name,
    before: before && logged(before, (was!.manifestJson as PluginManifest).name),
    after: logged(pkg!, name),
  });
  if (grants(await permissionsOf(tx, userId), MANAGE)) {
    if (!was) await installIn(tx, ctx, s, userId, p.id);
    else {
      const installed = (await moduleRows(tx)).find((m) => m.moduleId === p.id);
      const changed = JSON.stringify(was.manifestJson) !== JSON.stringify(p.manifest);
      if (changed && installed && installed.status !== 'uninstalled')
        await upgradeIn(tx, ctx, s, userId, p.id);
    }
  }
  return (await customRow(tx, p.id))!;
}

const newId = () => `${CUSTOM_PREFIX}${crypto.randomBytes(4).toString('hex')}`;

// ---------- L1: YAML ----------

async function read(tx: Tx, source: string, was: CustomEntity | null) {
  return readYaml(source, {
    roles: [...(await rolesByName(tx)).keys()],
    was: was && { source: was.source!, version: yamlOf(was).version },
  });
}

/** What the drawer shows while the file is written: what is wrong and where, or how it would run. */
export function checkYaml(
  db: Db,
  userId: string,
  ws: string,
  req: CheckYamlRequest,
): Promise<CheckYamlResult> {
  return inWorkspace(db, userId, ws, async (tx) => {
    await actorPerms(tx, userId, CREATE);
    const was = req.id ? await existing(tx, userId, req.id, 'yaml') : null;
    const { spec, issues } = await read(tx, req.source, was);
    return {
      issues,
      steps: (spec?.steps ?? []).map((x) => ({
        kind: x.kind,
        title: x.title,
        detail: x.kind === 'run' ? x.script : x.role,
      })),
    };
  });
}

export function saveYaml(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string | null,
  req: SaveYamlRequest,
): Promise<CustomPlugin> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const perms = await actorPerms(tx, userId, CREATE);
    await lockModules(tx, ctx);
    const was = id ? await existing(tx, userId, id, 'yaml') : null;
    const { spec, issues } = await read(tx, req.source, was);
    if (!spec) throw new ApiFailure(400, 'custom.yaml_invalid', { line: issues[0]!.line, issues });
    const moduleId = id ?? newId();
    const row = await put(tx, ctx, s, userId, was, {
      id: moduleId,
      kind: 'yaml',
      source: req.source,
      spec,
      place: req.place,
      manifest: yamlManifest(moduleId, spec, req.place),
      rev: req.rev,
    });
    return wireOf(s.masterKey, row, userId, perms);
  });
}

// ---------- L2: MCP ----------

const offerOf = (t: RemoteTool): McpOffer => ({
  name: t.name,
  title: t.title,
  description: t.description,
  read_only: t.readOnly,
  ui: t.ui,
  app_only: t.appOnly,
  slot: t.slot,
});

/** The interfaces the tools show, each once, by the title of the first tool that shows it. */
const appsOf = (tools: RemoteTool[]) => {
  const out = new Map<string, string>();
  for (const t of tools) if (t.ui && !out.has(t.ui)) out.set(t.ui, t.title.slice(0, 20));
  return [...out].map(([uri, title]) => ({ uri, title }));
};

/** Which signing key is in use: a new one when the address changes, so the old service's is worth nothing. */
const kidFor = (req: ProbeMcpRequest | SaveMcpRequest, was: CustomEntity | null) =>
  req.who === 'person' && req.how === 'signed'
    ? (was && mcpOf(was).url === req.url && mcpOf(was).kid) || crypto.randomBytes(6).toString('hex')
    : null;
/** The service is told a key once the plugin is saved; until then it is asked without a token. */
const unknownKey = (kid: string | null, was: CustomEntity | null) =>
  kid !== null && (!was || mcpOf(was).kid !== kid);

/**
 * Where to ask and with what: the token as it was typed, else the one kept of the plugin being changed,
 * but only for the address it was given for.
 */
async function reachFor(
  tx: Tx,
  ctx: ActorCtx,
  s: SourceSettings,
  userId: string,
  id: string,
  was: CustomEntity | null,
  req: ProbeMcpRequest | SaveMcpRequest,
  kid: string | null,
): Promise<McpTarget> {
  if (!mcpUrlAllowed(req.url)) throw new ApiFailure(400, 'custom.url_refused');
  if (unknownKey(kid, was)) return { url: req.url, token: null };
  let settings: Record<string, unknown> = req.token ? { [TOKEN_FIELD]: req.token } : {};
  if (!req.token && was && mcpOf(was).url === req.url && mcpOf(was).who === req.who) {
    const m = (await moduleRows(tx)).find((x) => x.moduleId === id);
    if (m) settings = await settingsFor(tx, s.masterKey, m, null, userId);
  }
  return reachOf(tx, s.masterKey, ctx.workspaceId, id, { ...req, kid }, settings, userId);
}

async function offeredBy(reach: McpTarget): Promise<RemoteTool[]> {
  try {
    return await mcpTools(reach, PROBE_MS);
  } catch (e) {
    if (!(e instanceof McpError)) throw e;
    throw new ApiFailure(502, `custom.mcp.${e.code}`, { error: e.message });
  }
}

/** 重新连: what the service offers now. */
export async function probeMcp(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  req: ProbeMcpRequest,
): Promise<ProbeMcpResult> {
  const reach = await inWorkspace(db, userId, ws, async (tx, ctx) => {
    await actorPerms(tx, userId, CREATE);
    const was = req.id ? await existing(tx, userId, req.id, 'mcp') : null;
    return reachFor(tx, ctx, s, userId, req.id ?? '', was, req, kidFor(req, was));
  });
  const found = await offeredBy(reach);
  return { tools: found.map(offerOf), apps: appsOf(found) };
}

export async function saveMcp(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string | null,
  req: SaveMcpRequest,
): Promise<CustomPlugin> {
  const moduleId = id ?? newId();
  // nobody could use it: neither the author's service nor a way to run one's own (06 §12.6 第 4 条)
  if (req.hosted === false && !req.deploy) throw new ApiFailure(400, 'custom.deploy_required');
  const { reach, kid } = await inWorkspace(db, userId, ws, async (tx, ctx) => {
    await actorPerms(tx, userId, CREATE);
    const was = id ? await existing(tx, userId, id, 'mcp') : null;
    const key = kidFor(req, was);
    return {
      kid: key,
      reach: await reachFor(tx, ctx, s, userId, moduleId, was, req, key),
    };
  });
  // what each does is what the service says now
  const found = await offeredBy(reach);
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const perms = await actorPerms(tx, userId, CREATE);
    await lockModules(tx, ctx);
    const was = id ? await existing(tx, userId, id, 'mcp') : null;
    const shown = new Set(appsOf(found).map((x) => x.uri));
    const noApp = (req.apps ?? []).filter((x) => !shown.has(x.uri)).map((x) => x.uri);
    if (noApp.length) throw new ApiFailure(409, 'custom.app_gone', { apps: noApp });
    const names = toolNames(found.map((t) => t.name));
    // one that is already here keeps its name: steps and buttons go by it
    const kept = new Map((was ? mcpOf(was).tools : []).map((t) => [t.remote, t.name]));
    const spec: McpSpec = {
      url: req.url,
      who: req.who,
      how: req.who === 'person' ? req.how : 'token',
      look: req.look,
      // the whole service (06 §12.6 第 3 条): a tool it adds comes along the next time it is saved
      tools: found.map((t) => ({
        ...t,
        remote: t.name,
        name: kept.get(t.name) ?? names.get(t.name)!,
      })),
      kid,
      apps: req.apps ?? [],
      hostScopes: req.host_scopes ?? [],
      hosted: req.hosted ?? true,
      deploy: req.deploy ?? null,
    };
    const before = was && (was.manifestJson as PluginManifest).version;
    const next = (v: string) => mcpManifest(moduleId, req.name.trim(), v, spec, req.place);
    const manifest =
      before && JSON.stringify(next(before)) === JSON.stringify(was.manifestJson)
        ? next(before)
        : next(before ? `1.0.${Number(before.split('.')[2]) + 1}` : '1.0.0');
    const row = await put(tx, ctx, s, userId, was, {
      id: moduleId,
      kind: 'mcp',
      source: null,
      spec,
      place: req.place,
      manifest,
      rev: req.rev,
    });
    if (req.token && req.who !== 'none' && spec.how === 'token')
      await saveSettingsIn(tx, ctx, s.masterKey, userId, moduleId, {
        scope: tokenScope(req.who),
        values: { [TOKEN_FIELD]: req.token },
      });
    return wireOf(s.masterKey, row, userId, perms);
  });
}

// ---------- both ----------

export function getCustom(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string,
): Promise<CustomPlugin> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const perms = await actorPerms(tx, userId, CREATE);
    return wireOf(s.masterKey, await existing(tx, userId, id), userId, perms);
  });
}

/** Only once it is uninstalled, so nothing that uses it goes dark here. */
export function deleteCustom(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string,
): Promise<void> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await actorPerms(tx, userId, CREATE);
    await lockModules(tx, ctx);
    const r = await existing(tx, userId, id);
    const state = await moduleState(tx, s, id);
    if (state === 'enabled' || state === 'disabled')
      throw new ApiFailure(409, 'custom.still_installed');
    // off the market; a workspace that installed it keeps the version it has
    const before = await locked(tx, r.id);
    const [after] = await tx
      .update(pluginPackages)
      .set({ deletedAt: sql`now()`, rev: sql`${pluginPackages.rev} + 1`, updatedAt: sql`now()` })
      .where(eq(pluginPackages.id, r.id))
      .returning();
    const name = (r.manifestJson as PluginManifest).name;
    await recordEvent(tx, ctx, {
      action: 'soft_delete',
      entityType: 'plugin_packages',
      entityId: r.id,
      display: name,
      before: logged(before, name),
      after: { ...logged(after!, name), deleted: true },
    });
  });
}

// ---------- who sees it ----------

/** Of the ids given, the ones that are not live members, or departments, of this workspace. */
async function strangers(tx: Tx, users: string[], units: string[]) {
  const known = new Set([
    ...(users.length
      ? await tx
          .select({ id: workspaceMembers.userId })
          .from(workspaceMembers)
          .where(and(inArray(workspaceMembers.userId, users), isNull(workspaceMembers.deletedAt)))
      : []
    ).map((r) => r.id),
    ...(units.length
      ? await tx
          .select({ id: orgUnits.id })
          .from(orgUnits)
          .where(and(inArray(orgUnits.id, units), isNull(orgUnits.deletedAt)))
      : []
    ).map((r) => r.id),
  ]);
  return [...users, ...units].filter((x) => !known.has(x));
}

/**
 * 发布、分享、撤回 (06 §12.6 第 2 条): the level it is seen at. Leaving a level and taking one each take
 * that level's key, so withdrawing from the public list takes what putting it there took. Nobody
 * approves; a workspace that installed it keeps it.
 */
export function setVisibility(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string,
  req: SetVisibilityRequest,
): Promise<CustomPlugin> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const perms = await permissionsOf(tx, userId);
    const r = await existing(tx, userId, id);
    for (const key of new Set([VISIBILITY_KEYS[r.visibility], VISIBILITY_KEYS[req.visibility]]))
      if (!grants(perms, key)) throw new ApiFailure(403, 'auth.forbidden', { permission: key });
    const people = req.visibility === 'people';
    const users = people ? (req.user_ids ?? []) : [];
    const units = people ? (req.department_ids ?? []) : [];
    if (people && !users.length && !units.length) throw new ApiFailure(400, 'custom.share_empty');
    const unknown = await strangers(tx, users, units);
    if (unknown.length) throw new ApiFailure(400, 'custom.share_unknown', { ids: unknown });
    const before = await locked(tx, r.id, req.rev);
    const [after] = await tx
      .update(pluginPackages)
      .set({
        visibility: req.visibility,
        shareUserIds: users,
        shareDepartmentIds: units,
        rev: sql`${pluginPackages.rev} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(pluginPackages.id, r.id))
      .returning();
    const name = (r.manifestJson as PluginManifest).name;
    await recordEvent(tx, ctx, {
      action: 'update',
      entityType: 'plugin_packages',
      entityId: r.id,
      display: name,
      before: logged(before, name),
      after: logged(after!, name),
    });
    return wireOf(s.masterKey, (await customRow(tx, id))!, userId, perms);
  });
}
