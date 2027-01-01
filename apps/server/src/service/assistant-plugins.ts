// What plugins bring to the AI colleague (docs/06 §16.16, §12.3, §12.6 item 5; docs/10 §4.3). The model's own
// tool list does not change from person to person: it finds a plugin's tools together with the registered
// actions and has them done by their id (ai/action-tools.ts). What there is comes new each time from the
// plugins switched on now and the person's own keys. A tool runs at once only when somebody who manages
// plugins let it through as a reading one; everything else waits for a confirm card, as a plugin's word that
// a tool only reads cannot be checked.
import { resultOf } from './plugin-answer.ts';
import { UNSURE, WORKING, type ChatCall } from './plugin-chat.ts';
import type { LeftOpen } from '../ai/outlet.ts';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { givenOf, inRead, material, ticketsNamed, type LookupCtx } from './assistant-tools.ts';
import { ApiFailure } from './errors.ts';
import { manifestOf } from './module-keys.ts';
import { assistantCatalog, needPlugins, type AssistantTool } from './plugin-call-service.ts';

const ARGUMENT_CHARS = 4_000;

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

export const pluginNameOf = (x: AssistantTool) => manifestOf(x.m).name;

/** Every plugin tool the person may use. */
export const pluginTools = async (c: LookupCtx): Promise<AssistantTool[]> =>
  c.plugins ? inRead(c, (tx) => assistantCatalog(tx, c.userId)) : [];

/** One tool as the model wants it run. */
export interface PluginUse {
  tool: AssistantTool;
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
): Promise<{ use: PluginUse } | { why: string }> {
  const given = givenOf(args);
  const no = (why: string) => ({ why });
  if (!given || !Value.Check(PluginArgs, given)) return no('invalid arguments');
  const a = given as Static<typeof PluginArgs>;
  if (JSON.stringify(a.arguments ?? {}).length > ARGUMENT_CHARS) return no('arguments too long');
  return inRead(c, async (tx) => {
    const tool = (await assistantCatalog(tx, c.userId)).find((x) => x.id === id);
    if (!tool) return no('capability.not_found');
    let at: { ticket: string | null; project: string };
    if (a.ticket) {
      const { found, meant } = await ticketsNamed(tx, [a.ticket]);
      const t = found[0];
      if (!t)
        return no(
          `no such ticket: ${a.ticket}${meant[0] ? `; number ${meant[0].n} is ${meant[0].no}, ask the person if that is the one` : ''}`,
        );
      at = { ticket: t.id, project: t.projectId };
    } else {
      const named = a.project?.trim().toLowerCase();
      const found = named
        ? tool.projects.filter((p) => p.name.toLowerCase() === named)
        : tool.projects;
      if (found.length !== 1)
        return no(
          `name the ticket or one of these projects: ${tool.projects.map((p) => p.name).join(', ')}`,
        );
      at = { ticket: null, project: found[0]!.id };
    }
    if (!tool.projects.some((p) => p.id === at.project)) return no('auth.forbidden');
    return {
      use: {
        tool,
        target: { moduleId: tool.m.moduleId, tool: tool.c.name },
        request: {
          ...(at.ticket ? { ticket_id: at.ticket } : { project_id: at.project }),
          arguments: a.arguments ?? {},
        },
      },
    };
  });
}

/** Runs a reading tool for the answer; what the plugin says is data to the model, errors included. */
export async function runUse(
  c: LookupCtx,
  u: PluginUse,
  chat?: ChatCall,
): Promise<{ text: string; error: string | null; open?: LeftOpen }> {
  try {
    needPlugins(c.plugins);
    const out = await c.vault.pluginCall({
      ws: c.ws,
      userId: c.userId,
      target: u.target,
      request: u.request,
      direct: true,
      ...(chat ? { chat } : {}),
    });
    if (!out.result && out.error === null) return { text: WORKING, error: null, open: 'working' };
    // let through as a reading one, but its manifest does not say it only reads
    if (out.error !== null && out.unsure)
      return { text: UNSURE, error: 'capability.unsure', open: 'unsure' };
    return out.error === null
      ? { text: material(resultOf(out.result!)), error: null }
      : {
          text: `error: capability.failed ${material(out.error)}`,
          error: 'capability.failed',
        };
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    return { text: `error: ${e.code}`, error: e.code };
  }
}
