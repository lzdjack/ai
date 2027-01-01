// 定时（docs/10 §6.2、06 §16.2 D13）：到点在后台以本人身份跑一次。能用的工具和照的 Skill 建的时候就冻结，以后改不了，
// 要换就重新建。
import {
  AI_ROUTINE_DELIVERIES,
  AI_ROUTINE_KINDS,
  AI_ROUTINE_TOOLS,
  AI_SCHEDULE_STATUSES,
  type AiRoutineRule,
} from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import type { ActorCtx, Tx } from '../../db/client.ts';
import { keeping } from '../../repo/own-repo.ts';
import {
  cardSkill,
  createRoutine,
  deleteRoutine,
  firstRun,
  plannedRoutine,
  requeueRoutine,
  ruleText,
  updateRoutine,
  type NewRoutine,
} from '../../service/ai-routine-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { prefsOf } from '../../service/notify-service.ts';
import { MORNING_BRIEFING } from '../../service/skill-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { changedNames, changes, said, type Change } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { undoOwn } from '../undo.ts';
import { closed, mine, ROUTINE } from './targets.ts';

const when = {
  time: Type.Optional(
    Type.String({
      pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$',
      description: '几点，例如 09:00，按本人的时区；除了 once 都要写。hourly 是从几点算起',
    }),
  ),
  weekday: Type.Optional(
    Type.Integer({ minimum: 0, maximum: 6, description: 'weekly 是周几，0 是周日' }),
  ),
  every_hours: Type.Optional(
    Type.Integer({ minimum: 1, maximum: 12, description: 'hourly 每隔几小时' }),
  ),
  at: Type.Optional(
    Type.String({ format: 'date-time', description: 'once 是哪一刻，带时区的完整时间' }),
  ),
};
const Kind = Type.Enum([...AI_ROUTINE_KINDS], {
  description: 'weekdays 工作日，daily 每天，weekly 每周一次，hourly 隔几小时，once 只一次',
});
const Title = Type.String({ minLength: 1, maxLength: 40, description: '叫什么，几个字' });
const Prompt = Type.String({
  minLength: 1,
  maxLength: 1000,
  description: '每次做什么，用他的话写清楚',
});
const Deliver = Type.Enum([...AI_ROUTINE_DELIVERIES], {
  description: 'routine 只放在这个定时自己的页面里，main 还在主对话里出一张卡；不写就是 routine',
});
const field = (name: string, value: string) => ({
  label: tr(`ai.routine.field.${name}`),
  value,
});
const names = (tools: readonly string[]) =>
  tools.map((t) => tr(`ai.routine.tool.${t}`)).join(tr('ai.routine.sep'));

/** 照哪份做卡的 Skill；没有的说清楚最像的是哪几份 */
async function skillNamed(tx: Tx, ctx: ActorCtx, name: string | undefined) {
  if (!name) return undefined;
  const { skill, missing } = await cardSkill(tx, ctx, name);
  if (!skill)
    throw new ApiFailure(404, 'routine.no_skill', {
      said: name,
      names: missing.map((x) => x.name).join(tr('ai.routine.sep')),
      problems: missing.map((x) => `${x.key}：${x.name}，${x.description}`),
    });
  return skill;
}
type When = Pick<AiRoutineRule, 'kind'> & Partial<Omit<AiRoutineRule, 'kind' | 'timezone'>>;
const ruleOf = ({ kind, time, weekday, every_hours, at }: When): NewRoutine['rule'] => ({
  kind,
  time,
  weekday,
  every_hours,
  at,
});
/** 下一次按本人的时区写 */
async function nextText(tx: Tx, userId: string, at: Date | null) {
  if (!at) return tr('ai.card.no_next_run');
  const { timezone } = await prefsOf(tx, userId);
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(at);
}

export const newRoutine = defineAction({
  ...mine,
  id: 'colleague.create_routine',
  fix: 'remove',
  at_hand: 'create_routine',
  description: `建一个定时：到点在后台跑一次，做一件事，结果留着给本人看。只能用 tools 里挑的那几样查东西，建好以后换不了。早上的汇总推荐：工作日 09:00，deliver 写 main，skill 写 ${MORNING_BRIEFING}，tools 用 find_tickets，看得到收单的再加 intake_status。`,
  use_when: '人说每天、每周、隔几小时、到某个时候，替他查一遍、汇总一次。',
  not_for:
    '现在就查一次；改或停掉已经有的定时；打开主动检查；到点替他改东西、发消息；等几件事做完，或者到点在这段对话里提醒他一句（登记等待）。',
  examples: [
    {
      say: '每个工作日早上九点给我汇总一下我的单，放到主对话',
      args: {
        title: '早报',
        prompt: '汇总我名下的单：新来的、等我审核的、修好的',
        kind: 'weekdays',
        time: '09:00',
        tools: ['find_tickets'],
        deliver: 'main',
        skill: MORNING_BRIEFING,
      },
    },
    {
      say: '每周五下午五点查一遍还没发出去的发布',
      args: {
        title: '没发出去的发布',
        prompt: '查一遍还没发出去的发布，说清楚各卡在哪',
        kind: 'weekly',
        weekday: 5,
        time: '17:00',
        tools: ['list_releases'],
      },
    },
  ],
  input: Type.Object(
    {
      title: Title,
      prompt: Prompt,
      kind: Kind,
      ...when,
      tools: Type.Array(Type.Enum([...AI_ROUTINE_TOOLS]), {
        minItems: 1,
        maxItems: AI_ROUTINE_TOOLS.length,
        description: '只挑这件事要用的',
      }),
      deliver: Type.Optional(Deliver),
      skill: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 120,
          description: '结果卡照哪份 Skill 做，用它的键或名字',
        }),
      ),
    },
    closed,
  ),
  level: 'confirm',
  on: SPACE,
  ref: null,
  check: (tx, userId, w, a) =>
    refusalFrom(async () => {
      if (!a) return;
      await firstRun(tx, { userId }, ruleOf(a));
      const ctx = { workspaceId: w.id, actorUserId: userId, clientSource: 'system_sync' } as const;
      await skillNamed(tx, ctx, a.skill);
    }),
  async run(tx, ctx, userId, _w, a) {
    const { id, nextAt } = await createRoutine(
      tx,
      ctx,
      { userId, workspaceId: ctx.workspaceId },
      {
        title: a.title,
        prompt: a.prompt,
        rule: ruleOf(a),
        tools: a.tools,
        deliver: a.deliver ?? 'routine',
        skill: await skillNamed(tx, ctx, a.skill),
      },
    );
    return { routine_id: id, next: await nextText(tx, userId, nextAt) };
  },
  async card(tx, userId, _w, a) {
    const { timezone } = await prefsOf(tx, userId);
    return {
      text: tr('ai.routine.card', { title: a.title }),
      fields: [
        field('when', ruleText({ ...ruleOf(a), timezone })),
        field('prompt', a.prompt),
        field('tools', names(a.tools)),
        field('as', tr('ai.routine.as_you')),
        field('deliver', tr(`ai.routine.deliver.${a.deliver ?? 'routine'}`)),
        ...(a.skill ? [field('skill', a.skill)] : []),
      ],
    };
  },
});

const EditInput = Type.Object(
  {
    routine: said('哪个定时，用它的名字'),
    title: Type.Optional(Title),
    prompt: Type.Optional(Prompt),
    kind: Type.Optional(Kind),
    ...when,
    deliver: Type.Optional(Deliver),
    status: Type.Optional(
      Type.Enum([...AI_SCHEDULE_STATUSES], { description: 'paused 先停着，active 接着跑' }),
    ),
  },
  { ...closed, minProperties: 2 },
);
/** 只带说到的那几项 */
function patchOf({ title, prompt, deliver, status, ...a }: Static<typeof EditInput>) {
  const rule = Object.fromEntries(
    Object.entries(ruleOf(a as When)).filter(([, v]) => v !== undefined),
  );
  return { title, prompt, deliver, status, rule: Object.keys(rule).length ? rule : undefined };
}
async function planned(
  tx: Tx,
  userId: string,
  r: Parameters<typeof plannedRoutine>[2],
  a: Static<typeof EditInput>,
): Promise<Change[]> {
  const p = patchOf(a);
  const { rule, status } = await plannedRoutine(tx, { userId }, r, p);
  const all: [string, string, string][] = [
    [tr('ai.card.f.name'), r.title, p.title ?? r.title],
    [tr('ai.card.f.state'), tr(`ai.card.routine.${r.status}`), tr(`ai.card.routine.${status}`)],
    [tr('ai.routine.field.when'), ruleText(r.rule as AiRoutineRule), ruleText(rule)],
    [tr('ai.routine.field.prompt'), r.prompt, p.prompt ?? r.prompt],
    [
      tr('ai.routine.field.deliver'),
      tr(`ai.routine.deliver.${r.deliver}`),
      tr(`ai.routine.deliver.${p.deliver ?? r.deliver}`),
    ],
  ];
  return all.filter(([, was, is]) => was !== is);
}

export const editRoutine = defineAction({
  ...mine,
  id: 'colleague.edit_routine',
  description:
    '改一个定时：名字、几点跑、每次做什么、结果放哪，先停着，或者接着跑。只改说到的那几项。',
  use_when: '人说某个定时换个时间、换个说法、先停一停、接着跑。',
  not_for: '换它能用的工具或者照的 Skill（要重新建）；删掉它；开关主动检查；建新的定时。',
  examples: [
    { say: '「早报」先停一停', args: { routine: '早报', status: 'paused' } },
    { say: '「周五查发布」接着跑吧', args: { routine: '周五查发布', status: 'active' } },
    { say: '「早报」改成八点半跑', args: { routine: '早报', time: '08:30' } },
  ],
  input: EditInput,
  level: 'undoable',
  no_rev: 'own',
  on: ROUTINE,
  ref: 'routine',
  check: (tx, userId, r, a) =>
    refusalFrom(async () => a && plannedRoutine(tx, { userId }, r, patchOf(a))),
  async run(tx, ctx, userId, r, a) {
    const what = changedNames(await planned(tx, userId, r, a));
    const next = await keeping(tx, ctx, userId, 'schedules', () =>
      updateRoutine(tx, ctx, { userId, workspaceId: ctx.workspaceId }, r.id, patchOf(a)),
    );
    return { what, next: await nextText(tx, userId, next) };
  },
  async undo(tx, ctx, run) {
    await undoOwn(tx, ctx, run);
    const who = { userId: ctx.actorUserId!, workspaceId: ctx.workspaceId };
    await requeueRoutine(tx, ctx, who, run.targetId);
  },
  card: async (tx, userId, r, a) => ({
    text: tr('ai.card.edit_routine', { title: r.title }),
    fields: changes(await planned(tx, userId, r, a)),
  }),
});

export const dropRoutine = defineAction({
  ...mine,
  id: 'colleague.delete_routine',
  fix: 'again',
  description: '删掉一个定时，以后不再跑；它以前跑出来的结果也一起收起来。',
  use_when: '人说某个定时不要了、删掉。',
  not_for: '先停一阵子（改定时，先停着）；关掉主动检查；删一条动态。',
  examples: [
    { say: '「早报」这个定时删了吧', args: { routine: '早报' } },
    { say: '「周五查发布」不要了', args: { routine: '周五查发布' } },
  ],
  input: Type.Object({ routine: said('哪个定时，用它的名字') }, closed),
  level: 'confirm',
  on: ROUTINE,
  ref: 'routine',
  check: async () => null,
  async run(tx, ctx, userId, r) {
    await deleteRoutine(tx, { userId, workspaceId: ctx.workspaceId }, r);
    return {};
  },
  card: async (_tx, _userId, r) => ({
    text: tr('ai.card.delete_routine', { title: r.title }),
    fields: [field('when', ruleText(r.rule as AiRoutineRule)), field('prompt', r.prompt)],
  }),
});
