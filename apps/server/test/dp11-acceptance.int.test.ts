// DP11a 测试 2（06 §17.1 第 2 条、第 16 条第 2 项）：
// - 工单详情 rounds[].acceptance 带出 AcceptanceCheckView（含 checks.before/after/reversed、need_confirm）
// - 有验收检查没确认 → 审核通过 409 review.acceptance_unconfirmed
// - 确认时版本不对 → 409 acceptance.stale
// - 带正确版本确认后 → 工单详情 confirmed_by 非空，审核通过 200
import crypto from 'node:crypto';
import {
  RUNNER_PATHS,
  type AcceptanceHandover,
  type CodeSourceConnector,
  type HeartbeatResponse,
  type StepAssignment,
  type TicketDetail,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import * as aiStep from './ai-step.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { runnerKeys, viaGitProxy } from './runner-rpc.ts';

const sha = () => crypto.randomBytes(20).toString('hex');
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
  openMergeRequest: () => Promise.reject(new Error('not used')),
  getMergeRequest: () => Promise.reject(new Error('not used')),
  mergeMergeRequest: () => Promise.reject(new Error('not used')),
  closeMergeRequest: () => Promise.resolve(),
  deleteBranch: () => Promise.resolve(),
  isAncestor: () => Promise.resolve(false),
};

let t: TestDb;
let db: Db;
let su: pg.Client;
const rpc = viaGitProxy({ query: (q, v) => su.query(q, v) });
let A: Space;
let sys: SysLoop;
let server: ReturnType<typeof buildApp>;
let ownerAuth = '';
let runnerAuth = '';
const { settings } = testAccounts();
const sources = testSources(new Map([['connector-fake', fake]]));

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

async function finishStep(step: StepAssignment, output: Record<string, unknown> = {}) {
  const r = await rpc(server, runnerAuth, 'completeRoundStep', {
    work_item_id: step.work_item_id,
    lease_token: step.lease_token,
    fence: step.fence,
    outcome: 'done',
    output,
  });
  expect(r.status).toBe(200);
}

async function waitStatus(ticketId: string, status: string): Promise<TicketDetail> {
  for (let i = 0; i < 100; i++) {
    const d = (await call('GET', `${ws()}/tickets/${ticketId}`)).body as unknown as TicketDetail;
    if (d.status === status) return d;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error(`ticket ${ticketId} never reached ${status}`);
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'dp11-acc');
  ownerAuth = `Bearer ${signAccessToken(settings, A.userId)}`;
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
  });
  await server.ready();
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
  });

  // 挂仓库
  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake',
    name: 'Fake',
    config: {},
    credential: { token: 'tok-acc' },
  });
  expect(conn.status).toBe(201);
  const att = await call('POST', `${ws()}/repos/batch-attach`, {
    connector_id: conn.body.id,
    remote_ids: ['21'],
  });
  expect(att.status).toBe(201);
  const repoId = (att.body.items as { id: string }[])[0]!.id;
  await call('PATCH', `${ws()}/repos/${repoId}`, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });

  // 登记修单执行器
  const { token } = await withWorkspaceTx(
    db,
    { userId: A.userId, workspaceId: A.workspaceId },
    (tx, ctx) => issueEnrollToken(tx, ctx, { name: 'dp11-bot', roles: ['bot'] }),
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
}, 30_000);

afterAll(async () => {
  await sys?.stop();
  await server?.close();
  await db?.close();
  await su?.end();
  await t?.drop();
});

describe('DP11a 工单详情带验收检查与确认门禁（06 §17.1 第 2 条）', () => {
  it('未确认验收检查回 409，工单详情带 checks 与 need_confirm，确认版本错回 409，正确确认后审核通过 200', async () => {
    const created = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: '导出的 CSV 少了标题行',
      body: '导出结果第一行直接是数据，没有表头',
    });
    expect(created.status).toBe(201);
    const ticketId = created.body.id as string;
    const no = created.body.no as string;
    const flowId = created.body.flow_id as string;
    const head = sha();
    const ACCEPT = 'demo-web/src/export/header.test.ts';

    const fixDelivery = { root_cause: '漏写表头', summary: '补上表头', verification: '单测通过' };
    const fixChanges = [
      {
        repo: 'demo-web',
        base_sha: sha(),
        head_sha: head,
        files: ['M src/export/csv.ts'],
        added: 2,
        deleted: 0,
      },
    ];

    // prepare -> AI step (blind acceptance + code fix) -> verify
    const prep = await takeStep(flowId);
    expect(prep.node_key).toBe('prepare');
    await finishStep(prep, { branch: prep.config.branch });

    await aiStep.playTask(su, db, flowId, {
      acceptance: { tests: [ACCEPT], expected_failure: 'expected header row' },
      delivery: fixDelivery,
      changes: fixChanges,
      touched_tests: [],
    });

    const verify = await takeStep(flowId);
    expect(verify.node_key).toBe('verify');
    heads.set(`21:fix/main/${no}`, head);
    await finishStep(verify, {
      delivery: fixDelivery,
      changes: fixChanges,
      touched_tests: [],
      verdict: {
        acceptance_fails_before: true,
        acceptance_passes_after: true,
        acceptance_fails_reversed: true,
      },
      acceptance_id: (verify.config.acceptance as AcceptanceHandover).id,
      results: {
        'base-accept-demo-web': 1,
        'head-accept-demo-web': 0,
        'reverse-accept-demo-web': 1,
      },
      pushed: [{ repo: 'demo-web', branch: `fix/main/${no}`, head_sha: head }],
    });

    const d = await waitStatus(ticketId, 'in_review');
    const r1 = d.rounds[0]!;
    expect(r1.acceptance).toMatchObject({
      author_kind: 'blind_session',
      expected: 'expected header row',
      tests: [ACCEPT],
      // 实际跑的结果：改前退出码 1 → failed，改后 0 → passed，撤掉改动再跑 1 → failed
      checks: { before: 'failed', after: 'passed', reversed: 'failed' },
      confirmed_by: null,
      confirmed_at: null,
      need_confirm: true,
      version: 1,
    });

    // 没确认验收检查直接审核通过 → 409 review.acceptance_unconfirmed
    const reviewBody = {
      round_no: 1,
      delivery_digest: r1.delivery!.delivery_digest,
      review_rev: r1.review_rev,
      decision: 'approve',
    };
    const blocked = await call('POST', `${ws()}/tickets/${ticketId}/review`, reviewBody);
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('review.acceptance_unconfirmed');

    // 版本不对确认 → 409 acceptance.stale
    const stale = await call('POST', `${ws()}/ai/acceptance-checks/${r1.acceptance!.id}/confirm`, {
      version: r1.acceptance!.version + 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('acceptance.stale');

    // 正确版本确认 → 200
    const confirmed = await call(
      'POST',
      `${ws()}/ai/acceptance-checks/${r1.acceptance!.id}/confirm`,
      { version: r1.acceptance!.version },
    );
    expect(confirmed.status).toBe(200);

    // 工单详情里已带出确认人
    const afterConfirm = (await call('GET', `${ws()}/tickets/${ticketId}`))
      .body as unknown as TicketDetail;
    expect(afterConfirm.rounds[0]!.acceptance?.confirmed_by).toBeTruthy();
    expect(afterConfirm.rounds[0]!.acceptance?.confirmed_at).toBeTruthy();

    // 审核通过 → 200
    const ok = await call('POST', `${ws()}/tickets/${ticketId}/review`, reviewBody);
    expect(ok.status).toBe(200);
    expect((ok.body as unknown as TicketDetail).status).toBe('approved');
  }, 30_000);
});
