// What plugins bring to the AI colleague (docs/06 §16.16, §12.3, §12.6 item 5). The model's own tool list
// does not change from person to person: it finds a plugin's tools with search_tools and calls them by
// name through plugin_read or plugin_act. What there is comes new each time from the plugins switched on
// now and the person's own keys. A tool runs at once only when somebody who manages plugins let it
// through as a reading one; everything else waits for a confirm card, as a plugin's word that a tool only
// reads cannot be checked.
import crypto from 'node:crypto';
import type { McpToolResult } from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { givenOf, inRead, material, ticketsNamed, type LookupCtx } from './assistant-tools.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import {
  assistantCatalog,
  needPlugins,
  prepareAssistantCall,
  runCall,
  textOf,
  type AssistantTool,
} from './plugin-call-service.ts';

/** tools one search names */
const FOUND = 10;
const SAYS_CHARS = 600;
const ARGUMENT_CHARS = 4_000;
const RESULT_CHARS = 8_000;
/** a reading tool holds up the answer: it gets less time than a button */
const READ_MS = 20_000;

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

/** Every plugin tool the person may use, by the name the model calls it by. */
export async function pluginTools(c: LookupCtx): Promise<Map<string, AssistantTool> | null> {
  if (!c.plugins) return null;
  const all = await inRead(c, (tx) => assistantCatalog(tx, c.sources, c.userId));
  return all.length ? new Map(all.map((x) => [toolName(x.id), x])) : null;
}

/** Finds tools by their words, the best first. */
export function searchTools(tools: Map<string, AssistantTool>, text: string): string {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const found = [...tools.entries()]
    .map(([name, x]) => {
      const says =
        `${x.id} ${pluginOf(x)} ${x.c.title ?? ''} ${x.c.description ?? ''}`.toLowerCase();
      return { name, x, score: words.filter((w) => says.includes(w)).length };
    })
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, FOUND);
  if (!found.length) return 'Nothing matches; try other words.';
  return material({
    tools: found.map(({ name, x }) => ({
      name,
      plugin: pluginOf(x),
      title: x.c.title ?? x.c.name,
      description: (x.c.description ?? '').slice(0, SAYS_CHARS),
      runs_at_once: x.direct,
      projects: x.projects.map((p) => p.name),
      arguments: objectSchema(x.c.input_schema),
    })),
  });
}

/** One tool as the model wants it run. */
export interface PluginUse {
  direct: boolean;
  target: { moduleId: string; tool: string };
  /** about a ticket, else a project */
  request: { ticket_id?: string; project_id?: string; arguments: Record<string, unknown> };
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
  const no = (why: string, error = 'ai.bad_arguments') => ({ error, why: `error: ${why}` });
  if (!given || !Value.Check(PluginArgs, given)) return no('invalid arguments');
  const a = given as Static<typeof PluginArgs>;
  if (JSON.stringify(a.arguments ?? {}).length > ARGUMENT_CHARS) return no('arguments too long');
  return inRead(c, async (tx) => {
    const tool = (await assistantCatalog(tx, c.sources, c.userId)).find((x) => x.id === id);
    if (!tool) return no('capability.not_found', 'capability.not_found');
    let at: { ticket: string | null; project: string };
    if (a.ticket) {
      const [t] = (await ticketsNamed(tx, [a.ticket])).found;
      if (!t) return no(`no such ticket: ${a.ticket}`, 'ticket.not_found');
      at = { ticket: t.id, project: t.projectId };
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
      at = { ticket: null, project: found[0]!.id };
    }
    if (!tool.projects.some((p) => p.id === at.project))
      return no('auth.forbidden', 'auth.forbidden');
    return {
      use: {
        direct: tool.direct,
        target: { moduleId: tool.m.moduleId, tool: tool.c.name },
        request: {
          ...(at.ticket ? { ticket_id: at.ticket } : { project_id: at.project }),
          arguments: a.arguments ?? {},
        },
      },
    };
  });
}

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
        (x) => x.m.moduleId === u.target.moduleId && x.c.name === u.target.tool,
      );
      if (!now?.direct) throw new ApiFailure(403, 'capability.not_found');
      return prepareAssistantCall(tx, ctx, c.sources, o, c.userId, u.target, u.request);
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
