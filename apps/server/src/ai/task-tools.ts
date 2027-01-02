// AI 同事的任务工具（docs/06 §16.2 D6）：在主对话或话题里开任务、在任务里报做到哪一步、停下来问人、拆子任务。
// 人说过要开就直接开（没说过的先出确认卡），拆子任务直接拆；状态由系统推算，这里没有改状态的工具。
import {
  AI_BLOCKED_ON,
  AI_PLAN_LINES_MAX,
  AI_CLAIM_CITES,
  AI_STEP_STATES,
  AI_STEPS_MAX,
  DELIVERY_NOT_DONE_MAX,
  DIAGNOSIS_CATEGORIES,
  TaskPageReproArgs,
} from '@cloudcraft/core-protocol';
import { arr, bool, int, obj, oneOf, opt, str, unsafe } from '@cloudcraft/durable-session';
import { eq } from 'drizzle-orm';
import { aiTasks, tickets } from '../db/schema/index.ts';
import { roundAsks, stepsOf } from '../repo/ai-task-repo.ts';
import { inRead } from '../service/assistant-tools.ts';
import { requestCheck, submitAcceptance } from '../service/ai-node-service.ts';
import { projectOfSession } from '../repo/ai-session-repo.ts';
import { ApiFailure } from '../service/errors.ts';
import { createTask, pushedThisRound } from '../service/ai-task-service.ts';
import { DEFAULT_FIND_SETTINGS, moveByAi } from '../service/find-code-service.ts';
import { tr } from '../service/i18n.ts';
import { planFirstOn, writePlan } from '../service/plan-service.ts';
import { wantsPlan } from '../service/plan-words.ts';
import { noteOpened } from '../service/opened-item-service.ts';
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
import { agreePlan as agreePlanAction } from '../actions/colleague/plans.ts';
import { runAction } from '../actions/run.ts';
import { viaOf } from './action-tools.ts';
import type { ActionClass } from './guard.ts';
import {
  AGREE_PLAN_TOOL,
  ASK_PERSON_TOOL,
  NOT_HERE_TOOL,
  SAME_AS_TOOL,
  REQUEST_CHECK_TOOL,
  SPLIT_TASK_TOOL,
  START_TASK_TOOL,
  SUBMIT_ACCEPTANCE_TOOL,
  TASK_STEPS_TOOL,
  WRITE_PLAN_TOOL,
} from './task-brief.ts';
import { timed } from './task-steps.ts';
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
    notInTasks: true,
    version: '1',
    description:
      "Open a task for a code change that should land in a repository: a requirement, a bug, or something the person asked for here. The task gets its own session and its own computer, and runs as the person's work, with them as its owner; you work on it there. The system writes the task brief from the ticket and what you give here; put only what the person said or the ticket says into acceptance and constraints, and your own additions into notes. In a project's conversation it is always a task of this project, in its repositories; what belongs to another project is handed there with hand_to_project.",
    parameters: obj({
      title: str({ minLength: 1, maxLength: 80 }),
      goal: str({ minLength: 1, maxLength: 4000 }),
      ticket: opt(str({ maxLength: 120, description: 'the ticket it is for, e.g. M-12' })),
      repos: opt(
        arr(str({ minLength: 1, maxLength: 200 }), {
          maxItems: 5,
          description: 'repository paths; leave out to use the repositories of the project',
        }),
      ),
      acceptance: lines({ maxItems: 10 }),
      constraints: lines({ maxItems: 10 }),
      notes: opt(str({ maxLength: 2000 })),
      plan_first: opt(
        bool({
          description: 'true when the person wants to see a plan before anything is changed',
        }),
      ),
    }),
    needsSaid: true,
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
        const { sessionId, taskId } = await acting(d, call, async (tx, ctx) => {
          const here = await projectOfSession(tx, call.sessionId);
          if (here && ticket && ticket.projectId !== here)
            throw new ApiFailure(409, 'task.other_project');
          if (ticket && (a.plan_first === true || wantsPlan(call.said ?? '')))
            await planFirstOn(tx, ctx, ticket.id, true);
          const made = await createTask(
            tx,
            { userId, workspaceId: ws },
            {
              title: a.title,
              goal: a.goal,
              ticket,
              fromSessionId: call.sessionId,
              projectId: here,
              acceptance: a.acceptance ?? [],
              constraints: a.constraints ?? [],
              repoPaths: a.repos ?? [],
              paths: [],
              aiNotes: a.notes ?? null,
              parentTaskId: null,
              planFirst: a.plan_first === true || wantsPlan(call.said ?? ''),
            },
          );
          await noteOpened(
            tx,
            ws,
            call.sessionId,
            { type: 'task', id: made.taskId },
            { entryId: call.lines?.at(-1)?.entryId },
          );
          return made;
        });
        return {
          text: `Opened the task "${a.title}" (${taskId}). It works in its own session on its own computer; the person follows it there. Do not do its work here. You are told in this conversation when it is finished, stuck or waiting for the person.`,
          cards: { task_session_id: sessionId },
        };
      }),
  });

/** 步骤的标题占一行，前后空格不算不一样 */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

const taskSteps = (d: WorkToolDeps) =>
  defineAiTool({
    name: TASK_STEPS_TOOL,
    inOrder: true,
    version: '1',
    description:
      'In a task: show the person your steps and how far you are. Send the whole list every time, in the order you do them, with the state of each: todo, doing (at most one) or done. Keep the title of a step as it was; steps may be added, dropped or reordered when the work turns out different. Call it when you know the steps, and again when one starts or is done.',
    parameters: obj({
      steps: arr(
        obj({
          title: str({
            minLength: 1,
            maxLength: 60,
            description: 'what gets done, for someone who does not read code, in their language',
          }),
          state: oneOf(AI_STEP_STATES),
        }),
        { minItems: 1, maxItems: AI_STEPS_MAX },
      ),
    }),
    effect: 'read',
    describe: (a) => a.steps.find((s) => s.state === 'doing')?.title ?? '',
    run: (a, call) =>
      refusing(async () => {
        const s = await sessionOf(d, call);
        if (s?.kind !== 'task') return Refused('task.not_here');
        const steps = a.steps.map((x) => ({ ...x, title: oneLine(x.title) }));
        if (steps.some((x) => !x.title) || new Set(steps.map((x) => x.title)).size < steps.length)
          return { text: 'Not noted: every step needs a title of its own.' };
        if (steps.filter((x) => x.state === 'doing').length > 1)
          return { text: 'Not noted: at most one step is doing at a time.' };
        const had = await inRead(ctxOf(d, call), (tx) => stepsOf(tx, call.sessionId));
        return {
          text: `Noted: ${steps.filter((x) => x.state === 'done').length} of ${steps.length} done.`,
          cards: { steps: timed(had, steps, Date.now()) },
        };
      }),
  });

/** 一张单一轮里最多停下来问几次（CC_AI_TASK_ASK_MAX，§16.20.1 U2） */
export const TASK_ASK_MAX = 1;

/** 真的停下来问了：告诉负责人停下了、缺什么（§16.20.1 U10） */
async function tellStopped(d: WorkToolDeps, call: AiToolCall, taskId: string, missing: string) {
  await acting(d, call, async (tx, ctx) => {
    const [t] = await tx
      .select({
        id: tickets.id,
        no: tickets.no,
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
    inOrder: true,
    version: '4',
    description:
      'For something you are not sure about. Give exactly one of default and blocked. default: what you do about it yourself; you are not stopped, go straight on with it, and the person sees it next to the result and can change it. A request that leaves things open is normal: settle each thing that can be seen in the result this way, and do not stop for it, unless the instructions of this step tell you to ask people about it. Stop only when two readings give entirely different things, or a wrong choice is hard to take back. blocked: you cannot go on without the person: access (an account, a verification code, a permission) or only_person (a fact found nowhere else, or something those instructions leave to people). Then question is only the name of what is missing, a few words in the language of the ticket, such as "test account for the attendance system"; say in why what it is for; end your turn and wait, their answer comes as their next message. In a task you can stop like this once per round: finish everything else first and ask for all of it at once. Offer up to 4 short answers when there are obvious ones. Write question, why, default and options in the language of the ticket, for someone who does not read code.',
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
                    fromSessionId: call.sessionId,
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
    version: '5',
    description:
      "Only in a workflow's AI step: hand your change to the system's checks; this closes the task. Push first: only commits on the task branch count. repro_tests: tests that show the bug, as repo/path. claims: for the reviewer, one finding per sentence, with the checks that show it: before (fails on the old code), after (passes on your change), reversed (fails with it taken out), tests (existing), build, typecheck; if they do not hold it shows as not verified. no_code: no code has to change: push only new tests of the expected behavior that pass as it is, list them in repro_tests, say why in summary. not_done: what was asked and is not done, or not tested, a sentence each. With browser_repro in this step's material, give exactly one of browser_repro and no_browser_repro.",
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
      not_done: opt(
        arr(str({ minLength: 1, maxLength: 200 }), { maxItems: DELIVERY_NOT_DONE_MAX }),
      ),
      no_code: opt(
        obj({
          category: oneOf(DIAGNOSIS_CATEGORIES, {
            description:
              'by_design: it does what was asked for; not_reproduced: you followed the report, it did not happen',
          }),
          attempts: arr(str({ minLength: 4, maxLength: 1000 }), {
            minItems: 1,
            maxItems: 20,
            description: 'each step you took and what you saw',
          }),
          next_step: opt(
            str({
              maxLength: 1000,
              description: 'what people should do',
            }),
          ),
        }),
      ),
      browser_repro: opt(
        unsafe<TaskPageReproArgs>({
          ...TaskPageReproArgs,
          description:
            'Steps that show the bug on the page: without your change they stop on an expect_text, with it all pass. Screenshot it before and after. The environment is shared: assert on one row you filtered down to, not on totals, page counts or the first row. expect_text matches part of any text (#1 is in #19): narrow it with in, or mode equals. A locator: role + name, text, label or css; nth is from 0.',
        }),
      ),
      no_browser_repro: opt(
        str({
          minLength: 1,
          maxLength: 300,
          description: "one plain sentence, in the ticket's language",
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
            not_done: a.not_done ?? [],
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

/** 「写验收测试」的任务交出测试（§16.12 第 2 步）：提交号由系统按 Git 代理的记录取，交了以后才开始改代码 */
const submitAcceptanceTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: SUBMIT_ACCEPTANCE_TOOL,
    version: '1',
    description:
      "Only in a task that writes a ticket's acceptance tests: hand in the tests you pushed to this task's branch. They are new test files and nothing else; the system runs them on the code before the change, on the change, and on the change with its code taken back out. Give the files as repo/path (e.g. web/src/__acceptance__/sort.test.ts) and a line the failing run on today's code prints, such as the assertion's expected value. If no test can check this ticket, give cannot with the reason instead. After this the task is closed.",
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

const planLines = (minItems = 0) =>
  arr(str({ minLength: 1, maxLength: 300 }), { minItems, maxItems: AI_PLAN_LINES_MAX });
const planText = () => str({ minLength: 1, maxLength: 200 });

/** 先看计划（docs/10 §17.15 第 16、17 条）：AI 写一版，改了再写一版 */
const writePlanTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: WRITE_PLAN_TOOL,
    inOrder: true,
    version: '1',
    description:
      'In a task, when they want a plan first: what you will do, leave out, how to tell it is done, what changes where. Replaces the last one. In plain words. Then end your turn.',
    parameters: obj({
      steps: planLines(1),
      not_doing: planLines(),
      done_when: planLines(1),
      touches: arr(obj({ where: planText(), what: planText() }), { maxItems: AI_PLAN_LINES_MAX }),
    }),
    effect: 'idempotent',
    classify: () => NOTHING,
    describe: (a) => a.steps[0] ?? '',
    run: (a, call) =>
      refusing(async () => {
        const s = await sessionOf(d, call);
        if (s?.kind !== 'task' || !s.taskId) return Refused('task.not_here');
        const taskId = s.taskId;
        const plan = await acting(d, call, (tx, ctx) => writePlan(tx, ctx, taskId, a));
        return {
          text: `The person sees the plan now, as version ${plan.version}. Nothing can be changed until they agree. End your turn; do not ask them again in words.`,
        };
      }),
  });

/** 人在任务里说了「就按这个做」：和页面按钮是同一个操作；AI 自己不能替他点，审查要认得出是他说的 */
const agreePlanTool = (d: WorkToolDeps) =>
  defineAiTool({
    name: AGREE_PLAN_TOOL,
    version: '1',
    description:
      'In a task: the person just said to go ahead with your plan; a question is not that.',
    parameters: obj({
      version: int({ minimum: 1 }),
    }),
    does: () => agreePlanAction.id,
    needsSaid: true,
    needsSource: true,
    needsTurn: true,
    effect: 'idempotent',
    classify: () => ({ tier: 'workspace', asked: true }),
    describe: () => tr('action.task.agree_plan.title'),
    run: (a, call) =>
      refusing(async () => {
        const s = await sessionOf(d, call);
        if (s?.kind !== 'task' || !s.taskId) return Refused('task.not_here');
        const args = { task: s.taskId, version: a.version };
        const { result } = await runAction(d, ownerOf(call), agreePlanAction, args, viaOf(call));
        return result.next === 'tests_first'
          ? {
              text: 'Agreed. The acceptance tests are written first, in a task of their own; you are told when to go on. End your turn.',
            }
          : { text: 'Agreed. Do the work now, following the plan.' };
      }),
  });

export const taskTools = (d: WorkToolDeps): AiTool[] => [
  startTask(d),
  taskSteps(d),
  writePlanTool(d),
  agreePlanTool(d),
  askPerson(d),
  splitTask(d),
  requestCheckTool(d),
  submitAcceptanceTool(d),
  notHereTool(d),
  sameAsTool(d),
];
