// The capability registry (docs/06 §12.1, §12.2): what installed plugins can do, described once as MCP
// tools and used alike by buttons in the interface, `plugin_step` nodes of a flow and craft slots.
import { Type, type Static } from 'typebox';
import { ActionGate } from './permissions.ts';

/**
 * The craft slots a plugin can fill (06 §7.1). try-build and build run repository code without any
 * credentials, publish / release / verify are the release connector's; the rollback is optional.
 */
export const CRAFT_PLUGIN_SLOTS = ['rollback'] as const;
export type CraftPluginSlot = (typeof CRAFT_PLUGIN_SLOTS)[number];
export const CraftSlotSchema = Type.Enum(CRAFT_PLUGIN_SLOTS);

const Uuid = Type.String({ format: 'uuid' });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

/** The description as MCP gives it in `tools/list`; field names are the standard's. */
export const McpTool = Type.Object({
  name: Type.String(),
  title: Type.Optional(Type.String()),
  description: Type.Optional(Type.String()),
  inputSchema: Type.Object({ type: Type.Literal('object') }, { additionalProperties: true }),
  annotations: Type.Object({ readOnlyHint: Type.Boolean() }),
});
export type McpTool = Static<typeof McpTool>;

/** A call's result as MCP gives it in `tools/call`. */
export const McpToolResult = Type.Object({
  content: Type.Array(
    Type.Object({ type: Type.Literal('text'), text: Type.String({ maxLength: 20_000 }) }),
    { maxItems: 20 },
  ),
  structuredContent: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  isError: Type.Optional(Type.Boolean()),
});
export type McpToolResult = Static<typeof McpToolResult>;

/** One call as a plugin is handed it (`onCall`). */
export interface PluginCall {
  /** the same for every attempt at this call: what a plugin deduplicates and resumes by */
  id: string;
  tool: string;
  arguments: Record<string, unknown>;
  /** assistant: the global assistant, at once (a reading tool let through) or after its confirm card */
  source: 'ui' | 'flow' | 'craft' | 'assistant';
  workspace_id: string;
  project_id: string;
  ticket: { id: string; no: string } | null;
  /** the person it is done for; null when nobody moved the flow (reading tools only) */
  actor: { user_id: string | null };
}

export const CapabilityRow = Type.Object({
  /** <plugin>.<name> */
  id: Type.String(),
  module_id: Type.String(),
  module_name: Type.String(),
  kind: Type.Union([Type.Literal('tool'), Type.Literal('command')]),
  tool: McpTool,
  /** craft slots it can fill */
  craft: Type.Array(CraftSlotSchema),
  /** the `ext:` key it is bound to */
  required_permission: Nullable(Type.String()),
  /** what the acting user may do with it now, in the project asked for */
  gate: ActionGate,
});
export type CapabilityRow = Static<typeof CapabilityRow>;

export const CapabilityList = Type.Object({
  items: Type.Array(CapabilityRow),
  next_cursor: Type.Null(),
  has_more: Type.Boolean(),
});
export type CapabilityList = Static<typeof CapabilityList>;

export const CapabilityQuery = Type.Object({ project_id: Type.Optional(Uuid) });
export type CapabilityQuery = Static<typeof CapabilityQuery>;

/** A call is about a ticket or about a project; what the plugin reaches ends at that project. */
export const CallCapabilityRequest = Type.Object({
  ticket_id: Type.Optional(Uuid),
  project_id: Type.Optional(Uuid),
  arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  /** the plugin's own interface calls: only then may a tool only for it run */
  from_app: Type.Optional(Type.Boolean()),
});
export type CallCapabilityRequest = Static<typeof CallCapabilityRequest>;

/**
 * Which capability a craft slot runs, at three levels (06 §7.1): the workspace, a project, a
 * repository in an environment; the closest one counts.
 */
export const CraftMapping = Type.Object({
  id: Uuid,
  slot: CraftSlotSchema,
  project_id: Nullable(Uuid),
  repo_id: Nullable(Uuid),
  env_id: Nullable(Uuid),
  module_id: Type.String(),
  tool: Type.String(),
});
export type CraftMapping = Static<typeof CraftMapping>;

export const CraftMappingList = Type.Object({
  items: Type.Array(CraftMapping),
  next_cursor: Type.Null(),
  has_more: Type.Boolean(),
});
export type CraftMappingList = Static<typeof CraftMappingList>;

/** repo_id and env_id come together, with the project; capability null takes the mapping away. */
export const SetCraftMappingRequest = Type.Object({
  project_id: Type.Optional(Uuid),
  repo_id: Type.Optional(Uuid),
  env_id: Type.Optional(Uuid),
  capability: Nullable(Type.Object({ module_id: Type.String(), tool: Type.String() })),
});
export type SetCraftMappingRequest = Static<typeof SetCraftMappingRequest>;

export const RunCraftRequest = Type.Object({
  ticket_id: Type.Optional(Uuid),
  project_id: Type.Optional(Uuid),
  repo_id: Type.Optional(Uuid),
  env_id: Type.Optional(Uuid),
  arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});
export type RunCraftRequest = Static<typeof RunCraftRequest>;

/** What a button asks for before it runs: one plain value. */
export const PluginActionField = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 64 }),
  title: Type.String({ minLength: 1, maxLength: 60 }),
  hint: Type.Optional(Type.String({ maxLength: 200 })),
  type: Type.Union([Type.Literal('string'), Type.Literal('number'), Type.Literal('boolean')]),
  required: Type.Boolean(),
  /** choices for a string */
  options: Type.Optional(Type.Union([Type.Array(Type.String(), { maxItems: 50 }), Type.Null()])),
});
export type PluginActionField = Static<typeof PluginActionField>;

/** A capability a workflow template can use as a step. */
export const WorkflowPluginStep = Type.Object({
  plugin_id: Type.String(),
  step_id: Type.String(),
  plugin_name: Type.String(),
  title: Type.String(),
  description: Type.String(),
  /** what it can be given in the step's settings */
  fields: Type.Array(PluginActionField),
});
export type WorkflowPluginStep = Static<typeof WorkflowPluginStep>;

export const pluginStepKey = (pluginId: unknown, stepId: unknown) =>
  `${String(pluginId ?? '')}.${String(stepId ?? '')}`;
