// 从记住的里找（docs/06 §16.20.1 第 15、16a 条）：recall 给对话用，全队的和本人的一起找；recall_lessons 给修单用，
// 只找本项目和全团队的，查不到个人的，谁来修都一样。
import { AI_TALK_KINDS } from '@cloudcraft/core-protocol';
import { obj, str } from '@cloudcraft/durable-session';
import { and, eq, gte, inArray } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { aiOutletClaims, aiSessions, aiTasks, rounds } from '../db/schema/index.ts';
import { lessonsKnownTo } from '../repo/lessons-repo.ts';
import { mostSimilar } from '../repo/relevance.ts';
import { activeMemoriesOf } from '../service/ai-memory-service.ts';
import { inRead } from '../service/assistant-tools.ts';
import { moreLessons } from '../service/lesson-service.ts';
import { acting, ctxOf, refusing, type WorkToolDeps } from './as-owner.ts';
import { defineAiTool, type AiTool } from './tools.ts';

const FOUND_MAX = 10;
const TASK_FOUND_MAX = 5;
const RECALL_LESSONS = 'recall_lessons';

const query = str({
  minLength: 1,
  maxLength: 300,
  description: 'what you are looking for, in the words the team would use',
});
const NOTHING = 'Nothing written down is like this.';

const recall = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'recall',
    version: '1',
    description:
      'Search what this team has taught you and what you remember about the person, for more than the background shows. Returns the most similar ones. Use it when something may have been taught before; ask again in other words if nothing fits. Only in the main conversation or a topic.',
    parameters: obj({ query }),
    effect: 'read',
    describe: (a) => a.query,
    run: async (a, call) => {
      const c = ctxOf(d, call);
      const found = await inRead(c, async (tx) => {
        const [here] = await tx
          .select({ id: aiSessions.id })
          .from(aiSessions)
          .where(
            and(eq(aiSessions.id, call.sessionId), inArray(aiSessions.kind, [...AI_TALK_KINDS])),
          );
        if (!here) return null;
        const mine = (await activeMemoriesOf(tx, c.userId)).map((m) => ({ ...m, from: 'person' }));
        const team = (await lessonsKnownTo(tx, c.userId)).map((l) => ({
          ...l,
          // 还在等人点头的只算他自己的
          from: l.status === 'active' ? 'team' : 'person',
        }));
        return mostSimilar(tx, [...mine, ...team], a.query, FOUND_MAX);
      });
      if (!found) return { text: 'Not done: only in the main conversation or a topic.' };
      return {
        text: found.length ? found.map((x) => `- [${x.from}] ${x.text}`).join('\n') : NOTHING,
      };
    },
  });

/** 这个会话正在修的那一轮，锁住它再追加 */
async function roundOf(tx: Tx, sessionId: string) {
  const [task] = await tx
    .select({ flowId: aiTasks.workflowInstanceId })
    .from(aiTasks)
    .where(
      and(eq(aiTasks.sessionId, sessionId), eq(aiTasks.kind, 'code'), eq(aiTasks.status, 'active')),
    );
  if (!task?.flowId) return null;
  const [round] = await tx
    .select()
    .from(rounds)
    .where(eq(rounds.flowInstanceId, task.flowId))
    .for('update');
  return round ?? null;
}

const recallLessons = (d: WorkToolDeps, max: number) =>
  defineAiTool({
    name: RECALL_LESSONS,
    version: '1',
    description: `Search what the team wrote down about this ticket's project, for more than the lessons the task came with. Use it when you are stuck, or when the code works in a way you did not expect; say it in the words the team would use. At most ${max} times a round, and it never repeats what this round already has. Only in a task that fixes a ticket.`,
    parameters: obj({ query }),
    effect: 'read',
    describe: (a) => a.query,
    run: (a, call) =>
      refusing(() =>
        acting(d, call, async (tx) => {
          const round = await roundOf(tx, call.sessionId);
          if (!round) return { text: 'Not done: only in a task that fixes a ticket.' };
          // 这一次也已经记在里面
          const asked = await tx.$count(
            aiOutletClaims,
            and(
              eq(aiOutletClaims.sessionId, call.sessionId),
              eq(aiOutletClaims.toolName, RECALL_LESSONS),
              gte(aiOutletClaims.claimedAt, round.createdAt),
            ),
          );
          if (asked > max)
            return {
              text: `Not done: this round already searched ${max} times. Go on without it.`,
            };
          const found = await moreLessons(tx, round, a.query, TASK_FOUND_MAX, 'recall');
          return {
            text: found.length
              ? `Written down earlier; where one conflicts with the ticket or this round's review comments, those win:\n${found.map((l) => `- ${l.text}`).join('\n')}`
              : NOTHING,
          };
        }),
      ),
  });

/** `taskRecallMax` 是 0 时修单没有 recall_lessons */
export const recallTools = (d: WorkToolDeps, taskRecallMax: number): AiTool[] => [
  recall(d),
  ...(taskRecallMax > 0 ? [recallLessons(d, taskRecallMax)] : []),
];
