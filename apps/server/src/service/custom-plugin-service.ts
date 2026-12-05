// Making, changing and removing a workspace's own plugins (docs/06 §12.1 L1, L2). Saving one puts it on
// offer to this workspace and installs it, as installing a loaded plugin does: its keys are registered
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
} from '@cloudcraft/core-protocol';
import { isNull } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { customPlugins, roles } from '../db/schema/index.ts';
import { insertRow, softDelete, updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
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
/** how long the drawer waits for a service to say what it offers */
const PROBE_MS = 10_000;

/** The roles of the workspace by the name people know them by. */
export async function rolesByName(tx: Tx): Promise<Map<string, string>> {
  const rows = await tx.select().from(roles).where(isNull(roles.deletedAt));
  return new Map(rows.map((r) => [r.name ?? tr(`ik.role.${r.key}`), r.id]));
}

async function existing(tx: Tx, id: string, kind: CustomKind): Promise<CustomEntity> {
  const r = await customRow(tx, id);
  if (!r || r.kind !== kind) throw new ApiFailure(404, 'module.not_found');
  return r;
}

const wire = (r: CustomEntity, key: string | null): CustomPlugin => {
  const m = r.kind === 'mcp' ? mcpOf(r) : null;
  return {
    id: r.moduleId,
    kind: r.kind as CustomKind,
    name: (r.manifestJson as PluginManifest).name,
    place: placeOf(r),
    rev: r.rev,
    source: r.source,
    mcp: m && {
      url: m.url,
      who: m.who,
      how: m.how,
      look: m.look,
      tools: m.tools.map((t) => t.remote),
      apps: m.apps ?? [],
      host_scopes: m.hostScopes ?? [],
      signing_key: key,
    },
  };
};

const wireOf = (masterKey: Buffer, r: CustomEntity) => {
  const kid = r.kind === 'mcp' ? mcpOf(r).kid : null;
  return wire(r, kid && signingKey(masterKey, r.workspaceId, r.moduleId, kid));
};

/** Writes the plugin and has the workspace take it, in one go. */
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
  const values = {
    source: p.source,
    spec: p.spec,
    place: p.place,
    manifestJson: p.manifest,
  };
  const row = was
    ? await updateRow(tx, ctx, customPlugins, was.id, values, { expectedRev: p.rev })
    : await insertRow(tx, ctx, customPlugins, { moduleId: p.id, kind: p.kind, ...values });
  if (!was) await installIn(tx, ctx, s, userId, p.id);
  else {
    const installed = (await moduleRows(tx)).find((m) => m.moduleId === p.id);
    const changed = JSON.stringify(was.manifestJson) !== JSON.stringify(row.manifestJson);
    if (changed && installed && installed.status !== 'uninstalled')
      await upgradeIn(tx, ctx, s, userId, p.id);
  }
  return row;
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
    await actorPerms(tx, userId, MANAGE);
    const was = req.id ? await existing(tx, req.id, 'yaml') : null;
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
    await actorPerms(tx, userId, MANAGE);
    await lockModules(tx, ctx);
    const was = id ? await existing(tx, id, 'yaml') : null;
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
    return wireOf(s.masterKey, row);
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
    await actorPerms(tx, userId, MANAGE);
    const was = req.id ? await existing(tx, req.id, 'mcp') : null;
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
  const { reach, kid } = await inWorkspace(db, userId, ws, async (tx, ctx) => {
    await actorPerms(tx, userId, MANAGE);
    const was = id ? await existing(tx, id, 'mcp') : null;
    const key = kidFor(req, was);
    return {
      kid: key,
      reach: await reachFor(tx, ctx, s, userId, moduleId, was, req, key),
    };
  });
  // what each does is what the service says now, not what the drawer sent
  const found = await offeredBy(reach);
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await actorPerms(tx, userId, MANAGE);
    await lockModules(tx, ctx);
    const was = id ? await existing(tx, id, 'mcp') : null;
    const gone = req.tools.filter((x) => !found.some((t) => t.name === x));
    if (gone.length) throw new ApiFailure(409, 'custom.tool_gone', { tools: gone });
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
      tools: found
        .filter((t) => req.tools.includes(t.name))
        .map((t) => ({ ...t, remote: t.name, name: kept.get(t.name) ?? names.get(t.name)! })),
      kid,
      apps: req.apps ?? [],
      hostScopes: req.host_scopes ?? [],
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
    return wireOf(s.masterKey, row);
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
    await actorPerms(tx, userId, MANAGE);
    const r = await customRow(tx, id);
    if (!r) throw new ApiFailure(404, 'module.not_found');
    return wireOf(s.masterKey, r);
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
    await actorPerms(tx, userId, MANAGE);
    await lockModules(tx, ctx);
    const r = await customRow(tx, id);
    if (!r) throw new ApiFailure(404, 'module.not_found');
    const state = await moduleState(tx, s, id);
    if (state === 'enabled' || state === 'disabled')
      throw new ApiFailure(409, 'custom.still_installed');
    await softDelete(tx, ctx, customPlugins, r.id);
  });
}
