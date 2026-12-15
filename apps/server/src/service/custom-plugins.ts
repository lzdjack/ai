// What a workspace's own plugins are made of (docs/06 §12.1 L1, L2): the manifest each gives, read by
// everything that reads manifests, and where a call to one goes. Every remote plugin, official or not,
// is run at its MCP service the same way (served-modules.ts, 06 §12.7 第 3 条); a YAML file runs as a
// flow of its own.
import crypto from 'node:crypto';
import {
  APP_SLOTS,
  extKey,
  isSlot,
  type PackageKind,
  type CustomPlace,
  type HostScope,
  type McpAppChoice,
  type McpDeploy,
  type McpHow,
  type McpLook,
  type McpWho,
  type PluginManifest,
  type PluginVisibility,
  type RunBy,
  type YamlSpec,
} from '@cloudcraft/core-protocol';
import { and, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Tx } from '../db/client.ts';
import { executorPluginState, pluginRevision } from '../repo/runner-repo.ts';
import {
  orgUnitMembers,
  orgUnits,
  pluginPackages,
  pluginVersions,
  secretItems,
  users,
  workspaceModules,
} from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import type { McpTarget, RemoteTool } from './mcp-client.ts';
import { remoteModule, type ServedModule } from './served-modules.ts';

/**
 * A package as one workspace reads it (06 §12.6): the package row with one of its versions — the newest,
 * or with `at: 'installed'` the one this workspace installed.
 */
export interface CustomEntity {
  /** the package's id */
  id: string;
  moduleId: string;
  kind: PackageKind;
  /**
   * the workspace it was made in: signing keys and editing go by it; null: the deployment's market
   * brought it (06 §12.7 第 5 条)
   */
  workspaceId: string | null;
  ownerUserId: string | null;
  visibility: PluginVisibility;
  shareUserIds: string[];
  shareDepartmentIds: string[];
  /** the newest version */
  latest: string;
  rev: number;
  deletedAt: Date | null;
  /** of the version read */
  version: string;
  source: string | null;
  spec: unknown;
  place: string;
  manifestJson: unknown;
  /** 由谁运行 as this workspace installed it (06 §12.6 第 4 条); null: not installed here */
  runBy: RunBy | null;
  serviceUrl: string | null;
  /** run_by executor: the executor that runs it */
  runnerId: string | null;
  /** marked 「官方认证」 by the platform's operators (06 §12.6 第 2 条) */
  verified: boolean;
  /** the external market of the owner workspace it was taken from; null: made by hand */
  marketId: string | null;
}

/** A capability taken over from an MCP service; `name` is its name here, `remote` at the service. */
export interface McpTool extends Omit<RemoteTool, 'name'> {
  name: string;
  remote: string;
}

export interface McpSpec {
  url: string;
  who: McpWho;
  how: McpHow;
  look: McpLook;
  tools: McpTool[];
  /** how: signed — which signing key is in use; null otherwise */
  kid: string | null;
  /** the interfaces the admin placed (M2t-1); missing in plugins saved before */
  apps?: McpAppChoice[];
  /** what of ours it asked to call back (M2t-2) */
  hostScopes?: HostScope[];
  /** others may use the service at `url` (M2v-4); missing in plugins saved before: yes */
  hosted?: boolean;
  /** how others run it themselves (M2v-4); missing: they cannot */
  deploy?: McpDeploy | null;
  /**
   * the service gave its manifest (06 §12.7 第 2 条): the plugin is what it says, each call carries a
   * credential the core signs and the tools are checked against it. false or missing: a draft made of
   * the service's tools (「未声明清单」)
   */
  declared?: boolean;
  /**
   * never stored: set where the workspace runs the service on one of its executors (M3t) — calls go
   * down that executor's tunnel to `url` on its own loopback
   */
  runner?: string;
}

/** The view of an interface the admin placed: `app-<n>`, in the order of `apps`. */
export const appViewId = (n: number) => `app-${n + 1}`;
/** The interface a view stands for, at the service. */
export const remoteUiOf = (s: McpSpec, viewId: string) =>
  (s.apps ?? []).find((_, n) => appViewId(n) === viewId)?.uri ?? null;

export const placeOf = (r: CustomEntity) => r.place as CustomPlace;
export const yamlOf = (r: CustomEntity) => r.spec as YamlSpec;
export const mcpOf = (r: CustomEntity) => r.spec as McpSpec;

const CURRENT_WS = sql`nullif(current_setting('app.current_workspace_id', true), '')::uuid`;

type PackageRow = typeof pluginPackages.$inferSelect;
type VersionRow = typeof pluginVersions.$inferSelect;

/**
 * The public catalog: platform-level and the same for every workspace, so each process keeps it parsed
 * and reads it again only once a package in it changed — on every market request it grew with the
 * catalog (07 M2v-8 压测). The stamp is a digest of the packages' rows, so any change to one is seen,
 * made by the core or straight in the database; versions are never changed once written.
 */
let catalog: { stamp: string; rows: { p: PackageRow; newest: VersionRow }[] } | null = null;

async function publicCatalog(tx: Tx) {
  const r = await tx.execute<{ stamp: string | null }>(
    sql`select md5(string_agg(p::text, ',' order by p.id)) as stamp from ${pluginPackages} p
         where p.deleted_at is null and p.visibility = 'public'`,
  );
  const stamp = r.rows[0]!.stamp ?? '';
  if (catalog?.stamp === stamp) return catalog.rows;
  const rows = await tx
    .select({ p: pluginPackages, newest: pluginVersions })
    .from(pluginPackages)
    .innerJoin(
      pluginVersions,
      and(
        eq(pluginVersions.packageId, pluginPackages.id),
        eq(pluginVersions.version, pluginPackages.version),
      ),
    )
    .where(and(isNull(pluginPackages.deletedAt), eq(pluginPackages.visibility, 'public')));
  catalog = { stamp, rows };
  return rows;
}

/**
 * The packages a workspace reads (global tables, so the workspace is named here): the ones made in it,
 * the public ones and the ones it installed, removed or not. Whose they are to see is visibleTo's.
 * `installed`: only the ones installed here, as calls to them go — the public catalog is not read on
 * every call.
 */
async function packagesOf(
  tx: Tx,
  at: 'latest' | 'installed',
  moduleId?: string,
): Promise<CustomEntity[]> {
  const live = and(isNull(workspaceModules.deletedAt), ne(workspaceModules.status, 'uninstalled'));
  const installed = alias(pluginVersions, 'installed_version');
  // the whole list at the newest versions: the public catalog comes from publicCatalog
  const all = at === 'latest' && !moduleId;
  const rows = await tx
    .select({
      p: pluginPackages,
      newest: pluginVersions,
      installed,
      runBy: workspaceModules.runBy,
      serviceUrl: workspaceModules.serviceUrl,
      runnerId: workspaceModules.runnerId,
    })
    .from(pluginPackages)
    .leftJoin(workspaceModules, and(eq(workspaceModules.moduleId, pluginPackages.moduleId), live))
    .innerJoin(
      pluginVersions,
      and(
        eq(pluginVersions.packageId, pluginPackages.id),
        eq(pluginVersions.version, pluginPackages.version),
      ),
    )
    .leftJoin(
      installed,
      and(
        sql`${at === 'installed'}`,
        eq(installed.packageId, pluginPackages.id),
        eq(installed.version, workspaceModules.version),
      ),
    )
    .where(
      and(
        moduleId ? eq(pluginPackages.moduleId, moduleId) : undefined,
        at === 'installed'
          ? isNotNull(workspaceModules.id)
          : or(
              and(
                isNull(pluginPackages.deletedAt),
                or(
                  eq(pluginPackages.ownerWorkspaceId, CURRENT_WS),
                  all ? undefined : eq(pluginPackages.visibility, 'public'),
                ),
              ),
              isNotNull(workspaceModules.id),
            ),
      ),
    );
  // a version installed before versions were kept may be missing: then the newest
  const out = rows.map(({ p, newest, installed, runBy, serviceUrl, runnerId }) => {
    const v = installed ?? newest;
    const run = {
      runBy: (runBy as RunBy | null) ?? null,
      serviceUrl: serviceUrl ?? null,
      runnerId: runnerId ?? null,
    };
    if (at !== 'installed' || p.kind !== 'mcp') return entityOf(p, v, v.spec, run);
    const spec = v.spec as McpSpec;
    // calls go only to the workspace's own service once it runs one (06 §12.6 第 4 条)
    if (runBy === 'self' && serviceUrl) return entityOf(p, v, { ...spec, url: serviceUrl }, run);
    // or to the one its executor started: on that machine's loopback, through its tunnel (M3t)
    if (runBy === 'executor' && runnerId && spec.deploy?.port)
      return entityOf(p, v, { ...spec, url: executorUrl(spec), runner: runnerId }, run);
    return entityOf(p, v, spec, run);
  });
  if (!all) return out;
  const here = new Set(out.map((r) => r.moduleId));
  const none = { runBy: null, serviceUrl: null, runnerId: null };
  for (const { p, newest } of await publicCatalog(tx))
    if (!here.has(p.moduleId)) out.push(entityOf(p, newest, newest.spec, none));
  return out;
}

/**
 * Where an executor's copy of the service answers on that machine (M3t): the port of the deployment
 * notes and the path of the author's address. The core never connects to it; the executor does.
 */
export const executorUrl = (spec: McpSpec) =>
  `http://127.0.0.1:${spec.deploy!.port}${new URL(spec.url).pathname}`;

const entityOf = (
  p: PackageRow,
  v: VersionRow,
  spec: unknown,
  run: { runBy: RunBy | null; serviceUrl: string | null; runnerId: string | null },
): CustomEntity => ({
  id: p.id,
  moduleId: p.moduleId,
  kind: p.kind as PackageKind,
  workspaceId: p.ownerWorkspaceId,
  ownerUserId: p.ownerUserId,
  visibility: p.visibility as PluginVisibility,
  shareUserIds: p.shareUserIds,
  shareDepartmentIds: p.shareDepartmentIds,
  latest: p.version,
  rev: p.rev,
  deletedAt: p.deletedAt,
  version: v.version,
  source: v.source,
  spec,
  place: v.place,
  manifestJson: v.manifestJson,
  ...run,
  verified: !!p.verifiedAt,
  marketId: p.marketId,
});

/** The packages on offer to the workspace, at their newest version. */
export const customRows = (tx: Tx) => packagesOf(tx, 'latest');

/** The packages installed here, as calls to them go: the version installed, else the newest. */
export const installedRows = (tx: Tx) => packagesOf(tx, 'installed');

/** One package made in this workspace and not removed, at its newest version; null otherwise. */
export async function customRow(tx: Tx, moduleId: string): Promise<CustomEntity | null> {
  const [r] = await packagesOf(tx, 'latest', moduleId);
  return r && !r.deletedAt && r.workspaceId === (await currentWorkspace(tx)) ? r : null;
}

/** Whether any package, of any workspace or of the deployment's market, has the id (removed ones too). */
export async function packageTaken(tx: Tx, moduleId: string): Promise<boolean> {
  const [r] = await tx
    .select({ id: pluginPackages.id })
    .from(pluginPackages)
    .where(eq(pluginPackages.moduleId, moduleId))
    .limit(1);
  return !!r;
}

/** The version of one package that calls to it go to here; null: none. */
export async function installedRow(tx: Tx, moduleId: string): Promise<CustomEntity | null> {
  const [r] = await packagesOf(tx, 'installed', moduleId);
  return r ?? null;
}

export async function currentWorkspace(tx: Tx): Promise<string> {
  const r = await tx.execute<{ ws: string }>(sql`select ${CURRENT_WS} as ws`);
  return r.rows[0]!.ws;
}

/** Who is looking: the visibility of a package is judged for one person of one workspace. */
export interface Viewer {
  userId: string;
  workspaceId: string;
  departments: ReadonlySet<string>;
}

export async function viewerOf(tx: Tx, userId: string): Promise<Viewer> {
  const rows = await tx
    .select({ unit: orgUnitMembers.orgUnitId })
    .from(orgUnitMembers)
    .innerJoin(orgUnits, and(eq(orgUnits.id, orgUnitMembers.orgUnitId), isNull(orgUnits.deletedAt)))
    .where(
      and(
        eq(orgUnitMembers.userId, userId),
        isNull(orgUnitMembers.deletedAt),
        sql`(${orgUnitMembers.expiresAt} is null or ${orgUnitMembers.expiresAt} > now())`,
      ),
    );
  return {
    userId,
    workspaceId: await currentWorkspace(tx),
    departments: new Set(rows.map((r) => r.unit)),
  };
}

/** Does this person see the package in the market and may install it (06 §12.6 第 2 条)? */
export function visibleTo(r: CustomEntity, v: Viewer): boolean {
  if (r.deletedAt) return false;
  if (r.visibility === 'public') return true;
  if (r.workspaceId !== v.workspaceId) return false;
  if (r.ownerUserId === v.userId || r.visibility === 'workspace') return true;
  return (
    r.visibility === 'people' &&
    (r.shareUserIds.includes(v.userId) || r.shareDepartmentIds.some((d) => v.departments.has(d)))
  );
}

/** The packages on offer to the workspace, with what each was made from; `moduleId`: only that one. */
export async function customOffers(tx: Tx, moduleId?: string) {
  return new Map(
    (await packagesOf(tx, 'latest', moduleId)).map((r) => [
      r.moduleId,
      { kind: r.kind, place: placeOf(r), manifest: r.manifestJson as PluginManifest, row: r },
    ]),
  );
}

// ---------- manifests ----------

const mark = (bg: string, path: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${bg}"/><path d="${path}" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const YAML_MARK = mark(
  '#0E7FA8',
  'M11 7h7l5 5v13H9V9a2 2 0 0 1 2-2zM18 7v5h5M12.5 16l2.5 2-2.5 2M17 20.5h3',
);
const LOOKS: Record<McpLook, string> = {
  approval: mark('#7A5AF0', 'M9 8h14v17H9zM13 8V6h6v2M12.5 17l2.5 2.5 5-5.5'),
  data: mark(
    '#1C7C54',
    'M9 10c0-4 14-4 14 0v12c0 4-14 4-14 0zM9 10c0 4 14 4 14 0M9 16c0 4 14 4 14 0',
  ),
  deploy: mark('#C2540A', 'M16 6c5 3 6 8 5 13h-10c-1-5 0-10 5-13zM13 19l-3 6M19 19l3 6M16 12v2'),
  message: mark('#0A6BD6', 'M7 9h18v12H15l-5 4v-4H7zM12 13.5h8M12 17h5'),
  service: mark('#4B5563', 'M8 8h16v7H8zM8 17h16v7H8zM12 11.5h.1M12 20.5h.1'),
};

const atTicket = (p: CustomPlace) => p !== 'flow';
/** One entry on a ticket for each plugin, whatever it has; `permission`: all of it is under this key. */
const views = (place: CustomPlace, id: string, title: string, permission?: string) =>
  atTicket(place)
    ? [
        {
          id,
          slot: 'ticket.actions' as const,
          title: title.slice(0, 20),
          ...(permission ? { required_permission: permission } : {}),
        },
      ]
    : [];

/** What a file becomes: one command, the whole run, under one key. */
export const YAML_TOOL = 'run';
export function yamlManifest(id: string, s: YamlSpec, place: CustomPlace): PluginManifest {
  return {
    id,
    name: s.name,
    version: s.version,
    icon: YAML_MARK,
    permissions: [{ action: YAML_TOOL, name: tr('yp.permission'), risk_level: 'high' }],
    contributes: {
      views: views(place, YAML_TOOL, s.name, YAML_TOOL),
      capabilities: [
        {
          name: YAML_TOOL,
          kind: 'command',
          required_permission: YAML_TOOL,
          title: s.name,
          ...(s.description ? { description: s.description } : {}),
          input_schema: {
            type: 'object',
            properties: {
              app: { type: 'string', title: tr('yp.app'), description: tr('yp.app_hint') },
              ...(s.vars.includes('env')
                ? { env: { type: 'string', title: tr('yp.env'), description: tr('yp.env_hint') } }
                : {}),
            },
          } as { type: 'object' },
          ...(s.craft.length ? { craft: s.craft as ['rollback'] } : {}),
        },
      ],
    },
  };
}

/** Names as a manifest takes them, for names a service made up; taken ones get a number. */
export function toolNames(remote: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const r of remote) {
    const plain = r
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+|-+$/g, '')
      .slice(0, 55);
    const base = plain.length > 1 ? plain : 'tool';
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    taken.add(name);
    out.set(r, name);
  }
  return out;
}

/** The one entry of a service on a ticket: what of it the viewer may use. */
const MCP_VIEW = 'tools';
/** Where a person's own (or the shared) token is kept, in the plugin's settings. */
export const TOKEN_FIELD = 'token';
export const tokenScope = (who: McpWho) => (who === 'person' ? 'user' : 'workspace');
/** Reading through an account that is not the reader's own takes a key. */
const VIEW = 'view';
const actionOf = (t: McpTool) => `do_${t.name.replace(/-/g, '_')}`;

export function mcpManifest(
  id: string,
  name: string,
  version: string,
  s: McpSpec,
  place: CustomPlace,
): PluginManifest {
  const ownAccount = s.who === 'person';
  const keyOf = (t: McpTool) => (!t.readOnly ? actionOf(t) : ownAccount ? null : VIEW);
  // a tool that fills a slot of the core is called by the core only (06 §12.5), and the view and event
  // tools by the runtime (served-modules.ts): no button, step or AI
  const tools = s.tools.filter((t) => !isSlot(t.slot) && !t.view && !t.event);
  const placed = (s.apps ?? []).flatMap((a, n) => (a.place === 'none' ? [] : [{ a, n }]));
  return {
    id,
    name,
    version,
    icon: LOOKS[s.look],
    permissions: [
      ...(tools.some((t) => keyOf(t) === VIEW) || (!ownAccount && placed.length)
        ? [{ action: VIEW, name: tr('mcp.permission_view') }]
        : []),
      ...tools
        .filter((t) => !t.readOnly)
        .map((t) => ({
          action: actionOf(t),
          name: t.title,
          risk_level: t.destructive ? ('high' as const) : ('normal' as const),
        })),
    ],
    ...(s.hostScopes?.length ? { host_scopes: s.hostScopes } : {}),
    contributes: {
      views: [
        // the buttons of a ticket only for what is not the interfaces' own
        ...(tools.some((t) => !t.appOnly) ? views(place, MCP_VIEW, name) : []),
        // with one account for everybody the interfaces show behind the same key as reading
        ...placed.map(({ a, n }) => ({
          id: appViewId(n),
          slot: a.place as (typeof APP_SLOTS)[number],
          title: a.title,
          ui: `ui://${id}/${appViewId(n)}`,
          ...(ownAccount ? {} : { required_permission: VIEW }),
          ...(a.mobile ? {} : { mobile: false }),
        })),
      ],
      capabilities: tools.map((t) => {
        const key = keyOf(t);
        return {
          name: t.name,
          kind: 'tool' as const,
          read_only: t.readOnly,
          ...(t.appOnly ? { app_only: true } : {}),
          ...(key ? { required_permission: key } : {}),
          title: t.title,
          ...(t.description ? { description: t.description } : {}),
          input_schema: t.inputSchema,
        };
      }),
      ...(s.who !== 'none' && s.how === 'token'
        ? {
            configuration: {
              type: 'object',
              properties: {
                [TOKEN_FIELD]: {
                  type: 'string',
                  format: 'secret',
                  title: tr('mcp.token'),
                  description: tr(`mcp.token_hint.${s.who}`),
                  scope: tokenScope(s.who),
                },
              },
            },
          }
        : {}),
    },
  };
}

// ---------- where a call goes ----------

/**
 * A remote plugin's code, the same for every remote plugin (06 §12.7 第 3 条): its MCP service where its
 * package says, reached for each person with `spec` (reachFor).
 */
export interface RemoteCode {
  kind: 'remote';
  module: ServedModule;
  spec: McpSpec;
  /** the workspace the package was made in, its signing key goes by it; null: the deployment's market */
  owner: string | null;
}

export type Target = RemoteCode | { kind: 'yaml'; spec: YamlSpec };

export const isRemote = (t: Target | null): t is RemoteCode => t?.kind === 'remote';

/**
 * Where calls to each plugin go now; null: it has no code (a theme), or it is not installed here, or its
 * makers removed it.
 */
export async function targetsOf(tx: Tx): Promise<(id: string) => Target | null> {
  const own = new Map((await installedRows(tx)).map((r) => [r.moduleId, r]));
  return (id) => {
    const r = own.get(id);
    if (!r || r.kind === 'declarative') return null;
    if (r.kind === 'yaml') return { kind: 'yaml', spec: yamlOf(r) };
    const spec = mcpOf(r);
    return {
      kind: 'remote',
      module: remoteModule(r.manifestJson as PluginManifest, spec.tools, !!spec.declared),
      spec,
      owner: r.workspaceId,
    };
  };
}

/** Plugins of the workspace's own that are not for the steps of a flow. */
export async function notForFlows(tx: Tx): Promise<Set<string>> {
  return new Set(
    (await installedRows(tx)).filter((r) => placeOf(r) === 'ticket').map((r) => r.moduleId),
  );
}

// ---------- calling an MCP service ----------

/**
 * Each plugin's own key, and a new one when its makers change it; never stored. A package made in a
 * workspace (`owner`) has the key its author is shown; one of the deployment's market (owner null) has
 * one its service derives from the market's key (`presetKey`), so a service of many plugins is given one.
 */
export function signingKey(masterKey: Buffer, owner: string | null, moduleId: string, kid: string) {
  if (owner === null)
    return crypto
      .createHmac('sha256', presetKey(masterKey))
      .update(`${moduleId}:${kid}`)
      .digest('base64url');
  return crypto
    .createHmac('sha256', masterKey)
    .update(`mcp-signing:${owner}:${moduleId}:${kid}`)
    .digest('base64url');
}

/**
 * The key the services of the deployment's market are given (`pnpm plugins:keys`): each of its plugins
 * signs with HMAC-SHA256(this key, "<plugin>:<kid>").
 */
export const presetKey = (masterKey: Buffer) =>
  crypto.createHmac('sha256', masterKey).update('mcp-signing:preset').digest('base64url');

const SIGNED_SECONDS = 60;

/** A token for one call in one person's name, which the service checks with the plugin's key. */
function signToken(
  key: string,
  kid: string,
  claims: Record<string, unknown>,
  now = Math.floor(Date.now() / 1000),
) {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const head = part({ alg: 'HS256', typ: 'JWT', kid });
  const body = part({
    iss: 'cloudcraft',
    ...claims,
    iat: now,
    exp: now + SIGNED_SECONDS,
    jti: crypto.randomUUID(),
  });
  const sig = crypto.createHmac('sha256', key).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

/**
 * A declared plugin's service for one call (06 §12.7 第 8 条): with a credential signed for its address,
 * the workspace and plugin, and whoever acts (none: the workspace's own doing, e.g. a connector's call),
 * by the key of the package (`owner`'s). 409 without a key.
 */
export function signedTarget(
  masterKey: Buffer,
  workspaceId: string,
  moduleId: string,
  spec: Pick<McpSpec, 'url' | 'kid' | 'runner'>,
  owner: string | null,
  person: { id: string; email: string; name: string } | null,
): McpTarget {
  if (!spec.kid) throw new ApiFailure(409, 'custom.token_missing');
  const key = signingKey(masterKey, owner, moduleId, spec.kid);
  return {
    url: spec.url,
    ...(spec.runner ? { runner: { id: spec.runner, module: moduleId } } : {}),
    token: signToken(key, spec.kid, {
      aud: new URL(spec.url).origin,
      ws: workspaceId,
      plugin: moduleId,
      ...(person ? { sub: person.id, email: person.email, name: person.name } : {}),
    }),
  };
}

/** What a service run by an executor may connect to: the author's hosts and the installer's (AC4d-3c). */
export const deployHosts = (author: string[] | undefined, installer: string[]) => [
  ...new Set([...(author ?? []), ...installer]),
];

/**
 * The plugin services the workspace's executors are to run (M3t), or the one of `moduleId`: each with
 * the revision it is to run, null when its package gives no port.
 */
export async function executorRuns(tx: Tx, moduleId?: string) {
  const rows = await tx
    .select({
      runnerId: workspaceModules.runnerId,
      moduleId: workspaceModules.moduleId,
      deployHosts: workspaceModules.deployHosts,
      secretId: secretItems.id,
      keyEpoch: secretItems.keyEpoch,
    })
    .from(workspaceModules)
    .leftJoin(secretItems, eq(secretItems.id, workspaceModules.deploySecretId))
    .where(
      and(
        isNotNull(workspaceModules.runnerId),
        isNull(workspaceModules.deletedAt),
        moduleId ? eq(workspaceModules.moduleId, moduleId) : undefined,
      ),
    );
  return Promise.all(
    rows.map(async (r) => {
      const p = await installedRow(tx, r.moduleId);
      const d = p?.kind === 'mcp' ? mcpOf(p).deploy : null;
      const secret = r.secretId ? { id: r.secretId, keyEpoch: r.keyEpoch! } : null;
      return {
        runnerId: r.runnerId!,
        moduleId: r.moduleId,
        revision:
          p && d?.port
            ? pluginRevision(
                r.moduleId,
                p.version,
                { run: d.run, port: d.port, hosts: deployHosts(d.hosts, r.deployHosts) },
                secret,
              )
            : null,
      };
    }),
  );
}

/**
 * How a service is reached for one call. A declared plugin's service always gets a short-lived
 * credential the core signs (06 §12.7 第 8 条) — for its address, the workspace and plugin, whoever acts
 * — with the key of the package (`owner`'s), which its author is shown; it keeps the tenants apart by
 * `ws`. A draft's: the person's own token (or the shared one), or a token signed in their name. 409
 * when there is none to use.
 */
export async function reachOf(
  tx: Tx,
  masterKey: Buffer,
  workspaceId: string,
  moduleId: string,
  spec: Pick<McpSpec, 'url' | 'who' | 'how' | 'kid' | 'declared' | 'runner'>,
  settings: Record<string, unknown>,
  userId: string | null,
  owner: string | null = workspaceId,
): Promise<McpTarget> {
  // run on an executor: only while it is connected and the service is up there (M3t)
  if (spec.runner) {
    const [run] = await executorRuns(tx, moduleId);
    const state = await executorPluginState(tx, spec.runner, moduleId, run?.revision ?? null);
    if (state.state !== 'running')
      throw new ApiFailure(409, 'plugin.executor_unavailable', { state: state.state });
  }
  const via = spec.runner ? { runner: { id: spec.runner, module: moduleId } } : {};
  const person = async () => {
    if (!userId) return null;
    const [u] = await tx
      .select({ email: users.email, name: users.displayName })
      .from(users)
      .where(eq(users.id, userId));
    return u ?? null;
  };
  const aud = new URL(spec.url).origin;
  if (spec.declared) {
    const u = await person();
    return signedTarget(masterKey, workspaceId, moduleId, spec, owner, u && { id: userId!, ...u });
  }
  if (spec.who === 'none') return { url: spec.url, token: null, ...via };
  if (spec.who === 'person' && spec.how === 'signed') {
    const u = await person();
    if (!u || !spec.kid) throw new ApiFailure(409, 'custom.token_missing');
    const key = signingKey(masterKey, workspaceId, moduleId, spec.kid);
    return {
      url: spec.url,
      token: signToken(key, spec.kid, { sub: userId, email: u.email, name: u.name, aud }),
      ...via,
    };
  }
  const token = settings[TOKEN_FIELD];
  if (typeof token !== 'string' || !token) throw new ApiFailure(409, 'custom.token_missing');
  return { url: spec.url, token, ...via };
}

/** How a remote plugin's service is reached for one call (none: an event, a slot). */
export const reachFor = (
  tx: Tx,
  masterKey: Buffer,
  workspaceId: string,
  moduleId: string,
  code: RemoteCode,
  settings: Record<string, unknown>,
  userId: string | null,
): Promise<McpTarget> =>
  reachOf(tx, masterKey, workspaceId, moduleId, code.spec, settings, userId, code.owner);

/** `{{ticket}}`, `{{title}}` and `{{project}}` in a step's texts, as the ticket has them. */
export const fillText = (v: unknown, values: Record<string, string>): unknown =>
  typeof v === 'string'
    ? v.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k: string) => values[k] ?? all)
    : Array.isArray(v)
      ? v.map((x) => fillText(x, values))
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillText(x, values)]))
        : v;

/** The key a capability of the plugin is under, or null. */
export const permissionOf = (m: PluginManifest, tool: string) => {
  const p = m.contributes?.capabilities?.find((c) => c.name === tool)?.required_permission;
  return p ? extKey(m.id, p) : null;
};
