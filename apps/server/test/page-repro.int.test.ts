// A round's task shows its fix on a page (docs/06 §16.21): which tickets it is asked for, what is
// taken from it and what is sent back, what the replay is told, and what the reviewer reads.
// No model, no browser: the executor's results are played.
import crypto from 'node:crypto';
import os from 'node:os';
import {
  RUNNER_PATHS,
  type CodeSourceConnector,
  type DeliveryCard,
  type HeartbeatResponse,
  type PageUnproven,
  type RoundRecord,
  type StepAssignment,
  type TaskDelivery,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { taskTools } from '../src/ai/task-tools.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import type { Plan } from '../src/orchestrator/advance.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { localVault } from '../src/service/vault.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import * as aiStep from './ai-step.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { newTicket } from './new-ticket.ts';
import { runnerKeys, viaGitProxy } from './runner-rpc.ts';

const heads = new Map<string, string>();
const NAMES: Record<string, string> = { '21': 'demo-web', '22': 'demo-lib' };
const not = () => Promise.reject(new Error('not used here'));
/** demo-web is a page built with vite, demo-lib a library */
const fake: CodeSourceConnector = {
  manifest: {
    id: 'connector-fake-page',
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
    visible_repo_count: 2,
  }),
  listRepos: async () => ({ items: [], has_more: false }),
  getRepo: async (_c, _k, id) => ({
    remote_id: id,
    path: `demo/${NAMES[id]}`,
    name: NAMES[id]!,
    description: null,
    default_branch: 'main',
    clone_url: `http://git.test/demo/${NAMES[id]}.git`,
    web_url: null,
  }),
  readFile: async (_c, _k, id, p) =>
    ({
      'package.json': JSON.stringify(
        id === '21'
          ? {
              scripts: { build: 'vite build' },
              dependencies: { react: '19' },
              devDependencies: { vite: '8', vitest: '5' },
            }
          : {
              scripts: { build: 'tsc -b', test: 'vitest run' },
              devDependencies: { vitest: '5', typescript: '6' },
            },
      ),
      'pnpm-lock.yaml': 'x',
      ...(id === '21' ? { 'index.html': '<div id="root"></div>' } : {}),
    })[p] ?? null,
  listBranches: async () => [],
  branchHead: async (_c, _k, id, branch) => heads.get(`${id}:${branch}`) ?? null,
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer x' }),
  openMergeRequest: not,
  getMergeRequest: not,
  mergeMergeRequest: not,
  closeMergeRequest: () => Promise.resolve(),
  deleteBranch: () => Promise.resolve(),
  isAncestor: () => Promise.resolve(false),
};

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let sys: SysLoop;
let server: ReturnType<typeof buildApp>;
let runnerAuth = '';
const rpc = viaGitProxy({ query: (q, v) => su.query(q, v) });
const { settings } = testAccounts();
const sources = testSources(new Map([['connector-fake-page', fake]]));
const ws = () => `/v1/workspaces/${A.workspaceId}`;
const sha = () => crypto.randomBytes(20).toString('hex');
const ROLE = '普通员工';

async function call(method: string, url: string, payload?: unknown, auth?: string) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: { authorization: auth ?? `Bearer ${signAccessToken(settings, A.userId)}` },
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'page');
  server = buildApp({
    db,
    runner: { leaseSeconds: 60, pollMs: 100 },
    accounts: settings,
    sources,
    evidenceDir: os.tmpdir(),
  });
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
  });
  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake-page',
    name: 'GL',
    config: {},
    credential: { token: 'tok-page' },
  });
  const att = await call('POST', `${ws()}/repos/batch-attach`, {
    connector_id: conn.body.id,
    remote_ids: Object.keys(NAMES),
  });
  for (const r of att.body.items as { id: string }[])
    await call('PATCH', `${ws()}/repos/${r.id}`, {
      access_mode: 'read_write',
      project_id: A.projectId,
    });
  const env = await call('POST', `${ws()}/projects/${A.projectId}/environments`, {
    env_code: 'test',
    name: 'Test',
    env_tier: 'test_gate',
    entry_url: 'http://env.test/',
  });
  const account = await call(
    'POST',
    `${ws()}/projects/${A.projectId}/environments/${env.body.id as string}/accounts`,
    {
      role_name: ROLE,
      credential_type: 'password',
      account_name: 'emp_test01',
      secret: 'page-pass-1',
      data_permission: 'read_only',
    },
  );
  expect(account.status).toBe(201);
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
  runnerAuth = `Runner ${reg.body.runner_id as string}:${keys.secret}`;
}, 60_000);
afterAll(async () => {
  await sys?.stop();
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

/** the flow's next step for the executor; steps of other flows stay with it */
async function takeStep(flowId: string): Promise<StepAssignment> {
  for (let i = 0; i < 100; i++) {
    const hb = (await rpc(server, runnerAuth, 'heartbeatAndPoll', { free_slots: 8, leases: [] }))
      .body as unknown as HeartbeatResponse;
    const mine = hb.assigned.find((s) => s.flow_instance_id === flowId);
    if (mine) return mine;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('no step for this flow');
}
async function finish(s: StepAssignment, result: Record<string, unknown>) {
  const r = await rpc(server, runnerAuth, 'completeRoundStep', {
    work_item_id: s.work_item_id,
    lease_token: s.lease_token,
    fence: s.fence,
    outcome: 'done',
    output: {},
    ...result,
  });
  expect(r.status).toBe(200);
}

type Flow = { id: string; ticket: string; branch: string };
/** A ticket whose task just opened, its plan changed by `edit` before the round starts. */
async function open(edit?: (plan: Plan) => void): Promise<Flow> {
  const tk = await newTicket(db, A, { title: '列表排序反了' });
  const flow = tk.flow_id;
  if (edit) {
    const { plan } = (
      await su.query<{ plan: Plan }>('select plan from flow_instances where id = $1', [flow])
    ).rows[0]!;
    edit(plan);
    await su.query('update flow_instances set plan = $2 where id = $1', [
      flow,
      JSON.stringify(plan),
    ]);
  }
  const prepare = await takeStep(flow);
  const branch = prepare.config.branch as string;
  await finish(prepare, { output: { branch } });
  await aiStep.playBlindTask(su, db, flow);
  await aiStep.nodeTask(su, flow);
  return { id: flow, ticket: tk.id, branch };
}
const fixOf = (p: Plan) => p.nodes.find((n) => n.key === 'fix')!.config!;
const material = async (f: Flow) => (await aiStep.nodeMaterial(su, f.id)).browser_repro;

async function push(f: Flow, repo: string) {
  const task = await aiStep.nodeTask(su, f.id);
  const { plan } = (
    await su.query<{ plan: Plan }>('select plan from flow_instances where id = $1', [f.id])
  ).rows[0]!;
  const head = sha();
  await aiStep.pushed(su, task, plan.repos!.find((r) => r.name === repo)!.id, head);
  heads.set(`${Object.keys(NAMES).find((k) => NAMES[k] === repo)}:${f.branch}`, head);
  return head;
}

/** request_check as the task's session calls it; what the AI reads back */
async function handIn(f: Flow, args: Record<string, unknown>): Promise<string> {
  const task = await aiStep.nodeTask(su, f.id);
  const tool = taskTools({
    db,
    vault: localVault(db, sources, undefined),
    plugins: undefined,
    evidenceDir: os.tmpdir(),
  }).find((x) => x.name === 'request_check')!;
  const given = {
    root_cause: 'compared strings',
    summary: 'compare times',
    verification: 'vitest',
    repro_tests: ['demo-web/src/sort.test.ts'],
    claims: [{ text: 'it was strings', cites: ['before', 'after'] }],
    ...args,
  };
  // what the schema turns away never reaches the tool: the AI would read the schema's own words
  expect([...Value.Errors(tool.parameters as TSchema, given)]).toEqual([]);
  const r = await tool.run(given, {
    sessionId: task.session_id,
    userId: task.owner_user_id,
    workspaceId: task.workspace_id,
    idempotencyKey: crypto.randomUUID(),
    outlet: { durableSessionId: crypto.randomUUID(), token: 1, callKey: '1' },
    signal: new AbortController().signal,
  });
  return (r as { text: string }).text;
}
/** still open: the AI can hand it in again */
const isOpen = async (f: Flow) =>
  (
    await su.query<{ status: string }>(
      `select t.status from ai_tasks t join node_runs n on n.id = t.node_run_id
        where n.flow_instance_id = $1 and t.kind = 'code'`,
      [f.id],
    )
  ).rows[0]!.status === 'active';

const STEPS = [
  { goto: '/#/list' },
  { screenshot: 'list' },
  { expect_text: 'newest', in: { css: 'tbody tr', nth: 0 } },
];
const REPRO = { repo: 'demo-web', steps: STEPS };

/** The replay's result for what was pushed, as the executor reports it. */
const checked = (
  s: StepAssignment,
  head: string,
  extra: { verdict?: object; browser?: object; failed_checks?: unknown[] } = {},
) => {
  const d = s.config.task_delivery as TaskDelivery;
  return {
    delivery: d,
    changes: [
      {
        repo: 'demo-web',
        base_sha: sha(),
        head_sha: head,
        files: ['M src/sort.ts'],
        added: 1,
        deleted: 1,
      },
    ],
    touched_tests: [],
    pushed: [{ repo: 'demo-web', branch: s.config.branch ?? '', head_sha: head }],
    results: { 'base-repro-demo-web': 1, 'head-repro-demo-web': 0 },
    digests: {},
    ...extra,
    verdict: { repro_fails_before: true, repro_passes_after: true, ...extra.verdict },
  };
};
/** the ticket once its round is in review, and the round's record */
async function delivered(f: Flow) {
  for (let i = 0; i < 100; i++) {
    const d = await call('GET', `${ws()}/tickets/${f.ticket}`);
    if (d.body.status === 'in_review') {
      const [round] = d.body.rounds as { delivery: DeliveryCard }[];
      const record = (await call('GET', `${ws()}/tickets/${f.ticket}/rounds/1`))
        .body as unknown as RoundRecord;
      return { repro: round!.delivery.repro, card: round!.delivery, record };
    }
    if (d.body.status === 'needs_help') throw new Error(JSON.stringify(d.body.rounds));
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('never in review');
}

describe('修单交页面复现（06 §16.21，AC12b）', () => {
  it('条件都满足才给材料，仓库只列能换产物的；少一条就不给', async () => {
    expect(await material(await open())).toEqual({ repos: ['demo-web'], needs_account: false });
    const web = (p: Plan) => p.repos!.find((r) => r.name === 'demo-web')!;
    const without: [string, (p: Plan) => void][] = [
      ['这一步不改代码', (p) => (fixOf(p).read_only = true)],
      ['这一步不要求复现', (p) => (fixOf(p).require_repro = false)],
      ['工作空间关了页面复现', (p) => (fixOf(p).browser_repro = false)],
      ['没有检查步骤会回放页面', (p) => (fixOf(p).browser_replay = false)],
      ['没有环境地址', (p) => delete fixOf(p).browser],
      ['仓库不能换产物', (p) => (web(p).verify_strategy = 'test_suite')],
      ['没配产物目录', (p) => delete web(p).dist_dir],
      ['没配资源地址', (p) => (web(p).asset_url_patterns = [])],
      [
        '生产环境没有只能查看的账号',
        (p) => {
          (fixOf(p).browser as { read_only: boolean }).read_only = true;
          delete fixOf(p).env_accounts;
        },
      ],
    ];
    for (const [why, edit] of without)
      expect(await material(await open(edit)), why).toBeUndefined();
  }, 60_000);

  it('没给、给了两样、写得不对都退回并逐条说清，任务仍开着；改好就收，步骤和「没跑成」的原因审核人读得到', async () => {
    const f = await open((p) => {
      (fixOf(p).browser as { read_only: boolean }).read_only = true;
    });
    expect(await material(f)).toEqual({ repos: ['demo-web'], needs_account: true });
    const head = await push(f, 'demo-web');

    const back = async (args: Record<string, unknown>, code: string, ...says: string[]) => {
      const text = await handIn(f, args);
      expect(text).toContain(`Not done: ${code}.`);
      for (const s of says) expect(text).toContain(s);
      expect(await isOpen(f)).toBe(true);
    };
    await back({}, 'task.page_repro_needed', 'demo-web');
    await back({ no_browser_repro: '  ' }, 'task.page_repro_needed');
    await back({ browser_repro: REPRO, no_browser_repro: 'x' }, 'task.page_repro_bad', 'not both');
    await back({ browser_repro: REPRO }, 'task.page_repro_bad', `needs one of ${ROLE}`);
    await back(
      { browser_repro: { ...REPRO, account: '老板' } },
      'task.page_repro_bad',
      'no account "老板"',
    );
    await back(
      { browser_repro: { repo: 'demo-lib', account: ROLE, steps: STEPS } },
      'task.page_repro_bad',
      '"demo-lib" cannot be checked on a page',
    );
    await back(
      {
        browser_repro: {
          repo: 'demo-web',
          account: ROLE,
          steps: [
            { screenshot: 'list' },
            { click: { text: 'Sort', css: 'th' } },
            { click: { xpath: '//th' } },
          ],
        },
      },
      'task.page_repro_bad',
      '- step 2: a locator needs exactly one',
      '- step 3: click ',
      '- step 1: the first step must be goto',
      '- steps: at least one expect_text',
    );
    // a form of its own (seen from a real model): each step is told what it lacks, and the forms once
    await back(
      {
        browser_repro: {
          repo: 'demo-web',
          account: ROLE,
          steps: [
            { op: 'goto', path: '/#/list' },
            { op: 'expect_text', text: 'newest', locator: 'css=tbody tr:first-child' },
          ],
        },
      },
      'task.page_repro_bad',
      '- step 1: needs one of goto, click, fill, select, expect_text, screenshot; it has op, path',
      '- step 2: needs one of',
      '- steps: each is exactly one of {"goto": "/#/list"}',
      '"in": {"css": "tbody tr", "nth": 0}',
    );

    // selector kinds a model filled with "" are dropped
    const steps = [STEPS[0], STEPS[1], { ...STEPS[2], in: { css: 'tbody tr', nth: 0, text: '' } }];
    expect(await handIn(f, { browser_repro: { repo: 'demo-web', account: ROLE, steps } })).toMatch(
      /^Handed to the checks: demo-web/,
    );
    expect(await isOpen(f)).toBe(false);
    const verify = await takeStep(f.id);
    expect(verify.config.task_delivery).toMatchObject({
      browser_repro: { ...REPRO, account: ROLE },
    });
    const side = { steps: [{ step: 0, op: 'goto', ok: true }], screenshots: [] };
    await finish(verify, {
      output: checked({ ...verify, config: { ...verify.config, branch: f.branch } }, head, {
        browser: {
          repo: 'demo-web',
          env_url: 'http://env.test/',
          unproven: 'before_broke' satisfies PageUnproven,
          base: side,
          head: side,
        },
      }),
    });
    const { repro, record } = await delivered(f);
    const no_page = { code: 'before_broke', note: null };
    expect(repro).toMatchObject({ browser: false, no_page });
    expect(record.no_page).toEqual(no_page);
    expect(record.browser?.steps.map((s) => s.plan)).toEqual(STEPS);
    expect(record.browser?.steps[0]).toMatchObject({ before: { ok: true }, after: { ok: true } });
  }, 60_000);

  it('写一句为什么不验就能交，审核人读到那句；浏览器没开过也读得出来；证明了的没有原因', async () => {
    const play = async (args: Record<string, unknown>, extra: Parameters<typeof checked>[2]) => {
      const f = await open();
      const head = await push(f, 'demo-web');
      expect(await handIn(f, args)).toMatch(/^Handed to the checks/);
      const s = await takeStep(f.id);
      await finish(s, {
        output: checked({ ...s, config: { ...s.config, branch: f.branch } }, head, extra),
      });
      return delivered(f);
    };
    const why = '错在接口返回的时间，页面上看不出来';
    const said = await play({ no_browser_repro: why }, {});
    expect(said.repro).toMatchObject({
      browser: false,
      no_page: { code: 'ai_skipped', note: why },
    });
    expect(said.record).toMatchObject({
      browser: null,
      no_page: { code: 'ai_skipped', note: why },
    });

    // the browser never opened: no sides in the output
    const shut = await play(
      { browser_repro: REPRO },
      {
        browser: { repo: 'demo-web', env_url: 'http://env.test/', unproven: 'no_browser' },
      },
    );
    expect(shut.repro.no_page).toEqual({ code: 'no_browser', note: null });
    expect(shut.record.browser?.steps.map((s) => [s.before, s.after])).toEqual(
      STEPS.map(() => [null, null]),
    );
    expect([shut.record.images, shut.record.videos]).toEqual([[], []]);

    const proved = await play(
      { browser_repro: REPRO },
      {
        verdict: {
          browser_fails_before: true,
          browser_passes_after: true,
          replacement_invariants: true,
        },
        browser: { repo: 'demo-web', env_url: 'http://env.test/', base: {}, head: {} },
      },
    );
    expect(proved.repro).toMatchObject({ browser: true, no_page: null });
    expect(proved.record.no_page).toBeNull();
  }, 60_000);

  it('不在页面上验的单、不用改代码的：带了也不退回，不进交付；没改到页面仓库的不用给', async () => {
    const NOTE = 'This ticket is not checked on a page';
    const deliveredWith = async (f: Flow) =>
      (await takeStep(f.id)).config.task_delivery as TaskDelivery;

    const off = await open((p) => (fixOf(p).browser_repro = false));
    await push(off, 'demo-web');
    expect(await handIn(off, { browser_repro: { repo: 'nowhere', steps: STEPS } })).toContain(NOTE);
    expect(await deliveredWith(off)).not.toHaveProperty('browser_repro');

    const same = await open();
    await push(same, 'demo-web');
    const no_code = { category: 'by_design', attempts: ['opened the list'] };
    expect(await handIn(same, { no_code, no_browser_repro: 'x' })).toContain(NOTE);
    expect(await deliveredWith(same)).not.toHaveProperty('no_browser_repro');

    const lib = await open();
    await push(lib, 'demo-lib');
    expect(await handIn(lib, { browser_repro: REPRO })).toContain(
      'you pushed no change to demo-web',
    );
    const text = await handIn(lib, {});
    expect(text).toMatch(/^Handed to the checks: demo-lib/);
    expect(text).not.toContain(NOTE);
  }, 60_000);

  it('自动退回用完时派出去的检查带 page_soft，没用完不带；带着没过的页面检查照样进待审核，发的是「修好了」', async () => {
    const f = await open();
    const { on_fail } = (
      await su.query<{ plan: Plan }>('select plan from flow_instances where id = $1', [f.id])
    ).rows[0]!.plan.nodes.find((n) => n.key === 'verify')!;
    const max = on_fail!.max_returns;
    expect(max).toBeGreaterThan(0);
    let head = '';
    const again = async () => {
      head = await push(f, 'demo-web');
      expect(await handIn(f, { browser_repro: REPRO })).toMatch(/^Handed/);
      return takeStep(f.id);
    };
    for (let i = 0; i < max; i++) {
      const s = await again();
      expect(s.config).not.toHaveProperty('page_soft');
      await finish(s, {
        outcome: 'failed',
        error: 'replay failed: browser_passes_after',
        output: { logs: { browser_passes_after: '3. expect_text · failed' } },
      });
    }
    const last = await again();
    expect(last.config.page_soft).toBe(true);
    expect((await aiStep.nodeMaterial(su, f.id)).check).toMatchObject({
      logs: { browser_passes_after: '3. expect_text · failed' },
    });
    await finish(last, {
      output: checked({ ...last, config: { ...last.config, branch: f.branch } }, head, {
        verdict: {
          browser_fails_before: true,
          browser_passes_after: false,
          replacement_invariants: true,
        },
        browser: { repo: 'demo-web', env_url: 'http://env.test/', base: {}, head: {} },
        failed_checks: [{ key: 'browser_passes_after', repo: 'demo-web', line: 'expect_text' }],
      }),
    });
    const { card, repro } = await delivered(f);
    expect(repro).toMatchObject({ browser: false, no_page: null });
    expect(card.failed_checks?.map((c) => c.key)).toEqual(['browser_passes_after']);
    const told = await su.query<{ event_type: string }>(
      'select distinct event_type from notifications where ref_id = $1',
      [f.ticket],
    );
    expect(told.rows.map((r) => r.event_type)).toEqual(['round_delivered']);

    // a template that never sends it back: the first check is the last
    const once = await open((p) => delete p.nodes.find((n) => n.key === 'verify')!.on_fail);
    await push(once, 'demo-web');
    await handIn(once, { browser_repro: REPRO });
    expect((await takeStep(once.id)).config.page_soft).toBe(true);
  }, 60_000);
});
