// 把人说的事交给它所属的项目（docs/10 §17.16 第 11 条）。原话和附件由系统照搬，这里只说交给谁，改不了那句话。
import { obj, opt, str } from '@cloudcraft/durable-session';
import { handToProject } from '../service/handoff-service.ts';
import { tr } from '../service/i18n.ts';
import { acting, ownerOf, Refused, refusing, type WorkToolDeps } from './as-owner.ts';
import { HAND_TO_PROJECT_TOOL } from './global-rules.ts';
import type { ActionClass } from './guard.ts';
import { defineAiTool, type AiTool } from './tools.ts';

const handTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: HAND_TO_PROJECT_TOOL,
    notInTasks: true,
    version: '1',
    description:
      "Hands what the person said in this turn to the project it belongs to. The system passes on their exact words with the pictures and files; you cannot rewrite them. It goes on there, in the person's conversation of that project: the assistant there opens the task or answers. Use it for anything that has to be done in a project (changing code, a new bug or wish, sending back, approving, merging, releasing) when it is clear which project it is. When they spoke of several projects, call it once for each and say in `about` which part is meant. When you cannot tell the project, do not ask and do not guess: note the problem with new_ticket, and the system finds out.",
    parameters: obj({
      project: str({ minLength: 1, maxLength: 120, description: 'project name, as listed' }),
      about: opt(
        str({
          minLength: 1,
          maxLength: 200,
          description:
            'only when they spoke of several things: which one is meant, in a few words of theirs',
        }),
      ),
    }),
    needsSaid: true,
    needsSource: true,
    effect: 'idempotent',
    classify: (): ActionClass => ({ tier: 'workspace' }),
    describe: (a) => tr('ai.card.hand_to_project', { project: a.project }),
    fields: (a) => (a.about ? [{ label: tr('ai.card.f.about'), value: a.about }] : []),
    run: (a, call) =>
      refusing(async () => {
        const { userId, ws } = ownerOf(call);
        const done = await acting(d, call, (tx) =>
          handToProject(
            tx,
            { userId, workspaceId: ws },
            {
              sessionId: call.sessionId,
              project: a.project,
              about: a.about?.replace(/\s+/g, ' ').trim() ?? null,
              said: call.lines ?? [],
              via: call.source?.said?.via ?? null,
            },
          ),
        );
        if (done.here)
          return {
            ...Refused('ai.handoff_same_project'),
            text: 'Not handed over: this is the conversation of that project. Do it here.',
          };
        return {
          text: `Handed to the project "${done.name}", word for word. It goes on there and is not done yet; the person opens it from the line below your answer. Say in one short sentence that it went to that project, and nothing about how far it is.`,
          cards: { handoff: done.id },
        };
      }),
  });

export const handoffTools = (d: WorkToolDeps): AiTool[] => [handTool(d)];
