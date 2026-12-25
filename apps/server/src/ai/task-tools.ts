// AI 同事的任务工具（docs/06 §16.2 D6）：在主对话或话题里开任务、在任务里报做到哪一步、停下来问人、拆子任务。
// 人说过要开就直接开（没说过的先出确认卡），拆子任务直接拆；状态由系统推算，这里没有改状态的工具。
import {
  AI_BLOCKED_ON,
  AI_CLAIM_CITES,
  AI_TASK_AI_STEPS,
  DIAGNOSIS_CATEGORIES,
  TaskPageReproArgs,
} from '@cloudcraft/core-protocol';
import { arr, int, obj, oneOf, opt, str, unsafe } from '@cloudcraft/durable-session';
import { eq } from 'drizzle-orm';
import { aiTasks, tickets } from '../db/schema/index.ts';
import { roundAsks } from '../repo/ai-task-repo.ts';
import { inRead } from '../service/assistant-tools.ts';
import { requestCheck, submitAcceptance } from '../service/ai-node-service.ts';
import { createTask, pushedThisRound } from '../service/ai-task-service.ts';
import { DEFAULT_FIND_SETTINGS, moveByAi } from '../service/find-code-service.ts';
import { tr } from '../service/i18n.ts';
import { tellRoundStopped } from '../service/round-notice.ts';
import {
  acting,
  ctxOf,
  oneTicket,
  ownerOf,
  Refused,
  refusing,
  sessionOf,
  type WorkToolDeps,
} from './as-owner.ts';
import type { ActionClass } from './guard.ts';
import {
  ASK_PERSON_TOOL,
  NOT_HERE_TOOL,
  SAME_AS_TOOL,
  REQUEST_CHECK_TOOL,
  SPLIT_TASK_TOOL,
  START_TASK_TOOL,
  SUBMIT_ACCEPTANCE_TOOL,
  TASK_STEP_TOOL,
} from './task-brief.ts';
import { defineAiTool, type AiTool, type AiToolCall } from './tools.ts';
import { sameAs } from '../service/same-change.ts';

/** 开任务：在任务自己的电脑上干活，人这回合说过就直接开（§16.20.1 U4） */
const ASKED: ActionClass = { tier: 'workspace', capability: 'computer', asked: true };
/** 这次调用只会被退回（开在了不该开的地方、路径重叠），不出卡 */
const NOTHING: ActionClass = { tier: 'read' };
/** 请求检查、拆子任务：和在任务电脑上干活同一档，不出卡 */
const ON_COMPUTER: ActionClass = { tier: 'workspace', capability: 'computer' };

const lines = (o: { maxItems: number }) =>
  opt(arr(str({ minLength: 1, maxLength: 400 }), { maxItems: o.maxItems }));

const startTask = (d: WorkToolDeps) =>
  defineAiTool({
    name: START_TASK_TOOL,
    version: '1',
    description:
      "Open a task for a code change that should land in a repository: a requirement, a bug, or something the person asked for here. The task gets its own session and its own computer, and runs as the person's work, with them as its owner; you work on it there. The system writes the task brief from the ticket and what you give here; put only what the person said or the ticket says into acceptance and constraints, and your own additions into notes. Only from the main conversation or a topic, when the person asks for it.",
    parameters: obj({
      title: str({ minLength: 1, maxLength: 80 }),
      goal: str({ minLength: 1, maxLength: 4000 }),
      ticket: opt(str({ maxLength: 120, description: 'the ticket it is for, e.g. M-12' })),
      repos: opt(
        arr(str({ minLength: 1, maxLength: 200 }), {
          maxItems: 5,
          description: "repository paths; leave out to use the ticket's project repositories",
        }),
      ),
      acceptance: lines({ maxItems: 10 }),
      constraints: lines({ maxItems: 10 }),
      notes: opt(str({ maxLength: 2000 })),
    }),
    effect: 'idempotent',
    async classify(_a, who) {
      const s = await sessionOf(d, who);
      return s && s.kind !== 'task' ? ASKED : NOTHING;
    },
    describe: (a) => tr('ai.card.start_task', { title: a.title }),
    fields: (a) => [
      { label: tr('ai.card.f.goal'), value: a.goal },
      ...(a.ticket ? [{ label: tr('ai.card.f.ticket'), value: a.ticket }] : []),
      ...(a.repos?.length ? [{ label: tr('ai.card.f.repos'), value: a.repos.join('\n') }] : []),
    ],
    run: (a, call) =>
      refusing(async () => {
        const s = await sessionOf(d, call);
        if (!s || s.kind === 'task') return Refused('task.not_here');
        const ticket = a.ticket ? await oneTicket(d, call, a.ticket) : null;
        const { userId, ws } = ownerOf(call);
        const { sessionId } = await acting(d, call, (tx) =>
          createTask(
            tx,
            { userId, workspaceId: ws },
            {
              title: a.title,
              goal: a.goal,
              ticket,
              acceptance: a.acceptance ?? [],
              constraints: a.constraints ?? [],
              repoPaths: a.repos ?? [],
              paths: [],
              aiNotes: a.notes ?? null,
              parentTaskId: null,
            },
          ),
        );
        return {
          text: `Opened the task "${a.title}". It works in its own session on its own computer; the person follows it there. Do not do its work here.`,
          cards: { task_session_id: sessionId },
        };
      }),
  });

const taskStep = (d: WorkToolDeps) =>
  defineAiTool({
    name: TASK_STEP_TOOL,
    version: '1',
    description:
      'In a task: tell the system which step you are on. read = understanding the request, plan = deciding how, code = changing it, self_test = trying it yourself. The person sees it on the task card.',
    parameters: obj({ step: oneOf(AI_TASK_AI_STEPS) }),
    effect: 'read',
    describe: (a) => a.step,
    run: async (a, call) => {
      const s = await sessionOf(d, call);
      if (s?.kind !== 'task') return Refused('task.not_here');
      return { text: `Step: ${a.step}.`, cards: { step: a.step } };
    },
  });

/** 一张单一轮里最多停下来问几次（CC_AI_TASK_ASK_MAX，§16.20.1 U2） */
export const TASK_ASK_MAX = 1;

/** 真的停下来问了：告诉负责人停下了、缺什么（§16.20.1 U10） */
async function tellStopped(d: WorkToolDeps, call: AiToolCall, taskId: string, missing: string) {
  await acting(d, call, async (tx, ctx) => {
    const [t] = await tx
      .select({
        id: tickets.id,
        seqNo: tickets.seqNo,
        title: tickets.title,
        priority: tickets.priority,
      })
      .from(aiTasks)
      .innerJoin(tickets, eq(tickets.id, aiTasks.workItemId))
      .where(eq(aiTasks.id, taskId));
    if (t)
      await tellRoundStopped(tx, ctx, ownerOf(call).userId, {
        ticket: t,
        key: `task_asked:${call.idempotencyKey}`,
        missing,
      });
  });
}

const askPerson = (d: WorkToolDeps) =>
  defineAiTool({
    name: ASK_PERSON_TOOL,
    version: '2',
    description:
      'For something you are not sure about. Give exactly one of default and blocked. default: what you do about it yourself; you are not stopped, go straight on with it, and the person sees it next to the result and can change it. Use this whenever you can judge at all. blocked: you truly cannot go on without the person: access (an account, a verification code, a permission) or only_person (a fact found nowhere else). Then question is only the name of what is missing, a few words in the language of the ticket, such as "test account for the attendance system"; say in why what it is for; end your turn and wait, their answer comes as their next message. In a task you can stop like this once per round: finish everything else first and ask for all of it at once. Offer up to 4 short answers when there are obvious ones. Write question, why, default and options in the language of the ticket, for someone who does not read code.',
    parameters: obj({
      question: str({ minLength: 1, maxLength: 1000 }),
      why: opt(str({ maxLength: 1000 })),
      options: opt(arr(str({ minLength: 1, maxLength: 120 }), { maxItems: 4 })),
      default: opt(str({ minLength: 1, maxLength: 1000 })),
      blocked: opt(oneOf(AI_BLOCKED_ON)),
    }),
    effect: 'read',
    describe: (a) => a.question,
    run: (a, call) =>
      refusing(async () => {
        const chose = a.default ?? null;
        const blocked = a.blocked ?? null;
        if (!chose === !blocked)
          return {
            text: 'Not noted: give exactly one of default (what you do yourself, without stopping) and blocked (you cannot go on without the person).',
          };
        const question = { text: a.question, why: a.why ?? null, options: a.options ?? [] };
        if (chose)
          return {
            text: 'Noted for the person. Go on with your default now; do not stop or wait.',
            cards: { question: { ...question, chose, blocked: null } },
          };
        const s = await sessionOf(d, call);
        if (s?.kind === 'task' && s.taskId) {
          const taskId = s.taskId;
          const asked = await inRead(ctxOf(d, call), (tx) => roundAsks(tx, taskId));
          if (asked.filter((x) => x.question?.blocked).length >= (d.askMax ?? TASK_ASK_MAX))
            return {
              text: 'Not asked: this round already stopped for the person as often as it may. Finish what does not depend on it and hand that in, saying in the summary what is missing. If nothing can be handed in without it, end your turn: the ticket then goes to people with what is missing.',
              cards: { missing: a.question },
            };
          await tellStopped(d, call, taskId, a.question);
        }
        return {
          text: 'Asked. End your turn now; do not guess the answer.',
          cards: { question: { ...question, chose: null, blocked } },
        };
      }),
  });

/** 仓库路径/目录：去掉开头的 ./ 和结尾的 / */
const norm = (p: string) => p.trim().replace(/^\.\//, '').replace(/\/+$/, '');
const under = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b === '';

/** 各个子任务要改的路径有没有碰在一起的：一个是另一个的上级或同一个 */
function overlapOf(parts: { paths: string[] }[]): [string, string] | null {
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++)
      for (const a of parts[i]!.paths.map(norm))
        for (const b of parts[j]!.paths.map(norm)) if (under(a, b) || under(b, a)) return [a, b];
  return null;
}

const splitTask = (d: WorkToolDeps) =>
  defineAiTool({
    name: SPLIT_TASK_TOOL,
    version: '1',
    description:
      'In a task: split the work into sub-tasks that run in parallel, each on its own computer. Each sub-task names the paths (repository/directory) it may change; paths of different sub-tasks must not overlap, otherwise keep that work in this task and do it one after another. End your turn when you have nothing else to do: once they have all stopped, you are told their branches and bring the work together.',
    parameters: obj({
      parts: arr(
        obj({
          title: str({ minLength: 1, maxLength: 80 }),
          goal: str({ minLength: 1, maxLength: 4000 }),
          paths: arr(str({ minLength: 1, maxLength: 300 }), { minItems: 1, maxItems: 10 }),
          acceptance: lines({ maxItems: 10 }),
        }),
        { minItems: 2, maxItems: 5 },
      ),
    }),
    effect: 'idempotent',
    async classify(a, who) {
      if (overlapOf(a.parts)) return NOTHING;
      const s = await sessionOf(d, who);
      return s?.kind === 'task' ? ON_COMPUTER : NOTHING;
    },
    describe: (a) => tr('ai.card.split_task', { count: a.parts.length }),
    fields: (a) => a.parts.map((p) => ({ label: p.title, value: p.paths.map(norm).join('\n') })),
    run: (a, call) =>
      refusing(async () => {
        const both = overlapOf(a.parts);
        if (both)
          return {
            text: `Not done: task.paths_overlap (${both[0]} and ${both[1]}). Work on the same files stays in this task, done one after another; split only parts whose paths do not overlap.`,
          };
        const s = await sessionOf(d, call);
        if (s?.kind !== 'task' || !s.taskId) return Refused('task.not_here');
        const { userId, ws } = ownerOf(call);
        const made = await acting(d, call, async (tx) => {
          const [me] = await tx
            .select({ status: aiTasks.status, kind: aiTasks.kind })
            .from(aiTasks)
            .where(eq(aiTasks.id, s.taskId!));
          // 盲写验收检查的任务只写检查，不拆
          if (me?.status !== 'active' || me.kind === 'acceptance') return null;
          const out: string[] = [];
          for (const p of a.parts)
            out.push(
              (
                await createTask(
                  tx,
                  { userId, workspaceId: ws },
                  {
                    title: p.title,
                    goal: p.goal,
                    ticket: null,
                    acceptance: p.acceptance ?? [],
                    constraints: [],
                    repoPaths: [],
                    paths: p.paths.map(norm),
                    aiNotes: null,
                    parentTaskId: s.taskId,
                  },
                )
              ).sessionId,
            );
          return out;
        });
        if (!made) return Refused('task.not_active');
        return {
          text: `Started ${made.length} sub-tasks, each in its own session on its own computer. Do not change their paths in this task.`,
        };
      }),
  });

/** 本机代码目录的任务先把改动推回目录（AC6-7f）；被拒了告诉模型为什么，不交 */
async function handedIn(d: WorkToolDeps, call: AiToolCall, taskId: string) {
  const refused = (await d.handIn?.run(call, taskId)) ?? [];
  return refused.length
    ? {
        text: `Not handed in: taking your push into the code folder was refused. ${refused.join('; ')}. Fix it, push again, then hand it in again.`,
      }
    : null;
}

/** 工作流 AI 节点的任务交出改动（§16.12 第 4 步）：提交号由系统按 Git 代理的记录取，节点做完、交给机器检查 */
const requestCheckTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: REQUEST_CHECK_TOOL,
    version: '3',
    description:
      "Only in a task that does a workflow's AI step: hand your change to the system's checks. First commit it and push it to the task branch; the system takes the commits it saw pushed, not what you say here. After this the task is closed for changes: the system checks it, and a person reviews it or sends it back to you. Say what caused it, what you changed, how you tried it, and which tests show the bug (repo/path, e.g. web/src/sort.test.ts). In claims, write your explanation for the reviewer one finding per sentence, each with the system checks that will show it: before (the check fails on the code before the change), after (it passes on your change), reversed (it fails again with your change taken back out), tests (the existing tests), build, typecheck. The system matches each sentence to the results of those checks on your commit; a sentence with no check, or whose check does not hold, is shown as not verified. When no code has to change, give no_code instead of changing code: push only new test files that assert the expected behavior (they must pass on the code as it is), list them in repro_tests, and say in summary why nothing has to change. When this step's material has browser_repro and your change is in one of its repos, also give exactly one of browser_repro (steps that show the bug on the page) and no_browser_repro (why it is not checked on a page).",
    parameters: obj({
      root_cause: str({ minLength: 1, maxLength: 4000 }),
      summary: str({ minLength: 1, maxLength: 4000 }),
      verification: str({ minLength: 1, maxLength: 4000 }),
      repro_tests: arr(str({ minLength: 1, maxLength: 400 }), { maxItems: 20 }),
      claims: arr(
        obj({
          text: str({ minLength: 1, maxLength: 1000 }),
          cites: arr(oneOf(AI_CLAIM_CITES), { maxItems: 6 }),
        }),
        { minItems: 1, maxItems: 12 },
      ),
      no_code: opt(
        obj({
          category: oneOf(DIAGNOSIS_CATEGORIES, {
            description:
              'data: wrong business data; config: wrong environment or settings; third_party: another system; by_design: the code does what was asked for; not_reproduced: you followed the report and could not make it happen.',
          }),
          attempts: arr(str({ minLength: 4, maxLength: 1000 }), {
            minItems: 1,
            maxItems: 20,
            description: 'Each step of the report you followed and what you saw.',
          }),
          next_step: opt(
            str({
              maxLength: 1000,
              description: 'What people should do now, e.g. which record or setting to correct.',
            }),
          ),
        }),
      ),
      browser_repro: opt(
        unsafe<TaskPageReproArgs>({
          ...TaskPageReproArgs,
          description:
            'The system runs the same steps on the build before your change and on the build with it: before, they must stop on an expect_text; after, all must pass. Start with goto (a path of the environment, e.g. /#/list) and put a screenshot before and after what there is to see. The environment is shared and not reset between the two runs, so do not assert totals, page counts or which row is first: search or filter down to one certain row, then assert on it. expect_text finds the text anywhere on the page and matches part of it ("#1" is also in "#19"), so say where with in, or use mode equals. A locator is exactly one of role (with name), text, label, css.',
        }),
      ),
      no_browser_repro: opt(
        str({
          minLength: 1,
          maxLength: 300,
          description:
            "Why the change is not checked on a page. The reviewer reads it: one plain sentence in the ticket's language.",
        }),
      ),
    }),
    effect: 'idempotent',
    classify: () => ON_COMPUTER,
    env: (who) => d.handIn?.env(who) ?? Promise.resolve(null),
    describe: (a) => a.summary,
    run: (a, call) =>
      refusing(async () => {
        const s = await sessionOf(d, call);
        if (s?.kind !== 'task' || !s.taskId) return Refused('task.not_here');
        const taskId = s.taskId;
        const refused = await handedIn(d, call, taskId);
        if (refused) return refused;
        const out = await acting(d, call, (tx, ctx) =>
          requestCheck(tx, ctx, taskId, {
            root_cause: a.root_cause,
            summary: a.summary,
            verification: a.verification,
            repro_tests: a.repro_tests,
            claims: a.claims,
            ...(a.no_code ? { diagnosis: a.no_code } : {}),
            ...(a.browser_repro ? { browser_repro: a.browser_repro } : {}),
            ...(a.no_browser_repro ? { no_browser_repro: a.no_browser_repro } : {}),
          }),
        );
        const unused =
          (a.browser_repro || a.no_browser_repro) && !out.browser_repro && !out.no_browser_repro
            ? ' This ticket is not checked on a page; what you gave for that was left out.'
            : '';
        const heads = Object.entries(out.heads).map(([r, h]) => `${r} ${h.slice(0, 12)}`);
        return {
          text: `Handed to the checks: ${heads.join(', ') || 'no code to change'}.${unused} End your turn; do not say it passed.`,
        };
      }),
  });

/** 盲写任务交出验收检查（§16.12 第 2 步）：提交号由系统按 Git 代理的记录取，交了以后才开始改代码 */
const submitAcceptanceTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: SUBMIT_ACCEPTANCE_TOOL,
    version: '1',
    description:
      "Only in a task that writes a ticket's acceptance check: hand in the tests you pushed to this task's branch. They are new test files and nothing else; the system runs them on the code before the change, on the change, and on the change with its code taken back out. Give the files as repo/path (e.g. web/src/__acceptance__/sort.test.ts) and a line the failing run on today's code prints, such as the assertion's expected value. If no test can check this ticket, give cannot with the reason instead. After this the task is closed.",
    parameters: obj({
      tests: opt(arr(str({ minLength: 3, maxLength: 400 }), { minItems: 1, maxItems: 10 })),
      expected_failure: opt(str({ minLength: 1, maxLength: 300 })),
      cannot: opt(str({ minLength: 1, maxLength: 2000 })),
    }),
    effect: 'idempotent',
    classify: () => ON_COMPUTER,
    env: (who) => d.handIn?.env(who) ?? Promise.resolve(null),
    describe: (a) => a.cannot ?? (a.tests ?? []).join(', '),
    run: (a, call) =>
      refusing(async () => {
        const s = await sessionOf(d, call);
        if (s?.kind !== 'task' || !s.taskId) return Refused('task.not_here');
        const taskId = s.taskId;
        if (!a.cannot && !(a.tests?.length && a.expected_failure))
          return Refused('task.acceptance_incomplete');
        const refused = a.cannot ? null : await handedIn(d, call, taskId);
        if (refused) return refused;
        const out = await acting(d, call, (tx, ctx) =>
          submitAcceptance(
            tx,
            ctx,
            taskId,
            a.cannot
              ? { cannot: a.cannot }
              : { tests: a.tests!, expected_failure: a.expected_failure! },
          ),
        );
        const heads = Object.entries(out.heads).map(([r, h]) => `${r} ${h.slice(0, 12)}`);
        return {
          text: a.cannot
            ? 'Noted: no acceptance check for this ticket. End your turn.'
            : `Handed in the acceptance check: ${heads.join(', ')}. End your turn.`,
        };
      }),
  });

/** 代码不在这张单的几个仓库里（§16.20.1 第 35 条）：这张单停下，带着线索换地方重新找 */
const notHereTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: NOT_HERE_TOOL,
    version: '1',
    description:
      'In a task: the code this ticket is about is in none of its repositories. Only when you have looked and nothing there can be changed to fix it, and before you push anything. The ticket stops here and its place is looked for again with what you found; it cannot be used when a person said the place.',
    parameters: obj({
      why: str({ minLength: 1, maxLength: 400, description: 'what you looked at, for a person' }),
      clue: opt(
        str({
          maxLength: 400,
          description: 'what may tell where it is: a service, a page, a name',
        }),
      ),
    }),
    effect: 'idempotent',
    classify: () => ON_COMPUTER,
    describe: (a) => a.why,
    run: (a, call) =>
      refusing(async () => {
        const s = await sessionOf(d, call);
        if (s?.kind !== 'task' || !s.taskId) return Refused('task.not_here');
        const taskId = s.taskId;
        return acting(d, call, async (tx, ctx) => {
          const [t] = await tx.select().from(aiTasks).where(eq(aiTasks.id, taskId));
          if (!t?.workItemId || t.parentTaskId) return Refused('task.not_here');
          if (await pushedThisRound(tx, t))
            return Refused('request.locked, code was pushed already: finish it or ask the person');
          const clue = [a.why, a.clue].filter(Boolean).join(' ');
          const out = await moveByAi(tx, ctx, t.workItemId, clue, d.find ?? DEFAULT_FIND_SETTINGS);
          if (!out)
            return Refused(
              `request.locked, this place was not found by the system: tell the person with ${ASK_PERSON_TOOL} (blocked: only_person)`,
            );
          return {
            text:
              out === 'finding'
                ? 'Noted: the place is looked for again and this task is over. End your turn.'
                : 'Noted: a person is asked where it is and this task is over. End your turn.',
          };
        });
      }),
  });

/** 另一张单已经改了这一处（§16.22 第 25 条）：核对过就合过去，这个任务到此为止 */
const sameAsTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: SAME_AS_TOOL,
    version: '1',
    description:
      'In a task: another ticket, one the task brief names as possibly the same, already changed the very place that has to change here, so its change fixes this too. Read its change first with read_ticket and read_diff. Only before you push anything. The system compares it with what that ticket really changed; when it holds, this ticket goes on with that one and stops here.',
    parameters: obj({
      ticket_no: str({
        minLength: 1,
        maxLength: 40,
        description: 'as the brief has it, like M-126',
      }),
      path: str({ minLength: 1, maxLength: 400, description: 'the file you would change' }),
      line: int({ minimum: 1, description: 'the line in it' }),
      why: str({ minLength: 1, maxLength: 400, description: 'why it is the same, for a person' }),
    }),
    effect: 'idempotent',
    classify: () => ON_COMPUTER,
    describe: (a) => a.why,
    run: (a, call) =>
      refusing(async () => {
        const s = await sessionOf(d, call);
        if (s?.kind !== 'task' || !s.taskId) return Refused('task.not_here');
        const taskId = s.taskId;
        return acting(d, call, async (tx, ctx) => {
          const [t] = await tx.select().from(aiTasks).where(eq(aiTasks.id, taskId));
          if (!t?.workItemId || t.parentTaskId) return Refused('task.not_here');
          if (await pushedThisRound(tx, t))
            return Refused('ticket.merge_closed, code was pushed already: finish it');
          const out = await sameAs(tx, ctx, d.evidenceDir, t.workItemId, a);
          return 'refused' in out
            ? Refused(`ticket.merge_closed, ${out.refused}: go on with the fix`)
            : {
                text: `Noted: this ticket goes on with ${out.no} and this task is over. End your turn.`,
              };
        });
      }),
  });

export const taskTools = (d: WorkToolDeps): AiTool[] => [
  startTask(d),
  taskStep(d),
  askPerson(d),
  splitTask(d),
  requestCheckTool(d),
  submitAcceptanceTool(d),
  notHereTool(d),
  sameAsTool(d),
];
