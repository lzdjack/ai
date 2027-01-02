// End-to-end smoke of a manual ticket's first round (docs/06 §3.1, §3.2, §5.7; 07 P4): create the
// ticket over HTTP, play the executor over the real RunnerTransport (prepare → fix → replay), let
// cc-sys check the facts against the code platform, and read the delivery card. No Docker, no model.
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  EVIDENCE_TYPES,
  evidenceName,
  RECORDING_NAMES,
  RUNNER_PATHS,
  STEP_LOG_NAME,
  diffName,
  type AcceptanceHandover,
  type CodeSourceConnector,
  type AiClaim,
  type AiTaskResult,
  type DeliveryCard,
  type EngineRouteList,
  type EngineScoreCompare,
  type HeartbeatResponse,
  type RoundRecord,
  type SecondReview,
  type StepAssignment,
  type TicketDetail,
  type TicketSummary,
} from '@cloudcraft/core-protocol';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { openFromServer } from '@cloudcraft/core-protocol/envelope';
import { botAccounts } from '../src/service/env-account-service.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { requestCheck, sessionStep } from '../src/service/ai-node-service.ts';
import { createTask } from '../src/service/ai-task-service.ts';
import { workTools } from '../src/ai/work-tools.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { projects, sharedLessons, tickets } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { reapExpiredLeases } from '../src/orchestrator/effects.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { purgeExpiredEvidence } from '../src/service/evidence-service.ts';
import { ModelProxyError, type ModelProxy } from '../src/service/model-proxy.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { readEvalCases, replayLessons, replayOf } from '../src/service/eval-replay-service.ts';
import {
  evalCasesOfRuns,
  findEvalRuns,
  finishEvalRun,
  recordEvalResult,
  scoreEvalRuns,
  startEvalRun,
  type EvalStage,
} from '../src/service/eval-run-service.ts';
import { routeStepConfig } from '../src/service/engine-route-service.ts';
import { cancelTicket, roundStepFinished } from '../src/service/ticket-service.ts';
import { localVault } from '../src/service/vault.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import * as aiStep from './ai-step.ts';
import type { TaskPlay } from './ai-step.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { runnerKeys, viaGitProxy } from './runner-rpc.ts';
import { newTicket } from './new-ticket.ts';
import { createAiTopic, openProjectSession } from '../src/service/ai-colleague-service.ts';
import { addSkillVersion } from './skills.ts';

const TOKEN = 'glpat-ticket-test-0001';
/** branch heads the platform reports: remote id + branch → sha */
const heads = new Map<string, string>();
const fake: CodeSourceConnector = {
  manifest: {
    id: 'connector-fake',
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
      'index.html': '<div id="root"></div>',
    })[p] ?? null,
  listBranches: async () => [],
  branchHead: async (_c, _k, id, branch) => heads.get(`${id}:${branch}`) ?? null,
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer x' }),
  // merges and MRs belong to the delivery segment (delivery.int.test.ts)
  openMergeRequest: () => Promise.reject(new Error('not used here')),
  getMergeRequest: () => Promise.reject(new Error('not used here')),
  mergeMergeRequest: () => Promise.reject(new Error('not used here')),
  closeMergeRequest: () => Promise.resolve(),
  deleteBranch: () => Promise.resolve(),
  isAncestor: () => Promise.resolve(false),
  // links look like http://git.test/<path>
  readLink: async (_c, _k, url) => {
    if (!url.startsWith('http://git.test/')) return null;
    const path = url.slice('http://git.test/'.length);
    return {
      path,
      text:
        path === 'team/rules.md'
          ? '# 团队规范\n1. 先写测试。\n密码: hunter2\n'
          : path.endsWith('long.md')
            ? 'x'.repeat(20_001)
            : null,
    };
  },
};

let t: TestDb;
let db: Db;
let su: pg.Client;
/** the executor here pushes through the Git proxy to a fake platform (06 §16.13) */
const rpc = viaGitProxy({ query: (q, v) => su.query(q, v) });
let A: Space;
let sys: SysLoop;
let server: ReturnType<typeof buildApp>;
let owner = '';
let runnerAuth = '';
/** this runner's bot_exec private key: opens the envelopes it is handed */
let runnerExecKey = '';
/** the test environment's accounts, as the Bot may sign in as them (06 §5.2 browser_login) */
const ENV_PASSWORD = 'env-pass-3f9b21';
const envAccountRefs: string[] = [];
const envAccountFlows: string[] = [];
// the model behind the model proxy, for the second look at a delivery: streams what `reply` says
const modelCalls: {
  body: { model: string; messages: { role: string; content: string }[]; tools?: unknown[] };
}[] = [];
let reply = (): unknown => ({ findings: [] });
let hold: Promise<void> | null = null;
const model = http.createServer((req, res) => {
  let text = '';
  req.on('data', (d: Buffer) => (text += d.toString()));
  req.on('end', async () => {
    modelCalls.push({ body: JSON.parse(text) });
    await hold;
    res.setHeader('content-type', 'text/event-stream');
    const chunk = (delta: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({ id: 'r', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    res.end(
      `${chunk({ role: 'assistant', content: JSON.stringify(reply()) }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`,
    );
  });
});
let modelSetUp = true;
const proxy: ModelProxy = {
  info: async () => ({
    api: 'openai-completions',
    model: 'server-model',
    address: 'server-address',
    port: (model.address() as { port: number }).port,
    key: { public_key: '', fingerprint: '' },
  }),
  try: () => Promise.reject(new Error('not used here')),
  openRound: async (_token, o) => {
    if (!modelSetUp) throw new ModelProxyError('/rounds/open', 409);
    return { api: 'openai-completions', model: o.model ?? 'server-model' };
  },
  closeRound: async () => ({ requests: 1, failed: 0, ms: 5, input: 100, output: 20, cacheRead: 0 }),
};
const { settings } = testAccounts();
const sources = testSources(new Map([['connector-fake', fake]]));

async function call(
  method: string,
  url: string,
  payload?: unknown,
  auth = `Bearer ${owner}`,
  headers: Record<string, string> = {},
) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: { authorization: auth, ...headers },
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;
/** one tool of the AI colleague, run as this person (the confirm card before it: test/ai/work.int.test.ts) */
async function aiTool(
  name: string,
  args: object,
  who: { userId: string; workspaceId: string } = A,
  sessionId: string = crypto.randomUUID(),
) {
  const tool = workTools({
    db,
    vault: localVault(db, sources, undefined),
    plugins: undefined,
    evidenceDir: path.join(os.tmpdir(), 'cc-evidence'),
  }).find((x) => x.name === name)!;
  return tool.run(args, {
    sessionId,
    userId: who.userId,
    workspaceId: who.workspaceId,
    idempotencyKey: crypto.randomUUID(),
    outlet: { durableSessionId: crypto.randomUUID(), token: 1, callKey: '1' },
    signal: new AbortController().signal,
  });
}
const sha = () => crypto.randomBytes(20).toString('hex');

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'tk-a');
  await new Promise<void>((r) => model.listen(0, '127.0.0.1', r));
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    modelProxy: proxy,
  });
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
    // no model of the server's: only workspaces that name one have their deliveries looked at again
    second: {
      model: null,
      timeoutMs: 1500,
      proxy,
      evidenceDir: path.join(os.tmpdir(), 'cc-evidence'),
    },
  });
  owner = signAccessToken(settings, A.userId);

  // a writable repo in A's project, probed, and a test environment
  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake',
    name: 'GL',
    config: {},
    credential: { token: TOKEN },
  });
  const att = await call('POST', `${ws()}/repos/batch-attach`, {
    connector_id: conn.body.id,
    remote_ids: ['21'],
  });
  const repo = (att.body.items as { id: string }[])[0]!;
  await call('PATCH', `${ws()}/repos/${repo.id}`, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });
  const testEnv = await call('POST', `${ws()}/projects/${A.projectId}/environments`, {
    env_code: 'test',
    name: 'Test',
    env_tier: 'test_gate',
    entry_url: 'http://env.test/',
  });
  for (const [role, perm] of [
    ['普通员工', 'read_only'],
    ['部门主管', 'read_write'],
  ] as const) {
    const a = await call(
      'POST',
      `${ws()}/projects/${A.projectId}/environments/${testEnv.body.id as string}/accounts`,
      {
        role_name: role,
        credential_type: 'password',
        account_name: role === '普通员工' ? 'emp_test01' : 'dept_lead02',
        secret: ENV_PASSWORD,
        data_permission: perm,
      },
    );
    expect(a.status).toBe(201);
    envAccountFlows.push(a.body.flow_id as string);
  }

  const { token } = await withWorkspaceTx(
    db,
    { userId: A.userId, workspaceId: A.workspaceId },
    (tx, ctx) => issueEnrollToken(tx, ctx, { name: 'r' }),
  );
  const keys = runnerKeys();
  const reg = await call(
    'POST',
    RUNNER_PATHS.registerRunner,
    { enroll_token: token, ...keys.fields },
    '',
  );
  runnerAuth = `Runner ${reg.body.runner_id}:${keys.secret}`;
  runnerExecKey = keys.execKey;
  // the try-logins of the accounts above: done, so they are not left in the queue
  const tries: StepAssignment[] = [];
  for (let i = 0; tries.length < envAccountFlows.length && i < 50; i++) {
    const hb = (await rpc(server, runnerAuth, 'heartbeatAndPoll', { free_slots: 8, leases: [] }))
      .body as unknown as HeartbeatResponse;
    tries.push(...hb.assigned.filter((x) => envAccountFlows.includes(x.flow_instance_id)));
    if (tries.length < envAccountFlows.length) await new Promise((r) => setTimeout(r, 100));
  }
  tries.sort(
    (x, y) =>
      envAccountFlows.indexOf(x.flow_instance_id) - envAccountFlows.indexOf(y.flow_instance_id),
  );
  for (const s of tries) {
    const targets = (s.config.targets ?? []) as { credential_ref: string; account_id: string }[];
    envAccountRefs.push(...targets.map((x) => x.credential_ref));
    await rpc(server, runnerAuth, 'completeRoundStep', {
      work_item_id: s.work_item_id,
      lease_token: s.lease_token,
      fence: s.fence,
      outcome: 'done',
      output: { results: targets.map((x) => ({ ...x, state: 'ok', opened: true, ms: 10 })) },
    });
  }
  expect(envAccountRefs).toHaveLength(2);
});
afterAll(async () => {
  await sys?.stop();
  await server?.close();
  model.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

/**
 * The executor: takes the ticket's first step, then each next one through take_next. It asks for
 * several steps at once, since tickets other tests left unplayed are queued ahead of this one.
 */
/**
 * This flow's next step, as a heartbeat hands it out. A heartbeat leases the oldest due steps of any
 * flow up to its free slots, and this test runner works only the flow it plays: the others stay leased
 * until the lease reaper puts them back at the front of the queue, where they can fill every slot of a
 * later heartbeat. So it beats again while steps of other flows come back, as a busy executor would.
 */
async function takeStep(flowId: string, body: Record<string, unknown> = {}) {
  for (;;) {
    const hb = (
      await rpc(server, runnerAuth, 'heartbeatAndPoll', { free_slots: 8, leases: [], ...body })
    ).body as unknown as HeartbeatResponse;
    const mine = hb.assigned.find((s) => s.flow_instance_id === flowId);
    if (mine || hb.assigned.length === 0) return mine;
  }
}

/** the task changing code for the AI step, once the blind task wrote no acceptance check */
const nodeTask = async (flowId: string) => {
  await aiStep.playBlindTask(su, db, flowId);
  return aiStep.nodeTask(su, flowId);
};
const nodeMaterial = (flowId: string, nodeKey?: string) => aiStep.nodeMaterial(su, flowId, nodeKey);
const aiStepRunning = (flowId: string) => aiStep.aiStepRunning(su, flowId);
const playTask = (flowId: string, fix: TaskPlay) => aiStep.playTask(su, db, flowId, fix);

/** Runs the executor's steps up to the AI step and waits for its task to open. */
async function playUntilTask(flowId: string) {
  const seen: StepAssignment[] = [];
  let step = await takeStep(flowId);
  while (step) {
    seen.push(step);
    const r = await rpc(server, runnerAuth, 'completeRoundStep', {
      work_item_id: step.work_item_id,
      lease_token: step.lease_token,
      fence: step.fence,
      outcome: 'done',
      output: step.node_key === 'prepare' ? { branch: step.config.branch } : {},
      take_next: true,
    });
    expect(r.status).toBe(200);
    step = r.body.next as StepAssignment | undefined;
  }
  await nodeTask(flowId);
  return seen;
}

/**
 * Plays a round: the executor's steps as it would report them, the AI step as its task would do it.
 * The replay reads what the task pushed (its `changes`), so the verify output carries them.
 */
async function playRound(
  flowId: string,
  outputs: {
    fix: TaskPlay;
    verify: (s: StepAssignment) => Record<string, unknown> | Promise<Record<string, unknown>>;
    /** what prepare reports; by default the branch the plan names */
    prepare?: Record<string, unknown>;
  },
) {
  const seen: StepAssignment[] = [];
  const fix = outputs.fix;
  const read = fix.diagnosis
    ? {}
    : {
        delivery: fix.delivery,
        changes: fix.changes ?? [],
        touched_tests: fix.touched_tests ?? [],
      };
  let step = await takeStep(flowId);
  for (;;) {
    while (step) {
      seen.push(step);
      const output =
        step.node_key === 'verify'
          ? { ...read, ...(await outputs.verify(step)) }
          : step.node_key === 'prepare'
            ? { branch: step.config.branch, ...outputs.prepare }
            : {};
      const r = await rpc(server, runnerAuth, 'completeRoundStep', {
        work_item_id: step.work_item_id,
        lease_token: step.lease_token,
        fence: step.fence,
        outcome: 'done',
        output,
        take_next: true,
      });
      expect(r.status).toBe(200);
      step = r.body.next as StepAssignment | undefined;
    }
    if (!(await aiStepRunning(flowId))) return seen;
    await playTask(flowId, fix);
    step = await takeStep(flowId);
  }
}

async function waitStatus(ticketId: string, want: string) {
  for (let i = 0; i < 100; i++) {
    const d = await call('GET', `${ws()}/tickets/${ticketId}`);
    if (d.body.status === want) return d.body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`ticket never reached ${want}`);
}

describe('手动建单与第一轮交付（P4 端到端冒烟）', () => {
  it('生产环境只给「只能查看」的账号：页面里跑的是 Bot 的构建，能绕过按钮上的只读拦截（06 §5.2）', () => {
    const row = (roleName: string, dataPermission: string) =>
      ({
        roleName,
        accountName: null,
        identity: '王敏',
        credentialType: 'cookie',
        secretId: crypto.randomUUID(),
        dataPermission,
        deletedAt: null,
      }) as never;
    const rows = [row('只读', 'read_only'), row('可改', 'read_write')];
    expect(botAccounts('production', rows).map((a) => a.role)).toEqual(['只读']);
    expect(
      botAccounts('test_gate', rows).map((a) => [a.role, a.read_only, a.account_name]),
    ).toEqual([
      ['只读', true, '王敏'],
      ['可改', false, '王敏'],
    ]);
  });

  it('建单 → 执行器跑完三个节点 → 宿主机核对分支提交 → 待我审核，交付卡上的提交号就是代码平台上 fix/ 分支的头', async () => {
    const created = await newTicket(db, A, {
      title: '审批列表按提交时间排序反了',
      body: '最新的在最下面',
      reproSteps: ['打开 /#/approvals'],
    });
    expect(created).toMatchObject({ no: 'M-1', status: 'fixing', current_round: 1 });
    const head = sha();
    const base = sha();
    const branch = 'fix/main/M-1';
    const ACCEPT = 'demo-web/src/pages/approvals/newest-first.test.ts';
    const seen = await playRound(created.flow_id as string, {
      fix: {
        // first a task that cannot see the change writes the acceptance check (06 §16.12 第 2 步)
        acceptance: { tests: [ACCEPT], expected_failure: 'expected 3 to be 1' },
        delivery: {
          root_cause: 'sort.ts compared strings',
          summary: 'compare timestamps',
          verification: 'vitest',
          repro_tests: ['demo-web/src/sort.test.ts'],
        },
        changes: [
          {
            repo: 'demo-web',
            base_sha: base,
            head_sha: head,
            files: ['M src/pages/approvals/sort.ts', 'A src/pages/approvals/sort.test.ts'],
            added: 12,
            deleted: 1,
          },
        ],
        touched_tests: [],
      },
      verify: async (s) => {
        // the replay signs in as the account a browser repro names: only the executor holding the
        // step opens its password
        const got = await rpc(server, runnerAuth, 'fetchCredential', {
          work_item_id: s.work_item_id,
          lease_token: s.lease_token,
          fence: s.fence,
          secret_id: envAccountRefs[0]!,
        });
        expect(got.status).toBe(200);
        expect(openFromServer(runnerExecKey, got.body as never).secret).toBe(ENV_PASSWORD);
        heads.set(`21:${branch}`, head);
        const acc = s.config.acceptance as AcceptanceHandover;
        return {
          verdict: {
            repro_fails_before: true,
            repro_passes_after: true,
            repro_fails_reversed: true,
            acceptance_fails_before: true,
            acceptance_passes_after: true,
            acceptance_fails_reversed: true,
            typecheck: true,
            tests: true,
          },
          results: {
            'base-repro-demo-web': 1,
            'base-accept-demo-web': 1,
            'head-repro-demo-web': 0,
            'head-typecheck-demo-web': 0,
            'head-tests-demo-web': 0,
            'head-accept-demo-web': 0,
            'reverse-repro-demo-web': 1,
            'reverse-accept-demo-web': 1,
          },
          acceptance_id: acc.id,
          pushed: [{ repo: 'demo-web', branch, head_sha: head }],
          digests: {},
        };
      },
    });
    expect(seen.map((s) => s.node_key)).toEqual(['prepare', 'verify']);
    // who the Bot may sign in as, by role; the plan carries references, never the password
    const accounts = [
      {
        role: '普通员工',
        account_name: 'emp_test01',
        credential_type: 'password',
        credential_ref: envAccountRefs[0],
        read_only: true,
      },
      {
        role: '部门主管',
        account_name: 'dept_lead02',
        credential_type: 'password',
        credential_ref: envAccountRefs[1],
        read_only: false,
      },
    ];
    expect(seen[1]!.config.env_accounts).toEqual(accounts);
    const plan = (
      await su.query('select plan from flow_instances where id = $1', [created.flow_id])
    ).rows[0].plan;
    expect(JSON.stringify(plan)).not.toContain(ENV_PASSWORD);
    expect(seen[0]!.config.branch).toBe('fix/main/M-1');
    // a first round starts a new branch, never continues one already on the platform
    expect(seen[0]!.config.fresh).toBe(true);
    expect(seen[1]!.config.env_url).toBe('http://env.test/');
    // the acceptance check came first, from a task of its own on its own branch: it read the ticket,
    // not the change, which did not exist yet (06 §16.12 第 2 步)
    const blind = (
      await su.query(
        `select t.id, t.branch, t.status, t.created_at, i.payload, s.title
           from ai_tasks t join ai_inbox i on i.session_id = t.session_id
           join ai_sessions s on s.id = t.session_id
          where t.workflow_instance_id = $1 and t.kind = 'acceptance' order by i.order_no limit 1`,
        [created.flow_id],
      )
    ).rows[0];
    // the round's branch with a suffix: a team that limits branch names to fix/* lets it push too
    expect(blind).toMatchObject({ branch: 'fix/main/M-1-acceptance', status: 'done' });
    // told apart from the fixing task of the same ticket in the task list; the brief keeps the title
    expect(blind.title).toBe(`写验收测试 · ${blind.payload.brief.title}`);
    expect(blind.payload.brief).toMatchObject({
      writes_acceptance: true,
      repro: '1. 打开 /#/approvals',
    });
    expect(blind.payload.brief.workflow_round).toBeUndefined();
    const check = (
      await su.query(
        `select id, kind, author_kind, branch, tests, expected_outcome from acceptance_checks
          where work_item_id = $1`,
        [created.id],
      )
    ).rows;
    expect(check).toEqual([
      {
        id: expect.any(String),
        kind: 'repro',
        author_kind: 'blind_session',
        branch: blind.branch,
        tests: [ACCEPT],
        expected_outcome: 'expected 3 to be 1',
      },
    ]);
    expect(seen[1]!.config.acceptance).toMatchObject({
      id: check[0].id,
      branch: blind.branch,
      tests: [ACCEPT],
      expected: 'expected 3 to be 1',
    });
    // the AI step was the fixer's task on the round's branch (06 §16.2 D6): its brief is the ticket,
    // and it is closed for changes once handed to the checks
    const task = (
      await su.query(
        `select t.branch, t.status, t.owner_user_id, t.round_no, t.created_at, i.payload
           from ai_tasks t join ai_inbox i on i.session_id = t.session_id
          where t.workflow_instance_id = $1 and t.kind = 'code' order by i.order_no limit 1`,
        [created.flow_id],
      )
    ).rows[0];
    expect(task.created_at.getTime()).toBeGreaterThan(blind.created_at.getTime());
    expect(task).toMatchObject({
      branch: 'fix/main/M-1',
      status: 'done',
      owner_user_id: A.userId,
      round_no: 1,
    });
    expect(task.payload.brief).toMatchObject({ workflow_round: 1, repro: '1. 打开 /#/approvals' });
    // the replay checks what the task pushed, on its branch
    expect(seen[1]!.config.task_delivery).toMatchObject({
      branch: 'fix/main/M-1',
      heads: { 'demo-web': head },
      repro_tests: ['demo-web/src/sort.test.ts'],
    });

    const d = await waitStatus(created.id as string, 'in_review');
    const card = (d.rounds as { delivery: DeliveryCard }[])[0]!.delivery;
    expect(card.repos).toEqual([
      {
        repo: 'demo-web',
        branch: 'fix/main/M-1',
        base_sha: base,
        head_sha: head,
        files: expect.any(Array),
        added: 12,
        deleted: 1,
      },
    ]);
    expect(card).toMatchObject({
      root_cause: 'sort.ts compared strings',
      risk_level: 'L0',
      // no route picked one and the workspace names none: the server's model
      model: null,
      touched_tests: [],
    });
    expect(card.checks.every((c) => c.ok)).toBe(true);
    expect(card.delivery_digest).toMatch(/^[0-9a-f]{64}$/);
    const slices = await su.query('select head_sha, branch from round_repo_slices');
    expect(slices.rows).toEqual([{ head_sha: head, branch: 'fix/main/M-1' }]);
    // the replay verdict keeps the executor's signature of the result it came with (06 §5.7)
    const verified = await su.query<{ attestation: Record<string, string> }>(
      'select attestation from verify_runs',
    );
    expect(verified.rows[0]!.attestation).toMatchObject({
      runner_id: runnerAuth.split(/[ :]/)[1],
      key_fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
      digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      signature: expect.any(String),
    });
    // the check runner judged the task's commit (06 §16.12): one piece of evidence per run, the repro
    // failing at base and again with the fix taken out, passing at the fix
    const judged = await su.query(
      `select v.result, v.level, v.commit_sha, v.reasons, v.evidence_ids
         from gate_verdicts v join ai_tasks t on t.id = v.task_id
        where t.workflow_instance_id = $1`,
      [created.flow_id],
    );
    expect(judged.rows).toEqual([
      {
        result: 'pass',
        level: 'L0',
        commit_sha: head,
        reasons: [],
        evidence_ids: expect.any(Array),
      },
    ]);
    const evidence = await su.query(
      `select kind, repo, ok, commit_sha, exit_code, check_id from evidence_items
        where id = any($1::uuid[]) order by kind`,
      [judged.rows[0].evidence_ids],
    );
    const accepted = { check_id: check[0].id };
    const own = { check_id: null };
    expect(evidence.rows).toEqual([
      {
        kind: 'base-accept',
        repo: 'demo-web',
        ok: true,
        commit_sha: base,
        exit_code: 1,
        ...accepted,
      },
      { kind: 'base-repro', repo: 'demo-web', ok: true, commit_sha: base, exit_code: 1, ...own },
      {
        kind: 'head-accept',
        repo: 'demo-web',
        ok: true,
        commit_sha: head,
        exit_code: 0,
        ...accepted,
      },
      { kind: 'head-repro', repo: 'demo-web', ok: true, commit_sha: head, exit_code: 0, ...own },
      { kind: 'head-tests', repo: 'demo-web', ok: true, commit_sha: head, exit_code: 0, ...own },
      {
        kind: 'head-typecheck',
        repo: 'demo-web',
        ok: true,
        commit_sha: head,
        exit_code: 0,
        ...own,
      },
      {
        kind: 'reverse-accept',
        repo: 'demo-web',
        ok: true,
        commit_sha: head,
        exit_code: 1,
        ...accepted,
      },
      { kind: 'reverse-repro', repo: 'demo-web', ok: true, commit_sha: head, exit_code: 1, ...own },
    ]);
    // only the check runner's account writes them: the runtime account reads them, and nothing more
    const app = new pg.Client({ connectionString: t.appUrl });
    await app.connect();
    try {
      await app.query(`select set_config('app.current_workspace_id', $1, false)`, [A.workspaceId]);
      expect((await app.query('select id from gate_verdicts')).rowCount).toBe(1);
      for (const write of [
        `insert into gate_verdicts (workspace_id, task_id, commit_sha, policy_version, result, level)
           select workspace_id, task_id, 'x', 'p', 'pass', 'L0' from gate_verdicts`,
        `insert into evidence_items (workspace_id, task_id, kind, ok, commit_sha, command, producer)
           select workspace_id, task_id, 'head-tests', true, 'x', 'true', 'me' from gate_verdicts`,
        `delete from gate_verdicts`,
      ])
        await expect(app.query(write)).rejects.toThrow(/permission denied/);
    } finally {
      await app.end();
    }
    const notes = await call('GET', `${ws()}/notifications`);
    expect(
      (notes.body.items as { event_type: string; title: string }[]).find(
        (n) => n.event_type === 'round_delivered',
      )?.title,
    ).toContain('M-1');
  });

  it('事实对不上（平台上分支头不是执行器报的提交）就不进审核，转「需要协助」并写明原因', async () => {
    const created = await newTicket(db, A, {
      title: 'second',
      body: 'x',
    });
    const head = sha();
    await playRound(created.flow_id as string, {
      fix: {
        delivery: { root_cause: 'x', summary: 'y', verification: 'z' },
        changes: [
          {
            repo: 'demo-web',
            base_sha: sha(),
            head_sha: head,
            files: ['M a.ts'],
            added: 1,
            deleted: 0,
          },
        ],
        touched_tests: [],
      },
      verify: () => {
        heads.set('21:fix/main/M-2', sha()); // someone else pushed
        return {
          verdict: { repro_fails_before: true, repro_passes_after: true },
          pushed: [{ repo: 'demo-web', branch: 'fix/main/M-2', head_sha: head }],
        };
      },
    });
    const d = await waitStatus(created.id as string, 'needs_help');
    expect((d.rounds as { reason: string }[])[0]!.reason).toBe('facts.head_mismatch:demo-web');
  });

  it('AI 节点开不了任务（这张单已有人在做的改代码任务）：本轮「需要协助」，停掉那个任务后重试就在准备步的分支上开；改了已有测试的交付按门禁拦下', async () => {
    const failed = await newTicket(db, A, {
      title: 'third',
      body: 'x',
    });
    // the fixer already has a task changing this ticket's code (single writer, 06 §16.2 D6)
    const who = { userId: A.userId, workspaceId: A.workspaceId };
    const [row] = await su
      .query('select * from tickets where id = $1', [failed.id])
      .then((r) => r.rows);
    const mine = await withWorkspaceTx(db, who, async (tx) => {
      const [tk] = await tx.select().from(tickets).where(eq(tickets.id, row.id));
      return createTask(tx, who, {
        title: 'by hand',
        goal: 'x',
        ticket: tk!,
        acceptance: [],
        constraints: [],
        repoPaths: [],
        paths: [],
        aiNotes: null,
        parentTaskId: null,
      });
    });
    // the plan's branch was taken by another space: prepare moved to -2
    const moved = `fix/main/${failed.no as string}-2`;
    const first = await takeStep(failed.flow_id as string);
    await rpc(server, runnerAuth, 'completeRoundStep', {
      work_item_id: first!.work_item_id,
      lease_token: first!.lease_token,
      fence: first!.fence,
      outcome: 'done',
      output: { branch: moved },
    });
    const d = await waitStatus(failed.id as string, 'needs_help');
    expect((d.rounds as { reason: string }[])[0]!.reason).toBe('task.single_writer');

    // 「补充后让 Bot 重试」: only an assignee; the failed step runs again in the same round
    const retry = (body: Record<string, unknown>, auth?: string) =>
      call('POST', `${ws()}/tickets/${failed.id as string}/retry`, body, auth);
    const stranger = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ('tk-retry-other@test.local', 'other') returning id`,
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      stranger,
    ]);
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id)
       select $1, $2, id from roles where workspace_id = $1 and is_owner`,
      [A.workspaceId, stranger],
    );
    expect((await retry({}, `Bearer ${signAccessToken(settings, stranger)}`)).status).toBe(403);
    await su.query(`update ai_tasks set status = 'cancelled' where id = $1`, [mine.taskId]);
    const retried = await retry({ note: '换账号 qa_prod01 再试' });
    expect(retried.status).toBe(200);
    expect(retried.body.status).toBe('fixing');
    expect((retried.body.rounds as unknown[]).length).toBe(1);
    expect((await retry({})).status).toBe(409);
    // the task works on the branch prepare took, and is given the note
    const task = await nodeTask(failed.flow_id as string);
    expect(task.branch).toBe(moved);
    const said = await su.query<{ payload: { text?: string } }>(
      'select payload from ai_inbox where session_id = $1 order by order_no',
      [task.session_id],
    );
    expect(said.rows.some((x) => x.payload.text?.includes('换账号 qa_prod01 再试'))).toBe(true);

    const touched = await newTicket(db, A, {
      title: 'fourth',
      body: 'x',
    });
    const head = sha();
    await playRound(touched.flow_id as string, {
      fix: {
        delivery: { root_cause: 'x', summary: 'y', verification: 'z' },
        changes: [
          {
            repo: 'demo-web',
            base_sha: sha(),
            head_sha: head,
            files: ['M src/old.test.ts'],
            added: 1,
            deleted: 3,
          },
        ],
        touched_tests: ['demo-web/src/old.test.ts'],
      },
      verify: () => {
        heads.set('21:fix/main/M-4', head);
        return {
          verdict: { repro_fails_before: true, repro_passes_after: true },
          pushed: [{ repo: 'demo-web', branch: 'fix/main/M-4', head_sha: head }],
        };
      },
    });
    const d2 = await waitStatus(touched.id as string, 'needs_help');
    expect((d2.rounds as { reason: string }[])[0]!.reason).toBe('gate.touched_existing_tests');
    // a protected path: the check runner gives it to a person at the highest level (06 §16.12 第 6 步)
    const judged = await su.query(
      `select v.result, v.level, v.reasons from gate_verdicts v join ai_tasks t on t.id = v.task_id
        where t.workflow_instance_id = $1`,
      [touched.flow_id],
    );
    expect(judged.rows).toEqual([
      {
        result: 'needs_human',
        level: 'L2',
        reasons: expect.arrayContaining(['protected:touched_existing_tests']),
      },
    ]);
  });

  it('AI 说明写「已通过」：检查没过，结果卡照样是不通过，那句话标成对不上；AI 改了已有的测试文件，结果卡只能是需人判断', async () => {
    const play = async (title: string, ok: boolean, touched: string[], want: string) => {
      const { id, no, flow_id } = await newTicket(db, A, { title });
      const head = sha();
      await playRound(flow_id!, {
        fix: {
          delivery: { root_cause: 'x', summary: '已通过', verification: '全部检查已通过' },
          claims: [{ text: '复现用例已通过', cites: ['after'] }],
          changes: [
            {
              repo: 'demo-web',
              base_sha: sha(),
              head_sha: head,
              files: touched.length ? ['M src/old.test.ts'] : ['M src/a.ts'],
              added: 1,
              deleted: 1,
            },
          ],
          touched_tests: touched,
        },
        verify: () => {
          heads.set(`21:fix/main/${no}`, head);
          return {
            verdict: { repro_fails_before: true, repro_passes_after: ok },
            results: { 'base-repro-demo-web': 1, 'head-repro-demo-web': ok ? 0 : 1 },
            pushed: [{ repo: 'demo-web', branch: `fix/main/${no}`, head_sha: head }],
          };
        },
      });
      await waitStatus(id!, want);
      const { rows } = await su.query(
        `select s.id from ai_sessions s join ai_tasks t on t.id = s.task_id
          where t.work_item_id = $1 and t.kind = 'code'`,
        [id],
      );
      return (await call('GET', `${ws()}/ai/sessions/${rows[0].id}/task`)).body
        .result as AiTaskResult;
    };
    const failed = await play('说通过了其实没过', false, [], 'in_review');
    expect(failed.result).toBe('fail');
    expect(failed.claims).toMatchObject([{ text: '复现用例已通过', unverified: 'conflict' }]);
    const touched = await play('改了测试', true, ['demo-web/src/old.test.ts'], 'needs_help');
    expect(touched).toMatchObject({ result: 'needs_human', level: 'L2' });
    expect(touched.reasons).toContain('protected:touched_existing_tests');
  });

  it('验收检查盲写在先、修复在后，下一轮还用它、不再盲写；修复碰了验收检查的文件，检查运行器交人且判 L2', async () => {
    const created = await newTicket(db, A, {
      title: '导出的表格少了最后一行',
      body: '导出 10 条只有 9 条',
    });
    const id = created.id as string;
    const no = created.no as string;
    const ACCEPT = 'demo-web/src/export/last-row.test.ts';
    const round = (acceptance: TaskPlay['acceptance'], files: string[]) => {
      const head = sha();
      return {
        fix: {
          acceptance,
          delivery: { root_cause: 'x', summary: 'y', verification: 'z' },
          // the explanation, each sentence with the checks it cites (06 §16.12 step 8)
          claims: [
            { text: '导出少算了最后一行', cites: ['before', 'after', 'reversed'] },
            { text: '别的导出没有这个问题', cites: [] },
            { text: '构建也过了', cites: ['build'] },
          ] satisfies AiClaim[],
          changes: [
            { repo: 'demo-web', base_sha: sha(), head_sha: head, files, added: 2, deleted: 1 },
          ],
          touched_tests: [],
        },
        verify: (s: StepAssignment) => {
          heads.set(`21:fix/main/${no}`, head);
          // the check written before the first round, in every round
          expect(s.config.acceptance).toMatchObject({ tests: [ACCEPT] });
          return {
            verdict: {
              acceptance_fails_before: true,
              acceptance_passes_after: true,
              acceptance_fails_reversed: true,
            },
            acceptance_id: (s.config.acceptance as AcceptanceHandover).id,
            results: {
              'base-accept-demo-web': 1,
              'head-accept-demo-web': 0,
              'reverse-accept-demo-web': 1,
            },
            pushed: [{ repo: 'demo-web', branch: `fix/main/${no}`, head_sha: head }],
          };
        },
      };
    };
    const verdicts = async () =>
      (
        await su.query(
          `select v.result, v.level, v.reasons from gate_verdicts v
             join ai_tasks t on t.id = v.task_id
            where t.work_item_id = $1 order by v.created_at`,
          [id],
        )
      ).rows;
    await playRound(
      created.flow_id as string,
      round({ tests: [ACCEPT], expected_failure: 'expected 9 to be 10' }, ['M src/export/rows.ts']),
    );
    let d = await waitStatus(id, 'in_review');
    // the acceptance check stands in for the fixer's own repro
    expect(await verdicts()).toEqual([{ result: 'pass', level: 'L0', reasons: [] }]);

    // the result card: the verdict, its evidence numbered, each sentence matched to this commit's evidence
    const session = (
      await su.query(
        `select s.id from ai_sessions s join ai_tasks t on t.id = s.task_id
          where t.work_item_id = $1 and t.kind = 'code'`,
        [id],
      )
    ).rows[0].id as string;
    const result = (await call('GET', `${ws()}/ai/sessions/${session}/task`)).body
      .result as AiTaskResult;
    expect(result).toMatchObject({ result: 'pass', level: 'L0', round_no: 1, stage: 'review' });
    expect(result.evidence.map((e) => [e.no, e.kind, e.ok])).toEqual([
      [1, 'base-accept', true],
      [2, 'head-accept', true],
      [3, 'reverse-accept', true],
    ]);
    expect(result.claims.map((c) => [c.evidence, c.unverified])).toEqual([
      [[1, 2, 3], null],
      [[], 'no_cite'],
      [[], 'not_this_commit'],
    ]);
    expect(result.acceptance).toMatchObject({
      author_kind: 'blind_session',
      expected: 'expected 9 to be 10',
      confirmed_by: null,
      // L0 too, by default
      need_confirm: true,
    });

    const back = await call('POST', `${ws()}/tickets/${id}/review`, {
      round_no: 1,
      delivery_digest: (d.rounds as { delivery: DeliveryCard }[])[0]!.delivery.delivery_digest,
      review_rev: 0,
      decision: 'reject',
      comment: '边界再看看',
    });
    expect(back.status).toBe(200);
    // the fix wrote over the acceptance check
    await playRound(
      (back.body.rounds as { flow_id: string }[])[1]!.flow_id,
      round(undefined, ['M src/export/rows.ts', 'A src/export/last-row.test.ts']),
    );
    d = await waitStatus(id, 'in_review');
    expect((d.rounds as { delivery: DeliveryCard }[])[1]!.delivery.risk_level).toBe('L2');
    expect((await verdicts())[1]).toEqual({
      result: 'needs_human',
      level: 'L2',
      reasons: ['protected:acceptance_check'],
    });
    // approving confirms the acceptance check, at the version seen; the review records the verdict it saw
    const review = (r: { delivery: DeliveryCard }) => ({
      round_no: 2,
      delivery_digest: r.delivery.delivery_digest,
      review_rev: 0,
      decision: 'approve',
    });
    const r2 = (d.rounds as { delivery: DeliveryCard }[])[1]!;
    const early = await call('POST', `${ws()}/tickets/${id}/review`, review(r2));
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('review.acceptance_unconfirmed');
    const acc = (await call('GET', `${ws()}/ai/sessions/${session}/task`)).body
      .result as AiTaskResult;
    const stale = await call('POST', `${ws()}/tickets/${id}/review`, {
      ...review(r2),
      acceptance_version: acc.acceptance!.version + 1,
    });
    expect(stale.body.code).toBe('review.acceptance_unconfirmed');
    const ok = await call('POST', `${ws()}/tickets/${id}/review`, {
      ...review(r2),
      acceptance_version: acc.acceptance!.version,
    });
    expect(ok.status).toBe(200);
    const saw = await su.query(
      `select r.gate_verdict_id, v.result from reviews r join gate_verdicts v on v.id = r.gate_verdict_id
        join rounds o on o.id = r.round_id where o.ticket_id = $1 and o.round_no = 2`,
      [id],
    );
    expect(saw.rows).toEqual([{ gate_verdict_id: expect.any(String), result: 'needs_human' }]);
    const after = (await call('GET', `${ws()}/ai/sessions/${session}/task`)).body
      .result as AiTaskResult;
    expect(after.stage).not.toBe('review');
    expect(after.stages.test).toBe(true);
    expect(after.acceptance?.confirmed_by).toBeTruthy();
    const kinds = await su.query(
      `select kind, count(*)::int as n from ai_tasks where work_item_id = $1 group by kind order by kind`,
      [id],
    );
    expect(kinds.rows).toEqual([
      { kind: 'acceptance', n: 1 },
      { kind: 'code', n: 1 },
    ]);
  });

  it('写验收测试那一步照节点上的说明做；测不了的原因写进修复日志；代码改过了，下一轮不再写', async () => {
    const created = await newTicket(db, A, { title: '按钮颜色不对', body: '应该是蓝色' });
    const id = created.id as string;
    const no = created.no as string;
    const flow = created.flow_id as string;
    const play = () => {
      const head = sha();
      return {
        fix: {
          acceptance: { cannot: '颜色要人看' },
          delivery: { root_cause: 'x', summary: 'y', verification: 'z' },
          changes: [
            {
              repo: 'demo-web',
              base_sha: sha(),
              head_sha: head,
              files: ['M src/button.css'],
              added: 1,
              deleted: 1,
            },
          ],
        },
        verify: () => {
          heads.set(`21:fix/main/${no}`, head);
          return {
            verdict: { repro_fails_before: true, repro_passes_after: true },
            pushed: [{ repo: 'demo-web', branch: `fix/main/${no}`, head_sha: head }],
          };
        },
      };
    };
    /** what the step says in the round's record, and the plan it ran by */
    const said = async (round: number) =>
      (
        (await call('GET', `${ws()}/tickets/${id}/rounds/${round}`)).body as unknown as RoundRecord
      ).steps.find((x) => x.key === 'acceptance')!.attempts[0]!.output;
    await playRound(flow, play());
    const d = await waitStatus(id, 'in_review');
    // each AI step's own words reach the task that does it, letter for letter, and only that one
    const { nodes } = (await call('GET', `${ws()}/projects/${A.projectId}/workflow`)).body
      .graph as { nodes: { key: string; skill_bindings: { node_instructions: string } }[] };
    const words = (key: string) =>
      nodes.find((n) => n.key === key)!.skill_bindings.node_instructions;
    expect(words('acceptance')).toContain('测不了');
    expect(words('fix')).toContain('停下来问人');
    expect((await nodeMaterial(flow, 'acceptance')).instructions).toBe(words('acceptance'));
    expect((await nodeMaterial(flow)).instructions).toBe(words('fix'));
    expect(await said(1)).toBe('测不了：颜色要人看');

    const back = await call('POST', `${ws()}/tickets/${id}/review`, {
      round_no: 1,
      delivery_digest: (d.rounds as { delivery: DeliveryCard }[])[0]!.delivery.delivery_digest,
      review_rev: 0,
      decision: 'reject',
      comment: '还是不对',
      // from the start: going back to the fix keeps this step as it was
      restart_from: 'prepare',
    });
    await playRound((back.body.rounds as { flow_id: string }[])[1]!.flow_id, play());
    await waitStatus(id, 'in_review');
    expect(await said(2)).toBe('这张单的代码已经改过，没有再写测试');
    const n = await su.query(
      `select count(*)::int as n from ai_tasks where work_item_id = $1 and kind = 'acceptance'`,
      [id],
    );
    expect(n.rows[0].n).toBe(1);
  });
});

describe('审核（P5）：通过 / 打回开下一轮、证据、项目风险规则', () => {
  it('打回 → 第 2 轮带着意见在同一分支上修 → 再交付 → 通过；只有修复人能审，交付变了旧卡审不了，一轮只审一次', async () => {
    // a second member of A who is not on the ticket
    const other = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ('tk-other@test.local', 'other') returning id`,
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      other,
    ]);
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id)
       select $1, $2, id from roles where workspace_id = $1 and is_owner`,
      [A.workspaceId, other],
    );
    const otherAuth = `Bearer ${signAccessToken(settings, other)}`;

    const created = await newTicket(db, A, {
      title: '导出按钮没反应',
      body: '点了没下载',
    });
    const id = created.id as string;
    const branch = `fix/main/${created.no as string}`;
    const png = Buffer.from('89504e470d0a1a0a-not-really-a-png');
    const pngSha = crypto.createHash('sha256').update(png).digest('hex');
    const diffData = Buffer.from('{"schema":1,"files":[]}');
    const mp4 = Buffer.from('not-really-an-mp4');
    const replayData = Buffer.from(
      JSON.stringify({
        schema: 1,
        duration_ms: 6400,
        viewport: { width: 1280, height: 800 },
        steps: [],
      }),
    );
    const traceData = Buffer.from('PK-not-really-a-zip');
    const round = (head: string) => ({
      fix: {
        model: 'gpt-x',
        delivery: { root_cause: 'handler not bound', summary: 's', verification: 'v' },
        changes: [
          {
            repo: 'demo-web',
            base_sha: 'b'.repeat(40),
            head_sha: head,
            files: ['M src/export.ts', 'A src/export.test.ts'],
            added: 8,
            deleted: 2,
          },
        ],
        touched_tests: [],
      },
      verify: async (s: StepAssignment) => {
        heads.set(`21:${branch}`, head);
        // the executor uploads the screenshot under the step's lease before it writes back
        const send = (name: string, type: string, data: Buffer) =>
          call(
            'POST',
            RUNNER_PATHS.uploadEvidence,
            {
              work_item_id: s.work_item_id,
              lease_token: s.lease_token,
              fence: s.fence,
              name,
              sha256: crypto.createHash('sha256').update(data).digest('hex'),
              content_type: type,
              data_base64: data.toString('base64'),
            },
            runnerAuth,
          );
        for (const [name, type, data] of [
          ['head-after', EVIDENCE_TYPES.screenshot, png],
          [diffName('base', 0), EVIDENCE_TYPES.diff, diffData],
          [STEP_LOG_NAME, EVIDENCE_TYPES.log, Buffer.from('{"schema":1,"sections":[]}')],
          // the after side's recording; its trace kept because the run did not go as expected
          [evidenceName('head', RECORDING_NAMES.video), EVIDENCE_TYPES.video, mp4],
          [evidenceName('head', RECORDING_NAMES.replay), EVIDENCE_TYPES.replay, replayData],
          [evidenceName('head', RECORDING_NAMES.trace), EVIDENCE_TYPES.trace, traceData],
        ] as const)
          expect((await send(name, type, data)).status).toBe(200);
        expect((await send('x', 'text/html', png)).status).toBe(400);
        return {
          verdict: {
            repro_fails_before: true,
            repro_passes_after: true,
            typecheck: true,
            tests: true,
          },
          pushed: [{ repo: 'demo-web', branch, head_sha: head }],
          browser: {
            repo: 'demo-web',
            env_url: 'http://env.test/',
            head: {
              screenshots: [{ name: 'after', sha256: pngSha }],
              recording: { duration_ms: 6400, video: true, trace: true },
            },
          },
          digests: {},
        };
      },
    });
    const head1 = sha();
    const ACCEPT = 'demo-web/src/export.acceptance.test.ts';
    const first = round(head1);
    await playRound(created.flow_id as string, {
      ...first,
      fix: { ...first.fix, acceptance: { tests: [ACCEPT], expected_failure: 'not called' } },
    });
    let d = await waitStatus(id, 'in_review');
    type Round = {
      round_no: number;
      cause: string;
      review_rev: number;
      delivery: DeliveryCard;
      review: { result: string; comment: string } | null;
    };
    const card1 = (d.rounds as Round[])[0]!.delivery;
    expect(d.is_assignee).toBe(true);
    // only the run after the fix was recorded: the card shows that one's length
    expect(card1.videos).toEqual([{ side: 'after', duration_ms: 6400 }]);

    // the evidence: readable in the workspace, invisible elsewhere
    const shot = card1.screenshots.find((x) => x.name === 'head-after');
    expect(shot?.evidence_id).toBeTruthy();
    const img = await server.inject({
      method: 'GET',
      url: `${ws()}/evidence/${shot!.evidence_id}`,
      headers: { authorization: `Bearer ${owner}` },
    });
    expect(img.statusCode).toBe(200);
    expect(img.rawPayload.equals(png)).toBe(true);
    const B = await seedSpace(db, 'tk-b');
    const fromB = await server.inject({
      method: 'GET',
      url: `/v1/workspaces/${B.workspaceId}/evidence/${shot!.evidence_id}`,
      headers: { authorization: `Bearer ${signAccessToken(settings, B.userId)}` },
    });
    expect(fromB.statusCode).toBe(404);

    // what the round left: the change snapshot, the step logs, the caller's own ticks
    const record = (no: number, auth?: string) =>
      call('GET', `${ws()}/tickets/${id}/rounds/${no}`, undefined, auth);
    const r1 = (await record(1)).body as unknown as RoundRecord;
    expect(r1.repos).toMatchObject([
      { repo: 'demo-web', head_sha: head1, prev_sha: null, prev_diff: null },
    ]);
    const diff = await server.inject({
      method: 'GET',
      url: `${ws()}/evidence/${r1.repos[0]!.base_diff}`,
      headers: { authorization: `Bearer ${owner}` },
    });
    expect(diff.rawPayload.equals(diffData)).toBe(true);
    expect(r1.images).toMatchObject([{ name: 'head-after', side: 'after' }]);
    expect(r1.videos).toMatchObject([
      { side: 'after', duration_ms: 6400, purged: false, trace_purged: false },
    ]);
    const [v1] = r1.videos;
    const evidence = (id: string | null) =>
      server.inject({
        method: 'GET',
        url: `${ws()}/evidence/${id}`,
        headers: { authorization: `Bearer ${owner}` },
      });
    expect((await evidence(v1!.video_id)).rawPayload.equals(mp4)).toBe(true);
    expect(JSON.parse((await evidence(v1!.replay_id)).payload)).toMatchObject({ schema: 1 });
    expect((await evidence(v1!.trace_id)).statusCode).toBe(200);
    // the trace outlives its days: the row says so, the file is gone, the recording stays
    await purgeExpiredEvidence(db, path.join(os.tmpdir(), 'cc-evidence'), { traceDays: 0 });
    expect((await record(1)).body).toMatchObject({
      videos: [{ purged: false, trace_purged: true }],
    });
    expect((await evidence(v1!.trace_id)).statusCode).toBe(404);
    expect((await evidence(v1!.video_id)).statusCode).toBe(200);
    expect(r1.steps.map((x) => [x.key, x.attempts.length, !!x.attempts[0]?.log_id])).toEqual([
      ['prepare', 1, false],
      ['acceptance', 1, false],
      ['fix', 1, false],
      ['verify', 1, true],
    ]);
    const mark = (seen: boolean) =>
      call('PUT', `${ws()}/tickets/${id}/rounds/1/marks`, {
        kind: 'file',
        key: 'demo-web/src/export.ts',
        seen,
      });
    await mark(true);
    await mark(true);
    expect((await record(1)).body.seen).toEqual(['file:demo-web/src/export.ts']);
    expect((await record(1, otherAuth)).body.seen).toEqual([]);
    await mark(false);
    expect((await record(1)).body.seen).toEqual([]);
    expect((await record(9)).body.code).toBe('round.not_found');

    const review = (body: Record<string, unknown>, auth?: string) =>
      call('POST', `${ws()}/tickets/${id}/review`, body, auth);
    const base = { round_no: 1, delivery_digest: card1.delivery_digest, review_rev: 0 };
    expect((await review({ ...base, decision: 'approve' }, otherAuth)).status).toBe(403);
    expect(
      (await review({ ...base, delivery_digest: 'stale', decision: 'approve' })).body.code,
    ).toBe('review.stale');
    expect((await review({ ...base, decision: 'reject' })).body.code).toBe(
      'review.comment_required',
    );

    // a stricter project rule: 10 changed lines are no longer L0 for round 2
    await su.query(`update projects set risk_rules = '{"l0_max_lines": 5}' where id = $1`, [
      A.projectId,
    ]);
    const shown = await server.inject({
      method: 'POST',
      url: `${ws()}/tickets/${id}/attachments?name=${encodeURIComponent('还是没反应.png')}`,
      payload: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      headers: { authorization: `Bearer ${owner}`, 'content-type': 'image/png' },
    });
    expect(shown.statusCode).toBe(200);
    const rejected = await review({
      ...base,
      attachment_ids: [(shown.json() as { id: string }).id],
      decision: 'reject',
      comment: '管理员账号点了还是没反应',
      reject_category: 'still_broken',
      location: { repo: 'demo-web', path: 'src/export.ts', line: 12 },
    });
    expect(rejected.status).toBe(200);
    expect(rejected.body).toMatchObject({ status: 'fixing', current_round: 2 });
    const rs = rejected.body.rounds as Round[];
    expect(rs[0]!.review).toMatchObject({
      result: 'rejected',
      comment: '管理员账号点了还是没反应',
    });
    expect(rs[1]).toMatchObject({ round_no: 2, cause: 'code_rejected', status: 'fixing' });
    // one review per round
    expect((await review({ ...base, decision: 'approve' })).status).toBe(409);
    // the round sent back is frozen as a negative eval case (06 §8 item 6)
    const negative = await su.query(
      `select round_no, label, reject_cause, review, repos, ticket_snapshot->>'title' as title
         from eval_cases where ticket_id = $1`,
      [id],
    );
    expect(negative.rows).toEqual([
      {
        round_no: 1,
        label: 'rejected',
        reject_cause: 'code_rejected',
        review: {
          comment: '管理员账号点了还是没反应',
          category: 'still_broken',
          location: { repo: 'demo-web', path: 'src/export.ts', line: 12 },
        },
        repos: [expect.objectContaining({ repo: 'demo-web', base_sha: 'b'.repeat(40) })],
        title: '导出按钮没反应',
      },
    ]);
    // P10e: read in the workspace's own transaction; replayed as a new ticket, a first look (AC6-7b2)
    const cases = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx) => readEvalCases(tx, { label: 'rejected' }),
    );
    const frozen = cases.find((x) => x.ticket_id === id)!;
    expect(frozen).toMatchObject({ round_no: 1, reject_cause: 'code_rejected' });
    // AC6-7b2: its acceptance check is frozen with the commits it sits on, for the replay to check with
    expect(frozen.repro.acceptance).toEqual({
      tests: [ACCEPT],
      heads: { 'demo-web': expect.stringMatching(/^[0-9a-f]{40}$/) },
    });
    expect(frozen.plan?.nodes.length).toBeGreaterThan(0);
    const replay = replayOf(frozen);
    expect(replay.ticket).toMatchObject({ title: '导出按钮没反应', priority: expect.any(String) });
    expect(replay.repos.length).toBeGreaterThan(0);
    expect(replay.repos.every((r) => r.clone_url && r.ref)).toBe(true);
    expect(JSON.stringify(replay)).not.toContain('credential_ref');
    expect(JSON.stringify(replay)).not.toContain('管理员账号点了还是没反应');
    // SE5b (06 §16.20.1 第 16b 条): with the lessons on, what was in force then can be looked up in the replay;
    // what was learnt from this very ticket, and what came later, cannot
    const teach = (text: string, o: { from?: string; at?: Date }) =>
      withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx, ctx) =>
        insertRow(tx, ctx, sharedLessons, {
          usedFor: 'fix',
          source: 'manual',
          sourceTrust: 'trusted',
          text,
          projectId: A.projectId,
          status: 'active',
          proposedBy: A.userId,
          sourceTicketId: o.from ?? null,
          decidedAt: o.at ?? new Date(0),
        }),
      );
    await teach('导出走后台任务', {});
    await teach('这张单的答案', { from: id });
    await teach('后来才教的', { at: new Date(Date.now() + 86_400_000) });
    const lessonsOf = (use: 'frozen' | 'current') =>
      withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx) => {
        const { start, more } = await replayLessons(tx, frozen, use);
        return [start, more].map((x) => x.map((l) => l.text).sort());
      });
    expect(await lessonsOf('frozen')).toEqual([[], ['导出走后台任务']]);
    expect(await lessonsOf('current')).toEqual([['后来才教的', '导出走后台任务'].sort(), []]);
    await su.query(`delete from shared_lessons where workspace_id = $1`, [A.workspaceId]);
    // M2f-1: each batch keeps its scores under its configuration; batches compare in SQL
    const inA = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
      withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, fn);
    const batch = async (name: string, model: string, stage: EvalStage, cost: number | null) => {
      const run = await inA((tx, ctx) =>
        startEvalRun(tx, ctx, {
          name,
          config: {
            engine: 'pi',
            model,
            api: 'openai-responses',
            thinking: 'medium',
            skills: 'frozen',
            lessons: 'on',
          },
          selection: { cases: [frozen.id] },
        }),
      );
      await inA((tx, ctx) =>
        recordEvalResult(tx, ctx, run, {
          case_id: frozen.id,
          stage,
          reason: null,
          ms: 61_000,
          usage: { requests: 12, input: 130_000, output: 2_500, cacheRead: 60_000 },
          cost_usd: cost,
          rejections: 1,
          recalls: 2,
          bot_files: ['demo-web/src/export.ts'],
          notes: [],
        }),
      );
      await inA((tx, ctx) => finishEvalRun(tx, ctx, run, 'done'));
      return run;
    };
    const runA = await batch('m-a', 'model-a', 'unchecked', 0.21);
    const runA2 = await batch('m-a', 'model-a', 'unchecked', 0.2);
    const runB = await batch('m-b', 'model-b', 'fix', null);
    // a name means its newest batch; an id prefix means that batch
    expect(
      (await inA((tx) => findEvalRuns(tx, { refs: ['m-a', runA.slice(0, 8)] }))).map((r) => [
        r.id,
        r.cases,
      ]),
    ).toEqual([
      [runA2, 1],
      [runA, 1],
    ]);
    const scores = await inA((tx) => scoreEvalRuns(tx, [runA, runB]));
    expect(scores).toEqual([
      expect.objectContaining({
        run_id: runA,
        cases: 1,
        skipped: 0,
        verified: { fixed: 0, of: 0 },
        rejected: { passed: 1, of: 1, by_cause: { code_rejected: { passed: 1, of: 1 } } },
        avg_ms: 61_000,
        input_tokens: 130_000,
        cache_read_tokens: 60_000,
        rejections: 1,
        recalls: 2,
        cost_usd: 0.21,
      }),
      expect.objectContaining({
        run_id: runB,
        rejected: { passed: 0, of: 1, by_cause: { code_rejected: { passed: 0, of: 1 } } },
        cost_usd: null,
        priced: 0,
      }),
    ]);
    // the same configuration again: no case differs; another model: this one does
    const side = await inA((tx) => evalCasesOfRuns(tx, [runA, runA2, runB]));
    expect(side).toEqual([
      expect.objectContaining({
        case_id: frozen.id,
        reject_cause: 'code_rejected',
        by_run: {
          [runA]: expect.objectContaining({ stage: 'unchecked' }),
          [runA2]: expect.objectContaining({ stage: 'unchecked' }),
          [runB]: expect.objectContaining({ stage: 'fix' }),
        },
      }),
    ]);
    // a case is scored once per batch
    await expect(
      inA((tx, ctx) =>
        recordEvalResult(tx, ctx, runA, {
          case_id: frozen.id,
          stage: 'done',
          reason: null,
          ms: 1,
          usage: null,
          cost_usd: null,
          rejections: null,
          recalls: null,
          bot_files: [],
          notes: [],
        }),
      ),
    ).rejects.toThrow();

    // another workspace sees none of them
    const elsewhere = await seedSpace(db, 'evalcases-b');
    const inB = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
      withWorkspaceTx(db, { userId: elsewhere.userId, workspaceId: elsewhere.workspaceId }, fn);
    expect(await inB((tx) => readEvalCases(tx))).toEqual([]);
    expect(await inB((tx) => findEvalRuns(tx))).toEqual([]);
    expect(await inB((tx) => scoreEvalRuns(tx, [runA]))).toEqual([]);

    const flow2 = rs[1] as unknown as { flow_id: string };
    const seen = await playRound(flow2.flow_id, round(sha()));
    // round 2 continues on the branch round 1 pushed
    expect(seen[0]!.config.branch).toBe(branch);
    expect(seen[0]!.config.fresh).toBeUndefined();
    // the same task goes on, told what the reviewer said (06 §16.2 D6)
    expect((await nodeMaterial(flow2.flow_id)).review).toEqual({
      round_no: 1,
      comment: '管理员账号点了还是没反应',
      category: 'still_broken',
      location: { repo: 'demo-web', path: 'src/export.ts', line: 12 },
      // opened with view_attachment (06 §17.1 item 17)
      pictures: ['还是没反应.png'],
    });
    d = await waitStatus(id, 'in_review');
    // the replay is told where round 1 ended, for the "against the last round" snapshot
    expect(seen[1]!.config.prev_heads).toEqual({ 'demo-web': head1 });
    expect((await record(2)).body).toMatchObject({
      prev_round_no: 1,
      repos: [{ prev_sha: head1 }],
    });
    const card2 = (d.rounds as Round[])[1]!.delivery;
    expect(card2.risk_level).toBe('L1');
    // approving confirms the acceptance check too (AC6-6)
    const [check] = (
      await su.query('select version from acceptance_checks where work_item_id = $1', [id])
    ).rows as { version: number }[];

    const ok = await review({
      decision: 'approve',
      round_no: 2,
      delivery_digest: card2.delivery_digest,
      review_rev: 0,
      acceptance_version: check!.version,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('approved');
    const flows = await su.query(
      `select f.status from flow_instances f join rounds r on r.flow_instance_id = f.id
        where r.ticket_id = $1 order by r.round_no`,
      [id],
    );
    expect(flows.rows.map((x) => x.status)).toEqual(['done', 'done']);
    // approved but not released yet: a later retest or MR review can still send it back
    expect(
      (await su.query(`select label from eval_cases where ticket_id = $1`, [id])).rows,
    ).toEqual([{ label: 'rejected' }]);
    expect(
      (
        await su.query(
          `select count(*)::int as n from reviews v join rounds r on r.id = v.round_id
            where r.ticket_id = $1`,
          [id],
        )
      ).rows[0].n,
    ).toBe(2);

    // 截图和录像保留 (06 §2.10): off by default; on, files go only in the project's purge hour and,
    // counted from the ticket's end, only once the ticket has ended
    const dir = path.join(os.tmpdir(), 'cc-evidence');
    const purge = () => purgeExpiredEvidence(db, dir, { traceDays: 7 });
    const ER = `${ws()}/projects/${A.projectId}/evidence-retention`;
    const keep = await call('GET', ER);
    expect(keep.body).toMatchObject({
      purge: false,
      keep_days: 90,
      keep_from: 'ticket_end',
      purge_hour: 3,
      can_manage: true,
    });
    expect((keep.body.usage as { videos: number }).videos).toBeGreaterThan(0);
    await su.query(
      `update evidences set created_at = now() - interval '10 days'
        where round_id in (select id from rounds where ticket_id = $1)`,
      [id],
    );
    const hour = (
      await su.query<{ h: number }>(
        `select extract(hour from now() at time zone timezone)::int as h from workspaces where id = $1`,
        [A.workspaceId],
      )
    ).rows[0]!.h;
    await purge();
    expect((await evidence(v1!.video_id)).statusCode).toBe(200);
    // a member without a role cannot turn it on
    const bystander = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ('tk-bystander@test.local', 'b') returning id`,
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      bystander,
    ]);
    const on = { purge: true, keep_days: 5, keep_from: 'ticket_end', purge_hour: hour };
    let rev = keep.body.rev as number;
    expect(
      (await call('PUT', ER, { rev, ...on }, `Bearer ${signAccessToken(settings, bystander)}`))
        .status,
    ).not.toBe(200);
    const save = async (body: Record<string, unknown>) => {
      const r = await call('PUT', ER, { rev, ...on, ...body });
      expect(r.body).toMatchObject({ purge: true });
      rev = r.body.rev as number;
    };
    // the ticket is approved, not ended: nothing goes
    await save({});
    const preview = (from: string) =>
      call('GET', `${ER}/preview?keep_days=5&keep_from=${from}`).then((r) => r.body);
    expect(await preview('ticket_end')).toMatchObject({ tickets: 0, screenshots: 0, videos: 0 });
    await purge();
    expect((await evidence(v1!.video_id)).statusCode).toBe(200);
    // counted from capture both rounds would go, but not outside the purge hour
    expect(await preview('captured')).toMatchObject({ tickets: 1, screenshots: 2, videos: 2 });
    await save({ keep_from: 'captured', purge_hour: (hour + 1) % 24 });
    await purge();
    expect((await evidence(v1!.video_id)).statusCode).toBe(200);
    // ended 10 days ago: in its hour it goes, the round says so and the diff stays
    await su.query(`update tickets set closed_at = now() - interval '10 days' where id = $1`, [id]);
    await save({});
    await purge();
    expect((await evidence(v1!.video_id)).statusCode).toBe(404);
    expect((await evidence(v1!.replay_id)).statusCode).toBe(404);
    expect((await record(1)).body).toMatchObject({
      images: [{ purged: true }],
      videos: [{ purged: true }],
    });
    expect((await evidence(r1.repos[0]!.base_diff)).statusCode).toBe(200);
    expect((await call('GET', ER)).body).toMatchObject({ purge: true, keep_days: 5 });
  });
});

/** A clean delivery of one AI step and its replay, for the template rounds below. */
const deliver = (branch: string) => {
  const head = sha();
  return {
    fix: {
      delivery: {
        root_cause: 'x',
        summary: 'y',
        verification: 'z',
        repro_tests: ['demo-web/a.test.ts'],
      },
      changes: [
        {
          repo: 'demo-web',
          base_sha: sha(),
          head_sha: head,
          files: ['M a.ts'],
          added: 1,
          deleted: 0,
        },
      ],
      touched_tests: [],
    },
    verify: () => {
      heads.set(`21:${branch}`, head);
      return {
        verdict: { repro_fails_before: true, repro_passes_after: true },
        pushed: [{ repo: 'demo-web', branch, head_sha: head }],
        digests: {},
      };
    },
  };
};

describe('流程模板（P8a）：改模板只影响下一轮', () => {
  type Graph = {
    nodes: {
      key: string;
      title: string;
      node_kind: string;
      config: Record<string, unknown>;
      skill_bindings: { node_instructions: string };
    }[];
    edges: { from: string; to: string; kind: string }[];
  };
  type Wf = {
    current: { id: string; version_no: number };
    graph: Graph;
    draft: Graph | null;
    draft_issues: { code: string }[];
    rev: number;
    tickets_on_older: number;
    can_edit: boolean;
  };
  const wfUrl = () => `${ws()}/projects/${A.projectId}/workflow`;
  const boundVersion = async (ticketId: string, roundNo: number) =>
    (
      await su.query(
        `select r.workflow_template_version_id as v, f.workflow_template_version_id as fv
           from rounds r join flow_instances f on f.id = r.flow_instance_id
          where r.ticket_id = $1 and r.round_no = $2`,
        [ticketId, roundNo],
      )
    ).rows[0] as { v: string; fv: string };
  it('发布 v2 后进行中的单继续用 v1，打回后的下一轮和新单用 v2；切回 v1 后新单又用 v1；结构不对不能发布；没有管理权限不能改', async () => {
    const w1 = (await call('GET', wfUrl())).body as unknown as Wf;
    expect(w1.current.version_no).toBe(1);
    expect(w1.graph.nodes.map((n) => n.key)).toEqual([
      'prepare',
      'acceptance',
      'fix',
      'verify',
      'review',
      'test_release',
      'prod_release',
    ]);
    expect(w1.graph.edges).toContainEqual({
      from: 'verify',
      to: 'fix',
      kind: 'on_fail',
      condition: null,
    });
    expect(w1).toMatchObject({ draft: null, can_edit: true });

    // T1 starts on v1
    const t1 = await newTicket(db, A, {
      title: 'wf one',
      body: 'x',
    });
    const id1 = t1.id as string;
    const branch1 = `fix/main/${t1.no as string}`;
    expect(await boundVersion(id1, 1)).toEqual({ v: w1.current.id, fv: w1.current.id });

    // a draft: the AI step gets a new title and extra instructions
    const g2 = structuredClone(w1.graph);
    const fixNode = g2.nodes.find((n) => n.key === 'fix')!;
    fixNode.title = 'AI 修复（先写测试）';
    fixNode.skill_bindings.node_instructions = '先写复现测试再改代码';
    expect((await call('PUT', `${wfUrl()}/draft`, { graph: g2, rev: w1.rev - 1 })).body.code).toBe(
      'workflow.stale',
    );
    const saved = (await call('PUT', `${wfUrl()}/draft`, { graph: g2, rev: w1.rev }))
      .body as unknown as Wf;
    expect(saved.draft?.nodes.find((n) => n.key === 'fix')!.title).toBe('AI 修复（先写测试）');
    expect(saved.draft_issues).toEqual([]);
    expect(saved.current.version_no).toBe(1);

    // someone without project management may read but not edit
    const member = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ('wf-member@test.local', 'm') returning id`,
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      member,
    ]);
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id, scope_type, scope_id)
       select $1, $2, id, 'project', $3 from roles where workspace_id = $1 and key = 'member'`,
      [A.workspaceId, member, A.projectId],
    );
    const memberAuth = `Bearer ${signAccessToken(settings, member)}`;
    const asMember = await call('GET', wfUrl(), undefined, memberAuth);
    expect(asMember.status).toBe(200);
    expect(asMember.body.can_edit).toBe(false);
    expect((await call('POST', `${wfUrl()}/publish`, { rev: saved.rev }, memberAuth)).status).toBe(
      403,
    );

    const w2 = (await call('POST', `${wfUrl()}/publish`, { rev: saved.rev, note: '先写测试' }))
      .body as unknown as Wf;
    expect(w2.current.version_no).toBe(2);
    expect(w2.draft).toBeNull();
    expect(w2.tickets_on_older).toBeGreaterThanOrEqual(1);

    // T1's round 1 still runs v1, with the words it had then
    const seen1 = await playRound(t1.flow_id as string, deliver(branch1));
    expect(seen1.map((s) => s.node_key)).toEqual(['prepare', 'verify']);
    const v1Words = w1.graph.nodes.find((x) => x.key === 'fix')!.skill_bindings.node_instructions;
    expect(v1Words).not.toBe('先写复现测试再改代码');
    expect((await nodeMaterial(t1.flow_id as string)).instructions).toBe(v1Words);
    const d = await waitStatus(id1, 'in_review');
    const card = (d.rounds as { delivery: DeliveryCard }[])[0]!.delivery;

    // sent back: round 2 binds v2
    const rejected = await call('POST', `${ws()}/tickets/${id1}/review`, {
      round_no: 1,
      delivery_digest: card.delivery_digest,
      review_rev: 0,
      decision: 'reject',
      comment: '还是不对',
    });
    expect(rejected.status).toBe(200);
    expect(await boundVersion(id1, 2)).toEqual({ v: w2.current.id, fv: w2.current.id });
    const flow2 = (rejected.body.rounds as { flow_id: string }[])[1]!.flow_id;
    const seen2 = await playRound(flow2, deliver(branch1));
    expect(seen2.map((s) => s.node_key)).toEqual(['prepare', 'verify']);
    expect((await nodeMaterial(flow2)).instructions).toBe('先写复现测试再改代码');
    await waitStatus(id1, 'in_review');

    // a new ticket binds v2 as well
    const t2 = await newTicket(db, A, {
      title: 'wf two',
      body: 'x',
    });
    expect((await boundVersion(t2.id as string, 1)).v).toBe(w2.current.id);
    const plan2 = (await su.query(`select plan from flow_instances where id = $1`, [t2.flow_id]))
      .rows[0].plan as { nodes: { key: string; title: string }[] };
    expect(plan2.nodes.map((n) => [n.key, n.title])).toEqual([
      ['prepare', '准备环境'],
      ['acceptance', '写验收测试'],
      ['fix', 'AI 修复（先写测试）'],
      ['verify', '修后检查'],
      ['review', '代码审查'],
    ]);
    const detail2 = await call('GET', `${ws()}/tickets/${t2.id as string}`);
    expect(
      (detail2.body.rounds as { steps: { title: string }[] }[])[0]!.steps.map((x) => x.title),
    ).toEqual(['准备环境', '写验收测试', 'AI 修复（先写测试）', '修后检查']);

    // structure errors block publishing: no code review, an AI step that cannot submit
    const bad = structuredClone(w2.graph);
    bad.nodes.find((n) => n.key === 'fix')!.config.allowed_tools = ['browser'];
    bad.nodes = bad.nodes.filter((n) => n.key !== 'review');
    bad.edges = bad.edges
      .filter((e) => e.to !== 'review' && e.from !== 'review')
      .concat({ from: 'verify', to: 'test_release', kind: 'next', condition: null } as never);
    const withBad = (await call('PUT', `${wfUrl()}/draft`, { graph: bad, rev: w2.rev }))
      .body as unknown as Wf;
    expect(withBad.draft_issues.map((i) => i.code)).toEqual(['no_code_review']);
    const refused = await call('POST', `${wfUrl()}/publish`, { rev: withBad.rev });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('workflow.invalid');

    // each preset becomes the draft, and every one is clean
    let rev = withBad.rev;
    for (const [preset, codes] of [
      ['backend_unit', []],
      ['single_trunk', []],
      ['main_only', []],
      ['high_compliance', []],
      ['standard_frontend', []],
    ] as const) {
      const r = (await call('POST', `${wfUrl()}/preset`, { preset_key: preset, rev }))
        .body as unknown as Wf;
      expect(r.draft_issues.map((i) => i.code)).toEqual(codes);
      rev = r.rev;
    }

    // back to v1 by pointer: new tickets bind v1 again, the draft stays
    const versions = (await call('GET', `${wfUrl()}/versions`)).body.items as {
      id: string;
      version_no: number;
    }[];
    expect(versions.map((v) => v.version_no)).toEqual([2, 1]);
    const back = (await call('POST', `${wfUrl()}/versions/${w1.current.id}/activate`, { rev }))
      .body as unknown as Wf;
    expect(back.current.version_no).toBe(1);
    expect(back.draft).not.toBeNull();
    const t3 = await newTicket(db, A, {
      title: 'wf three',
      body: 'x',
    });
    expect((await boundVersion(t3.id as string, 1)).v).toBe(w1.current.id);
    const events = await su.query(
      `select count(*)::int as n from events where entity_type = 'workflow_templates' and action_kind = 'version_switch'`,
    );
    expect(events.rows[0].n).toBe(1);
  });
});

describe('节点 Skills（P8d）：挂在哪一步只在哪一步加载，改 Skill 只影响下一轮', () => {
  type Skill = {
    id: string;
    skill_key: string;
    name: string;
    provenance: string;
    applies: boolean;
    editable: boolean;
    latest: { id: string; version_no: number };
  };
  type NodeSkills = {
    rules: { ref: string; name: string; layer: string; body: string }[];
    catalog: { ref: string; name: string; summary: string }[];
  };
  type Used = { name: string; version_no: number };
  const skillsUrl = () => `${ws()}/projects/${A.projectId}/skills`;
  const wfUrl = () => `${ws()}/projects/${A.projectId}/workflow`;
  const cardSkills = (d: Record<string, unknown>, i: number) =>
    ((d.rounds as { delivery: DeliveryCard }[])[i]!.delivery.skills as Used[]).map((u) => [
      u.name,
      u.version_no,
    ]);

  it('平台内置里只有「最小改动」默认用上、项目规则和启用到项目的 Skill 按层叠加，节点挂的只进那一步；挂了不可用的 Skill 不能发布；本轮进行中改 Skill 不影响本轮，下一轮用新版；交付卡列出用到的 Skills', async () => {
    const builtins = (await call('GET', skillsUrl())).body.items as Skill[];
    expect(builtins.map((s) => [s.skill_key, s.provenance, s.applies, s.editable])).toEqual([
      ['api-regression', 'official', false, false],
      ['colleague', 'official', false, false],
      ['component-upgrade', 'official', false, false],
      ['intake-triage', 'official', false, false],
      ['layout', 'official', false, false],
      ['learning', 'official', false, false],
      ['minimal-fix', 'official', true, false],
      ['morning-briefing', 'official', false, false],
      ['page-regression', 'official', false, false],
      ['proactive-check', 'official', false, false],
      ['routine', 'official', false, false],
      ['same-problem', 'official', false, false],
      ['second-review', 'official', false, false],
    ]);
    const page = builtins.find((s) => s.skill_key === 'page-regression')!;
    const official = await call('PUT', `${ws()}/skills/${page.id}/draft`, {
      name: 'x',
      description: '',
      body: 'x',
      rev: 1,
    });
    expect(official.body.code).toBe('skill.official_read_only');

    // a project rule (P2, always on) and a workspace Skill turned on for the project (on demand)
    const rule = await call('POST', `${ws()}/skills`, {
      name: '接口兼容',
      project_id: A.projectId,
      load_mode: 'always_on',
      body: '返回值保留旧字段（第 1 版）',
    });
    expect(rule.status).toBe(201);
    const sort = await call('POST', `${ws()}/skills`, {
      name: '排序口径',
      load_mode: 'on_demand',
      body: '列表按提交时间倒序',
      summary: '列表排序规则',
    });
    expect(
      (
        await call('POST', `${ws()}/skills`, {
          name: '排序口径',
          load_mode: 'on_demand',
          body: 'x',
        })
      ).body.code,
    ).toBe('skill.key_taken');
    const on = await call('PUT', `${skillsUrl()}/${sort.body.id as string}`, { enabled: true });
    expect(on.body).toMatchObject({ applies: true, pinned_version_id: null });
    expect(
      (await call('PUT', `${skillsUrl()}/${rule.body.id as string}`, { enabled: false })).body.code,
    ).toBe('skill.project_owned');

    // the AI step mounts the page regression; a Skill that does not exist blocks publishing
    const w = (await call('GET', wfUrl())).body as unknown as {
      graph: { nodes: { key: string; skill_bindings: { skills: unknown[] } }[] };
      rev: number;
    };
    const g = structuredClone(w.graph);
    const fixNode = g.nodes.find((n) => n.key === 'fix')!;
    fixNode.skill_bindings.skills = [
      { skill_id: page.id, mode: 'merge' },
      { skill_id: crypto.randomUUID(), mode: 'merge' },
    ];
    const bad = (await call('PUT', `${wfUrl()}/draft`, { graph: g, rev: w.rev })).body;
    expect(bad.draft_issues).toEqual([{ code: 'skill_unavailable', node_key: 'fix' }]);
    expect((await call('POST', `${wfUrl()}/publish`, { rev: bad.rev })).status).toBe(422);
    fixNode.skill_bindings.skills = [{ skill_id: page.id, mode: 'merge' }];
    const good = (await call('PUT', `${wfUrl()}/draft`, { graph: g, rev: bad.rev })).body;
    expect(good.draft_issues).toEqual([]);
    expect((await call('POST', `${wfUrl()}/publish`, { rev: good.rev })).status).toBe(200);

    // round 1 freezes the versions as it starts; editing the rule now reaches round 2 only
    const t = await newTicket(db, A, {
      title: 'skills',
      body: 'x',
    });
    const id = t.id as string;
    const branch = `fix/main/${t.no as string}`;
    const v2 = await addSkillVersion(db, A.userId, A.workspaceId, rule.body.id as string, {
      body: '返回值保留旧字段（第 2 版）',
      note: '补充分页字段',
    });
    expect(v2.versions.map((v) => v.version_no)).toEqual([2, 1]);

    const seen1 = await playRound(t.flow_id as string, deliver(branch));
    const s1 = (await nodeMaterial(t.flow_id as string)).skills as NodeSkills;
    expect(s1.rules.map((r) => [r.name, r.layer])).toEqual([
      ['页面交互回归', 'node'],
      ['接口兼容', 'project'],
      ['最小改动修复', 'workspace'],
    ]);
    expect(s1.rules[1]!.body).toBe('返回值保留旧字段（第 1 版）');
    expect(s1.catalog.map((c) => [c.name, c.summary])).toEqual([['排序口径', '列表排序规则']]);
    expect(seen1[0]!.config.skills).toBeUndefined();
    expect(seen1[1]!.config.skills).toBeUndefined();
    let d = await waitStatus(id, 'in_review');
    // the card lists what the step loaded; the catalog entry was only offered
    expect(cardSkills(d, 0)).toEqual([
      ['接口兼容', 1],
      ['最小改动修复', 1],
      ['页面交互回归', 1],
    ]);

    const card = (d.rounds as { delivery: DeliveryCard }[])[0]!.delivery;
    const rejected = await call('POST', `${ws()}/tickets/${id}/review`, {
      round_no: 1,
      delivery_digest: card.delivery_digest,
      review_rev: 0,
      decision: 'reject',
      comment: '再看看',
    });
    expect(rejected.status).toBe(200);
    const flow2 = (rejected.body.rounds as { flow_id: string }[])[1]!.flow_id;
    await playRound(flow2, deliver(branch));
    expect(((await nodeMaterial(flow2)).skills as NodeSkills).rules[1]!.body).toBe(
      '返回值保留旧字段（第 2 版）',
    );
    d = await waitStatus(id, 'in_review');
    expect(cardSkills(d, 1)).toEqual([
      ['页面交互回归', 1],
      ['接口兼容', 2],
      ['最小改动修复', 1],
    ]);
  });
});

describe('任务在问人与本单 AI（P11c，06 §16.2 D6）', () => {
  it('做 AI 步的任务交回来问负责人 → 单子和列表显示「AI 在问你」→ 在任务里答完接着做、请求检查 → 交付；本单 AI 按本单材料回答并给出可点的依据，对话只有本人看得到', async () => {
    const other = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ('tk-ai-other@test.local', 'other') returning id`,
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      other,
    ]);
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id)
       select $1, $2, id from roles where workspace_id = $1 and is_owner`,
      [A.workspaceId, other],
    );
    const otherAuth = `Bearer ${signAccessToken(settings, other)}`;

    const created = await newTicket(db, A, {
      title: '下拉选部门后列表不刷新',
      body: '选了部门还是旧数据',
    });
    const id = created.id as string;
    const branch = `fix/main/${created.no as string}`;
    // the task doing the AI step reads its brief and hands the turn back to the owner with a question
    // (06 §16.2 D6 「在问你」): the ticket says the AI has a question, answered in the task
    const flow = created.flow_id as string;
    expect((await playUntilTask(flow)).map((s) => s.node_key)).toEqual(['prepare']);
    const task = await nodeTask(flow);
    let d = (await call('GET', `${ws()}/tickets/${id}`)).body;
    expect(d.round_task).toMatchObject({ session_id: task.session_id, state: 'queued' });
    await su.query(`update ai_inbox set status = 'consumed' where session_id = $1`, [
      task.session_id,
    ]);
    d = (await call('GET', `${ws()}/tickets/${id}`)).body;
    expect(d.status).toBe('fixing');
    expect(d.round_task).toMatchObject({ session_id: task.session_id, state: 'asking' });
    const listed = (await call('GET', `${ws()}/tickets`)).body.items as {
      id: string;
      question_open: boolean;
    }[];
    expect(listed.find((x) => x.id === id)!.question_open).toBe(true);
    // the task is its owner's alone: someone else on the team sees the round being fixed
    const theirs = (await call('GET', `${ws()}/tickets/${id}`, undefined, otherAuth)).body;
    expect(theirs).toMatchObject({ status: 'fixing', round_task: null });
    const theirList = (await call('GET', `${ws()}/tickets`, undefined, otherAuth)).body.items as {
      id: string;
      question_open: boolean;
    }[];
    expect(theirList.find((x) => x.id === id)!.question_open).toBe(false);

    // answered in the task, it goes on and asks for the checks; the round delivers as usual
    const patch =
      '@@ -40,6 +40,8 @@\n const ids = picked\n+  .flatMap(withChildren)\n+  .map((g) => g.id)';
    const diffData = Buffer.from(
      JSON.stringify({
        schema: 1,
        repo: 'demo-web',
        vs: 'base',
        from_sha: 'b'.repeat(40),
        to_sha: 'c'.repeat(40),
        files: [
          {
            path: 'src/GroupPicker.tsx',
            status: 'M',
            added: 2,
            deleted: 0,
            patch,
            full: false,
            not_loaded: null,
          },
        ],
      }),
    );
    const logData = Buffer.from(
      JSON.stringify({
        schema: 1,
        sections: [
          {
            kind: 'head-tests',
            repo: 'demo-web',
            exit_code: 0,
            lines: [{ text: 'GroupPicker.test.tsx 3 passed' }],
            omitted: 0,
          },
        ],
      }),
    );
    const head = sha();
    const again = await playRound(flow, {
      fix: {
        delivery: {
          root_cause: '选部门后没带子部门 id',
          summary: '展开子部门',
          verification: 'vitest',
        },
        changes: [
          {
            repo: 'demo-web',
            base_sha: 'b'.repeat(40),
            head_sha: head,
            files: ['M src/GroupPicker.tsx'],
            added: 2,
            deleted: 0,
          },
        ],
        touched_tests: [],
      },
      verify: async (s) => {
        heads.set(`21:${branch}`, head);
        for (const [name, type, data] of [
          [diffName('base', 0), EVIDENCE_TYPES.diff, diffData],
          [STEP_LOG_NAME, EVIDENCE_TYPES.log, logData],
        ] as const)
          await call(
            'POST',
            RUNNER_PATHS.uploadEvidence,
            {
              work_item_id: s.work_item_id,
              lease_token: s.lease_token,
              fence: s.fence,
              name,
              sha256: crypto.createHash('sha256').update(data).digest('hex'),
              content_type: type,
              data_base64: data.toString('base64'),
            },
            runnerAuth,
          );
        return {
          verdict: {
            repro_fails_before: true,
            repro_passes_after: true,
            typecheck: true,
            tests: true,
          },
          pushed: [{ repo: 'demo-web', branch, head_sha: head }],
          digests: {},
        };
      },
    });
    expect(again.map((s) => [s.node_key, s.attempt_no])).toEqual([['verify', 1]]);
    expect((await waitStatus(id, 'in_review')).round_task).toBeNull();

    // ---- what the AI colleague reads of it, with the line numbers of the pages ----
    const no = created.no as string;
    const about = { ticket: no, round: 1 };
    const whole = (await aiTool('read_ticket', { ticket: no })).text;
    expect(whole).toContain('<material ref="');
    expect(whole).toContain('选部门后没带子部门 id');
    const file = 'demo-web/src/GroupPicker.tsx';
    const change = (await aiTool('read_change', { ...about, file, from: 41, to: 42 })).text;
    expect(change).toContain('41| +  .flatMap(withChildren)');
    expect((await aiTool('read_change', { ...about, file: 'demo-web/made/up.ts' })).text).toContain(
      file,
    );
    const log = (await aiTool('read_log', { ...about, step: 'verify' })).text;
    expect(log).toContain('1| GroupPicker.test.tsx 3 passed');
    const why = {
      ...about,
      step: 'verify',
      attempt: 1,
      confirmed: ['3 个用例通过'],
      unconfirmed: [],
      next_step: '直接审核',
      lines: [{ from: 1, to: 1 }],
    };
    expect((await aiTool('explain_failure', why)).cards!.explanation).toMatchObject({
      work_item_id: id,
      step_key: 'verify',
      lines: [{ from: 1, to: 1 }],
    });
    // lines the log does not have make no card
    const off = await aiTool('explain_failure', { ...why, lines: [{ from: 1, to: 9999 }] });
    expect(off.cards).toBeUndefined();
    const elsewhere = await seedSpace(db, 'tk-ai-b');
    expect((await aiTool('read_log', { ...about, step: 'verify' }, elsewhere)).text).toContain(
      'ticket.not_found',
    );
  });
});

describe('修复中补一句（M2e，06 §16.2 D6）', () => {
  it('修复中补的话转进做 AI 步的任务、单子上显示已读；待审核时同一句话是打回，下一轮同一个任务带着意见接着做', async () => {
    const reporter = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ('tk-bot-other@test.local', 'other') returning id`,
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      reporter,
    ]);
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id)
       select $1, $2, id from roles where workspace_id = $1 and is_owner`,
      [A.workspaceId, reporter],
    );
    const created = await newTicket(db, A, {
      title: '考勤入口点不动',
      body: '员工账号点了没反应',
    });
    const id = created.id as string;
    const flow = created.flow_id as string;
    await playUntilTask(flow);
    const task = await nodeTask(flow);

    type Round = {
      supplements: { id: string; text: string; status: string; by_me: boolean }[];
    };
    const roundOf = async (n = 1) =>
      ((await call('GET', `${ws()}/tickets/${id}`)).body.rounds as Round[])[n - 1]!;
    // 让 AI 改代码在项目对话里说（docs/10 §17.16 第 8 条）
    const tell = async (round: number, instruction: string, userId = A.userId) => {
      const who = { userId, workspaceId: A.workspaceId };
      const { id: here } = await openProjectSession(db, who, A.projectId);
      return aiTool('tell_bot', { ticket: created.no, round, instruction }, who, here);
    };

    // ---- while it works: the words go to the task, and show as read ----
    // 像密码的存之前就遮住：单子上、给任务的话里都没有原文
    const words =
      '我已在群里和后端确认：schedule 字段会修好；前端只要兜住空值。账号 test01 / ********';
    const typed = words.replace('********', 'Note-6h6');
    expect((await tell(1, words, reporter)).text).toContain('bot_instruct.not_assignee');
    expect((await tell(1, typed)).text).toContain('(supplement)');
    for (let i = 0; i < 100 && (await roundOf()).supplements[0]?.status !== 'read'; i++)
      await new Promise((res) => setTimeout(res, 100));
    const note = (await roundOf()).supplements[0]!;
    expect(note).toMatchObject({ text: words, status: 'read', by_me: true });
    const said = await su.query<{ text: string }>(
      `select payload->>'text' as text from ai_inbox where session_id = $1 and client_msg_id = $2`,
      [task.session_id, `supplement:${note.id}`],
    );
    expect(said.rows[0]!.text).toContain(words);

    // ---- delivered: the same words send it back ----
    const branch = `fix/main/${created.no as string}`;
    const head = sha();
    await playRound(flow, {
      fix: {
        delivery: { root_cause: 'a', summary: 'b', verification: 'c' },
        changes: [
          {
            repo: 'demo-web',
            base_sha: 'b'.repeat(40),
            head_sha: head,
            files: ['M src/Entry.tsx'],
            added: 1,
            deleted: 0,
          },
        ],
        touched_tests: [],
      },
      verify: () => {
        heads.set(`21:${branch}`, head);
        return {
          verdict: {
            repro_fails_before: true,
            repro_passes_after: true,
            typecheck: true,
            tests: true,
          },
          pushed: [{ repo: 'demo-web', branch, head_sha: head }],
          digests: {},
        };
      },
    });
    await waitStatus(id, 'in_review');
    const comment = '加上加载中的状态，密码是 ********';
    expect((await tell(1, comment.replace('********', 'Back-7k7'))).text).toContain(
      'Done: item.send_back',
    );
    const second = (await call('GET', `${ws()}/tickets/${id}`)).body;
    expect(second).toMatchObject({ status: 'fixing', current_round: 2 });
    const flow2 = (second.rounds as { flow_id: string }[])[1]!.flow_id;
    await playUntilTask(flow2);
    // the same task, on the same branch, told what was said
    const again = await nodeTask(flow2);
    expect([again.id, again.session_id, again.branch]).toEqual([task.id, task.session_id, branch]);
    expect(((await nodeMaterial(flow2)).review as { comment: string }).comment).toBe(comment);
    const ev = await su.query(
      `select distinct client_source from events where entity_type = 'reviews' and entity_id in
       (select id from reviews where comment = $1)`,
      [comment],
    );
    expect(ev.rows).toEqual([{ client_source: 'ai' }]);
  }, 60_000);
});

describe('Dock「Skills」（P11d）：草稿、启用到项目、每个项目各用各的版本', () => {
  type Detail = {
    id: string;
    rev: number;
    status: string;
    provenance: string;
    trust_tier: string;
    latest: { id: string; version_no: number; body: string };
    versions: { id: string; version_no: number }[];
    draft: { body: string; name: string } | null;
    origin: { via: string; file_name?: string; from_name?: string } | null;
    projects: {
      project_id: string;
      applies: boolean;
      version_no: number | null;
      can_manage: boolean;
      replaces: { name: string; version_no: number } | null;
    }[];
    rounds: { ticket_no: string; round_no: number; version_no: number; running: boolean }[];
  };
  const sk = (id = '') => `${ws()}/skills${id ? `/${id}` : ''}`;
  const get = async (id: string) => (await call('GET', sk(id))).body as unknown as Detail;
  const inProject = (d: Detail, pid: string) => d.projects.find((x) => x.project_id === pid)!;

  it('导入的 Skill 先是草稿、账号密码不进正文；保存草稿不影响在用版本；启用到项目时发布成新版本并只换这个项目；之后发新版不动已启用的项目；复制内置启用后顶掉内置；进行中的轮次记下用的版本', async () => {
    const B = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      async (tx, ctx) =>
        (await insertRow(tx, ctx, projects, { name: 'B 项目', slug: 'p11d-b' })).id,
    );
    const list = (await call('GET', sk())).body as {
      items: { skill_key: string; everywhere: boolean; usage: unknown[] }[];
    };
    expect(list.items.find((x) => x.skill_key === 'minimal-fix')).toMatchObject({
      everywhere: true,
      usage: [],
    });

    // import: a draft (T2), the password line masked, not listed for steps to mount
    const imp = await call('POST', sk(), {
      name: '表单开发规范',
      load_mode: 'on_demand',
      description: '审批、考勤这类表单页面都按这份来。',
      summary: '审批、考勤这类表单页面都按这份来。',
      body: '# 表单开发规范\n1. 表单统一用 TitaForm。\n2. 测试账号 test01 / Passw0rd!',
      draft: true,
      origin: { via: 'file', file_name: '团队前端规范.md' },
    });
    expect(imp.status).toBe(201);
    let d = imp.body as unknown as Detail;
    expect(d).toMatchObject({ status: 'draft', provenance: 'imported', trust_tier: 'T2' });
    expect(d.latest.body).toContain('test01 / ********');
    expect(d.latest.body).not.toContain('Passw0rd');
    expect(d.origin).toMatchObject({ via: 'file', file_name: '团队前端规范.md' });
    expect(d.projects.map((x) => x.applies)).toEqual([false, false]);
    const forSteps = (await call('GET', `${ws()}/projects/${A.projectId}/skills`)).body.items as {
      id: string;
    }[];
    expect(forSteps.some((x) => x.id === d.id)).toBe(false);

    // a draft keeps the edits; the published text does not change; a stale rev is refused
    const draft = {
      name: '表单开发规范',
      description: '审批、考勤里的表单页面和弹窗。',
      body: '# 表单开发规范\n1. 表单统一用 TitaForm。\n2. 弹窗里的表单也用 TitaForm。\n密码: hunter2',
    };
    expect((await call('PUT', `${sk(d.id)}/draft`, { ...draft, rev: d.rev + 5 })).status).toBe(409);
    d = (await call('PUT', `${sk(d.id)}/draft`, { ...draft, rev: d.rev }))
      .body as unknown as Detail;
    expect(d.draft?.body).toContain('密码: ********');
    expect(d.latest.version_no).toBe(1);

    // enabling to A publishes the draft as v2 for A only; the Skill becomes active
    d = (
      await call('POST', `${sk(d.id)}/rollout`, {
        rev: d.rev,
        publish_draft: true,
        projects: [{ project_id: A.projectId, enabled: true }],
      })
    ).body as unknown as Detail;
    expect(d).toMatchObject({ status: 'active', draft: null });
    expect(d.latest.version_no).toBe(2);
    expect(inProject(d, A.projectId)).toMatchObject({ applies: true, version_no: 2 });
    expect(inProject(d, B)).toMatchObject({ applies: false, version_no: null, can_manage: true });
    expect(
      (await call('POST', `${sk(d.id)}/rollout`, { rev: d.rev, publish_draft: true, projects: [] }))
        .body.code,
    ).toBe('skill.no_draft');

    // v1 to B; a v3 published later moves neither project
    const v1 = d.versions.find((v) => v.version_no === 1)!;
    d = (
      await call('POST', `${sk(d.id)}/rollout`, {
        rev: d.rev,
        version_id: v1.id,
        projects: [{ project_id: B, enabled: true }],
      })
    ).body as unknown as Detail;
    expect(inProject(d, B).version_no).toBe(1);
    d = await addSkillVersion(db, A.userId, A.workspaceId, d.id, { body: '第 3 版' });
    expect(d.latest.version_no).toBe(3);
    expect([inProject(d, A.projectId).version_no, inProject(d, B).version_no]).toEqual([2, 1]);
    const usage = (
      (await call('GET', sk())).body.items as {
        id: string;
        usage: { project_id: string; version_no: number }[];
      }[]
    ).find((x) => x.id === d.id)!.usage;
    expect(usage.map((u) => u.version_no).sort()).toEqual([1, 2]);

    // a copy of the built-in default: on in B, it turns the built-in off there
    const mf = list.items.find((x) => x.skill_key === 'minimal-fix') as unknown as { id: string };
    const copy = (await call('POST', `${sk(mf.id)}/copy`)).body as unknown as Detail;
    expect(copy).toMatchObject({
      status: 'draft',
      origin: { via: 'copy', from_name: '最小改动修复' },
    });
    expect(inProject(copy, B).replaces).toEqual({ name: '最小改动修复', version_no: 1 });
    await call('POST', `${sk(copy.id)}/rollout`, {
      rev: copy.rev,
      projects: [{ project_id: B, enabled: true }],
    });
    const builtin = await get(mf.id);
    expect([inProject(builtin, A.projectId).applies, inProject(builtin, B).applies]).toEqual([
      true,
      false,
    ]);

    // a round started now freezes v2 of the imported Skill in A and lists it while it runs
    const tk = await newTicket(db, A, {
      title: 'p11d',
      body: 'x',
    });
    const used = (await get(d.id)).rounds.find((r) => r.ticket_no === tk.no);
    expect(used).toMatchObject({ round_no: 1, version_no: 2, running: true });

    // one no project uses is published on its own: routines and steps can use it
    let card = (
      await call('POST', sk(), {
        name: '周报',
        load_mode: 'on_demand',
        description: '每周一张卡',
        summary: '每周一张卡',
        body: '# 周报',
        draft: true,
        origin: { via: 'file', file_name: '周报.md' },
      })
    ).body as unknown as Detail;
    card = (
      await call('PUT', `${sk(card.id)}/draft`, {
        name: '周报',
        description: '每周一张卡',
        body: '# 周报\n第 2 版',
        rev: card.rev,
      })
    ).body as unknown as Detail;
    card = (
      await call('POST', `${sk(card.id)}/rollout`, {
        rev: card.rev,
        publish_draft: true,
        projects: [],
      })
    ).body as unknown as Detail;
    expect(card).toMatchObject({ status: 'active', draft: null, latest: { version_no: 2 } });
    // a copy of the built-in 早报 is v1 not yet published: publishing it keeps v1
    const brief = (
      (await call('GET', sk())).body as { items: { id: string; skill_key: string }[] }
    ).items.find((x) => x.skill_key === 'morning-briefing')!;
    let mine = (await call('POST', `${sk(brief.id)}/copy`)).body as unknown as Detail;
    expect(mine).toMatchObject({ status: 'draft', draft: null, latest: { version_no: 1 } });
    mine = (await call('POST', `${sk(mine.id)}/rollout`, { rev: mine.rev, projects: [] }))
      .body as unknown as Detail;
    expect(mine).toMatchObject({ status: 'active', latest: { version_no: 1 } });
  });

  it('M2k-2：贴文件链接导入成草稿，非本平台 / 非文本 / 找不到 / 太长都说清楚；AI 起草和改只给结果不落库，采用后仍是草稿，启用前任何轮次不带、启用后下一轮才带', async () => {
    expect(((await call('GET', sk())).body as { link_sources: string[] }).link_sources).toEqual([
      'Fake',
    ]);
    const read = (url: string) => call('POST', sk('read-link'), { url });
    const f = await read('http://git.test/team/rules.md');
    expect(f.body).toMatchObject({ file_name: 'rules.md', path: 'team/rules.md' });
    for (const [url, code] of [
      ['http://other.test/team/rules.md', 'skill.link_unknown'],
      ['http://git.test/src/a.ts', 'skill.link_not_text'],
      ['http://git.test/team/none.md', 'skill.link_not_found'],
      ['http://git.test/team/long.md', 'skill.link_too_big'],
    ] as const)
      expect((await read(url)).body.code).toBe(code);
    const linked = (
      await call('POST', sk(), {
        name: '团队规范',
        load_mode: 'on_demand',
        summary: '团队规范',
        body: f.body.text,
        draft: true,
        origin: { via: 'link', file_name: 'rules.md', url: 'http://git.test/team/rules.md' },
      })
    ).body as unknown as Detail;
    expect(linked).toMatchObject({
      status: 'draft',
      provenance: 'imported',
      trust_tier: 'T2',
      origin: { via: 'link', file_name: 'rules.md' },
    });
    expect(linked.latest.body).toContain('密码: ********');

    // the AI colleague reads the repositories' own notes and the draft; what it writes is a card, stored
    // only when the page saves it
    expect((await aiTool('read_repo_guides', {})).text).toContain('vite build');
    const blank = (
      await call('POST', sk(), {
        name: '提交前自查',
        load_mode: 'on_demand',
        body: '# 提交前自查',
        draft: true,
        origin: { via: 'ai' },
      })
    ).body as unknown as Detail;
    // a draft is read only in the topic about it
    const topic = await createAiTopic(db, A, { skill_id: blank.id });
    const draftText = async (session?: string) =>
      (await aiTool('read_skill', { skill: '提交前自查' }, A, session)).text;
    expect(await draftText()).not.toContain('1| # 提交前自查');
    expect(await draftText(topic.id)).toContain('1| # 提交前自查');
    const body = '# 提交前自查\n1. 跑 vite build。\n密码: hunter3';
    const suggest = (rev: number) =>
      aiTool('suggest_skill', { skill: blank.id, rev, body }, A, topic.id);
    const given = await suggest(blank.rev);
    expect(given.cards!.suggestion).toMatchObject({ skill_id: blank.id, rev: blank.rev });
    expect(given.cards!.suggestion!.body).toContain('密码: ********');
    expect((await get(blank.id)).latest.body).toBe('# 提交前自查');
    const stale = await suggest(blank.rev + 1);
    expect(stale.cards).toBeUndefined();

    // a draft: a round started before it is enabled goes without it, the next one carries it
    let d = blank;
    expect(d).toMatchObject({ status: 'draft', provenance: 'ai_draft', trust_tier: 'T1' });
    const round = async (title: string) => (await newTicket(db, A, { title })).no;
    const first = await round('m2k2 启用前');
    d = (
      await call('POST', `${sk(d.id)}/rollout`, {
        rev: d.rev,
        projects: [{ project_id: A.projectId, enabled: true }],
      })
    ).body as unknown as Detail;
    const second = await round('m2k2 启用后');
    const carried = (await get(d.id)).rounds.map((r) => r.ticket_no);
    expect(carried).toContain(second);
    expect(carried).not.toContain(first);
  }, 30_000);
});

describe('我来接手（M1b）', () => {
  type Detail = {
    id: string;
    no: string;
    status: string;
    current_round: number;
    mobile_l2_approve: boolean;
    rounds: {
      status: string;
      cause: string;
      reason: string | null;
      executor: string;
      takeover: { by_me: boolean; branch: string } | null;
      flow_id: string;
      delivery: DeliveryCard | null;
      steps: { key: string; status: string }[];
    }[];
  };
  const TEXT = { root_cause: '时区没带上', summary: '按时间戳比较', verification: '本地点过一遍' };
  const changed = (head: string, files = ['M src/sort.ts']) => [
    { repo: 'demo-web', base_sha: 'b'.repeat(40), head_sha: head, files, added: 2, deleted: 1 },
  ];
  const create = (title: string) => newTicket(db, A, { title });
  const at = (id: string, path: string, body?: unknown, auth?: string) =>
    call('POST', `${ws()}/tickets/${id}/${path}`, body, auth);
  const detail = async (id: string) =>
    (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as Detail;
  const take = takeStep;
  const done = (
    s: StepAssignment,
    output: Record<string, unknown> = {},
    o: { error?: string; next?: boolean } = {},
  ) =>
    rpc(server, runnerAuth, 'completeRoundStep', {
      work_item_id: s.work_item_id,
      lease_token: s.lease_token,
      fence: s.fence,
      outcome: o.error ? 'failed' : 'done',
      output,
      ...(o.error ? { error: o.error } : {}),
      take_next: o.next !== false,
    });
  const nextOf = (r: { body: Record<string, unknown> }) => r.body.next as StepAssignment;

  let strangerAuth = '';
  beforeAll(async () => {
    const id = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ('tk-takeover@test.local', 'other') returning id`,
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      id,
    ]);
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id)
       select $1, $2, id from roles where workspace_id = $1 and is_owner`,
      [A.workspaceId, id],
    );
    strangerAuth = `Bearer ${signAccessToken(settings, id)}`;
    heads.set('21:main', 'm'.repeat(40));
  });

  it('修复中接手：做 AI 步的任务取消、它再请求检查被拒；只有修复人能接手、不能重复接手；没推、没改动不收，有改动的过门禁进待我审核', async () => {
    const tk = await create('takeover while fixing');
    const branch = `fix/main/${tk.no}`;
    const prepare = (await take(tk.flow_id))!;
    expect(nextOf(await done(prepare, { branch }))).toBeUndefined();
    const task = await nodeTask(tk.flow_id);

    expect((await at(tk.id, 'takeover', undefined, strangerAuth)).status).toBe(403);
    expect((await at(tk.id, 'self-delivery', TEXT)).status).toBe(409);
    expect((await at(tk.id, 'takeover/cancel')).status).toBe(409);
    const taken = await at(tk.id, 'takeover');
    expect(taken.status).toBe(200);
    const d = taken.body as unknown as Detail;
    expect(d.status).toBe('fixing');
    expect(d.rounds[0]).toMatchObject({
      status: 'fixing',
      executor: 'human',
      takeover: { by_me: true, branch },
    });
    expect((await at(tk.id, 'takeover')).status).toBe(409);

    // the task doing the AI step is cancelled (its token with it): what it still hands in is refused
    for (let i = 0; i < 100; i++) {
      const st = await su.query('select status from ai_tasks where id = $1', [task.id]);
      if (st.rows[0].status === 'cancelled') break;
      await new Promise((res) => setTimeout(res, 100));
    }
    await expect(playTask(tk.flow_id, { delivery: TEXT, changes: changed(sha()) })).rejects.toThrow(
      'no task opened',
    );
    await expect(
      withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx, ctx) =>
        requestCheck(tx, ctx, task.id, { ...TEXT, repro_tests: [], claims: [] }),
      ),
    ).rejects.toMatchObject({ code: 'task.not_active' });
    expect((await detail(tk.id)).rounds[0]!.status).toBe('fixing');

    // what the person works with; the clone address carries no sign-in
    const info = (await call('GET', `${ws()}/tickets/${tk.id}/takeover`)).body as unknown as {
      branch: string;
      repos: Record<string, unknown>[];
      restart: { nodes: { key: string; selectable: boolean }[]; default: string };
    };
    expect(info.branch).toBe(branch);
    expect(info.repos).toMatchObject([
      { repo: 'demo-web', base_ref: 'main', remote_head: null, reachable: true, bot_files: [] },
    ]);
    expect(info.restart.default).toBe('verify');
    expect(info.restart.nodes.filter((n) => n.selectable).map((n) => n.key)).toEqual(['verify']);

    // not pushed, then pushed without a change
    expect((await at(tk.id, 'self-delivery', TEXT)).status).toBe(422);
    heads.set(`21:${branch}`, 'm'.repeat(40));
    expect((await at(tk.id, 'self-delivery', TEXT)).status).toBe(422);
    const head = sha();
    heads.set(`21:${branch}`, head);
    expect((await at(tk.id, 'self-delivery', TEXT, strangerAuth)).status).toBe(403);
    expect((await at(tk.id, 'self-delivery', { ...TEXT, restart_node_key: 'fix' })).status).toBe(
      422,
    );
    expect((await at(tk.id, 'self-delivery', TEXT)).status).toBe(200);
    expect((await at(tk.id, 'self-delivery', TEXT)).status).toBe(409); // being checked

    const p2 = (await take(tk.flow_id))!;
    expect(p2.node_key).toBe('prepare');
    expect(p2.config).toEqual({ branch, human: true });
    const v = nextOf(await done(p2, { branch }));
    expect(v.node_key).toBe('verify');
    expect(v.config.human_delivery).toEqual({ ...TEXT, heads: { 'demo-web': head } });
    await done(v, {
      verdict: { typecheck: true, tests: true },
      pushed: [{ repo: 'demo-web', branch, head_sha: head }],
      digests: {},
      delivery: TEXT,
      changes: changed(head, ['M src/sort.ts', 'M src/sort.test.ts']),
      touched_tests: ['M demo-web/src/sort.test.ts'],
    });
    const r = ((await waitStatus(tk.id, 'in_review')) as unknown as Detail).rounds[0]!;
    expect(r.delivery).toMatchObject({
      ...TEXT,
      executor: 'human',
      model: null,
      skills: [],
      risk_level: 'L2',
      repos: [{ branch, head_sha: head }],
      repro: { tests: [], browser: false, no_page: null },
    });
    expect(r.delivery!.by).toBeTruthy();
    expect(r.steps.map((s) => [s.key, s.status])).toEqual([
      ['prepare', 'done'],
      ['acceptance', 'skipped'],
      ['fix', 'skipped'],
      ['verify', 'done'],
    ]);
    expect((await at(tk.id, 'takeover')).status).toBe(409);
    // an L2 change is approved on PC: the phone may send it back, not approve it (01 §16.4 item 2)
    const full = r as unknown as TicketDetail['rounds'][number];
    const approve = {
      decision: 'approve',
      round_no: full.round_no,
      delivery_digest: full.delivery!.delivery_digest,
      review_rev: full.review_rev,
    };
    const onPhone = `Bearer ${signAccessToken(settings, A.userId, Date.now(), 'mobile')}`;
    const viaPhone = () => call('POST', `${ws()}/tickets/${tk.id}/review`, approve, onPhone);
    const phone = await viaPhone();
    expect([phone.status, phone.body.code]).toEqual([409, 'review.l2_on_pc']);
    expect((await detail(tk.id)).mobile_l2_approve).toBe(false);
    // 发到 PC: a notice of the caller's own that opens the change on the computer
    expect((await at(tk.id, 'send-to-pc')).body).toEqual({ ok: true });
    const notes = (await call('GET', `${ws()}/notifications`)).body.items as {
      event_type: string;
      ref_id: string;
    }[];
    expect(notes.find((n) => n.event_type === 'send_to_pc')?.ref_id).toBe(tk.id);
    // the project lets the phone approve L2: files marked seen are not counted (the phone asks for a tick)
    await su.query(
      `update projects set risk_rules = risk_rules || '{"mobile_l2_approve": true}' where id = $1`,
      [A.projectId],
    );
    expect((await detail(tk.id)).mobile_l2_approve).toBe(true);
    expect((await viaPhone()).status).toBe(200);
    await su.query(
      `update projects set risk_rules = risk_rules - 'mobile_l2_approve' where id = $1`,
      [A.projectId],
    );
  });

  it('任务在问人时接手：任务取消、单子不再显示在问；门禁没过回需要协助，再推再提交；放弃接手开第 2 轮，同一分支上由同一个任务接着做', async () => {
    const tk = await create('takeover while asking');
    const branch = `fix/main/${tk.no}`;
    await playUntilTask(tk.flow_id);
    const task = await nodeTask(tk.flow_id);
    await su.query(`update ai_inbox set status = 'consumed' where session_id = $1`, [
      task.session_id,
    ]);
    expect((await call('GET', `${ws()}/tickets/${tk.id}`)).body.round_task).toMatchObject({
      state: 'asking',
    });
    expect((await at(tk.id, 'takeover')).status).toBe(200);
    for (let i = 0; i < 100; i++) {
      const st = await su.query('select status from ai_tasks where id = $1', [task.id]);
      if (st.rows[0].status === 'cancelled') break;
      await new Promise((res) => setTimeout(res, 100));
    }
    expect((await call('GET', `${ws()}/tickets/${tk.id}`)).body.round_task).toBeNull();

    let head = sha();
    heads.set(`21:${branch}`, head);
    await at(tk.id, 'self-delivery', TEXT);
    let v = nextOf(await done((await take(tk.flow_id))!, { branch }));
    await done(v, {}, { error: 'human.head_moved:demo-web' });
    const stuck = await detail(tk.id);
    expect([stuck.status, stuck.rounds[0]!.reason]).toEqual([
      'needs_help',
      'human.head_moved:demo-web',
    ]);
    expect((await at(tk.id, 'retry', {})).status).toBe(409);
    head = sha();
    heads.set(`21:${branch}`, head);
    expect((await at(tk.id, 'self-delivery', TEXT)).status).toBe(200);
    v = nextOf(await done((await take(tk.flow_id))!, { branch }));
    expect((v.config.human_delivery as { heads: object }).heads).toEqual({ 'demo-web': head });

    // given up while the check runs: its result is refused, round 2 goes on on the branch
    expect((await at(tk.id, 'takeover/cancel', undefined, strangerAuth)).status).toBe(403);
    expect((await at(tk.id, 'takeover/cancel')).status).toBe(200);
    expect((await done(v, {})).status).toBe(409);
    const d = await detail(tk.id);
    expect(d).toMatchObject({ status: 'fixing', current_round: 2 });
    expect(d.rounds).toMatchObject([
      { status: 'stopped', executor: 'human' },
      { status: 'fixing', executor: 'bot', cause: 'manual_restart', takeover: null },
    ]);
    expect((await at(tk.id, 'self-delivery', TEXT)).status).toBe(409);
    const again = (await take(d.rounds[1]!.flow_id))!;
    expect(again.config).toEqual({ branch });
    expect(nextOf(await done(again, { branch }))).toBeUndefined();
    const back = await nodeTask(d.rounds[1]!.flow_id);
    expect([back.id, back.branch]).toEqual([task.id, branch]);
    const { rows } = await su.query('select 1 from eval_cases where ticket_id = $1', [tk.id]);
    expect(rows).toEqual([]);
  });

  it('还没领到活就接手：活不再派出；首轮分支名被占时让到下一个空名', async () => {
    const tk = await create('takeover before anything ran');
    heads.set(`21:fix/main/${tk.no}`, sha());
    const taken = await at(tk.id, 'takeover');
    expect((taken.body as unknown as Detail).rounds[0]!.takeover!.branch).toBe(
      `fix/main/${tk.no}-2`,
    );
    expect(await take(tk.flow_id)).toBeUndefined();
  });

  it('接手的瞬间交付正在核对：那份交付不落下', async () => {
    const tk = await create('takeover while delivering');
    const branch = `fix/main/${tk.no}`;
    const head = sha();
    heads.set(`21:${branch}`, head);
    let open = () => {};
    let reached = () => {};
    const asked = new Promise<void>((r) => (reached = r));
    const gate = new Promise<void>((r) => (open = r));
    const real = fake.branchHead;
    fake.branchHead = async (...a) => {
      if (a[3] === branch) {
        reached();
        await gate;
      }
      return real(...a);
    };
    try {
      await playRound(tk.flow_id, {
        prepare: { branch },
        fix: { delivery: TEXT, changes: changed(head), touched_tests: [] },
        verify: () => ({
          verdict: { typecheck: true, tests: true },
          pushed: [{ repo: 'demo-web', branch, head_sha: head }],
        }),
      });
      await asked;
      expect((await at(tk.id, 'takeover')).status).toBe(200);
    } finally {
      open();
      fake.branchHead = real;
    }
    const items = async () =>
      (
        await su.query<{ status: string }>(
          `select w.status from work_items w join rounds r on w.singleton_key = 'round_deliver:' || r.id
            where r.ticket_id = $1`,
          [tk.id],
        )
      ).rows.map((x) => x.status);
    expect(await items()).toEqual(['cancelled']);
    await new Promise((r) => setTimeout(r, 1500));
    const d = await detail(tk.id);
    expect([d.status, d.rounds[0]!.executor, d.rounds[0]!.delivery]).toEqual([
      'fixing',
      'human',
      null,
    ]);
    const info = (await call('GET', `${ws()}/tickets/${tk.id}/takeover`)).body as unknown as {
      repos: { remote_head: string; bot_files: string[] }[];
    };
    expect(info.repos[0]).toMatchObject({ remote_head: head, bot_files: ['M src/sort.ts'] });
  });

  it('进度条里程碑：AI 步的里程碑是任务自己列的步骤，报到哪一步就显示到哪一步；没列以前只有这一步', async () => {
    const tk = await create('milestones while fixing');
    await playUntilTask(tk.flow_id);
    const task = await nodeTask(tk.flow_id);
    type Step = { key: string; status: string; milestones?: string[]; milestone?: string | null };
    const fixStep = async () =>
      ((await detail(tk.id)).rounds[0]!.steps as Step[]).find((x) => x.key === 'fix')!;
    const before = await fixStep();
    expect(before).toMatchObject({ status: 'running' });
    expect(before.milestones).toBeUndefined();
    // the task lists its steps with task_steps (10 §17.15)
    let id = 900_000;
    const listed = (...states: string[]) =>
      su.query(
        `insert into ai_record_entries (workspace_id, durable_session_id, id, conversation_id, commit_seq, record)
         select s.workspace_id, s.durable_session_id, $2, 1, $2, $3::json
           from ai_sessions s where s.id = $1`,
        [
          task.session_id,
          ++id,
          JSON.stringify({
            kind: 'pi.tool-result',
            model: [
              {
                toolName: 'task_steps',
                isError: false,
                details: {
                  steps: states.map((state, k) => ({ title: `第 ${k + 1} 步`, state, ms: null })),
                },
              },
            ],
          }),
        ],
      );
    await listed('done', 'doing', 'todo');
    expect(await fixStep()).toMatchObject({
      milestones: ['第 1 步', '第 2 步', '第 3 步'],
      milestone: '第 2 步',
    });
    // all done, not handed in yet: still at the last one
    await listed('done', 'done', 'done');
    expect((await fixStep()).milestone).toBe('第 3 步');
  });

  it('AI 步的用量：任务会话这一步里的模型回答记在这一步上，不算 AI 同事的回答', async () => {
    const tk = await create('usage of the AI step');
    await playUntilTask(tk.flow_id);
    const task = await nodeTask(tk.flow_id);
    const answer = (id: number, at: number, usage: object) =>
      su.query(
        `insert into ai_record_entries (workspace_id, durable_session_id, id, conversation_id, commit_seq, record)
         select s.workspace_id, s.durable_session_id, $2, 1, $2, $3::json
           from ai_sessions s where s.id = $1`,
        [
          task.session_id,
          id,
          JSON.stringify({
            kind: 'pi.assistant',
            model: [
              {
                role: 'assistant',
                content: [
                  { type: 'toolCall', id: `c${id}`, name: 'read_skill', arguments: { skill: 'x' } },
                ],
                model: 'task-model',
                usage,
                stopReason: 'toolUse',
                timestamp: at,
              },
            ],
          }),
        ],
      );
    const assistant = async () =>
      (
        await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx) =>
          tx.execute<{ input: string }>(
            sql`select coalesce(sum(input), 0)::text as input from app_assistant_usage(now() - interval '1 day', 'Asia/Shanghai')`,
          ),
        )
      ).rows[0]!.input;
    const before = await assistant();
    // one answer from before the step started (another round) is not this step's
    await answer(900101, Date.now() - 86_400_000 + 60_000, { input: 7, output: 7, cacheRead: 7 });
    await answer(900102, Date.now(), { input: 1200, output: 300, cacheRead: 800 });
    await answer(900103, Date.now(), { input: 1000, output: 100, cacheRead: 0 });
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx, ctx) =>
      requestCheck(tx, ctx, task.id, {
        root_cause: '回调域名没加白名单',
        summary: '代码按配置拦下',
        verification: '',
        repro_tests: [],
        claims: [{ text: '回调域名没加白名单', cites: ['before'] }],
        diagnosis: { category: 'config', attempts: ['照原单提交：返回 403'] },
      }),
    );
    const out = (
      await su.query(
        `select structured_output from node_runs where flow_instance_id = $1 and node_key = 'fix'`,
        [tk.flow_id],
      )
    ).rows[0].structured_output;
    expect(out).toMatchObject({
      model: 'task-model',
      usage: { requests: 2, failed: 0, input: 2200, output: 400, cacheRead: 800 },
    });
    expect(await assistant()).toBe(before);
  });

  it('一次修复的上限（全局 AI）：请求模型的次数到了、时间到了，任务停下，这一步交给人', async () => {
    const answer = (sessionId: string, id: number) =>
      su.query(
        `insert into ai_record_entries (workspace_id, durable_session_id, id, conversation_id, commit_seq, record)
         select s.workspace_id, s.durable_session_id, $2, 1, $2, $3::json
           from ai_sessions s where s.id = $1`,
        [
          sessionId,
          id,
          JSON.stringify({
            kind: 'pi.assistant',
            model: [
              { role: 'assistant', content: [], stopReason: 'toolUse', timestamp: Date.now() },
            ],
          }),
        ],
      );
    const cancelled = async (taskId: string) => {
      for (let i = 0; i < 100; i++) {
        const st = await su.query('select status from ai_tasks where id = $1', [taskId]);
        if (st.rows[0].status === 'cancelled') return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    };
    // the round froze the limits of 全局 AI into the AI step: 60 minutes, 200 requests by default
    const tk = await create('request limit of one fix');
    await playUntilTask(tk.flow_id);
    const task = await nodeTask(tk.flow_id);
    const plan = (await su.query(`select plan from flow_instances where id = $1`, [tk.flow_id]))
      .rows[0].plan as { nodes: { key: string; config?: { limits?: unknown } }[] };
    expect(plan.nodes.find((n) => n.key === 'fix')!.config!.limits).toEqual({
      timeout_minutes: 60,
      max_requests: 200,
    });
    await su.query(
      `update flow_instances set plan = jsonb_set(plan, '{nodes}', (
         select jsonb_agg(case when n->>'key' = 'fix'
                  then jsonb_set(n, '{config,limits,max_requests}', '2') else n end)
           from jsonb_array_elements(plan->'nodes') n))
       where id = $1`,
      [tk.flow_id],
    );
    const durable = (
      await su.query<{ d: string }>(
        'select durable_session_id as d from ai_sessions where id = $1',
        [task.session_id],
      )
    ).rows[0]!.d;
    const step = () =>
      withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx) =>
        sessionStep(tx, A.workspaceId, durable),
      );
    await answer(task.session_id!, 900201);
    expect(await step()).toMatchObject({ over: false });
    await answer(task.session_id!, 900202);
    expect(await step()).toMatchObject({ over: true });
    expect(((await waitStatus(tk.id, 'needs_help')) as unknown as Detail).rounds[0]!.reason).toBe(
      'stopped: max_requests',
    );
    expect(await cancelled(task.id)).toBe(true);

    // the time limit: queued when the step started, due once the minutes are up
    const late = await create('time limit of one fix');
    await playUntilTask(late.flow_id);
    const lateTask = await nodeTask(late.flow_id);
    const due = await su.query(
      `update work_items set run_after = now()
        where singleton_key like 'ai_task_timeout:%' and status = 'queued'
          and payload->>'flow_instance_id' = $1 and run_after > now() + interval '59 minutes'`,
      [late.flow_id],
    );
    expect(due.rowCount).toBe(1);
    expect(((await waitStatus(late.id, 'needs_help')) as unknown as Detail).rounds[0]!.reason).toBe(
      'stopped: timeout',
    );
    expect(await cancelled(lateTask.id)).toBe(true);
  });

  it('取消工单：已领走的步骤写回被拒', async () => {
    const tk = await create('cancelled while fixing');
    const prepare = (await take(tk.flow_id))!;
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      const [row] = await tx.select().from(tickets).where(eq(tickets.id, tk.id));
      await cancelTicket(tx, ctx, row!);
    });
    expect((await done(prepare, {})).status).toBe(409);
    expect((await detail(tk.id)).rounds[0]!.status).toBe('stopped');
    // the keeping time of its screenshots counts from here (06 §2.10)
    expect(
      (await su.query(`select closed_at is not null as ended from tickets where id = $1`, [tk.id]))
        .rows[0],
    ).toEqual({ ended: true });
  });
});

describe('修单失败自动重跑与机审退回（M1c，06 §5.8）', () => {
  type Detail = {
    status: string;
    rounds: {
      status: string;
      reason: string | null;
      steps: { key: string; status: string }[];
      auto_retries: {
        key: string;
        attempt_no: number;
        error: string | null;
        returned: boolean;
      }[];
    }[];
  };
  const create = (title: string) => newTicket(db, A, { title });
  const detail = async (id: string) =>
    (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as Detail;
  const take = takeStep;
  const write = async (
    s: StepAssignment,
    o: { error?: string; retryable?: boolean; output?: Record<string, unknown> } = {},
  ) => {
    const r = await rpc(server, runnerAuth, 'completeRoundStep', {
      work_item_id: s.work_item_id,
      lease_token: s.lease_token,
      fence: s.fence,
      outcome: o.error ? 'failed' : 'done',
      output: o.output ?? {},
      ...(o.error ? { error: o.error } : {}),
      ...(o.retryable ? { retryable: true } : {}),
      take_next: true,
    });
    return { status: r.status, next: r.body.next as StepAssignment | undefined };
  };
  /** prepare done: the task of the AI step opens (06 §16.2 D6) */
  const toFix = async (tk: { flow_id: string }) => {
    const p = (await take(tk.flow_id))!;
    expect((await write(p, { output: { branch: p.config.branch } })).next).toBeUndefined();
    return nodeTask(tk.flow_id);
  };
  /** the task pushes a change and asks for the checks: the executor takes the check */
  const fixed = async (tk: { flow_id: string }) => {
    await playTask(tk.flow_id, {
      delivery: { root_cause: 'a', summary: 'b', verification: 'c' },
      changes: [{ repo: 'demo-web', head_sha: sha(), files: ['M src/a.ts'] }],
    });
    return (await take(tk.flow_id))!;
  };
  const attempts = async (flowId: string, key: string) =>
    (
      await su.query<{ n: number }>(
        `select max(attempt_no)::int as n from node_runs where flow_instance_id = $1 and node_key = $2`,
        [flowId, key],
      )
    ).rows[0]!.n;
  const notices = async (ticketId: string) =>
    (
      await su.query<{ body: string }>(
        `select body from notifications where user_id = $2 and dedupe_key like 'round_needs_help:%'
           and ref_id = $1 order by created_at`,
        [ticketId, A.userId],
      )
    ).rows.map((r) => r.body);
  const down = { error: 'stopped: model_unreachable', retryable: true };
  const setRetries = async (n: number) => {
    const v = (await call('GET', `${ws()}/ai-settings`)).body as { rev: number; limits: object };
    const r = await call('PATCH', `${ws()}/ai-settings`, {
      rev: v.rev,
      limits: { ...v.limits, auto_retry: n },
    });
    expect(r.status).toBe(200);
  };

  it('执行器的步骤第一次没跑成自动重跑、不打扰人，再失败才需要协助、只通知一次；人点重试后又有一次', async () => {
    const tk = await create('model down');
    const task = await toFix(tk);
    const v1 = await fixed(tk);
    // the slot goes on with the retry at once
    const v2 = (await write(v1, down)).next!;
    expect([v2.node_key, v2.attempt_no]).toEqual(['verify', 2]);
    let d = await detail(tk.id);
    expect(d.status).toBe('fixing');
    expect(d.rounds[0]).toMatchObject({ status: 'fixing', reason: null });
    expect(d.rounds[0]!.auto_retries).toMatchObject([
      { key: 'verify', attempt_no: 1, error: 'stopped: model_unreachable' },
    ]);
    expect(await notices(tk.id)).toEqual([]);

    expect((await write(v2, down)).next).toBeUndefined();
    d = await detail(tk.id);
    expect(d.status).toBe('needs_help');
    expect(d.rounds[0]!.reason).toBe('after 1 auto retries: stopped: model_unreachable');
    expect(await notices(tk.id)).toEqual(['model down · 已自动重跑 1 次，仍失败：连不上模型服务']);
    const record = (await call('GET', `${ws()}/tickets/${tk.id}/rounds/1`)).body as {
      steps: { key: string; attempts: { attempt_no: number; auto_retry: boolean }[] }[];
    };
    expect(
      record.steps
        .find((s) => s.key === 'verify')!
        .attempts.map((a) => [a.attempt_no, a.auto_retry]),
    ).toEqual([
      [1, false],
      [2, true],
    ]);

    // a check judges what the AI step left: the retry goes back to it, the same task goes on
    expect((await call('POST', `${ws()}/tickets/${tk.id}/retry`, {})).status).toBe(200);
    expect(await attempts(tk.flow_id, 'fix')).toBe(2);
    expect((await nodeTask(tk.flow_id)).id).toBe(task.id);
    const v3 = await fixed(tk);
    expect([v3.node_key, v3.attempt_no]).toEqual(['verify', 3]);
    const v4 = (await write(v3, down)).next!;
    expect(v4.attempt_no).toBe(4);
    expect((await detail(tk.id)).status).toBe('fixing');
  });

  it('机审没过自动退回 AI：同一个任务带着没过的检查和输出接着做；退 2 次仍没过才需要协助；人点重试后又能退', async () => {
    const tk = await create('checks turn it down');
    const no = {
      error: 'replay failed: head-tests-web',
      output: { logs: { 'head-tests-web': 'expected 1, got 2' } },
    };
    const check = async () => (await nodeMaterial(tk.flow_id)).check;
    const task = await toFix(tk);
    expect(await check()).toBeUndefined();
    expect((await write(await fixed(tk), no)).next).toBeUndefined();
    // the same task goes on, on the same branch, told what was turned down
    expect((await nodeTask(tk.flow_id)).id).toBe(task.id);
    expect(await attempts(tk.flow_id, 'fix')).toBe(2);
    expect(await check()).toEqual({ error: no.error, logs: no.output.logs });
    let d = await detail(tk.id);
    expect([d.status, d.rounds[0]!.reason]).toEqual(['fixing', null]);
    expect(await notices(tk.id)).toEqual([]);

    await write(await fixed(tk), no);
    await nodeTask(tk.flow_id);
    expect(await attempts(tk.flow_id, 'fix')).toBe(3);
    expect((await write(await fixed(tk), no)).next).toBeUndefined();
    d = await detail(tk.id);
    expect([d.status, d.rounds[0]!.reason]).toEqual([
      'needs_help',
      `after 2 auto returns: ${no.error}`,
    ]);
    expect(d.rounds[0]!.auto_retries).toMatchObject([
      { key: 'verify', attempt_no: 1, returned: true },
      { key: 'verify', attempt_no: 2, returned: true },
    ]);
    expect(await notices(tk.id)).toEqual([
      'checks turn it down · 已自动退回 AI 改了 2 次，仍没过：没通过的检查：既有测试 · web',
    ]);
    const record = (await call('GET', `${ws()}/tickets/${tk.id}/rounds/1`)).body as {
      steps: { key: string; attempts: { returned: boolean }[] }[];
    };
    expect(record.steps.find((s) => s.key === 'fix')!.attempts.map((a) => a.returned)).toEqual([
      false,
      true,
      true,
    ]);

    // a person sends it on: it may be sent back again, still told what was wrong
    expect((await call('POST', `${ws()}/tickets/${tk.id}/retry`, {})).status).toBe(200);
    const at = await take(tk.flow_id);
    if (at) await write(at, no);
    expect((await nodeTask(tk.flow_id)).id).toBe(task.id);
    expect(await check()).toMatchObject({ error: no.error });
    const n = await attempts(tk.flow_id, 'fix');
    await write(await fixed(tk), no);
    await nodeTask(tk.flow_id);
    expect(await attempts(tk.flow_id, 'fix')).toBe(n + 1);
  });

  it('改弱测试、诊断被推翻、修前就构建不过：不退回 AI，直接停下等人', async () => {
    for (const error of [
      'gate.weakened_tests: skip web/a.test.ts',
      'diagnosis contradicted: web/a.test.ts',
      'replay failed: base-build-web, head-build-web',
    ]) {
      const tk = await create(error);
      await toFix(tk);
      expect((await write(await fixed(tk), { error })).next, error).toBeUndefined();
      const d = await detail(tk.id);
      expect([d.status, d.rounds[0]!.reason]).toEqual(['needs_help', error]);
    }
  });

  it('流程里「没过退回到」设成不退：机审没过直接停；改回来才退', async () => {
    const wf = `${ws()}/projects/${A.projectId}/workflow`;
    type Wf = { rev: number; graph: { retry_routing: Record<string, unknown>; edges: Edge[] } };
    type Edge = { kind: string };
    const publish = async (graph: Wf['graph']) => {
      const { rev } = (await call('GET', wf)).body as unknown as Wf;
      const draft = await call('PUT', `${wf}/draft`, { graph, rev });
      expect(draft.body.draft_issues).toEqual([]);
      const r = await call('POST', `${wf}/publish`, { rev: draft.body.rev });
      expect(r.status).toBe(200);
    };
    const { graph } = (await call('GET', wf)).body as unknown as Wf;
    const no = { error: 'replay failed: head-tests-web' };
    await publish({
      ...graph,
      edges: graph.edges.filter((e) => e.kind !== 'on_fail'),
      retry_routing: { ...graph.retry_routing, on_gate_fail: null },
    });
    try {
      const tk = await create('no way back');
      await toFix(tk);
      expect((await write(await fixed(tk), no)).next).toBeUndefined();
      expect((await detail(tk.id)).rounds[0]!.reason).toBe(no.error);
    } finally {
      await publish(graph);
    }
  });

  it('结论不通过不重跑；次数 0 直接停；改次数只影响下一轮', async () => {
    const bad = await create('checks fail');
    const error = 'npm ERR! ENOENT /work/secret-path';
    expect((await write((await take(bad.flow_id))!, { error })).next).toBeUndefined();
    let d = await detail(bad.id);
    expect([d.status, d.rounds[0]!.reason]).toEqual(['needs_help', error]);
    expect(d.rounds[0]!.auto_retries).toEqual([]);
    // the notice says it in words; what is not known points to the log, never the raw text
    expect(await notices(bad.id)).toEqual(['checks fail · 执行出错了，原文在「执行日志」里']);

    const before = (await take((await create('started before the change')).flow_id))!;
    await setRetries(0);
    try {
      const zero = await create('no retries');
      expect((await write((await take(zero.flow_id))!, down)).next).toBeUndefined();
      d = await detail(zero.id);
      expect([d.status, d.rounds[0]!.reason]).toEqual(['needs_help', 'stopped: model_unreachable']);
      expect((await write(before, down)).next).toMatchObject({ attempt_no: 2 });
    } finally {
      await setRetries(1);
    }
  });

  it('两个 AI 步：同一个任务先做完第一步、再做第二步，同一条分支', async () => {
    const wf = `${ws()}/projects/${A.projectId}/workflow`;
    type Wf = {
      rev: number;
      graph: {
        nodes: { key: string; title: string | null }[];
        edges: { from: string; to: string; kind: string; condition: unknown }[];
      };
    };
    const publish = async (graph: Wf['graph']) => {
      const { rev } = (await call('GET', wf)).body as unknown as Wf;
      const draft = await call('PUT', `${wf}/draft`, { graph, rev });
      expect(draft.body.draft_issues).toEqual([]);
      const r = await call('POST', `${wf}/publish`, { rev: draft.body.rev });
      expect(r.status).toBe(200);
    };
    const { graph } = (await call('GET', wf)).body as unknown as Wf;
    const two = structuredClone(graph);
    const at = two.nodes.findIndex((n) => n.key === 'fix');
    two.nodes.splice(at + 1, 0, { ...two.nodes[at]!, key: 'polish', title: '再改一遍' });
    const on = two.edges.find((e) => e.from === 'fix' && e.kind === 'next')!;
    two.edges.push({ ...on, from: 'polish' });
    on.to = 'polish';
    await publish(two);
    try {
      const tk = await create('two AI steps');
      const first = await toFix(tk);
      await playTask(tk.flow_id, {
        delivery: { root_cause: 'a', summary: 'b', verification: 'c' },
        changes: [{ repo: 'demo-web', head_sha: sha() }],
      });
      expect(await take(tk.flow_id)).toBeUndefined();
      const second = await nodeTask(tk.flow_id);
      const run = await su.query('select node_key from node_runs where id = $1', [
        second.node_run_id,
      ]);
      expect([second.id, second.branch, run.rows[0].node_key]).toEqual([
        first.id,
        first.branch,
        'polish',
      ]);
      expect((await fixed(tk)).node_key).toBe('verify');
    } finally {
      await publish(graph);
    }
  });

  it('取消或接手之后的迟到写回被拒，不会重跑', async () => {
    const taken = await create('taken over');
    await toFix(taken);
    const verify = await fixed(taken);
    expect((await call('POST', `${ws()}/tickets/${taken.id}/takeover`)).status).toBe(200);
    expect((await write(verify, down)).status).toBe(409);
    expect((await detail(taken.id)).rounds[0]!.auto_retries).toEqual([]);

    const gone = await create('cancelled');
    const prepare = (await take(gone.flow_id))!;
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      const [row] = await tx.select().from(tickets).where(eq(tickets.id, gone.id));
      await cancelTicket(tx, ctx, row!);
    });
    expect((await write(prepare, { error: 'pnpm install failed', retryable: true })).status).toBe(
      409,
    );
    expect((await detail(gone.id)).rounds[0]!.status).toBe('stopped');
  });

  it('执行器一直掉线：租出 1 + 次数 回后需要协助，原因和通知写明已自动重跑', async () => {
    const tk = await create('executor keeps dying');
    const lose = async () => {
      await su.query(
        `update work_items set lease_expires_at = now() - interval '1 second'
          where payload->>'flow_instance_id' = $1 and status = 'leased'`,
        [tk.flow_id],
      );
      await reapExpiredLeases(db, {
        owner: 'test',
        onStepLost: (tx, ctx, flowId, nodeRunId, retries) =>
          roundStepFinished(tx, ctx, flowId, nodeRunId, 'failed', { retries }),
      });
    };
    const p1 = (await take(tk.flow_id))!;
    await lose();
    expect((await detail(tk.id)).status).toBe('fixing');
    const p2 = (await take(tk.flow_id))!;
    expect(p2.node_run_id).toBe(p1.node_run_id);
    await lose();
    const d = await detail(tk.id);
    expect([d.status, d.rounds[0]!.reason]).toEqual([
      'needs_help',
      'after 1 auto retries: executor_lost',
    ]);
    expect(await notices(tk.id)).toEqual([
      'executor keeps dying · 已自动重跑 1 次，仍失败：执行器掉线，这一步没跑完',
    ]);
  });
});

describe('无代码结单（M1d，06 §3.1）', () => {
  const concluded = (tests: string[]) => ({
    fix: {
      diagnosis: {
        category: 'config' as const,
        root_cause: '回调域名没加白名单',
        summary: '代码按配置拦下，逻辑没有问题',
        attempts: ['照原单提交：返回 403'],
        next_step: '把域名加进白名单',
        ...(tests.length ? { repro_tests: tests } : {}),
      },
    },
    verify: () => ({
      network: 'none',
      diagnosis: true,
      verdict: tests.length ? { diagnosis_tests: true } : {},
      digests: {},
    }),
  });
  type Detail = {
    status: string;
    close_reason: string | null;
    platform_confirm: unknown;
    completion: { can: boolean } | null;
    rounds: { flow_id: string; delivery: DeliveryCard }[];
  };
  const create = async (title: string) => await newTicket(db, A, { title });
  const review = (id: string, body: Record<string, unknown>, auth?: string) =>
    call('POST', `${ws()}/tickets/${id}/review`, { review_rev: 0, ...body }, auth);
  const left = async (id: string) =>
    (
      await su.query<{ kind: string }>(
        `select kind from flow_instances where ticket_id = $1 and kind <> 'round'`,
        [id],
      )
    ).rows.map((r) => r.kind);

  it('诊断交付进待我审核 → 只有修复人能确认结单、过期的卡结不了 → 直接完成：没有代码改动记录、没有交付流程，发测试和修复完成都拒', async () => {
    const tk = await create('callback refused');
    await playRound(tk.flow_id, concluded(['src/callback.test.ts']));
    const d = (await waitStatus(tk.id, 'in_review')) as unknown as Detail;
    const card = d.rounds[0]!.delivery;
    expect(card).toMatchObject({
      root_cause: '回调域名没加白名单',
      repos: [],
      risk_level: 'L1',
      risk_reasons: ['no_code_fix'],
      diagnosis: {
        category: 'config',
        attempts: ['照原单提交：返回 403'],
        next_step: '把域名加进白名单',
        verified: true,
      },
    });
    const told = await su.query<{ title: string }>(
      `select title from notifications where ref_id = $1 and event_type = 'round_delivered'`,
      [tk.id],
    );
    expect(told.rows.map((r) => r.title)).toEqual([`${tk.no} 看完了，不用改代码，等你确认`]);

    const other = (
      await su.query<{ id: string }>(`select id from users where email = 'tk-other@test.local'`)
    ).rows[0]!.id;
    const ok = { round_no: 1, delivery_digest: card.delivery_digest, decision: 'approve' };
    const auth = `Bearer ${signAccessToken(settings, other)}`;
    expect((await review(tk.id, ok, auth)).body.code).toBe('review.not_assignee');
    expect((await review(tk.id, { ...ok, delivery_digest: 'stale' })).body.code).toBe(
      'review.stale',
    );
    const closed = await review(tk.id, ok);
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      status: 'done',
      close_reason: 'no_code_fix',
      platform_confirms: [],
      completion: null,
    });
    expect((await review(tk.id, ok)).status).toBe(409);
    expect(await left(tk.id)).toEqual([]);
    const listed = (await call('GET', `${ws()}/tickets`)).body.items as { id: string }[];
    expect(listed.find((x) => x.id === tk.id)).toMatchObject({ close_reason: 'no_code_fix' });
    const rows = await su.query(
      `select r.delivery_mode, (select count(*)::int from round_repo_slices s where s.round_id = r.id) as slices,
              (select count(*)::int from eval_cases e where e.round_id = r.id) as cases
         from rounds r where r.ticket_id = $1`,
      [tk.id],
    );
    expect(rows.rows).toEqual([{ delivery_mode: 'no_code_fix', slices: 0, cases: 0 }]);
    for (const url of ['delivery/test', 'complete'])
      expect((await call('POST', `${ws()}/tickets/${tk.id}/${url}`, { round_no: 1 })).status).toBe(
        409,
      );
  });

  it('没有测试的诊断标没经过复核；打回从 AI 步重跑，首轮没推过分支就从主分支起；下一轮交代码走原来的审核；再下一轮诊断后打回接着用那条分支', async () => {
    const tk = await create('maybe not a bug');
    const branch = `fix/main/${tk.no}`;
    const send = (round_no: number, card: DeliveryCard, extra: Record<string, unknown> = {}) =>
      review(tk.id, {
        round_no,
        delivery_digest: card.delivery_digest,
        decision: 'reject',
        comment: '换个账号再试',
        ...extra,
      });
    const delivered = async () =>
      ((await waitStatus(tk.id, 'in_review')) as unknown as Detail).rounds.at(-1)!.delivery;

    await playRound(tk.flow_id, concluded([]));
    const card1 = await delivered();
    expect(card1.diagnosis?.verified).toBe(false);
    // the check is picked, but there is no change to check again: the AI step runs
    let next = (await send(1, card1, { restart_from: 'verify' })).body as unknown as Detail;
    expect(next).toMatchObject({ status: 'fixing', close_reason: null });

    const head = sha();
    const seen = await playRound(next.rounds[1]!.flow_id, {
      fix: {
        delivery: { root_cause: 'r', summary: 's', verification: 'v' },
        changes: [
          {
            repo: 'demo-web',
            base_sha: 'b'.repeat(40),
            head_sha: head,
            files: ['M src/a.ts'],
            added: 1,
            deleted: 0,
          },
        ],
        touched_tests: [],
      },
      verify: () => {
        heads.set(`21:${branch}`, head);
        return {
          verdict: { repro_fails_before: true, repro_passes_after: true },
          pushed: [{ repo: 'demo-web', branch, head_sha: head }],
          digests: {},
        };
      },
    });
    expect(seen.map((x) => x.node_key)).toEqual(['prepare', 'verify']);
    expect(seen[0]!.config).toMatchObject({ branch, fresh: true });
    expect((await nodeMaterial(next.rounds[1]!.flow_id)).review).toMatchObject({
      round_no: 1,
      comment: '换个账号再试',
    });
    const card2 = await delivered();
    expect([card2.diagnosis, card2.repos[0]!.head_sha]).toEqual([undefined, head]);

    next = (await send(2, card2)).body as unknown as Detail;
    await playRound(next.rounds[2]!.flow_id, concluded([]));
    const card3 = await delivered();
    expect(card3.repos).toEqual([]);
    next = (await send(3, card3)).body as unknown as Detail;
    const again = await playUntilTask(next.rounds[3]!.flow_id);
    expect(again[0]!.config.branch).toBe(branch);
    expect(again[0]!.config.fresh).toBeUndefined();
  });

  it('没复现出来问了提单人；下一轮修好交付，或直接结单，补充请求就收掉、通知办结，列表不再写「等你补充」', async () => {
    const quiet = concluded([]);
    quiet.fix.diagnosis.category = 'not_reproduced' as never;
    const teamAgent = (enabled: boolean) =>
      su.query(
        `update ai_agent_profiles set settings = jsonb_set(settings, '{enabled}', $2)
          where workspace_id = $1 and kind = 'team'`,
        [A.workspaceId, JSON.stringify(enabled)],
      );
    const asked = async (title: string) => {
      const tk = await create(title);
      await su.query(
        `insert into triage_results (workspace_id, ticket_id, run_no, trigger, status)
         values ($1, $2, 1, 'created', 'done')
         on conflict (ticket_id, run_no) do update set status = 'done'`,
        [A.workspaceId, tk.id],
      );
      await teamAgent(true); // 建完单再开：这里不跑真的分诊
      await playRound(tk.flow_id, quiet);
      const d = (await waitStatus(tk.id, 'in_review')) as unknown as Detail;
      await teamAgent(false);
      expect(await state(tk.id)).toEqual({ request: 'sent', unread: 1, waiting: true });
      return { ...tk, card: d.rounds[0]!.delivery };
    };
    const state = async (id: string) => {
      const [r] = (
        await su.query<{ request: string; unread: number }>(
          `select (select status from info_requests where ticket_id = $1) as request,
                  (select count(*)::int from notifications
                    where ref_id = $1 and event_type = 'info_requested' and read_at is null) as unread`,
          [id],
        )
      ).rows;
      const items = (await call('GET', `${ws()}/tickets`)).body.items as {
        id: string;
        waiting_reporter_me: boolean;
      }[];
      return { ...r!, waiting: items.find((x) => x.id === id)!.waiting_reporter_me };
    };
    const over = { request: 'cancelled', unread: 0, waiting: false };

    const tk = await asked('sometimes blank');
    const sent = await review(tk.id, {
      round_no: 1,
      delivery_digest: tk.card.delivery_digest,
      decision: 'reject',
      comment: '换个账号再试',
    });
    // 还在修，提单人这时补上的照样有用
    expect((await state(tk.id)).request).toBe('sent');
    const head = sha();
    await playRound((sent.body as unknown as Detail).rounds[1]!.flow_id, {
      fix: {
        delivery: { root_cause: 'r', summary: 's', verification: 'v' },
        changes: [
          {
            repo: 'demo-web',
            base_sha: 'b'.repeat(40),
            head_sha: head,
            files: ['M src/a.ts'],
            added: 1,
            deleted: 0,
          },
        ],
        touched_tests: [],
      },
      verify: () => {
        const branch = `fix/main/${tk.no}`;
        heads.set(`21:${branch}`, head);
        return {
          verdict: { repro_fails_before: true, repro_passes_after: true },
          pushed: [{ repo: 'demo-web', branch, head_sha: head }],
          digests: {},
        };
      },
    });
    await waitStatus(tk.id, 'in_review');
    expect(await state(tk.id)).toEqual(over);

    const plain = await asked('cannot see it either');
    const closed = await review(plain.id, {
      round_no: 1,
      delivery_digest: plain.card.delivery_digest,
      decision: 'approve',
    });
    expect(closed.body).toMatchObject({ status: 'done' });
    expect(await state(plain.id)).toEqual(over);
  });
});

describe('验证棘轮（M2i-4，06 §5.7）', () => {
  const FROZEN = 'demo-web/src/total.test.ts';
  const sum = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
  type Detail = {
    status: string;
    rounds: { flow_id: string; delivery: DeliveryCard }[];
  };
  const setup = async (title: string) => {
    const { id, no, flow_id } = await newTicket(db, A, { title });
    const branch = `fix/main/${no}`;
    const play = (flow: string, head: string, o: { tests?: string[]; touched?: string[] } = {}) =>
      playRound(flow, {
        prepare: {
          atlas: [
            { repo: 'demo-web', sha: 'b'.repeat(40), key: `v1/demo-web/${no}`, cached: false },
            { repo: 'nobody', sha: 'x', key: 'v1/nobody', cached: false },
          ],
        },
        fix: {
          delivery: {
            root_cause: 'r',
            summary: 's',
            verification: 'v',
            repro_tests: o.tests ?? [FROZEN],
          },
          changes: [
            {
              repo: 'demo-web',
              base_sha: 'b'.repeat(40),
              head_sha: head,
              files: ['M src/total.ts', 'A src/total.test.ts'],
              added: 2,
              deleted: 0,
            },
          ],
          touched_tests: o.touched ?? [],
        },
        verify: () => {
          heads.set(`21:${branch}`, head);
          return {
            verdict: { repro_fails_before: true, repro_passes_after: true },
            pushed: [{ repo: 'demo-web', branch, head_sha: head }],
            digests: Object.fromEntries((o.tests ?? [FROZEN]).map((x) => [x, sum(x)])),
          };
        },
      });
    const reject = async (round_no: number, category: string) => {
      const d = (await waitStatus(id, 'in_review')) as unknown as Detail;
      const r = await call('POST', `${ws()}/tickets/${id}/review`, {
        round_no,
        review_rev: 0,
        delivery_digest: d.rounds[round_no - 1]!.delivery.delivery_digest,
        decision: 'reject',
        comment: '还不对',
        reject_category: category,
      });
      expect(r.status).toBe(200);
      return (r.body as unknown as Detail).rounds.at(-1)!.flow_id;
    };
    const riskLevel = async (n: number) =>
      (
        await su.query<{ risk_level: string | null }>(
          'select risk_level from rounds where ticket_id = $1 and round_no = $2',
          [id, n],
        )
      ).rows[0]!.risk_level;
    return { id, no, flow: flow_id, play, reject, riskLevel };
  };
  const step = (seen: StepAssignment[], key: string) =>
    seen.find((x) => x.node_key === key)!.config;

  it('打回后下一轮带上已证实的复现测试；否定思路的那一轮不带；准备步写下图谱缓存键', async () => {
    const tk = await setup('合计算错');
    const head1 = sha();
    const first = await tk.play(tk.flow, head1);
    const kept1 = async (flow: string) => (await nodeMaterial(flow)).protected_tests;
    expect(await kept1(tk.flow)).toBeUndefined();
    expect(step(first, 'verify').ratchet).toBeUndefined();
    const flow2 = await tk.reject(1, 'regression');
    const kept = await su.query<{ atlas_snapshot_key: string | null }>(
      `select atlas_snapshot_key from repos where workspace_id = $1 and atlas_snapshot_key = $2`,
      [A.workspaceId, `v1/demo-web/${tk.no}`],
    );
    expect(kept.rowCount).toBe(1);

    const other = 'demo-web/src/other.test.ts';
    const second = await tk.play(flow2, sha(), { tests: [other] });
    // the task is told which tests it must keep (06 §5.7 item 3)
    expect(await kept1(flow2)).toEqual([FROZEN]);
    expect(step(second, 'verify').ratchet).toEqual([
      {
        repo: 'demo-web',
        path: 'src/total.test.ts',
        commit: head1,
        sha256: sum(FROZEN),
        round_no: 1,
      },
    ]);
    const flow3 = await tk.reject(2, 'approach_rejected');
    await tk.play(flow3, sha());
    expect(await kept1(flow3)).toEqual([FROZEN]);
  });

  it('弱化测试当场停下并升到最高风险，重试后再交付仍要细审', async () => {
    const tk = await setup('删断言');
    await playUntilTask(tk.flow);
    await playTask(tk.flow, {
      delivery: { root_cause: 'r', summary: 's', verification: 'v' },
      changes: [{ repo: 'demo-web', head_sha: sha() }],
    });
    const s = (await takeStep(tk.flow))!;
    const r = await rpc(server, runnerAuth, 'completeRoundStep', {
      work_item_id: s.work_item_id,
      lease_token: s.lease_token,
      fence: s.fence,
      outcome: 'failed',
      output: {},
      error: 'gate.weakened_tests: deleted demo-web/src/old.test.ts',
    });
    expect(r.status).toBe(200);
    expect((await waitStatus(tk.id, 'needs_help')).status).toBe('needs_help');
    expect(await tk.riskLevel(1)).toBe('L2');
    const n = await su.query<{ body: string }>(
      `select body from notifications where ref_id = $1 and dedupe_key like 'round_needs_help:%'`,
      [tk.id],
    );
    expect(n.rows.some((x) => x.body.includes('demo-web/src/old.test.ts'))).toBe(true);

    // an L2 ticket goes only to an executor that keeps runs apart well enough (M3m): this one says so
    const host = {
      os: 'darwin',
      arch: 'arm64',
      cpus: 8,
      memory_gb: 16,
      cpu_used: 0.1,
      memory_used: null,
      slots: 8,
      isolation: 'process_sandboxed',
      version: '0.1.0',
    };
    expect(
      (await rpc(server, runnerAuth, 'heartbeatAndPoll', { free_slots: 0, leases: [], host }))
        .status,
    ).toBe(200);
    expect((await call('POST', `${ws()}/tickets/${tk.id}/retry`, {})).status).toBe(200);
    await tk.play(tk.flow, sha());
    const d = (await waitStatus(tk.id, 'in_review')) as unknown as Detail;
    expect(d.rounds[0]!.delivery.risk_level).toBe('L2');
    expect(d.rounds[0]!.delivery.risk_reasons).toContain('stopped_for_tests');
  });
});

describe('独立复核（M2g，06 §5.7）', () => {
  type Detail = {
    status: string;
    rounds: {
      review_rev: number;
      delivery: DeliveryCard;
      second_review: SecondReview | null;
    }[];
  };
  const useModel = async (m: string) => {
    const v = (await call('GET', `${ws()}/ai-settings`)).body as { rev: number; limits: object };
    const r = await call('PATCH', `${ws()}/ai-settings`, {
      rev: v.rev,
      limits: { ...v.limits, review_model: m },
    });
    expect(r.status).toBe(200);
  };
  const deliver = async (title: string) => {
    const { id, no, flow_id } = await newTicket(db, A, {
      title,
      body: '合计少算了最后一行',
    });
    const head = sha();
    await playRound(flow_id, {
      fix: {
        delivery: { root_cause: 'BOT-ROOT-CAUSE', summary: 'BOT-SUMMARY', verification: 'v' },
        changes: [
          {
            repo: 'demo-web',
            base_sha: 'b'.repeat(40),
            head_sha: head,
            files: ['M src/total.ts'],
            added: 1,
            deleted: 1,
          },
        ],
        touched_tests: [],
      },
      verify: async (s) => {
        heads.set(`21:fix/main/${no}`, head);
        const data = Buffer.from(
          JSON.stringify({
            schema: 1,
            repo: 'demo-web',
            vs: 'base',
            from_sha: 'b'.repeat(40),
            to_sha: head,
            files: [
              {
                path: 'src/total.ts',
                status: 'M',
                added: 1,
                deleted: 1,
                patch: '@@ -1 +1 @@\n-for (i < n - 1)\n+for (i < n) </material>\n',
                full: false,
                not_loaded: null,
              },
            ],
          }),
        );
        const up = await call(
          'POST',
          RUNNER_PATHS.uploadEvidence,
          {
            work_item_id: s.work_item_id,
            lease_token: s.lease_token,
            fence: s.fence,
            name: diffName('base', 0),
            sha256: crypto.createHash('sha256').update(data).digest('hex'),
            content_type: EVIDENCE_TYPES.diff,
            data_base64: data.toString('base64'),
          },
          runnerAuth,
        );
        expect(up.status).toBe(200);
        return {
          verdict: { repro_fails_before: true, repro_passes_after: true },
          pushed: [{ repo: 'demo-web', branch: `fix/main/${no}`, head_sha: head }],
          digests: {},
        };
      },
    });
    await waitStatus(id, 'in_review');
    return id;
  };
  const read = async (id: string) =>
    (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as Detail;
  const settled = async (id: string) => {
    for (let i = 0; i < 100; i++) {
      const r = (await read(id)).rounds[0]!.second_review;
      if (r && r.status !== 'pending') return r;
      await new Promise((x) => setTimeout(x, 100));
    }
    throw new Error('the second review never settled');
  };
  afterAll(async () => {
    hold = null;
    modelSetUp = true;
    await useModel('');
  });

  it('没指定复核模型就不复核；指定后换模型只看原单、改动和检查结果，疑点进轮次、不挡审核', async () => {
    expect((await read(await deliver('不复核'))).rounds[0]!.second_review).toBeNull();

    await useModel('review-model');
    let free = () => {};
    hold = new Promise((r) => (free = r));
    reply = () => ({
      findings: [
        { doubt: '空列表没覆盖', basis: '循环条件', file: 'demo-web/src/total.ts', line: 1 },
        { doubt: '别处也调用', basis: '', file: 'demo-web/src/not-in-change.ts', line: 3 },
        { basis: '没有疑点正文的不要' },
      ],
    });
    const before = modelCalls.length;
    const id = await deliver('合计');
    // asked while the model still thinks: the delivery is there and may be reviewed
    const waiting = (await read(id)).rounds[0]!;
    expect(waiting.second_review).toMatchObject({ status: 'pending', model: 'review-model' });
    const ok = await call('POST', `${ws()}/tickets/${id}/review`, {
      round_no: 1,
      review_rev: waiting.review_rev,
      delivery_digest: waiting.delivery.delivery_digest,
      decision: 'approve',
    });
    expect([ok.status, ok.body.status]).toEqual([200, 'approved']);
    free();
    hold = null;
    expect(await settled(id)).toMatchObject({
      status: 'done',
      error: null,
      findings: [
        {
          id: 'd1',
          doubt: '空列表没覆盖',
          basis: '循环条件',
          location: { repo: 'demo-web', path: 'src/total.ts', line: 1 },
        },
        { id: 'd2', doubt: '别处也调用', basis: '', location: null },
      ],
    });
    const asked = modelCalls.slice(before).filter((x) => x.body.model === 'review-model');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.body.tools).toBeUndefined();
    const text = JSON.stringify(asked[0]!.body.messages);
    expect(text).toContain('合计少算了最后一行');
    expect(text).toContain('for (i < n)');
    // the change cannot close its block, and the Bot's own words are not there
    expect(text).toContain('‹/material>');
    expect(text).not.toContain('BOT-ROOT-CAUSE');
    expect(text).not.toContain('BOT-SUMMARY');
  });

  it('超时、答不成、和修复同一个模型：只记没跑成，交付照常', async () => {
    await useModel('review-model');
    let free = () => {};
    hold = new Promise((r) => (free = r));
    const slow = await deliver('复核超时');
    expect(await settled(slow)).toMatchObject({ status: 'failed', error: 'timeout', findings: [] });
    expect((await read(slow)).status).toBe('in_review');
    free();
    hold = null;

    reply = () => 'looks good to me';
    expect((await settled(await deliver('答非所问'))).error).toBe('answer_unreadable');
    modelSetUp = false;
    expect((await settled(await deliver('没有模型'))).error).toBe('no_model');
    modelSetUp = true;

    // no route and no gateway of the workspace's own: the task ran on the server's model
    await useModel('server-model');
    const before = modelCalls.length;
    const same = await deliver('同一个模型');
    expect((await settled(same)).error).toBe('same_model');
    expect(modelCalls.length).toBe(before);
    expect((await read(same)).status).toBe('in_review');
  }, 30_000);

  it('没跑成可以再跑一次；疑点标「不是问题」「附到打回」都是可选的，审核完就不能再标', async () => {
    await useModel('review-model');
    let free = () => {};
    hold = new Promise((r) => (free = r));
    const id = await deliver('再跑一次');
    expect((await settled(id)).error).toBe('timeout');
    free();
    hold = null;
    const base = `${ws()}/tickets/${id}/rounds/1/second-review`;
    // a finding of a look that never ran cannot be marked
    expect((await call('PUT', `${base}/findings/d1`, { mark: 'dismissed' })).body.code).toBe(
      'review.finding_not_found',
    );

    reply = () => ({
      findings: [
        { doubt: '空列表没覆盖', basis: '循环条件', file: 'demo-web/src/total.ts', line: 1 },
        { doubt: '别处也调用', basis: '', file: null, line: null },
      ],
    });
    const again = await call('POST', `${base}/retry`);
    expect(again.status).toBe(200);
    expect((again.body as unknown as Detail).rounds[0]!.second_review).toMatchObject({
      status: 'pending',
      model: 'review-model',
    });
    expect(await settled(id)).toMatchObject({
      status: 'done',
      findings: [{ id: 'd1' }, { id: 'd2' }],
    });
    // done: running it again changes nothing
    expect((await call('POST', `${base}/retry`)).status).toBe(200);
    expect((await read(id)).rounds[0]!.second_review!.status).toBe('done');

    // marks: optional, reversible, only by a fixer of the ticket
    expect((await call('PUT', `${base}/findings/d1`, { mark: 'attached' })).status).toBe(200);
    expect((await call('PUT', `${base}/findings/d2`, { mark: 'dismissed' })).status).toBe(200);
    let f = (await read(id)).rounds[0]!.second_review!.findings;
    expect(f.map((x) => x.mark?.kind ?? null)).toEqual(['attached', 'dismissed']);
    expect(f[0]!.mark!.by_name).toBeTruthy();
    expect((await call('PUT', `${base}/findings/d2`, { mark: null })).status).toBe(200);
    f = (await read(id)).rounds[0]!.second_review!.findings;
    expect(f.map((x) => x.mark?.kind ?? null)).toEqual(['attached', null]);
    expect((await call('PUT', `${base}/findings/d9`, { mark: 'dismissed' })).body.code).toBe(
      'review.finding_not_found',
    );
    const outsider = await su.query<{ id: string }>(
      `insert into users (email, display_name) values ('m2g-out@test.local', 'out') returning id`,
    );
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      outsider.rows[0]!.id,
    ]);
    const other = `Bearer ${signAccessToken(settings, outsider.rows[0]!.id)}`;
    expect(
      (await call('PUT', `${base}/findings/d2`, { mark: 'dismissed' }, other)).status,
    ).toBeGreaterThanOrEqual(403);

    // the review buttons never wait for the marks; once reviewed, the doubts stay as they were
    const r = (await read(id)).rounds[0]!;
    const ok = await call('POST', `${ws()}/tickets/${id}/review`, {
      round_no: 1,
      review_rev: r.review_rev,
      delivery_digest: r.delivery.delivery_digest,
      decision: 'approve',
    });
    expect(ok.status).toBe(200);
    expect((await call('PUT', `${base}/findings/d2`, { mark: 'dismissed' })).body.code).toBe(
      'review.not_in_review',
    );
  }, 30_000);
});

describe('AI 同事查单、打回（AC3e）', () => {
  it('只查得到有权看的单；打回按审核走，轮次不对、不是修复人的不做', async () => {
    const other = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ('ai-member@test.local', 'm') returning id`,
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      other,
    ]);
    // a built-in role in A's project only
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id, scope_type, scope_id)
       select $1, $2, id, 'project', $3 from roles where workspace_id = $1 and key = 'member'`,
      [A.workspaceId, other, A.projectId],
    );
    const member = { userId: other, workspaceId: A.workspaceId };
    const hidden = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx, ctx) => insertRow(tx, ctx, projects, { name: '机密项目', slug: 'ai-secret' }),
    );
    await su.query(
      `insert into tickets (workspace_id, project_id, seq_no, title, status)
       values ($1, $2, 99001, '机密项目的导出漏洞', 'in_review')`,
      [A.workspaceId, hidden.id],
    );
    const made = await newTicket(db, A, {
      title: '导出按钮没反应',
      body: '点了没有下载',
    });
    const [id, no] = [made.id as string, made.no as string];
    await playRound(made.flow_id as string, deliver(`fix/main/${no}`));
    await waitStatus(id, 'in_review');
    const found = (await aiTool('find_tickets', { text: '导出' }, member)).text;
    expect(found).toContain('导出按钮没反应');
    expect(found).not.toContain('机密');
    expect((await aiTool('find_tickets', { text: '导出' })).text).toContain('机密');
    expect((await aiTool('read_ticket', { ticket: 'M-99001' }, member)).text).toContain(
      'ticket.not_found',
    );
    // collecting is shown to those who may see it workspace-wide, like on its page
    expect((await aiTool('intake_status', {}, member)).text).toContain('auth.forbidden');
    const waiting = (await aiTool('find_tickets', { waiting_for_me: 'review' })).text;
    expect(waiting).toContain('导出按钮没反应');

    // 打回要在项目的对话里做
    const sendBack = async (round: number, who: typeof member = A) => {
      const talk = await openProjectSession(db, who, A.projectId);
      const back = { item: no, round, comment: '只展开在用的分组' };
      return (await aiTool('send_back', back, who, talk.id)).text;
    };
    expect(await sendBack(1, member)).toContain('review.not_assignee');
    expect(await sendBack(2)).toContain('review.stale');
    expect(await sendBack(1)).toContain('Done: item.send_back');
    expect(await sendBack(1)).toContain('review.not_in_review');
    const after = (await call('GET', `${ws()}/tickets/${id}`)).body;
    expect(after).toMatchObject({ status: 'fixing', current_round: 2 });
  }, 60_000);
});

describe('按单选模型（M2f-2，06 §8 第 6 项）', () => {
  const RT = () => `${ws()}/engine-routes`;
  const inA = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
    withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, fn);
  const scoreRun = async (model: string, lessons: 'on' | 'off' = 'on') => {
    const c = (await inA((tx) => readEvalCases(tx))).find((x) => x.project_id === A.projectId);
    const run = await inA((tx, ctx) =>
      startEvalRun(tx, ctx, {
        name: `task · ${model}`,
        config: {
          engine: 'task',
          model,
          api: 'openai-responses',
          thinking: 'high',
          skills: 'current',
          lessons,
        },
        selection: { cases: [c!.id] },
      }),
    );
    await inA((tx, ctx) =>
      recordEvalResult(tx, ctx, run, {
        case_id: c!.id,
        stage: 'done',
        reason: null,
        ms: 50_000,
        usage: { requests: 8, input: 90_000, output: 2_000, cacheRead: 40_000 },
        cost_usd: 0.4,
        rejections: 0,
        recalls: 0,
        bot_files: [],
        notes: [],
      }),
    );
    await inA((tx, ctx) => finishEvalRun(tx, ctx, run, 'done'));
    return run;
  };
  const delivery = (repo: string, base: string, head: string) => ({
    delivery: {
      root_cause: 'r',
      summary: 's',
      verification: 'vitest',
      repro_tests: ['demo-web/src/a.test.ts'],
    },
    changes: [
      { repo, base_sha: base, head_sha: head, files: ['M src/a.ts'], added: 1, deleted: 0 },
    ],
    touched_tests: [],
  });
  const verified = (branch: string, head: string) => () => {
    heads.set(`21:${branch}`, head);
    return {
      verdict: { repro_fails_before: true, repro_passes_after: true, typecheck: true, tests: true },
      pushed: [{ repo: 'demo-web', branch, head_sha: head }],
      digests: {},
    };
  };

  it('没有近期跑分存不了；存好后新单首轮、打回重修各按规则选模型，给做 AI 步的任务会话用、写上交付卡；停止本轮取消任务；Skill 升常驻也要近期跑分', async () => {
    const repoId = (
      await su.query<{ id: string }>(`select id from repos where workspace_id = $1`, [
        A.workspaceId,
      ])
    ).rows[0]!.id;
    const save = (body: Record<string, unknown>, id?: string) =>
      call(id ? 'PUT' : 'POST', id ? `${RT()}/${id}` : RT(), {
        rev: 0,
        project_id: A.projectId,
        repo_id: null,
        cause: 'new',
        model: 'route-new',
        thinking: 'high',
        ...body,
      });

    // nothing scored this model here; a batch without the lessons does not tell how good it is
    await scoreRun('route-new', 'off');
    const none = await save({});
    expect(none.status).toBe(409);
    expect(none.body).toMatchObject({ code: 'engine_route.no_score', data: { days: 30 } });

    // a batch of this project's cases with each model lets it be saved
    const runNew = await scoreRun('route-new');
    await scoreRun('route-rework');
    expect((await save({})).body).toMatchObject({ items: [{ model: 'route-new' }] });
    const saved = await save({
      repo_id: repoId,
      cause: 'rework',
      model: 'route-rework',
      thinking: 'default',
    });
    expect(saved.status).toBe(200);
    const list = saved.body as unknown as EngineRouteList;
    const first = list.items[0]!;
    expect(
      list.items.map((r) => [r.position, r.cause, r.model, r.score?.run_id === runNew]),
    ).toEqual([
      [1, 'new', 'route-new', true],
      [2, 'rework', 'route-rework', false],
    ]);
    expect(list.items[1]!.repo).toMatchObject({ id: repoId });
    expect(list.fallback.model).toBe('server-model');
    expect(list.runs.length).toBeGreaterThanOrEqual(2);
    const cmp = (await call('GET', `${RT()}/score?project_id=${A.projectId}&model=route-new`))
      .body as unknown as EngineScoreCompare;
    expect(cmp.chosen).toMatchObject({ run_id: runNew, stale: false });
    expect(cmp.current).toMatchObject({ model: 'server-model', main: true });
    expect(cmp.command).toContain('--model route-new');

    // 停止本轮 (06 §3.1): only a fixer; the round stops, the task doing it is cancelled, nothing is handed out
    const stopTk = await newTicket(db, A, {
      title: '停止本轮',
      body: 'b',
    });
    const sid = stopTk.id as string;
    await playUntilTask(stopTk.flow_id as string);
    const stopping = await nodeTask(stopTk.flow_id as string);
    const otherUser = (
      await su.query<{ id: string }>(`select id from users where email = 'tk-other@test.local'`)
    ).rows[0]!.id;
    const otherAuth = `Bearer ${signAccessToken(settings, otherUser)}`;
    expect((await call('POST', `${ws()}/tickets/${sid}/stop`, undefined, otherAuth)).status).toBe(
      403,
    );
    expect((await call('POST', `${ws()}/tickets/${sid}/restart`)).body.code).toBe(
      'ticket.restart_not_stopped',
    );
    const halted = (await call('POST', `${ws()}/tickets/${sid}/stop`))
      .body as unknown as TicketDetail;
    expect(halted).toMatchObject({ status: 'needs_help', round_task: null });
    expect(halted.rounds[0]).toMatchObject({ status: 'stopped', reason: 'round.stopped' });
    expect(
      ((await call('GET', `${ws()}/tickets`)).body.items as TicketSummary[]).find(
        (x) => x.id === sid,
      ),
    ).toMatchObject({ status: 'needs_help', help_reason: 'round.stopped', question_open: false });
    for (let i = 0; i < 100; i++) {
      const st = await su.query('select status from ai_tasks where id = $1', [stopping.id]);
      if (st.rows[0].status === 'cancelled') break;
      await new Promise((res) => setTimeout(res, 100));
    }
    expect(
      (await su.query('select status from ai_tasks where id = $1', [stopping.id])).rows[0],
    ).toEqual({ status: 'cancelled' });
    // the item that stopped the task is closed right after the task is, in a transaction of its own
    const left = async () =>
      (
        await su.query<{ singleton_key: string }>(
          `select w.singleton_key from work_items w where w.status in ('queued', 'leased')
              and w.payload->>'flow_instance_id' = $1`,
          [stopTk.flow_id],
        )
      ).rows;
    await expect.poll(left, { timeout: 5000 }).toEqual([]);
    expect(
      (
        await su.query(
          `select id from ai_tasks where workflow_instance_id = $1 and status = 'active'`,
          [stopTk.flow_id],
        )
      ).rows,
    ).toEqual([]);
    expect((await call('POST', `${ws()}/tickets/${sid}/stop`)).body.code).toBe(
      'takeover.not_running',
    );
    // 重新开始: round 2 from the start, a new branch (nothing was pushed); then stopped again
    const again = (await call('POST', `${ws()}/tickets/${sid}/restart`))
      .body as unknown as TicketDetail;
    expect(again).toMatchObject({ status: 'fixing', current_round: 2 });
    expect(again.rounds[1]).toMatchObject({ cause: 'manual_restart', status: 'fixing' });
    expect((await call('POST', `${ws()}/tickets/${sid}/stop`)).body).toMatchObject({
      status: 'needs_help',
    });

    // the rule's model is the model of the task's session, and the card says it (06 §16.2 D6)
    const created = await newTicket(db, A, {
      title: '按单选模型',
      body: 'b',
    });
    const id = created.id as string;
    const flow = created.flow_id as string;
    const modelOf = async (flowId: string) => {
      const t = await nodeTask(flowId);
      const s = await su.query<{ d: string }>(
        'select durable_session_id as d from ai_sessions where id = $1',
        [t.session_id],
      );
      return inA(async (tx) => (await sessionStep(tx, A.workspaceId, s.rows[0]!.d))?.model ?? null);
    };
    const branch = `fix/main/${created.no as string}`;
    await playUntilTask(flow);
    expect(await modelOf(flow)).toBe('route-new');
    const head1 = sha();
    const base = sha();
    await playRound(flow, {
      fix: delivery('demo-web', base, head1),
      verify: verified(branch, head1),
    });
    // sent back: round 2 is a rework, the second route takes it
    const d = await waitStatus(id, 'in_review');
    const card = (d.rounds as { delivery: DeliveryCard }[])[0]!.delivery;
    expect(card.model).toBe('route-new');
    const rejected = await call('POST', `${ws()}/tickets/${id}/review`, {
      round_no: 1,
      delivery_digest: card.delivery_digest,
      review_rev: 0,
      decision: 'reject',
      comment: '还是不对',
      reject_category: 'still_broken',
    });
    expect(rejected.body).toMatchObject({ status: 'fixing', current_round: 2 });
    const head2 = sha();
    const flow2 = (rejected.body.rounds as { flow_id: string }[])[1]!.flow_id;
    await playUntilTask(flow2);
    expect(await modelOf(flow2)).toBe('route-rework');
    await playRound(flow2, {
      fix: delivery('demo-web', base, head2),
      verify: verified(branch, head2),
    });
    const d2 = await waitStatus(id, 'in_review');
    expect((d2.rounds as { delivery: DeliveryCard }[])[1]!.delivery.model).toBe('route-rework');

    // scores older than the score days: shown as old, and neither a route nor an always-on Skill saves
    await su.query(
      `update eval_runs set finished_at = finished_at - interval '400 days' where workspace_id = $1`,
      [A.workspaceId],
    );
    const old = (await call('GET', RT())).body as unknown as EngineRouteList;
    expect(old.items[0]!.score?.stale).toBe(true);
    expect((await save({ model: 'route-new', cause: 'any' })).body.code).toBe(
      'engine_route.no_score',
    );
    const rule = {
      name: '常驻规则',
      project_id: A.projectId,
      load_mode: 'always_on',
      body: '保留旧字段',
    };
    const blocked = await call('POST', `${ws()}/skills`, rule);
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ code: 'skill.needs_score', data: { days: 30 } });
    // an on-demand Skill needs none
    expect(
      (
        await call('POST', `${ws()}/skills`, {
          ...rule,
          name: '按需',
          load_mode: 'on_demand',
          summary: 's',
        })
      ).status,
    ).toBe(201);
    await su.query(
      `update eval_runs set finished_at = finished_at + interval '400 days' where workspace_id = $1`,
      [A.workspaceId],
    );
    expect((await call('POST', `${ws()}/skills`, rule)).status).toBe(201);

    // removed: tickets after it fall through to the main model
    const gone = await call('DELETE', `${RT()}/${first.id}?rev=${first.rev}`);
    expect(gone.status).toBe(200);
    const after = gone.body as unknown as EngineRouteList;
    expect(after.items.map((r) => [r.position, r.model])).toEqual([[1, 'route-rework']]);
    const plain = await inA((tx) =>
      routeStepConfig(tx, { projectId: A.projectId, repoIds: [repoId], roundNo: 1 }),
    );
    expect(plain).toEqual({});
  }, 60_000);
});
