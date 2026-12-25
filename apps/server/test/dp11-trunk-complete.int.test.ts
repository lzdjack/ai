// DP11a 测试 3 + 4（06 §17.1 第 4、6 条，第 16 条第 3～4 项）：
// 3. 单主干无正式段流程合入主分支后 releaseFacts.delivered=true，不自动结单，completeTicket 不带 confirm_unfinished 也成功；
//    有正式段的流程合入主分支后仍要 confirm_unfinished。
// 4. 没有在线发布执行器时合入节点 wait_reason=no_release_runner；发布执行器上线后节点自动继续、不用人再点。
import crypto from 'node:crypto';
import {
  RUNNER_PATHS,
  type AiTaskResult,
  type CodeSourceConnector,
  type DeliveryView,
  type HeartbeatResponse,
  type MergeRequestInfo,
  type ReleaseList,
  type ReleaseProviderConnector,
  type StepAssignment,
  type StepSecrets,
  type TicketDetail,
  type WorkflowGraph,
} from '@cloudcraft/core-protocol';
import { openFromServer } from '@cloudcraft/core-protocol/envelope';
import pg from 'pg';
import { Type } from 'typebox';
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
import { newTicket } from './new-ticket.ts';

const sha = () => crypto.randomBytes(20).toString('hex');
const heads = new Map<string, string>();
const mrs = new Map<
  string,
  MergeRequestInfo & { source: string; target: string; remote: string }
>();

const code: CodeSourceConnector = {
  manifest: {
    id: 'connector-code',
    name: 'Code',
    category: 'code_source',
    configSchema: {} as never,
    authSchema: {} as never,
    personalAuthSchema: {} as never,
  },
  verify: async (_c, cred) => ({
    ok: String(cred.token).startsWith('tok-'),
    latency_ms: 1,
    identity: `@${String(cred.token)}`,
    scopes: [],
    has_merge_perm: true,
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
  openMergeRequest: async (_c, _k, remote, mr) => {
    const open = [...mrs.values()].find(
      (m) =>
        m.state === 'open' &&
        m.remote === remote &&
        m.source === mr.source &&
        m.target === mr.target,
    );
    if (open) return { ...open, head_sha: heads.get(`${remote}:${mr.source}`) ?? null };
    const iid = String(mrs.size + 1);
    const info = {
      iid,
      web_url: `http://git.test/demo/demo-web/-/merge_requests/${iid}`,
      state: 'open' as const,
      head_sha: heads.get(`${remote}:${mr.source}`) ?? null,
      merge_sha: null,
      source: mr.source,
      target: mr.target,
      remote,
    };
    mrs.set(iid, info);
    return info;
  },
  getMergeRequest: async (_c, _k, _r, iid) => mrs.get(iid)!,
  mergeMergeRequest: () => Promise.reject(new Error('merges run in release executor')),
  closeMergeRequest: async (_c, _k, _r, iid) => {
    const m = mrs.get(iid);
    if (m) m.state = 'closed';
  },
  deleteBranch: async () => {},
  isAncestor: async () => false,
};

const release: ReleaseProviderConnector = {
  manifest: {
    id: 'connector-release',
    name: 'Release',
    category: 'release',
    configSchema: {} as never,
    authSchema: {} as never,
    personalAuthSchema: {} as never,
    targetSchema: Type.Object({ app_id: Type.String({ minLength: 1 }) }),
  },
  verify: async () => ({
    ok: true,
    latency_ms: 1,
    identity: null,
    scopes: [],
    has_merge_perm: null,
    visible_repo_count: null,
  }),
  verifyPersonal: async () => ({
    ok: true,
    latency_ms: 1,
    identity: 'lin.x',
    scopes: [],
    has_merge_perm: null,
    visible_repo_count: null,
  }),
  publish: () => Promise.reject(new Error('runs in executor')),
  release: () => Promise.reject(new Error('runs in executor')),
  current: async () => null,
};

let t: TestDb;
let db: Db;
let su: pg.Client;
const rpc = viaGitProxy({ query: (q, v) => su.query(q, v) });
let A: Space;
let sys: SysLoop;
let server: ReturnType<typeof buildApp>;
let ownerAuth = '';
let botAuth = '';
let relAuth = '';
let relKey = '';
const { settings } = testAccounts();
const sources = testSources(
  new Map<string, CodeSourceConnector | ReleaseProviderConnector>([
    ['connector-code', code],
    ['connector-release', release],
  ]) as never,
);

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

async function enroll(roles: string[]) {
  const { token } = await withWorkspaceTx(
    db,
    { userId: A.userId, workspaceId: A.workspaceId },
    (tx, ctx) => issueEnrollToken(tx, ctx, { name: roles.join('+'), roles }),
  );
  const keys = runnerKeys(roles.includes('release') ? 'release_exec' : 'bot_exec');
  const reg = await call(
    'POST',
    RUNNER_PATHS.registerRunner,
    { enroll_token: token, ...keys.fields },
    '',
  );
  expect(reg.status).toBe(200);
  return { auth: `Runner ${reg.body.runner_id as string}:${keys.secret}`, key: keys.execKey };
}

async function take(auth: string, flowId: string): Promise<StepAssignment> {
  for (let i = 0; i < 80; i++) {
    const hb = (await rpc(server, auth, 'heartbeatAndPoll', { free_slots: 8, leases: [] }))
      .body as unknown as HeartbeatResponse;
    const mine = hb.assigned.find((s) => s.flow_instance_id === flowId);
    if (mine) return mine;
    await new Promise((res) => setTimeout(res, 40));
  }
  throw new Error(`no assignment for flow ${flowId}`);
}

const lease = (s: StepAssignment) => ({
  work_item_id: s.work_item_id,
  lease_token: s.lease_token,
  fence: s.fence,
});

async function completeStep(auth: string, s: StepAssignment, output: Record<string, unknown> = {}) {
  const r = await rpc(server, auth, 'completeRoundStep', { ...lease(s), outcome: 'done', output });
  expect(r.status).toBe(200);
}

async function until<T>(
  fn: () => Promise<T | false | null | undefined>,
  label: string,
): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const v = await fn();
    if (v) return v;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error(`timed out: ${label}`);
}

const deliveryOf = async (id: string) =>
  (await call('GET', `${ws()}/tickets/${id}/delivery`)).body as unknown as DeliveryView;

/** 任务结果卡的「接下来」：走到哪、要走哪几段 */
async function railOf(id: string) {
  const { rows } = await su.query<{ id: string }>(
    `select s.id from ai_sessions s join ai_tasks t on t.id = s.task_id
      where t.work_item_id = $1 and t.kind = 'code'`,
    [id],
  );
  const { result } = (await call('GET', `${ws()}/ai/sessions/${rows[0]!.id}/task`))
    .body as unknown as { result: AiTaskResult };
  return { stage: result.stage, stages: result.stages };
}

/** 发布列表里这张单的行：[环境, 状态, 第几步, 做完几步, 分组] */
async function listed(id: string) {
  const { items } = (await call('GET', `${ws()}/releases`)).body as unknown as ReleaseList;
  return items
    .filter((x) => x.ticket_id === id)
    .map((x) => [x.stage, x.state, x.step, x.steps_done, x.group]);
}

/** held: the report is withdrawn while it is approved, so the delivery waits for a click (U9) */
async function approvedTicket(title: string, o: { held?: true } = {}) {
  const created = await newTicket(db, A, {
    title,
    body: 'x',
  });
  const id = created.id as string;
  const no = created.no as string;
  const flowId = created.flow_id as string;
  const branch = `fix/main/${no}`;
  const head = sha();
  const delivery = { root_cause: 'r', summary: 's', verification: 'v' };
  const changes = [
    { repo: 'demo-web', base_sha: sha(), head_sha: head, files: ['M a.ts'], added: 1, deleted: 0 },
  ];
  const prep = await take(botAuth, flowId);
  await completeStep(botAuth, prep, { branch: prep.config.branch });
  await aiStep.playTask(su, db, flowId, {
    delivery,
    changes,
    touched_tests: [],
  });
  const verify = await take(botAuth, flowId);
  heads.set(`31:${branch}`, head);
  await completeStep(botAuth, verify, {
    delivery,
    changes,
    touched_tests: [],
    verdict: { repro_fails_before: true, repro_passes_after: true },
    pushed: [{ repo: 'demo-web', branch, head_sha: head }],
  });
  const detail = await until(async () => {
    const d = (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as TicketDetail;
    return d.status === 'in_review' ? d : false;
  }, 'in_review');
  const recall = (on: boolean) =>
    su.query(
      `update tickets set source_recalled_at = case when $2 then now() end,
              source_recall_kind = case when $2 then 'closed' end where id = $1`,
      [id, on],
    );
  if (o.held) await recall(true);
  const rev = await call('POST', `${ws()}/tickets/${id}/review`, {
    decision: 'approve',
    round_no: 1,
    delivery_digest: detail.rounds[0]!.delivery!.delivery_digest,
    review_rev: detail.rounds[0]!.review_rev,
  });
  expect(rev.status).toBe(200);
  if (o.held) await recall(false);
  return { id, head };
}

async function finishMergeOnReleaseRunner(flowId: string) {
  const s = await take(relAuth, flowId);
  expect(s.config.action).toBe('merge');
  const env = await rpc(server, relAuth, 'fetchStepSecrets', lease(s));
  const secrets = openFromServer(relKey, env.body as never) as unknown as StepSecrets;
  expect(secrets.personal.token).toBe('tok-owner');
  const mergeSha = sha();
  const mr = mrs.get(String(s.config.mr_iid))!;
  Object.assign(mr, { state: 'merged', merge_sha: mergeSha, head_sha: null });
  heads.set(`${mr.remote}:${mr.target}`, mergeSha);
  await completeStep(relAuth, s, { merge_sha: mergeSha });
  return mergeSha;
}

async function publishWorkflow(transform: (graph: WorkflowGraph) => WorkflowGraph) {
  const wfUrl = `${ws()}/projects/${A.projectId}/workflow`;
  const w = (await call('GET', wfUrl)).body as { rev: number; graph: WorkflowGraph };
  const next = transform(structuredClone(w.graph));
  const saved = await call('PUT', `${wfUrl}/draft`, { graph: next, rev: w.rev });
  expect(saved.status).toBe(200);
  expect(saved.body.draft_issues).toEqual([]);
  const pub = await call('POST', `${wfUrl}/publish`, { rev: saved.body.rev });
  expect(pub.status).toBe(200);
}

async function usePreset(preset: string) {
  const wfUrl = `${ws()}/projects/${A.projectId}/workflow`;
  const w = (await call('GET', wfUrl)).body as { rev: number };
  const d = await call('POST', `${wfUrl}/preset`, { preset_key: preset, rev: w.rev });
  expect(d.status).toBe(200);
  expect(d.body.draft_issues).toEqual([]);
  const pub = await call('POST', `${wfUrl}/publish`, { rev: d.body.rev });
  expect(pub.status).toBe(200);
}

let relConn = '';
let repoId = '';

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'dp11-trunk');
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

  // 连接器 + 仓库 + 环境 + 个人凭据；发布配置先不填，只合回主分支的流程用不到
  const codeConn = (
    await call('POST', `${ws()}/connectors`, {
      plugin_id: 'connector-code',
      name: 'Code',
      config: { base_url: 'http://git.test' },
      credential: { token: 'tok-bot' },
    })
  ).body.id as string;
  relConn = (
    await call('POST', `${ws()}/connectors`, {
      plugin_id: 'connector-release',
      name: 'Release',
      config: {},
      credential: {},
    })
  ).body.id as string;
  const att = await call('POST', `${ws()}/repos/batch-attach`, {
    connector_id: codeConn,
    remote_ids: ['31'],
  });
  expect(att.status).toBe(201);
  repoId = (att.body.items as { id: string }[])[0]!.id;
  await call('PATCH', `${ws()}/repos/${repoId}`, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });
  await call('POST', `${ws()}/projects/${A.projectId}/environments`, {
    env_code: 'prod',
    name: '正式环境',
    env_tier: 'production',
    entry_url: 'http://prod.test',
  });
  expect(
    (await call('PUT', `${ws()}/me/accounts/${codeConn}`, { credential: { token: 'tok-owner' } }))
      .status,
  ).toBe(200);
  expect(
    (
      await call('PUT', `${ws()}/me/accounts/${relConn}`, {
        credential: { username: 'lin.x', password: 'right' },
      })
    ).status,
  ).toBe(200);

  // 注意：一开始只登记修单执行器，不登记发布执行器，用于验证 wait_reason=no_release_runner
  ({ auth: botAuth } = await enroll(['bot']));
}, 30_000);

afterAll(async () => {
  await sys?.stop();
  await server?.close();
  await db?.close();
  await su?.end();
  await t?.drop();
});

describe('DP11a 单主干交付完成与等待发布执行器提示（06 §17.1 第 4、6 条）', () => {
  it('无发布执行器时 wait_reason=no_release_runner，上线后自动继续；只合回主分支、没填发布配置也能合入，合入后 delivered=true 且不自动结单', async () => {
    // 「只合回主分支」模板，项目里没有任何发布配置
    await usePreset('main_only');
    const settingsOf = await call('GET', `${ws()}/projects/${A.projectId}/release-config`);
    expect(settingsOf.body).toMatchObject({
      stages: { test: false, production: false },
      items: [{ repo_id: repoId, config: null, release_missing: false }],
    });
    // 「我能做什么」：没填发布配置的仓库能合回主分支，发布两项没有
    const mine = await call('GET', `${ws()}/me/capabilities`);
    expect(mine.body.items).toMatchObject([
      {
        can: {
          merge_test: 'none',
          merge_main: 'own',
          release_test: 'none',
          release_production: 'none',
        },
      },
    ]);

    const { id, head } = await approvedTicket('单主干文案修正', { held: true });
    // 还没开始交付：阶段按这一轮的流程版本给，项目登记了测试环境也不算有测试段（06 §17.1 第 5 条）
    const before = await deliveryOf(id);
    expect(before.flow).toBeNull();
    expect(before.stages).toEqual({ test: false, production: false });
    const trunk = { test: false, production: false };
    expect(await railOf(id)).toEqual({ stage: 'merge', stages: trunk });
    // 流程里没有发测试，也就没有复测；测试环境没设也不拦合回主分支
    expect(before).toMatchObject({ setup_gaps: [], can: { start_test: true } });
    expect((await call('GET', `${ws()}/tickets/${id}/rounds/1`)).body.retest_planned).toBe(false);
    // 发布列表从审核通过到合入一直有且只有一行，按合入的四步算进度
    expect(await listed(id)).toEqual([['production', 'before', null, 0, 'waiting']]);
    const started = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(started.status).toBe(200);
    const flowId = started.body.flow_id as string;
    expect((await deliveryOf(id)).stages).toEqual({ test: false, production: false });

    // Bot 执行器做 trial_merge
    const trial = await take(botAuth, flowId);
    expect(trial.node_key).toBe('main_mr_trial');
    expect(await listed(id)).toEqual([['production', 'releasing', 0, 0, 'running']]);
    await completeStep(botAuth, trial, { conflict: false, head_sha: head });

    // 等 cc-sys 开 MR，走到 main_mr_review
    const atReview = await until(async () => {
      const v = await deliveryOf(id);
      const n = v.nodes.find((x) => x.key === 'main_mr_review');
      return n?.status === 'waiting_human' ? v : false;
    }, 'main_mr_review waiting_human');
    expect(atReview.nodes.find((x) => x.key === 'main_mr_review')?.wait_reason).toBe('review');
    expect(await listed(id)).toEqual([['production', 'merge_review', 2, 2, 'waiting']]);

    // 合入主分支前：delivered=false，不带 confirm_unfinished 结单被 409 拦住
    const beforeMerge = (await call('GET', `${ws()}/tickets/${id}`))
      .body as unknown as TicketDetail;
    expect(beforeMerge.completion).toMatchObject({
      prod_live: false,
      delivered: false,
      stages: { test: false, production: false },
    });
    const earlyComplete = await call('POST', `${ws()}/tickets/${id}/complete`, {});
    expect(earlyComplete.status).toBe(409);
    expect(earlyComplete.body.code).toBe('ticket.complete_unfinished');

    // 审核通过 MR → 进入 main_mr_merge（此时还没有在线的发布执行器！）
    const mrOk = await call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, {
      decision: 'approve',
      expected_head_sha: head,
    });
    expect(mrOk.status).toBe(200);

    const waitingRunner = await until(async () => {
      const v = await deliveryOf(id);
      const n = v.nodes.find((x) => x.key === 'main_mr_merge');
      return n?.status === 'running' ? v : false;
    }, 'main_mr_merge running without release runner');
    expect(waitingRunner.nodes.find((x) => x.key === 'main_mr_merge')?.wait_reason).toBe(
      'no_release_runner',
    );
    expect(await listed(id)).toEqual([['production', 'releasing', 3, 3, 'running']]);

    // 发布执行器上线，自动领走并完成 main_mr_merge（不需要人再点任何按钮）
    ({ auth: relAuth, key: relKey } = await enroll(['release']));
    await finishMergeOnReleaseRunner(flowId);

    await until(async () => {
      const v = await deliveryOf(id);
      return v.flow?.status === 'done' ? v : false;
    }, 'trunk delivery done');
    const afterDelivery = await deliveryOf(id);
    expect(afterDelivery.nodes.find((x) => x.key === 'main_mr_merge')?.wait_reason).toBeNull();

    expect(await listed(id)).toEqual([['production', 'effective', null, 4, 'done']]);

    // 不自动结单（仍为 approved），但 delivered=true
    const afterMerge = (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as TicketDetail;
    expect(afterMerge.status).toBe('approved');
    expect(afterMerge.completion).toMatchObject({
      prod_live: false,
      delivered: true,
      releasing: false,
      can: true,
    });

    expect(await railOf(id)).toEqual({ stage: 'fixed', stages: trunk });

    // 不带 confirm_unfinished 直接点修复完成 → 200 结单
    const done = await call('POST', `${ws()}/tickets/${id}/complete`, {});
    expect(done.status).toBe(200);
    expect((done.body as unknown as TicketDetail).status).toBe('done');
  }, 40_000);

  it('这一轮按条件跳过正式发布：和只合回主分支一样，不要求发布配置', async () => {
    await usePreset('single_trunk');
    await publishWorkflow((graph) => ({
      ...graph,
      nodes: graph.nodes.map((n) =>
        n.key === 'prod_release'
          ? {
              ...n,
              run_when: {
                match: 'all' as const,
                rules: [
                  { field: 'ticket.source_type' as const, op: 'neq' as const, value: 'manual' },
                ],
              },
            }
          : n,
      ),
    }));
    const { id, head } = await approvedTicket('手动建的单不发正式');
    expect((await deliveryOf(id)).stages).toEqual({ test: false, production: false });
    const started = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(started.status).toBe(200);
    const flowId = started.body.flow_id as string;
    await completeStep(botAuth, await take(botAuth, flowId), { conflict: false, head_sha: head });
    await until(
      async () =>
        (await deliveryOf(id)).nodes.find((n) => n.key === 'main_mr_review')?.status ===
        'waiting_human',
      'main_mr_review',
    );
    const ok = await call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, {
      decision: 'approve',
      expected_head_sha: head,
    });
    expect(ok.status).toBe(200);
    await finishMergeOnReleaseRunner(flowId);
    // merged is the end: the release steps are passed over, and the ticket can be closed
    await until(async () => (await deliveryOf(id)).flow?.status === 'done', 'delivery done');
    const v = await deliveryOf(id);
    expect(v.nodes.find((n) => n.key === 'prod_request')?.status).toBe('skipped');
    expect((await call('POST', `${ws()}/tickets/${id}/complete`, {})).status).toBe(200);
  }, 40_000);

  it('有正式发布段的流程合入主分支后 delivered 仍为 false，不带 confirm_unfinished 仍回 409', async () => {
    await usePreset('single_trunk');
    const { id, head } = await approvedTicket('带正式段的改动');
    // 要发正式：没填发布配置时拦住，写明缺哪个仓库
    const settingsOf = await call('GET', `${ws()}/projects/${A.projectId}/release-config`);
    expect(settingsOf.body).toMatchObject({
      stages: { test: false, production: true },
      items: [{ repo_id: repoId, config: null, release_missing: true }],
    });
    const refused = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: 'delivery.no_release_config',
      data: { repo: 'demo/demo-web' },
    });
    const cfg = await call('PUT', `${ws()}/projects/${A.projectId}/release-config`, {
      repo_id: repoId,
      provider_connector_id: relConn,
      target_ref: { app_id: 'demo-web-prod', env_map: { prod: 'PRO' } },
      test_branch: 'dev',
    });
    expect(cfg.status).toBe(200);
    expect((await deliveryOf(id)).stages).toEqual({ test: false, production: true });
    expect(await listed(id)).toEqual([['production', 'before', null, 0, 'waiting']]);
    const started = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(started.status).toBe(200);
    const flowId = started.body.flow_id as string;

    const trial = await take(botAuth, flowId);
    // 没有测试段：正式这一行从开始合入就在，不等发布任务
    expect(await listed(id)).toEqual([['production', 'releasing', 0, 0, 'running']]);
    await completeStep(botAuth, trial, { conflict: false, head_sha: head });
    await until(async () => {
      const v = await deliveryOf(id);
      return v.nodes.find((x) => x.key === 'main_mr_review')?.status === 'waiting_human';
    }, 'main_mr_review');

    const mr2 = await call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, {
      decision: 'approve',
      expected_head_sha: head,
    });
    expect(mr2).toMatchObject({ status: 200 });
    await finishMergeOnReleaseRunner(flowId);

    // 停在 prod_request（还没发正式）
    await until(async () => {
      const v = await deliveryOf(id);
      return v.nodes.find((x) => x.key === 'prod_request')?.status === 'waiting_human';
    }, 'prod_request waiting_human');
    expect((await listed(id)).map((x) => x.slice(0, 2))).toEqual([['production', 'release_ready']]);
    expect(await railOf(id)).toEqual({
      stage: 'release',
      stages: { test: false, production: true },
    });

    const d = (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as TicketDetail;
    expect(d.completion).toMatchObject({ prod_live: false, delivered: false });

    const blocked = await call('POST', `${ws()}/tickets/${id}/complete`, {});
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({
      code: 'ticket.complete_unfinished',
      data: { prod_live: false, delivered: false },
    });

    const forced = await call('POST', `${ws()}/tickets/${id}/complete`, {
      confirm_unfinished: true,
    });
    expect(forced.status).toBe(200);
    expect((forced.body as unknown as TicketDetail).status).toBe('done');
  }, 40_000);
});
