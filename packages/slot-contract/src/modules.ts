// A plugin at its service (06 §12.5, §12.7 第 1～3 条, M2w-4): one MCP endpoint is one plugin — 紧急回滚,
// Token 费用, a connector type's — whoever runs it.
// - Its manifest (the core's plugin manifest format, 06 §12.2) is `resources/read` of MANIFEST_URI;
//   the core checks it when the plugin is registered or taken from a market.
// - Each capability of the manifest is a tool with `_meta["cloudcraft/capability"]` naming it. A call carries the call itself in
//   `_meta["cloudcraft/call"]` (PluginCall, its `arguments` also as the tool's arguments) and where to
//   call the Host API back in `_meta["cloudcraft/host"]` (HostAccess, with the plugin's settings).
// - Views the core draws as native cards are answered by the plugin's one view tool
//   (`_meta["cloudcraft/view"]: true`), handed the view in `_meta["cloudcraft/view"]`
//   (PluginViewRequest); `structuredContent.card` is the card, null to show nothing.
// - A view's own interface is the manifest's `ui://` resource, read with `resources/read`.
// - Events a manifest subscribes to (capabilities of kind `event`) go to the plugin's one event tool
//   (`_meta["cloudcraft/event"]: true`), one call per delivery, handed the event in
//   `_meta["cloudcraft/event"]` (HostEvent). A call that fails or is late is made again later with the
//   same event id, a limited number of times; the ticket never waits for it.
// The core keeps every workspace's settings, permissions, records and credentials, as for any plugin;
// the service keeps nothing.

/** The plugin's manifest at its endpoint: `resources/read`, JSON. */
export const MANIFEST_URI = 'cloudcraft://manifest';
/** On a plugin's tool: which capability of its manifest it runs. */
export const CAPABILITY_META = 'cloudcraft/capability';
/** In a `tools/call` of a capability: the call (PluginCall). */
export const CALL_META = 'cloudcraft/call';
/** On a plugin's view tool: true; in a `tools/call` of it: the view asked for (PluginViewRequest). */
export const VIEW_META = 'cloudcraft/view';
/** On a plugin's event tool: true; in a `tools/call` of it: the event delivered (HostEvent). */
export const EVENT_META = 'cloudcraft/event';

/** Events of the business chain a plugin can subscribe to (`capabilities` of kind `event`). */
export const HOST_EVENTS = ['ticket.code_approved', 'test.passed', 'ticket.reworked'] as const;
/**
 * Told to a plugin about its own `needs` (docs/10 §7.4, §7.5), without subscribing: data it reads was
 * changed (`on_change`), or what it asked for and somebody had to confirm first has ended. A plugin with
 * either has an event tool.
 */
export const NEED_EVENTS = ['need.changed', 'need.settled'] as const;
export type HostEventTopic = (typeof HOST_EVENTS)[number] | (typeof NEED_EVENTS)[number];

/** One event as handed to a subscriber. A ticket spanning repositories names each of them. */
export interface HostEvent {
  /** the same for every attempt: what a subscriber deduplicates by */
  id: string;
  topic: HostEventTopic;
  occurred_at: string;
  workspace_id: string;
  project_id: string;
  /** need.settled about no ticket: '' in both */
  ticket_id: string;
  ticket_no: string;
  round_no: number;
  repos: { repo: string; branch: string; commit_sha: string }[];
  /** who did it: a person, or a plugin through the Host API */
  actor: { user_id: string | null; module_id: string | null };
  /** ticket.reworked: why (rounds.cause of the round it started) */
  reason_code?: string;
  /** need.*: which of the plugin's own needs. What the data is now is read, not told: it may be newer */
  need?: string;
  /** need.settled: the request it was, and what became of it */
  request?: { id: string; state: 'done' | 'declined' | 'failed' | 'unsure'; reason: string | null };
}

/** Whether a need can be met now for whoever is acting (`GET /v1/host/needs/:key`). */
export interface NeedState {
  can: boolean;
  /** why not, in words for the person */
  reason: string | null;
}
/** What became of asking for a need (`POST /v1/host/needs/:key/run`). */
export interface NeedAnswer {
  /**
   * waiting: the person has to confirm it first, `need.settled` tells the end; unsure: handed over and
   * nothing says whether it was done, somebody has to look
   */
  state: 'done' | 'waiting' | 'declined' | 'failed' | 'unsure';
  /** why it was not done, in words for the person */
  reason: string | null;
  /** what the one who did it answered */
  result: { text: string; data: Record<string, unknown> | null } | null;
}
/** Data read for a need of kind `data` (`GET /v1/host/needs/:key/data`). */
export interface NeedData {
  /** null: nothing is there */
  value: string | number | boolean | null;
  updated_at: string | null;
  /** false: whoever keeps it up to date was turned off, the value stays as it was */
  live: boolean;
}

/** Where a plugin calls the Host API back (06 §12.3), and its settings in force for this run. */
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

/** One call as a plugin is handed it (`onCall`). */
export interface PluginCall {
  /** the same for every attempt at this call: what a plugin deduplicates and resumes by */
  id: string;
  tool: string;
  arguments: Record<string, unknown>;
  /**
   * assistant: the global assistant, at once (a reading tool let through) or after its confirm card;
   * plugin: another plugin asked the core for something this one was chosen to do
   */
  source: 'ui' | 'flow' | 'craft' | 'assistant' | 'plugin';
  workspace_id: string;
  project_id: string;
  ticket: { id: string; no: string } | null;
  /** the person it is done for; null when nobody moved the flow (reading tools only) */
  actor: { user_id: string | null };
}

/** What a plugin's `onView` (a service's view tool) is handed. */
export interface PluginViewRequest {
  view_id: string;
  /** the slot the view sits in (06 §12.2) */
  slot: string;
  workspace_id: string;
  /** the ticket's project inside a ticket; else null */
  project_id: string | null;
  /**
   * the projects the Host API credential reaches while drawing: the ticket's inside a ticket; in the
   * top bar every project the viewer sees and holds the view's key in (it reads them together, only
   * through the reading calls); else none, and no credential
   */
  project_ids: string[];
  ticket: { id: string; no: string } | null;
  /** who is looking */
  actor: { user_id: string };
}
