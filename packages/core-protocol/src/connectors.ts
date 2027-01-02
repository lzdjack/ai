// Connector plugins and repositories (docs/06 §2.4, §6.1, §10.3). A code-source connector only talks to
// its platform; the core never branches on which platform it is. Credentials reach a connector in
// memory for one call and are stored only as envelopes (06 §2.10).
import { Type, type Static, type TSchema } from 'typebox';
import {
  RemoteBranch,
  RemoteRepo,
  type ConfigSnapshot,
  type LiveVersion,
  type MergeRefusal,
  type MergeRequestInfo,
  type ReleaseRecord,
  type VerifyResult,
} from '@cloudcraft/slot-contract';
export type {
  ConfigSnapshot,
  LiveVersion,
  MergeRefusal,
  MergeRequestInfo,
  ReleaseRecord,
  VerifyResult,
} from '@cloudcraft/slot-contract';
// as values: their names go into openapi.json
export { RemoteBranch, RemoteRepo } from '@cloudcraft/slot-contract';
import type { RollbackMethod } from './api-rollback.ts';
import { FIELD_UNMATCHED, TicketField, type TicketSourceConnector } from './intake.ts';
import { Nullable, Page } from './schema-kit.ts';
import type { PluginNotifyKind } from './notify.ts';
import type { PluginRecommend } from '@cloudcraft/slot-contract';

export type ConnectorCategory = 'code_source' | 'ticket_source' | 'release' | 'notify';

export interface ConnectorManifest {
  id: string;
  name: string;
  category: ConnectorCategory;
  /** square SVG mark shown on cards and tabs (06 §12: the manifest carries its icon) */
  icon?: string;
  /** JSON Schema of the non-secret settings (e.g. base URL); the drawer renders it */
  configSchema: TSchema;
  /** JSON Schema of the credential (never echoed back) */
  authSchema: TSchema;
  /**
   * JSON Schema of a person's own account on this system (06 §2.3 Plane B, personal_exec): merging
   * with your own GitLab token, releasing with your own Apollo account. Absent: no personal accounts.
   * Stored under the shared connector, usable only by that person, never inherited.
   */
  personalAuthSchema?: TSchema;
  /** what the core does on this platform's behalf; the core reads these bits, never the plugin id */
  capabilities?: {
    /**
     * Tickets it collected need a person to close them on the source after review passes (Tita
     * 「已完成」, a Jira transition): approving one leaves a 「待原平台确认」 item (06 §2.7, §3.4).
     */
    requires_external_confirm?: boolean;
  };
  /**
   * Release connectors: JSON Schema of where one repository lives on this platform (app id, artifact
   * location…), rendered in 设置 → 项目 → 发布配置; `default`s fill what people leave alone. Stored
   * as release_configs.target_ref next to the core's `env_map`.
   */
  targetSchema?: TSchema;
  /**
   * Kinds of notices the plugin sends (06 §12): each becomes a row of 设置 → 通知 while one of its
   * connectors is enabled. Existing kinds are never changed by installing a plugin.
   */
  notifyKinds?: PluginNotifyKind[];
  /** when the first-run wizard suggests it (06 §12.6 第 3 条); read only for official ones */
  recommend?: PluginRecommend;
}

/**
 * A plugin schema's `default`s filled in where a value is missing, nested objects included. Works on
 * plain JSON Schema as well as TypeBox's: the schemas of a connector service come as JSON (06 §12.5),
 * which `Value.Default` does not fill.
 */
export function withSchemaDefaults(schema: unknown, value: unknown): unknown {
  const s = (schema ?? {}) as { properties?: Record<string, unknown>; default?: unknown };
  let v = value === undefined && s.default !== undefined ? structuredClone(s.default) : value;
  if (s.properties && v && typeof v === 'object' && !Array.isArray(v)) {
    v = { ...(v as Record<string, unknown>) };
    for (const [k, sub] of Object.entries(s.properties)) {
      const filled = withSchemaDefaults(sub, (v as Record<string, unknown>)[k]);
      if (filled !== undefined) (v as Record<string, unknown>)[k] = filled;
    }
  }
  return v;
}

/** One line of a repository a search found. */
export interface CodeHit {
  path: string;
  /** counted from 1 */
  line: number;
  text: string;
}

export interface CodeSourceConnector {
  manifest: ConnectorManifest;
  /**
   * The platform lists the repositories it has (its service fills `code.list_repos`), so which of its
   * groups the AI may look in can be set (06 §16.20.1 第 39 条). Absent where there is nothing more to
   * list than what was attached: one address (the core's Git), folders picked on a computer.
   */
  listsRepos?: true;
  verify(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
  ): Promise<VerifyResult>;
  listRepos(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    q: { search?: string; page: number; perPage: number },
  ): Promise<{ items: RemoteRepo[]; has_more: boolean }>;
  getRepo(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
  ): Promise<RemoteRepo>;
  /** file content at a ref, or null when it does not exist */
  readFile(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    path: string,
    ref: string,
  ): Promise<string | null>;
  /**
   * The file a link copied from the platform's own page points to (06 §5.9 导入): null when the link is
   * not one of this connector's addresses or not of a file, text null when there is no such file or the
   * credential may not read it. Only the configured address is ever called.
   */
  readLink?(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    url: string,
  ): Promise<{ path: string; text: string | null } | null>;
  /**
   * Lines of a branch that contain `query` as it is written (06 §16.20.1 第 34 条), only when the
   * platform searches itself: without it the core searches a copy of its own. Fails when the platform
   * cannot tell; an empty answer means it looked and found nothing. What comes back is not masked yet.
   */
  searchCode?(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    q: { ref: string; query: string; limit: number },
  ): Promise<CodeHit[]>;
  /** remote branches for the 主干 / 测试分支 dropdowns (06 §10.3 item 4), filtered by name */
  listBranches(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    q: { search?: string; perPage: number },
  ): Promise<RemoteBranch[]>;
  /** head commit of a branch, or null when the branch does not exist (fact check, 06 §5.7) */
  branchHead(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    branch: string,
  ): Promise<string | null>;
  /** how the executor authenticates git over HTTP with this credential */
  gitAuth(
    credential: Record<string, unknown>,
  ): { header: string; value: string } | Promise<{ header: string; value: string }>;
  /**
   * Opens a change request source → target, or returns the open one for the same pair (one active
   * MR per ticket, repo and direction; a rework round pushes onto it, 06 §6.3).
   */
  openMergeRequest(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    mr: { source: string; target: string; title: string; description: string },
  ): Promise<MergeRequestInfo>;
  getMergeRequest(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    iid: string,
  ): Promise<MergeRequestInfo>;
  /**
   * Merges with a merge commit (no squash, 06 §6.3), only if the source head is still expected_sha.
   * Fails with a MergeRefused whose reason the core reacts to.
   */
  mergeMergeRequest(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    iid: string,
    o: { expected_sha: string; message: string },
  ): Promise<MergeRequestInfo>;
  /**
   * Closes an open change request without merging it (06 §6.5: superseded by a new round or a new
   * port/ branch). One already merged or closed is left as it is.
   */
  closeMergeRequest(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    iid: string,
  ): Promise<void>;
  /** Deletes a branch the core made (06 §6.5 port/ branches); one that is gone already is fine. */
  deleteBranch(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    branch: string,
  ): Promise<void>;
  /** git merge-base --is-ancestor (06 §3.3 superseded check) */
  isAncestor(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    remoteId: string,
    ancestor: string,
    descendant: string,
  ): Promise<boolean>;
}

export class MergeRefused extends Error {
  constructor(
    readonly reason: MergeRefusal,
    message: string,
  ) {
    super(message);
  }
}

// ---------- release providers (06 §7.1, §7.4) ----------

/** Everything a release slot gets: the shared connector, the acting person's account, the target. */
export interface ReleaseContext {
  config: Record<string, unknown>;
  /** the shared connector's credential (e.g. the upload key) */
  credential: Record<string, unknown>;
  /** the account of whoever clicked release / retry (personal_exec, 06 §7.4 item 1) */
  personal: Record<string, unknown>;
  /** release_configs.target_ref: which app / config the target is on the provider */
  target: Record<string, unknown>;
}

/** Built artifact of one target: files with their sha256 (06 §7.1 craft build output). */
export interface ArtifactFile {
  path: string;
  sha256: string;
  data: Buffer;
}

export interface RollbackScope {
  scope: string;
  keys: string[];
  /** the place in words, as the provider calls it (cluster, namespace) */
  labels?: string[];
}

/** What a provider can roll an environment back with; runs in the release executor like the rest. */
export interface ReleaseRollback {
  /** where the target's version lives: targets with the same scope are rolled back together */
  scopeOf(target: Record<string, unknown>): RollbackScope;
  /** newest first */
  history(ctx: ReleaseContext, env: string, limit: number): Promise<ReleaseRecord[]>;
  /** revision null: what is live; the result is null when there is no such version */
  snapshot(
    ctx: ReleaseContext,
    env: string,
    revision: string | null,
  ): Promise<ConfigSnapshot | null>;
  /** rolled back on the provider, or (when it can't go to that version) its configuration published again */
  rollback(
    ctx: ReleaseContext,
    r: { env: string; to_revision: string; title: string; reason: string },
  ): Promise<{ method: RollbackMethod; command: string }>;
}

/**
 * A release provider plugin (06 §7.1 slots publish / release / verify). It runs only in the release
 * executor, with the acting person's account; it never runs repository code.
 */
export interface ReleaseProviderConnector {
  manifest: ConnectorManifest;
  /** the shared connector's settings and credential */
  verify(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
  ): Promise<VerifyResult>;
  /** a person's own account (manifest.personalAuthSchema) */
  verifyPersonal(
    config: Record<string, unknown>,
    personal: Record<string, unknown>,
  ): Promise<VerifyResult>;
  /** craft publish: upload by sha256, files already there are skipped; returns where they are */
  publish(
    ctx: ReleaseContext,
    a: { version: string; commit: string; files: ArtifactFile[] },
  ): Promise<{ location: Record<string, unknown>; uploaded: number; skipped: number }>;
  /** craft release --env: switch the environment to this version (env is the provider's code) */
  release(
    ctx: ReleaseContext,
    r: {
      env: string;
      version: string;
      commit: string;
      location: Record<string, unknown>;
      title: string;
    },
  ): Promise<{ revision: string; command: string }>;
  /** craft verify --env: what the environment runs now; null when nothing was released yet */
  current(ctx: ReleaseContext, env: string): Promise<LiveVersion | null>;
  /** left out: environments of this provider can't be rolled back from here */
  rollback?: ReleaseRollback;
}

/** Any installed connector plugin, told apart by manifest.category. */
export type ConnectorPlugin =
  CodeSourceConnector | ReleaseProviderConnector | TicketSourceConnector;
export const isCodeSource = (p: ConnectorPlugin): p is CodeSourceConnector =>
  p.manifest.category === 'code_source';
export const isReleaseProvider = (p: ConnectorPlugin): p is ReleaseProviderConnector =>
  p.manifest.category === 'release';
export const isTicketSource = (p: ConnectorPlugin): p is TicketSourceConnector =>
  p.manifest.category === 'ticket_source';

// ---------- API ----------

const Json = Type.Record(Type.String(), Type.Unknown());

export const VerifyConnectorRequest = Type.Object({
  plugin_id: Type.String({ minLength: 1, maxLength: 100 }),
  config: Json,
  credential: Json,
});
export type VerifyConnectorRequest = Static<typeof VerifyConnectorRequest>;

export const CreateConnectorRequest = Type.Object({
  plugin_id: Type.String({ minLength: 1, maxLength: 100 }),
  name: Type.String({ minLength: 1, maxLength: 60 }),
  config: Json,
  credential: Json,
});
export type CreateConnectorRequest = Static<typeof CreateConnectorRequest>;

/**
 * 编辑连接器 (06 §10.3 item 1, edit mode): the plugin is fixed. A credential field left out keeps the
 * stored one (the secret never comes back to fill the form); any new value replaces it after the
 * connector verifies again. Disabling refuses while repositories or release settings still use it.
 */
export const UpdateConnectorRequest = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })),
    config: Type.Optional(Json),
    credential: Type.Optional(Json),
    status: Type.Optional(Type.Union([Type.Literal('enabled'), Type.Literal('disabled')])),
    rev: Type.Optional(Type.Integer()),
  },
  { additionalProperties: false },
);
export type UpdateConnectorRequest = Static<typeof UpdateConnectorRequest>;

/** 409 connector.in_use: what still uses the connector (data of the error). */
export interface ConnectorUsage {
  repos: string[];
  release_configs: number;
}

/** 409 repo.in_use: tickets not done yet that still change the repository (data of the error). */
export interface RepoUsage {
  /** their numbers (M-128) */
  tickets: string[];
  n: number;
  /** M-128, M-131 */
  list: string;
}

/** `look`: the AI may find code there, a change is asked for first; `fix`: it is attached and changed. */
export const AI_ACCESS_LEVELS = ['look', 'fix'] as const;
export type AiAccessLevel = (typeof AI_ACCESS_LEVELS)[number];

export const AiAccessGroup = Type.Object(
  {
    /** a group's path as the platform writes it (`web`, `web/hr`) */
    path: Type.String({ minLength: 1, maxLength: 300 }),
    level: Type.Enum(AI_ACCESS_LEVELS),
  },
  { additionalProperties: false },
);
export type AiAccessGroup = Static<typeof AiAccessGroup>;

/**
 * Which of a code source's repositories the AI may look in (06 §16.20.1 第 39 条): only those attached
 * to the workspace, or these groups' too. No group is inside another, so one level holds for a
 * repository; `attached` keeps no groups.
 */
export const AiAccess = Type.Object(
  {
    mode: Type.Enum(['attached', 'groups']),
    groups: Type.Array(AiAccessGroup, { maxItems: 200 }),
  },
  { additionalProperties: false },
);
export type AiAccess = Static<typeof AiAccess>;

/** Whether a repository or group path lies in a group (06 §16.20.1 第 39 条: by path prefix). */
export const inRepoGroup = (path: string, group: string) => path.startsWith(`${group}/`);

export const SaveAiAccessRequest = Type.Object(
  { ai_access: AiAccess, rev: Type.Integer() },
  { additionalProperties: false },
);
export type SaveAiAccessRequest = Static<typeof SaveAiAccessRequest>;

export const SaveAiAccessResponse = Type.Object({ ai_access: AiAccess, rev: Type.Integer() });
export type SaveAiAccessResponse = Static<typeof SaveAiAccessResponse>;

/** A group on the platform and how many repositories it has, its subgroups' too. */
export const RepoGroup = Type.Object({ path: Type.String(), repos: Type.Integer() });
export type RepoGroup = Static<typeof RepoGroup>;

/** The groups a code source's repositories are in. */
export const RepoGroupList = Type.Object({
  items: Type.Array(RepoGroup),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  /** the platform has more repositories than were read */
  has_more: Type.Boolean(),
});
export type RepoGroupList = Static<typeof RepoGroupList>;

export const ConnectorRow = Type.Object({
  id: Type.String(),
  plugin_id: Type.String(),
  name: Type.String(),
  category: Type.String(),
  config: Json,
  /** last characters of the credential, e.g. •••• 91d0; the secret itself never comes back */
  credential_hint: Type.String(),
  status: Type.String(),
  rev: Type.Integer(),
  /** what hangs on it (listing only) */
  usage: Type.Optional(
    Type.Object({
      projects: Type.Integer(),
      repos: Type.Integer(),
      release_configs: Type.Integer(),
      triggers: Type.Integer(),
    }),
  ),
  /** the last collection was refused by the system: the credential has to be replaced */
  auth_failed: Type.Optional(Type.Boolean()),
  /** the platform's custom fields brought with its reports (06 §4.8) */
  ticket_fields: Type.Array(TicketField),
  field_unmatched: Type.Enum(FIELD_UNMATCHED),
  /**
   * 「AI 能看哪些代码」 (listing only): there for who manages connectors, on a code source whose
   * platform lists its repositories
   */
  ai_access: Type.Optional(AiAccess),
});
export type ConnectorRow = Static<typeof ConnectorRow>;
export const ConnectorList = Type.Object({
  items: Type.Array(ConnectorRow),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
});
export type ConnectorList = Static<typeof ConnectorList>;

export const AttachReposRequest = Type.Object({
  connector_id: Type.String({ format: 'uuid' }),
  remote_ids: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
    minItems: 1,
    maxItems: 100,
  }),
});

/** What the probe guessed (06 §10.3 item 3); fields the user changed are listed in manual_overrides. */
export const RepoSettings = Type.Object({
  default_branch: Type.String(),
  package_manager: Type.Union([
    Type.Literal('pnpm'),
    Type.Literal('npm'),
    Type.Literal('yarn'),
    Type.Null(),
  ]),
  build_command: Type.Union([Type.String(), Type.Null()]),
  test_command: Type.Union([Type.String(), Type.Null()]),
  typecheck_command: Type.Union([Type.String(), Type.Null()]),
  dist_dir: Type.Union([Type.String(), Type.Null()]),
  verify_strategy: Type.Union([
    Type.Literal('browser_dist_replace'),
    Type.Literal('test_suite'),
    Type.Literal('service_api_probe'),
  ]),
  asset_url_patterns: Type.Array(Type.String()),
});
export type RepoSettings = Static<typeof RepoSettings>;

/**
 * Whether a verify strategy checks the fix against a deployed environment (06 §5.7): such a repo
 * needs the project's test environment before tickets run (06 §17.1 item 10). A new strategy must
 * say so here.
 */
export const VERIFY_NEEDS_ENVIRONMENT: Readonly<Record<RepoSettings['verify_strategy'], boolean>> =
  {
    browser_dist_replace: true,
    service_api_probe: true,
    test_suite: false,
  };

export const UpdateRepoRequest = Type.Object({
  access_mode: Type.Optional(Type.Union([Type.Literal('read_only'), Type.Literal('read_write')])),
  project_id: Type.Optional(Type.String({ format: 'uuid' })),
  /** manual overrides; null clears an override back to the probe's guess */
  settings: Type.Optional(Type.Partial(Type.Object(RepoSettings.properties))),
  reset_overrides: Type.Optional(Type.Array(Type.String())),
  /** 打开时看到的：别人在这之后改过同一处，先不改（docs/10 §13.4） */
  was: Type.Optional(Type.Partial(Type.Object(RepoSettings.properties))),
  rev: Type.Optional(Type.Integer()),
});
export type UpdateRepoRequest = Static<typeof UpdateRepoRequest>;

export const ProbeNote = Type.Object({
  code: Type.String(),
  params: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number()]))),
});
export type ProbeNote = Static<typeof ProbeNote>;

/** How far reading a repository's setup is (06 §10.3). */
export const RepoProbe = Type.Object({
  state: Type.Union([Type.Literal('pending'), Type.Literal('done'), Type.Literal('failed')]),
  at: Nullable(Type.String()),
  notes: Type.Array(ProbeNote),
});
export type RepoProbe = Static<typeof RepoProbe>;

export const RepoRow = Type.Object({
  id: Type.String(),
  connector_id: Nullable(Type.String()),
  remote_repo_id: Nullable(Type.String()),
  path: Type.String(),
  clone_url: Type.String(),
  access_mode: Type.Union([Type.Literal('read_only'), Type.Literal('read_write')]),
  project_id: Nullable(Type.String()),
  settings: Nullable(RepoSettings),
  detected: Nullable(RepoSettings),
  manual_overrides: Type.Array(Type.String()),
  probe: RepoProbe,
  rev: Type.Integer(),
  /** set when setting a code source auto-appended `.git` after a same-host redirect */
  normalized_url: Type.Optional(Type.String()),
});
export type RepoRow = Static<typeof RepoRow>;
export const RepoList = Page(RepoRow);
export type RepoList = Static<typeof RepoList>;
/** POST repos/batch-attach: the repositories asked for, those already joined included */
export const AttachReposResponse = Type.Object({ items: Type.Array(RepoRow) });
export type AttachReposResponse = Static<typeof AttachReposResponse>;
/** what a connector can see on its platform, a page at a time (next_cursor: the next page) */
export const RemoteRepoList = Page(RemoteRepo);
export type RemoteRepoList = Static<typeof RemoteRepoList>;
export const RemoteBranchList = Page(RemoteBranch);
export type RemoteBranchList = Static<typeof RemoteBranchList>;

/** GET /v1/workspaces/:ws/plugins item: a connector type the workspace can connect and the schemas its drawer renders. */
export interface PluginInfo {
  id: string;
  name: string;
  category: ConnectorCategory;
  icon: string | null;
  config_schema: TSchema;
  auth_schema: TSchema;
  personal_auth_schema: TSchema | null;
  target_schema: TSchema | null;
  /** ticket sources: JSON Schema of one trigger's condition */
  trigger_schema: TSchema | null;
}

/** GET /v1/workspaces/:ws/projects 的一行，最近有动静的在前 */
export const ProjectRow = Type.Object({
  id: Type.String(),
  name: Type.String(),
  slug: Type.String(),
  rev: Type.Integer(),
  /** 这个项目里几件在等看的人，就是统一任务列表里「等你处理」的件数（docs/10 §17.16 第 20 条） */
  needs_you: Type.Integer(),
  /** 谁看得到它：先来的最多 3 个名字，一共几个人 */
  people: Type.Object({ names: Type.Array(Type.String()), total: Type.Integer() }),
  last_at: Type.String({ format: 'date-time' }),
});
export type ProjectRow = Static<typeof ProjectRow>;
export const ProjectList = Page(ProjectRow);
export type ProjectList = Static<typeof ProjectList>;

export const PROJECT_READINESS_KEYS = ['code', 'build', 'test_env', 'release_runner'] as const;
export type ProjectReadinessKey = (typeof PROJECT_READINESS_KEYS)[number];

export const ProjectReadinessItem = Type.Object({
  key: Type.Enum(PROJECT_READINESS_KEYS),
  ok: Type.Boolean(),
  required: Type.Boolean(),
  hint_code: Type.String(),
});
export type ProjectReadinessItem = Static<typeof ProjectReadinessItem>;

export const ProjectReadiness = Type.Object({
  ready: Type.Boolean(),
  items: Type.Array(ProjectReadinessItem),
  /** a new ticket's Bot runs on a model that may see the pictures people attach (06 §17.1 item 17) */
  sees_pictures: Type.Boolean(),
});
export type ProjectReadiness = Static<typeof ProjectReadiness>;

/** DELETE /v1/workspaces/:ws/projects/:id query (06 §17.1 item 11). */
export const DeleteProjectQuery = Type.Object(
  {
    rev: Type.Integer({ minimum: 0 }),
    reason: Type.Optional(Type.String({ maxLength: 200 })),
  },
  { additionalProperties: false },
);
export type DeleteProjectQuery = Static<typeof DeleteProjectQuery>;

/** 409 project.busy: tickets with an active round or release blocking project deletion. */
export interface ProjectBusyData {
  tickets: { id: string; key: string }[];
}

/** GET /v1/workspaces/:ws/flows/:id: a flow and its node runs (trial build, ticket rounds). */
export const FlowStatus = Type.Object({
  id: Type.String(),
  kind: Type.String(),
  status: Type.String(),
  nodes: Type.Array(
    Type.Object({
      key: Type.String(),
      status: Type.String(),
      attempt_no: Type.Integer(),
      output: Type.Unknown(),
      error: Type.Union([Type.String(), Type.Null()]),
    }),
  ),
});
export type FlowStatus = Static<typeof FlowStatus>;

// ---------- credential envelopes for executors (06 §2.10) ----------

/**
 * A secret sealed to one executor key: the secret is encrypted with a fresh data key (AES-256-GCM),
 * and the data key with an X25519 shared secret between an ephemeral key and the executor's key.
 */
export const CredentialEnvelope = Type.Object({
  secret_id: Type.String(),
  key_fingerprint: Type.String(),
  ephemeral_public_key: Type.String(),
  wrapped_key: Type.String(),
  ciphertext: Type.String(),
});
export type CredentialEnvelope = Static<typeof CredentialEnvelope>;
