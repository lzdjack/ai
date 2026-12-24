// Intake: ticket-source connectors, triggers, collection runs, unmatched items and finding people
// (docs/06 §4). A ticket-source plugin only reads its platform and normalises what it finds; dedup,
// project matching, people and ticket creation are the core's, the same for every platform.
import { Type, type Static, type TSchema } from 'typebox';
import { SourceFieldDef, SourceFieldOption, SourceFieldValue } from '@cloudcraft/slot-contract';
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
export {
  SourceFieldDef,
  SourceFieldOption,
  SourceFieldValue,
  TRIGGER_WIDGET,
} from '@cloudcraft/slot-contract';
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
    q: { conditions: IntakeCondition[]; since: string | null; limit: number; fields?: string[] },
  ): Promise<{ items: IntakeItem[]; total: number; missing_fields?: string[] }>;
  /** The fields customers added on the platform (optional, 06 §4.8). Without it none can be picked. */
  fields?(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
  ): Promise<SourceFieldDef[]>;
  /**
   * Where reports the core still works on stand now (M2k-1): withdrawn (gone, or the platform's own
   * 撤回) or closed on the platform. Asked once per collection for open tickets only; a report left
   * out of the answer is taken as open. Without it the core never warns about a recall.
   */
  states?(
    config: Record<string, unknown>,
    credential: Record<string, unknown>,
    externalIds: string[],
    fields?: string[],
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

// ---------- custom fields (06 §4.8) ----------

export const SOURCE_FIELD_LIMITS = {
  /** fields picked on one connector */
  fields: 20,
  /** the latest reports a preview looks at to tell which rule takes them */
  preview: 50,
  /** options kept of one field */
  options: 200,
  /** values kept of one field of a report, and the length of each */
  values: 20,
  text: 500,
} as const;

/** A field picked on a connector; missing: the platform no longer has it. */
export const TicketField = Type.Object({
  ...SourceFieldDef.properties,
  missing: Type.Boolean(),
});
export type TicketField = Static<typeof TicketField>;

/** Reports no rule's field conditions hold for: wait for a person (需处理), or are not collected. */
export const FIELD_UNMATCHED = ['queue', 'skip'] as const;
export type FieldUnmatched = (typeof FIELD_UNMATCHED)[number];

/** GET …/connectors/:id/source-fields: asked of the platform now. */
export const SourceFieldList = Type.Object({
  items: Type.Array(SourceFieldDef),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
});
export type SourceFieldList = Static<typeof SourceFieldList>;

/** PUT …/connectors/:id/ticket-fields: the fields picked, in the order they are shown. */
export const SaveTicketFieldsRequest = Type.Object(
  {
    keys: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
      maxItems: 500,
      uniqueItems: true,
    }),
    field_unmatched: Type.Enum(FIELD_UNMATCHED),
  },
  { additionalProperties: false },
);
export type SaveTicketFieldsRequest = Static<typeof SaveTicketFieldsRequest>;

/** event_id: the change just made, for the undo; null when nothing changed. */
export const SaveTicketFieldsResponse = Type.Object({
  ticket_fields: Type.Array(TicketField),
  field_unmatched: Type.Enum(FIELD_UNMATCHED),
  event_id: Type.Union([Type.String(), Type.Null()]),
});
export type SaveTicketFieldsResponse = Static<typeof SaveTicketFieldsResponse>;

/** 「字段 · 是其中之一 · 选项」; the value with an empty id is 「没填」. */
export const FieldCondition = Type.Object(
  {
    key: Type.String({ minLength: 1, maxLength: 200 }),
    values: Type.Array(
      Type.Object({
        id: Type.String({ maxLength: SOURCE_FIELD_LIMITS.text }),
        text: Type.String({ maxLength: SOURCE_FIELD_LIMITS.text }),
      }),
      { minItems: 1, maxItems: SOURCE_FIELD_LIMITS.options + 1 },
    ),
  },
  { additionalProperties: false },
);
export type FieldCondition = Static<typeof FieldCondition>;
const FieldConditions = Type.Array(FieldCondition, { maxItems: SOURCE_FIELD_LIMITS.fields });

/** A value of a report that no rule takes; id and text empty: 「没填」. */
export interface UncoveredValue {
  key: string;
  /** the field's name */
  name: string;
  id: string;
  text: string;
}

/** What a ticket has in the fields picked on its connector, and when that last changed. */
export const TicketSourceFields = Type.Object({
  items: Type.Array(SourceFieldValue),
  updated_at: Type.String(),
});
export type TicketSourceFields = Static<typeof TicketSourceFields>;

/** A value to filter by and how many tickets have it. */
export const TicketFieldFilterOption = Type.Object({
  ...SourceFieldOption.properties,
  count: Type.Integer(),
});
export type TicketFieldFilterOption = Static<typeof TicketFieldFilterOption>;

/** GET …/tickets/field-filters: the fields with fixed options and how many tickets each value has. */
export const TicketFieldFilters = Type.Object({
  items: Type.Array(
    Type.Object({
      connector_id: Type.String(),
      connector_name: Type.String(),
      key: Type.String(),
      name: Type.String(),
      /** the option with an empty id is 「没填」 */
      options: Type.Array(TicketFieldFilterOption),
    }),
  ),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
});
export type TicketFieldFilters = Static<typeof TicketFieldFilters>;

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
    /** all of them have to hold; left out: what the rule had stays */
    field_conditions: Type.Optional(FieldConditions),
    rev: Type.Optional(Type.Integer()),
  },
  { additionalProperties: false },
);
export type SaveTriggerRequest = Static<typeof SaveTriggerRequest>;

export const TriggerRow = Type.Object({
  id: Type.String(),
  project_id: Type.String(),
  connector_id: Type.String(),
  mode: Type.Enum(['poll', 'webhook']),
  poll_interval_sec: Type.Number(),
  retry_count: Type.Number(),
  stale_after_sec: Type.Number(),
  condition: Type.Record(Type.String(), Type.Unknown()),
  /** the platform's query for this condition (read-only) */
  query_text: Type.String(),
  priority_mapping: PriorityMapping,
  env_field_mapping: EnvFieldMapping,
  field_conditions: Type.Array(FieldCondition),
  /** reports that entered the target state before this are never collected */
  collect_since: Type.String(),
  rev: Type.Number(),
});
export type TriggerRow = Static<typeof TriggerRow>;
export const TriggerList = Type.Object({
  items: Type.Array(TriggerRow),
  next_cursor: Type.Null(),
  has_more: Type.Boolean(),
});

/** 试采预览 (06 §10.3): runs the query, creates nothing. */
export const PreviewTriggerRequest = Type.Object({
  condition: Json,
  /** the rule being edited: its saved version does not count next to this one */
  project_id: Type.Optional(Type.String({ format: 'uuid' })),
  field_conditions: Type.Optional(FieldConditions),
});
export type PreviewTriggerRequest = Static<typeof PreviewTriggerRequest>;
export interface TriggerPreview {
  total: number;
  query_text: string;
  items: {
    key: string;
    title: string;
    url: string | null;
    fixers: string[];
    testers: string[];
    fields: SourceFieldValue[];
  }[];
  /** what no rule takes among the latest reports this condition finds */
  unmatched: (UncoveredValue & { count: number })[];
}

/** What happened to one collected report (01 §10.6 最近收单). */
export const INTAKE_RESULTS = [
  'created',
  'waiting_onboard',
  'duplicate',
  'reentered',
  'updated',
  'unmatched',
  /** no rule's field conditions hold, and the connector leaves those out */
  'no_rule',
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
  /** no rule's field conditions hold (06 §4.8) */
  'field_unmatched',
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
  /** field_unmatched: the values no rule takes */
  uncovered: UncoveredValue[];
  ticket_id: string | null;
  created_at: string;
  rev: number;
}

/** 去指定项目: create the ticket in this project; or archive. */
export const ResolveUnmatchedRequest = Type.Union([
  Type.Object({
    action: Type.Literal('assign'),
    project_id: Type.String({ format: 'uuid' }),
    /** 「以后都收进这个项目」: this value joins the project's condition on the field */
    remember: Type.Optional(Type.Object({ key: Type.String(), id: Type.String() })),
  }),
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
