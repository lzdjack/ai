// Making, changing, showing and removing a workspace's own plugins (docs/06 §12.1 L1, L2; §12.6). Each is a
// package on the platform with its versions (plugin_packages, plugin_versions); a new one is seen by its
// author only, who then shows it to named people, the workspace or every tenant. Saving one, for whoever
// may manage plugins, also installs it here, as installing a loaded plugin does: its keys are registered
// and granted to no role. A changed one that is installed is upgraded at once, with what is new left
// for the review.
import crypto from 'node:crypto';
import {
  CUSTOM_PREFIX,
  CODE_SLOTS,
  LOG_SLOTS,
  connectorTypesOf,
  isCertifiedId,
  isSlot,
  parseManifest,
  secretFieldsOf,
  type CheckYamlRequest,
  type CheckYamlResult,
  type CustomKind,
  type CustomPlace,
  type CustomPlugin,
  type McpDeploy,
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
import {
  installSaved,
  manifestHash,
  moduleState,
  reviewOn,
  upgradeModule,
  type ModuleSettings,
} from './module-service.ts';
import {
  customRow,
  mcpManifest,
  packageTaken,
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
  type McpTool,
} from './custom-plugins.ts';
import { readYaml } from './custom-yaml.ts';
import { tr } from './i18n.ts';
import {
  McpError,
  mcpDescribe,
  mcpUrlAllowed,
  sameSchema,
  type McpTarget,
  type RemoteTool,
} from './mcp-client.ts';
import { hostedUrlAllowed } from './outbound.ts';
import { missingSlots } from './service-connectors.ts';
import { saveSettingsIn, settingsFor } from './plugin-settings-service.ts';
import { actorPerms } from './role-service.ts';
import { secretColumns, type SecretColumns } from './secrets.ts';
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
    kind: r.kind as CustomKind, // made here: never a market's declarative package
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
      declared: !!m.declared,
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
  s: ModuleSettings,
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
  // what a service declared was asked for all it has to say before (declaredSpecOf)
  const parsed = parseManifest(p.manifest, { draft: true });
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
    if (!was)
      await installSaved(tx, ctx, s, userId, p.id, { host_scopes: p.manifest.host_scopes ?? [] });
    else {
      const installed = (await moduleRows(tx)).find((m) => m.moduleId === p.id);
      const changed = manifestHash(was.manifestJson as PluginManifest) !== manifestHash(p.manifest);
      // what needs the review waits for it (06 §12.7 第 2 条): the version installed runs till then
      if (changed && installed && installed.status !== 'uninstalled') {
        const review = await reviewOn(tx, s, p.id);
        // the words of a file are the ones its editor just wrote and saved here
        const own = p.kind === 'yaml' && review.every((x) => x.kind === 'told');
        if (own || !review.length) await upgradeModule(tx, ctx, s, userId, p.id, { approve: own });
      }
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
export async function checkYaml(
  tx: Tx,
  userId: string,
  req: CheckYamlRequest,
): Promise<CheckYamlResult & { name: string | null }> {
  await actorPerms(tx, userId, CREATE);
  const was = req.id ? await existing(tx, userId, req.id, 'yaml') : null;
  const { spec, issues } = await read(tx, req.source, was);
  return {
    name: spec?.name ?? null,
    issues,
    steps: (spec?.steps ?? []).map((x) => ({
      kind: x.kind,
      title: x.title,
      detail: x.kind === 'run' ? x.script : x.role,
    })),
  };
}

/** One made here that the caller may change: an action on it says at once why not. */
export async function assertOwn(tx: Tx, userId: string, id: string, kind?: CustomKind) {
  await actorPerms(tx, userId, CREATE);
  return existing(tx, userId, id, kind);
}

/** Writes the plugin's file; gives back the plugin's id. */
export async function saveYaml(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string | null,
  req: SaveYamlRequest,
): Promise<string> {
  await actorPerms(tx, userId, CREATE);
  await lockModules(tx, ctx);
  const was = id ? await existing(tx, userId, id, 'yaml') : null;
  const { spec, issues } = await read(tx, req.source, was);
  if (!spec) throw new ApiFailure(400, 'custom.yaml_invalid', { line: issues[0]!.line, issues });
  const moduleId = id ?? newId();
  await put(tx, ctx, s, userId, was, {
    id: moduleId,
    kind: 'yaml',
    source: req.source,
    spec,
    place: req.place,
    manifest: yamlManifest(moduleId, spec, req.place),
    rev: req.rev,
  });
  return moduleId;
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

/** The service's word on itself is kept only where it is the plugin's manifest. */
const declaredSpec = (was: CustomEntity | null) => (was ? !!mcpOf(was).declared : false);

/**
 * Which signing key is in use: a new one when the address changes, so the old service's is worth
 * nothing. A declared service always has one: every call to it carries a signed credential.
 */
const kidFor = (
  req: ProbeMcpRequest | SaveMcpRequest,
  was: CustomEntity | null,
  declared: boolean,
) =>
  declared || (req.who === 'person' && req.how === 'signed')
    ? (was && mcpOf(was).url === req.url && mcpOf(was).kid) || crypto.randomBytes(6).toString('hex')
    : null;
/** The service is told a key once the plugin is saved; until then it is asked without a token. */
const unknownKey = (kid: string | null, was: CustomEntity | null) =>
  kid !== null && (!was || mcpOf(was).kid !== kid);

/**
 * Where to ask and with what: the plugin's signed credential when it is a declared one at the same
 * address; else the token as it was typed, else the one kept of the plugin being changed, but only for
 * the address it was given for.
 */
async function reachFor(
  tx: Tx,
  ctx: ActorCtx,
  s: SourceSettings,
  userId: string,
  was: CustomEntity | null,
  req: ProbeMcpRequest | SaveMcpRequest,
): Promise<McpTarget> {
  if (!mcpUrlAllowed(req.url)) throw new ApiFailure(400, 'custom.url_refused');
  // others use the author's service: across networks, so over https (06 §12.7 第 9 条)
  if (!('hosted' in req && req.hosted === false) && !hostedUrlAllowed(req.url))
    throw new ApiFailure(400, 'custom.https_required');
  if (was && declaredSpec(was) && mcpOf(was).url === req.url)
    return reachOf(tx, s.masterKey, ctx.workspaceId, was.moduleId, mcpOf(was), {}, userId);
  const kid = kidFor(req, was, false);
  if (unknownKey(kid, was)) return { url: req.url, token: null };
  let settings: Record<string, unknown> = req.token ? { [TOKEN_FIELD]: req.token } : {};
  if (!req.token && was && mcpOf(was).url === req.url && mcpOf(was).who === req.who) {
    const m = (await moduleRows(tx)).find((x) => x.moduleId === was.moduleId);
    if (m) settings = await settingsFor(tx, s.masterKey, m, null, userId);
  }
  const id = was?.moduleId ?? '';
  return reachOf(tx, s.masterKey, ctx.workspaceId, id, { ...req, kid }, settings, userId);
}

/** What the service is: the manifest it keeps (null: none) and its tools. */
async function describedBy(reach: McpTarget) {
  try {
    return await mcpDescribe(reach, PROBE_MS);
  } catch (e) {
    if (!(e instanceof McpError)) throw e;
    throw new ApiFailure(502, `custom.mcp.${e.code}`, { error: e.message });
  }
}

/** The tool at the service that runs a capability: named for it (`cloudcraft/capability`) or as it. */
const toolFor = (tools: RemoteTool[], name: string) =>
  tools.find((t) => t.capability === name) ?? tools.find((t) => t.name === name && !t.capability);

/**
 * The manifest a service declares, as the plugin it is (06 §12.7 第 1、2、5、8 条): under an id of its
 * own that is no certified plugin's and no other package's. `was`: the plugin being refreshed, which
 * keeps its id — an address is one plugin.
 */
async function declaredOf(
  tx: Tx,
  raw: unknown,
  tools: RemoteTool[],
  was: CustomEntity | null,
): Promise<{ manifest: PluginManifest; tools: McpTool[] }> {
  const d = declaredSpecOf(raw, tools);
  const id = d.manifest.id;
  if (was && was.moduleId !== id)
    throw new ApiFailure(409, 'custom.id_changed', { id, was: was.moduleId });
  if (!was) {
    if (isCertifiedId(id)) throw new ApiFailure(400, 'custom.id_reserved', { id });
    if (await packageTaken(tx, id)) throw new ApiFailure(409, 'custom.id_taken', { id });
  }
  return d;
}

/** A manifest somebody wrote, once it is right and says all it has to (docs/10 §7.3). */
export function writtenManifest(raw: unknown): PluginManifest {
  const parsed = parseManifest(raw);
  if (parsed.ok) return parsed.manifest;
  // what is only left out is the sooner told: which capability, and what of it
  if (!parsed.issues.length)
    throw new ApiFailure(400, 'custom.manifest_untold', {
      names: parsed.untold
        .map((x) =>
          tr('mk.untold', {
            name: x.name === null ? tr('mk.told.about') : (x.title ?? x.name),
            fields: x.fields.map((f) => tr(`mk.told.${f}`)).join(tr('mk.told.and')),
          }),
        )
        .join(tr('mk.told.then')),
    });
  throw new ApiFailure(400, 'custom.manifest_invalid', { issues: parsed.issues });
}

/**
 * A declared manifest against the service's tools, wherever it comes from (a workspace's address or
 * the deployment's market): valid, each secret saying what it is for, every capability at the service
 * as the manifest describes it, every slot of its connector types filled.
 */
export function declaredSpecOf(
  raw: unknown,
  tools: RemoteTool[],
): { manifest: PluginManifest; tools: McpTool[] } {
  const m = writtenManifest(raw);
  const vague = secretFieldsOf(m).filter((f) => !f.purpose.trim());
  if (vague.length)
    throw new ApiFailure(400, 'custom.secret_purpose', {
      keys: vague.map((f) => f.key),
      names: vague.map((f) => f.title).join(', '),
    });
  const caps = m.contributes?.capabilities ?? [];
  const missing: string[] = [];
  const unlike: string[] = [];
  const out: McpTool[] = [];
  for (const c of caps) {
    if (c.kind === 'event') continue;
    const t = toolFor(tools, c.name);
    if (!t) {
      missing.push(c.name);
      continue;
    }
    if (
      t.readOnly !== !!c.read_only ||
      (c.input_schema && !sameSchema(t.inputSchema, c.input_schema))
    )
      unlike.push(c.name);
    out.push({
      ...t,
      name: c.name,
      remote: t.name,
      title: c.title ?? t.title,
      readOnly: !!c.read_only,
      inputSchema: (c.input_schema ?? t.inputSchema) as RemoteTool['inputSchema'],
      view: false,
      event: false,
    });
  }
  if (missing.length)
    throw new ApiFailure(409, 'custom.tool_missing', { tools: missing, names: missing.join(', ') });
  if (unlike.length)
    throw new ApiFailure(409, 'custom.tool_mismatch', { tools: unlike, names: unlike.join(', ') });
  const event = tools.find((t) => t.event);
  // told of events, or that data it reads has changed; one that has things done may listen for the end
  const told =
    caps.some((c) => c.kind === 'event') || m.needs?.some((n) => n.kind === 'data' && n.on_change);
  if (told && !event) throw new ApiFailure(409, 'custom.no_event_tool');
  if (event && (told || m.needs?.length)) out.push({ ...event, remote: event.name });
  const view = tools.find((t) => t.view);
  if ((m.contributes?.views ?? []).some((v) => !v.ui && v.slot !== 'dock.items')) {
    if (!view) throw new ApiFailure(409, 'custom.no_view_tool');
    out.push({ ...view, remote: view.name });
  }
  // the tools filling the slots of its connector types (06 §12.7 第 6 条), the code slots a repository
  // can be bound to (§12.5 第 2 节) and a project's server logs (§16.23.1 第 6 条): marks on tools, no capability is made of them
  const types = connectorTypesOf(m);
  for (const t of types) {
    const gap = missingSlots(t, tools);
    if (gap.length)
      throw new ApiFailure(409, 'custom.slot_missing', {
        type: t.id,
        slots: gap,
        names: `${t.name}: ${gap.join(', ')}`,
      });
  }
  const ids = new Set(types.map((t) => t.id));
  for (const t of tools)
    if (
      t.slot &&
      isSlot(t.slot) &&
      (t.connector
        ? ids.has(t.connector)
        : ([...CODE_SLOTS, ...LOG_SLOTS] as readonly string[]).includes(t.slot)) &&
      !out.some((x) => x.remote === t.name)
    )
      out.push({ ...t, remote: t.name, view: false, event: false });
  return { manifest: m, tools: out };
}

/**
 * The draft a plain MCP service gets (06 §12.7 第 7 条): every tool as one that changes things — its
 * own word that it only reads is not taken — no Host API scopes, no secrets but the token to reach it.
 */
function draftSpec(
  req: ProbeMcpRequest | SaveMcpRequest,
  found: RemoteTool[],
  was: CustomEntity | null,
  kid: string | null,
): McpSpec {
  const names = toolNames(found.map((t) => t.name));
  // one that is already here keeps its name: steps and buttons go by it
  const kept = new Map((was ? mcpOf(was).tools : []).map((t) => [t.remote, t.name]));
  return {
    url: req.url,
    who: req.who,
    how: req.who === 'person' ? req.how : 'token',
    look: ('look' in req && req.look) || 'service',
    // the whole service (06 §12.6 第 3 条): a tool it adds comes along the next time it is saved
    tools: found.map((t) => ({
      ...t,
      readOnly: false,
      remote: t.name,
      name: kept.get(t.name) ?? names.get(t.name)!,
    })),
    kid,
    apps: ('apps' in req && req.apps) || [],
    hostScopes: [],
    hosted: 'hosted' in req ? (req.hosted ?? true) : true,
    deploy: ('deploy' in req && req.deploy) || null,
    declared: false,
  };
}

/** 重新连: what the service offers now, and the manifest that would be saved. */
export async function probeMcp(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  req: ProbeMcpRequest,
): Promise<ProbeMcpResult> {
  const { reach, was } = await inWorkspace(db, userId, ws, async (tx, ctx) => {
    await actorPerms(tx, userId, CREATE);
    const was = req.id ? await existing(tx, userId, req.id, 'mcp') : null;
    return { was, reach: await reachFor(tx, ctx, s, userId, was, req) };
  });
  const found = await describedBy(reach);
  const offer = { tools: found.tools.map(offerOf), apps: appsOf(found.tools) };
  if (found.manifest !== null) {
    const { manifest } = await inWorkspace(db, userId, ws, (tx) =>
      declaredOf(tx, found.manifest, found.tools, was),
    );
    return { ...offer, declared: true, manifest };
  }
  const spec = draftSpec(req, found.tools, was, null);
  const name = req.name?.trim() || (was ? (was.manifestJson as PluginManifest).name : '');
  const manifest = mcpManifest(
    req.id ?? `${CUSTOM_PREFIX}draft`,
    name || tr('mcp.draft_name'),
    '1.0.0',
    spec,
    req.place ?? 'both',
  );
  return { ...offer, declared: false, manifest };
}

/** What an executor starts after the notes (06 §12.6 第 4 条); how they are worded is not part of it. */
const startedBy = (d: McpDeploy) =>
  JSON.stringify([
    d.run,
    d.port ?? null,
    d.hosts ?? [],
    d.env.map((e) => [e.name, e.secret ?? false]),
  ]);

/**
 * The notes would start something else than the ones already given out. Executors of other workspaces
 * run after those, so the change comes with a new version, which they upgrade to themselves.
 */
function startsElse(was: CustomEntity | null, deploy: McpDeploy | null | undefined) {
  const before = was && mcpOf(was).deploy;
  return !!before && (!deploy || startedBy(before) !== startedBy(deploy));
}

/** The next version of a draft: the same when nothing it says changed. */
function draftVersion(
  was: CustomEntity | null,
  changed: boolean,
  next: (v: string) => PluginManifest,
) {
  const before = was && (was.manifestJson as PluginManifest).version;
  if (before && !changed && JSON.stringify(next(before)) === JSON.stringify(was.manifestJson))
    return next(before);
  return next(before ? `1.0.${Number(before.split('.')[2]) + 1}` : '1.0.0');
}

/** What the service said of itself just now, and the token given for it, sealed. */
export interface McpFound {
  manifest: unknown;
  tools: RemoteTool[];
  token: SecretColumns | null;
}

/** Asks the service what it is, before it is saved: done where the master key is, outside any write. */
export async function askMcp(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  { id, ...req }: SaveMcpRequest & { id: string | null },
): Promise<McpFound> {
  // nobody could use it: neither the author's service nor a way to run one's own (06 §12.6 第 4 条)
  if (req.hosted === false && !req.deploy) throw new ApiFailure(400, 'custom.deploy_required');
  const { reach, token } = await inWorkspace(db, userId, ws, async (tx, ctx) => {
    await actorPerms(tx, userId, CREATE);
    const was = id ? await existing(tx, userId, id, 'mcp') : null;
    return {
      reach: await reachFor(tx, ctx, s, userId, was, req),
      token: req.token ? await secretColumns(tx, s.masterKey, { value: req.token }) : null,
    };
  });
  // what the plugin is: what the service declares, or a draft of what it offers now
  return { ...(await describedBy(reach)), token };
}

/** Writes the plugin as its service just described it; gives back the plugin's id. */
export async function saveMcp(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string | null,
  req: Omit<SaveMcpRequest, 'token'>,
  found: McpFound,
): Promise<string> {
  await actorPerms(tx, userId, CREATE);
  await lockModules(tx, ctx);
  const was = id ? await existing(tx, userId, id, 'mcp') : null;
  let made: { id: string; spec: McpSpec; manifest: PluginManifest };
  if (found.manifest !== null) {
    const d = await declaredOf(tx, found.manifest, found.tools, was);
    // a version is never changed once written (06 §12.7 第 1 条); the stored copy (jsonb) has its
    // keys in another order, which says nothing new
    const before = was && (was.manifestJson as PluginManifest);
    if (
      before &&
      before.version === d.manifest.version &&
      manifestHash(before) !== manifestHash(d.manifest)
    )
      throw new ApiFailure(409, 'custom.same_version', { version: before.version });
    if (before && before.version === d.manifest.version && startsElse(was, req.deploy))
      throw new ApiFailure(409, 'custom.deploy_same_version', { version: before.version });
    made = {
      id: d.manifest.id,
      manifest: d.manifest,
      spec: {
        url: req.url,
        who: 'none',
        how: 'signed',
        look: 'service',
        tools: d.tools,
        kid: kidFor(req, was, true),
        apps: [],
        hostScopes: d.manifest.host_scopes ?? [],
        hosted: req.hosted ?? true,
        deploy: req.deploy ?? null,
        declared: true,
      },
    };
  } else {
    if (req.host_scopes?.length) throw new ApiFailure(400, 'custom.draft_no_scopes');
    const shown = new Set(appsOf(found.tools).map((x) => x.uri));
    const noApp = (req.apps ?? []).filter((x) => !shown.has(x.uri)).map((x) => x.uri);
    if (noApp.length) throw new ApiFailure(409, 'custom.app_gone', { apps: noApp });
    const moduleId = id ?? newId();
    const spec = draftSpec(req, found.tools, was, kidFor(req, was, false));
    made = {
      id: moduleId,
      spec,
      manifest: draftVersion(was, startsElse(was, req.deploy), (v) =>
        mcpManifest(moduleId, req.name.trim(), v, spec, req.place),
      ),
    };
  }
  await put(tx, ctx, s, userId, was, {
    id: made.id,
    kind: 'mcp',
    source: null,
    spec: made.spec,
    place: req.place,
    manifest: made.manifest,
    rev: req.rev,
  });
  if (found.token && !made.spec.declared && req.who !== 'none' && made.spec.how === 'token')
    await saveSettingsIn(tx, ctx, { [TOKEN_FIELD]: found.token }, userId, made.id, {
      scope: tokenScope(req.who),
      // sealed already: only that there is one
      values: { [TOKEN_FIELD]: true },
    });
  return made.id;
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
export async function deleteCustom(
  tx: Tx,
  ctx: ActorCtx,
  s: ModuleSettings,
  userId: string,
  id: string,
): Promise<void> {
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
export async function setVisibility(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  id: string,
  req: SetVisibilityRequest,
): Promise<void> {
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
}
