// What plugins bring to the global assistant (docs/06 §11.3, §12.3). Their tools are not in the prompt:
// the model first asks for the list (discover_tools), then for what a tool takes, then uses it (use_tool).
// The list is made new each time from the plugins switched on now and the person's own keys. A tool runs
// at once only when somebody who manages plugins let it through as a reading one; everything else a
// plugin does becomes a confirm card, as a plugin's word that a tool only reads cannot be checked.
import type { McpToolResult } from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import type { StoredPluginCall } from '../db/schema/assistant.ts';
import { callTarget, ticketName } from './assistant-action-service.ts';
import {
  givenOf,
  inRead,
  lookup,
  material,
  ticketsNamed,
  type LookupCtx,
} from './assistant-tools.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { tr } from './i18n.ts';
import {
  assistantCatalog,
  needPlugins,
  prepareAssistantCall,
  runCall,
  textOf,
} from './plugin-call-service.ts';

const LISTED = 50;
const ARGUMENT_CHARS = 4_000;
const RESULT_CHARS = 8_000;
/** a reading tool holds up the answer: it gets less time than a button */
const READ_MS = 20_000;

const DiscoverTools = Type.Object({
  text: Type.Optional(
    Type.String({ maxLength: 120, description: 'words in the name or description' }),
  ),
  tools: Type.Optional(
    Type.Array(Type.String({ maxLength: 130 }), {
      maxItems: 5,
      description: 'tool ids from the list: gives what each takes',
    }),
  ),
});

export const discoverTools = lookup<typeof DiscoverTools>({
  name: 'discover_tools',
  description:
    'Lists what the installed plugins can tell or do, which this person may use. Call it when the other tools cannot answer. Then call it with the tool ids to see what they take, and run one with use_tool.',
  parameters: DiscoverTools,
  label: () => tr('global_ai.step.discover'),
  run: (c, a) =>
    inRead(c, async (tx) => {
      const word = a.text?.trim().toLowerCase();
      const found = (await assistantCatalog(tx, c.sources, c.userId))
        .map((x) => ({
          id: x.id,
          plugin: x.m.manifestJson as { name: string },
          title: x.c.title ?? x.c.name,
          description: x.c.description ?? '',
          when: x.direct
            ? 'runs at once'
            : 'a confirm card for the person is prepared; the turn ends there',
          projects: x.projects.map((p) => p.name),
          takes: x.c.input_schema ?? { type: 'object' },
        }))
        .map(({ plugin, ...x }) => ({ ...x, plugin: plugin.name }));
      const picked = a.tools
        ? found.filter((x) => a.tools!.includes(x.id))
        : found.filter(
            (x) =>
              !word ||
              `${x.id} ${x.plugin} ${x.title} ${x.description}`.toLowerCase().includes(word),
          );
      return material({
        tools: picked
          .slice(0, LISTED)
          .map(({ takes, projects: where, ...x }) =>
            a.tools ? { ...x, projects: where, takes } : x,
          ),
        more: picked.length > LISTED,
      });
    }),
});

export const UseTool = Type.Object({
  tool: Type.String({ maxLength: 130, description: 'its id from discover_tools' }),
  ticket: Type.Optional(
    Type.String({ maxLength: 120, description: 'the ticket it is about, e.g. M-12' }),
  ),
  project: Type.Optional(
    Type.String({ maxLength: 120, description: 'project name, when it is about no ticket' }),
  ),
  arguments: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), { description: 'as discover_tools says it takes' }),
  ),
});
export const USE_TOOL = 'use_tool';
export const USE_TOOL_SAYS =
  'Runs a plugin tool about one ticket or one project, with what the person asked for. Some run at once; for the others it only prepares a card the person confirms on the page, so end your turn there.';

const titlesOf = (schema: unknown): Record<string, string> =>
  Object.fromEntries(
    Object.entries((schema as { properties?: Record<string, unknown> })?.properties ?? {}).flatMap(
      ([name, x]) => {
        const title = (x as { title?: unknown } | null)?.title;
        return typeof title === 'string' && title ? [[name, title.slice(0, 80)]] : [];
      },
    ),
  );

/** One tool as the model wants it run: to the letter what runs or stands on the card. */
export interface PluginUse {
  call: StoredPluginCall;
  direct: boolean;
  /** the ticket, else the project */
  label: string;
}

/** What use_tool comes down to, or why not. The person's keys are checked here and again when it runs. */
export async function planUse(
  c: LookupCtx,
  args: Record<string, unknown> | null,
): Promise<{ use: PluginUse } | { error: string; why: string }> {
  const given = givenOf(args);
  const no = (why: string, error = 'global_ai.bad_args') => ({ error, why: `error: ${why}` });
  if (!given || !Value.Check(UseTool, given)) return no('invalid arguments');
  const a = given as Static<typeof UseTool>;
  const text = JSON.stringify(a.arguments ?? {});
  if (text.length > ARGUMENT_CHARS) return no('arguments too long');
  return inRead(c, async (tx) => {
    const tool = (await assistantCatalog(tx, c.sources, c.userId)).find((x) => x.id === a.tool);
    if (!tool) return no('capability.not_found', 'capability.not_found');
    let at: { ticket: string | null; project: string; label: string };
    if (a.ticket) {
      const [t] = (await ticketsNamed(tx, [a.ticket])).found;
      if (!t) return no(`no such ticket: ${a.ticket}`, 'ticket.not_found');
      at = { ticket: t.id, project: t.projectId, label: `${ticketName(t)} ${t.title}` };
    } else {
      const named = a.project?.trim().toLowerCase();
      const found = named
        ? tool.projects.filter((p) => p.name.toLowerCase() === named)
        : tool.projects;
      if (found.length !== 1)
        return no(
          `name the ticket or one of these projects: ${tool.projects.map((p) => p.name).join(', ')}`,
          'capability.project_required',
        );
      at = { ticket: null, project: found[0]!.id, label: found[0]!.name };
    }
    if (!tool.projects.some((p) => p.id === at.project))
      return no('auth.forbidden', 'auth.forbidden');
    return {
      use: {
        direct: tool.direct,
        label: at.label,
        call: {
          module_id: tool.m.moduleId,
          module_name: (tool.m.manifestJson as { name: string }).name,
          tool: tool.c.name,
          title: tool.c.title ?? tool.c.name,
          read_only: tool.c.read_only === true,
          ticket_id: at.ticket,
          project_id: at.project,
          arguments: text,
          titles: titlesOf(tool.c.input_schema),
        },
      },
    };
  });
}

/** The progress line of a tool that runs at once. */
export const useLabel = (u: PluginUse) =>
  tr('global_ai.step.plugin', { name: u.call.module_name, title: u.call.title });

const resultOf = (r: McpToolResult) => {
  const structured = r.structuredContent ? JSON.stringify(r.structuredContent) : '';
  return {
    text: textOf(r).slice(0, RESULT_CHARS),
    ...(structured && structured.length <= RESULT_CHARS ? { structured: r.structuredContent } : {}),
  };
};

/** Runs a reading tool for the answer; what the plugin says is data to the model, errors included. */
export async function runUse(
  c: LookupCtx,
  u: PluginUse,
): Promise<{ text: string; error: string | null }> {
  try {
    const o = needPlugins(c.plugins);
    const job = await inWorkspace(c.db, c.userId, c.ws, async (tx, ctx) => {
      const now = (await assistantCatalog(tx, c.sources, c.userId)).find(
        (x) => x.m.moduleId === u.call.module_id && x.c.name === u.call.tool,
      );
      if (!now?.direct) throw new ApiFailure(403, 'capability.not_found');
      return prepareAssistantCall(
        tx,
        ctx,
        c.sources,
        o,
        c.userId,
        { moduleId: u.call.module_id, tool: u.call.tool },
        callTarget(u.call),
      );
    });
    const out = await runCall(
      c.db,
      c.sources,
      { ...o, stepTimeoutMs: Math.min(o.stepTimeoutMs, READ_MS) },
      job,
    );
    return out.error === null
      ? { text: material(resultOf(out.result!)), error: null }
      : { text: `error: capability.failed ${material(out.error)}`, error: 'capability.failed' };
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    return { text: `error: ${e.code}`, error: e.code };
  }
}

/** Whether the person has any plugin tool at all: without one the model is not told of them. */
export const anyPluginTool = (c: LookupCtx) =>
  c.plugins
    ? inRead(c, async (tx) => (await assistantCatalog(tx, c.sources, c.userId)).length > 0)
    : Promise.resolve(false);
