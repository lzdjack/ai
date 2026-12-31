// The capability registry and plugin calls (docs/06 §12.1 ②, §12.2, §7.1; M2b-3). The test plugin in
// fixtures/plugins offers a reading tool and a writing command; the same command is pressed as a
// button, mapped to `craft rollback` and run as a `plugin_step` of a flow. Who lacks its key is
// refused everywhere; a step that changes something is asked about first, as for every plugin (06
// §12.7 第 4 条); a step whose service went down is handed over again with the same call id when its
// tool only reads, a limited number of times, and stops for people otherwise; a disabled plugin
// offers nothing and its steps stop.
import type {
  DeliveryView,
  ModuleWaits,
  CapabilityList,
  McpToolResult,
  NotificationList,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  flowInstances,
  nodeRuns,
  roleBindings,
  roles,
  tickets,
  users,
  workItems,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { PLAN_SCHEMA_VERSION, type Plan } from '../src/orchestrator/advance.ts';
import { reapExpiredLeases } from '../src/orchestrator/effects.ts';
import { PLUGIN_STEP, pgOrchestrator } from '../src/orchestrator/flow.ts';
import { claimWork } from '../src/orchestrator/queue.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import type { SourceSettings } from '../src/service/source-service.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space, servePlugins } from './fixtures.ts';

const ID = 'test-plugin';
const PLUGIN = path.resolve(import.meta.dirname, '../../../fixtures/plugins/test-plugin/index.ts');
const DEPLOY = `ext:${ID}:deploy`;

let t: TestDb;
let db: Db;
let A: Space;
let sources: SourceSettings;
let server: ReturnType<typeof buildApp>;
let sys: SysLoop | null = null;
let ticketId = '';
const sysErrors: unknown[] = [];
const { settings } = testAccounts();
type Who = 'owner' | 'ops' | 'member';
const token = {} as Record<Who, string>;
const userId = {} as Record<Who, string>;
const plugins: PluginSettings = {
  // the test plugin never calls back
  hostUrl: 'http://127.0.0.1:9/v1/host',
  timeoutMs: 2000,
  attempts: 2,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 2000,
  stepAttempts: 2,
};

let stopPlugins: (() => Promise<void>) | undefined;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  A = await seedSpace(db, 'cap-a');
  sources = testSources();
  stopPlugins = await servePlugins(db, sources, [PLUGIN]);
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  token.owner = signAccessToken(settings, A.userId);
  userId.owner = A.userId;
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const [member] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    const ops = await insertRow(tx, ctx, roles, {
      key: 'ops',
      name: '运维',
      permissions: ['core:tickets:view'],
    });
    for (const [who, roleId] of [
      ['ops', ops.id],
      ['member', member!.id],
    ] as const) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${who}@calls.test`, displayName: who })
        .returning();
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, { userId: u!.id, roleId, scopeType: 'workspace' });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId,
        scopeType: 'project',
        scopeId: A.projectId,
      });
      token[who] = signAccessToken(settings, u!.id);
      userId[who] = u!.id;
    }
    ticketId = (await insertRow(tx, ctx, tickets, { projectId: A.projectId, title: 'x', seqNo: 7 }))
      .id;
  });
  await ok('owner', 'POST', `/modules/${ID}/install`);
  const ops = (
    (await ok('owner', 'GET', '/roles')).items as {
      id: string;
      key: string;
      rev: number;
      permissions: string[];
    }[]
  ).find((r) => r.key === 'ops')!;
  await ok('owner', 'PATCH', `/roles/${ops.id}`, {
    rev: ops.rev,
    permissions: [...ops.permissions, DEPLOY],
  });
});
afterAll(async () => {
  await stopPlugins?.();
  await sys?.stop();
  await server?.close();
  await db?.close();
  await t?.drop();
});

async function call(who: Who, method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${token[who]}` },
  });
  return {
    status: res.statusCode,
    body: (res.body ? res.json() : {}) as Record<string, unknown>,
  };
}
async function ok(who: Who, method: string, url: string, payload?: unknown) {
  const r = await call(who, method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const press = (who: Who, tool: string, body: object) =>
  call(who, 'POST', `/modules/${ID}/tools/${tool}/call`, body);

async function until<T>(f: () => Promise<T | undefined>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** A flow of one plugin step, moved by `who`. */
const stepFlow = (
  who: Who,
  args: Record<string, unknown> = { env: 'prod' },
  tool: 'deploy' | 'status' = 'deploy',
  of: { kind: 'round' | 'delivery'; ticketId?: string } = { kind: 'round' },
) => {
  const plan: Plan = {
    plan_schema_version: PLAN_SCHEMA_VERSION,
    nodes: [
      {
        key: 'plugin_deploy',
        kind: 'auto',
        node_kind: 'plugin_step',
        title: '执行部署',
        config: { stage: 'plugin', plugin_id: ID, step_id: tool, arguments: args },
        hold_on_fail: true,
      },
    ],
  };
  return withWorkspaceTx(
    db,
    { userId: userId[who], workspaceId: A.workspaceId },
    async (tx, ctx) => {
      const id = await pgOrchestrator.startFlow(tx, ctx, {
        projectId: A.projectId,
        kind: of.kind,
        plan,
      });
      if (of.ticketId)
        await tx
          .update(flowInstances)
          .set({ ticketId: of.ticketId })
          .where(eq(flowInstances.id, id));
      return id;
    },
  );
};
const runOf = (flowId: string) =>
  withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx) =>
    tx.select().from(nodeRuns).where(eq(nodeRuns.flowInstanceId, flowId)),
  );
const ended = (flowId: string) =>
  until(async () => {
    const [r] = await runOf(flowId);
    return r && ['done', 'failed'].includes(r.status) ? r : undefined;
  });
/** The card a step that changes something waits on, answered by who moved the flow. */
const confirmStep = async (who: Who, approve = true, meanwhile?: () => Promise<void>) => {
  const card = await until(async () => {
    const list = (await ok(who, 'GET', '/notifications')) as NotificationList;
    return list.items.find((n) => n.confirm?.state === 'pending');
  });
  await meanwhile?.();
  await ok(who, 'POST', `/confirmations/${card.confirm!.id}/decide`, { approve });
};
const startSys = () => {
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
    plugins,
    onError: (e) => sysErrors.push(e),
  });
};
const stopSys = async () => {
  await sys?.stop();
  sys = null;
};

describe('plugin capabilities (06 §12.2)', () => {
  it('the registry lists them as MCP tools; buttons run them for who holds the key', async () => {
    const list = (who: Who) =>
      ok(who, 'GET', `/capabilities?project_id=${A.projectId}`) as Promise<CapabilityList>;
    const mine = await list('member');
    expect(mine.items.map((c) => [c.id, c.gate.reason_code])).toEqual([
      [`${ID}.status`, null],
      [`${ID}.deploy`, 'RBAC_DENIED'],
      [`${ID}.ask`, 'RBAC_DENIED'],
    ]);
    expect(mine.items[1]).toMatchObject({
      kind: 'command',
      craft: ['rollback'],
      required_permission: DEPLOY,
      tool: {
        name: 'deploy',
        title: '执行部署',
        inputSchema: { type: 'object', properties: { env: { type: 'string' } } },
        annotations: { readOnlyHint: false },
      },
    });
    // ops holds the deploy key, not the one that asks people to confirm
    expect((await list('ops')).items.map((c) => c.gate.allowed)).toEqual([true, true, false]);

    // a reading tool is open to the project's members, about a ticket
    const read = await press('member', 'status', { ticket_id: ticketId });
    expect(read.status).toBe(200);
    expect(read.body as McpToolResult).toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('状态正常') }],
      structuredContent: { source: 'ui', actor: userId.member },
    });
    // the writing one only to who holds its key
    expect((await press('member', 'deploy', { project_id: A.projectId })).body).toMatchObject({
      code: 'auth.forbidden',
      data: { permission: DEPLOY },
    });
    expect(
      (await press('ops', 'deploy', { project_id: A.projectId, arguments: { env: 'test' } })).body,
    ).toMatchObject({ content: [{ text: '已执行 test' }] });
    // what the tool reports as an error is the call's failure
    const failed = await press('ops', 'deploy', {
      project_id: A.projectId,
      arguments: { fail: true },
    });
    expect([failed.status, failed.body.code]).toEqual([502, 'capability.failed']);
    expect((await press('ops', 'deploy', {})).body.code).toBe('capability.project_required');
    expect((await press('ops', 'nothing', { project_id: A.projectId })).status).toBe(404);
  });

  it('a craft slot runs the capability mapped to it', async () => {
    const map = (who: Who, tool: string | null, level: object = {}) =>
      call(who, 'PUT', '/craft/rollback/mapping', {
        ...level,
        capability: tool ? { module_id: ID, tool } : null,
      });
    const run = (who: Who) =>
      call(who, 'POST', '/craft/rollback/run', { ticket_id: ticketId, arguments: { to: 'v1' } });
    expect((await run('ops')).body.code).toBe('craft.not_mapped');
    expect((await map('ops', 'deploy')).status).toBe(403);
    // only what declares the slot can fill it
    expect((await map('owner', 'status')).body.code).toBe('craft.slot_not_offered');
    expect((await map('owner', 'deploy')).status).toBe(200);
    expect((await map('owner', 'deploy', { project_id: A.projectId })).status).toBe(200);
    expect(((await ok('owner', 'GET', '/craft/mappings')).items as unknown[]).length).toBe(2);

    const r = await run('ops');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      content: [{ text: '已执行 rollback' }],
      structuredContent: { source: 'craft', arguments: { slot: 'rollback', to: 'v1' } },
    });
    // the mapped command keeps its key
    expect((await run('member')).body.code).toBe('auth.forbidden');
    // taken away at the project, the workspace's mapping still holds
    expect((await map('owner', null, { project_id: A.projectId })).body).toEqual({ mapping: null });
    expect((await run('ops')).status).toBe(200);
  });

  it('a plugin step of a flow runs for whoever moved the flow, and stops for who may not', async () => {
    startSys();
    // what needs a high-risk key keeps its card, whoever asks for it to go
    const locked = await call('owner', 'PUT', `/modules/${ID}/no-confirm`, {
      tools: { deploy: true },
    });
    expect([locked.status, locked.body.code]).toEqual([400, 'module.tool_always_asks']);
    // it changes something: asked first, of an official plugin as of any other
    const asked = await stepFlow('ops');
    await confirmStep('ops');
    const done = await ended(asked);
    expect(done.status).toBe('done');
    expect(done.actorUserId).toBe(userId.ops);
    expect(done.structuredOutput).toMatchObject({
      text: '已执行 prod',
      structured: { source: 'flow', id: done.id, actor: userId.ops },
    });
    // not allowed: the step fails and waits for a person, like any step with outside effects
    const refused = await ended(await stepFlow('member'));
    expect([refused.status, refused.errorRaw]).toEqual(['failed', 'plugin_refused:auth.forbidden']);
    const failing = await stepFlow('ops', { fail: true });
    await confirmStep('ops');
    const failed = await ended(failing);
    expect([failed.status, failed.errorRaw]).toEqual(['failed', '执行失败：目标拒绝']);
    // a login the service repeats is masked before it is kept: the step's log is read by the AI too
    const login =
      '测试账号 test01 / ********，单号 TK-20915，提交 479f6f31b3b4b6c3018d85727c86dce888f375ba';
    const said = await ended(await stepFlow('ops', { login: true }, 'status'));
    expect(said.structuredOutput).toEqual({
      text: login,
      structured: { password: '********', build: 20915 },
    });
    const refusedLogin = await ended(await stepFlow('ops', { login: true, fail: true }, 'status'));
    expect(refusedLogin.errorRaw).toBe(`登录失败：${login}`);
    const declining = await stepFlow('ops');
    await confirmStep('ops', false);
    const declined = await ended(declining);
    expect([declined.status, declined.errorRaw]).toEqual([
      'failed',
      'plugin_refused:custom.declined',
    ]);
    await stopSys();
    expect(sysErrors).toEqual([]);
  });

  it('a step cut off with its service is handed over again when it only reads, a few times', async () => {
    const as = { userId: A.userId, workspaceId: A.workspaceId };
    const itemOf = async (flowId: string) => {
      const [run] = await runOf(flowId);
      return withWorkspaceTx(db, as, async (tx) => {
        const [w] = await tx
          .select()
          .from(workItems)
          .where(eq(workItems.singletonKey, `node_run:${run!.id}`));
        return w!;
      });
    };
    /** a cc-sys that takes the step and goes down with it */
    const dies = async () => {
      const [l] = await claimWork(db, {
        kinds: [PLUGIN_STEP],
        limit: 1,
        owner: 'gone',
        leaseSeconds: 1,
      });
      expect(l).toBeDefined();
      await new Promise((r) => setTimeout(r, 1200));
      await reapExpiredLeases(db, { owner: 'reaper' });
    };

    const resumed = await stepFlow('ops', {}, 'status');
    await dies();
    expect((await itemOf(resumed)).status).toBe('queued');
    startSys();
    const run = await ended(resumed);
    expect(run.status).toBe('done');
    expect(run.structuredOutput).toMatchObject({ structured: { id: run.id } });
    expect((await itemOf(resumed)).attempts).toBe(2);
    await stopSys();

    // taken down every time: it stops after CC_PLUGIN_STEP_ATTEMPTS and waits for a person
    const worn = await stepFlow('ops', {}, 'status');
    await dies();
    await dies();
    startSys();
    const lost = await ended(worn);
    expect([lost.status, lost.errorRaw]).toEqual(['failed', 'executor_lost']);

    // a tool that changes something and does not say it may run twice is not run again by itself
    const once = await stepFlow('ops');
    // confirmed with nobody to take it at once, then taken by a cc-sys that goes down with it
    await confirmStep('ops', true, stopSys);
    await dies();
    startSys();
    const stopped = await ended(once);
    // nobody knows whether it got there: that is what it says (docs/10 §12.6)
    expect([stopped.status, stopped.errorRaw]).toEqual(['failed', 'plugin_unsure:测试插件']);
    await stopSys();
  }, 20_000);

  it('a disabled plugin offers nothing; its calls are refused', async () => {
    await ok('owner', 'PUT', `/modules/${ID}/state`, { state: 'disabled' });
    expect(
      ((await ok('ops', 'GET', `/capabilities?project_id=${A.projectId}`)) as CapabilityList).items,
    ).toEqual([]);
    expect((await press('ops', 'deploy', { project_id: A.projectId })).body.code).toBe(
      'module.disabled',
    );
    expect(
      (await call('ops', 'POST', '/craft/rollback/run', { project_id: A.projectId })).body.code,
    ).toBe('module.disabled');
    await ok('owner', 'PUT', `/modules/${ID}/state`, { state: 'enabled' });
  });

  // docs/10 §14.4「停用插件」
  it('停用以前说有几个事项在等，停用以后停在那一步；再启用自己接着做', async () => {
    const waits = async () =>
      (await ok('owner', 'GET', `/modules/${ID}/waits`)) as unknown as ModuleWaits;
    const before = (await waits()).total;
    const flow = await stepFlow('ops', {}, 'status', { kind: 'delivery', ticketId });
    expect(await waits()).toMatchObject({
      total: before + 1,
      items: expect.arrayContaining([
        expect.objectContaining({ ticket_id: ticketId, title: 'x', step: '执行部署', here: true }),
      ]),
    });
    // who may not manage plugins does not learn which tickets use it
    expect((await call('ops', 'GET', `/modules/${ID}/waits`)).status).toBe(403);

    await ok('owner', 'PUT', `/modules/${ID}/state`, { state: 'disabled' });
    startSys();
    const parked = await until(async () => {
      const [r] = await runOf(flow);
      return r?.errorRaw ? r : undefined;
    });
    expect([parked.status, parked.errorRaw]).toEqual(['running', 'plugin_off:测试插件']);
    // it stays there, neither failed nor tried over and over
    await new Promise((r) => setTimeout(r, 500));
    expect((await runOf(flow)).map((r) => r.status)).toEqual(['running']);

    await ok('owner', 'PUT', `/modules/${ID}/state`, { state: 'enabled' });
    const done = await ended(flow);
    expect([done.status, done.errorRaw]).toEqual(['done', null]);
    expect((await waits()).total).toBe(before);
    await stopSys();
  });

  it('重新启用以后轮到人确认：不再说在等插件', async () => {
    await ok('owner', 'PUT', `/modules/${ID}/state`, { state: 'disabled' });
    startSys();
    const flow = await stepFlow('ops', {}, 'deploy', { kind: 'delivery', ticketId });
    await until(async () => (await runOf(flow)).find((r) => r.errorRaw));
    await ok('owner', 'PUT', `/modules/${ID}/state`, { state: 'enabled' });
    const asks = async () =>
      ((await ok('owner', 'GET', `/tickets/${ticketId}/delivery`)) as unknown as DeliveryView)
        .nodes[0]!.asks;
    await confirmStep('ops', true, async () => {
      expect((await runOf(flow)).map((r) => [r.status, r.errorRaw])).toEqual([['running', null]]);
      // the release page says who it waits for, and what the card asks
      expect(await asks()).toEqual({
        plugin: '测试插件',
        title: expect.any(String),
        user_ids: [userId.ops],
      });
    });
    expect((await ended(flow)).status).toBe('done');
    expect(await asks()).toBeNull();
    await stopSys();
  });

  // docs/10 §14.4「插件」
  it('已经收到请求、还没回话：写「不确定」，不自动再做；人看过说做成了就往下走', async () => {
    startSys();
    const flow = await stepFlow('ops', { hang: true }, 'deploy', { kind: 'delivery', ticketId });
    await confirmStep('ops');
    const lost = await ended(flow);
    expect([lost.status, lost.errorRaw]).toEqual(['failed', 'plugin_unsure:测试插件']);
    await new Promise((r) => setTimeout(r, 500));
    expect(await runOf(flow)).toHaveLength(1);

    const url = `/tickets/${ticketId}/delivery/retry`;
    const said = await call('owner', 'POST', url, {
      node_key: 'plugin_deploy',
      already_done: true,
    });
    expect(said.status, JSON.stringify(said.body)).toBe(200);
    // done without another call: this one would hang as the first did
    const last = await until(async () =>
      (await runOf(flow)).find((r) => r.attemptNo === 2 && r.status === 'done'),
    );
    expect(last.errorRaw).toBeNull();
    await stopSys();
    expect(sysErrors).toEqual([]);
  }, 20_000);

  it('已经说了做不成的，不能说「已经做成了」跳过去', async () => {
    startSys();
    const flow = await stepFlow('ops', { fail: true }, 'deploy', { kind: 'delivery', ticketId });
    await confirmStep('ops');
    expect((await ended(flow)).status).toBe('failed');
    const said = await call('owner', 'POST', `/tickets/${ticketId}/delivery/retry`, {
      node_key: 'plugin_deploy',
      already_done: true,
    });
    expect([said.status, said.body.code]).toEqual([409, 'capability.not_unsure']);
    await stopSys();
  });
});
