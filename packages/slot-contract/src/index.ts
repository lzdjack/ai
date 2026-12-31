// The slot contract (docs/06 §12.5): what a service may do for the core, written as MCP tools. It is the
// only code of ours a service needs — the official integrations and a company's own service write
// against it alike — so it depends on nothing but TypeBox and is packed on its own (`pnpm contract:pack`).
//
// A tool fills a slot by naming it in `_meta["cloudcraft/slot"]`. Two ways a service is used:
// - bound: a repository is bound to the service, which holds its own credentials; the code slots are
//   called with `repo` and nothing else (M2u-1).
// - connector types: the plugin's manifest (`resources/read` of MANIFEST_URI, modules.ts) declares in
//   `contributes.connectors` which kinds of connector it implements (ConnectorType); its tools name
//   theirs in `_meta["cloudcraft/connector"]`. A connector of such
//   a type keeps its settings and credentials in the core, which sends them with each call in
//   `_meta["cloudcraft/connection"]`; the service keeps nothing.
// A slot name carries its version, so fields can be added later without breaking older services.
// Results are a tool result's `structuredContent`; a refusal is `isError` with text saying why.
import { Type, type Static, type TSchema } from 'typebox';

export * from './apps.ts';
export * from './modules.ts';
export * from './told.ts';

export const CONTRACT_VERSION = '2.6.0';

/** On a tool: which slot of the core it fills. */
export const SLOT_META = 'cloudcraft/slot';
/** On a tool: which of the service's connector types it is for (connector types only). */
export const CONNECTOR_META = 'cloudcraft/connector';
/** In a `tools/call` of a connector type: the connector's settings and credentials (Connection). */
export const CONNECTION_META = 'cloudcraft/connection';
/** On a refused merge's structuredContent: why (MergeRefusal). */
export const MERGE_REFUSAL_FIELD = 'merge_refusal';
/** On a refused tickets.comment@1 structuredContent: why (CommentErrorCode). */
export const COMMENT_ERROR_FIELD = 'comment_error';
/** How the connector drawer renders a trigger field: see TriggerWidget. */
export const TRIGGER_WIDGET = 'x-cc-widget';
/**
 * - remote-projects: an array of keys picked from tickets.list_projects
 * - query: the hand-written platform query that replaces the generated one
 */
export type TriggerWidget = 'remote-projects' | 'query';

const Json = Type.Record(Type.String(), Type.Unknown());
const Nullable = <T extends TSchema>(t: T) => Type.Union([t, Type.Null()]);

/** What a connector of a connector type is called with. */
export const Connection = Type.Object({
  config: Json,
  /** the shared credential, or for a merge the merger's own account */
  credential: Json,
  /** release slots: the account of whoever clicked release / retry */
  personal: Type.Optional(Json),
  /** release slots: where the repository lives on the provider (the release setting's target) */
  target: Type.Optional(Json),
});
export type Connection = Static<typeof Connection>;

// ---------- data ----------

export const VerifyResult = Type.Object({
  ok: Type.Boolean(),
  latency_ms: Type.Number(),
  identity: Nullable(Type.String()),
  scopes: Type.Array(Type.String()),
  /** the account may merge into protected branches: shown as a warning (least privilege) */
  has_merge_perm: Nullable(Type.Boolean()),
  visible_repo_count: Nullable(Type.Integer()),
  error_raw: Type.Optional(Type.String()),
  /** canonical repository URL when a same-host redirect (e.g. + .git) succeeded */
  normalized_url: Type.Optional(Type.String()),
  /** structured error code (e.g. source.repo_url_redirect) when verify failed for a known reason */
  error_code: Type.Optional(Type.String()),
  /** structured data paired with error_code (e.g. { target }) */
  error_data: Type.Optional(Json),
});
export type VerifyResult = Static<typeof VerifyResult>;

export const RemoteRepo = Type.Object({
  remote_id: Type.String(),
  path: Type.String(),
  name: Type.String(),
  description: Nullable(Type.String()),
  default_branch: Type.String(),
  clone_url: Type.String(),
  web_url: Nullable(Type.String()),
});
export type RemoteRepo = Static<typeof RemoteRepo>;

export const RemoteBranch = Type.Object({
  name: Type.String(),
  commit: Type.String(),
  /** the platform's default branch */
  default: Type.Boolean(),
  protected: Type.Boolean(),
});
export type RemoteBranch = Static<typeof RemoteBranch>;

export const MergeRequestInfo = Type.Object({
  /** the platform's number of the change request */
  iid: Type.String(),
  state: Type.Union([Type.Literal('open'), Type.Literal('merged'), Type.Literal('closed')]),
  /** current head of the source branch while open */
  head_sha: Nullable(Type.String()),
  merge_sha: Nullable(Type.String()),
  web_url: Nullable(Type.String()),
});
export type MergeRequestInfo = Static<typeof MergeRequestInfo>;

export const MERGE_REFUSALS = [
  'conflict',
  'head_changed',
  'forbidden',
  'not_open',
  /** the target branch is checked out with changes not committed (a local folder, M3k) */
  'dirty_checkout',
  'other',
] as const;
/** Why a merge was refused: the step fails with this reason and a person decides. */
export type MergeRefusal = (typeof MERGE_REFUSALS)[number];

/** Why posting a comment on a source report failed (06 §16.18.8). */
export const COMMENT_ERRORS = ['not_found', 'forbidden', 'rate_limited', 'unavailable'] as const;
export type CommentErrorCode = (typeof COMMENT_ERRORS)[number];

/** Someone on the source platform, by the platform's own user id. */
export const ExternalPerson = Type.Object({ external_id: Type.String(), display: Type.String() });
export type ExternalPerson = Static<typeof ExternalPerson>;

export const IntakeSnapshot = Type.Object({
  body: Type.String(),
  /** who reported it, for display only, never to find people */
  reporter: Type.Optional(Nullable(Type.String())),
  environment: Nullable(Type.String()),
  affected_version: Nullable(Type.String()),
  comments: Type.Array(
    Type.Object({
      author: Type.String(),
      body: Type.String(),
      at: Type.String(),
      /** optional platform comment id (since 2.2.0), used to tell bot comments apart from replies */
      id: Type.Optional(Type.String()),
      /** optional platform author id (since 2.2.0), used to ignore the connector's own comments */
      author_id: Type.Optional(Type.String()),
    }),
  ),
  attachments: Type.Array(
    Type.Object({ name: Type.String(), url: Type.String(), size: Nullable(Type.Number()) }),
  ),
});
export type IntakeSnapshot = Static<typeof IntakeSnapshot>;

/** One value of a custom field; a value without an id of its own uses its text as the id. */
export const SourceFieldOption = Type.Object({ id: Type.String(), text: Type.String() });
export type SourceFieldOption = Static<typeof SourceFieldOption>;

/**
 * A field customers added on the platform (since 2.3.0, 06 §4.8). `type_label` is only shown to people;
 * `options` null: the field has no fixed options.
 */
export const SourceFieldDef = Type.Object({
  key: Type.String({ minLength: 1 }),
  name: Type.String(),
  type_label: Type.String(),
  options: Nullable(Type.Array(SourceFieldOption)),
});
export type SourceFieldDef = Static<typeof SourceFieldDef>;

/** What a report has in one of those fields; nothing filled in: `values` is empty. */
export const SourceFieldValue = Type.Object({
  key: Type.String({ minLength: 1 }),
  name: Type.String(),
  values: Type.Array(SourceFieldOption),
});
export type SourceFieldValue = Static<typeof SourceFieldValue>;

/** One report as the service normalised it. */
export const IntakeItem = Type.Object({
  external_id: Type.String(),
  /** what people call it there (OKR-412) */
  key: Type.String(),
  url: Nullable(Type.String()),
  title: Type.String(),
  /** which hand-over this is: same report handed over again → a new delivery_key */
  delivery_key: Type.String(),
  /** when it entered the target state this time (ISO) */
  entered_at: Type.String(),
  /** false: it entered and left again while collection was down */
  still_in_target: Type.Boolean(),
  priority_raw: Nullable(Type.String()),
  env_raw: Nullable(Type.String()),
  fixers: Type.Array(ExternalPerson),
  testers: Type.Array(ExternalPerson),
  snapshot: IntakeSnapshot,
  /** ids of the conditions this report matches */
  matched: Type.Array(Type.String()),
  /** the custom fields asked for (since 2.3.0) */
  fields: Type.Optional(Type.Array(SourceFieldValue)),
});
export type IntakeItem = Static<typeof IntakeItem>;

export const IntakeCondition = Type.Object({ id: Type.String(), condition: Json });
export type IntakeCondition = Static<typeof IntakeCondition>;

export const RemoteProject = Type.Object({ key: Type.String(), name: Type.String() });
export type RemoteProject = Static<typeof RemoteProject>;

export const SourceState = Type.Object({
  external_id: Type.String(),
  state: Type.Union([Type.Literal('open'), Type.Literal('recalled'), Type.Literal('closed')]),
  /** the custom fields asked for, as they are now (since 2.3.0) */
  fields: Type.Optional(Type.Array(SourceFieldValue)),
});
export type SourceState = Static<typeof SourceState>;

export const LiveVersion = Type.Object({
  version: Type.String(),
  commit: Type.String(),
  /** provider's own id of what is live */
  revision: Type.String(),
});
export type LiveVersion = Static<typeof LiveVersion>;

/** One published version of an environment, whoever published it. */
export const ReleaseRecord = Type.Object({
  revision: Type.String(),
  version: Nullable(Type.String()),
  commit: Nullable(Type.String()),
  title: Type.String(),
  by: Type.String(),
  at: Type.String(),
  active: Type.Boolean(),
  /** taken off by an earlier rollback */
  withdrawn: Type.Boolean(),
});
export type ReleaseRecord = Static<typeof ReleaseRecord>;

export const ConfigSnapshot = Type.Object({
  revision: Type.String(),
  version: Nullable(Type.String()),
  commit: Nullable(Type.String()),
  items: Type.Record(Type.String(), Type.String()),
  /** the items that switch this target's own version; the others come back with it */
  own_keys: Type.Array(Type.String()),
  /** changed by someone on the provider but not published */
  unpublished: Type.Array(Type.String()),
});
export type ConfigSnapshot = Static<typeof ConfigSnapshot>;

export const ROLLBACK_METHODS = ['rollback', 'republish'] as const;
export type RollbackMethod = (typeof ROLLBACK_METHODS)[number];

/** A built file the service fetches itself, by a link valid for a few minutes. */
export const ArtifactLink = Type.Object({
  path: Type.String(),
  sha256: Type.String(),
  size: Type.Integer(),
  url: Type.String({ pattern: '^https?://' }),
});
export type ArtifactLink = Static<typeof ArtifactLink>;

// ---------- slots ----------

const Repo = { repo: Type.String({ minLength: 1, maxLength: 300 }) };
const Empty = Type.Object({});

/** Slot → [arguments, result]. */
export const SLOT_SCHEMAS = {
  // code: a repository by the service's own path (`group/name`) or remote id
  'code.verify@1': [Empty, VerifyResult],
  'code.list_repos@1': [
    Type.Object({
      search: Type.Optional(Type.String()),
      page: Type.Integer({ minimum: 1 }),
      per_page: Type.Integer({ minimum: 1, maximum: 100 }),
    }),
    Type.Object({ items: Type.Array(RemoteRepo), has_more: Type.Boolean() }),
  ],
  'code.get_repo@1': [Type.Object(Repo), RemoteRepo],
  'code.read_file@1': [
    Type.Object({ ...Repo, path: Type.String(), ref: Type.String() }),
    Type.Object({ text: Nullable(Type.String()) }),
  ],
  /**
   * lines of a branch that contain `query` as it is written, no pattern (optional, since 2.4.0): without
   * it the core searches a copy of its own. A platform that cannot search now fails the call: an empty
   * answer means it looked and found nothing. The core masks secrets and leaves out .env-like files
   */
  'code.search@1': [
    Type.Object({
      ...Repo,
      ref: Type.String(),
      query: Type.String({ minLength: 1, maxLength: 200 }),
      limit: Type.Integer({ minimum: 1, maximum: 100 }),
    }),
    Type.Object({
      items: Type.Array(
        Type.Object({
          path: Type.String(),
          /** counted from 1 */
          line: Type.Integer({ minimum: 1 }),
          text: Type.String(),
        }),
      ),
    }),
  ],
  /** a link copied from the platform's own page; file null: not one of its files */
  'code.read_link@1': [
    Type.Object({ url: Type.String() }),
    Type.Object({
      file: Nullable(Type.Object({ path: Type.String(), text: Nullable(Type.String()) })),
    }),
  ],
  'code.list_branches@1': [
    Type.Object({
      ...Repo,
      search: Type.Optional(Type.String()),
      per_page: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    }),
    Type.Object({ items: Type.Array(RemoteBranch) }),
  ],
  'code.branch_head@1': [
    Type.Object({ ...Repo, branch: Type.String() }),
    Type.Object({ commit: Nullable(Type.String()) }),
  ],
  'code.is_ancestor@1': [
    Type.Object({ ...Repo, ancestor: Type.String(), descendant: Type.String() }),
    Type.Object({ is_ancestor: Type.Boolean() }),
  ],
  /** a short-lived way to fetch and push (bound services) */
  'code.git_access@1': [
    Type.Object(Repo),
    Type.Object({
      clone_url: Type.String({ pattern: '^https?://' }),
      /** sent over HTTP as Basic `username:token`; empty: none */
      token: Type.String(),
      username: Type.Optional(Type.String()),
      default_branch: Type.String(),
    }),
  ],
  /** how git authenticates over HTTP with the connection's credential (connector types) */
  'code.git_auth@1': [Empty, Type.Object({ header: Type.String(), value: Type.String() })],
  'code.open_mr@1': [
    Type.Object({
      ...Repo,
      source: Type.String(),
      target: Type.String(),
      title: Type.String(),
      description: Type.String(),
    }),
    MergeRequestInfo,
  ],
  'code.get_mr@1': [Type.Object({ ...Repo, iid: Type.String() }), MergeRequestInfo],
  /** with a merge commit, only if the source head is still expected_sha; refused: MERGE_REFUSAL_FIELD */
  'code.merge@1': [
    Type.Object({
      ...Repo,
      iid: Type.String(),
      expected_sha: Type.String(),
      message: Type.String(),
    }),
    MergeRequestInfo,
  ],
  /** closes an open change request unmerged (06 §6.5 superseded); merged or closed ones stay */
  'code.close_mr@1': [Type.Object({ ...Repo, iid: Type.String() }), Empty],
  /** deletes a branch the core made (06 §6.5 port/ cleanup); a missing one is not an error */
  'code.delete_branch@1': [Type.Object({ ...Repo, branch: Type.String() }), Empty],

  // tickets: one call covers every project's condition on the connector
  'tickets.verify@1': [Empty, VerifyResult],
  'tickets.list_projects@1': [Empty, Type.Object({ items: Type.Array(RemoteProject) })],
  /** the platform's own query for a condition, shown read-only */
  'tickets.query_text@1': [Type.Object({ condition: Json }), Type.Object({ text: Type.String() })],
  /** reports in the target state; with since: those that entered after it, also ones that left again */
  'tickets.pull@1': [
    Type.Object({
      conditions: Type.Array(IntakeCondition),
      since: Nullable(Type.String()),
      limit: Type.Integer({ minimum: 1 }),
      /** keys of the custom fields to bring with each report (since 2.3.0) */
      fields: Type.Optional(Type.Array(Type.String())),
    }),
    Type.Object({
      items: Type.Array(IntakeItem),
      total: Type.Integer(),
      /** the fields asked for that the platform no longer has (since 2.3.0) */
      missing_fields: Type.Optional(Type.Array(Type.String())),
    }),
  ],
  /** the fields customers added on the platform, without those the core has itself (optional, since 2.3.0) */
  'tickets.fields@1': [Empty, Type.Object({ items: Type.Array(SourceFieldDef) })],
  /** where reports the core still works on stand now; one left out is taken as open */
  'tickets.states@1': [
    Type.Object({
      external_ids: Type.Array(Type.String()),
      /** keys of the custom fields to bring with each report still open (since 2.3.0) */
      fields: Type.Optional(Type.Array(Type.String())),
    }),
    Type.Object({ items: Type.Array(SourceState) }),
  ],
  /** posts one plain-text comment on a source report (optional, since 2.2.0, 06 §16.18.8) */
  'tickets.comment@1': [
    Type.Object({
      external_id: Type.String({ minLength: 1, maxLength: 200 }),
      body: Type.String({ minLength: 1, maxLength: 2000 }),
      idempotency_key: Type.String({ minLength: 1, maxLength: 120 }),
    }),
    Type.Object({
      comment_id: Type.String({ minLength: 1 }),
      url: Type.Optional(Type.String()),
    }),
  ],

  // release: the connection carries the acting person's account and the target
  'release.verify@1': [Empty, VerifyResult],
  'release.verify_personal@1': [Empty, VerifyResult],
  /** upload by sha256, files already there skipped */
  'release.publish@1': [
    Type.Object({ version: Type.String(), commit: Type.String(), files: Type.Array(ArtifactLink) }),
    Type.Object({ location: Json, uploaded: Type.Integer(), skipped: Type.Integer() }),
  ],
  /** switch the environment (the provider's code) to this version */
  'release.release@1': [
    Type.Object({
      env: Type.String(),
      version: Type.String(),
      commit: Type.String(),
      location: Json,
      title: Type.String(),
    }),
    Type.Object({ revision: Type.String(), command: Type.String() }),
  ],
  'release.current@1': [
    Type.Object({ env: Type.String() }),
    Type.Object({ live: Nullable(LiveVersion) }),
  ],
  /** newest first */
  'release.history@1': [
    Type.Object({ env: Type.String(), limit: Type.Integer({ minimum: 1 }) }),
    Type.Object({ items: Type.Array(ReleaseRecord) }),
  ],
  /** revision null: what is live */
  'release.snapshot@1': [
    Type.Object({ env: Type.String(), revision: Nullable(Type.String()) }),
    Type.Object({ snapshot: Nullable(ConfigSnapshot) }),
  ],
  'release.rollback@1': [
    Type.Object({
      env: Type.String(),
      to_revision: Type.String(),
      title: Type.String(),
      reason: Type.String(),
    }),
    Type.Object({
      method: Type.Union([Type.Literal('rollback'), Type.Literal('republish')]),
      command: Type.String(),
    }),
  ],
  /**
   * records of a log that contain `query` as it is written, no pattern (optional, since 2.5.0), newest
   * first. An item is one whole record, the stack below it included. `source` is the name the log goes by
   * in the service; `from` and `to` are ISO times, null for no bound. `truncated`: there are more than
   * were given back. A log that could not be read is an error, never an empty list.
   */
  'logs.search@1': [
    Type.Object({
      source: Type.String({ minLength: 1, maxLength: 200 }),
      query: Type.String({ minLength: 1, maxLength: 200 }),
      from: Nullable(Type.String()),
      to: Nullable(Type.String()),
      limit: Type.Integer({ minimum: 1, maximum: 500 }),
    }),
    Type.Object({
      items: Type.Array(
        Type.Object({
          /** when it was written, ISO; null when the record does not say */
          at: Nullable(Type.String()),
          text: Type.String(),
        }),
      ),
      truncated: Type.Boolean(),
    }),
  ],
} as const satisfies Record<string, readonly [TSchema, TSchema]>;

export type Slot = keyof typeof SLOT_SCHEMAS;
export const SLOTS = Object.keys(SLOT_SCHEMAS) as Slot[];
export const isSlot = (s: unknown): s is Slot => typeof s === 'string' && s in SLOT_SCHEMAS;
export type SlotArgs<S extends Slot> = Static<(typeof SLOT_SCHEMAS)[S][0]>;
export type SlotResult<S extends Slot> = Static<(typeof SLOT_SCHEMAS)[S][1]>;

// ---------- connector types ----------

export const CONNECTOR_CATEGORIES = ['code_source', 'ticket_source', 'release'] as const;
export type ConnectorCategory = (typeof CONNECTOR_CATEGORIES)[number];

/** What a connector type must fill; the others are optional. */
export const REQUIRED_SLOTS: Record<ConnectorCategory, Slot[]> = {
  code_source: [
    'code.verify@1',
    'code.list_repos@1',
    'code.get_repo@1',
    'code.read_file@1',
    'code.list_branches@1',
    'code.branch_head@1',
    'code.git_auth@1',
    'code.open_mr@1',
    'code.get_mr@1',
    'code.merge@1',
    'code.is_ancestor@1',
  ],
  ticket_source: [
    'tickets.verify@1',
    'tickets.list_projects@1',
    'tickets.query_text@1',
    'tickets.pull@1',
  ],
  release: [
    'release.verify@1',
    'release.verify_personal@1',
    'release.publish@1',
    'release.release@1',
    'release.current@1',
  ],
};
/** Rollback is all of these or none. */
export const ROLLBACK_SLOTS: Slot[] = [
  'release.history@1',
  'release.snapshot@1',
  'release.rollback@1',
];

/** A JSON Schema (a TypeBox schema is one). */
const SchemaJson = Type.Unsafe<object>(Json);

/**
 * When the first-run wizard suggests a plugin (06 §12.6 第 3 条): why, one line people read on its card,
 * and what the team filled in that makes it fit; without `when` it is suggested to every team. Only
 * plugins with the 「官方认证」 mark are suggested. A connector type and a plugin manifest both carry it.
 */
export const PluginRecommend = Type.Object({
  reason: Type.String({ minLength: 1, maxLength: 120 }),
  when: Type.Optional(
    Type.Object({
      /** words looked for in the host names of the workspace's code sources, e.g. `gitlab` */
      code_hosts: Type.Optional(
        Type.Array(Type.String({ pattern: '^[a-z0-9][a-z0-9.-]{1,39}$' }), {
          minItems: 1,
          maxItems: 10,
        }),
      ),
    }),
  ),
});
export type PluginRecommend = Static<typeof PluginRecommend>;

/** One kind of connector a service implements; the schemas are JSON Schema the drawers render. */
export const ConnectorType = Type.Object({
  /** stable: connectors made of this type keep it */
  id: Type.String({ pattern: '^[a-z][a-z0-9-]{1,59}$' }),
  name: Type.String({ minLength: 1, maxLength: 60 }),
  category: Type.Union([
    Type.Literal('code_source'),
    Type.Literal('ticket_source'),
    Type.Literal('release'),
  ]),
  /** a square SVG mark */
  icon: Type.Optional(Type.String({ maxLength: 20_000 })),
  /** the non-secret settings, e.g. base URL */
  configSchema: SchemaJson,
  /** the shared credential */
  authSchema: SchemaJson,
  /** a person's own account on this system; absent: none */
  personalAuthSchema: Type.Optional(SchemaJson),
  /** release: where one repository lives on the platform */
  targetSchema: Type.Optional(SchemaJson),
  /** tickets: one trigger's condition */
  triggerSchema: Type.Optional(SchemaJson),
  /**
   * release with rollback: where a target's version lives, as templates over the target's fields
   * (`{app_id}`, `{cluster|default}` with a default); targets with the same scope roll back together
   */
  rollbackScope: Type.Optional(
    Type.Object({
      scope: Type.String(),
      keys: Type.Array(Type.String()),
      labels: Type.Optional(Type.Array(Type.String())),
    }),
  ),
  capabilities: Type.Optional(
    Type.Object({
      /** collected tickets need a person to close them on the source after review passes */
      requires_external_confirm: Type.Optional(Type.Boolean()),
    }),
  ),
  /** since 1.3.0 */
  recommend: Type.Optional(PluginRecommend),
});
export type ConnectorType = Static<typeof ConnectorType>;

/** `{field}` / `{field|default}` of a rollbackScope template, filled from a target. */
export function fillTemplate(template: string, target: Record<string, unknown>): string {
  return template.replace(/\{(\w+)(?:\|([^}]*))?\}/g, (_all, k: string, d?: string) => {
    const v = target[k];
    return v === undefined || v === null || v === '' ? (d ?? '') : String(v);
  });
}
