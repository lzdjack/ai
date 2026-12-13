// End-to-end smoke of a manual ticket's first round (docs/06 §3.1, §3.2, §5.7; 07 P4): create the
// ticket over HTTP, play the executor over the real RunnerTransport (prepare → fix → replay), let
// cc-sys check the facts against the code platform, and read the delivery card. No Docker, no model.
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  type AssistantActionView,
  EVIDENCE_TYPES,
  evidenceName,
  RECORDING_NAMES,
  type GlobalAiThread,
  RUNNER_PATHS,
  STEP_LOG_NAME,
  diffName,
  type CodeSourceConnector,
  type DeliveryCard,
  type EngineRouteList,
  type EngineScoreCompare,
  type HeartbeatResponse,
  type RoundRecord,
  type SecondReview,
  type StepAssignment,
  type TicketAiThread,
  type TicketDetail,
  type TicketSummary,
  CLIENT_HEADER,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { openFromServer } from '@cloudcraft/core-protocol/envelope';
import { botAccounts } from '../src/service/env-account-service.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { projects, tickets } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { reapExpiredLeases } from '../src/orchestrator/effects.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { purgeExpiredEvidence } from '../src/service/evidence-service.ts';
import type { ModelProxy } from '../src/service/model-proxy.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { readEvalCases, replayPlanOf } from '../src/service/eval-replay-service.ts';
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
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { rpc, runnerKeys } from './runner-rpc.ts';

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
// the model behind the model proxy, for the ticket's AI: answers what `reply` says (P11c)
const modelCalls: {
  auth: string;
  body: { model: string; messages: { role: string; content: string }[]; tools?: unknown[] };
}[] = [];
/** what the model replies with when it calls tools instead of answering (the global assistant) */
class ToolUse {
  readonly calls: [name: string, args: Record<string, unknown>][];
  constructor(...calls: [name: string, args: Record<string, unknown>][]) {
    this.calls = calls;
  }
}
let reply = (): unknown => ({ answer: '', sources: [] });
let hold: Promise<void> | null = null;
const model = http.createServer((req, res) => {
  let text = '';
  req.on('data', (d: Buffer) => (text += d.toString()));
  req.on('end', async () => {
    modelCalls.push({ auth: req.headers.authorization ?? '', body: JSON.parse(text) });
    await hold;
    res.setHeader('content-type', 'application/json');
    const said = reply();
    const message =
      said instanceof ToolUse
        ? {
            role: 'assistant',
            content: null,
            tool_calls: said.calls.map(([name, args], i) => ({
              id: `call_${modelCalls.length}_${i}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            })),
          }
        : { role: 'assistant', content: JSON.stringify(said) };
    res.end(JSON.stringify({ choices: [{ message }] }));
  });
});
const opened: string[] = [];
let modelSetUp = true;
const proxy: ModelProxy = {
  info: async () => ({
    api: 'openai-completions',
    model: 'server-model',
    port: (model.address() as { port: number }).port,
    key: { public_key: '', fingerprint: '' },
  }),
  try: () => Promise.reject(new Error('not used here')),
  openRound: async (token, o) => {
    if (!modelSetUp) throw new Error('model proxy /rounds/open: 409');
    opened.push(token);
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
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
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

async function playRound(
  flowId: string,
  outputs: {
    /** with a question and no delivery: the step asks people (P11c) */
    fix: Record<string, unknown> | 'fail';
    verify: (s: StepAssignment) => Record<string, unknown> | Promise<Record<string, unknown>>;
    /** what prepare reports (the branch it left the workspace on) */
    prepare?: Record<string, unknown>;
  },
) {
  let step = await takeStep(flowId);
  const seen: StepAssignment[] = [];
  while (step) {
    seen.push(step);
    const failed = step.node_key === 'fix' && outputs.fix === 'fail';
    const asked =
      step.node_key === 'fix' && typeof outputs.fix === 'object' && 'question' in outputs.fix;
    const output =
      step.node_key === 'fix'
        ? failed
          ? {}
          : (outputs.fix as Record<string, unknown>)
        : step.node_key === 'verify'
          ? await outputs.verify(step)
          : step.node_key === 'prepare'
            ? (outputs.prepare ?? {})
            : {};
    const r = await rpc(server, runnerAuth, 'completeRoundStep', {
      work_item_id: step.work_item_id,
      lease_token: step.lease_token,
      fence: step.fence,
      outcome: failed ? 'failed' : asked ? 'asked' : 'done',
      output,
      ...(failed
        ? { error: 'stopped: tool_errors (failed 3 times in a row: submit_delivery)' }
        : {}),
      take_next: true,
    });
    expect(r.status).toBe(200);
    step = r.body.next as StepAssignment | undefined;
  }
  return seen;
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
    const created = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: '审批列表按提交时间排序反了',
      body: '最新的在最下面',
      repro_steps: ['打开 /#/approvals'],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ no: 'M-1', status: 'fixing', current_round: 1 });
    const head = sha();
    const base = sha();
    const branch = 'fix/main/M-1';
    const seen = await playRound(created.body.flow_id as string, {
      fix: {
        model: 'gpt-x',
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
    expect(seen.map((s) => s.node_key)).toEqual(['prepare', 'fix', 'verify']);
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
    expect(seen[2]!.config.env_accounts).toEqual(accounts);
    const plan = (
      await su.query('select plan from flow_instances where id = $1', [created.body.flow_id])
    ).rows[0].plan;
    expect(JSON.stringify(plan)).not.toContain(ENV_PASSWORD);
    expect(seen[0]!.config.branch).toBe('fix/main/M-1');
    // a first round starts a new branch, never continues one already on the platform
    expect(seen[0]!.config.fresh).toBe(true);
    expect(seen[2]!.config.env_url).toBe('http://env.test/');
    expect((seen[1]!.config.material as { body: string }).body).toContain('打开 /#/approvals');
    // the Bot writes its cards in the project's language (06 §9.3)
    expect(seen[1]!.config.lang).toBe('zh-CN');

    const d = await waitStatus(created.body.id as string, 'in_review');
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
      model: 'gpt-x',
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
    const notes = await call('GET', `${ws()}/notifications`);
    expect(
      (notes.body.items as { event_type: string; title: string }[]).find(
        (n) => n.event_type === 'round_delivered',
      )?.title,
    ).toContain('M-1');
  });

  it('事实对不上（平台上分支头不是执行器报的提交）就不进审核，转「需要协助」并写明原因', async () => {
    const created = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'second',
      body: 'x',
    });
    const head = sha();
    await playRound(created.body.flow_id as string, {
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
    const d = await waitStatus(created.body.id as string, 'needs_help');
    expect((d.rounds as { reason: string }[])[0]!.reason).toBe('facts.head_mismatch:demo-web');
  });

  it('AI 节点失败：本轮「需要协助」，原因带上执行器的报错；改了已有测试的交付按门禁拦下', async () => {
    const failed = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'third',
      body: 'x',
    });
    // the plan's branch was taken by another space: prepare moved to -2
    const moved = `fix/main/${failed.body.no as string}-2`;
    await playRound(failed.body.flow_id as string, {
      fix: 'fail',
      verify: () => ({}),
      prepare: { branch: moved },
    });
    const d = await waitStatus(failed.body.id as string, 'needs_help');
    expect((d.rounds as { reason: string }[])[0]!.reason).toContain('tool_errors');

    // 「补充后让 Bot 重试」: only an assignee; the failed step runs again in the same round with the note
    const retry = (body: Record<string, unknown>, auth?: string) =>
      call('POST', `${ws()}/tickets/${failed.body.id as string}/retry`, body, auth);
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
    const retried = await retry({ note: '换账号 qa_prod01 再试' });
    expect(retried.status).toBe(200);
    expect(retried.body.status).toBe('fixing');
    expect((retried.body.rounds as unknown[]).length).toBe(1);
    expect((await retry({})).status).toBe(409);
    const again = await playRound(failed.body.flow_id as string, {
      fix: 'fail',
      verify: () => ({}),
    });
    expect(again.map((s) => s.node_key)).toEqual(['fix']);
    const answers = (again[0]!.config.material as { answers?: { answer: string }[] }).answers;
    expect(answers?.map((a) => a.answer)).toEqual(['换账号 qa_prod01 再试']);
    // the executor dropped the workspace when the step failed; it builds it again on prepare's branch
    expect(again[0]!.config.branch).toBe(moved);
    await waitStatus(failed.body.id as string, 'needs_help');

    const touched = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'fourth',
      body: 'x',
    });
    const head = sha();
    await playRound(touched.body.flow_id as string, {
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
    const d2 = await waitStatus(touched.body.id as string, 'needs_help');
    expect((d2.rounds as { reason: string }[])[0]!.reason).toBe('gate.touched_existing_tests');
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

    const created = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: '导出按钮没反应',
      body: '点了没下载',
    });
    const id = created.body.id as string;
    const branch = `fix/main/${created.body.no as string}`;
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
    await playRound(created.body.flow_id as string, round(head1));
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
    const rejected = await review({
      ...base,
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
    // P10e: read in the workspace's own transaction and replayed as a first look at the ticket
    const cases = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx) => readEvalCases(tx, { label: 'rejected' }),
    );
    const frozen = cases.find((x) => x.ticket_id === id)!;
    expect(frozen).toMatchObject({ round_no: 1, reject_cause: 'code_rejected' });
    expect(frozen.plan?.nodes.length).toBeGreaterThan(0);
    const replay = replayPlanOf(frozen, {
      repo: (s) => ({ clone_url: `http://sim.test/eval/case-${s.name}.git`, ref: 'main' }),
      branch: 'fix/eval/case-1',
      envUrl: null,
    });
    expect(replay.repos!.every((r) => r.clone_url.startsWith('http://sim.test/eval/'))).toBe(true);
    expect(replay.repos!.some((r) => 'credential_ref' in r)).toBe(false);
    expect(replay.nodes.map((n) => n.kind)).toEqual([
      ...replay.nodes.slice(0, -1).map(() => 'auto'),
      'human',
    ]);
    expect(replay.nodes.some((n) => n.auto_retry !== undefined || n.hold_on_fail)).toBe(false);
    const ai = replay.nodes.find((n) => n.node_kind === 'ai_agent')!;
    expect(ai.config!.material).toEqual({ title: '导出按钮没反应', body: expect.any(String) });
    expect(JSON.stringify(replay)).not.toContain('管理员账号点了还是没反应');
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
    expect((seen[1]!.config.material as { review: unknown }).review).toEqual({
      round_no: 1,
      comment: '管理员账号点了还是没反应',
      category: 'still_broken',
      location: { repo: 'demo-web', path: 'src/export.ts', line: 12 },
    });
    d = await waitStatus(id, 'in_review');
    // the replay is told where round 1 ended, for the "against the last round" snapshot
    expect(seen[2]!.config.prev_heads).toEqual({ 'demo-web': head1 });
    expect((await record(2)).body).toMatchObject({
      prev_round_no: 1,
      repos: [{ prev_sha: head1 }],
    });
    const card2 = (d.rounds as Round[])[1]!.delivery;
    expect(card2.risk_level).toBe('L1');

    const ok = await review({
      decision: 'approve',
      round_no: 2,
      delivery_digest: card2.delivery_digest,
      review_rev: 0,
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
    expect((await su.query('select count(*)::int as n from reviews')).rows[0].n).toBe(2);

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
    const t1 = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'wf one',
      body: 'x',
    });
    const id1 = t1.body.id as string;
    const branch1 = `fix/main/${t1.body.no as string}`;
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
    expect(saved.draft?.nodes[1]!.title).toBe('AI 修复（先写测试）');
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

    // T1's round 1 still runs v1: no extra instructions
    const seen1 = await playRound(t1.body.flow_id as string, deliver(branch1));
    expect(seen1.map((s) => s.node_key)).toEqual(['prepare', 'fix', 'verify']);
    expect(seen1[1]!.config.instructions).toBeUndefined();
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
    expect(seen2[1]!.config.instructions).toBe('先写复现测试再改代码');
    await waitStatus(id1, 'in_review');

    // a new ticket binds v2 as well
    const t2 = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'wf two',
      body: 'x',
    });
    expect((await boundVersion(t2.body.id as string, 1)).v).toBe(w2.current.id);
    const plan2 = (
      await su.query(`select plan from flow_instances where id = $1`, [t2.body.flow_id])
    ).rows[0].plan as { nodes: { key: string; title: string }[] };
    expect(plan2.nodes.map((n) => [n.key, n.title])).toEqual([
      ['prepare', '准备环境'],
      ['fix', 'AI 修复（先写测试）'],
      ['verify', '修后检查'],
      ['review', '代码审查'],
    ]);
    const detail2 = await call('GET', `${ws()}/tickets/${t2.body.id as string}`);
    expect(
      (detail2.body.rounds as { steps: { title: string }[] }[])[0]!.steps.map((x) => x.title),
    ).toEqual(['准备环境', 'AI 修复（先写测试）', '修后检查']);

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
    const t3 = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'wf three',
      body: 'x',
    });
    expect((await boundVersion(t3.body.id as string, 1)).v).toBe(w1.current.id);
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

  it('平台内置 4 个、项目规则和启用到项目的 Skill 按层叠加，节点挂的只进那一步；挂了不可用的 Skill 不能发布；本轮进行中改 Skill 不影响本轮，下一轮用新版；交付卡列出用到的 Skills', async () => {
    const builtins = (await call('GET', skillsUrl())).body.items as Skill[];
    expect(builtins.map((s) => [s.skill_key, s.provenance, s.applies, s.editable])).toEqual([
      ['api-regression', 'official', false, false],
      ['component-upgrade', 'official', false, false],
      ['minimal-fix', 'official', true, false],
      ['page-regression', 'official', false, false],
    ]);
    const page = builtins.find((s) => s.skill_key === 'page-regression')!;
    const official = await call('POST', `${ws()}/skills/${page.id}/versions`, { body: 'x' });
    expect(official.body.code).toBe('skill.official_read_only');

    // a project rule (P2, always on) and a workspace Skill turned on for the project (on demand)
    const rule = await call('POST', `${ws()}/skills`, {
      name: '接口兼容',
      kind: 'coding',
      project_id: A.projectId,
      load_mode: 'always_on',
      body: '返回值保留旧字段（第 1 版）',
    });
    expect(rule.status).toBe(201);
    const sort = await call('POST', `${ws()}/skills`, {
      name: '排序口径',
      kind: 'coding',
      load_mode: 'on_demand',
      body: '列表按提交时间倒序',
      summary: '列表排序规则',
    });
    expect(
      (
        await call('POST', `${ws()}/skills`, {
          name: '排序口径',
          kind: 'coding',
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
    const t = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'skills',
      body: 'x',
    });
    const id = t.body.id as string;
    const branch = `fix/main/${t.body.no as string}`;
    const v2 = await call('POST', `${ws()}/skills/${rule.body.id as string}/versions`, {
      body: '返回值保留旧字段（第 2 版）',
      note: '补充分页字段',
    });
    expect(v2.status).toBe(201);
    expect((v2.body.versions as { version_no: number }[]).map((v) => v.version_no)).toEqual([2, 1]);

    const r1 = deliver(branch);
    const seen1 = await playRound(t.body.flow_id as string, {
      ...r1,
      // what the step read on demand; a ref the round did not hand it does not count
      fix: { ...r1.fix, skills_read: [(sort.body.latest as { id: string }).id, 'not-a-ref'] },
    });
    const s1 = seen1[1]!.config.skills as NodeSkills;
    expect(s1.rules.map((r) => [r.name, r.layer])).toEqual([
      ['页面交互回归', 'node'],
      ['接口兼容', 'project'],
      ['最小改动修复', 'workspace'],
    ]);
    expect(s1.rules[1]!.body).toBe('返回值保留旧字段（第 1 版）');
    expect(s1.catalog.map((c) => [c.name, c.summary])).toEqual([['排序口径', '列表排序规则']]);
    expect(seen1[0]!.config.skills).toBeUndefined();
    expect(seen1[2]!.config.skills).toBeUndefined();
    let d = await waitStatus(id, 'in_review');
    expect(cardSkills(d, 0)).toEqual([
      ['页面交互回归', 1],
      ['接口兼容', 1],
      ['排序口径', 1],
      ['最小改动修复', 1],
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
    const seen2 = await playRound(flow2, deliver(branch));
    expect((seen2[1]!.config.skills as NodeSkills).rules[1]!.body).toBe(
      '返回值保留旧字段（第 2 版）',
    );
    d = await waitStatus(id, 'in_review');
    // nothing read on demand this time
    expect(cardSkills(d, 1)).toEqual([
      ['页面交互回归', 1],
      ['接口兼容', 2],
      ['最小改动修复', 1],
    ]);
  });
});

describe('Bot 提问与本单 AI（P11c）', () => {
  it('修的时候 Bot 提问 → 单子停在「Bot 在问你」→ 只有修复人能答 → 答完这一步带着回答重跑 → 交付；本单 AI 按本单材料回答并给出可点的依据，对话只有本人看得到', async () => {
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

    const created = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: '下拉选部门后列表不刷新',
      body: '选了部门还是旧数据',
    });
    const id = created.body.id as string;
    const branch = `fix/main/${created.body.no as string}`;
    const question = {
      title: '按部门筛选要不要包含子部门？',
      why: '需求里没写，两种做法改的地方不同',
      tried: '看了 GroupPicker 的调用方',
      options: ['包含子部门', '只看本部门'],
    };
    const asked = await playRound(created.body.flow_id as string, {
      fix: { question },
      verify: () => ({}),
    });
    // the step that asked closes; nothing runs after it until someone answers
    expect(asked.map((s) => s.node_key)).toEqual(['prepare', 'fix']);
    const d = await waitStatus(id, 'needs_help');
    type Q = {
      id: string;
      status: string;
      title: string;
      step_title: string | null;
      answer: string | null;
    };
    const q = (d.questions as Q[])[0]!;
    expect(d.questions).toHaveLength(1);
    expect(q).toMatchObject({ status: 'open', title: question.title, options: question.options });
    expect(q.step_title).toBeTruthy();
    const listed = (await call('GET', `${ws()}/tickets`)).body.items as {
      id: string;
      question_open: boolean;
      help_reason: string;
    }[];
    expect(listed.find((x) => x.id === id)).toMatchObject({
      question_open: true,
      help_reason: question.title,
    });
    const notes = (await call('GET', `${ws()}/notifications`)).body.items as { title: string }[];
    expect(notes.some((n) => n.title.includes(question.title))).toBe(true);

    const answer = (text: string, auth?: string) =>
      call('POST', `${ws()}/tickets/${id}/questions/${q.id}/answer`, { answer: text }, auth);
    expect((await answer('包含子部门', otherAuth)).status).toBe(403);
    const answered = await answer('包含子部门');
    expect(answered.status).toBe(200);
    expect(answered.body.status).toBe('fixing');
    expect((answered.body.questions as Q[])[0]).toMatchObject({
      status: 'answered',
      answer: '包含子部门',
    });
    expect((await answer('只看本部门')).status).toBe(409);

    // the same step again, with the answer; then the round delivers as usual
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
    const again = await playRound(created.body.flow_id as string, {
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
    expect(again.map((s) => [s.node_key, s.attempt_no])).toEqual([
      ['fix', 2],
      ['verify', 1],
    ]);
    expect((again[0]!.config.material as { answers: unknown }).answers).toEqual([
      { question: question.title, answer: '包含子部门' },
    ]);
    await waitStatus(id, 'in_review');

    // ---- the ticket's AI ----
    const ai = (auth?: string) => call('GET', `${ws()}/tickets/${id}/ai`, undefined, auth);
    const ask = (text: string) => call('POST', `${ws()}/tickets/${id}/ai`, { text });
    const settled = async () => {
      for (let i = 0; i < 100; i++) {
        const th = (await ai()).body as unknown as TicketAiThread;
        if (!th.busy) return th;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('the answer never came');
    };
    const diffRef = 'diff:1:demo-web/src/GroupPicker.tsx';
    reply = () => ({
      answer: '因为你答了包含子部门，所以第 41 行把子部门也展开了。',
      sources: [
        { ref: diffRef, lines: '41-42' },
        { ref: 'log:1:verify' },
        { ref: 'diff:9:made/up.ts' },
      ],
    });
    let release = () => {};
    hold = new Promise<void>((r) => (release = r));
    const first = await ask('为什么这里要加 flatMap？');
    expect(first.status).toBe(200);
    expect(first.body.busy).toBe(true);
    // one question at a time
    expect((await ask('再问一个')).status).toBe(409);
    release();
    let th = await settled();
    expect(th.items.map((m) => [m.role, m.status])).toEqual([
      ['user', 'committed'],
      ['assistant', 'committed'],
    ]);
    const blocks = th.items[1]!.blocks;
    expect(blocks[0]).toMatchObject({
      block_type: 'text',
      text: expect.stringContaining('子部门'),
    });
    // only what the server handed out stays a source, each pointing at its place
    expect(blocks[1]).toMatchObject({
      block_type: 'citations',
      items: [
        {
          ref: diffRef,
          kind: 'diff',
          label: 'GroupPicker.tsx:41-42',
          round_no: 1,
          target: 'demo-web/src/GroupPicker.tsx',
          lines: { from: 41, to: 42 },
        },
        { ref: 'log:1:verify', kind: 'log', round_no: 1, target: 'verify' },
      ],
    });
    // what the model read: this ticket's change, logs, delivery and the Bot's question, as data
    const sent = modelCalls.at(-1)!;
    expect(sent.auth).toBe(`Bearer ${opened.at(-1)}`);
    expect(sent.body.model).toBe('server-model');
    const system = sent.body.messages[0]!.content;
    expect(system).toContain(`<material ref="${diffRef}">`);
    expect(system).toContain('.flatMap(withChildren)');
    expect(system).toContain('GroupPicker.test.tsx 3 passed');
    expect(system).toContain('选部门后没带子部门 id');
    expect(system).toContain('answer: 包含子部门');
    expect(sent.body.messages.at(-1)).toEqual({
      role: 'user',
      content: '为什么这里要加 flatMap？',
    });

    // the next question carries the conversation so far
    reply = () => 'not json at all';
    await ask('那只看本部门呢？');
    th = await settled();
    expect(
      modelCalls
        .at(-1)!
        .body.messages.slice(1)
        .map((m) => m.role),
    ).toEqual(['user', 'assistant', 'user']);
    expect(th.items[3]!.blocks).toHaveLength(1);

    // nobody else reads it; with no model set up the answer fails with a reason
    expect(((await ai(otherAuth)).body as unknown as TicketAiThread).items).toEqual([]);
    modelSetUp = false;
    await ask('还在吗');
    th = await settled();
    expect(th.items.at(-1)).toMatchObject({ status: 'failed', error: 'ticket_ai.no_model' });
    modelSetUp = true;
    expect(
      (
        await call(
          'GET',
          `/v1/workspaces/${(await seedSpace(db, 'tk-ai-b')).workspaceId}/tickets/${id}/ai`,
        )
      ).status,
    ).toBe(404);
  });
});

describe('让 Bot 改做别的、提问带截图、回答存为项目规则（M2e）', () => {
  it('修复中从输入框让 Bot 改做：确认后才送到正在跑的步骤，Bot 的回执显示在单子上；它带截图提问、回答存成草稿规则，启用后下一轮才用；待审核时同一句话是打回', async () => {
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
    const otherAuth = `Bearer ${signAccessToken(settings, reporter)}`;
    const heartbeat = async (body: Record<string, unknown>) =>
      (await rpc(server, runnerAuth, 'heartbeatAndPoll', { free_slots: 0, leases: [], ...body }))
        .body as unknown as HeartbeatResponse;
    const complete = async (
      s: StepAssignment,
      outcome: string,
      output: Record<string, unknown>,
      extra: Record<string, unknown> = {},
    ) => {
      const r = await rpc(server, runnerAuth, 'completeRoundStep', {
        work_item_id: s.work_item_id,
        lease_token: s.lease_token,
        fence: s.fence,
        outcome,
        output,
        take_next: true,
        ...extra,
      });
      expect(r.status).toBe(200);
      return r.body.next as StepAssignment;
    };
    const start = async (flowId: string) => {
      const prepare = (await takeStep(flowId))!;
      return complete(prepare, 'done', {});
    };
    const shot = async (s: StepAssignment, name: string) => {
      const data = crypto.randomBytes(64);
      return (
        await call(
          'POST',
          RUNNER_PATHS.uploadEvidence,
          {
            work_item_id: s.work_item_id,
            lease_token: s.lease_token,
            fence: s.fence,
            name,
            sha256: crypto.createHash('sha256').update(data).digest('hex'),
            content_type: EVIDENCE_TYPES.screenshot,
            data_base64: data.toString('base64'),
          },
          runnerAuth,
        )
      ).body.id as string;
    };

    // a screenshot of another ticket, which may never show up under this one's question
    const foreign = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: '别的单',
      body: 'x',
    });
    const foreignShot = await shot(await start(foreign.body.flow_id as string), 'base-other.png');

    const created = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: '考勤入口点不动',
      body: '员工账号点了没反应',
    });
    const id = created.body.id as string;
    const fix = await start(created.body.flow_id as string);
    expect(fix.node_key).toBe('fix');
    const ownShot = await shot(fix, 'base-entry.png');

    type Round = {
      supplements: {
        id: string;
        text: string;
        status: string;
        note: string | null;
        by_me: boolean;
      }[];
    };
    const roundOf = async (n = 1) =>
      ((await call('GET', `${ws()}/tickets/${id}`)).body.rounds as Round[])[n - 1]!;
    const say = async (text: string, auth?: string) => {
      await call('POST', `${ws()}/tickets/${id}/ai`, { text }, auth);
      for (let i = 0; i < 100; i++) {
        const th = (await call('GET', `${ws()}/tickets/${id}/ai`, undefined, auth))
          .body as unknown as TicketAiThread;
        if (!th.busy) return th.items.at(-1)!;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('the answer never came');
    };
    const cardOf = (m: TicketAiThread['items'][number]) => {
      const b = m.blocks.find((x) => x.block_type === 'confirm_card');
      return b?.block_type === 'confirm_card' ? b.action! : null;
    };
    const confirm = (a: { id: string; token: string | null }, auth?: string) =>
      call(
        'POST',
        `${ws()}/assistant/actions/${a.id}/resolve`,
        { decision: 'confirm', token: a.token },
        auth,
      );

    // ---- while it works: nothing reaches the Bot before the person confirms ----
    const words = '我已在群里和后端确认：schedule 字段会修好；前端只要兜住空值。';
    reply = () => ({ answer: '等你确认后转给 Bot。', sources: [], bot: words });
    const notMine = await say('让 Bot 改', otherAuth);
    expect(cardOf(notMine)).toBeNull();
    expect(modelCalls.at(-1)!.body.messages[0]!.content).toContain('cannot be told anything');
    const card = cardOf(await say('告诉 Bot 前端只要兜住空值'))!;
    expect(card).toMatchObject({
      action_type: 'bot_instruct',
      status: 'pending',
      comment: words,
      items: [{ how: 'supplement' }],
    });
    const leases = [{ work_item_id: fix.work_item_id, lease_token: fix.lease_token }];
    expect((await heartbeat({ leases })).supplements).toBeUndefined();
    expect((await confirm(card)).body.status).toBe('executed');
    // pressing again gives the same result and sends nothing twice
    await confirm(card);
    const sent = (await heartbeat({ leases })).supplements!;
    expect(sent).toEqual([{ work_item_id: fix.work_item_id, id: expect.any(String), text: words }]);
    const note = sent[0]!.id;

    // the Bot's word on it, only ever forward; a report for work the runner does not hold is ignored
    const told = (status: string, extra: Record<string, unknown> = {}) => ({
      work_item_id: fix.work_item_id,
      id: note,
      status,
      ...extra,
    });
    await heartbeat({
      leases,
      supplements: [{ ...told('adopted'), work_item_id: crypto.randomUUID() }],
    });
    expect((await roundOf()).supplements[0]).toMatchObject({ status: 'sent', by_me: true });
    expect((await heartbeat({ leases, supplements: [told('read')] })).supplements).toBeUndefined();
    await heartbeat({
      leases,
      supplements: [told('adopted', { note: '只改前端空值兜底。' })],
    });
    await heartbeat({ leases, supplements: [told('read')] });
    expect((await roundOf()).supplements[0]).toMatchObject({
      text: words,
      status: 'adopted',
      note: '只改前端空值兜底。',
    });

    // ---- it asks, with a screenshot ----
    await complete(fix, 'asked', {
      question: {
        title: '应当用哪种账号复现？',
        why: '同一版本下管理员可以打开',
        tried: '管理员、普通员工',
        options: ['用员工账号'],
        evidence: [ownShot, foreignShot],
      },
    });
    const d = await waitStatus(id, 'needs_help');
    const q = (d.questions as { id: string; evidence: unknown }[])[0]!;
    expect(q.evidence).toEqual([
      { id: ownShot, round_no: 1, side: 'base', name: 'base-entry.png', available: true },
    ]);
    // while it waits for the answer the Bot is not told anything else
    expect(cardOf(await say('让 Bot 换个办法'))).toBeNull();

    // ---- the answer, kept as a rule ----
    const answered = await call('POST', `${ws()}/tickets/${id}/questions/${q.id}/answer`, {
      answer: '先用普通员工账号复现',
      save_rule: true,
    });
    expect(answered.status).toBe(200);
    const ruleId = (answered.body.questions as { rule_skill_id: string }[])[0]!.rule_skill_id;
    const rule = (await call('GET', `${ws()}/skills/${ruleId}`)).body as unknown as {
      rev: number;
      status: string;
      origin: unknown;
      latest: { body: string };
    };
    expect(rule).toMatchObject({
      status: 'draft',
      origin: { via: 'answer', question_id: q.id, ticket_no: created.body.no },
    });
    expect(rule.latest.body).toContain('先用普通员工账号复现');

    const again = (await takeStep(created.body.flow_id as string))!;
    const material = again.config.material as {
      supplements: unknown;
      evidence: { ref: string; id: string }[];
    };
    expect(material.supplements).toEqual([{ id: note, text: words }]);
    expect(material.evidence).toMatchObject([{ ref: 'E1', id: ownShot }]);
    const rulesOf = (s: StepAssignment) => JSON.stringify(s.config.skills ?? {});
    expect(rulesOf(again)).not.toContain('先用普通员工账号复现');
    expect(
      (
        await call('POST', `${ws()}/skills/${ruleId}/rollout`, {
          rev: rule.rev,
          projects: [{ project_id: A.projectId, enabled: true }],
        })
      ).body.status,
    ).toBe('active');

    // ---- delivered: the same words send it back ----
    const branch = `fix/main/${created.body.no as string}`;
    const head = sha();
    const verify = await complete(again, 'done', {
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
    });
    heads.set(`21:${branch}`, head);
    await complete(verify, 'done', {
      verdict: {
        repro_fails_before: true,
        repro_passes_after: true,
        typecheck: true,
        tests: true,
      },
      pushed: [{ repo: 'demo-web', branch, head_sha: head }],
      digests: {},
    });
    await waitStatus(id, 'in_review');
    reply = () => ({ answer: '等你确认后打回。', sources: [], bot: '加上加载中的状态' });
    const back = cardOf(await say('让 Bot 再加上加载中的状态'))!;
    expect(back.items[0]!.how).toBe('reject');
    expect((await confirm(back)).body.status).toBe('executed');
    const second = (await call('GET', `${ws()}/tickets/${id}`)).body;
    expect(second).toMatchObject({ status: 'fixing', current_round: 2 });
    const flow2 = (second.rounds as { flow_id: string }[])[1]!.flow_id;
    const fix2 = await start(flow2);
    expect((fix2.config.material as { review: { comment: string } }).review.comment).toBe(
      '加上加载中的状态',
    );
    expect(rulesOf(fix2)).toContain('先用普通员工账号复现');
    const ev = await su.query(
      `select distinct client_source from events where entity_type = 'reviews' and entity_id in
       (select id from reviews where comment = '加上加载中的状态')`,
    );
    expect(ev.rows).toEqual([{ client_source: 'ticket_ai' }]);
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
      kind: 'coding',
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
      kind: 'coding',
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
    d = (await call('POST', `${sk(d.id)}/versions`, { body: '第 3 版' })).body as unknown as Detail;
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
    const tk = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'p11d',
      body: 'x',
    });
    expect(tk.status).toBe(201);
    const used = (await get(d.id)).rounds.find((r) => r.ticket_no === tk.body.no);
    expect(used).toMatchObject({ round_no: 1, version_no: 2, running: true });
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
        kind: 'coding',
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

    // drafting reads the repositories' own notes; the model's reply is only shown
    const before = (await call('GET', sk())).body.items as unknown[];
    reply = () => ({
      name: '提交前自查',
      description: '提交前',
      body: '# 提交前自查\n1. 跑 vite build。\n密码: hunter3',
    });
    const at = modelCalls.length;
    const ai = await call('POST', sk('ai-draft'), {
      instruction: '按仓库说明写一条提交前自查',
      kind: 'coding',
    });
    expect(ai.status).toBe(200);
    expect(ai.body).toMatchObject({ name: '提交前自查' });
    expect(ai.body.read).toEqual(['demo/demo-web/package.json']);
    expect(ai.body.body).toContain('密码: ********');
    expect(modelCalls[at]!.body.messages[0]!.content).toContain('vite build');
    expect(((await call('GET', sk())).body.items as unknown[]).length).toBe(before.length);
    const same = await call('POST', sk('ai-draft'), {
      instruction: '改一下',
      kind: 'coding',
      current: { name: '提交前自查', body: ai.body.body },
    });
    expect(same.body.code).toBe('skill.ai_unchanged');

    // taken: a draft; a round started before it is enabled goes without it, the next one carries it
    let d = (
      await call('POST', sk(), {
        name: ai.body.name,
        kind: 'coding',
        load_mode: 'on_demand',
        description: ai.body.description,
        summary: ai.body.description,
        body: ai.body.body,
        draft: true,
        origin: { via: 'ai' },
      })
    ).body as unknown as Detail;
    expect(d).toMatchObject({ status: 'draft', provenance: 'ai_draft', trust_tier: 'T1' });
    const round = async (title: string) =>
      (await call('POST', `${ws()}/projects/${A.projectId}/tickets`, { title, body: 'x' })).body
        .no as string;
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
    questions: { status: string }[];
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
  const create = async (title: string) => {
    const r = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, { title, body: 'x' });
    expect(r.status).toBe(201);
    return r.body as unknown as { id: string; no: string; flow_id: string };
  };
  const at = (id: string, path: string, body?: unknown, auth?: string) =>
    call('POST', `${ws()}/tickets/${id}/${path}`, body, auth);
  const detail = async (id: string) =>
    (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as Detail;
  const beat = async (leases: { work_item_id: string; lease_token: string }[] = [], free = 8) =>
    (
      await rpc(server, runnerAuth, 'heartbeatAndPoll', {
        free_slots: free,
        leases: leases.map((l) => ({ ...l })),
      })
    ).body as unknown as HeartbeatResponse;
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

  it('修复中接手：旧写回、续租都被拒，排队的活领不到；只有修复人能接手、不能重复接手；没推、没改动不收，有改动的过门禁进待我审核', async () => {
    const tk = await create('takeover while fixing');
    const branch = `fix/main/${tk.no}`;
    const prepare = (await take(tk.flow_id))!;
    const fix = nextOf(await done(prepare, { branch }));
    expect(fix.node_key).toBe('fix');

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

    // the executor still at work: told it lost the step, and its result is refused
    const hb = await beat([{ work_item_id: fix.work_item_id, lease_token: fix.lease_token }], 0);
    expect(hb.lost).toEqual([fix.work_item_id]);
    const late = await done(fix, { delivery: TEXT, changes: changed(sha()) });
    expect([late.status, late.body.code]).toEqual([409, 'runner.lease_lost']);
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
      repro: { tests: [], browser: false },
    });
    expect(r.delivery!.by).toBeTruthy();
    expect(r.steps.map((s) => [s.key, s.status])).toEqual([
      ['prepare', 'done'],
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
    const phone = await call('POST', `${ws()}/tickets/${tk.id}/review`, approve, undefined, {
      [CLIENT_HEADER]: 'mobile',
    });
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
    const viaPhone = () =>
      call('POST', `${ws()}/tickets/${tk.id}/review`, approve, undefined, {
        [CLIENT_HEADER]: 'mobile',
      });
    expect((await viaPhone()).status).toBe(200);
    await su.query(
      `update projects set risk_rules = risk_rules - 'mobile_l2_approve' where id = $1`,
      [A.projectId],
    );
  });

  it('Bot 提问时接手：提问作废，不能再答也不能让 Bot 重试；没领到的活领不到；门禁没过回需要协助，再推再提交；放弃接手开第 2 轮，同一分支上接着做', async () => {
    const tk = await create('takeover while asking');
    const branch = `fix/main/${tk.no}`;
    await playRound(tk.flow_id, {
      prepare: { branch },
      fix: { question: { title: 'q', why: 'w', tried: '', options: ['a', 'b'] } },
      verify: () => ({}),
    });
    await waitStatus(tk.id, 'needs_help');
    const q = (await detail(tk.id)).questions[0] as unknown as { id: string };
    expect((await at(tk.id, 'takeover')).status).toBe(200);
    expect((await detail(tk.id)).questions[0]!.status).toBe('cancelled');
    expect((await at(tk.id, `questions/${q.id}/answer`, { answer: 'a' })).status).toBe(409);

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

  it('进度条里程碑：心跳报到哪一步就记到哪一步，只认领着活的执行器；写回时带上最后一个', async () => {
    const tk = await create('milestones while fixing');
    const prepare = (await take(tk.flow_id))!;
    const fix = nextOf(await done(prepare, {}));
    expect(fix.node_key).toBe('fix');
    type Step = { key: string; status: string; milestones?: string[]; milestone?: string | null };
    const fixStep = async () =>
      ((await detail(tk.id)).rounds[0]!.steps as Step[]).find((x) => x.key === 'fix')!;
    const milestones = (await fixStep()).milestones!;
    expect(milestones.length).toBeGreaterThan(2);
    expect(await fixStep()).toMatchObject({ status: 'running', milestone: null });
    const lease = { work_item_id: fix.work_item_id, lease_token: fix.lease_token };
    const report = (work_item_id: string, milestone: string) =>
      rpc(server, runnerAuth, 'heartbeatAndPoll', {
        free_slots: 0,
        leases: [lease],
        progress: [{ work_item_id, milestone }],
      });
    // work this executor does not hold is not written
    expect((await report(crypto.randomUUID(), milestones[2]!)).status).toBe(200);
    expect((await fixStep()).milestone).toBeNull();
    await report(fix.work_item_id, milestones[1]!);
    expect((await fixStep()).milestone).toBe(milestones[1]);
    const r = await rpc(server, runnerAuth, 'completeRoundStep', {
      work_item_id: fix.work_item_id,
      lease_token: fix.lease_token,
      fence: fix.fence,
      outcome: 'failed',
      error: 'engine crashed',
      output: {},
      milestone: milestones[2],
      take_next: false,
    });
    expect(r.status).toBe(200);
    expect((await fixStep()).milestone).toBe(milestones[2]);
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

describe('修单失败自动重跑（M1c，06 §5.8）', () => {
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
  const create = async (title: string) => {
    const r = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, { title, body: 'x' });
    expect(r.status).toBe(201);
    return r.body as unknown as { id: string; no: string; flow_id: string };
  };
  const detail = async (id: string) =>
    (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as Detail;
  const take = takeStep;
  const write = async (
    s: StepAssignment,
    o: { error?: string; retryable?: boolean; output?: Record<string, unknown>; asked?: true } = {},
  ) => {
    const r = await rpc(server, runnerAuth, 'completeRoundStep', {
      work_item_id: s.work_item_id,
      lease_token: s.lease_token,
      fence: s.fence,
      outcome: o.error ? 'failed' : o.asked ? 'asked' : 'done',
      output: o.output ?? {},
      ...(o.error ? { error: o.error } : {}),
      ...(o.retryable ? { retryable: true } : {}),
      take_next: true,
    });
    return { status: r.status, next: r.body.next as StepAssignment | undefined };
  };
  const toFix = async (tk: { flow_id: string }) => (await write((await take(tk.flow_id))!)).next!;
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

  it('第一次没跑成自动重跑、不打扰人，再失败才需要协助、只通知一次；人点重试后又有一次', async () => {
    const tk = await create('model down');
    const fix1 = await toFix(tk);
    expect(fix1.config.fresh_workspace).toBeUndefined();
    // the slot goes on with the retry at once, in a clean workspace
    const fix2 = (await write(fix1, down)).next!;
    expect([fix2.node_key, fix2.attempt_no, fix2.config.fresh_workspace]).toEqual(['fix', 2, true]);
    let d = await detail(tk.id);
    expect(d.status).toBe('fixing');
    expect(d.rounds[0]).toMatchObject({ status: 'fixing', reason: null });
    expect(d.rounds[0]!.auto_retries).toMatchObject([
      { key: 'fix', attempt_no: 1, error: 'stopped: model_unreachable' },
    ]);
    expect(await notices(tk.id)).toEqual([]);

    expect((await write(fix2, down)).next).toBeUndefined();
    d = await detail(tk.id);
    expect(d.status).toBe('needs_help');
    expect(d.rounds[0]!.reason).toBe('after 1 auto retries: stopped: model_unreachable');
    expect(await notices(tk.id)).toEqual(['已自动重跑 1 次，仍失败：连不上模型服务']);
    const record = (await call('GET', `${ws()}/tickets/${tk.id}/rounds/1`)).body as {
      steps: { key: string; attempts: { attempt_no: number; auto_retry: boolean }[] }[];
    };
    expect(
      record.steps.find((s) => s.key === 'fix')!.attempts.map((a) => [a.attempt_no, a.auto_retry]),
    ).toEqual([
      [1, false],
      [2, true],
    ]);

    expect((await call('POST', `${ws()}/tickets/${tk.id}/retry`, {})).status).toBe(200);
    const fix3 = (await take(tk.flow_id))!;
    expect([fix3.attempt_no, fix3.config.fresh_workspace]).toEqual([3, true]);
    const fix4 = (await write(fix3, down)).next!;
    expect(fix4.attempt_no).toBe(4);
    expect((await detail(tk.id)).status).toBe('fixing');
    // it works this time: the check follows with a budget of its own
    const verify = (await write(fix4, { output: { changes: [] } })).next!;
    expect([verify.node_key, verify.attempt_no]).toEqual(['verify', 1]);
    const again = (
      await write(verify, { error: 'replay failed: container error', retryable: true })
    ).next!;
    expect([again.node_key, again.attempt_no]).toEqual(['verify', 2]);
  });

  it('机审没过自动退回 AI，带上没过的检查和输出；退 2 次仍没过才需要协助；人点重试后又能退', async () => {
    const tk = await create('checks turn it down');
    const no = {
      error: 'replay failed: head-tests-web',
      output: { logs: { 'head-tests-web': 'expected 1, got 2' } },
    };
    const key = (s: StepAssignment | undefined) => [s?.node_key, s?.attempt_no];
    const check = (s: StepAssignment) => (s.config.material as { check?: unknown }).check;
    const fixed = async (s: StepAssignment) => (await write(s, { output: { changes: [] } })).next!;
    const fix1 = await toFix(tk);
    expect(check(fix1)).toBeUndefined();
    const fix2 = (await write(await fixed(fix1), no)).next!;
    // the same executor goes on in the same workspace: what was turned down is still there
    expect([...key(fix2), fix2.config.fresh_workspace]).toEqual(['fix', 2, undefined]);
    expect(check(fix2)).toEqual({ error: no.error, logs: no.output.logs });
    let d = await detail(tk.id);
    expect([d.status, d.rounds[0]!.reason]).toEqual(['fixing', null]);
    expect(await notices(tk.id)).toEqual([]);

    const fix3 = (await write(await fixed(fix2), no)).next!;
    expect(key(fix3)).toEqual(['fix', 3]);
    expect((await write(await fixed(fix3), no)).next).toBeUndefined();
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
      '已自动退回 AI 改了 2 次，仍没过：没通过的检查：既有测试 · web',
    ]);
    const record = (await call('GET', `${ws()}/tickets/${tk.id}/rounds/1`)).body as {
      steps: { key: string; attempts: { returned: boolean }[] }[];
    };
    expect(record.steps.find((s) => s.key === 'fix')!.attempts.map((a) => a.returned)).toEqual([
      false,
      true,
      true,
    ]);

    // a person sends it on: two more times, in a clean workspace, still told what was wrong
    expect((await call('POST', `${ws()}/tickets/${tk.id}/retry`, {})).status).toBe(200);
    const at = (await take(tk.flow_id))!;
    const fix4 = at.node_key === 'fix' ? at : (await write(await fixed(at), no)).next!;
    expect(fix4.node_key).toBe('fix');
    expect(check(fix4)).toMatchObject({ error: no.error });
    expect(key((await write(await fixed(fix4), no)).next)).toEqual(['fix', fix4.attempt_no + 1]);
  });

  it('改弱测试、诊断被推翻、修前就构建不过：不退回 AI，直接停下等人', async () => {
    for (const error of [
      'gate.weakened_tests: skip web/a.test.ts',
      'diagnosis contradicted: web/a.test.ts',
      'replay failed: base-build-web, head-build-web',
    ]) {
      const tk = await create(error);
      const verify = (await write(await toFix(tk), { output: { changes: [] } })).next!;
      expect((await write(verify, { error })).next, error).toBeUndefined();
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
      const verify = (await write(await toFix(tk), { output: { changes: [] } })).next!;
      expect((await write(verify, no)).next).toBeUndefined();
      expect((await detail(tk.id)).rounds[0]!.reason).toBe(no.error);
    } finally {
      await publish(graph);
    }
  });

  it('结论不通过不重跑；次数 0 直接停；改次数只影响下一轮', async () => {
    const bad = await create('checks fail');
    expect(
      (await write(await toFix(bad), { error: 'delivered without changing any file' })).next,
    ).toBeUndefined();
    let d = await detail(bad.id);
    expect([d.status, d.rounds[0]!.reason]).toEqual([
      'needs_help',
      'delivered without changing any file',
    ]);
    expect(d.rounds[0]!.auto_retries).toEqual([]);
    // the notice says it in words; what is not known points to the log, never the raw text
    expect(await notices(bad.id)).toEqual(['Bot 交付时没改任何文件']);
    const odd = await create('odd error');
    await write(await toFix(odd), { error: 'npm ERR! ENOENT /work/secret-path' });
    expect(await notices(odd.id)).toEqual(['执行出错了，原文在「执行日志」里']);

    const before = await toFix(await create('started before the change'));
    await setRetries(0);
    try {
      const zero = await create('no retries');
      expect((await write(await toFix(zero), down)).next).toBeUndefined();
      d = await detail(zero.id);
      expect([d.status, d.rounds[0]!.reason]).toEqual(['needs_help', 'stopped: model_unreachable']);
      expect((await write(before, down)).next).toMatchObject({ attempt_no: 2 });
    } finally {
      await setRetries(1);
    }
  });

  it('两个 AI 步：第二步失败后重试、提问后回答，都从第一步在干净目录里重做，说明和答复只给第二步', async () => {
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
    const answers = (s: StepAssignment) =>
      (s.config.material as { answers?: { answer: string }[] }).answers?.map((a) => a.answer);
    const key = (s: StepAssignment | undefined) => [s?.node_key, s?.attempt_no];
    try {
      const tk = await create('two AI steps');
      const polish1 = (await write(await toFix(tk))).next!;
      expect(key(polish1)).toEqual(['polish', 1]);
      await write(polish1, { error: 'stopped: tool_errors' });
      expect((await detail(tk.id)).status).toBe('needs_help');
      const retry = await call('POST', `${ws()}/tickets/${tk.id}/retry`, { note: '看第二步' });
      expect(retry.status).toBe(200);
      const fix2 = (await take(tk.flow_id))!;
      expect([...key(fix2), fix2.config.fresh_workspace, answers(fix2)]).toEqual([
        'fix',
        2,
        true,
        undefined,
      ]);
      // it goes on from what the first step did this time
      const polish2 = (await write(fix2)).next!;
      expect([...key(polish2), polish2.config.fresh_workspace, answers(polish2)]).toEqual([
        'polish',
        2,
        undefined,
        ['看第二步'],
      ]);

      await write(polish2, {
        asked: true,
        output: { question: { title: '要不要？', why: 'x', tried: 'y', options: [] } },
      });
      const d = (await call('GET', `${ws()}/tickets/${tk.id}`)).body as {
        status: string;
        questions: { id: string }[];
      };
      expect(d.status).toBe('needs_help');
      const answered = await call(
        'POST',
        `${ws()}/tickets/${tk.id}/questions/${d.questions[0]!.id}/answer`,
        { answer: '要' },
      );
      expect(answered.status).toBe(200);
      const fix3 = (await take(tk.flow_id))!;
      expect([...key(fix3), fix3.config.fresh_workspace, answers(fix3)]).toEqual([
        'fix',
        3,
        true,
        undefined,
      ]);
      const polish3 = (await write(fix3)).next!;
      expect([...key(polish3), answers(polish3)]).toEqual(['polish', 3, ['要', '看第二步']]);
    } finally {
      await publish(graph);
    }
  });

  it('取消或接手之后的迟到写回被拒，不会重跑', async () => {
    const taken = await create('taken over');
    const fix = await toFix(taken);
    expect((await call('POST', `${ws()}/tickets/${taken.id}/takeover`)).status).toBe(200);
    expect((await write(fix, down)).status).toBe(409);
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
    expect(await notices(tk.id)).toEqual(['已自动重跑 1 次，仍失败：执行器掉线，这一步没跑完']);
  });
});

describe('无代码结单（M1d，06 §3.1）', () => {
  const concluded = (tests: string[]) => ({
    fix: {
      model: 'gpt-x',
      diagnosis: {
        category: 'config',
        root_cause: '回调域名没加白名单',
        summary: '代码按配置拦下，逻辑没有问题',
        attempts: ['照原单提交：返回 403'],
        next_step: '把域名加进白名单',
        ...(tests.length ? { repro_tests: tests } : {}),
      },
      changes: tests.length
        ? [
            {
              repo: 'demo-web',
              base_sha: 'b'.repeat(40),
              head_sha: sha(),
              files: tests.map((x) => `A ${x}`),
              added: 9,
              deleted: 0,
            },
          ]
        : [],
      touched_tests: [],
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
  const create = async (title: string) =>
    (await call('POST', `${ws()}/projects/${A.projectId}/tickets`, { title, body: 'x' }))
      .body as unknown as { id: string; no: string; flow_id: string };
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
    expect(told.rows.map((r) => r.title)).toEqual([
      `${tk.no} 第 1 轮：Bot 认为不用改代码，等你确认`,
    ]);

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
      platform_confirm: null,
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
    expect(seen.map((x) => x.node_key)).toEqual(['prepare', 'fix', 'verify']);
    expect(seen[0]!.config).toMatchObject({ branch, fresh: true });
    expect((seen[1]!.config.material as { review: unknown }).review).toMatchObject({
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
    const again = await playRound(next.rounds[3]!.flow_id, { fix: 'fail', verify: () => ({}) });
    expect(again[0]!.config.branch).toBe(branch);
    expect(again[0]!.config.fresh).toBeUndefined();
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
    const c = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, { title, body: 'x' });
    expect(c.status).toBe(201);
    const { id, no, flow_id } = c.body as unknown as { id: string; no: string; flow_id: string };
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
    expect(step(first, 'fix').ratchet).toBeUndefined();
    expect(step(first, 'verify').ratchet).toBeUndefined();
    const flow2 = await tk.reject(1, 'regression');
    const kept = await su.query<{ atlas_snapshot_key: string | null }>(
      `select atlas_snapshot_key from repos where workspace_id = $1 and atlas_snapshot_key = $2`,
      [A.workspaceId, `v1/demo-web/${tk.no}`],
    );
    expect(kept.rowCount).toBe(1);

    const other = 'demo-web/src/other.test.ts';
    const second = await tk.play(flow2, sha(), { tests: [other] });
    expect(step(second, 'fix').ratchet).toEqual([FROZEN]);
    expect(step(second, 'verify').ratchet).toEqual([
      {
        repo: 'demo-web',
        path: 'src/total.test.ts',
        commit: head1,
        sha256: sum(FROZEN),
        round_no: 1,
      },
    ]);
    const third = await tk.play(await tk.reject(2, 'approach_rejected'), sha());
    expect(step(third, 'fix').ratchet).toEqual([FROZEN]);
  });

  it('弱化测试当场停下并升到最高风险，重试后再交付仍要细审', async () => {
    const tk = await setup('删断言');
    let s = await takeStep(tk.flow);
    while (s) {
      const bad = s.node_key === 'verify';
      const r = await rpc(server, runnerAuth, 'completeRoundStep', {
        work_item_id: s.work_item_id,
        lease_token: s.lease_token,
        fence: s.fence,
        outcome: bad ? 'failed' : 'done',
        output: s.node_key === 'fix' ? { changes: [], touched_tests: [] } : {},
        ...(bad ? { error: 'gate.weakened_tests: deleted demo-web/src/old.test.ts' } : {}),
        take_next: true,
      });
      expect(r.status).toBe(200);
      s = r.body.next as StepAssignment | undefined;
    }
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
      engine: null,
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
    const c = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title,
      body: '合计少算了最后一行',
    });
    const { id, no, flow_id } = c.body as unknown as { id: string; no: string; flow_id: string };
    const head = sha();
    await playRound(flow_id, {
      fix: {
        model: 'fix-model',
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

    await useModel('fix-model');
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

describe('全局 AI（M2d-1）', () => {
  const G = () => `${ws()}/assistant`;
  type Block = GlobalAiThread['items'][number]['blocks'][number];
  const blockOf = <T extends Block['block_type']>(blocks: Block[], type: T) =>
    blocks.find((b) => b.block_type === type) as Extract<Block, { block_type: T }> | undefined;

  /** a person of A's workspace holding a built-in role in A's project only */
  async function member(slug: string) {
    const id = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ($1, $2) returning id`,
        [`${slug}@test.local`, slug],
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      id,
    ]);
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id, scope_type, scope_id)
       select $1, $2, id, 'project', $3 from roles where workspace_id = $1 and key = 'member'`,
      [A.workspaceId, id, A.projectId],
    );
    return { id, auth: `Bearer ${signAccessToken(settings, id)}` };
  }

  const PATCH =
    '@@ -40,3 +40,5 @@\n const ids = picked\n+  .flatMap(withChildren)\n+  .map((g) => g.id)\n return ids';

  /** a ticket delivered to its creator's review */
  async function delivered(title: string, auth?: string) {
    const created = await call(
      'POST',
      `${ws()}/projects/${A.projectId}/tickets`,
      { title, body: `${title} 的描述` },
      auth,
    );
    const [id, no, flow] = ['id', 'no', 'flow_id'].map((k) => created.body[k] as string);
    const branch = `fix/main/${no!}`;
    const head = sha();
    await playRound(flow!, {
      fix: {
        delivery: { root_cause: '没带子部门', summary: '展开子部门', verification: 'vitest' },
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
        const data = Buffer.from(
          JSON.stringify({
            schema: 1,
            repo: 'demo-web',
            vs: 'base',
            from_sha: 'b'.repeat(40),
            to_sha: head,
            files: [
              {
                path: 'src/GroupPicker.tsx',
                status: 'M',
                added: 2,
                deleted: 0,
                patch: PATCH,
                full: false,
                not_loaded: null,
              },
            ],
          }),
        );
        await call(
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
    await waitStatus(id!, 'in_review');
    return { id: id!, no: no! };
  }

  /** asks; the model says these replies in turn. Gives the answer, and what each request held. */
  async function ask(text: string, replies: unknown[], auth?: string, more: object = {}) {
    const from = modelCalls.length;
    reply = () => replies[Math.min(modelCalls.length - from, replies.length) - 1];
    const r = await call('POST', G(), { text, ...more }, auth);
    expect(r.status).toBe(200);
    for (let i = 0; i < 100; i++) {
      const th = (await call('GET', G(), undefined, auth)).body as unknown as GlobalAiThread;
      if (!th.busy) {
        const sent = modelCalls.slice(from).map((c) => c.body);
        return { thread: th, answer: th.items.at(-1)!, sent };
      }
      await new Promise((ok) => setTimeout(ok, 50));
    }
    throw new Error('the answer never came');
  }
  const toolText = (b: { messages: { role: string; content: string }[] }) =>
    b.messages
      .filter((m) => m.role === 'tool')
      .map((m) => m.content)
      .join('\n');

  it('只查得到有权看的单，回答的工单行、代码行和出处都来自查库结果；失去权限后旧回答里的也不再显示', async () => {
    const m = await member('ga-member');
    const own = await delivered('导出按钮没反应');
    const theirs = await delivered('导出文件名乱码', m.auth);
    const hidden = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx, ctx) => insertRow(tx, ctx, projects, { name: '机密项目', slug: 'ga-secret' }),
    );
    const secret = (
      await su.query<{ id: string; no: string }>(
        `insert into tickets (workspace_id, project_id, seq_no, title, status)
         values ($1, $2, 99001, '机密项目的导出漏洞', 'in_review') returning id, 'M-' || seq_no as no`,
        [A.workspaceId, hidden.id],
      )
    ).rows[0]!;
    await su.query(
      `insert into ticket_assignees (workspace_id, project_id, ticket_id, user_id) values ($1, $2, $3, $4)`,
      [A.workspaceId, hidden.id, secret.id, A.userId],
    );

    // 待我审核: the owner's own, not the one the member reviews; what the tools did not give drops out
    const mine = await ask('哪几张在等我审核？', [
      new ToolUse(['find_tickets', { waiting_for_me: 'review', mine: null }]),
      {
        answer: '有这些在等你审核。',
        sources: [{ ref: `ticket:${own.no}` }, { ref: `ticket:${theirs.no}` }, { ref: 'made:up' }],
        tickets: [own.no, secret.no, theirs.no, 'M-77777'],
      },
    ]);
    expect(mine.sent).toHaveLength(2);
    expect(mine.sent[0]!.tools).toHaveLength(5);
    expect(toolText(mine.sent[1]!)).toContain(own.no);
    expect(toolText(mine.sent[1]!)).not.toContain('导出文件名乱码');
    expect(mine.answer.status).toBe('committed');
    expect(blockOf(mine.answer.blocks, 'action_progress')!.steps).toEqual([
      expect.objectContaining({ status: 'done', label: '查工单' }),
    ]);
    const rows = blockOf(mine.answer.blocks, 'ticket_list')!.items;
    expect(rows.map((r) => r.no)).toEqual([own.no, secret.no]);
    expect(rows[0]).toMatchObject({ id: own.id, status: 'in_review', is_assignee: true });
    expect(blockOf(mine.answer.blocks, 'citations')!.items).toMatchObject([
      { kind: 'ticket', ref: `ticket:${own.no}`, ticket_id: own.id },
    ]);

    // the member: their project's tickets only, whatever the model asks for
    const seen = await ask(
      '和导出有关的单',
      [
        new ToolUse(
          ['find_tickets', { text: '导出' }],
          ['read_ticket', { ticket: secret.no }],
          ['list_releases', { group: 'waiting' }],
          ['intake_status', {}],
          ['drop_tables', {}],
        ),
        { answer: '有这几张。', sources: [], tickets: [own.no, theirs.no, secret.no] },
      ],
      m.auth,
    );
    const given = toolText(seen.sent[1]!);
    expect(given).toContain('导出文件名乱码');
    expect(given).not.toContain('机密');
    expect(given).toContain('error: ticket.not_found');
    expect(given).toContain('error: unknown tool');
    expect(
      blockOf(seen.answer.blocks, 'action_progress')!.steps.map((s) => [s.status, s.error]),
    ).toEqual([
      ['done', null],
      ['failed', 'ticket.not_found'],
      ['done', null],
      // collecting is shown to those who may see it workspace-wide, like on its page
      ['failed', 'auth.forbidden'],
    ]);
    expect(
      blockOf(seen.answer.blocks, 'ticket_list')!
        .items.map((r) => r.no)
        .sort(),
    ).toEqual([own.no, theirs.no].sort());

    // collecting: how the sources are doing, and of the latest reports only what each may see
    const conn = (
      await su.query<{ id: string }>(
        `insert into connectors (workspace_id, name, plugin_id, category)
         values ($1, '收单用的 Jira', 'connector-fake', 'ticket_source') returning id`,
        [A.workspaceId],
      )
    ).rows[0]!.id;
    const report = (key: string, project_id: string | null, ticket_id: string | null) => ({
      external_id: key,
      key,
      title: `${key} 的标题`,
      project_id,
      result: ticket_id ? 'created' : 'unmatched',
      ticket_id,
      missing_people: false,
    });
    await su.query(
      `insert into collect_runs (workspace_id, connector_id, finished_at, ok, items)
       values ($1, $2, now(), true, $3)`,
      [
        A.workspaceId,
        conn,
        JSON.stringify([
          report('GA-1', A.projectId, own.id),
          report('GA-2', hidden.id, secret.id),
          report('GA-3', null, null),
        ]),
      ],
    );
    const wide = await member('ga-wide');
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id)
       select $1, $2, id from roles where workspace_id = $1 and key = 'external_collab'`,
      [A.workspaceId, wide.id],
    );
    const intake = [
      new ToolUse(['intake_status', {}], ['list_releases', {}]),
      { answer: '收单正常。', sources: [{ ref: `intake:${conn}` }] },
    ];
    const some = await ask('收单正常吗？', intake, wide.auth);
    expect(toolText(some.sent[1]!)).toContain('GA-1');
    expect(toolText(some.sent[1]!)).not.toMatch(/GA-[23]/);
    expect(blockOf(some.answer.blocks, 'citations')!.items).toMatchObject([
      { kind: 'intake', target: conn, label: '收单 · 收单用的 Jira' },
    ]);
    const all = await ask('收单正常吗？', intake, undefined, { new_session: true });
    expect(toolText(all.sent[1]!)).toMatch(/GA-1[^]*GA-2[^]*GA-3/);

    // a place in the code: the lines come from the change itself
    const code = await ask(
      '为什么要加 flatMap？',
      [
        new ToolUse(['read_ticket', { ticket: own.no }]),
        {
          answer: '把子部门也带上。',
          sources: [{ ref: `${own.no}/diff:1:demo-web/src/GroupPicker.tsx`, lines: '41-42' }],
          code_refs: [
            {
              ref: `${own.no}/diff:1:demo-web/src/GroupPicker.tsx`,
              lines: '41-42',
              explanation: '展开子部门',
            },
            { ref: `${own.no}/diff:1:demo-web/src/GroupPicker.tsx`, lines: '900-901' },
            { ref: 'M-1/diff:1:made/up.ts', lines: '1-2' },
          ],
        },
      ],
      undefined,
      { session_id: mine.thread.session_id },
    );
    // the conversation went on: the earlier answer is told with the tickets it listed
    expect(code.thread.items).toHaveLength(4);
    expect(JSON.stringify(code.sent[0]!.messages)).toContain(`[listed: ${own.no}, ${secret.no}]`);
    expect(code.answer.blocks.filter((b) => b.block_type === 'code_ref')).toMatchObject([
      {
        ticket_id: own.id,
        repo: 'demo-web',
        path: 'src/GroupPicker.tsx',
        lines: { from: 41, to: 42 },
        snippet: '  .flatMap(withChildren)\n  .map((g) => g.id)',
        explanation: '展开子部门',
      },
    ]);
    expect(blockOf(code.answer.blocks, 'citations')!.items[0]).toMatchObject({
      kind: 'diff',
      ticket_id: own.id,
      lines: { from: 41, to: 42 },
    });

    // conversations are their person's, and go on until someone starts a new one
    const fresh = await ask('再问一个', [{ answer: '好。', sources: [] }], undefined, {
      new_session: true,
    });
    expect(fresh.thread.items).toHaveLength(2);
    const sessions = (await call('GET', `${G()}/sessions`)).body.items as {
      id: string;
      title: string;
    }[];
    expect(sessions.map((s) => s.title)).toEqual([
      '再问一个',
      '哪几张在等我审核？',
      '收单正常吗？',
    ]);
    const old = `${G()}?session_id=${sessions[1]!.id}`;
    expect((await call('GET', old)).body.items).toHaveLength(4);
    expect((await call('GET', old, undefined, m.auth)).status).toBe(404);
    const B = await seedSpace(db, 'ga-b');
    const bAuth = `Bearer ${signAccessToken(settings, B.userId)}`;
    expect((await call('GET', G(), undefined, bAuth)).status).toBe(404);

    // the member loses the project: what they were shown of it is gone from their old answers
    await su.query(`update role_bindings set deleted_at = now() where user_id = $1`, [m.id]);
    const after = (await call('GET', G(), undefined, m.auth)).body as unknown as GlobalAiThread;
    expect(blockOf(after.items.at(-1)!.blocks, 'ticket_list')).toBeUndefined();
  }, 30_000);

  it('打回出确认卡：确认前不执行、单变了就拒绝、重复确认只执行一次、部分失败只重试剩下的、过期和取消后不能再用', async () => {
    const m = await member('ga-card');
    const [a, b, c] = [
      await delivered('卡片用例一'),
      await delivered('卡片用例二'),
      await delivered('卡片用例三'),
    ];
    const reject = (...nos: string[]) =>
      new ToolUse(['reject_tickets', { tickets: nos, comment: '还要覆盖停用的部门' }]);
    const cardOf = (blocks: Block[]) => blockOf(blocks, 'confirm_card')!.action!;
    const resolve = (
      card: AssistantActionView,
      decision = 'confirm',
      auth?: string,
      token?: string,
    ) =>
      call(
        'POST',
        `${G()}/actions/${card.id}/resolve`,
        { decision, token: token ?? card.token ?? 'none' },
        auth,
      );
    const ticket = async (id: string) =>
      (await call('GET', `${ws()}/tickets/${id}`)).body as {
        status: string;
        current_round: number;
      };
    const reviewsOf = async (id: string) =>
      (
        await su.query<{ n: number }>(
          `select count(*)::int as n from reviews rv join rounds r on r.id = rv.round_id where r.ticket_id = $1`,
          [id],
        )
      ).rows[0]!.n;

    // the turn stops at the request: one model call, a card, nothing run
    const first = await ask(`把 ${a.no} 打回`, [reject(a.no)], undefined, { new_session: true });
    expect(first.sent).toHaveLength(1);
    const card = cardOf(first.answer.blocks);
    expect(card).toMatchObject({
      status: 'pending',
      comment: '还要覆盖停用的部门',
      drifted: false,
      items: [{ target_id: a.id, included: true, off_target: false, result: 'pending' }],
    });
    expect((await ticket(a.id)).status).toBe('in_review');
    // only its person, only with the card's own token; the token is nowhere in the database
    expect((await resolve(card, 'confirm', m.auth)).status).toBe(404);
    expect((await resolve(card, 'confirm', undefined, 'x'.repeat(43))).status).toBe(403);
    const stored = await su.query(`select * from assistant_actions where id = $1`, [card.id]);
    expect(JSON.stringify(stored.rows)).not.toContain(card.token);

    // asking again in words gives the same card, and the model reads that nothing has run
    const again = await ask('打回啊', [reject(a.no)]);
    expect(cardOf(again.answer.blocks).id).toBe(card.id);
    expect(JSON.stringify(again.sent[0]!.messages)).toContain('[card review_reject: pending;');
    expect(JSON.stringify(again.sent[0]!.messages)).not.toContain(card.token);

    // the ticket changed in the meantime: the card says so, and confirming is refused for good
    await su.query(`update tickets set title = '卡片用例一（改过）', rev = rev + 1 where id = $1`, [
      a.id,
    ]);
    const now = (await call('GET', G())).body as unknown as GlobalAiThread;
    expect(cardOf(now.items.at(-1)!.blocks).drifted).toBe(true);
    const refused = await resolve(card);
    expect([refused.status, refused.body.code]).toEqual([409, 'assistant_action.changed']);
    expect((await resolve(card)).status).not.toBe(200);
    expect(await ticket(a.id)).toMatchObject({ status: 'in_review', current_round: 1 });
    expect(await reviewsOf(a.id)).toBe(0);

    // a fresh card: confirmed twice at once, it runs once
    const second = cardOf((await ask(`再打回 ${a.no}`, [reject(a.no)])).answer.blocks);
    expect(second.id).not.toBe(card.id);
    const both = await Promise.all([resolve(second), resolve(second)]);
    expect(both.map((r) => [r.status, r.body.status])).toEqual([
      [200, 'executed'],
      [200, 'executed'],
    ]);
    expect((await resolve(second)).status).toBe(200);
    expect(await ticket(a.id)).toMatchObject({ status: 'fixing', current_round: 2 });
    expect(await reviewsOf(a.id)).toBe(1);
    const ev = await su.query<{ client_source: string; request_id: string; actor_user_id: string }>(
      `select e.client_source, e.request_id, e.actor_user_id from events e
         join reviews rv on rv.id = e.entity_id join rounds r on r.id = rv.round_id
        where r.ticket_id = $1`,
      [a.id],
    );
    expect(ev.rows).toEqual([
      {
        client_source: 'global_ai',
        request_id: (
          await su.query<{ op_id: string }>(`select op_id from assistant_actions where id = $1`, [
            second.id,
          ])
        ).rows[0]!.op_id,
        actor_user_id: A.userId,
      },
    ]);

    // not in review any more: no card, the model is told why and answers
    const none = await ask(`把 ${a.no} 打回`, [
      reject(a.no),
      { answer: '它已经在修了。', sources: [] },
    ]);
    expect(blockOf(none.answer.blocks, 'confirm_card')).toBeUndefined();
    expect(toolText(none.sent[1]!)).toContain('review.not_in_review');
    expect(JSON.stringify(none.sent[0]!.messages)).toContain('[card review_reject: executed;');

    // several at once: one fails, the other stays done; a new token runs only what is left
    const batch = cardOf((await ask(`把 ${b.no} 打回`, [reject(b.no, c.no, a.no)])).answer.blocks);
    expect(batch.items.map((i) => [i.target_id, i.included, i.off_target, i.error])).toEqual([
      [b.id, true, false, null],
      [c.id, true, true, null],
      [a.id, false, true, 'review.not_in_review'],
    ]);
    const gone = await su.query(
      `delete from ticket_assignees where ticket_id = $1 and user_id = $2
       returning workspace_id, project_id, ticket_id, user_id`,
      [c.id, A.userId],
    );
    const part = (await resolve(batch)).body as unknown as AssistantActionView;
    expect(part.status).toBe('partial_failed');
    expect(part.items.map((i) => [i.result, i.error])).toEqual([
      ['done', null],
      ['failed', 'review.not_assignee'],
      ['skipped', 'review.not_in_review'],
    ]);
    expect(part.token).not.toBe(batch.token);
    expect((await resolve(batch)).status).toBe(403);
    const g = gone.rows[0] as Record<string, string>;
    await su.query(
      `insert into ticket_assignees (workspace_id, project_id, ticket_id, user_id) values ($1, $2, $3, $4)`,
      [g.workspace_id, g.project_id, g.ticket_id, g.user_id],
    );
    const rest = (await resolve(part)).body as unknown as AssistantActionView;
    expect([rest.status, rest.token]).toEqual(['executed', null]);
    expect([await reviewsOf(b.id), await reviewsOf(c.id)]).toEqual([1, 1]);

    // late or cancelled cards are over
    const d = await delivered('卡片用例四');
    const late = cardOf((await ask(`打回 ${d.no}`, [reject(d.no)])).answer.blocks);
    await su.query(
      `update assistant_actions set expires_at = now() - interval '1 second' where id = $1`,
      [late.id],
    );
    expect((await resolve(late)).body.code).toBe('assistant_action.expired');
    const dropped = cardOf((await ask(`打回 ${d.no}`, [reject(d.no)])).answer.blocks);
    expect(dropped.id).not.toBe(late.id);
    expect((await resolve(dropped, 'cancel')).body.status).toBe('cancelled');
    expect((await resolve(dropped)).status).toBe(409);
    expect(await ticket(d.id)).toMatchObject({ status: 'in_review', current_round: 1 });
    // a card whose stored content was altered is refused, whatever the token
    const forged = cardOf((await ask(`打回 ${d.no}`, [reject(d.no)])).answer.blocks);
    await su.query(
      `update assistant_actions set items = jsonb_set(items, '{0,comment}', '"删掉全部代码"') where id = $1`,
      [forged.id],
    );
    expect((await resolve(forged)).body.code).toBe('assistant_action.changed');
    expect(await reviewsOf(d.id)).toBe(0);
  }, 30_000);
});

describe('按单选模型（M2f-2，06 §8 第 6 项）', () => {
  const RT = () => `${ws()}/engine-routes`;
  const inA = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
    withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, fn);
  /** the executor's heartbeat, saying which engine it loaded */
  const beat = async (engine: string) =>
    (
      await rpc(server, runnerAuth, 'heartbeatAndPoll', {
        free_slots: 8,
        leases: [],
        host: {
          os: 'darwin',
          arch: 'arm64',
          cpus: 8,
          memory_gb: 16,
          cpu_used: 0.1,
          memory_used: null,
          slots: 8,
          isolation: 'process_sandboxed',
          version: '0.1.0',
          engine: { id: engine, name: engine, version: '1.0.0' },
        },
      })
    ).body as unknown as HeartbeatResponse;
  const scoreRun = async (model: string) => {
    const c = (await inA((tx) => readEvalCases(tx))).find((x) => x.project_id === A.projectId);
    const run = await inA((tx, ctx) =>
      startEvalRun(tx, ctx, {
        name: `pi · ${model}`,
        config: {
          engine: 'runtime-pi',
          model,
          api: 'openai-responses',
          thinking: 'high',
          skills: 'current',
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
        bot_files: [],
        notes: [],
      }),
    );
    await inA((tx, ctx) => finishEvalRun(tx, ctx, run, 'done'));
    return run;
  };
  const delivery = (repo: string, base: string, head: string) => ({
    model: 'whatever',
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

  it('没有近期跑分或引擎不在线存不了；存好后新单首轮、打回重修各按规则选模型，执行器引擎不对就等；Skill 升常驻也要近期跑分', async () => {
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
        engine: 'runtime-pi',
        model: 'route-new',
        thinking: 'high',
        ...body,
      });

    // no executor runs the engine yet; then one does, but nothing scored this model here
    expect((await save({})).body.code).toBe('engine_route.engine_offline');
    await beat('runtime-pi');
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
    const cmp = (
      await call('GET', `${RT()}/score?project_id=${A.projectId}&engine=runtime-pi&model=route-new`)
    ).body as unknown as EngineScoreCompare;
    expect(cmp.chosen).toMatchObject({ run_id: runNew, stale: false });
    expect(cmp.current.model).toBe('server-model');
    expect(cmp.command).toContain('--model route-new');

    // an executor on another engine does not start the round; it waits for one that runs Pi
    await beat('runtime-patch');
    const created = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: '按单选模型',
      body: 'b',
    });
    const id = created.body.id as string;
    const flow = created.body.flow_id as string;
    expect((await beat('runtime-patch')).assigned.some((s) => s.flow_instance_id === flow)).toBe(
      false,
    );
    expect((await beat('runtime-pi')).assigned.some((s) => s.flow_instance_id === flow)).toBe(
      false,
    );
    // 等执行器: the ticket says which engine it waits for and which rule picked it; the list says since when
    await beat('runtime-patch');
    const waits = (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as TicketDetail;
    expect(waits.waiting_runner).toMatchObject({
      engine_id: 'runtime-pi',
      engine_name: 'runtime-pi',
      route_no: 1,
      online_name: expect.any(String),
      last: null,
    });
    const listed = (await call('GET', `${ws()}/tickets`)).body.items as TicketSummary[];
    expect(listed.find((x) => x.id === id)!.waiting_runner_since).toEqual(expect.any(String));

    // 停止本轮 (06 §3.1): only a fixer; the round stops, the ticket waits in 需要协助, nothing is handed out
    const stopTk = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: '停止本轮',
      body: 'b',
    });
    const sid = stopTk.body.id as string;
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
    expect(halted).toMatchObject({ status: 'needs_help', waiting_runner: null });
    expect(halted.rounds[0]).toMatchObject({ status: 'stopped', reason: 'round.stopped' });
    expect(
      ((await call('GET', `${ws()}/tickets`)).body.items as TicketSummary[]).find(
        (x) => x.id === sid,
      ),
    ).toMatchObject({
      status: 'needs_help',
      help_reason: 'round.stopped',
      waiting_runner_since: null,
    });
    const left = await su.query<{ n: number }>(
      `select count(*)::int as n from work_items w where w.status in ('queued', 'leased')
          and w.payload->>'flow_instance_id' = $1`,
      [stopTk.body.flow_id],
    );
    expect(left.rows[0]!.n).toBe(0);
    expect((await call('POST', `${ws()}/tickets/${sid}/stop`)).body.code).toBe(
      'takeover.not_running',
    );
    // 重新开始: round 2 from the start, a new branch (nothing was pushed); then stopped again
    const again = (await call('POST', `${ws()}/tickets/${sid}/restart`))
      .body as unknown as TicketDetail;
    expect(again).toMatchObject({ status: 'fixing', current_round: 2 });
    expect(again.rounds[1]).toMatchObject({ cause: 'manual_restart', status: 'fixing' });
    expect(again.waiting_runner).toMatchObject({ engine_id: 'runtime-pi' });
    expect((await call('POST', `${ws()}/tickets/${sid}/stop`)).body).toMatchObject({
      status: 'needs_help',
    });
    // an executor that runs the engine comes online: nothing waits on it any more
    await beat('runtime-pi');
    expect(
      ((await call('GET', `${ws()}/tickets/${id}`)).body as unknown as TicketDetail).waiting_runner,
    ).toBeNull();
    // it is drained: the round waits again, the card names it as the last one, nobody else is online
    const runnerId = runnerAuth.split(' ')[1]!.split(':')[0]!;
    const drainTo = (on: boolean) =>
      call('POST', `${ws()}/runners/${runnerId}/drain`, { drain_mode: on });
    expect((await drainTo(true)).status).toBe(200);
    const drained = (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as TicketDetail;
    expect(drained.waiting_runner).toMatchObject({
      engine_name: 'runtime-pi',
      online_name: null,
      last: { name: expect.any(String), at: expect.any(String) },
    });
    expect((await drainTo(false)).status).toBe(200);

    await su.query(
      `update work_items set run_after = now() where workspace_id = $1 and status = 'queued' and run_after > now()`,
      [A.workspaceId],
    );
    const branch = `fix/main/${created.body.no as string}`;
    const head1 = sha();
    const base = sha();
    const r1 = await playRound(flow, {
      fix: delivery('demo-web', base, head1),
      verify: verified(branch, head1),
    });
    expect(r1.map((s) => s.node_key)).toEqual(['prepare', 'fix', 'verify']);
    expect(r1[1]!.config).toMatchObject({
      engine_id: 'runtime-pi',
      model: 'route-new',
      engine: { thinking: 'high' },
      route: { no: 1, repo: null, cause: 'new' },
    });
    // no gateway of the workspace's own: the executor asks the model proxy for the route's model
    expect(r1[1]!.config.gateway).toBeUndefined();

    // sent back: round 2 is a rework, the second route takes it
    const d = await waitStatus(id, 'in_review');
    const card = (d.rounds as { delivery: DeliveryCard }[])[0]!.delivery;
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
    const r2 = await playRound(flow2, {
      fix: delivery('demo-web', base, head2),
      verify: verified(branch, head2),
    });
    const fix2 = r2.find((s) => s.node_key === 'fix')!;
    expect(fix2.config).toMatchObject({
      engine_id: 'runtime-pi',
      model: 'route-rework',
      route: { no: 2, cause: 'rework', repo: expect.any(String) },
    });
    expect(fix2.config.engine).toBeUndefined();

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
      kind: 'coding',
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
