// What plugins bring to the global assistant (docs/06 §11.3, §12.3, §12.6 item 5). Each plugin tool the
// person may use is a tool of the model's own, about one ticket or one project. While a workspace has
// few of them (up to `limits.tool_search_after` of the AI settings, 40 unless changed) they are all
// offered at once; past that the model starts with search_tools alone, and what it finds loads the
// tools of those plugins for the rest of the answer. What there is comes new each time from the plugins
// switched on now and the person's own keys. A tool runs at once only when somebody who manages plugins
// let it through as a reading one; everything else a plugin does becomes a confirm card, as a plugin's
// word that a tool only reads cannot be checked.
import crypto from 'node:crypto';
import type { McpToolResult } from '@cloudcraft/core-protocol';
import type { ToolSpec } from '@cloudcraft/llm-gateway';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import type { StoredPluginCall } from '../db/schema/assistant.ts';
import { callTarget, ticketName } from './assistant-action-service.ts';
import { givenOf, inRead, material, ticketsNamed, type LookupCtx } from './assistant-tools.ts';
import { toolSearchAfter } from './ai-settings-service.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { tr } from './i18n.ts';
import {
  assistantCatalog,
  needPlugins,
  prepareAssistantCall,
  runCall,
  textOf,
  type AssistantTool,
} from './plugin-call-service.ts';

/** tools one search names; the plugins they belong to are loaded */
const FOUND = 10;
const SAYS_CHARS = 600;
const ARGUMENT_CHARS = 4_000;
const RESULT_CHARS = 8_000;
/** a reading tool holds up the answer: it gets less time than a button */
const READ_MS = 20_000;

export const SEARCH_TOOLS = 'search_tools';
const SearchTools = Type.Object({
  text: Type.String({
    minLength: 1,
    maxLength: 120,
    description: 'what the person wants done or known, in a few words',
  }),
});
export const SEARCH_TOOLS_SPEC: ToolSpec = {
  name: SEARCH_TOOLS,
  description:
    'Finds tools of the installed plugins this person may use, by words in their name or description. Call it when the other tools cannot answer. The tools found, and the other tools of their plugins, can be called from the next step on.',
  parameters: JSON.parse(JSON.stringify(SearchTools)) as Record<string, unknown>,
};

/** what every plugin tool takes besides its own arguments */
const PluginArgs = Type.Object({
  ticket: Type.Optional(
    Type.String({ maxLength: 120, description: 'the ticket it is about, e.g. M-12' }),
  ),
  project: Type.Optional(
    Type.String({ maxLength: 120, description: 'project name, when it is about no ticket' }),
  ),
  arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

/** A tool name every model API takes, the same for the same tool each time. */
export function toolName(id: string): string {
  const plain = id.replace('.', '__');
  if (/^[A-Za-z0-9_-]{1,64}$/.test(plain)) return plain;
  const hash = crypto.createHash('sha256').update(id).digest('hex').slice(0, 8);
  return `${plain.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 55)}_${hash}`;
}

const objectSchema = (s: unknown): Record<string, unknown> =>
  s && typeof s === 'object' && (s as { type?: unknown }).type === 'object'
    ? (JSON.parse(JSON.stringify(s)) as Record<string, unknown>)
    : { type: 'object' };

const pluginOf = (x: AssistantTool) => (x.m.manifestJson as { name: string }).name;

/** One plugin tool as the model is given it. */
function specOf(x: AssistantTool): ToolSpec {
  const what = x.c.description ? `: ${x.c.description}` : '';
  const how = x.direct
    ? 'Runs at once.'
    : 'Only prepares a card the person confirms on the page; end your turn there.';
  const where = `Projects: ${x.projects.map((p) => p.name).join(', ')}.`;
  const args = JSON.parse(JSON.stringify(PluginArgs)) as {
    properties: Record<string, unknown>;
  };
  args.properties.arguments = {
    ...objectSchema(x.c.input_schema),
    description: 'what the tool itself takes',
  };
  return {
    name: toolName(x.id),
    description:
      `${pluginOf(x)} · ${x.c.title ?? x.c.name}${what}`.slice(0, SAYS_CHARS) + ` ${how} ${where}`,
    parameters: args,
  };
}

/**
 * The plugin tools of one answer. All of them are offered while they are few; past the workspace's
 * threshold only search_tools is, and each search adds the tools of the plugins it found.
 */
export interface PluginTools {
  /** by the name the model calls them by: every tool the person may use, offered or not */
  byName: Map<string, AssistantTool>;
  searching: boolean;
  /** plugins whose tools are offered while searching */
  loaded: Set<string>;
}

export async function pluginTools(c: LookupCtx): Promise<PluginTools | null> {
  if (!c.plugins) return null;
  const { all, after } = await inRead(c, async (tx) => ({
    all: await assistantCatalog(tx, c.sources, c.userId),
    after: await toolSearchAfter(tx),
  }));
  if (!all.length) return null;
  return {
    byName: new Map(all.map((x) => [toolName(x.id), x])),
    searching: all.length > after,
    loaded: new Set(),
  };
}

/** What the model is offered now. */
export function offeredSpecs(p: PluginTools): ToolSpec[] {
  const tools = [...p.byName.values()].filter((x) => !p.searching || p.loaded.has(x.m.moduleId));
  return [...(p.searching ? [SEARCH_TOOLS_SPEC] : []), ...tools.map(specOf)];
}

export const searchLabel = () => tr('global_ai.step.discover');

/** Finds tools by their words, the best first, and loads the plugins they belong to. */
export function searchTools(
  p: PluginTools,
  args: Record<string, unknown> | null,
): { text: string; error: string | null } {
  const given = givenOf(args);
  if (!given || !Value.Check(SearchTools, given))
    return { text: 'error: invalid arguments', error: 'global_ai.bad_args' };
  const words = (given as Static<typeof SearchTools>).text
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const found = [...p.byName.entries()]
    .map(([name, x]) => {
      const text =
        `${x.id} ${pluginOf(x)} ${x.c.title ?? ''} ${x.c.description ?? ''}`.toLowerCase();
      return { name, x, score: words.filter((w) => text.includes(w)).length };
    })
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, FOUND);
  for (const f of found) p.loaded.add(f.x.m.moduleId);
  return {
    text: material({
      tools: found.map(({ name, x }) => ({
        name,
        plugin: pluginOf(x),
        title: x.c.title ?? x.c.name,
        description: (x.c.description ?? '').slice(0, SAYS_CHARS),
        // AI 同事没有按人变化的工具表（§16.16）：找到的工具连同参数、要不要确认一起交给模型
        runs_at_once: x.direct,
        projects: x.projects.map((p) => p.name),
        arguments: objectSchema(x.c.input_schema),
      })),
      note: found.length
        ? 'these tools and the other tools of their plugins can be called now'
        : 'nothing matches; try other words',
    }),
    error: null,
  };
}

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

/**
 * What a call of a plugin tool comes down to, or why not. The person's keys are checked here and again
 * when it runs.
 */
export async function planUse(
  c: LookupCtx,
  id: string,
  args: Record<string, unknown> | null,
): Promise<{ use: PluginUse } | { error: string; why: string }> {
  const given = givenOf(args);
  const no = (why: string, error = 'global_ai.bad_args') => ({ error, why: `error: ${why}` });
  if (!given || !Value.Check(PluginArgs, given)) return no('invalid arguments');
  const a = given as Static<typeof PluginArgs>;
  const text = JSON.stringify(a.arguments ?? {});
  if (text.length > ARGUMENT_CHARS) return no('arguments too long');
  return inRead(c, async (tx) => {
    const tool = (await assistantCatalog(tx, c.sources, c.userId)).find((x) => x.id === id);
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

export const resultOf = (r: McpToolResult) => {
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
