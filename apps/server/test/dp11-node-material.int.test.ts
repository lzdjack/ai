// DP11c 测试 2（06 §17.1 第 8 条、第 16 条第 6 项）：
// - 工作流 AI 节点开工后，投给任务会话的材料走 kind='material'，会话记录里有一条 material 项、没有 user 项
// - 模型照样把材料当输入读到（记录的 model[0] 带材料正文）
// - 工单对话（ticket-map.ts topicFlow / ticketVM）不显示该材料项
import os from 'node:os';
import {
  RUNNER_PATHS,
  type AiSessionDetail,
  type CodeSourceConnector,
  type HeartbeatResponse,
  type StepAssignment,
  type TicketDetail,
} from '@cloudcraft/core-protocol';
import { fauxAssistantMessage, fauxProvider, fauxText } from '@cloudcraft/durable-session/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_WORKER_DEFAULTS } from '../src/ai/settings.ts';
import { startAiWorker, type AiWorker } from '../src/ai/worker.ts';
import { workTools } from '../src/ai/work-tools.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  notifications as pgNotifications,
  type Notifications,
} from '../src/realtime/notifications.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTask } from '../src/service/ai-task-service.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { localVault } from '../src/service/vault.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import * as aiStep from './ai-step.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { runnerKeys, viaGitProxy } from './runner-rpc.ts';

const faux = fauxProvider({ tokensPerSecond: 2000 });
type FauxResponse = Parameters<typeof faux.setResponses>[0][number];
type FauxFn = Extract<FauxResponse, (...a: never[]) => unknown>;
type FauxContext = Parameters<FauxFn>[0];
type FauxMsg = FauxContext['messages'][number];

const msgText = (m: FauxMsg) =>
  typeof m.content === 'string'
    ? m.content
    : m.content.map((b) => ('text' in b ? b.text : '')).join('\n');

/** 每次请求模型时，会话里人和系统给的话 */
const requests: string[][] = [];
const dispatchModel: FauxFn = (context) => {
  faux.appendResponses([dispatchModel]);
  requests.push(context.messages.filter((m) => m.role === 'user').map(msgText));
  return fauxAssistantMessage([fauxText('已收到工作流材料，开始排查。')]);
};
// 预填多份响应，避免盲写检查会话与修复任务会话并发取队列时把单条响应抽空
faux.setResponses(Array.from({ length: 8 }, () => dispatchModel));

const fake: CodeSourceConnector = {
  manifest: {
    id: 'connector-fake-mat',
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
  getRepo: async (_c, _k, id) => ({
    remote_id: id,
    path: 'demo/demo-web',
    name: 'demo-web',
    description: null,
    default_branch: 'main',
    clone_url: 'http://git.test/demo/demo-web.git',
    web_url: null,
  }),
  readFile: async (_c, _k, _id, p) =>
    ({
      'package.json': JSON.stringify({
        scripts: { build: 'vite build' },
        dependencies: { react: '19' },
        devDependencies: { vite: '8', vitest: '5', typescript: '6' },
      }),
      'pnpm-lock.yaml': 'x',
      'tsconfig.json': '{}',
    })[p] ?? null,
  listBranches: async () => [],
  branchHead: async () => null,
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer x' }),
  openMergeRequest: () => Promise.reject(new Error('not used')),
  getMergeRequest: () => Promise.reject(new Error('not used')),
  mergeMergeRequest: () => Promise.reject(new Error('not used')),
  closeMergeRequest: () => Promise.resolve(),
  deleteBranch: () => Promise.resolve(),
  isAncestor: () => Promise.resolve(false),
};

let t: TestDb;
let db: Db;
let workerDb: Db;
let su: pg.Client;
const rpc = viaGitProxy({ query: (q, v) => su.query(q, v) });
let notes: Notifications;
let worker: AiWorker;
let sys: SysLoop;
let server: ReturnType<typeof buildApp>;
let A: Space;
let ownerAuth = '';
let runnerAuth = '';
const { settings } = testAccounts();
const sources = testSources(new Map([['connector-fake-mat', fake]]));

async function call(method: string, url: string, payload?: unknown, auth = ownerAuth) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: { authorization: auth },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;

async function takeStep(flowId: string): Promise<StepAssignment> {
  for (let i = 0; i < 80; i++) {
    const hb = (await rpc(server, runnerAuth, 'heartbeatAndPoll', { free_slots: 8, leases: [] }))
      .body as unknown as HeartbeatResponse;
    const mine = hb.assigned.find((s) => s.flow_instance_id === flowId);
    if (mine) return mine;
    await new Promise((res) => setTimeout(res, 40));
  }
  throw new Error(`no assignment for flow ${flowId}`);
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 12 });
  workerDb = createDb(`${t.appUrl}?application_name=dp11c-mat-worker`, { max: 16 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'dp11c-mat');
  ownerAuth = `Bearer ${signAccessToken(settings, A.userId)}`;

  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    evidenceDir: os.tmpdir(),
  });
  await server.ready();

  notes = pgNotifications(workerDb);
  const workDeps = {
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
    },
    name: 'dp11c-mat-worker',
    notifications: notes,
    tools: workTools(workDeps),
    reviewer: null,
    streams: () => faux.provider,
    onError: (e) => {
      throw e;
    },
  });

  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
  });

  // 挂仓库
  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake-mat',
    name: 'Fake',
    config: {},
    credential: { token: 'tok-mat' },
  });
  expect(conn.status).toBe(201);
  const att = await call('POST', `${ws()}/repos/batch-attach`, {
    connector_id: conn.body.id,
    remote_ids: ['21'],
  });
  const repoId = (att.body.items as { id: string }[])[0]!.id;
  await call('PATCH', `${ws()}/repos/${repoId}`, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });

  // 登记修单执行器
  const { token } = await withWorkspaceTx(
    db,
    { userId: A.userId, workspaceId: A.workspaceId },
    (tx, ctx) => issueEnrollToken(tx, ctx, { name: 'dp11c-bot', roles: ['bot'] }),
  );
  const keys = runnerKeys('bot_exec');
  const reg = await call(
    'POST',
    RUNNER_PATHS.registerRunner,
    { enroll_token: token, ...keys.fields },
    '',
  );
  expect(reg.status).toBe(200);
  runnerAuth = `Runner ${reg.body.runner_id as string}:${keys.secret}`;
}, 60_000);

afterAll(async () => {
  await sys?.stop();
  await worker?.stop();
  await notes?.close();
  await server?.close();
  await su?.end();
  await workerDb?.close();
  await db?.close();
  await t?.drop();
});

describe('DP11c 工作流材料落为 material 项且不进工单对话（06 §17.1 第 8 条）', () => {
  it('工作流 AI 节点开工后会话里有一条 material 项、没有 user 项，模型能读到材料，工单对话不显示', async () => {
    const shot = await server.inject({
      method: 'POST',
      url: `${ws()}/request-files?name=${encodeURIComponent('第二页.png')}`,
      payload: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      headers: { authorization: ownerAuth, 'content-type': 'image/png' },
    });
    expect(shot.statusCode).toBe(200);
    const created = await call('POST', `${ws()}/requests`, {
      text: '点击第 2 页接口没有重新发请求',
      file_ids: [(shot.json() as { id: string }).id],
      fields: { project_id: A.projectId, title: '列表分页点下一页没反应' },
    });
    expect(created.status).toBe(201);
    const ticketId = (created.body.ticket as { id: string }).id;
    const flowId = (
      await su.query<{ f: string }>(
        'select flow_instance_id as f from rounds where ticket_id = $1',
        [ticketId],
      )
    ).rows[0]!.f;

    // 跑完 prepare，触发工作流 AI 节点开工
    const prep = await takeStep(flowId);
    expect(prep.node_key).toBe('prepare');
    const done = await rpc(server, runnerAuth, 'completeRoundStep', {
      work_item_id: prep.work_item_id,
      lease_token: prep.lease_token,
      fence: prep.fence,
      outcome: 'done',
      output: { branch: prep.config.branch },
    });
    expect(done.status).toBe(200);

    // 跳过盲写检查任务，让代码任务打开并投出材料
    await aiStep.playBlindTask(su, db, flowId);
    const task = await aiStep.nodeTask(su, flowId);

    // 确认 ai_inbox 用的是 kind='material'
    const inboxRows = await su.query<{ kind: string }>(
      `select kind from ai_inbox where session_id = $1 and client_msg_id like 'node:%'`,
      [task.session_id],
    );
    expect(inboxRows.rows.map((r) => r.kind)).toEqual(['material']);

    // 等待 worker 消费该 material 项并跑完一次模型回合
    let sessionDetail: AiSessionDetail | null = null;
    for (let i = 0; i < 100; i++) {
      const res = await call('GET', `${ws()}/ai/sessions/${task.session_id}`);
      const d = res.body as unknown as AiSessionDetail;
      if (
        d.items.some((x) => x.kind === 'material') &&
        d.items.some((x) => x.kind === 'assistant')
      ) {
        sessionDetail = d;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(sessionDetail).toBeTruthy();

    // 1. 会话里有一条 material 项（带 round_no=1）、没有 user 项、queued 也不混入
    const materials = sessionDetail!.items.filter((x) => x.kind === 'material');
    const users = sessionDetail!.items.filter((x) => x.kind === 'user');
    expect(materials).toHaveLength(1);
    expect(materials[0]!.material).toEqual({ round_no: 1 });
    expect(materials[0]!.text).toContain("This task does round 1 of this ticket's workflow.");
    expect(users).toEqual([]);
    expect(sessionDetail!.queued).toEqual([]);

    // 附件名在任务单里：写验收检查的和改代码的都看得到，都被告知先看图再动手
    const briefs = requests.flatMap((r) => r.filter((x) => x.includes('<task_brief>')));
    expect(briefs.length).toBeGreaterThanOrEqual(2);
    for (const b of briefs) expect(b).toContain('- 第二页.png');

    // 2. 任务单和材料在同一个回合：第一次请求模型就两样都看到，顺序是任务单在前，不另起一个回合
    const mine = requests.filter((r) => r.some((x) => x.includes('does the AI step of round 1')));
    expect(mine).toHaveLength(1);
    const brief = mine[0]!.findIndex((x) => x.includes('<task_brief>'));
    const material = mine[0]!.findIndex((x) =>
      x.includes("This task does round 1 of this ticket's workflow."),
    );
    expect(brief).toBeGreaterThanOrEqual(0);
    expect(material).toBeGreaterThan(brief);
    expect(sessionDetail!.items.filter((x) => x.kind === 'assistant')).toHaveLength(1);

    // 拆出来的子任务照这一步在画布上的说明做，那一步清空了就没有
    const split = async (instructions: string | null) => {
      await su.query(
        `update flow_instances set plan = jsonb_set(plan, '{nodes}', (
           select jsonb_agg(case when n->>'key' <> 'fix' then n
             else jsonb_set(n, '{config}', (n->'config') - 'instructions' || $2::jsonb) end order by i)
           from jsonb_array_elements(plan->'nodes') with ordinality x(n, i))) where id = $1`,
        [flowId, JSON.stringify(instructions ? { instructions } : {})],
      );
      const { rows } = await su.query<{ id: string }>(
        `select id from ai_tasks where session_id = $1`,
        [task.session_id],
      );
      const { sessionId } = await withWorkspaceTx(db, A, (tx) =>
        createTask(tx, A, {
          title: '子任务',
          goal: '改接口',
          ticket: null,
          acceptance: [],
          constraints: [],
          repoPaths: [],
          paths: ['demo/web/api'],
          aiNotes: null,
          parentTaskId: rows[0]!.id,
        }),
      );
      const posted = await su.query<{ how: string | null }>(
        `select payload->'brief'->>'how' as how from ai_inbox where session_id = $1`,
        [sessionId],
      );
      return posted.rows[0]!.how;
    };
    expect(await split('改接口先问人')).toBe('改接口先问人');
    expect(await split(null)).toBeNull();

    // 3. 工单详情接口也不混入工作流材料
    const ticketDetail = (await call('GET', `${ws()}/tickets/${ticketId}`))
      .body as unknown as TicketDetail;
    expect(JSON.stringify(ticketDetail)).not.toContain(
      "This task does round 1 of this ticket's workflow.",
    );
  }, 40_000);
});
