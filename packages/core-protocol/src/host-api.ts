// What plugins are told and what they may ask of the core (docs/06 §12.3): the events a plugin can
// subscribe to, the Host API scopes a workspace approves for it, and the contracts of /v1/host/*.
// A plugin reaches the core only through these; each call runs under the short-lived credential of one
// event delivery and inside the project that event is about.
import { Type, type Static } from 'typebox';
import type { McpToolResult, PluginCall } from './capabilities.ts';
import { Nullable } from './schema-kit.ts';
import type { PluginViewContent, PluginViewRequest } from './plugin-views.ts';
import type { McpUiResourceContent, PluginResourceRequest } from './plugin-apps.ts';

const Uuid = Type.String({ format: 'uuid' });

/** Events of the business chain a plugin can subscribe to (`capabilities` of kind `event`). */
export const HOST_EVENTS = ['ticket.code_approved', 'test.passed', 'ticket.reworked'] as const;
export type HostEventTopic = (typeof HOST_EVENTS)[number];

/** The Host API scopes, as the table of 06 §12.3 names them. */
export const HOST_SCOPES = [
  'tickets:read',
  'git:read_diff',
  'projects:read',
  'members:read',
  'tickets.postCard',
  'tickets.triggerRework',
  'tickets.setBadge',
  'notify.send',
  /** ask people in the bell to confirm one of its tools being run (06 §12.6 tile 3) */
  'tickets.requestConfirm',
  /** release targets, their history and what a rollback would change, read with the caller's account */
  'releases:read',
  /** roll an environment back, as the person who typed its code (06 §7.4 item 4) */
  'releases.rollback',
  'storage.put',
  'storage.get',
  'storage.query',
  /** what the AI steps of the project's tickets and the assistant counted (06 §12, Token cost) */
  'usage:read',
] as const;
export type HostScope = (typeof HOST_SCOPES)[number];
/** Open only in a call the person made by their own hand: never to a flow, an event or the AI (06 §7.4). */
export const PERSON_SCOPES: readonly HostScope[] = ['releases:read', 'releases.rollback'];
export const HostScopeSchema = Type.Enum(HOST_SCOPES);

/** One event as handed to a subscriber. A ticket spanning repositories names each of them. */
export interface HostEvent {
  /** the same for every attempt: what a subscriber deduplicates by */
  id: string;
  topic: HostEventTopic;
  occurred_at: string;
  workspace_id: string;
  project_id: string;
  ticket_id: string;
  ticket_no: string;
  round_no: number;
  repos: { repo: string; branch: string; commit_sha: string }[];
  /** who did it: a person, or a plugin through the Host API */
  actor: { user_id: string | null; module_id: string | null };
  /** ticket.reworked: why (rounds.cause of the round it started) */
  reason_code?: string;
}

/** How a plugin reaches the Host API while it handles one event or call. */
export interface HostAccess {
  /** e.g. http://127.0.0.1:4710/v1/host */
  url: string;
  /** Bearer credential; it ends with this delivery or call ('' when the call is about no project) */
  token: string;
  /**
   * The plugin's settings in force for this run: the workspace's, overridden by the project's, then
   * by the acting person's own; secrets opened (「插件设置」, 06 §12.2)
   */
  settings: Record<string, unknown>;
}

/** What a plugin module may export next to its manifest. */
export interface PluginEntry {
  manifest: unknown;
  onEvent?: (event: HostEvent, host: HostAccess) => unknown;
  /** runs one of its tools or commands; a flow step that was cut off is handed over again */
  onCall?: (call: PluginCall, host: HostAccess) => McpToolResult | Promise<McpToolResult>;
  /** what one of its views shows now, as a native card; null shows nothing */
  onView?: (
    view: PluginViewRequest,
    host: HostAccess,
  ) => PluginViewContent | null | Promise<PluginViewContent | null>;
  /** one of its interfaces (`views[].ui`), as an item of MCP `resources/read` contents */
  onResource?: (
    req: PluginResourceRequest,
    host: HostAccess,
  ) => McpUiResourceContent | Promise<McpUiResourceContent>;
}

// ---------- reading ----------

export const HostPageQuery = Type.Object({
  cursor: Type.Optional(Uuid),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
});
export type HostPageQuery = Static<typeof HostPageQuery>;

export interface HostList<T> {
  items: T[];
  next_cursor: string | null;
  has_more: boolean;
}

export interface HostTicket {
  id: string;
  no: string;
  title: string;
  status: string;
  priority: string;
  project_id: string;
  current_round: number;
  updated_at: string;
}
export interface HostTicketDetail extends HostTicket {
  body: string;
  assignee_ids: string[];
  rounds: {
    round_no: number;
    cause: string;
    status: string;
    repos: { repo: string; branch: string; commit_sha: string }[];
  }[];
}
/** The delivered change of the ticket's latest delivered round, against its base. */
export interface HostDiff {
  round_no: number;
  items: {
    repo: string;
    branch: string;
    base_sha: string;
    head_sha: string;
    /** the snapshot as the executor took it; null when there is none (any more) */
    diff: unknown;
  }[];
}
export interface HostProject {
  id: string;
  name: string;
}
/** no e-mail address: the person's own data stays in the core */
export interface HostMember {
  user_id: string;
  display_name: string;
}

// ---------- write intents ----------

/** the plugin's own handle of what it writes: writing it again changes the same one */
const Key = Type.String({ minLength: 1, maxLength: 120 });

export const PostCardRequest = Type.Object({
  key: Key,
  title: Type.String({ minLength: 1, maxLength: 120 }),
  body: Type.String({ maxLength: 4000 }),
  link: Type.Optional(Type.String({ pattern: '^https?://', maxLength: 500 })),
});
export type PostCardRequest = Static<typeof PostCardRequest>;

export const BADGE_TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const;
export type BadgeTone = (typeof BADGE_TONES)[number];
/** one badge per plugin and ticket; null takes it off */
export const SetBadgeRequest = Type.Object({
  badge: Type.Union([
    Type.Object({
      text: Type.String({ minLength: 1, maxLength: 20 }),
      tone: Type.Enum(BADGE_TONES),
    }),
    Type.Null(),
  ]),
});
export type SetBadgeRequest = Static<typeof SetBadgeRequest>;

/** contract_updated is reserved (06 §12.3, §14): named, not carried out yet */
export const REWORK_REASONS = [
  'code_rejected',
  'mr_rejected',
  'test_rejected',
  'contract_updated',
] as const;
export type ReworkReason = (typeof REWORK_REASONS)[number];
export const TriggerReworkRequest = Type.Object({
  reason_code: Type.Enum(REWORK_REASONS),
  note: Type.String({ minLength: 1, maxLength: 4000 }),
});
export type TriggerReworkRequest = Static<typeof TriggerReworkRequest>;

export const SendNotifyRequest = Type.Object({
  /** one of the manifest's `notify_kinds` */
  kind: Type.String({ minLength: 1, maxLength: 64 }),
  /** the same key is told to a person once */
  key: Key,
  ticket_id: Uuid,
  title: Type.String({ minLength: 1, maxLength: 120 }),
  body: Type.Optional(Type.String({ maxLength: 1000 })),
  /** people who can see the ticket; left out: who fixes it */
  user_ids: Type.Optional(Type.Array(Uuid, { minItems: 1, maxItems: 50 })),
});
export type SendNotifyRequest = Static<typeof SendNotifyRequest>;

// ---------- storage ----------

/** Documents the core keeps for a plugin (its cards and badges) have types of their own. */
export const CORE_ENTITY = 'core:';
export const CARD_ENTITY = 'core:card';
/** a confirmation card waiting in people's bells (RequestConfirmRequest) */
export const CONFIRM_ENTITY = 'core:confirm';
export const BADGE_ENTITY = 'core:badge';

/** one stored document, as JSON */
export const HOST_DATA_LIMIT = 64 * 1024;
const EntityType = Type.String({ minLength: 1, maxLength: 64, pattern: '^(?!core:)' });

export const StoragePutRequest = Type.Object({
  entity_type: EntityType,
  key: Key,
  ticket_id: Type.Optional(Uuid),
  data: Type.Unknown(),
});
export type StoragePutRequest = Static<typeof StoragePutRequest>;
export const StorageGetQuery = Type.Object({
  entity_type: EntityType,
  key: Key,
  ticket_id: Type.Optional(Uuid),
});
export type StorageGetQuery = Static<typeof StorageGetQuery>;

/** GET /v1/host/usage: since when, and the time zone the assistant's days are counted in */
export const HostUsageQuery = Type.Object({
  since: Type.String({ format: 'date-time' }),
  tz: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
});
export type HostUsageQuery = Static<typeof HostUsageQuery>;
/** One AI step of a ticket of the credential's project: its model and what it counted. */
export interface HostUsageRun {
  ticket_id: string;
  ticket_no: string;
  title: string;
  round_no: number;
  model: string;
  input: number;
  output: number;
  cache_read: number;
  at: string;
}
/** The assistant's answers of the workspace on one day with one model, summed. */
export interface HostUsageDay {
  day: string;
  model: string;
  input: number;
  output: number;
  cache_read: number;
}
export interface HostUsage {
  runs: HostUsageRun[];
  assistant: HostUsageDay[];
}

// ---------- what people see of it ----------

/** A card a plugin put into the ticket's conversation. Plain text. */
export const PluginCard = Type.Object({
  id: Type.String(),
  module_id: Type.String(),
  module_name: Type.String(),
  title: Type.String(),
  body: Type.String(),
  link: Nullable(Type.String()),
  created_at: Type.String(),
  updated_at: Type.String(),
});
export type PluginCard = Static<typeof PluginCard>;
export const PluginBadge = Type.Object({
  module_id: Type.String(),
  module_name: Type.String(),
  text: Type.String(),
  tone: Type.Enum(BADGE_TONES),
});
export type PluginBadge = Static<typeof PluginBadge>;
