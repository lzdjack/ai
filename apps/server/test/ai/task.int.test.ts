// AI 同事的任务（docs/06 §16.2 D6）：在项目对话里开任务要先出确认卡，批准后建出任务会话，系统拼的任务单是它的第一条
// 输入；同一张单同时只有一个在做的顶层任务；任务状态由系统按记录推算（在问你、进行中、可能卡住、已停止、接着做）；
// 拆子任务时路径重叠的退回，不重叠的直接各开一个；别的空间的人看不到。工作进程是正式代码，模型是假的。
import crypto from 'node:crypto';
import os from 'node:os';
import type { AiCommand, AiSessionDetail } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { WorkToolDeps } from '../../src/ai/as-owner.ts';
import { computerTools } from '../../src/ai/computer-tools.ts';
import { coreTools } from '../../src/ai/core-tools.ts';
import { layoutTools } from '../../src/ai/layout-tools.ts';
import { logTools } from '../../src/ai/log-tools.ts';
import { recallTools } from '../../src/ai/recall-tools.ts';
import { routineTools } from '../../src/ai/routine-tools.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { taskTools } from '../../src/ai/task-tools.ts';
import { forTask, type AiTool } from '../../src/ai/tools.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { assignUserSeq } from '../../src/repo/account-repo.ts';
import { NotFoundError } from '../../src/db/write.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  decideAiCard,
  listAiSessions,
  openProjectSession,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import { readAiTask } from '../../src/service/ai-task-service.ts';
import { tr } from '../../src/service/i18n.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testSources, type Space } from '../fixtures.ts';
import { asked, scriptedModel, SUMMARY, testTools, type Script } from './model.ts';
import { outsideWorld } from './seed.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
let S: Space;
let A: Who;
let O: Who;
let worker: AiWorker;
let workerDb: Db;
let notes: Notifications;
const errors: unknown[] = [];

/** 个人 AI 同事的整套工具，和 main.ts 装的一样（pi-durable 之外的 start_topic 由 drive.ts 自己加） */
const everyTool = (d: WorkToolDeps): AiTool[] => [
  ...workTools(d),
  ...layoutTools(d, 2000),
  ...taskTools(d),
  ...routineTools(d, () => []),
  ...recallTools(d, 0),
  ...logTools(d, { maxHours: 1, perRound: 1, maxItems: 1 }),
  ...computerTools(d.db),
];
/** 任务会话不给的（§16.24.1 第 3 条） */
const HIDDEN = [
  'start_topic',
  'start_task',
  'create_routine',
  'post_result',
  'draft_layout',
  'save_layout',
  'teach',
  'remember',
  'suggest_skill',
  'setup_status',
  'ticket_stats',
  'list_releases',
  'intake_status',
  'find_attention',
  'send_back',
  'tell_bot',
  'new_ticket',
];
const ticketId = crypto.randomUUID();
let release: () => void = () => {};

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  await outsideWorld(su);
  S = await seedSpace(db, 'task');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  const other = await seedSpace(db, 'task-other');
  O = { userId: other.userId, workspaceId: other.workspaceId };
  const q = (sql: string, v: unknown[]) => su.query(sql, v);
  await q(
    `insert into tickets (id, workspace_id, project_id, title, status, seq_no, repro_steps)
     values ($1, $2, $3, 'Login button does nothing', 'pending', 7, '{Open /login,Click Sign in}')`,
    [ticketId, S.workspaceId, S.projectId],
  );
  // 这张单所在项目的仓库：开任务时没点名仓库就用它
  const repo = await q(
    `insert into repos (workspace_id, path, clone_url, default_branch)
     values ($1, 'demo/web', 'https://git.example/demo/web.git', 'main') returning id`,
    [S.workspaceId],
  );
  await q(`insert into repo_targets (workspace_id, project_id, repo_id) values ($1, $2, $3)`, [
    S.workspaceId,
    S.projectId,
    repo.rows[0].id,
  ]);
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  worker = await start();
});
const start = () =>
  startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools: [
      ...everyTool({
        db: workerDb,
        vault: localVault(workerDb, testSources(), undefined),
        plugins: undefined,
        evidenceDir: os.tmpdir(),
      }),
      ...testTools(workerDb, 'worker', {
        hold: new Promise<void>((r) => (release = r)),
      }),
    ],
    reviewer: null,
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
afterEach(() => {
  expect(errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  await worker.stop(1000);
  await notes.close();
  await workerDb.close();
  await db.pool.end();
  await su.end();
  await t.drop();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(
  what: string,
  get: () => Promise<T | undefined | false | null>,
  ms = 15_000,
) {
  for (const end = Date.now() + ms; ; await wait(20)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}

let n = 0;
const command = (c: Record<string, unknown>) =>
  aiCommand(db, A, { ...c, client_msg_id: `t${++n}` } as AiCommand, waker);
const say = (sessionId: string, script: Script) =>
  command({ type: 'send', session_id: sessionId, mode: 'auto', text: JSON.stringify(script) });
const read = (id: string) => readAiSession(db, A, id, {});
/** 回合答完（最后说了这句）、没在等活 */
const settled = (id: string, said: string) =>
  until(`the answer ${said}`, async () => {
    const d = await read(id);
    const last = d.items.findLast((x) => x.kind === 'assistant' && x.text);
    return !d.turn && !d.queued.length && last?.text === said && d;
  });
const approve = async (id: string) => {
  const card = await until('a card', async () => {
    const d = await read(id);
    return d.turn?.state === 'waiting' && d.approvals[0];
  });
  await decideAiCard(db, A, card.id, { decision: 'approved' }, 'pc', waker);
  return card;
};
const lastAsked = () => asked.at(-1)!.messages.join('\n');
const toolsOf = (d: AiSessionDetail, name: string) =>
  d.items.filter((x) => x.kind === 'tool' && x.tool?.name === name);
/** 要动手的事在项目的对话里说；全局 AI 里没有开任务（global.int.test.ts） */
const talk = async () => (await openProjectSession(db, A, S.projectId)).id;
const startTask = (args: Record<string, string | string[]>): Script => ({
  calls: [[{ name: 'start_task', args }]],
  say: 'started',
});

describe('AI 同事的任务', () => {
  let taskSession = '';

  it('在项目对话里开任务：先出卡，批准后建出任务会话，任务单是第一条；同一张单不能再开一个', async () => {
    const m = await talk();
    await say(
      m,
      startTask({
        title: 'Fix the login button',
        goal: 'Clicking Sign in logs the person in',
        ticket: 'M-7',
        acceptance: ['Sign in works on Safari'],
        notes: 'Probably the click handler',
      }),
    );
    const card = await approve(m);
    expect(card).toMatchObject({ description: '开任务：Fix the login button', tier: 'workspace' });
    expect(card.fields).toContainEqual({ label: '来源', value: 'M-7' });
    const d = await settled(m, 'started');
    taskSession = toolsOf(d, 'start_task')[0]!.task_session_id!;
    expect(taskSession).toBeTruthy();
    // 负责人的会话列表要马上多出它：用户级事件经提交后的中继编号（ai.user），编号函数看得到这一行
    expect(await assignUserSeq(db.orm)).toContainEqual({
      workspace_id: A.workspaceId,
      user_id: A.userId,
    });
    const created = await su.query(
      `select user_seq from user_changes where kind = 'session_created' and ref_id = $1`,
      [taskSession],
    );
    expect(created.rows).toEqual([{ user_seq: expect.anything() }]);

    // 任务会话：负责人是开它的人；任务单从单子上抄复现步骤、仓库用项目的，AI 补充的单独放
    const t1 = await settled(taskSession, SUMMARY);
    expect(t1.session).toMatchObject({ kind: 'task', title: 'Fix the login button' });
    expect(t1.items[0]).toMatchObject({
      kind: 'brief',
      brief: {
        goal: 'Clicking Sign in logs the person in',
        work_item: { id: ticketId, no: 'M-7', kind: 'bug' },
        repro: '1. Open /login\n2. Click Sign in',
        acceptance: ['Sign in works on Safari'],
        repos: [{ path: 'demo/web', default_branch: 'main' }],
        ai_notes: 'Probably the click handler',
        parent_task_id: null,
      },
    });
    // 一轮做完、没在等活：交回给人了
    expect(t1.session.task).toMatchObject({ state: 'asking', steps: [], children: 0 });
    expect(t1.session.task!.owner_name).toBeTruthy();
    const listed = (await listAiSessions(db, A)).items.find((x) => x.id === taskSession);
    expect(listed?.task?.state).toBe('asking');

    // 单一写者：同一张单再开一个，卡批准了也开不出来
    await say(m, { ...startTask({ title: 'Again', goal: 'again', ticket: 'M-7' }), say: 'again' });
    await approve(m);
    await settled(m, 'again');
    expect(lastAsked()).toContain('task.single_writer');
    const tasks = (await listAiSessions(db, A)).items.filter((x) => x.kind === 'task');
    expect(tasks).toHaveLength(1);
  });

  it('任务会话看不到用不到的 17 个工具（§16.24），项目对话一个不少；模型照样去调也做不成', async () => {
    const offered = async (id: string, said: string) => {
      await say(id, { calls: [], say: said });
      await settled(id, said);
      return asked.at(-1)!.tools;
    };
    const m = await talk();
    const all = await offered(m, 'main tools');
    expect(all).toEqual(expect.arrayContaining(HIDDEN));

    const before = await su.query('select count(*)::int as n from ticket_requests');
    await say(taskSession, {
      calls: [
        [{ name: 'start_task', args: { title: 'Nested', goal: 'no' } }],
        // 建了会自己开修，一张接一张停不下来
        [{ name: 'new_ticket', args: { text: '顺手发现的另一个问题' } }],
        // 换「做操作」的名字也绕不过去，找也找不到
        [{ name: 'find_action', args: { text: '打回' } }],
        [
          {
            name: 'do_action',
            args: { action: 'item.send_back', arguments: { item: 'M-1', comment: '不行' } },
          },
        ],
      ],
      say: 'tried',
    });
    const d = await settled(taskSession, 'tried');
    expect(d.approvals).toEqual([]);
    expect(lastAsked()).toContain('Tool start_task is not available');
    expect(lastAsked()).toContain('Tool new_ticket is not available');
    expect(lastAsked()).toContain('toolResult: Nothing found.');
    expect(lastAsked()).toContain('Not done: task.not_here');
    expect((await listAiSessions(db, A)).items.filter((x) => x.kind === 'task')).toHaveLength(1);
    expect((await su.query('select count(*)::int as n from ticket_requests')).rows).toEqual(
      before.rows,
    );
    const inTask = all.filter((x) => !HIDDEN.includes(x));
    expect(asked.at(-1)!.tools).toEqual(inTask);
    // 两种会话互不影响
    expect(await offered(m, 'main again')).toEqual(all);

    // 换一个进程接着：列表一样，也没有重写过
    const stored = async () =>
      (
        await su.query(
          `select r.document_id, r.seq, r.content::text from ai_record_document_revisions r
           join ai_sessions s on s.durable_session_id = r.durable_session_id
           where s.id = $1 and r.content::text like '%modelTools%' order by r.seq`,
          [taskSession],
        )
      ).rows;
    const kept = await stored();
    expect(kept.length).toBeGreaterThan(0);
    await worker.stop(1000);
    worker = await start();
    expect(await offered(taskSession, 'reopened')).toEqual(inTask);
    expect(await stored()).toEqual(kept);
  });

  it('工具说明有长度上限（§16.24.1 第 6 条）：超了先改那一条，再加长', () => {
    const size = (x: AiTool) =>
      x.name.length + x.description.length + JSON.stringify(x.parameters).length;
    const tools = [
      ...coreTools(() => Promise.reject(new Error('not run'))),
      ...everyTool({ plugins: {} } as WorkToolDeps),
    ];
    expect(tools.filter((x) => size(x) > 4096).map((x) => `${x.name} ${size(x)}`)).toEqual([]);
    const inTask = tools.filter(forTask);
    expect(
      tools
        .filter((x) => !forTask(x))
        .map((x) => x.name)
        .sort(),
    ).toEqual([...HIDDEN].sort());
    expect(inTask.reduce((n, x) => n + size(x), 0)).toBeLessThanOrEqual(26_000);
  });

  const steps = (...states: string[]) =>
    states.map((state, i) => ({ title: `Step ${i + 1}`, state }));

  it('状态由系统推算：列步骤、问人、进行中、可能卡住、已停止、接着做', async () => {
    await say(taskSession, {
      calls: [
        [{ name: 'task_steps', args: { steps: steps('doing', 'todo') } }],
        [{ name: 'task_steps', args: { steps: steps('done', 'doing') } }],
        // 退回的不算，界面上还是上一次的
        [{ name: 'task_steps', args: { steps: steps('doing', 'doing') } }],
        [{ name: 'task_steps', args: { steps: [...steps('todo'), ...steps('done')] } }],
        [
          {
            name: 'ask_person',
            args: {
              question: 'Keep the old button style?',
              options: ['Yes', 'No'],
              blocked: 'only_person',
            },
          },
        ],
      ],
      say: 'asked',
    });
    let d = await settled(taskSession, 'asked');
    const now = [
      { title: 'Step 1', state: 'done', ms: expect.any(Number) },
      { title: 'Step 2', state: 'doing', ms: null },
    ];
    expect(d.session.task).toMatchObject({ state: 'asking', steps: now });
    expect(lastAsked()).toContain('at most one step is doing');
    expect(lastAsked()).toContain('a title of its own');
    expect(toolsOf(d, 'ask_person')[0]!.question).toEqual({
      text: 'Keep the old button style?',
      why: null,
      options: ['Yes', 'No'],
      chose: null,
      blocked: 'only_person',
    });
    expect(toolsOf(d, 'task_steps').map((x) => x.steps ?? null)).toEqual([
      expect.anything(),
      now,
      null,
      null,
    ]);

    // 在跑：一个慢的工具停在那里；超过 10 分钟没有新活动算可能卡住，有新活动变回进行中
    await say(taskSession, { calls: [['slow']], say: 'done' });
    d = await until('running', async () => {
      const x = await read(taskSession);
      return x.turn?.state === 'running' && x.session.task?.state === 'running' && x;
    });
    // 工具真正开始时系统还会记一次活动，可能正好盖掉这里改旧的时间：盖掉了就再改一次
    await until('stuck', async () => {
      await su.query(
        `update ai_tasks set last_activity_at = now() - interval '11 minutes' where session_id = $1`,
        [taskSession],
      );
      return (await read(taskSession)).session.task?.state === 'stuck';
    });

    // 停止：已停止，记下几点停的；接着做又回到在跑
    await command({ type: 'stop', session_id: taskSession, turn_id: d.turn!.id });
    d = await until('stopped', async () => {
      const x = await read(taskSession);
      return x.session.task?.state === 'stopped' && x;
    });
    expect(d.session.task!.stopped_at).toBeTruthy();
    release();
    await say(taskSession, { calls: [], say: 'going on' });
    // 回复先落库、回合后结束：等回合结束再看状态
    d = await until('picked up again', async () => {
      const x = await read(taskSession);
      return !x.turn && x.items.some((i) => i.kind === 'assistant' && i.text === 'going on') && x;
    });
    expect(d.session.task?.state).toBe('asking');
  });

  it('拆子任务：路径重叠的退回、不出卡；不重叠的直接各开一个，沿用单子和仓库', async () => {
    const part = (title: string, paths: string[]) => ({ title, goal: `do ${title}`, paths });
    await say(taskSession, {
      calls: [
        [
          {
            name: 'split_task',
            args: { parts: [part('a', ['demo/web/src']), part('b', ['./demo/web/src/login/'])] },
          },
        ],
      ],
      say: 'overlap',
    });
    let d = await settled(taskSession, 'overlap');
    expect(d.approvals).toEqual([]);
    expect(lastAsked()).toContain('task.paths_overlap (demo/web/src and demo/web/src/login)');

    await say(taskSession, {
      calls: [
        [
          {
            name: 'split_task',
            args: { parts: [part('api', ['demo/web/api']), part('ui', ['demo/web/ui'])] },
          },
        ],
      ],
      say: 'split',
    });
    d = await settled(taskSession, 'split');
    expect(d.approvals).toEqual([]);
    expect(d.session.task?.children).toBe(2);

    const detail = await readAiTask(db, A, taskSession);
    expect(detail.subtasks.map((x) => x.title)).toEqual(['api', 'ui']);
    expect(detail.brief?.work_item?.no).toBe('M-7');
    expect(detail).toMatchObject({ changes: [], checks_run: false, computer: null });
    const child = await settled(detail.subtasks[0]!.session_id, SUMMARY);
    expect(child.items[0]!.brief).toMatchObject({
      paths: ['demo/web/api'],
      // 对话里开的任务、它拆出来的：照出厂的说明，任务单上看得到
      how: tr('workflow.node.fix.instructions'),
      parent_task_id: detail.task.id,
      work_item: { no: 'M-7' },
      repos: [{ path: 'demo/web' }],
    });
    expect(child.session.task).toMatchObject({ parent_task_id: detail.task.id });
  });

  it('别的空间的人看不到任务', async () => {
    await expect(readAiTask(db, O, taskSession)).rejects.toBeInstanceOf(NotFoundError);
    expect((await listAiSessions(db, O)).items.some((x) => x.kind === 'task')).toBe(false);
  });
});
