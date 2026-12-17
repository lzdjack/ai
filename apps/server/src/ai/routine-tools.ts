// 建定时（docs/06 §16.2 D13，AC7a）：AI 在主对话或话题里按本人说的话拟好几点跑、每次做什么、能用哪几样工具，
// 出一张每次都要本人点的卡（不给「以后都允许」），批了才建。工具只能从查东西的几样里挑，建好就冻结。
import { AI_ROUTINE_KINDS, AI_ROUTINE_TOOLS } from '@cloudcraft/core-protocol';
import { arr, bool, int, obj, oneOf, opt, str } from '@cloudcraft/durable-session';
import { and, eq, inArray } from 'drizzle-orm';
import { aiSessions } from '../db/schema/index.ts';
import { createRoutine, ruleText } from '../service/ai-routine-service.ts';
import { tr } from '../service/i18n.ts';
import { acting, refusing, type WorkToolDeps } from './as-owner.ts';
import { defineAiTool, type AiTool } from './tools.ts';

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

const label = (t: string) => tr(`ai.routine.tool.${t}`);

const createRoutineTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'create_routine',
    version: '1',
    description: `Set up a routine: a short background run at fixed times that does one job and leaves the result for the person to read later (e.g. a morning summary of their tickets). Times are in the person's own time zone. kind: weekdays / daily / weekly (with weekday, 0 = Sunday) / hourly (every_hours, starting at time) need time "HH:MM"; once needs at (ISO date-time). tools: only what the job needs, from ${AI_ROUTINE_TOOLS.join(', ')}; the routine can use nothing else, ever. prompt: the job in the person's words. briefing: true for a morning briefing or daily summary of their tickets; the system then counts new tickets, those waiting for their review and those fixed, and shows a briefing card in the main conversation with your answer under it. The person confirms a card before it exists; changing a routine means creating a new one.`,
    parameters: obj({
      title: str({ minLength: 1, maxLength: 40 }),
      prompt: str({ minLength: 1, maxLength: 1000 }),
      kind: oneOf(AI_ROUTINE_KINDS),
      time: opt(str({ minLength: 5, maxLength: 5 })),
      weekday: opt(int({ minimum: 0, maximum: 6 })),
      every_hours: opt(int({ minimum: 1, maximum: 12 })),
      at: opt(str({ minLength: 10, maxLength: 40 })),
      tools: arr(oneOf(AI_ROUTINE_TOOLS), { minItems: 1 }),
      briefing: opt(bool()),
    }),
    effect: 'idempotent',
    // 后台一直跑、以本人身份查东西：每次都本人点，不给「以后都允许」
    classify: () => ({ tier: 'workspace', ask: true }),
    describe: (a) => tr('ai.routine.card', { title: a.title }),
    fields: (a) => [
      {
        label: tr('ai.routine.field.when'),
        value: ruleText(a),
      },
      { label: tr('ai.routine.field.prompt'), value: a.prompt },
      { label: tr('ai.routine.field.tools'), value: a.tools.map(label).join(tr('ai.routine.sep')) },
      { label: tr('ai.routine.field.as'), value: tr('ai.routine.as_you') },
      ...(a.briefing
        ? [{ label: tr('ai.routine.field.briefing'), value: tr('ai.routine.briefing_note') }]
        : []),
    ],
    run: (a, call) =>
      refusing(async () => {
        if (a.kind === 'once' ? !a.at || Number.isNaN(Date.parse(a.at)) : !TIME.test(a.time ?? ''))
          return { text: 'Not done: time must be "HH:MM" (or at an ISO date-time for once).' };
        const r = await acting(d, call, async (tx, ctx) => {
          // 定时、任务的会话里不能再建定时：只在本人看着的对话里
          const [here] = await tx
            .select({ id: aiSessions.id })
            .from(aiSessions)
            .where(
              and(eq(aiSessions.id, call.sessionId), inArray(aiSessions.kind, ['main', 'topic'])),
            );
          if (!here) return null;
          return createRoutine(
            tx,
            ctx,
            { userId: call.userId!, workspaceId: call.workspaceId },
            {
              title: a.title,
              prompt: a.prompt,
              rule: {
                kind: a.kind,
                time: a.time,
                weekday: a.weekday,
                every_hours: a.every_hours,
                at: a.at,
              },
              tools: a.tools,
              briefing: a.briefing === true,
            },
          );
        });
        if (!r)
          return {
            text: 'Not done: routines are set up only in the main conversation or a topic.',
          };
        return {
          text: `Routine created. First run: ${r.nextAt.toISOString()} (${r.rule.timezone}). Results go to the routine's own page, not this conversation${a.briefing ? '; each briefing also shows as a card in the main conversation' : ''}.`,
        };
      }),
  });

export const routineTools = (d: WorkToolDeps): AiTool[] => [createRoutineTool(d)];
