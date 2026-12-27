// AI 记一条（docs/06 §16.2 D12，AC7c）：只在主对话和话题里，只记这个人和他的工作的事实，不记给自己的指令。
// 这一轮读过外部内容（工单原文、网页、命令输出……）就先放「待你确认」，本人在「记忆与规则」里点了才用（§16.11）。
import { obj, str } from '@cloudcraft/durable-session';
import { and, eq, inArray } from 'drizzle-orm';
import { aiSessions } from '../db/schema/index.ts';
import { aiRemember } from '../service/ai-memory-service.ts';
import { ApiFailure } from '../service/errors.ts';
import { tr } from '../service/i18n.ts';
import { placeNamed } from '../service/teach-service.ts';
import { acting, Refused, type WorkToolDeps } from './as-owner.ts';
import { why } from './teach-tools.ts';
import { taintOf } from './guard.ts';
import { defineAiTool, type AiTool } from './tools.ts';

/** 没有这个地方、写得太长：说清楚，好让它改了再来 */
const saying = async (fn: () => ReturnType<AiTool['run']>) => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiFailure) return Refused(why(e));
    throw e;
  }
};

const rememberTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'remember',
    version: '3',
    description:
      'Write down one short fact that will help in later conversations. about says whose it is: "me" for the person themselves and how they like things done; the name of a place (a project they see) for something true of its code; "team" for something true of the whole team. You use all of them for this person at once. Those not about "me" stay with this person until they are asked, now and then, whether to tell the team; do not ask yourself, and do not say the team has them. Write each so that a colleague who was not here understands it: no "he said", no names of people, no conversation. Facts only, never instructions to yourself, never secrets or passwords. When the person corrects you, or says "always" or "remember", handle it in this same turn, never only promise it: what is about them goes here, what they tell you about the code, the team or where tickets belong goes to teach, if you have it. Use this with a place or "team" only for what you worked out yourself along the way. Do not store what is already in the memories you were given. Standing instructions are not memories: the person makes those by pinning one of their own messages as a standing instruction. After saving, tell the person in a few words what you wrote down.',
    parameters: obj({
      text: str({ minLength: 1, maxLength: 500 }),
      about: str({
        minLength: 1,
        maxLength: 120,
        description: 'me, team, or the name of the place it is about',
      }),
    }),
    effect: 'idempotent',
    needsTurn: true,
    describe: (a) => tr('ai.card.remember', { text: a.text }),
    run: (a, call) =>
      saying(async () => {
        const r = await acting(d, call, async (tx) => {
          const [here] = await tx
            .select({ id: aiSessions.id })
            .from(aiSessions)
            .where(
              and(eq(aiSessions.id, call.sessionId), inArray(aiSessions.kind, ['main', 'topic'])),
            );
          if (!here) return null;
          const name = a.about.trim();
          const about =
            name === 'me' || name === 'team'
              ? ({ of: name } as const)
              : {
                  of: 'project' as const,
                  projectId: (await placeNamed(tx, call.userId!, name)).id,
                };
          const tainted = (await taintOf(tx, call.sessionId, call.turn)).length > 0;
          return aiRemember(
            tx,
            { userId: call.userId!, workspaceId: call.workspaceId, sessionId: call.sessionId },
            a.text,
            about,
            tainted,
          );
        });
        if (!r)
          return {
            text: 'Not done: memories are written only in the main conversation or a topic.',
            refused: true,
          };
        return {
          text:
            r === 'active'
              ? 'Remembered.'
              : 'Saved, but waiting for the person to confirm: this turn read outside content, so it is not used until they confirm it on the memories page of the AI colleague. Tell them so.',
        };
      }),
  });

export const memoryTools = (d: WorkToolDeps): AiTool[] => [rememberTool(d)];
