// Plugins a workspace makes itself (docs/06 §12.1 L1 and L2): a YAML file of commands and steps, run on
// the workspace's own executors, or an MCP service that is already there, called through the host. Both
// become a manifest like any other plugin's, so the market, keys, buttons, flow steps and the assistant
// treat them alike.
import { Type, type Static } from 'typebox';
import type { PluginActionField } from './capabilities.ts';
import { EgressHost } from './api-ai-egress.ts';
import { HostScopeSchema } from './host-api.ts';
import { APP_SLOTS } from './plugin-apps.ts';

/** Ids of a workspace's own plugins; no loaded plugin may take one. */
export const CUSTOM_PREFIX = 'own-';
export const isCustomId = (id: string) => id.startsWith(CUSTOM_PREFIX);

/** Ids of certified plugins (06 §12.7 第 5 条); no other author may give a plugin one. */
export const CERTIFIED_PREFIXES = ['connector-', 'module-'] as const;
export const isCertifiedId = (id: string) => CERTIFIED_PREFIXES.some((p) => id.startsWith(p));

export const CUSTOM_KINDS = ['yaml', 'mcp'] as const;
export type CustomKind = (typeof CUSTOM_KINDS)[number];
/**
 * What a package is (06 §12.7 第 1 条): the kinds people make here, and a manifest with nothing to run
 * (a theme), which only a market brings.
 */
export const PACKAGE_KINDS = [...CUSTOM_KINDS, 'declarative'] as const;
export type PackageKind = (typeof PACKAGE_KINDS)[number];
/** 「放到哪」: steps of a flow, buttons on a ticket, or both */
export const CUSTOM_PLACES = ['both', 'flow', 'ticket'] as const;
export type CustomPlace = (typeof CUSTOM_PLACES)[number];

/**
 * Who sees a plugin in the market and may install it (06 §12.6 第 2 条): its author, the named members
 * and departments of its workspace, all of its workspace, every tenant. The author picks; nobody approves.
 */
export const PLUGIN_VISIBILITIES = ['self', 'people', 'workspace', 'public'] as const;
export type PluginVisibility = (typeof PLUGIN_VISIBILITIES)[number];
/** The key each level takes; going from one level to another takes both levels' keys. */
export const VISIBILITY_KEYS: Record<PluginVisibility, string> = {
  self: 'core:plugins:create',
  people: 'core:plugins:share',
  workspace: 'core:plugins:publish',
  public: 'core:plugins:publish_public',
};

// ---------- L1: YAML ----------

/** What a command may name in {{ }}; filled in by the core with checked values, never with free text. */
export const YAML_VARS = ['app', 'env'] as const;
export type YamlVar = (typeof YAML_VARS)[number];

export type YamlStep =
  | { kind: 'run'; command: string; title: string; script: string }
  | { kind: 'wait'; role: string; title: string };

/** A checked file. */
export interface YamlSpec {
  name: string;
  version: string;
  description: string;
  craft: string[];
  vars: YamlVar[];
  steps: YamlStep[];
}

export const YAML_LIMIT = 20_000;
const Source = Type.String({ minLength: 1, maxLength: YAML_LIMIT });

/** One thing to change: the line it is on (from 1) and why; `params` fill its text. */
export const YamlIssue = Type.Object({
  line: Type.Integer(),
  code: Type.String(),
  params: Type.Record(Type.String(), Type.String()),
});
export type YamlIssue = Static<typeof YamlIssue>;

export const YamlStepRow = Type.Object({
  kind: Type.Union([Type.Literal('run'), Type.Literal('wait')]),
  title: Type.String(),
  /** the command as written, or the role that is waited for */
  detail: Type.String(),
});
export type YamlStepRow = Static<typeof YamlStepRow>;

export const CheckYamlRequest = Type.Object(
  { source: Source, id: Type.Optional(Type.String()) },
  { additionalProperties: false },
);
export type CheckYamlRequest = Static<typeof CheckYamlRequest>;
export const CheckYamlResult = Type.Object({
  issues: Type.Array(YamlIssue),
  steps: Type.Array(YamlStepRow),
});
export type CheckYamlResult = Static<typeof CheckYamlResult>;

const Place = Type.Enum(CUSTOM_PLACES);
export const SaveYamlRequest = Type.Object(
  { source: Source, place: Place, rev: Type.Optional(Type.Integer()) },
  { additionalProperties: false },
);
export type SaveYamlRequest = Static<typeof SaveYamlRequest>;

// ---------- L2: MCP ----------

/** 怎么登录: each with their own account, one account for everybody, or none */
export const MCP_WHO = ['person', 'shared', 'none'] as const;
export type McpWho = (typeof MCP_WHO)[number];
/** 登录方式: a token people fill in, or one the core signs for the single call */
export const MCP_HOW = ['token', 'signed'] as const;
export type McpHow = (typeof MCP_HOW)[number];
/** the marks an MCP plugin can be given */
export const MCP_LOOKS = ['approval', 'data', 'deploy', 'message', 'service'] as const;
export type McpLook = (typeof MCP_LOOKS)[number];

const Url = Type.String({ minLength: 1, maxLength: 500, pattern: '^https?://[^\\s]+$' });
export const ServiceUrl = Url;
const Token = Type.String({ minLength: 1, maxLength: 4000 });

const Reach = {
  url: Url,
  who: Type.Enum(MCP_WHO),
  how: Type.Enum(MCP_HOW),
  /** one's own (or the shared) token; left out: the saved one of the plugin being changed */
  token: Type.Optional(Token),
};
/**
 * 由谁运行 (06 §12.6 第 4 条): the author's service, one the installing workspace runs itself, or one an
 * executor of the installing workspace starts after the author's deployment notes (M3t)
 */
export const RUN_BY = ['author', 'self', 'executor'] as const;
export type RunBy = (typeof RUN_BY)[number];

/**
 * What a deployment's `run` names, as an executor starts it (06 §12.6 第 4 条): `npm:<package>` or a
 * scoped package (`@scope/name`) — an npm package it runs with npx; an https address — an executable it
 * downloads; anything else — a container image.
 */
export const deployRunOf = (run: string): 'npm' | 'file' | 'image' =>
  run.startsWith('npm:') || run.startsWith('@')
    ? 'npm'
    : run.startsWith('https://')
      ? 'file'
      : 'image';

/** An executor can start the service only where the notes say which port it listens on. */
export const executorDeployable = (d: { port?: number } | null | undefined) => !!d?.port;

/**
 * 部署说明: how somebody else runs the service themselves — an image, npm package or executable, the
 * environment it needs and the port it listens on.
 */
export const McpDeploy = Type.Object(
  {
    /** an image name, an npm package or where to download the executable */
    run: Type.String({ minLength: 1, maxLength: 300 }),
    port: Type.Optional(Type.Integer({ minimum: 1, maximum: 65535 })),
    env: Type.Array(
      Type.Object(
        {
          name: Type.String({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z_][A-Za-z0-9_]*$' }),
          description: Type.String({ maxLength: 200 }),
          secret: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
      { maxItems: 30 },
    ),
    notes: Type.Optional(Type.String({ maxLength: 2000 })),
    /**
     * the hosts the service connects to (`host` or `host:port`; without a port, 443 and 80). Run on an
     * executor (M3t) it reaches these and nothing else (AC4d-3b); none: no network at all.
     */
    hosts: Type.Optional(Type.Array(EgressHost, { maxItems: 30 })),
  },
  { additionalProperties: false },
);
export type McpDeploy = Static<typeof McpDeploy>;

export const ProbeMcpRequest = Type.Object(
  {
    ...Reach,
    id: Type.Optional(Type.String()),
    /** for the draft a plain service gets (06 §12.7 第 7 条), as the form has them so far */
    name: Type.Optional(Type.String({ maxLength: 40 })),
    look: Type.Optional(Type.Enum(MCP_LOOKS)),
    place: Type.Optional(Place),
    /** as SaveMcpRequest has it: a service nobody else uses may be plain http */
    hosted: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type ProbeMcpRequest = Static<typeof ProbeMcpRequest>;

/** A capability the service offers, as the drawer lists it. */
export const McpOffer = Type.Object({
  /** its name at the service */
  name: Type.String(),
  title: Type.String(),
  description: Type.String(),
  read_only: Type.Boolean(),
  /** the interface it shows (`_meta.ui.resourceUri`), null: none */
  ui: Type.Union([Type.String(), Type.Null()]),
  /** only its own interface may call it (`_meta.ui.visibility` without `model`) */
  app_only: Type.Boolean(),
  /** the slot of the core it fills (`_meta["cloudcraft/slot"]`, 06 §12.5), null: none */
  slot: Type.Union([Type.String(), Type.Null()]),
});
export type McpOffer = Static<typeof McpOffer>;

/** Where an interface of the service goes: a Dock page, a ticket tab, or nowhere of its own. */
export const MCP_APP_PLACES = [...APP_SLOTS, 'none'] as const;
export type McpAppPlace = (typeof MCP_APP_PLACES)[number];
/** An interface the service offers, as the drawer lists it: the tools that show it name it. */
export const McpAppOffer = Type.Object({ uri: Type.String(), title: Type.String() });
export type McpAppOffer = Static<typeof McpAppOffer>;
/** What the admin chose for one interface. */
export const McpAppChoice = Type.Object(
  {
    uri: Type.String({ minLength: 6, maxLength: 500, pattern: '^ui://' }),
    place: Type.Enum(MCP_APP_PLACES),
    title: Type.String({ minLength: 1, maxLength: 20 }),
    /** false: on computers only */
    mobile: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type McpAppChoice = Static<typeof McpAppChoice>;

export const ProbeMcpResult = Type.Object({
  tools: Type.Array(McpOffer),
  apps: Type.Array(McpAppOffer),
  /**
   * the service gave its manifest (`cloudcraft://manifest`): the plugin is what it says, and the form
   * only shows it. false: a plain MCP service, of which `manifest` is the draft the form writes
   */
  declared: Type.Boolean(),
  /** the manifest that would be saved (清单原文) */
  manifest: Type.Record(Type.String(), Type.Unknown()),
});
export type ProbeMcpResult = Static<typeof ProbeMcpResult>;

export const SaveMcpRequest = Type.Object(
  {
    ...Reach,
    name: Type.String({ minLength: 1, maxLength: 40 }),
    look: Type.Enum(MCP_LOOKS),
    place: Place,
    /** where each interface goes; left out: none is shown */
    apps: Type.Optional(Type.Array(McpAppChoice, { maxItems: 10 })),
    /** what of ours the service may call back (06 §12.3), approved by name on installing */
    host_scopes: Type.Optional(Type.Array(HostScopeSchema, { uniqueItems: true })),
    /**
     * 作者托管: other workspaces may use the service at `url` (06 §12.6 第 4 条); left out: yes. false:
     * they run it themselves, after `deploy`, which then has to be given
     */
    hosted: Type.Optional(Type.Boolean()),
    /** how others run the service themselves; left out: they cannot */
    deploy: Type.Optional(Type.Union([McpDeploy, Type.Null()])),
    rev: Type.Optional(Type.Integer()),
  },
  { additionalProperties: false },
);
export type SaveMcpRequest = Static<typeof SaveMcpRequest>;

// ---------- who sees it ----------

const Ids = Type.Array(Type.String({ format: 'uuid' }), { maxItems: 200, uniqueItems: true });
/** 发布 / 分享 / 撤回: the level and, for people, whom; the ids are members and departments of the workspace. */
export const SetVisibilityRequest = Type.Object(
  {
    visibility: Type.Enum(PLUGIN_VISIBILITIES),
    user_ids: Type.Optional(Ids),
    department_ids: Type.Optional(Ids),
    rev: Type.Optional(Type.Integer()),
  },
  { additionalProperties: false },
);
export type SetVisibilityRequest = Static<typeof SetVisibilityRequest>;

// ---------- one as its makers see it ----------

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

export const CustomPlugin = Type.Object({
  id: Type.String(),
  kind: Type.Enum(CUSTOM_KINDS),
  name: Type.String(),
  /** the newest version */
  version: Type.String(),
  place: Place,
  rev: Type.Integer(),
  visibility: Type.Enum(PLUGIN_VISIBILITIES),
  /** visibility people: the members and departments it is shown to */
  share_user_ids: Type.Array(Type.String()),
  share_department_ids: Type.Array(Type.String()),
  /** the caller made it */
  by_me: Type.Boolean(),
  /** 发布: whether the caller holds each level's key (`VISIBILITY_KEYS`); moving takes both levels' */
  levels: Type.Object({
    self: Type.Boolean(),
    people: Type.Boolean(),
    workspace: Type.Boolean(),
    public: Type.Boolean(),
  }),
  source: Nullable(Type.String()),
  mcp: Nullable(
    Type.Object({
      url: Type.String(),
      who: Type.Enum(MCP_WHO),
      how: Type.Enum(MCP_HOW),
      look: Type.Enum(MCP_LOOKS),
      /** every tool of the service when it was last saved: the plugin is used whole */
      tools: Type.Array(Type.String()),
      apps: Type.Array(McpAppChoice),
      host_scopes: Type.Array(HostScopeSchema),
      hosted: Type.Boolean(),
      deploy: Nullable(McpDeploy),
      /** how: signed, or a declared service — the key the service checks the tokens with */
      signing_key: Nullable(Type.String()),
      /** the service gave its manifest; false: 「未声明清单」, a draft made of its tools */
      declared: Type.Boolean(),
    }),
  ),
});
export type CustomPlugin = Static<typeof CustomPlugin>;

/** The order a service listed the fields of a capability in, kept beside them: jsonb sorts keys. */
export const FIELD_ORDER = 'x-order';

/** The plain fields of a tool's input schema; anything nested is left to the one who calls. */
export function fieldsOfSchema(schema: unknown): PluginActionField[] {
  const s = (schema ?? {}) as {
    properties?: Record<string, unknown>;
    required?: unknown;
    [FIELD_ORDER]?: unknown;
  };
  const required = Array.isArray(s.required) ? (s.required as unknown[]) : [];
  const order = Array.isArray(s[FIELD_ORDER]) ? (s[FIELD_ORDER] as unknown[]) : [];
  const at = (name: string) => (order.includes(name) ? order.indexOf(name) : order.length);
  const fields = Object.entries(s.properties ?? {}).sort(([a], [b]) => at(a) - at(b));
  return fields.flatMap(([name, raw]) => {
    const f = (raw ?? {}) as {
      type?: string;
      title?: string;
      description?: string;
      enum?: unknown[];
      default?: unknown;
    };
    const type =
      f.type === 'integer' || f.type === 'number'
        ? 'number'
        : f.type === 'boolean'
          ? 'boolean'
          : f.type === 'string'
            ? 'string'
            : null;
    if (!type) return [];
    const options =
      type === 'string' && Array.isArray(f.enum) && f.enum.every((x) => typeof x === 'string')
        ? (f.enum as string[]).slice(0, 50)
        : null;
    return [
      {
        name: name.slice(0, 64),
        title: (f.title ?? name).slice(0, 60),
        hint: (f.description ?? '').slice(0, 200),
        type,
        required: required.includes(name),
        options,
      } as PluginActionField,
    ];
  });
}
