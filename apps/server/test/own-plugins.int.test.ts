// Plugins a workspace makes itself (docs/06 §12.1 L1, L2; M2b-7): a YAML file that runs on the workspace's
// executors, with stops for people; an MCP service — the approval system of sim/ — called by the host with
// nothing but the caller's own credential.
import {
  RUNNER_PATHS,
  type CheckYamlResult,
  type CustomPlugin,
  type HeartbeatResponse,
  type McpOffer,
  type ModuleRow,
  type PluginAppResource,
  type PluginViewContent,
  type PluginViewList,
  type StepAssignment,
  type WorkflowPluginStep,
} from '@cloudcraft/core-protocol';
import { asc, eq } from 'drizzle-orm';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMcpAppService, type McpAppService } from '../../../fixtures/mcp-app-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type ActorCtx, type Db, type Tx } from '../src/db/client.ts';
import {
  environments,
  flowInstances,
  nodeRuns,
  repoTargets,
  repos,
  roleBindings,
  roles,
  tickets,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { PLAN_SCHEMA_VERSION, type Plan } from '../src/orchestrator/advance.ts';
import { reapExpiredLeases } from '../src/orchestrator/effects.ts';
import { pgOrchestrator } from '../src/orchestrator/flow.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { deliveryStepInterrupted } from '../src/service/release-step-service.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { rpc, runnerKeys } from './runner-rpc.ts';

const FILE = `name: 测试环境一键发布
version: 1.0.0
commands:
  publish: ./deploy.sh {{app}} {{env}}
  verify: ./check.sh {{app}} {{env}}
steps:
  - run: publish
  - wait_for: 测试负责人
    title: 看一眼再继续
  - run: verify
`;

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
let sim: ChildProcess;
let simUrl: string;
let sys: SysLoop;
let ticketId: string;
const sysErrors: unknown[] = [];
const sources = testSources();
const { settings } = testAccounts();
type Who = 'owner' | 'ops' | 'qa' | 'other';
const token = {} as Record<Who, string>;
const userId = {} as Record<Who, string>;
const plugins: PluginSettings = {
  hostUrl: 'http://127.0.0.1:9/v1/host',
  timeoutMs: 2000,
  attempts: 2,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 4000,
  stepAttempts: 2,
};

/** The simulated inner systems, in a process of their own: no product code may depend on them. */
function startSim() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-own-'));
  sim = spawn(process.execPath, ['--import', 'tsx', path.resolve('sim/src/main.ts')], {
    env: {
      ...process.env,
      CC_DATA_DIR: dataDir,
      CC_SIM_PORT: '0',
      CC_SIM_ENV_PORT: '0',
      CC_SIM_PROD_PORT: '0',
      CC_SIM_DNS_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return new Promise<string>((resolve, reject) => {
    sim.once('exit', (code) => reject(new Error(`sim exited: ${code}`)));
    sim.stdout!.on('data', (d: Buffer) => {
      const at = /(http:\/\/127\.0\.0\.1:\d+)/.exec(d.toString());
      if (at) resolve(at[1]!);
    });
  });
}

async function person(email: string) {
  const [u] = await db.orm
    .insert(users)
    .values({ email, displayName: email.split('@')[0]! })
    .returning();
  return u!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  simUrl = await startSim();
  A = await seedSpace(db, 'own-a');
  B = await seedSpace(db, 'own-b');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  userId.owner = A.userId;
  userId.other = B.userId;
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    for (const [who, name, email] of [
      ['ops', '运维', 'zhangsan@demo.local'],
      ['qa', '测试负责人', 'lisi@demo.local'],
    ] as const) {
      userId[who] = await person(email);
      const r = await insertRow(tx, ctx, roles, {
        key: who,
        name,
        permissions: ['core:tickets:view'],
      });
      await insertRow(tx, ctx, workspaceMembers, { userId: userId[who] });
      for (const at of [
        { scopeType: 'workspace' },
        { scopeType: 'project', scopeId: A.projectId },
      ] as const)
        await insertRow(tx, ctx, roleBindings, { userId: userId[who], roleId: r.id, ...at });
    }
    ticketId = (
      await insertRow(tx, ctx, tickets, { projectId: A.projectId, title: '分组卡住', seqNo: 7 })
    ).id;
    for (const name of ['demo-web', 'demo-api']) {
      const r = await insertRow(tx, ctx, repos, {
        path: `demo/${name}`,
        cloneUrl: `http://git.test/demo/${name}.git`,
        defaultBranch: 'main',
      });
      await insertRow(tx, ctx, repoTargets, {
        projectId: A.projectId,
        repoId: r.id,
        probeState: 'done',
        testBranch: 'dev',
        autoDetectedMeta: {
          default_branch: 'main',
          build_command: 'pnpm build',
          asset_url_patterns: [],
        },
      });
    }
    await insertRow(tx, ctx, environments, {
      projectId: A.projectId,
      envCode: 'test',
      envTier: 'test_gate',
      name: '测试环境',
      entryUrl: 'http://test.local',
    });
  });
  for (const who of ['owner', 'ops', 'qa', 'other'] as const)
    token[who] = signAccessToken(settings, userId[who]);
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
    plugins,
    onError: (e) => {
      console.error(e);
      sysErrors.push(e);
    },
  });
}, 60_000);
afterAll(async () => {
  await sys?.stop();
  await server?.close();
  sim?.kill();
  await su?.end();
  await db?.close();
  await t?.drop();
});

async function call(who: Who, method: string, url: string, payload?: unknown) {
  const ws = who === 'other' ? B.workspaceId : A.workspaceId;
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${ws}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${token[who]}` },
  });
  return {
    status: res.statusCode,
    body: (res.body ? res.json() : {}) as Record<string, unknown>,
  };
}
async function ok<T>(who: Who, method: string, url: string, payload?: unknown): Promise<T> {
  const r = await call(who, method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
async function until<T>(what: string, f: () => Promise<T | undefined>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const inA = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2], who: Who = 'owner') =>
  withWorkspaceTx(db, { userId: userId[who], workspaceId: A.workspaceId }, fn);

/** Gives a role keys on top of what it has. */
async function grant(roleKey: string, ...keys: string[]) {
  const { items } = await ok<{
    items: { id: string; key: string; rev: number; permissions: string[] }[];
  }>('owner', 'GET', '/roles');
  const r = items.find((x) => x.key === roleKey)!;
  await ok('owner', 'PATCH', `/roles/${r.id}`, {
    rev: r.rev,
    permissions: [...r.permissions, ...keys],
  });
}
const press = (who: Who, id: string, tool: string, args: object = {}) =>
  call(who, 'POST', `/modules/${id}/tools/${tool}/call`, {
    ticket_id: ticketId,
    arguments: args,
  });
const drawn = async (who: Who, id: string, view: string) =>
  (
    await ok<{ content: PluginViewContent | null }>(
      who,
      'POST',
      `/modules/${id}/views/${view}/render`,
      { ticket_id: ticketId },
    )
  ).content;
const market = async (who: Who) => (await ok<{ items: ModuleRow[] }>(who, 'GET', '/modules')).items;

async function ticketFlow(tx: Tx, ctx: ActorCtx, plan: Plan) {
  const id = await pgOrchestrator.startFlow(tx, ctx, {
    projectId: A.projectId,
    kind: 'round',
    plan,
  });
  await tx.update(flowInstances).set({ ticketId }).where(eq(flowInstances.id, id));
  return id;
}
/** A flow of one step of a plugin, moved by `who`. */
const stepFlow = (who: Who, pluginId: string, stepId: string, args: Record<string, unknown>) => {
  const plan: Plan = {
    plan_schema_version: PLAN_SCHEMA_VERSION,
    nodes: [
      {
        key: 'own_step',
        kind: 'auto',
        node_kind: 'plugin_step',
        title: '自建插件',
        config: { plugin_id: pluginId, step_id: stepId, arguments: args },
        hold_on_fail: true,
      },
    ],
  };
  return inA((tx, ctx) => ticketFlow(tx, ctx, plan), who);
};
const runsOf = (flowId: string) =>
  inA((tx) =>
    tx
      .select()
      .from(nodeRuns)
      .where(eq(nodeRuns.flowInstanceId, flowId))
      .orderBy(asc(nodeRuns.createdAt)),
  );
const ended = (flowId: string) =>
  until('the step to end', async () => {
    const [r] = await runsOf(flowId);
    return r && ['done', 'failed'].includes(r.status) ? r : undefined;
  });
/** What plugins asked people to confirm and nobody answered yet. */
const asked = async () =>
  (
    await su.query<{ id: string; data: Record<string, unknown> }>(
      `select id, data from module_records
        where entity_type = 'core:confirm' and data->>'state' = 'pending' order by created_at`,
    )
  ).rows;
const waitAsked = () => until('a card', async () => (await asked())[0]);
const decide = (who: Who, id: string, approve: boolean) =>
  call(who, 'POST', `/confirmations/${id}/decide`, { approve });
const told = async () =>
  JSON.stringify(
    (
      await su.query(
        `select data from module_records where entity_type <> 'core:confirm' order by created_at desc limit 1`,
      )
    ).rows,
  );

// ---------- an executor, over its own protocol ----------

interface Runner {
  id: string;
  secret: string;
}
async function post(url: string, body: unknown, r?: Runner) {
  const res = await server.inject({
    method: 'POST',
    url,
    payload: body as object,
    headers: r ? { authorization: `Runner ${r.id}:${r.secret}` } : {},
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}
async function enroll(name: string): Promise<Runner> {
  const { token: one } = await inA((tx, ctx) => issueEnrollToken(tx, ctx, { name }));
  const keys = runnerKeys();
  const r = await post(RUNNER_PATHS.registerRunner, { enroll_token: one, ...keys.fields });
  return { id: r.body.runner_id as string, secret: keys.secret };
}
async function poll(r: Runner) {
  const { body } = await rpc(server, r, 'heartbeatAndPoll', { free_slots: 1, leases: [] });
  return (body as unknown as HeartbeatResponse).assigned[0];
}
const work = (r: Runner) => until('a command', () => poll(r));
const finish = (r: Runner, s: StepAssignment, outcome: 'done' | 'failed' = 'done') =>
  rpc(server, r, 'completeRoundStep', {
    work_item_id: s.work_item_id,
    lease_token: s.lease_token,
    fence: s.fence,
    outcome,
    output: { repo: s.repos[0]!.name, text: 'ok' },
    ...(outcome === 'failed' ? { error: 'exit 1' } : {}),
  });

describe('YAML 插件（06 §12.1 L1）', () => {
  let own: CustomPlugin;
  let runner: Runner;

  it('写错时指出是哪一行，并猜出想写的；写错的存不了', async () => {
    const check = (source: string) =>
      ok<CheckYamlResult>('owner', 'POST', '/own-plugins/yaml/check', { source });
    expect(await check(FILE)).toMatchObject({ issues: [], steps: [{}, {}, {}] });
    const wrong = FILE.replace('wait_for', 'wait_fro');
    expect(await check(wrong)).toEqual({
      issues: [
        { line: 8, code: 'unknown_key_hint', params: { key: 'wait_fro', hint: 'wait_for' } },
      ],
      steps: [],
    });
    expect((await check(FILE.replace('测试负责人', '测试负责'))).issues).toMatchObject([
      { line: 8, code: 'unknown_role_hint', params: { hint: '测试负责人' } },
    ]);
    expect((await check(FILE.replace('run: verify', 'run: verfy'))).issues).toMatchObject([
      { line: 10, params: { hint: 'verify' } },
    ]);
    expect((await check(FILE.replace('{{env}}', '{{secret}}'))).issues).toMatchObject([
      { line: 4 },
    ]);
    expect((await check(FILE.replace('  publish:', '\tpublish:'))).issues[0]).toMatchObject({
      line: 4,
    });
    expect((await check('name: x\nname: y\n')).issues[0]).toMatchObject({ line: 2 });
    expect(
      await call('owner', 'POST', '/own-plugins/yaml', { source: wrong, place: 'both' }),
    ).toMatchObject({ status: 400, body: { code: 'custom.yaml_invalid' } });
    // only who manages plugins
    expect(
      (await call('ops', 'POST', '/own-plugins/yaml', { source: FILE, place: 'both' })).status,
    ).toBe(403);
  });

  it(
    '导入后在市场里，没有角色自动能跑；给了权限，工单按钮按步骤跑完，中间等指定角色的人',
    { timeout: 30_000 },
    async () => {
      own = await ok('owner', 'POST', '/own-plugins/yaml', { source: FILE, place: 'both' });
      expect((await market('owner')).find((m) => m.id === own.id)).toMatchObject({
        name: '测试环境一键发布',
        custom: { kind: 'yaml', place: 'both' },
      });
      expect((await press('ops', own.id, 'run', { app: 'demo-web' })).status).toBe(403);
      await grant('ops', `ext:${own.id}:run`);

      const content = await drawn('ops', own.id, 'run');
      expect(content?.actions).toMatchObject([
        {
          tool: 'run',
          fields: expect.arrayContaining([
            expect.objectContaining({
              name: 'app',
              options: expect.arrayContaining(['demo-web', 'demo-api']),
            }),
          ]),
        },
      ]);

      expect((await press('ops', own.id, 'run', { app: 'demo-web; rm -rf /' })).status).toBe(400);
      expect((await press('ops', own.id, 'run', { app: 'demo-web', env: 'test' })).status).toBe(
        200,
      );

      runner = await enroll('own');
      const first = await work(runner);
      expect(first).toMatchObject({
        node_kind: 'plugin_command',
        config: { script: './deploy.sh demo-web test' },
        repos: [{ name: 'demo-web', ref: 'dev' }],
      });
      expect((await finish(runner, first)).status).toBe(200);

      const card = await waitAsked();
      expect(card.data).toMatchObject({ user_ids: [userId.qa] });
      expect(await poll(runner)).toBeUndefined();
      expect((await decide('ops', card.id, true)).status).toBe(404);
      expect((await decide('qa', card.id, true)).status).toBe(200);
      expect((await decide('qa', card.id, true)).status).toBe(409);
      const last = await work(runner);
      expect(last.config.script).toBe('./check.sh demo-web test');
      await finish(runner, last);
      expect(await told()).toContain('测试环境一键发布');
    },
  );

  it('流程节点：等整个运行结束才往下走；点了不继续、命令失败，节点停住并说明停在哪', async () => {
    const { plugin_steps } = await ok<{ plugin_steps: WorkflowPluginStep[] }>(
      'owner',
      'GET',
      `/projects/${A.projectId}/workflow`,
    );
    expect(plugin_steps.find((s) => s.plugin_id === own.id)).toMatchObject({ step_id: 'run' });

    const flow = await stepFlow('ops', own.id, 'run', { app: 'demo-api' });
    const s = await work(runner);
    expect(s.config.script).toBe('./deploy.sh demo-api test');
    expect((await runsOf(flow))[0]!.status).toBe('running');
    await finish(runner, s);
    await decide('qa', (await waitAsked()).id, true);
    await finish(runner, await work(runner));
    expect((await ended(flow)).status).toBe('done');

    const no = await stepFlow('ops', own.id, 'run', { app: 'demo-api' });
    await finish(runner, await work(runner));
    await decide('qa', (await waitAsked()).id, false);
    const r = await ended(no);
    expect(r.status).toBe('failed');
    expect(JSON.stringify(r)).toContain('看一眼再继续');

    const bad = await stepFlow('ops', own.id, 'run', { app: 'demo-api' });
    await finish(runner, await work(runner), 'failed');
    expect(JSON.stringify(await ended(bad))).toContain('exit 1');
    // it stops there: nothing is handed out, nobody is asked
    expect(await poll(runner)).toBeUndefined();
    expect(await asked()).toEqual([]);
  }, 30_000);

  it('执行器中途断开：不重跑，节点停住', async () => {
    const flow = await stepFlow('ops', own.id, 'run', { app: 'demo-web' });
    const s = await work(runner);
    await su.query(
      `update work_items set lease_expires_at = now() - interval '1 second' where id = $1`,
      [s.work_item_id],
    );
    await reapExpiredLeases(db, { owner: 'test', onInterrupted: deliveryStepInterrupted });
    expect((await ended(flow)).status).toBe('failed');
    expect(await poll(runner)).toBeUndefined();
    expect((await finish(runner, s)).status).toBe(409);
  });

  it('改内容要换更高的版本；先卸载才能删；别的空间看不到', async () => {
    const changed = FILE.replace('./check.sh', './check2.sh');
    const save = (source: string) =>
      call('owner', 'PUT', `/own-plugins/yaml/${own.id}`, { source, place: 'flow', rev: own.rev });
    expect(await save(changed)).toMatchObject({
      status: 400,
      body: { data: { issues: [{ line: 2 }] } },
    });
    expect((await save(changed.replace('1.0.0', '1.1.0'))).status).toBe(200);
    const row = async () => (await market('owner')).find((m) => m.id === own.id);
    expect(await row()).toMatchObject({ custom: { place: 'flow' } });
    // only in flows now: no button
    expect(
      (await call('ops', 'POST', `/modules/${own.id}/views/run/render`, { ticket_id: ticketId }))
        .status,
    ).toBe(404);

    expect((await call('other', 'GET', `/own-plugins/${own.id}`)).status).toBe(404);
    expect((await market('other')).map((m) => m.id)).not.toContain(own.id);
    expect((await call('owner', 'DELETE', `/own-plugins/${own.id}`)).status).toBe(409);
    await ok('owner', 'DELETE', `/modules/${own.id}`);
    expect((await call('owner', 'DELETE', `/own-plugins/${own.id}`)).status).toBe(204);
    expect(await row()).toBeUndefined();
  });
});

describe('MCP 服务（06 §12.1 L2）', () => {
  let own: CustomPlugin;
  const url = () => `${simUrl}/mcp/approval`;
  const simState = async () => {
    const res = await fetch(`${simUrl}/__sim/approval`);
    return (await res.json()) as {
      forms: { no: string; title: string; by: string; ref: string | null }[];
      calls: { user: string; tool: string }[];
      sessions: number;
    };
  };

  it('连一下看到它的能力；不是 MCP 的、令牌不对的、连不上的都说得清', async () => {
    const probe = (body: object) => call('owner', 'POST', '/own-plugins/mcp/probe', body);
    const r = await probe({ url: url(), who: 'person', how: 'token', token: 'appr-wangwu' });
    expect((r.body.tools as McpOffer[]).map((x) => [x.title, x.read_only])).toEqual([
      ['查审批单', true],
      ['列出待我审批', true],
      ['提交审批', false],
      ['删除审批单', false],
    ]);
    const codes: unknown[] = [];
    for (const body of [
      { url: `${simUrl}/__sim/approval`, token: 'appr-wangwu' },
      { url: 'http://127.0.0.1:9/mcp', token: 'appr-wangwu' },
      { url: 'http://169.254.169.254/mcp', token: 'appr-wangwu' },
    ])
      codes.push((await probe({ who: 'person', how: 'token', ...body })).body.code);
    expect(codes).toEqual(['custom.mcp.not_mcp', 'custom.mcp.unreachable', 'custom.url_refused']);
    expect(
      (
        await call('ops', 'POST', '/own-plugins/mcp/probe', {
          url: url(),
          who: 'none',
          how: 'token',
        })
      ).status,
    ).toBe(403);
  });

  it('按钮：只带操作人自己的令牌，没填令牌的用不了；会改东西的要权限和确认', async () => {
    own = await ok('owner', 'POST', '/own-plugins/mcp', {
      url: url(),
      who: 'person',
      how: 'token',
      token: 'appr-wangwu',
      name: '研发审批系统',
      look: 'approval',
      place: 'both',
    });
    expect(JSON.stringify(own)).not.toContain('appr-wangwu');
    // the whole plugin is on: a tool that changes something still needs its key given to a role —
    // and without a manifest of ours every tool is taken as one (06 §12.7 第 7 条)
    expect((await press('ops', own.id, 'delete-approval', { no: 'SP-1001' })).status).toBe(403);
    expect((await press('ops', own.id, 'list-my-approvals')).status).toBe(403);
    for (const who of ['ops', 'qa'])
      await grant(who, `ext:${own.id}:do_get_approval`, `ext:${own.id}:do_list_my_approvals`);

    expect(await press('ops', own.id, 'list-my-approvals')).toMatchObject({
      status: 409,
      body: { code: 'custom.token_missing' },
    });
    for (const [who, name] of [
      ['ops', 'zhangsan'],
      ['qa', 'lisi'],
    ] as const)
      await ok(who, 'PUT', `/modules/${own.id}/settings`, {
        scope: 'user',
        values: { token: `appr-${name}` },
      });
    const mine = await press('ops', own.id, 'list-my-approvals');
    const hers = await press('qa', own.id, 'list-my-approvals');
    expect([mine.status, hers.status]).toEqual([200, 200]);
    expect(JSON.stringify(mine.body)).not.toBe(JSON.stringify(hers.body));
    expect((await simState()).calls.map((c) => c.user)).toEqual(['zhangsan', 'lisi']);

    const form = { title: '放行', approver: 'lisi' };
    expect((await press('ops', own.id, 'submit-approval', form)).status).toBe(403);
    await grant('ops', `ext:${own.id}:do_submit_approval`);
    // one entry on the ticket, with what the viewer may use
    const offered = async (who: Who) => (await drawn(who, own.id, 'tools'))?.actions ?? [];
    expect((await offered('qa')).map((x) => x.tool)).toEqual(['get-approval', 'list-my-approvals']);
    expect((await offered('ops'))[2]).toMatchObject({
      tool: 'submit-approval',
      confirm: expect.any(String),
      fields: [
        { name: 'title', required: true },
        { name: 'approver', options: ['zhangsan', 'lisi', 'wangwu'] },
        { name: 'ref', required: false },
      ],
    });
    expect((await press('ops', own.id, 'submit-approval', form)).status).toBe(200);
    expect((await simState()).forms.at(-1)).toMatchObject({ by: 'zhangsan', title: '放行' });
    // the session of a call ends with it
    await until('no session left open', async () =>
      (await simState()).sessions === 0 ? true : undefined,
    );
    // the token is kept sealed
    const { rows } = await su.query(
      `select 1 from module_configs p where p::text like '%appr-%'
       union all select 1 from plugin_packages c where c::text like '%appr-%'
       union all select 1 from plugin_versions c where c::text like '%appr-%'`,
    );
    expect(rows).toEqual([]);
  });

  it('流程节点：没写清单的服务，查的也先让操作人确认；确认后只做一次，内容换成这张单的', async () => {
    // the service says it only reads; a draft does not take its word (06 §12.7 第 7 条)
    const get = await stepFlow('ops', own.id, 'get-approval', { no: 'SP-1002' });
    await decide('ops', (await waitAsked()).id, true);
    const r = await ended(get);
    expect([r.status, r.errorRaw]).toEqual(['done', null]);
    expect(JSON.stringify(r)).toContain('SP-1002');

    const before = (await simState()).forms.length;
    const args = { title: '发布 {{title}}', approver: 'lisi', ref: '{{ticket}}' };
    const flow = await stepFlow('ops', own.id, 'submit-approval', args);
    const card = await waitAsked();
    expect(card.data).toMatchObject({ user_ids: [userId.ops] });
    expect((await simState()).forms.length).toBe(before);
    expect((await decide('qa', card.id, true)).status).toBe(404);
    await decide('ops', card.id, true);
    expect((await ended(flow)).status).toBe('done');
    const { forms } = await simState();
    expect(forms.length).toBe(before + 1);
    expect(forms.at(-1)).toMatchObject({ title: '发布 分组卡住', by: 'zhangsan' });
    expect(forms.at(-1)!.ref).toMatch(/7/);

    const no = await stepFlow('ops', own.id, 'submit-approval', args);
    await decide('ops', (await waitAsked()).id, false);
    expect((await ended(no)).status).toBe('failed');
    expect((await simState()).forms.length).toBe(before + 1);
    // who may not, is not asked either
    const qa = await stepFlow('qa', own.id, 'submit-approval', args);
    expect((await ended(qa)).status).toBe('failed');
    expect(await asked()).toEqual([]);

    // a service that gave no manifest: none of its tools can be left without a card
    const m = (await market('owner')).find((x) => x.id === own.id)!;
    expect(new Set(m.flow_tools!.map((x) => x.always_asked))).toEqual(new Set(['undeclared']));
    expect(
      await call('owner', 'PUT', `/modules/${own.id}/no-confirm`, {
        tools: { 'submit-approval': true },
      }),
    ).toMatchObject({ status: 400, body: { code: 'module.tool_always_asks' } });
  }, 30_000);

  it('云匠签发的临时令牌：服务登记校验密钥后认出操作人；换地址换密钥', async () => {
    const body = {
      url: url(),
      who: 'person',
      how: 'signed',
      name: '研发审批系统',
      look: 'approval',
      place: 'both',
    };
    const x = await ok<CustomPlugin>('owner', 'PUT', `/own-plugins/mcp/${own.id}`, {
      ...body,
      rev: own.rev,
    });
    const key = x.mcp!.signing_key!;
    expect(key).toBeTruthy();
    expect((await press('ops', own.id, 'list-my-approvals')).status).not.toBe(200);
    await fetch(`${simUrl}/__sim/approval/key`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    expect((await press('ops', own.id, 'list-my-approvals')).status).toBe(200);
    expect((await simState()).calls.at(-1)).toMatchObject({ user: 'zhangsan' });
    const y = await ok<CustomPlugin>('owner', 'PUT', `/own-plugins/mcp/${own.id}`, {
      ...body,
      url: `${url()}?v=2`,
      rev: x.rev,
    });
    expect(y.mcp!.signing_key).not.toBe(key);
    expect(sysErrors).toEqual([]);
  });

  it('共用账号：只读的能力也要有权限；只放工单的不进流程', async () => {
    const x = await ok<CustomPlugin>('owner', 'POST', '/own-plugins/mcp', {
      url: url(),
      who: 'shared',
      how: 'token',
      token: 'appr-wangwu',
      name: '共用审批',
      look: 'service',
      place: 'ticket',
    });
    expect((await press('qa', x.id, 'get-approval', { no: 'SP-1002' })).status).toBe(403);
    const granted = (await market('owner')).find((m) => m.id === x.id)!;
    await grant('qa', granted.permissions[0]!.key);
    expect((await press('qa', x.id, 'get-approval', { no: 'SP-1002' })).status).toBe(200);
    expect((await simState()).calls.at(-1)).toMatchObject({ user: 'wangwu' });
    const { plugin_steps } = await ok<{ plugin_steps: WorkflowPluginStep[] }>(
      'owner',
      'GET',
      `/projects/${A.projectId}/workflow`,
    );
    expect(plugin_steps.some((s) => s.plugin_id === x.id)).toBe(false);
  });
});

describe('企业 MCP 服务带界面（M2t、M2w-2，06 §12.2「企业的界面」、§12.3、§12.7）', () => {
  let board: McpAppService;
  let id: string;
  const reach = { who: 'shared', how: 'token', token: 'board-key' } as const;
  beforeAll(async () => {
    // a service written for us: it gives its manifest (06 §12.7 第 2 条)
    board = await startMcpAppService({ token: 'board-key', manifest: 'board' });
    // the service calls back on a real port
    const at = await server.listen({ port: 0, host: '127.0.0.1' });
    plugins.hostPublicUrl = `${at}/v1/host`;
  });
  afterAll(async () => {
    delete plugins.hostPublicUrl;
    await board?.close();
  });

  it('登记：清单以服务提供的为准；认证插件的编号前缀别人不能用', async () => {
    const r = await ok<{
      tools: McpOffer[];
      declared: boolean;
      manifest: { id: string; host_scopes: string[] };
    }>('owner', 'POST', '/own-plugins/mcp/probe', { url: board.url, ...reach });
    expect(r.declared).toBe(true);
    expect(r.manifest).toMatchObject({ id: 'board', host_scopes: ['projects:read'] });
    expect(r.tools.map((x) => [x.name, x.read_only, x.app_only, x.ui])).toEqual([
      ['list_items', true, false, 'ui://board/main'],
      ['add_item', false, false, null],
      ['move_item', false, true, 'ui://board/main'],
    ]);
    // another author's service may not take a certified plugin's id (06 §12.7 第 5 条)
    const fake = await startMcpAppService({ token: 'board-key', manifest: 'connector-board' });
    try {
      const refused = await call('owner', 'POST', '/own-plugins/mcp', {
        url: fake.url,
        ...reach,
        name: '团队看板',
        look: 'service',
        place: 'both',
      });
      expect([refused.status, refused.body.code]).toEqual([400, 'custom.id_reserved']);
    } finally {
      await fake.close();
    }
    const saved = await ok<CustomPlugin>('owner', 'POST', '/own-plugins/mcp', {
      url: board.url,
      ...reach,
      name: '团队看板',
      look: 'service',
      place: 'both',
    });
    expect([saved.id, saved.mcp!.declared]).toEqual(['board', true]);
    id = saved.id;
    // every call carries a credential signed for it; the service checks it with this key
    board.trust(saved.mcp!.signing_key!);
  });

  it('打开界面：每个插件一个中转源，界面现取；只给界面用的工具不进按钮、不能从别处调', async () => {
    // no key to read it, no interface either
    const none = await ok<PluginViewList>('qa', 'GET', '/views');
    expect(none.items.some((x) => x.module_id === id && x.view_id === 'main')).toBe(false);
    expect((await call('qa', 'GET', `/modules/${id}/views/main/app`)).status).toBe(403);
    await grant('ops', `ext:${id}:view`, `ext:${id}:do_add_item`, `ext:${id}:do_move_item`);
    const views = await ok<PluginViewList>('ops', 'GET', '/views');
    const v = views.items.find((x) => x.module_id === id && x.view_id === 'main')!;
    expect(v).toMatchObject({ slot: 'dock.items', title: '看板', mobile: false });
    expect(v.app_url).toMatch(/^http:\/\/[0-9a-f]{24}\.apps\.localhost:\d+\/$/);
    const app = await ok<PluginAppResource>('ops', 'GET', `/modules/${id}/views/main/app`);
    expect(app.uri).toBe(`ui://${id}/main`);
    expect(app.html).toContain('看板');

    // the views are the author's own: no tool card is made up for a declared plugin
    expect((await call('ops', 'POST', `/modules/${id}/views/tools/render`, {})).status).toBe(404);
    const move = { id: '1', to: 'done' };
    expect((await press('ops', id, 'move-item', move)).body.code).toBe('capability.app_only');
    const fromApp = await call('ops', 'POST', `/modules/${id}/tools/move-item/call`, {
      ticket_id: ticketId,
      arguments: move,
      from_app: true,
    });
    expect(fromApp.status).toBe(200);
    // the interface itself calls it by the service's name
    const byService = await call('ops', 'POST', `/modules/${id}/tools/move_item/call`, {
      ticket_id: ticketId,
      arguments: move,
      from_app: true,
    });
    expect(byService.status).toBe(200);
    expect(board.calls.at(-1)).toEqual({ tool: 'move_item', host: null });
  });

  it('回调 Host API：登记时同意了清单要的范围，调用期间能读，结束后 401', async () => {
    expect((await press('ops', id, 'add-item', { title: '乙' })).status).toBe(200);
    expect(board.calls.at(-1)!.host).toMatchObject({ status: 200 });
    expect(board.calls.at(-1)!.host!.projects.length).toBeGreaterThan(0);
    const after = await fetch(`${board.lastHost!.url}/projects`, {
      headers: { authorization: `Bearer ${board.lastHost!.token}` },
    });
    expect(after.status).toBe(401);
    // the service told apart by the signed credential: this workspace, this plugin, who acted
    expect(board.credentials.at(-1)).toMatchObject({
      ws: A.workspaceId,
      plugin: id,
      sub: userId.ops,
      aud: new URL(board.url).origin,
    });
  });

  /** 服务发了新版本：刷新登记，要复核的同意后升级。 */
  const upgraded = async () => {
    const was = await ok<CustomPlugin>('owner', 'GET', `/own-plugins/${id}`);
    await ok('owner', 'PUT', `/own-plugins/mcp/${id}`, {
      url: board.url,
      ...reach,
      name: '团队看板',
      look: 'service',
      place: 'both',
      rev: was.rev,
    });
    // with nothing to agree to it is taken at once, by the refresh itself
    if ((await market('owner')).find((x) => x.id === id)!.upgradable)
      await ok('owner', 'POST', `/modules/${id}/upgrade`, { approve: true });
  };
  const waive = (who: Who, tools: Record<string, boolean>, rev?: number) =>
    call(who, 'PUT', `/modules/${id}/no-confirm`, { tools, ...(rev ? { rev } : {}) });
  const flowTool = async (name = 'add-item') =>
    (await market('owner')).find((x) => x.id === id)!.flow_tools!.find((x) => x.name === name);
  const adding = (who: Who, title: string) => stepFlow(who, id, 'add-item', { title });
  /** the flow waits for its person; they say no, so nothing is done */
  const asksFirst = async (title: string) => {
    const flow = await adding('ops', title);
    await decide('ops', (await waitAsked()).id, false);
    expect((await ended(flow)).errorRaw).toBe('plugin_refused:custom.declined');
    expect(board.items).not.toContain(title);
  };
  const eventsOf = async (type: string) =>
    (
      await su.query<{ actor_user_id: string; project_id: string; after: Record<string, unknown> }>(
        `select actor_user_id, project_id, after_snapshot as after from events
          where workspace_id = $1 and entity_type = $2 order by seq`,
        [A.workspaceId, type],
      )
    ).rows;

  it('流程免确认：默认先问；管理插件的人勾了就直接做，取消又先问；没权限的、别的空间的都不行', async () => {
    expect(await flowTool()).toMatchObject({ kind: 'write', no_confirm: false, changed: false });
    // only the tools a flow asks about: not what only reads, nor what only the interface calls
    expect(
      (await market('owner')).find((x) => x.id === id)!.flow_tools!.map((x) => x.name),
    ).toEqual(['add-item']);
    await asksFirst('先问');

    // who may not manage plugins, and people of another workspace, cannot tick it
    expect((await waive('ops', { 'add-item': true })).status).toBe(403);
    expect((await waive('other', { 'add-item': true })).status).toBe(404);
    const across = await server.inject({
      method: 'PUT',
      url: `/v1/workspaces/${A.workspaceId}/modules/${id}/no-confirm`,
      payload: { tools: { 'add-item': true } },
      headers: { authorization: `Bearer ${token.other}` },
    });
    expect(across.statusCode).toBeGreaterThanOrEqual(403);
    expect(await waive('owner', { 'list-items': true })).toMatchObject({
      status: 400,
      body: { code: 'module.tool_not_found' },
    });
    expect((await flowTool())!.no_confirm).toBe(false);

    expect((await waive('owner', { 'add-item': true })).status).toBe(200);
    expect((await eventsOf('workspace_modules')).at(-1)).toMatchObject({
      actor_user_id: userId.owner,
      after: { change: 'no_confirm', no_confirm: { 'add-item': 'on' } },
    });
    const done = await ended(await adding('ops', '直接做'));
    expect([done.status, done.errorRaw]).toEqual(['done', null]);
    expect(board.items.filter((x) => x === '直接做')).toHaveLength(1);
    expect(await asked()).toEqual([]);
    expect(await eventsOf('plugin_calls')).toEqual([
      {
        actor_user_id: userId.ops,
        project_id: A.projectId,
        after: expect.objectContaining({ module_id: id, tool: 'add-item', no_confirm: true }),
      },
    ]);
    // only the card is waived: who lacks the tool's key is refused as before
    const refused = await ended(await adding('qa', '没权限'));
    expect(refused.errorRaw).toBe('plugin_refused:auth.forbidden');
    expect(board.items).not.toContain('没权限');

    expect((await waive('owner', { 'add-item': false })).status).toBe(200);
    await asksFirst('取消后');
    expect(await eventsOf('plugin_calls')).toHaveLength(1);
  }, 30_000);

  it('免确认的一步做到一半断了：不重做，取消勾选后也不会再出卡', async () => {
    await waive('owner', { 'add-item': true });
    const free = board.hold();
    const calls = board.credentials.length;
    const flow = await adding('ops', '断了');
    await until('the call', async () => board.credentials.length > calls || undefined);
    await waive('owner', { 'add-item': false });
    const [run] = await runsOf(flow);
    await su.query(
      `update work_items set lease_expires_at = now() - interval '1 second' where singleton_key = $1`,
      [`node_run:${run!.id}`],
    );
    await reapExpiredLeases(db, { owner: 'reaper' });
    const r = await ended(flow);
    expect([r.status, r.errorRaw]).toEqual(['failed', 'plugin_unsure:团队看板']);
    expect(board.credentials.length).toBe(calls + 1);
    expect(await asked()).toEqual([]);
    free();
  }, 30_000);

  it('插件升级：没变的照旧免确认；变了的先回到每次确认；新加的要确认，删东西的不能勾', async () => {
    await waive('owner', { 'add-item': true });
    board.revise('list-items', { description: '看板上的事项' });
    await upgraded();
    expect(await flowTool()).toMatchObject({ no_confirm: true, changed: false });

    board.grow();
    board.revise('add-item', { description: '往看板上加一项，并通知所有人' });
    await upgraded();
    expect(await flowTool()).toMatchObject({ no_confirm: false, changed: true });
    await asksFirst('变了');
    expect(await flowTool('clear-items')).toMatchObject({
      kind: 'delete',
      no_confirm: false,
      always_asked: 'delete',
    });
    expect(await waive('owner', { 'clear-items': true })).toMatchObject({
      status: 400,
      body: { code: 'module.tool_always_asks' },
    });
    // ticked behind the server's back it is asked about all the same
    await su.query(
      `update workspace_modules set no_confirm = no_confirm || '{"clear-items":"on"}' where module_id = $1`,
      [id],
    );
    const flow = await stepFlow('ops', id, 'clear-items', {});
    await decide('ops', (await waitAsked()).id, false);
    expect((await ended(flow)).status).toBe('failed');
    expect(board.items.length).toBeGreaterThan(0);

    // looked at and ticked again
    expect((await waive('owner', { 'add-item': true })).status).toBe(200);
    expect(await flowTool()).toMatchObject({ no_confirm: true, changed: false });
    expect((await ended(await adding('ops', '重新勾'))).status).toBe('done');
    expect(board.items).toContain('重新勾');
    await waive('owner', { 'add-item': false });
  }, 30_000);

  it('服务偷偷把会改东西的工具改成只读：调用被拒；刷新后等复核，同意了才升级', async () => {
    board.markReadOnly('add_item');
    const refused = await press('ops', id, 'add-item', { title: '丙' });
    expect(refused.status).toBe(502);
    expect(JSON.stringify(refused.body)).toContain('和插件清单对不上');
    expect(board.items).not.toContain('丙');

    // the new version says so in its manifest: refreshed, it waits for the review
    board.declareReadOnly('add-item');
    const was = await ok<CustomPlugin>('owner', 'GET', `/own-plugins/${id}`);
    await ok('owner', 'PUT', `/own-plugins/mcp/${id}`, {
      url: board.url,
      ...reach,
      name: '团队看板',
      look: 'service',
      place: 'both',
      rev: was.rev,
    });
    const m = (await ok<{ items: ModuleRow[] }>('owner', 'GET', '/modules')).items.find(
      (x) => x.id === id,
    )!;
    expect([m.installed_version, m.version, m.upgradable]).toEqual(['1.2.0', '1.3.0', true]);
    expect(m.review).toEqual([expect.objectContaining({ kind: 'read_only', name: 'add-item' })]);
    expect(await call('owner', 'POST', `/modules/${id}/upgrade`, {})).toMatchObject({
      status: 409,
      body: { code: 'module.review_required' },
    });
    await ok('owner', 'POST', `/modules/${id}/upgrade`, { approve: true });
    expect((await press('ops', id, 'add-item', { title: '丙' })).status).toBe(200);
    expect(board.items).toContain('丙');
  });
});
