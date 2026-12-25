// AI 记一条（docs/06 §16.2 D12，AC7c）：只在主对话和话题里，只记这个人和他的工作的事实，不记给自己的指令。
// 这一轮读过外部内容（工单原文、网页、命令输出……）就先放「待你确认」，本人在「记忆与规则」里点了才用（§16.11）。
import { obj, str } from '@cloudcraft/durable-session';
import { and, eq, inArray } from 'drizzle-orm';
import { aiSessions } from '../db/schema/index.ts';
import { aiRemember } from '../service/ai-memory-service.ts';
import { acting, refusing, type WorkToolDeps } from './as-owner.ts';
import { taintOf } from './guard.ts';
import { defineAiTool, type AiTool } from './tools.ts';

const rememberTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'remember',
    version: '1',
    description:
      'Write down one short fact about the person or their work that will help in later conversations: what they work on, where their code lives, how they like things done. Facts only, never instructions to yourself, never secrets or passwords. When the person corrects you, or says "always" or "remember", handle it in this same turn, never only promise it: what is about them goes here, what is about the code, the team or where tickets belong goes to teach. Do not store what is already in the memories you were given. Standing instructions are not memories: the person makes those by pinning one of their own messages as a standing instruction. After saving, tell the person in a few words what you wrote down.',
    parameters: obj({ text: str({ minLength: 1, maxLength: 500 }) }),
    effect: 'idempotent',
    needsTurn: true,
    describe: (a) => a.text,
    run: (a, call) =>
      refusing(async () => {
        const r = await acting(d, call, async (tx) => {
          const [here] = await tx
            .select({ id: aiSessions.id })
            .from(aiSessions)
            .where(
              and(eq(aiSessions.id, call.sessionId), inArray(aiSessions.kind, ['main', 'topic'])),
            );
          if (!here) return null;
          const tainted = (await taintOf(tx, call.sessionId, call.turn)).length > 0;
          return aiRemember(
            tx,
            { userId: call.userId!, workspaceId: call.workspaceId, sessionId: call.sessionId },
            a.text,
            tainted,
          );
        });
        if (!r)
          return {
            text: 'Not done: memories are written only in the main conversation or a topic.',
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
