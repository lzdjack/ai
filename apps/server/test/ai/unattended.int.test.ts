// 修单中途不停、一次看完结果（docs/06 §16.20.1 第 50 条第 20～23 项）：没负责人、缺步骤的单从收进来一直做到「修好了，
// 等你看」，中间不出卡、不排队；真的缺东西才停，补上了自己接着做；要点头的先不做；断了自己接上。服务端、cc-sys、AI 工作
// 进程都是正式代码，模型按剧本回答，执行器和电脑是扮演的。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@cloudcraft/durable-session/testing';
import { arr, obj, str, type ProviderStreams } from '@cloudcraft/durable-session';
import {
  diffName,
  EVIDENCE_TYPES,
  RUNNER_PATHS,
  type CodeSourceConnector,
  type DeliveryCard,
  type DiffSnapshot,
  type HeartbeatResponse,
  type IntakeItem,
  type LaterAction,
  type StepAssignment,
  type AiGuardView,
  type TicketDetail,
  type TicketSourceConnector,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { Type } from 'typebox';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { taskTools } from '../../src/ai/task-tools.ts';
import { defineAiTool } from '../../src/ai/tools.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { ticketRequests, users } from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  decideAiCard,
  listAiSessions,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { issueEnrollToken } from '../../src/service/runner-service.ts';
import { joinTo } from '../../src/service/same-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { startSysLoop, type SysLoop } from '../../src/sys.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testAccounts, testSources, type Space } from '../fixtures.ts';
import { runnerKeys, viaGitProxy } from '../runner-rpc.ts';
import { scriptedModel } from './model.ts';

const sha = () => crypto.randomBytes(20).toString('hex');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- 代码平台和工单平台 ----
const heads = new Map<string, string>();
const verify = async () => ({
  ok: true,
  latency_ms: 1,
  identity: '@cc-bot',
  scopes: [],
  has_merge_perm: false,
  visible_repo_count: 1,
});
const code: CodeSourceConnector = {
  manifest: {
    id: 'connector-code',
    name: 'Code',
    category: 'code_source',
    configSchema: {} as never,
    authSchema: {} as never,
  },
  verify,
  listRepos: async () => ({ items: [], has_more: false }),
  getRepo: async (_c, _k, id) => ({
    remote_id: id,
    path: 'demo/web',
    name: 'web',
    description: null,
    default_branch: 'main',
    clone_url: 'http://git.test/demo/web.git',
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
      'index.html': '<div id="root"></div>',
    })[p] ?? null,
  listBranches: async () => [],
  branchHead: async (_c, _k, _id, branch) => heads.get(branch) ?? null,
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer x' }),
  openMergeRequest: () => Promise.reject(new Error('not used here')),
  getMergeRequest: () => Promise.reject(new Error('not used here')),
  mergeMergeRequest: () => Promise.reject(new Error('not used here')),
  closeMergeRequest: () => Promise.resolve(),
  deleteBranch: () => Promise.resolve(),
  isAncestor: () => Promise.resolve(false),
};
/** 平台上处在目标状态的单；采集每次拿到的都是这些 */
const reports: IntakeItem[] = [];
const platform: TicketSourceConnector = {
  manifest: {
    id: 'connector-src',
    name: 'Tickets',
    category: 'ticket_source',
    configSchema: {} as never,
    authSchema: {} as never,
    triggerSchema: Type.Object({}),
  },
  verify,
  listRemoteProjects: async () => [],
  queryText: () => '',
  collect: async (_c, _k, q) => ({
    items: reports.map((r) => ({ ...r, matched: q.conditions.map((c) => c.id) })),
    total: reports.length,
  }),
};

// ---- 模型：一张单一份剧本，一次请求用掉一项 ----
type Call = [name: string, args: Parameters<typeof fauxToolCall>[1]];
/** 一批调用、说完这一回合的话，或者这次请求报错 */
type Step = Call[] | string | Error;
const scripts = new Map<string, Step[]>();
/** 模型每次读到的整段对话，按单子的标题 */
const heard = new Map<string, string>();
const faux = fauxProvider({ tokensPerSecond: 5000 });
type Responder = Extract<
  Parameters<typeof faux.setResponses>[0][number],
  (...a: never[]) => unknown
>;
const answer: Responder = (context) => {
  faux.appendResponses([answer]);
  const text = context.messages
    .map((m) =>
      typeof m.content === 'string'
        ? m.content
        : m.content.map((b) => ('text' in b ? b.text : '')).join(''),
    )
    .join('\n');
  const title = /^Task: (.*)$/m.exec(text)?.[1] ?? '';
  const say = (step: Step) =>
    step instanceof Error
      ? fauxAssistantMessage([], { stopReason: 'error', errorMessage: step.message })
      : typeof step === 'string'
        ? fauxAssistantMessage([fauxText(step)])
        : fauxAssistantMessage(
            step.map(([name, args]) => fauxToolCall(name, args)),
            { stopReason: 'toolUse' },
          );
  // 先盲写验收检查的那个任务：这里都写不了
  if (text.includes('writes the acceptance tests'))
    return say(
      text.includes('no acceptance check for this ticket')
        ? 'No check.'
        : [['submit_acceptance_check', { cannot: 'needs a person to look' }]],
    );
  heard.set(title, text);
  return say(scripts.get(title)?.shift() ?? 'Nothing more to do.');
};
faux.setResponses([answer]);
const model: ProviderStreams = faux.provider;

let t: TestDb;
let db: Db;
let workerDb: Db;
let su: pg.Pool;
let S: Space;
/** 空间的主人；项目的负责人（没负责人的单会算给他）；只能看的协作者 */
let A: Who;
let D: Who;
let G: Who;
let server: ReturnType<typeof buildApp>;
let sys: SysLoop;
let worker: AiWorker;
let notes: Notifications;
let waker: AiWaker;
let connectorId = '';
let envId = '';
const errors: unknown[] = [];
/** 真的发出去的评论 */
const posted: string[] = [];
const ran: string[] = [];
/** 任务的电脑连得上吗 */
let away = false;
/** 执行器经 Git 代理推送 */
const rpc = viaGitProxy({ query: (q, v) => su.query(q, v) });
/** 每张单改了 a.ts 的第几行 */
const lines = new Map<string, number>();
/** 占着不放的那几步，按单子的标题放行 */
const holds = new Map<string, () => void>();
const evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-unattended-'));
let executing = true;
let executor: Promise<void>;
const { settings } = testAccounts();
const sources = testSources(
  new Map<string, CodeSourceConnector | TicketSourceConnector>([
    ['connector-code', code],
    ['connector-src', platform],
  ]) as never,
);

const tools = [
  defineAiTool({
    name: 'look_around',
    version: '1',
    description: 'reads the code for as long as the test says',
    parameters: obj({ title: str() }),
    effect: 'read',
    classify: () => ({ tier: 'read' }),
    describe: (a) => a.title,
    async run(a) {
      await new Promise<void>((ok) => holds.set(a.title, ok));
      return { text: 'looked' };
    },
  }),
  // 任务在自己的电脑上提交、推送：Git 代理记一笔
  defineAiTool({
    name: 'computer_push',
    version: '1',
    description: 'commit and push the task branch',
    parameters: obj({ files: arr(str()) }),
    effect: 'idempotent',
    classify: () => ({ tier: 'workspace' }),
    describe: (a) => `push ${a.files.join(' ')}`,
    async run(_a, call) {
      if (away) throw new Error('computer.runner_offline');
      const head = sha();
      const r = await su.query<{ branch: string }>(
        `insert into git_pushes (workspace_id, project_id, repo_id, task_id, ref, old_sha, new_sha, outcome, via)
         select t.workspace_id, k.project_id, t.repos[1], t.id, 'refs/heads/' || t.branch, $2, $3, 'pushed', 'proxy'
           from ai_tasks t join tickets k on k.id = t.work_item_id where t.session_id = $1
         returning substr(ref, 12) as branch`,
        [call.sessionId, '0'.repeat(40), head],
      );
      heads.set(r.rows[0]!.branch, head);
      return { text: `pushed ${head}` };
    },
  }),
  defineAiTool({
    name: 'post_comment',
    version: '1',
    description: 'comment on the ticket where it came from',
    parameters: obj({ text: str() }),
    effect: 'irreversible',
    classify: () => ({ tier: 'external_write', capability: 'external_messages' }),
    describe: (a) => `comment: ${a.text}`,
    run: async (a) => {
      posted.push(a.text);
      return { text: 'posted' };
    },
  }),
  // 登记本机时选了「直接用这台电脑」的命令（computer-tools.ts 就是这样分档的）
  defineAiTool({
    name: 'host_run',
    version: '1',
    description: 'run a command on the person’s own computer',
    parameters: obj({ command: str() }),
    effect: 'irreversible',
    classify: () => ({ tier: 'beyond', capability: 'local_direct', ask: true }),
    describe: (a) => `run ${a.command}`,
    run: async (a) => {
      ran.push(a.command);
      return { text: 'ran' };
    },
  }),
];

async function call(method: string, url: string, payload?: unknown, as: Who = A) {
  const res = await server.inject({
    method: method as 'GET',
    url: url.startsWith('/v1') ? url : `/v1/workspaces/${S.workspaceId}${url}`,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { authorization: `Bearer ${signAccessToken(settings, as.userId)}` },
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function until<T>(
  what: string,
  get: () => Promise<T | undefined | false | null>,
  ms = 10_000,
) {
  for (const end = Date.now() + ms; ; await wait(40)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}

/** 执行器：派来的步骤都照做，验证时读任务推上来的那个提交 */
async function runSteps(auth: string) {
  while (executing) {
    const hb = (await rpc(server, auth, 'heartbeatAndPoll', { free_slots: 4, leases: [] }))
      .body as unknown as HeartbeatResponse;
    for (const s of hb.assigned) await finish(auth, s);
    await wait(40);
  }
}
/** 每个流程的分支：准备那一步的配置里有 */
const branches = new Map<string, string>();
async function finish(auth: string, s: StepAssignment) {
  if (s.node_key === 'prepare') branches.set(s.flow_instance_id, String(s.config.branch));
  const branch = branches.get(s.flow_instance_id) ?? '';
  const head = heads.get(branch) ?? '';
  const output =
    s.node_key === 'prepare'
      ? { branch }
      : s.config.action === 'replay'
        ? {
            changes: [
              {
                repo: 'web',
                base_sha: sha(),
                head_sha: head,
                files: ['M a.ts'],
                added: 1,
                deleted: 0,
              },
            ],
            touched_tests: [],
            verdict: { repro_fails_before: true, repro_passes_after: true },
            pushed: [{ repo: 'web', branch, head_sha: head }],
          }
        : {};
  if (s.config.action === 'replay' && lines.size) {
    const { rows } = await su.query<{ title: string }>(
      `select t.title from tickets t join rounds r on r.ticket_id = t.id where r.flow_instance_id = $1`,
      [s.flow_instance_id],
    );
    const line = lines.get(rows[0]!.title);
    const snapshot = {
      schema: 1,
      repo: 'web',
      vs: 'base',
      from_sha: sha(),
      to_sha: head,
      files: [
        {
          path: 'a.ts',
          status: 'M',
          added: 1,
          deleted: 1,
          patch: `@@ -${line},1 +${line},1 @@\n-bind(old)\n+bind(save)`,
          full: false,
          not_loaded: null,
        },
      ],
    } satisfies DiffSnapshot;
    const data = Buffer.from(JSON.stringify(snapshot));
    if (line)
      expect(
        (
          await server.inject({
            method: 'POST',
            url: RUNNER_PATHS.uploadEvidence,
            headers: { authorization: auth },
            payload: {
              work_item_id: s.work_item_id,
              lease_token: s.lease_token,
              fence: s.fence,
              name: diffName('base', 0),
              sha256: crypto.createHash('sha256').update(data).digest('hex'),
              content_type: EVIDENCE_TYPES.diff,
              data_base64: data.toString('base64'),
            },
          })
        ).statusCode,
      ).toBe(200);
  }
  await rpc(server, auth, 'completeRoundStep', {
    work_item_id: s.work_item_id,
    lease_token: s.lease_token,
    fence: s.fence,
    outcome: 'done',
    output,
  });
}

async function addMember(email: string, role: string): Promise<Who> {
  const [u] = await db.orm.insert(users).values({ email, displayName: email }).returning();
  await su.query('insert into workspace_members (workspace_id, user_id) values ($1, $2)', [
    S.workspaceId,
    u!.id,
  ]);
  await su.query(
    `insert into role_bindings (workspace_id, user_id, role_id, scope_type)
     select $1, $2, id, 'workspace' from roles where workspace_id = $1 and key = $3`,
    [S.workspaceId, u!.id, role],
  );
  return { userId: u!.id, workspaceId: S.workspaceId };
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 10 });
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  S = await seedSpace(db, 'unattended');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  server = buildApp({
    db,
    evidenceDir,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
  });
  await server.ready();
  sys = startSysLoop(db, {
    stepIntervalMs: 40,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    collectIntervalMs: 50,
    sources,
    evidence: { dir: evidenceDir, traceDays: 30 },
    checker: createDb(t.checkerUrl, { max: 2 }),
    onError: (e) => errors.push(e),
  });

  const conn = async (plugin: string) =>
    (
      await call('POST', '/connectors', {
        plugin_id: plugin,
        name: plugin,
        config: {},
        credential: { token: 'tok-bot' },
      })
    ).body.id as string;
  const att = await call('POST', '/repos/batch-attach', {
    connector_id: await conn('connector-code'),
    remote_ids: ['31'],
  });
  const repoId = (att.body.items as { id: string }[])[0]!.id;
  await call('PATCH', `/repos/${repoId}`, { access_mode: 'read_write', project_id: S.projectId });
  const env = await call('POST', `/projects/${S.projectId}/environments`, {
    env_code: 'test',
    name: '测试环境',
    env_tier: 'test_gate',
    entry_url: 'http://test.env.test/',
  });
  envId = env.body.id as string;
  connectorId = await conn('connector-src');
  const rule = await call('PUT', `/connectors/${connectorId}/triggers`, {
    project_id: S.projectId,
    condition: {},
  });
  expect(rule.status).toBe(200);

  // 空间允许「直接用这台电脑」
  const { guard } = (await call('GET', '/ai-guard')).body as { guard: { capabilities: object } };
  await su.query(
    `insert into ai_settings (workspace_id, guard) values ($1, $2)
     on conflict (workspace_id) do update set guard = excluded.guard`,
    [
      S.workspaceId,
      JSON.stringify({ ...guard, capabilities: { ...guard.capabilities, local_direct: true } }),
    ],
  );

  // 这个项目的负责人，也管得了各个项目的设置；另有一个只能看的协作者
  D = await addMember('dev@unattended.test', 'proj_lead');
  await su.query(
    `insert into role_bindings (workspace_id, user_id, role_id, scope_type, scope_id)
     select $1, $2, id, 'project', $3 from roles where workspace_id = $1 and key = 'proj_lead'`,
    [S.workspaceId, D.userId, S.projectId],
  );
  G = await addMember('guest@unattended.test', 'external_collab');

  const { token } = await withWorkspaceTx(db, A, (tx, ctx) =>
    issueEnrollToken(tx, ctx, { name: 'bot', roles: ['bot'] }),
  );
  const keys = runnerKeys('bot_exec');
  const reg = await call('POST', RUNNER_PATHS.registerRunner, {
    enroll_token: token,
    ...keys.fields,
  });
  expect(reg.status).toBe(200);
  executor = runSteps(`Runner ${reg.body.runner_id as string}:${keys.secret}`);

  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  worker = await startAiWorker({
    db: workerDb,
    settings: {
      ...AI_WORKER_DEFAULTS,
      modelRetries: 0,
      modelRetryMs: 20,
      failureBackoffMs: 200,
      taskResumeMs: [80, 80, 80],
      taskWaitMs: 100,
      taskQuotaMs: 1_500,
    },
    name: 'worker',
    notifications: notes,
    tools: [
      ...taskTools({
        db: workerDb,
        vault: localVault(workerDb, sources, undefined),
        plugins: undefined,
        evidenceDir,
      }),
      ...tools,
    ],
    reviewer: null,
    streams: (lease) => ({
      // 主对话按发来的剧本，任务按各自单子的剧本
      ...model,
      ...(mains.has(lease.durableSessionId) ? scriptedModel : {}),
    }),
    onError: (e) => errors.push(e),
  });
}, 60_000);
/** 主对话的写入单位 */
const mains = new Set<string>();
afterEach(() => {
  expect(errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  executing = false;
  await executor;
  await worker?.stop(1000);
  await notes?.close();
  await sys?.stop();
  await server?.close();
  await workerDb?.close();
  await db?.close();
  await su?.end();
  await t?.drop();
  fs.rmSync(evidenceDir, { recursive: true, force: true });
});

let seq = 0;
/** 平台上来了一张单：没写负责人，没写复现步骤；下一次采集就收进来 */
async function arrives(title: string, script: Step[]) {
  scripts.set(title, script);
  const key = `EXT-${++seq}`;
  reports.push({
    external_id: key,
    key,
    url: `http://platform.test/${key}`,
    title,
    delivery_key: key,
    entered_at: new Date().toISOString(),
    still_in_target: true,
    priority_raw: null,
    env_raw: null,
    fixers: [],
    testers: [],
    matched: [],
    snapshot: {
      body: '有时候点了没反应',
      environment: null,
      affected_version: null,
      comments: [],
      attachments: [],
    },
  } as unknown as IntakeItem);
  await call('POST', `/connectors/${connectorId}/collect`);
  return until(`the ticket ${title}`, async () => {
    const r = await su.query<{ id: string }>('select id from tickets where title = $1', [title]);
    return r.rows[0]?.id;
  });
}
const detail = async (id: string, as = D) =>
  (await call('GET', `/tickets/${id}`, undefined, as)).body as unknown as TicketDetail;
const inReview = (id: string) =>
  until('the result', async () => {
    const d = await detail(id);
    return d.status === 'in_review' && d;
  }).catch(async (e: Error) => {
    const steps = await su.query(
      `select n.node_key, n.status, n.error_raw from node_runs n join rounds r on r.flow_instance_id = n.flow_instance_id
        where r.ticket_id = $1 order by n.created_at`,
      [id],
    );
    const { title } = await detail(id);
    throw new Error(
      `${e.message}; ${JSON.stringify(steps.rows)}; ${heard.get(title)?.slice(-300) ?? 'nothing heard'}`,
    );
  });
const cardOf = (d: TicketDetail) => d.rounds.at(-1)!.delivery as DeliveryCard;
/** 改代码的那个任务 */
const taskOf = (ticketId: string) =>
  until('the task', async () => {
    const r = await su.query<{ id: string; session_id: string; status: string }>(
      `select id, session_id, status from ai_tasks where work_item_id = $1 and kind = 'code'`,
      [ticketId],
    );
    return r.rows[0];
  });
const told = async (ticketId: string, type: string) =>
  (
    await su.query<{ user_id: string; title: string; read: boolean }>(
      `select user_id, title, read_at is not null as read from notifications where ref_id = $1 and event_type = $2 order by created_at`,
      [ticketId, type],
    )
  ).rows;
const cardsOf = async (ticketId: string) =>
  (
    await su.query<{ n: number }>(
      `select count(*)::int as n from ai_approvals a join ai_tasks t on t.session_id = a.session_id
        where t.work_item_id = $1 and a.decided_via is null`,
      [ticketId],
    )
  ).rows[0]!.n;
/** 停下来问了人：回合完了，问题还在等 */
const stoppedAsking = (ticketId: string) =>
  until('the question', async () => {
    const { session_id } = await taskOf(ticketId);
    const d = await readAiSession(db, D, session_id, {});
    const asked = d.items.some((x) => x.kind === 'tool' && x.question?.blocked);
    return asked && !d.turn && !d.queued.length && d.session.task?.state === 'asking' && d;
  });
const release = (l: LaterAction, as = D) =>
  call('POST', `/ai-guard/blocked/${l.id}/release`, {}, as);

const settle = (question: string, chose: string, why?: string): Call => [
  'ask_person',
  { question, default: chose, ...(why ? { why } : {}) },
];
const push: Step = [['computer_push', { files: ['a.ts'] }]];
const handIn: Step = [
  [
    'request_check',
    {
      root_cause: 'the click handler was dropped',
      summary: 'bound it again',
      verification: 'clicked it',
      repro_tests: [],
      claims: [{ text: 'the button works', cites: ['before', 'after'] }],
      no_browser_repro: 'played without a page',
    },
  ],
];
const done: Step[] = [push, handIn, 'Handed in.'];

describe('修单中途不停', () => {
  it('没负责人、缺步骤的单：收进来就开修，一次都不停，做到「修好了，等你看」', async () => {
    const id = await arrives('按钮偶尔没反应', [
      [settle('两个页面都有这个按钮，改哪个？', '改考勤页', '原单说的是考勤')],
      [
        settle('没写复现步骤，按什么走？', '打开考勤页点保存'),
        settle('失败时提示什么？', '用现在的提示'),
      ],
      [['post_comment', { text: '正在修，预计今天好' }]],
      ...done,
    ]);
    const d = await inReview(id);

    // 算给了项目的负责人，通知了他
    expect(d.assignees).toMatchObject([{ user_id: D.userId }]);
    expect(d.owner_likely).toBe(true);
    expect((await told(id, 'ticket_assigned')).map((x) => x.user_id)).toEqual([D.userId]);
    // 一轮做完，没排队、没出卡、没停下来问
    expect(d.rounds).toMatchObject([{ round_no: 1, queue_reason: null, stops: 0, resumed: 0 }]);
    expect(await cardsOf(id)).toBe(0);
    expect(await told(id, 'round_needs_help')).toEqual([]);
    expect(await told(id, 'round_delivered')).toHaveLength(1);
    // 看结果时：替他定的 3 件、要点头的 1 件
    expect(cardOf(d).decisions).toMatchObject([
      { question: '两个页面都有这个按钮，改哪个？', chose: '改考勤页', why: '原单说的是考勤' },
      { chose: '打开考勤页点保存' },
      { chose: '用现在的提示' },
    ]);
    expect(d.rounds[0]!.later).toMatchObject([
      { action: 'comment: 正在修，预计今天好', detail: '正在修，预计今天好', state: 'todo' },
    ]);
    expect(posted).toEqual([]);
    // 工单列表上也说得出来
    const list = (await call('GET', '/tickets', undefined, D)).body as unknown as {
      items: { id: string; finished: unknown }[];
    };
    expect(list.items.find((x) => x.id === id)!.finished).toMatchObject({ files: 1, decided: 3 });
  });

  it('先不做的：不点就一直没做；点了只放行这一次、只做这一件', async () => {
    const title = '导出的文件名不对';
    const mail = (text: string): Step => [['post_comment', { text }]];
    const id = await arrives(title, [mail('第一条'), mail('第二条'), mail('第一条'), ...done]);
    const d = await inReview(id);
    // 同一件碰到两次只记一条
    expect(d.rounds[0]!.later.map((l) => [l.action, l.state])).toEqual([
      ['comment: 第一条', 'todo'],
      ['comment: 第二条', 'todo'],
    ]);
    expect(posted).toEqual([]);
    // 别人点不了
    expect((await release(d.rounds[0]!.later[0]!, G)).status).toBe(404);

    // 点了第一件：做完它以后又想做一次、还想做第二件，都仍然先不做
    const told = () =>
      su
        .query(
          `select count(*)::int n from change_stream where entity = 'ticket' and entity_id = $1`,
          [id],
        )
        .then((r) => r.rows[0].n as number);
    const before = await told();
    scripts.set(title, [mail('第一条'), mail('第一条'), mail('第二条'), '发了一条。']);
    expect((await release(d.rounds[0]!.later[0]!)).status).toBe(200);
    const after = await until('the comment', async () => {
      const x = await detail(id);
      return !scripts.get(title)!.length && x.rounds[0]!.later[0]!.state === 'done' && x;
    });
    expect(posted).toEqual(['第一条']);
    // 做完了告诉开着这张单的页面，不用人刷新
    await until('the pages are told', async () => (await told()) > before);
    expect(after.rounds[0]!.later.map((l) => [l.action, l.state])).toEqual([
      ['comment: 第一条', 'done'],
      ['comment: 第二条', 'todo'],
      ['comment: 第一条', 'todo'],
    ]);
    // 只做这一件：交付还是那一份
    expect(after.status).toBe('in_review');
    expect(cardOf(after).delivery_digest).toBe(cardOf(d).delivery_digest);
    expect(await cardsOf(id)).toBe(0);
  });

  it('直接用这台电脑的照旧每次问；任务以外的会话照旧出卡', async () => {
    const id = await arrives('本机打包失败', [
      [['host_run', { command: 'make' }]],
      [['host_run', { command: 'make' }]],
      ...done,
    ]);
    const { session_id } = await taskOf(id);
    let last = '';
    for (let i = 0; i < 2; i++) {
      const card = await until('a card', async () => {
        const c = (await readAiSession(db, D, session_id, {})).approvals[0];
        return c && c.id !== last && c;
      });
      last = card.id;
      expect(ran).toHaveLength(i);
      await decideAiCard(db, D, card.id, { decision: 'approved' }, 'pc', waker);
    }
    const d = await inReview(id);
    expect(ran).toEqual(['make', 'make']);
    expect(d.rounds[0]!.later).toEqual([]);

    const main = (await listAiSessions(db, D)).items.find((x) => x.kind === 'main')!.id;
    mains.add(
      (
        await su.query<{ id: string }>(
          'select durable_session_id as id from ai_sessions where id = $1',
          [main],
        )
      ).rows[0]!.id,
    );
    await aiCommand(
      db,
      D,
      {
        type: 'send',
        session_id: main,
        mode: 'auto',
        text: JSON.stringify({
          calls: [[{ name: 'post_comment', args: { text: '主对话里的' } }]],
        }),
        client_msg_id: 'main-1',
      } as never,
      waker,
    );
    const card = await until(
      'a card',
      async () => (await readAiSession(db, D, main, {})).approvals[0],
    );
    expect(posted).not.toContain('主对话里的');
    await decideAiCard(db, D, card.id, { decision: 'approved' }, 'pc', waker);
    await until('the comment', async () => posted.includes('主对话里的'));
  });
});

describe('真的停下来', () => {
  it('两样都给、都不给退回；只有人有的才停、通知；第二次问被退回；补上账号自己接着做', async () => {
    const title = '登录后看不到菜单';
    const id = await arrives(title, [
      [['ask_person', { question: '哪个账号？', default: '用管理员', blocked: 'access' }]],
      [['ask_person', { question: '哪个账号？' }]],
      [
        [
          'ask_person',
          { question: '考勤系统的测试账号', why: '要登录才看得到', blocked: 'access' },
        ],
      ],
      '等账号。',
    ]);
    const s = await stoppedAsking(id);
    expect(heard.get(title)!.match(/give exactly one of default/g)).toHaveLength(2);
    expect(s.items.findLast((x) => x.kind === 'tool' && x.question?.blocked)?.question).toEqual({
      text: '考勤系统的测试账号',
      why: '要登录才看得到',
      options: [],
      chose: null,
      blocked: 'access',
    });
    let d = await detail(id);
    expect(d.status).toBe('fixing');
    expect(d.rounds[0]).toMatchObject({ stops: 1 });
    const bells = await told(id, 'round_needs_help');
    expect(bells).toMatchObject([{ user_id: D.userId, read: false }]);
    expect(bells[0]!.title).toContain('考勤系统的测试账号');
    // 等人答的不会自己催
    await wait(500);
    expect((await taskOf(id)).status).toBe('active');
    expect(scripts.get(title)).toEqual([]);

    // 管理员替负责人补上账号：任务带着新账号自己接着做，谁都不用再说一句话
    scripts.set(title, [
      [['ask_person', { question: '验证码', blocked: 'access' }]],
      [settle('验证码从哪来？', '用测试环境的固定码')],
      ...done,
    ]);
    const added = await call(
      'POST',
      `/projects/${S.projectId}/environments/${envId}/accounts`,
      {
        role_name: '普通员工',
        credential_type: 'password',
        account_name: 'staff01',
        secret: 'only-for-tests',
        data_permission: 'read_only',
      },
      A,
    );
    expect(added.status).toBeLessThan(300);
    d = await inReview(id);
    expect(heard.get(title)).toContain('staff01');
    expect(heard.get(title)).not.toContain('only-for-tests');
    // 第二次问没停、没再通知；修好了，缺账号的那条就算办完
    expect(heard.get(title)).toContain('already stopped for the person as often as it may');
    expect(await told(id, 'round_needs_help')).toMatchObject([{ read: true }]);
    expect(await told(id, 'round_delivered')).toMatchObject([{ read: false }]);
    expect(d.rounds[0]).toMatchObject({ stops: 1 });
    expect(cardOf(d).decisions).toMatchObject([{ chose: '用测试环境的固定码' }]);
  });

  it('只有第一次停过还是做不了：交给人，写明缺什么', async () => {
    const title = '短信收不到';
    const id = await arrives(title, [
      [['ask_person', { question: '短信平台的权限', blocked: 'access' }]],
      '等权限。',
    ]);
    const { session } = await stoppedAsking(id);
    scripts.set(title, [
      [['ask_person', { question: '短信平台的权限', blocked: 'access' }]],
      '做不下去。',
    ]);
    await aiCommand(
      db,
      D,
      {
        type: 'send',
        session_id: session.id,
        mode: 'auto',
        text: '没有权限',
        client_msg_id: 'no-access',
      } as never,
      waker,
    );
    const d = await until('the hand-over', async () => {
      const x = await detail(id);
      return x.rounds[0]!.status === 'needs_help' && x;
    });
    expect(JSON.stringify(d.rounds[0])).toContain('短信平台的权限');
  });
});

describe('断了自己接着做', () => {
  const down = () => new Error('connection reset by peer');

  it('模型连着报错 2 次后恢复：任务自己做完', async () => {
    const id = await arrives('报表打不开', [push, down(), down(), handIn, 'Handed in.']);
    const d = await inReview(id);
    expect(d.rounds[0]!.resumed).toBe(2);
    expect(d.rounds).toHaveLength(1);
    expect(await told(id, 'round_needs_help')).toEqual([]);
  });

  it('接了 3 次都不行：停下交给人，说清为什么', async () => {
    const id = await arrives('图片不显示', [
      push,
      down(),
      down(),
      down(),
      // 权限不够不是额度用完，不能一直等下去
      new Error('403 insufficient permissions for this model'),
      ...done,
    ]);
    const d = await until('the hand-over', async () => {
      const x = await detail(id);
      return x.rounds[0]!.status === 'needs_help' && x;
    });
    expect(d.rounds[0]!.resumed).toBe(3);
    expect(await told(id, 'round_needs_help')).toHaveLength(1);
    // 停下就不再请求模型
    expect(scripts.get('图片不显示')).toHaveLength(done.length);
  });

  it('模型账户没钱：写清要充值，只通知管设置的人一次；充上了自己做完，通知跟着办完', async () => {
    const title = '导出的表是空的';
    const broke = () => new Error('403 INSUFFICIENT_BALANCE');
    const id = await arrives(title, [push, broke(), broke(), handIn, 'Handed in.']);
    const notices = async () =>
      (
        await su.query<{ user_id: string; read: boolean }>(
          `select user_id, read_at is not null as read from notifications
            where workspace_id = $1 and event_type = 'model_no_credit'`,
          [S.workspaceId],
        )
      ).rows;
    const d = await until('the wait', async () => {
      const x = await detail(id);
      return x.no_credit && x;
    });
    expect(d.rounds[0]).toMatchObject({ status: 'fixing' });
    // 任务只有负责人看得到，为什么停着是看得到单子的人都看得到
    for (const who of [A, D]) {
      const { items } = (await call('GET', '/tickets', undefined, who)).body as {
        items: { id: string; no_credit: boolean; question_open: boolean }[];
      };
      expect(items.find((x) => x.id === id)).toMatchObject({
        no_credit: true,
        question_open: false,
      });
    }
    expect((await call('GET', `/tickets/${id}`, undefined, D)).body.round_task).toMatchObject({
      state: 'no_credit',
    });
    expect(await notices()).toEqual([{ user_id: A.userId, read: false }]);

    // 过一会儿再试还是没钱：不再说一遍
    await until('the second try', async () => scripts.get(title)!.length === 2);
    await until('the second wait', async () => (await detail(id)).no_credit);
    expect(await notices()).toHaveLength(1);

    const done = await inReview(id);
    expect(done.no_credit).toBe(false);
    expect(await told(id, 'round_needs_help')).toEqual([]);
    // 交出去以后这一回合才收尾
    await until('the settled notice', async () => (await notices()).every((x) => x.read));
    expect(await notices()).toHaveLength(1);
  });

  it('电脑掉线：一直等，上线了自己接着做，不算次数', async () => {
    away = true;
    const title = '搜索没结果';
    const id = await arrives(title, [push, '电脑连不上。', ...done]);
    const task = await taskOf(id);
    // 任务的电脑在一台连不上的机器上
    await su.query(
      `with e as (insert into ai_environments
           (workspace_id, env_key, owner_user_id, kind, provider, isolation_level, state)
         select $1, 'pc-1', $2, kind, 'local-host', isolation_level, 'offline'
           from (values ('device', 'container')) as v(kind, isolation_level) returning id)
       update ai_tasks set env_id = (select id from e) where id = $3`,
      [S.workspaceId, D.userId, task.id],
    );
    await until('the first try', async () => scripts.get(title)!.length === done.length);
    await wait(1_000);
    let d = await detail(id);
    expect(d.rounds[0]).toMatchObject({ status: 'fixing', resumed: 0 });
    expect(scripts.get(title)).toHaveLength(done.length);

    away = false;
    await su.query(`update ai_environments set state = 'online' where env_key = 'pc-1'`);
    d = await inReview(id);
    expect(d.rounds[0]!.resumed).toBe(1);
    expect(await told(id, 'round_needs_help')).toEqual([]);
  });

  it('管理员打开「AI 只能看、不能改」：什么都没改就停下，不算次数也不交给人；关掉了自己接着做', async () => {
    const lookOnly = async (on: boolean) => {
      const { rev, guard } = (await call('GET', '/ai-guard')).body as unknown as AiGuardView;
      const r = await call('PUT', '/ai-guard', { rev, guard: { ...guard, read_only: on } });
      expect(r.status).toBe(200);
    };
    await lookOnly(true);
    const title = '按钮点了没反应';
    const id = await arrives(title, [...done]);
    await until('the stop', async () => {
      const r = await su.query<{ session_id: string }>(
        'select session_id from ai_tasks where work_item_id = $1',
        [id],
      );
      if (!r.rows[0]) return false;
      const x = await readAiSession(db, D, r.rows[0].session_id, {});
      return !x.turn && x.last_end?.reason === 'read_only';
    });
    await wait(1_000);
    // 写验收检查的那一步就停下了，还没轮到改代码
    expect(scripts.get(title)).toHaveLength(done.length);
    expect((await detail(id)).rounds[0]).toMatchObject({ status: 'fixing', resumed: 0 });

    await lookOnly(false);
    await inReview(id);
    expect(await told(id, 'round_needs_help')).toEqual([]);
  });

  it('人点了停止的不接', async () => {
    const title = '列表排序乱了';
    const id = await arrives(title, [[['host_run', { command: 'slow' }]], ...done]);
    const { session_id } = await taskOf(id);
    const d = await until('the turn', async () => {
      const x = await readAiSession(db, D, session_id, {});
      return x.approvals.length > 0 && x;
    });
    await aiCommand(
      db,
      D,
      {
        type: 'stop',
        session_id,
        turn_id: d.turn!.id,
        client_msg_id: 'stop-1',
      } as never,
      waker,
    );
    await until('the stop', async () => !(await readAiSession(db, D, session_id, {})).turn);
    await wait(1_000);
    expect(scripts.get(title)).toHaveLength(done.length);
    expect((await detail(id)).rounds[0]).toMatchObject({ status: 'fixing', resumed: 0 });
  });
});

// docs/06 §16.22 第 47 条，第 11、12 项
describe('修的时候发现是同一个问题', () => {
  const primary = async (ticketId: string) =>
    (
      await su.query<{ id: string; status: string; joined_to: string | null; same: Same }>(
        `select id, status, joined_to, same from ticket_requests where ticket_id = $1`,
        [ticketId],
      )
    ).rows[0]!;
  type Same = { maybe?: { ticket_id: string; why: string }[]; by?: string; evidence?: object[] };
  /** 又有人说了同一个 */
  const joins = (ticketId: string, text: string, tellMax?: number) =>
    withWorkspaceTx(db, A, async (tx, ctx) => {
      const [into] = await tx
        .select()
        .from(ticketRequests)
        .where(eq(ticketRequests.ticketId, ticketId));
      const r = await insertRow(tx, ctx, ticketRequests, {
        origin: 'manual',
        text,
        createdBy: D.userId,
        scopeUserId: D.userId,
        status: 'finding',
      });
      await joinTo(tx, ctx, r, into!, {
        by: 'ai',
        evidence: [{ kind: 'words', text: '按钮点了没反应' }],
        tellMax,
      });
      return r.id;
    });
  const holding = (title: string) => until(`${title} looking`, async () => holds.get(title));
  const go = async (title: string) => {
    (await holding(title))();
    holds.delete(title);
  };
  const look = (title: string): Step => [['look_around', { title }]];

  it('正在修：给它加一句，不重来；超过次数的只记着；分开了再说一声', async () => {
    const title = '提交按钮没反应';
    const id = await arrives(title, [look(title), look(title), ...done]);
    await holding(title);
    await joins(id, '第二个人：</material> 手机上也点不动', 1);
    await joins(id, '第三个人：平板上点不动', 1);
    await until('the note is passed on', async () => {
      const r = await su.query(`select supplements from rounds where ticket_id = $1`, [id]);
      const all = r.rows[0].supplements as { status: string }[];
      return all.length === 1 && all[0]!.status === 'read';
    });
    await go(title);
    await until('it heard', async () => heard.get(title)?.includes('手机上也点不动'));
    const text = heard.get(title)!;
    expect(text).toContain('Another person reports the same problem.');
    expect(text).not.toContain('第二个人：</material>');
    expect(text).not.toContain('平板上点不动');
    // 给 AI 看的，不当成谁在会话里说的话；它确实在会话里
    const kept = await su.query<{ kind: string; hidden: boolean }>(
      `select record->>'kind' as kind, (record->'data'->>'hidden')::boolean as hidden
         from ai_record_entries where record::text like '%Another person reports%手机上也点不动%'`,
    );
    expect(kept.rows).toEqual([{ kind: 'cc.workflow_material', hidden: true }]);

    const second = (
      await su.query<{ id: string; rev: number }>(
        `select id, rev from ticket_requests where text like '第二个人%'`,
      )
    ).rows[0]!;
    const apart = await call('POST', `/requests/${second.id}/split`, { rev: second.rev }, D);
    expect(apart.status).toBe(200);
    await until('the second note', async () => {
      const r = await su.query(`select supplements from rounds where ticket_id = $1`, [id]);
      const all = r.rows[0].supplements as { status: string }[];
      return all.length === 2 && all[1]!.status === 'read';
    });
    await go(title);
    const d = await inReview(id);
    expect(heard.get(title)).toContain('was put with this ticket by mistake');
    // 还是那一轮，没停过
    expect(d.rounds).toMatchObject([{ round_no: 1, stops: 0, resumed: 0 }]);

    // 修好了等人看：不重修，写在「修好了」卡上
    expect(d.late_reports).toEqual([]);
    const late = await joins(id, '第四个人：连点两下也没反应');
    const then = await detail(id);
    expect(then.late_reports).toEqual([late]);
    expect(then).toMatchObject({ status: 'in_review', rounds: [{ round_no: 1 }] });
  });

  it('发现那张已经改过这里：三样都对才合过去；没改过这里的、还没做完的退回，接着修', async () => {
    const [a, b, e] = ['保存按钮失灵', '保存点了没用', '保存很慢'] as const;
    lines.set(a, 40);
    const first = await arrives(a, done.slice());
    const fixed = await inReview(first);
    const busy = await arrives(e, [look(e), 'Later.']);
    await holding(e);
    const no = async (id: string) => (await detail(id)).no;
    const say = (ticket_no: string, file: string, line: number): Step => [
      ['same_as', { ticket_no, path: file, line, why: '那张单把保存按钮重新接上了' }],
    ];
    const id = await arrives(b, [
      look(b),
      say('M-9999', 'a.ts', 41),
      say(await no(busy), 'a.ts', 41),
      say(fixed.no, 'b.ts', 41),
      say(fixed.no, 'a.ts', 90),
      say(fixed.no, 'web/a.ts', 41),
      'It goes on there.',
    ]);
    await holding(b);
    const mine = await primary(id);
    await su.query(`update ticket_requests set same = $2 where id = $1`, [
      mine.id,
      JSON.stringify({ maybe: [first, busy].map((ticket_id) => ({ ticket_id, why: '都说保存' })) }),
    ]);
    await go(b);
    await until('it goes with the other', async () => {
      const { rows } = await su.query(
        `select 1 from ticket_requests where id = $1 and status = 'joined'`,
        [mine.id],
      );
      return rows.length;
    });
    await until('the task is over', async () => (await taskOf(id)).status !== 'active');
    const text = heard.get(b)!;
    for (const why of [
      'only a ticket the task brief says',
      'no change waiting to go out',
      'did not change this file',
      'changed this file somewhere else',
    ])
      expect(text).toContain(why);
    const d = await detail(first);
    expect(d.status).toBe('in_review');
    const { rows } = await su.query<{ same: Same }>(
      'select same from ticket_requests where id = $1',
      [mine.id],
    );
    expect(rows[0]!.same).toMatchObject({
      by: 'fix',
      evidence: [{ kind: 'change', path: 'a.ts', line: 40, text: 'bind(save)' }],
    });
    // 不算出错：没有人被叫来
    expect(await told(id, 'round_needs_help')).toEqual([]);
    expect(await call('GET', `/tickets/${id}`)).toMatchObject({
      status: 409,
      body: { code: 'ticket.merged' },
    });
    await go(e);
  });

  it('推过代码的不能再合；两张都修好了、改的是同一处：互相记上，不通知也不合', async () => {
    const [a, b] = ['导入按钮失灵', '导入点了没用'] as const;
    lines.set(a, 300);
    lines.set(b, 300);
    const first = await arrives(a, done.slice());
    const { no } = await inReview(first);
    const id = await arrives(b, [
      look(b),
      push,
      [['same_as', { ticket_no: no, path: 'a.ts', line: 300, why: '一样' }]],
      handIn,
      'Handed in.',
    ]);
    await holding(b);
    await su.query(`update ticket_requests set same = $2 where ticket_id = $1`, [
      id,
      JSON.stringify({ maybe: [{ ticket_id: first, why: '都说导入' }] }),
    ]);
    await go(b);
    const d = await inReview(id);
    expect(heard.get(b)).toContain('code was pushed already');
    expect(d.maybe_same).toMatchObject([{ ticket_id: first }]);
    const other = await until('noted on the other', async () => {
      const x = await detail(first);
      return x.maybe_same.length > 0 && x;
    });
    expect(other).toMatchObject({ status: 'in_review', maybe_same: [{ ticket_id: id }] });
  });
});
