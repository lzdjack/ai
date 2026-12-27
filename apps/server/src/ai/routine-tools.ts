// 定时（docs/06 §16.2 D13，AC7a / AC7b）：AI 在主对话或话题里按本人说的话拟好几点跑、每次做什么、能用哪几样工具、
// 结果发到哪、照哪份做卡的 Skill，出一张每次都要本人点的卡（不给「以后都允许」），批了才建。工具只能从查东西的几样
// 里挑，建好就冻结。定时的回合里多一样交卡工具（§16.19）：按通用清单校验，不过的告诉模型错在哪、可以重交。
import {
  AI_ROUTINE_DELIVERIES,
  AI_ROUTINE_KINDS,
  AI_ROUTINE_TOOLS,
} from '@cloudcraft/core-protocol';
import { arr, int, obj, oneOf, opt, str, unknown } from '@cloudcraft/durable-session';
import { checkSpec, describeParts, dropRefs } from '@cloudcraft/ui-spec';
import { and, eq, inArray } from 'drizzle-orm';
import { aiSessions } from '../db/schema/index.ts';
import {
  cardSkill,
  createRoutine,
  hiddenRefs,
  ruleText,
  runningFire,
  saveCard,
  skillOf,
} from '../service/ai-routine-service.ts';
import { MORNING_BRIEFING } from '../service/skill-service.ts';
import { tr } from '../service/i18n.ts';
import { acting, refusing, type WorkToolDeps } from './as-owner.ts';
import { defineAiTool, type AiTool } from './tools.ts';

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

const label = (t: string) => tr(`ai.routine.tool.${t}`);

const createRoutineTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'create_routine',
    notInTasks: true,
    version: '2',
    description: `Set up a routine: a short background run at fixed times that does one job and leaves the result for the person to read later (e.g. a morning summary of their tickets). Times are in the person's own time zone. kind: weekdays / daily / weekly (with weekday, 0 = Sunday) / hourly (every_hours, starting at time) need time "HH:MM"; once needs at (ISO date-time). tools: only what the job needs, from ${AI_ROUTINE_TOOLS.join(', ')}; the routine can use nothing else, ever. prompt: the job in the person's words. deliver: "routine" keeps results on the routine's own page; "main" also shows each result as a card in the main conversation (good for a morning briefing). skill: the key or name of a published Skill that says what the result card shows, e.g. "${MORNING_BRIEFING}" for a morning briefing (new tickets, triage counts, those waiting for their review, those fixed); for a briefing suggest weekdays 09:00, deliver main, tools find_tickets and intake_status (when they can view intake). The person confirms a card before it exists; changing a routine means creating a new one.`,
    parameters: obj({
      title: str({ minLength: 1, maxLength: 40 }),
      prompt: str({ minLength: 1, maxLength: 1000 }),
      kind: oneOf(AI_ROUTINE_KINDS),
      time: opt(str({ minLength: 5, maxLength: 5 })),
      weekday: opt(int({ minimum: 0, maximum: 6 })),
      every_hours: opt(int({ minimum: 1, maximum: 12 })),
      at: opt(str({ minLength: 10, maxLength: 40 })),
      tools: arr(oneOf(AI_ROUTINE_TOOLS), { minItems: 1 }),
      deliver: opt(oneOf(AI_ROUTINE_DELIVERIES)),
      skill: opt(str({ minLength: 1, maxLength: 120 })),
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
      {
        label: tr('ai.routine.field.deliver'),
        value: tr(`ai.routine.deliver.${a.deliver ?? 'routine'}`),
      },
      ...(a.skill ? [{ label: tr('ai.routine.field.skill'), value: a.skill }] : []),
    ],
    run: (a, call) =>
      refusing(async () => {
        if (a.kind === 'once' ? !a.at || Number.isNaN(Date.parse(a.at)) : !TIME.test(a.time ?? ''))
          return {
            text: 'Not done: time must be "HH:MM" (or at an ISO date-time for once).',
            refused: true,
          };
        const r = await acting(d, call, async (tx, ctx) => {
          // 定时、任务的会话里不能再建定时：只在本人看着的对话里
          const [here] = await tx
            .select({ id: aiSessions.id })
            .from(aiSessions)
            .where(
              and(eq(aiSessions.id, call.sessionId), inArray(aiSessions.kind, ['main', 'topic'])),
            );
          if (!here)
            return {
              error: 'Not done: routines are set up only in the main conversation or a topic.',
            };
          const found = a.skill ? await cardSkill(tx, ctx, a.skill) : null;
          if (found && !found.skill)
            return {
              error: `Not done: there is no published Skill "${a.skill}". ${
                found.missing.length
                  ? `The closest ones (key: name, what it is for):\n${found.missing.map((x) => `- ${x.key}: ${x.name}, ${x.description}`).join('\n')}`
                  : 'None here comes close; leave skill out.'
              }`,
            };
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
              deliver: a.deliver ?? 'routine',
              skill: found?.skill,
            },
          );
        });
        if ('error' in r) return { text: r.error };
        return {
          text: `Routine created. First run: ${r.nextAt.toISOString()} (${r.rule.timezone}). Results go to the routine's own page${a.deliver === 'main' ? ' and show as cards in the main conversation' : ', not this conversation'}.`,
        };
      }),
  });

/** 交不过可以再交几次；再不过就用文字答（§16.19） */
const RETRIES = 2;
const SELF = 'post_result';

/**
 * 交卡：只在定时的回合里有，每次跑最多一张。按 card 场合的清单校验结构、来源、链接、按钮能调的工具，去掉主人
 * 看不到的引用；交上的卡记在这一次上，带上照的是哪份 Skill 的哪一版。
 */
const postResultTool = (d: WorkToolDeps, buttons: () => readonly string[]) =>
  defineAiTool({
    name: SELF,
    version: '1',
    description: `Hand in this scheduled run's result as a card for the person to read. Call it once, at the end, after the tool calls the card's data comes from. If it is rejected, fix what the errors say and call it again (at most ${RETRIES} more tries); after that, answer in plain text instead. After it is accepted, answer with one short line.\n${describeParts('card')}`,
    parameters: obj({ card: unknown() }),
    effect: 'idempotent',
    // 只记在这次跑上，不动别的：直接做
    classify: () => ({ tier: 'read' }),
    routineOnly: true,
    needsCalls: true,
    describe: () => tr('ai.routine.post_result'),
    run: (a, call) =>
      refusing(async () => {
        const calls = call.calls ?? new Map();
        const tries = [...calls.values()].filter((c) => c.tool === SELF);
        if (tries.some((c) => c.text.startsWith(ACCEPTED)))
          return { text: 'Not done: this run already has its card. Answer with one short line.' };
        if (tries.length > RETRIES)
          return { text: 'Not done: too many tries. Answer in plain text instead.' };
        const checked = checkSpec(a.card, {
          occasion: 'card',
          calls,
          tools: new Set(buttons().filter((n) => n !== SELF)),
          self: SELF,
        });
        if (!checked.ok)
          return {
            text: `Card rejected (try ${tries.length + 1} of ${RETRIES + 1}):\n${checked.errors.map((e) => `- ${e}`).join('\n')}`,
          };
        const saved = await acting(d, call, async (tx) => {
          const fire = await runningFire(tx, call.sessionId);
          if (!fire) return 'none' as const;
          const hidden = await hiddenRefs(tx, call.workspaceId, checked.refs);
          if (hidden.size && dropRefs(checked.spec, hidden) === 0) return 'empty' as const;
          await saveCard(
            tx,
            fire.id,
            checked.spec,
            await skillOf(tx, fire.skillId, fire.skillVersion),
          );
          return hidden.size;
        });
        if (saved === 'none') return { text: 'Not done: this is not a scheduled run.' };
        if (saved === 'empty')
          return {
            text: 'Card rejected: nothing on it is visible to the person. Answer in plain text instead.',
          };
        return {
          text: `${ACCEPTED}${saved ? ` ${saved} row(s) pointing at things the person cannot see were left out.` : ''}`,
        };
      }),
  });
const ACCEPTED = 'Card accepted.';

/** `buttons`：卡上的按钮能调哪些工具（AI 同事的全部工具，交卡的除外） */
export const routineTools = (d: WorkToolDeps, buttons: () => readonly string[]): AiTool[] => [
  createRoutineTool(d),
  postResultTool(d, buttons),
];
