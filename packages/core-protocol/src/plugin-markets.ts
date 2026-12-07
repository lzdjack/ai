// Markets (docs/06 §12.6 第 2 条, §12.7 第 5 条): a file listing plugins. An admin gives the address of a
// git repository holding one; its plugins show in that workspace's market and follow the repository
// once a day. The deployment's own market (CC_PLUGIN_MARKET, the official one unless replaced) is the
// same file at an address that serves it, for every workspace, its plugins certified. Like Claude
// Code's marketplace and Codex's import: the file only describes plugins, whose tools are a YAML file
// in the same repository or a remote MCP service somebody runs.
import { Type, type Static } from 'typebox';
import { HostScopeSchema } from './host-api.ts';
import { ActionGate } from './permissions.ts';
import {
  CUSTOM_PLACES,
  MCP_LOOKS,
  MCP_WHO,
  McpAppChoice,
  McpDeploy,
  ServiceUrl,
} from './custom-plugins.ts';

/** Where the market file is in the repository. */
export const MARKET_FILE = 'cloudcraft-market.json';
/** at most this many bytes are read of the market file and of each YAML file it names */
export const MARKET_FILE_LIMIT = 1_000_000;

const EntryId = Type.String({ minLength: 1, maxLength: 40, pattern: '^[a-z0-9][a-z0-9-]*$' });
const Version = Type.String({ minLength: 5, maxLength: 20, pattern: '^\\d+\\.\\d+\\.\\d+$' });

/** A plugin made of a YAML file in the repository (06 §12.1 L1); its name and version are the file's. */
export const MarketYamlEntry = Type.Object({
  id: EntryId,
  kind: Type.Literal('yaml'),
  /** the file, from the root of the repository */
  source: Type.String({ minLength: 1, maxLength: 300 }),
  place: Type.Enum(CUSTOM_PLACES),
});
export type MarketYamlEntry = Static<typeof MarketYamlEntry>;

/**
 * A remote MCP service (06 §12.1 L2): its tools as the service's `tools/list` gives them, so nothing
 * has to be asked of it to list the plugin; each workspace signs in with its own token.
 */
export const MarketMcpEntry = Type.Object({
  id: EntryId,
  kind: Type.Literal('mcp'),
  name: Type.String({ minLength: 1, maxLength: 40 }),
  version: Version,
  url: ServiceUrl,
  who: Type.Enum(MCP_WHO),
  look: Type.Enum(MCP_LOOKS),
  place: Type.Enum(CUSTOM_PLACES),
  tools: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, maxItems: 200 }),
  apps: Type.Optional(Type.Array(McpAppChoice, { maxItems: 10 })),
  host_scopes: Type.Optional(Type.Array(HostScopeSchema, { uniqueItems: true })),
  /** others may use the service at `url`; left out: yes */
  hosted: Type.Optional(Type.Boolean()),
  deploy: Type.Optional(McpDeploy),
});
export type MarketMcpEntry = Static<typeof MarketMcpEntry>;

/**
 * A remote MCP service with the manifest its author wrote (06 §12.7 第 1、2 条): the plugin is what the
 * manifest says — its id, name, version, settings, connector types, cards and events — and the tools,
 * as `tools/list` gives them, are only checked against it. Calls carry a credential signed with the key
 * `kid` names. Only the deployment's market takes these for now: the author of a workspace's market
 * would need the key (to come with its design).
 */
export const MarketDeclaredEntry = Type.Object({
  id: EntryId,
  kind: Type.Literal('mcp'),
  url: ServiceUrl,
  manifest: Type.Record(Type.String(), Type.Unknown()),
  tools: Type.Array(Type.Record(Type.String(), Type.Unknown()), { maxItems: 200 }),
  /** which of the author's keys the service checks the credential with */
  kid: Type.String({ minLength: 1, maxLength: 40, pattern: '^[A-Za-z0-9._-]+$' }),
  hosted: Type.Optional(Type.Boolean()),
  deploy: Type.Optional(McpDeploy),
});
export type MarketDeclaredEntry = Static<typeof MarketDeclaredEntry>;

/** A manifest with nothing to run (06 §12.7 第 1 条: a theme). Only the deployment's market. */
export const MarketDeclarativeEntry = Type.Object({
  id: EntryId,
  kind: Type.Literal('declarative'),
  manifest: Type.Record(Type.String(), Type.Unknown()),
});
export type MarketDeclarativeEntry = Static<typeof MarketDeclarativeEntry>;

export const MarketEntry = Type.Union([
  MarketYamlEntry,
  MarketMcpEntry,
  MarketDeclaredEntry,
  MarketDeclarativeEntry,
]);
export type MarketEntry = Static<typeof MarketEntry>;

/** `cloudcraft-market.json` */
export const MarketFile = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 40 }),
  plugins: Type.Array(MarketEntry, { maxItems: 200 }),
});
export type MarketFile = Static<typeof MarketFile>;

/** One plugin of the file that was not taken this time, and why; the version taken before stays. */
export const MarketProblem = Type.Object({
  /** the plugin's id in the file; null: the file as a whole */
  id: Type.Union([Type.String(), Type.Null()]),
  code: Type.String(),
  message: Type.String(),
});
export type MarketProblem = Static<typeof MarketProblem>;

export const PluginMarket = Type.Object({
  id: Type.String(),
  /** the market file's name; until it was first read, the address */
  name: Type.String(),
  url: Type.String(),
  /** null: the repository's default branch */
  branch: Type.Union([Type.String(), Type.Null()]),
  /** last characters of the token it is read with; null: none */
  token_hint: Type.Union([Type.String(), Type.Null()]),
  synced_at: Type.Union([Type.String(), Type.Null()]),
  /** the commit read last */
  synced_sha: Type.Union([Type.String(), Type.Null()]),
  next_sync_at: Type.Union([Type.String(), Type.Null()]),
  plugin_count: Type.Integer(),
  /** what went wrong the last time it was read; empty: nothing */
  problems: Type.Array(MarketProblem),
  rev: Type.Integer(),
});
export type PluginMarket = Static<typeof PluginMarket>;

export const PluginMarketList = Type.Object({
  items: Type.Array(PluginMarket),
  next_cursor: Type.Null(),
  has_more: Type.Boolean(),
  /** whether the caller may add, read now and remove markets (`core:plugins:import`) */
  import: ActionGate,
});
export type PluginMarketList = Static<typeof PluginMarketList>;

export const AddMarketRequest = Type.Object(
  {
    url: Type.String({ minLength: 1, maxLength: 500, pattern: '^https?://[^\\s]+$' }),
    branch: Type.Optional(
      Type.String({ minLength: 1, maxLength: 200, pattern: '^[A-Za-z0-9._/-]+$' }),
    ),
    /** for a repository that is not public */
    token: Type.Optional(Type.String({ minLength: 1, maxLength: 4000 })),
  },
  { additionalProperties: false },
);
export type AddMarketRequest = Static<typeof AddMarketRequest>;
