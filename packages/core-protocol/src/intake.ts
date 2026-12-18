// Intake: ticket-source connectors, triggers, collection runs, unmatched items and finding people
// (docs/06 §4). A ticket-source plugin only reads its platform and normalises what it finds; dedup,
// project matching, people and ticket creation are the core's, the same for every platform.
import { Type, type Static, type TSchema } from 'typebox';
import type {
  CommentErrorCode,
  IntakeCondition,
  IntakeItem,
  RemoteProject,
  SourceState,
} from '@cloudcraft/slot-contract';
export type {
  ExternalPerson,
  IntakeCondition,
  IntakeItem,
  IntakeSnapshot,
  RemoteProject,
  SourceState,
  TriggerWidget,
} from '@cloudcraft/slot-contract';
export { TRIGGER_WIDGET } from '@cloudcraft/slot-contract';
import type { ConnectorManifest, VerifyResult } from './connectors.ts';

/** Why posting a comment on a source report failed (06 §16.18.8). */
export class CommentFailed extends Error {
  readonly code: CommentErrorCode;
  constructor(code: CommentErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * A ticket-source plugin (06 §4.1). The core calls it from cc-sys with the shared read-only
 * credential; one call covers every project's condition on this connector (merged pull).
 */
export interface TicketSourceConnector {
  manifest: ConnectorManifest & {
    /** JSON Schema of one trigger's condition, rendered in the connector drawer */
    triggerSchema: TSchema;
  };
  verify(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
  ): Promise<VerifyResult>;
  listRemoteProjects(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
  ): Promise<RemoteProject[]>;
  /** the platform's own query for a condition, shown read-only (e.g. generated JQL) */
  queryText(condition: Record<string, unknown>): string | Promise<string>;
  /**
   * Reports in the target state of any condition. With `since`: those that entered after it,
   * including ones that left again (still_in_target false); without: what is there now (preview).
   */
  collect(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    q: { conditions: IntakeCondition[]; since: string | null; limit: number },
  ): Promise<{ items: IntakeItem[]; total: number }>;
  /**
   * Where reports the core still works on stand now (M2k-1): withdrawn (gone, or the platform's own
   * 撤回) or closed on the platform. Asked once per collection for open tickets only; a report left
   * out of the answer is taken as open. Without it the core never warns about a recall.
   */
  states?(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    externalIds: string[],
  ): Promise<SourceState[]>;
  /**
   * Posts one plain-text comment on a source report (optional, 06 §16.18.8). Without it, info
   * requests for tickets from this connector are marked `unsupported`.
   */
  comment?(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    req: { external_id: string; body: string; idempotency_key: string },
  ): Promise<{ comment_id: string; url?: string }>;
}

// ---------- API ----------

const Json = Type.Record(Type.String(), Type.Unknown());
const Priority = Type.Union([
  Type.Literal('P0'),
  Type.Literal('P1'),
  Type.Literal('P2'),
  Type.Literal('P3'),
]);

/** Raw platform value → the core's (06 §4.3); `default` when nothing matches. */
export const PriorityMapping = Type.Object({
  default: Priority,
  values: Type.Record(Type.String(), Priority),
});
export type PriorityMapping = Static<typeof PriorityMapping>;

/** Raw environment name → environments.env_code; `default` is the 默认复现环境. */
export const EnvFieldMapping = Type.Object({
  default: Type.Union([Type.String(), Type.Null()]),
  values: Type.Record(Type.String(), Type.String()),
});
export type EnvFieldMapping = Static<typeof EnvFieldMapping>;

export const DEFAULT_PRIORITY_MAPPING: PriorityMapping = { default: 'P2', values: {} };
export const DEFAULT_ENV_MAPPING: EnvFieldMapping = { default: null, values: {} };
/** 06 §4.1 recommended defaults: poll every 2 minutes, retry 3 times, stale after 15 minutes */
export const TRIGGER_DEFAULTS = { poll_interval_sec: 120, retry_count: 3, stale_after_sec: 900 };

/** One project's trigger on one ticket-source connector (06 §2 triggers). */
export const SaveTriggerRequest = Type.Object(
  {
    project_id: Type.String({ format: 'uuid' }),
    mode: Type.Optional(Type.Union([Type.Literal('poll'), Type.Literal('webhook')])),
    poll_interval_sec: Type.Optional(Type.Integer({ minimum: 30, maximum: 3600 })),
    retry_count: Type.Optional(Type.Integer({ minimum: 0, maximum: 10 })),
    stale_after_sec: Type.Optional(Type.Integer({ minimum: 60, maximum: 86400 })),
    condition: Json,
    priority_mapping: Type.Optional(PriorityMapping),
    env_field_mapping: Type.Optional(EnvFieldMapping),
    rev: Type.Optional(Type.Integer()),
  },
  { additionalProperties: false },
);
export type SaveTriggerRequest = Static<typeof SaveTriggerRequest>;

export interface TriggerRow {
  id: string;
  project_id: string;
  connector_id: string;
  mode: 'poll' | 'webhook';
  poll_interval_sec: number;
  retry_count: number;
  stale_after_sec: number;
  condition: Record<string, unknown>;
  /** the platform's query for this condition (read-only) */
  query_text: string;
  priority_mapping: PriorityMapping;
  env_field_mapping: EnvFieldMapping;
  /** reports that entered the target state before this are never collected */
  collect_since: string;
  rev: number;
}

/** 试采预览 (06 §10.3): runs the query, creates nothing. */
export const PreviewTriggerRequest = Type.Object({ condition: Json });
export interface TriggerPreview {
  total: number;
  query_text: string;
  items: {
    key: string;
    title: string;
    url: string | null;
    fixers: string[];
    testers: string[];
  }[];
}

/** What happened to one collected report (01 §10.6 最近收单). */
export const INTAKE_RESULTS = [
  'created',
  'waiting_onboard',
  'duplicate',
  'reentered',
  'updated',
  'unmatched',
] as const;
export type IntakeResult = (typeof INTAKE_RESULTS)[number];

export interface CollectRunItem {
  external_id: string;
  key: string;
  title: string;
  project_id: string | null;
  result: IntakeResult;
  ticket_id: string | null;
  /** created / reentered without every fixer found: identity_issues were written */
  missing_people: boolean;
}

/** One connector's collection state (01 §10.6 source cards; the phone's 设置「收单」 and 「Bot 在等单」). */
export const CollectStatus = Type.Object({
  connector_id: Type.String(),
  name: Type.String(),
  plugin_id: Type.String(),
  config: Type.Record(Type.String(), Type.Unknown()),
  poll_interval_sec: Type.Integer(),
  last_run: Type.Union([
    Type.Object({
      started_at: Type.String(),
      finished_at: Type.Union([Type.String(), Type.Null()]),
      ok: Type.Boolean(),
      attempts: Type.Integer(),
      error: Type.Union([Type.String(), Type.Null()]),
      fetched: Type.Integer(),
      created: Type.Integer(),
    }),
    Type.Null(),
  ]),
  last_ok_at: Type.Union([Type.String(), Type.Null()]),
  next_run_at: Type.Union([Type.String(), Type.Null()]),
  /** last success older than the stale threshold, or never succeeded since the first run */
  stale: Type.Boolean(),
  /** the last error was 401 / 403: the credential needs updating */
  auth_failed: Type.Boolean(),
});
export type CollectStatus = Static<typeof CollectStatus>;
export const CollectStatusList = Type.Object({ items: Type.Array(CollectStatus) });
export type CollectStatusList = Static<typeof CollectStatusList>;

export interface RecentIntake extends CollectRunItem {
  at: string;
  connector_id: string;
}

export const UNMATCHED_STATUSES = [
  'unassigned',
  'multi_matched',
  'skipped_transient',
  'resolved',
  'archived',
] as const;
export type UnmatchedStatus = (typeof UNMATCHED_STATUSES)[number];

export interface UnmatchedItemRow {
  id: string;
  connector_id: string;
  external_id: string;
  key: string;
  title: string;
  url: string | null;
  status: UnmatchedStatus;
  candidate_project_ids: string[];
  ticket_id: string | null;
  created_at: string;
  rev: number;
}

/** 去指定项目: create the ticket in this project; or archive. */
export const ResolveUnmatchedRequest = Type.Union([
  Type.Object({ action: Type.Literal('assign'), project_id: Type.String({ format: 'uuid' }) }),
  Type.Object({ action: Type.Literal('archive') }),
]);
export type ResolveUnmatchedRequest = Static<typeof ResolveUnmatchedRequest>;

// ---------- people (06 §4.4) ----------

export interface IdentityRow {
  id: string;
  user_id: string;
  connector_id: string;
  external_id: string;
  external_display: string;
}

export const BindIdentityRequest = Type.Object({
  user_id: Type.String({ format: 'uuid' }),
  connector_id: Type.String({ format: 'uuid' }),
  external_id: Type.String({ minLength: 1, maxLength: 200 }),
  external_display: Type.String({ maxLength: 120 }),
});
export type BindIdentityRequest = Static<typeof BindIdentityRequest>;

export const IDENTITY_ISSUE_STATUSES = ['open', 'resolved', 'cancelled'] as const;

const IssueUuid = Type.String({ format: 'uuid' });
const NullableStr = Type.Union([Type.String(), Type.Null()]);
/** A ticket whose assignee could not be matched to one member (06 §4.4 「同名待确认」). */
export const IdentityIssueRow = Type.Object({
  id: IssueUuid,
  project_id: IssueUuid,
  ticket_id: IssueUuid,
  ticket_no: Type.String(),
  ticket_title: Type.String(),
  connector_id: IssueUuid,
  /** null: the report had no assignee at all */
  external_id: NullableStr,
  external_display: NullableStr,
  status: Type.Union([Type.Literal('open'), Type.Literal('resolved'), Type.Literal('cancelled')]),
  resolution: Type.Union([
    Type.Literal('identity'),
    Type.Literal('temp_override'),
    Type.Literal('triage'),
    Type.Literal('cancelled'),
    Type.Null(),
  ]),
  created_at: Type.String(),
  rev: Type.Integer(),
});
export type IdentityIssueRow = Static<typeof IdentityIssueRow>;
export const IdentityIssueList = Type.Object({
  items: Type.Array(IdentityIssueRow),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
});
export type IdentityIssueList = Static<typeof IdentityIssueList>;

/**
 * The three ways out (06 §4.4): ① bind the external person to a member for good, ② this ticket only
 * (temp_override, identities untouched), ③ give the ticket back (core:tickets:cancel).
 */
export const ResolveIdentityIssueRequest = Type.Union([
  Type.Object({ action: Type.Literal('bind'), user_id: Type.String({ format: 'uuid' }) }),
  Type.Object({ action: Type.Literal('temp_override'), user_id: Type.String({ format: 'uuid' }) }),
  Type.Object({ action: Type.Literal('cancel') }),
]);
export type ResolveIdentityIssueRequest = Static<typeof ResolveIdentityIssueRequest>;
