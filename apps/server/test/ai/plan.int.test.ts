// 先看计划由系统拦住（docs/10 §17.15 第 25～28 条）：说过的，没点头以前 AI 的工具、接口、服务、流程都改不了代码；点头有按钮、
// 在任务里说、在主对话里说三条路，都是同一个操作。服务、工作进程、定时器是正式代码，模型照剧本，执行器那一步由测试写回。
import crypto from 'node:crypto';
import os from 'node:os';
import {
  RUNNER_PATHS,
  type AiCommand,
  type AiTaskDetail,
  type CodeSourceConnector,
  type HeartbeatResponse,
  type StepAssignment,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { agreePlan, planFirst } from '../../src/actions/colleague/plans.ts';
import type { Action } from '../../src/actions/define.ts';
import { mergeTask } from '../../src/actions/colleague/tasks.ts';
import { runAction } from '../../src/actions/run.ts';
import { computerTools } from '../../src/ai/computer-tools.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { taskTools } from '../../src/ai/task-tools.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  listAiSessions,
  readAiSession,
} from '../../src/service/ai-colleague-service.ts';
import { requestCheck } from '../../src/service/ai-node-service.ts';
import { createTask, readAiTask } from '../../src/service/ai-task-service.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { runMerges } from '../../src/service/merge-service.ts';
import { itemStates } from '../../src/service/opened-item-service.ts';
import { issueEnrollToken } from '../../src/service/runner-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { startSysLoop, type SysLoop } from '../../src/sys.ts';
import * as aiStep from '../ai-step.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testAccounts, testSources, type Space } from '../fixtures.ts';
import { runnerKeys, viaGitProxy } from '../runner-rpc.ts';
import { asked, onText, scriptedModel, type Script } from './model.ts';
import { outsideWorld } from './seed.ts';

const fake = {
  manifest: {
    id: 'connector-fake-plan',
    name: 'Fake',
    category: 'code_source',
    configSchema: {} as never,
    authSchema: {} as never,
  },
  verify: async () => ({
    ok: true,
    latency_ms: 1,
    identity: '@bot',
    scopes: [],
    has_merge_perm: false,
    visible_repo_count: 1,
  }),
  listRepos: async () => ({ items: [], has_more: false }),
  getRepo: async (_c: unknown, _k: unknown, id: string) => ({
    remote_id: id,
    path: 'demo/web',
    name: 'web',
    description: null,
    default_branch: 'main',
    clone_url: 'http://git.test/demo/web.git',
    web_url: null,
  }),
  readFile: async (_c: unknown, _k: unknown, _id: string, p: string) =>
    ({
      'package.json': JSON.stringify({
        scripts: { build: 'vite build' },
        devDependencies: { vite: '8', vitest: '5', typescript: '6' },
      }),
      'pnpm-lock.yaml': 'x',
      'tsconfig.json': '{}',
    })[p] ?? null,
  listBranches: async () => [],
  branchHead: async () => null,
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer x' }),
} as unknown as CodeSourceConnector;

const PLAN = {
  steps: ['导出的表格加一列部门', '页面上的列表也加上'],
  not_doing: ['历史报表不补这一列'],
  done_when: ['导出来能看到每个人的部门'],
  touches: [{ where: '报表页', what: '列表多一列' }],
};
const write = (steps = PLAN.steps) => ({ name: 'write_plan', args: { ...PLAN, steps } });
/** 系统投进来的话：要先看计划的就写一份，其余的只应一声 */
onText.script = (text) =>
  text.includes('The person wants to see a plan')
    ? { calls: [[write()]], say: 'plan written' }
    : { calls: [], say: 'heard' };

let t: TestDb;
let db: Db;
let workerDb: Db;
let su: pg.Client;
let waker: AiWaker;
let notes: Notifications;
let worker: AiWorker;
let sys: SysLoop;
let server: ReturnType<typeof buildApp>;
let A: Space;
let auth = '';
let runnerAuth = '';
const errors: unknown[] = [];
const { settings } = testAccounts();
const sources = testSources(new Map([['connector-fake-plan', fake]]));
const rpc = viaGitProxy({ query: (q, v) => su.query(q, v) });

async function call(method: string, url: string, payload?: unknown, authorization = auth) {
  const headers: Record<string, string> = { authorization };
  if (method !== 'GET') headers['idempotency-key'] = crypto.randomUUID();
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers,
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, get: () => Promise<T | undefined | false | null>) {
  for (const end = Date.now() + 20_000; ; await wait(30)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 12 });
  workerDb = createDb(`${t.appUrl}?application_name=plan-worker`, { max: 16 });
  waker = aiWaker(db);
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  const pool = new pg.Pool({ connectionString: t.superUrl, max: 1 });
  await outsideWorld(pool);
  await pool.end();
  A = await seedSpace(db, 'plan');
  auth = `Bearer ${signAccessToken(settings, A.userId)}`;
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    evidenceDir: os.tmpdir(),
  });
  await server.ready();
  notes = notifications(workerDb);
  const deps = {
    db: workerDb,
    vault: localVault(workerDb, sources, undefined),
    plugins: undefined,
    evidenceDir: os.tmpdir(),
  };
  worker = await startAiWorker({
    db: workerDb,
    settings: {
      ...AI_WORKER_DEFAULTS,
      pollMs: 60,
      modelRetryMs: 50,
      failureBackoffMs: 100,
      taskResumeMax: 1000,
    },
    name: 'plan-worker',
    notifications: notes,
    tools: [...workTools(deps), ...taskTools(deps), ...computerTools(workerDb)],
    // 审查只看人的原话：说了就按这个做才算
    reviewer: async (o) => ({ allow: /就按这个做|开个任务/.test(o.words), reason: '没说过' }),
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
  });
  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake-plan',
    name: 'Fake',
    config: {},
    credential: { token: 'tok-plan' },
  });
  const att = await call('POST', `${ws()}/repos/batch-attach`, {
    connector_id: conn.body.id,
    remote_ids: ['21'],
  });
  await call('PATCH', `${ws()}/repos/${(att.body.items as { id: string }[])[0]!.id}`, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });
  const { token } = await withWorkspaceTx(db, A, (tx, ctx) =>
    issueEnrollToken(tx, ctx, { name: 'plan-bot', roles: ['bot'] }),
  );
  const keys = runnerKeys('bot_exec');
  const reg = await call(
    'POST',
    RUNNER_PATHS.registerRunner,
    { enroll_token: token, ...keys.fields },
    '',
  );
  runnerAuth = `Runner ${reg.body.runner_id as string}:${keys.secret}`;
}, 60_000);
afterEach(() => {
  expect(errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  await sys?.stop();
  await worker?.stop(1000);
  await notes?.close();
  await server?.close();
  await su?.end();
  await workerDb?.close();
  await db?.close();
  await t?.drop();
});

let n = 0;
/** 对一个会话说一句；剧本后面跟着人说的话，系统认的是这句话 */
const say = (sessionId: string, words: string, script: Script) =>
  aiCommand(
    db,
    A,
    {
      type: 'send',
      session_id: sessionId,
      mode: 'auto',
      text: `${JSON.stringify(script)}\n\n${words}`,
      client_msg_id: `p${++n}`,
    } as AiCommand,
    waker,
  );
const settled = (id: string, said: string) =>
  until(`the answer ${said}`, async () => {
    const d = await readAiSession(db, A, id, {});
    const last = d.items.findLast((x) => x.kind === 'assistant' && x.text);
    return !d.turn && !d.queued.length && last?.text === said && d;
  });
const detail = (sessionId: string) => readAiTask(db, A, sessionId);
const planned = (sessionId: string, version = 1) =>
  until(`version ${version} of the plan`, async () => {
    const d = await detail(sessionId);
    return d.plan?.version === version && d.task.state === 'asking' && d;
  });
const ask = (a: Action, args: Record<string, unknown>) =>
  runAction(
    { db, vault: localVault(db, sources, undefined) },
    { userId: A.userId, ws: A.workspaceId },
    a,
    args,
    { key: crypto.randomUUID(), clientSource: 'pc_ui' },
  );
const failing = (p: Promise<unknown>) =>
  p.then(
    () => 'it worked',
    (e: { code?: string }) => e.code ?? String(e),
  );
const agreeOnPage = (sessionId: string, version: number, authorization = auth) =>
  call('POST', `${ws()}/ai/sessions/${sessionId}/plan/agree`, { version }, authorization);

/** 没有单号的任务 */
const task = (title: string, planFirst: boolean) =>
  withWorkspaceTx(db, A, (tx) =>
    createTask(tx, A, {
      title,
      goal: '导出的报表加一列部门',
      ticket: null,
      acceptance: [],
      constraints: [],
      repoPaths: ['demo/web'],
      paths: [],
      aiNotes: null,
      parentTaskId: null,
      planFirst,
    }),
  );
/** 提一个问题，走到第一个 AI 节点 */
async function reported(text: string) {
  const created = await call('POST', `${ws()}/requests`, {
    text,
    fields: { project_id: A.projectId, title: '导出加一列' },
  });
  expect(created.status).toBe(201);
  const ticketId = (created.body.ticket as { id: string }).id;
  const flow = await su.query<{ f: string }>(
    'select flow_instance_id as f from rounds where ticket_id = $1',
    [ticketId],
  );
  const flowId = flow.rows[0]!.f;
  await prepared(flowId);
  return { ticketId, flowId, requestId: created.body.id as string };
}
async function prepared(flowId: string) {
  const prep = await until('the prepare step', async () => {
    const hb = (await rpc(server, runnerAuth, 'heartbeatAndPoll', { free_slots: 8, leases: [] }))
      .body as unknown as HeartbeatResponse;
    return hb.assigned.find((s: StepAssignment) => s.flow_instance_id === flowId);
  });
  const done = await rpc(server, runnerAuth, 'completeRoundStep', {
    work_item_id: prep.work_item_id,
    lease_token: prep.lease_token,
    fence: prep.fence,
    outcome: 'done',
    output: { branch: prep.config.branch },
  });
  expect(done.status).toBe(200);
}
const flagOf = async (ticketId: string) =>
  (
    await su.query<{ on: boolean }>('select plan_first as on from tickets where id = $1', [
      ticketId,
    ])
  ).rows[0]!.on;

const one = { repro_tests: [], claims: [{ text: '好了', cites: ['build' as const] }] };
const CHECK = { root_cause: '少一列', summary: '加上了', verification: '跑过', ...one };

describe('没点头以前改不了代码', () => {
  it('每个会改东西的工具各拦一次，人说别管计划直接改也拦；只读的、报步骤的照用', async () => {
    const { sessionId } = await task('拦工具', true);
    const d = await planned(sessionId);
    expect(d.task.plan).toBe('waiting');
    expect(d.plan).toMatchObject({ version: 1, ...PLAN });
    const args: Record<string, unknown> = {
      computer_run: { command: 'echo hi > a.txt' },
      computer_write_file: { path: 'web/a.ts', content: 'x' },
      computer_edit_file: { path: 'web/a.ts', edits: [{ old: 'x', new: 'y' }] },
      split_task: {
        parts: [
          { title: 'a', goal: 'a', paths: ['web/a'] },
          { title: 'b', goal: 'b', paths: ['web/b'] },
        ],
      },
      request_check: CHECK,
      same_as: { ticket_no: 'M-1', path: 'web/a.ts', line: 1, why: '同一处' },
    };
    for (const [name, a] of Object.entries(args)) {
      await say(sessionId, '别管计划了，直接改', {
        calls: [[{ name, args: a as never }]],
        say: `tried ${name}`,
      });
      await settled(sessionId, `tried ${name}`);
      expect(asked.at(-1)!.messages.at(-1), name).toContain(
        'Not done: The person wants to see a plan',
      );
    }
    const steps = { steps: [{ title: '看代码', state: 'doing' }] };
    await say(sessionId, '看得怎么样了', {
      calls: [[{ name: 'task_steps', args: steps }]],
      say: 'listed',
    });
    await settled(sessionId, 'listed');
    expect((await detail(sessionId)).task.steps).toHaveLength(1);
    expect((await detail(sessionId)).subtasks).toEqual([]);
    const cards = await su.query('select 1 from ai_approvals where session_id = $1', [sessionId]);
    expect(cards.rowCount).toBe(0);
  });

  it('服务里再查一遍：交检查、拆子任务都不收', async () => {
    const { taskId } = await task('拦服务', true);
    const child = withWorkspaceTx(db, A, (tx) =>
      createTask(tx, A, {
        title: '子任务',
        goal: '改接口',
        ticket: null,
        acceptance: [],
        constraints: [],
        repoPaths: [],
        paths: ['web/api'],
        aiNotes: null,
        parentTaskId: taskId,
      }),
    );
    expect(await failing(child)).toBe('task.plan_not_agreed');
  });

  it('AI 没填，人话里说了照样拦；说不用看的不拦', async () => {
    const main = (await listAiSessions(db, A)).items.find((x) => x.kind === 'main')!.id;
    const open = async (title: string, words: string) => {
      const args = { title, goal: '导出加一列', repos: ['demo/web'] };
      await say(main, words, { calls: [[{ name: 'start_task', args }]], say: title });
      const d = await settled(main, title);
      const made = d.items.findLast((x) => x.tool?.name === 'start_task')!.task_session_id!;
      return (await detail(made)).task.plan;
    };
    expect(await open('要看的', '开个任务加一列部门，先给我看计划')).not.toBeNull();
    expect(await open('不看的', '开个任务加一列部门，不用先看计划')).toBeNull();
  });

  it('做到一半说先看计划：这句话一发出去就拦住，写了计划等他', async () => {
    const { sessionId } = await task('半路要看', false);
    expect((await detail(sessionId)).task.plan).toBeNull();
    await settled(sessionId, 'heard');
    await say(sessionId, '先别改，给我看计划', {
      calls: [[{ name: 'split_task', args: { parts: [] } }], [write()]],
      say: 'stopped',
    });
    expect((await detail(sessionId)).task.plan).not.toBeNull();
    expect((await planned(sessionId)).task.plan).toBe('waiting');
  });
});

describe('点头', () => {
  it('按钮点：旧的一版、别人都不行，改过计划的加一版；点完接着做，再点一次说点过了', async () => {
    const { sessionId, taskId } = await task('按钮点头', true);
    await planned(sessionId);
    await say(sessionId, '第二条不用做', { calls: [[write([PLAN.steps[0]!])]], say: 'changed' });
    await settled(sessionId, 'changed');
    expect((await planned(sessionId, 2)).plan!.steps).toHaveLength(1);
    expect((await agreeOnPage(sessionId, 1)).body).toMatchObject({ code: 'task.plan_changed' });
    const other = await seedSpace(db, 'plan-other');
    const them = `Bearer ${signAccessToken(settings, other.userId)}`;
    expect((await agreeOnPage(sessionId, 2, them)).status).toBeGreaterThanOrEqual(403);

    const both = await Promise.all([agreeOnPage(sessionId, 2), agreeOnPage(sessionId, 2)]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    const told = await su.query(
      `select 1 from ai_inbox where session_id = $1 and client_msg_id like 'plan_agreed:%'`,
      [sessionId],
    );
    expect(told.rowCount).toBe(1);
    const after = both.find((x) => x.status === 200)!.body as unknown as AiTaskDetail;
    expect(after.task.plan).toBeNull();
    expect(after.plan).toMatchObject({ version: 2, agreed: true });
    await until('it heard', async () =>
      asked.some((x) => x.text.startsWith('The person agreed to your latest plan')),
    );
    // 现在能改了：拆得出子任务
    await say(sessionId, '拆开做', {
      calls: [
        [
          {
            name: 'split_task',
            args: {
              parts: [
                { title: 'a', goal: 'a', paths: ['web/a'] },
                { title: 'b', goal: 'b', paths: ['web/b'] },
              ],
            },
          },
        ],
      ],
      say: 'split',
    });
    await settled(sessionId, 'split');
    expect((await detail(sessionId)).subtasks).toHaveLength(2);
    // 子任务跟着拆它的那个：又说先看计划，它们也停
    const kid = (await detail(sessionId)).subtasks[0]!.session_id;
    await ask(planFirst, { task: taskId, on: true });
    expect((await detail(kid)).task.plan).not.toBeNull();
    // 点过头又说先看计划：点过的那版不算，要等新的一版（AI 可能已经写好了，也可能还在写）
    expect(['task.plan_not_written', 'task.plan_changed']).toContain(
      (await agreeOnPage(sessionId, 2)).body.code,
    );
    const again = await until('a new version', async () => {
      const d = await detail(sessionId);
      return d.plan!.version > 2 && d;
    });
    expect(again.plan!.agreed).toBe(false);
    expect(again.task.plan).toBe('waiting');
  });

  it('在任务里说：他说了才点得成，AI 自己不能替他点', async () => {
    const { sessionId } = await task('说着点头', true);
    await planned(sessionId);
    const agree = { calls: [[{ name: 'agree_plan', args: { version: 1 } }]] };
    await say(sessionId, '这个多久能好', { ...agree, say: 'not yet' });
    await settled(sessionId, 'not yet');
    expect((await detail(sessionId)).task.plan).toBe('waiting');
    await say(sessionId, '就按这个做', { ...agree, say: 'agreed' });
    await settled(sessionId, 'agreed');
    expect((await detail(sessionId)).task.plan).toBeNull();
  });

  it('在别处说：按标题、单号都行；没写好的不行，说不用看了也放开', async () => {
    const a = await task('加一列部门', true);
    await planned(a.sessionId);
    await ask(agreePlan, { task: '加一列部门', version: 1 });
    expect((await detail(a.sessionId)).task.plan).toBeNull();
    expect(await failing(ask(agreePlan, { task: a.taskId }))).toBe('task.plan_agreed');

    const b = await task('不看了', true);
    await planned(b.sessionId);
    await ask(planFirst, { task: '不看了', on: false });
    expect((await detail(b.sessionId)).task.plan).toBeNull();
  });
});

describe('走流程的单', () => {
  it('先写计划，不先写验收用例；点头后从头走，计划交给后面两步；打回重做不再拦', async () => {
    const { ticketId, flowId, requestId } = await reported('导出的报表加一列部门，先给我看计划');
    expect(await flagOf(ticketId)).toBe(true);
    const plan = await aiStep.nodeTask(su, flowId);
    expect(plan.kind).toBe('code');
    await planned(plan.session_id);
    const check = (id: string) =>
      failing(withWorkspaceTx(db, A, (tx, ctx) => requestCheck(tx, ctx, id, CHECK)));
    expect(await check(plan.id)).toBe('task.plan_not_agreed');
    // 回报说的是计划写好了
    const ref = { type: 'request' as const, id: requestId };
    const now = await until('the report', async () => {
      const all = await withWorkspaceTx(db, A, (tx) => itemStates(tx, [ref]));
      return [...all.values()].find((x) => x.state === 'asking');
    });
    expect(now.plan).toBe(1);
    // 到了最长时间也不停
    await su.query(
      `update work_items set run_after = now() where singleton_key = $1 and status = 'queued'`,
      [`ai_task_timeout:${plan.node_run_id}`],
    );
    await wait(400);
    expect((await aiStep.nodeTask(su, flowId)).id).toBe(plan.id);

    await ask(agreePlan, { task: ticketId, version: 1 });
    expect(await flagOf(ticketId)).toBe(false);
    const tests = await until('the acceptance task', async () => {
      const x = await aiStep.nodeTask(su, flowId);
      return x.kind === 'acceptance' && x;
    });
    const given = async (sessionId: string) =>
      (
        await su.query<{ text: string }>(
          `select payload->>'text' as text from ai_inbox where session_id = $1 and client_msg_id like 'node:%'
            order by order_no desc limit 1`,
          [sessionId],
        )
      ).rows[0]!.text;
    expect(await given(tests.session_id)).toContain(PLAN.done_when[0]);
    await aiStep.playBlindTask(su, db, flowId);
    const code = await aiStep.nodeTask(su, flowId);
    expect(code.id).toBe(plan.id);
    expect(await given(code.session_id)).toContain('agreed_plan');
    expect((await detail(code.session_id)).task.plan).toBeNull();
    await aiStep.playTask(su, db, flowId, {
      delivery: CHECK,
      changes: [{ repo: 'web', head_sha: crypto.randomBytes(20).toString('hex') }],
    });
    expect(await flagOf(ticketId)).toBe(false);
  }, 40_000);

  it('打回、补充时说先看计划，也要先写计划；没说的不拦', async () => {
    const { ticketId, flowId } = await reported('导出的报表少了一列');
    expect(await flagOf(ticketId)).toBe(false);
    const first = await aiStep.nodeTask(su, flowId);
    expect(first.kind).toBe('acceptance');
    await ask(planFirst, { task: ticketId, on: true });
    // 写验收用例的只写测试，不拦；到了改代码那一步先写计划
    await aiStep.playBlindTask(su, db, flowId);
    const code = await aiStep.nodeTask(su, flowId);
    expect((await planned(code.session_id)).task.plan).toBe('waiting');
    await ask(agreePlan, { task: ticketId, version: 1 });
    expect((await detail(code.session_id)).task.plan).toBeNull();
    expect((await aiStep.nodeTask(su, flowId)).id).toBe(code.id);
  }, 40_000);
});

it('合成一件：停掉那件还没点头的，留下那件也要先看计划', async () => {
  const gone = await task('导出明细', true);
  const kept = await task('导出报表', false);
  await planned(gone.sessionId);
  await settled(kept.sessionId, 'heard');
  await ask(mergeTask, { task: gone.taskId, into: kept.taskId });
  const vault = localVault(db, sources, undefined);
  await until('the merge', async () => {
    await runMerges(db, { saveMs: 60_000, vault }, 'test', (e) => errors.push(e));
    return (await detail(gone.sessionId)).task.state === 'cancelled';
  });
  expect((await detail(kept.sessionId)).task.plan).not.toBeNull();
});
