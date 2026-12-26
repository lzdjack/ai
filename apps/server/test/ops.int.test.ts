// Operations baseline (docs/06 §13.5; 07 Q1): an admin drains an executor, it finishes the step it
// runs, is restarted, and the ticket's flow carries on from the next node without anything failing;
// health numbers with thresholds, and the cc-sys watch that tells admins once an hour per metric.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  RUNNER_PATHS,
  type HeartbeatResponse,
  type OpsMetrics,
  type RunnerList,
  type StepAssignment,
} from '@cloudcraft/core-protocol';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { events } from '../src/db/events.ts';
import {
  nodeRuns,
  notifications,
  roleBindings,
  roles,
  users,
  workItems,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { PLAN_SCHEMA_VERSION, type Plan } from '../src/orchestrator/advance.ts';
import { pgOrchestrator } from '../src/orchestrator/flow.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import {
  OPS_DEFAULTS,
  OPS_WATCH,
  ensureOpsWatch,
  runOpsWatch,
  type OpsSettings,
} from '../src/service/ops-service.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { rpc, runnerKeys } from './runner-rpc.ts';

let t: TestDb;
let db: Db;
let A: Space;
let admin: string;
let member: string;
const { settings } = testAccounts();
// one queued step is already too many (the watch test wants that alert); free disk and memory of this
// machine must not add any
const OPS: OpsSettings = {
  ...OPS_DEFAULTS,
  dataDir: process.cwd(),
  queueMax: 0,
  diskFreeMin: 0,
  memoryFreeMin: 0,
};
let server: ReturnType<typeof buildApp>;

const SEGMENT: Plan = {
  plan_schema_version: PLAN_SCHEMA_VERSION,
  repos: [
    {
      id: 'r1',
      name: 'demo-web',
      clone_url: 'http://git.test/demo-web.git',
      ref: 'main',
      build_command: 'pnpm build',
    },
  ],
  nodes: [
    { key: 'prepare', kind: 'auto', node_kind: 'host_prepare' },
    // two executor steps in a row (an AI step is done by a task, not by the executor: 06 §16.2 D6)
    {
      key: 'verify',
      kind: 'auto',
      node_kind: 'deterministic_verify',
      config: { action: 'replay' },
    },
    { key: 'review', kind: 'human' },
  ],
};

interface Runner {
  id: string;
  secret: string;
}

const asUser = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, fn);

async function call(
  method: 'GET' | 'POST',
  url: string,
  o: { body?: object; runner?: Runner; token?: string } = {},
) {
  const res = await server.inject({
    method,
    url,
    ...(o.body ? { payload: o.body } : {}),
    headers: o.runner
      ? { authorization: `Runner ${o.runner.id}:${o.runner.secret}` }
      : o.token
        ? { authorization: `Bearer ${o.token}` }
        : {},
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function enroll(name: string): Promise<Runner> {
  const { token } = await asUser((tx, ctx) => issueEnrollToken(tx, ctx, { name }));
  const keys = runnerKeys();
  const r = await call('POST', RUNNER_PATHS.registerRunner, {
    body: { enroll_token: token, ...keys.fields },
  });
  expect(r.status).toBe(200);
  return { id: r.body.runner_id as string, secret: keys.secret };
}

const heartbeat = async (r: Runner, freeSlots: number, held: StepAssignment[] = []) => {
  const res = await rpc(server, r, 'heartbeatAndPoll', {
    free_slots: freeSlots,
    leases: held.map((s) => ({ work_item_id: s.work_item_id, lease_token: s.lease_token })),
  });
  expect(res.status).toBe(200);
  return res.body as unknown as HeartbeatResponse;
};

const complete = (r: Runner, s: StepAssignment, output: object = {}) =>
  rpc(server, r, 'completeRoundStep', {
    work_item_id: s.work_item_id,
    lease_token: s.lease_token,
    fence: s.fence,
    outcome: 'done',
    output,
    take_next: true,
  });

const drain = (r: Runner, on: boolean, token = admin) =>
  call('POST', `/v1/workspaces/${A.workspaceId}/runners/${r.id}/drain`, {
    token,
    body: { drain_mode: on },
  });

const runsOf = (flowId: string) =>
  asUser((tx) =>
    tx
      .select({ key: nodeRuns.nodeKey, status: nodeRuns.status, attempt: nodeRuns.attemptNo })
      .from(nodeRuns)
      .where(eq(nodeRuns.flowInstanceId, flowId)),
  );

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  A = await seedSpace(db, 'ops-a');
  admin = signAccessToken(settings, A.userId);
  // a plain member, who may neither drain executors nor see the numbers
  member = await asUser(async (tx, ctx) => {
    const [role] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    const [u] = await db.orm
      .insert(users)
      .values({ email: 'member@ops.test', displayName: 'member' })
      .returning();
    await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
    await insertRow(tx, ctx, roleBindings, {
      userId: u!.id,
      roleId: role!.id,
      scopeType: 'workspace',
    });
    return signAccessToken(settings, u!.id);
  });
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
    ops: OPS,
  });
});

afterAll(async () => {
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('运维底线（Q1）', () => {
  it('排空后重启不打断运行中的单：手上这步照常写回，下一步留在队列，重启、取消排空后接着走', async () => {
    const r = await enroll('upgrade-me');
    const flowId = await asUser((tx, ctx) =>
      pgOrchestrator.startFlow(tx, ctx, { projectId: A.projectId, kind: 'round', plan: SEGMENT }),
    );
    const [prep] = (await heartbeat(r, 1)).assigned.filter((s) => s.flow_instance_id === flowId);
    expect(prep).toMatchObject({ node_key: 'prepare' });

    // an admin drains it mid-step: the list says one step is still running, so not yet
    const on = await drain(r, true);
    expect(on).toMatchObject({ status: 200, body: { drain_mode: true, running_steps: 1 } });
    expect(on.body).toMatchObject({
      running: [{ title: expect.any(String) }],
      drain: { by: expect.any(String), at: expect.any(String) },
    });
    const hb = await heartbeat(r, 1, [prep!]);
    expect(hb).toMatchObject({ lost: [], assigned: [], drain_mode: true });

    // the running step is written back as usual, but nothing more is handed over
    const done = await complete(r, prep!);
    expect(done).toMatchObject({ status: 200, body: { accepted: true } });
    expect(done.body.next).toBeUndefined();
    const list = await call('GET', `/v1/workspaces/${A.workspaceId}/runners`, { token: admin });
    const me = (list.body as unknown as RunnerList).items.find((x) => x.id === r.id);
    expect(me).toMatchObject({ drain_mode: true, running_steps: 0, online: true });

    // restarted (same credentials, nothing held): still drained, still handed nothing; the next
    // node is open and its step waits in the queue
    expect((await heartbeat(r, 1)).assigned).toEqual([]);
    expect(await runsOf(flowId)).toEqual(
      expect.arrayContaining([
        { key: 'prepare', status: 'done', attempt: 1 },
        { key: 'verify', status: 'running', attempt: 1 },
      ]),
    );

    // drain off: the flow goes on from the next node, first attempt, nothing failed or re-run
    expect(await drain(r, false)).toMatchObject({
      status: 200,
      body: { drain_mode: false, drain: null },
    });
    const back = await heartbeat(r, 1);
    expect(back.drain_mode).toBeUndefined();
    expect(back.assigned).toEqual([
      expect.objectContaining({ node_key: 'verify', flow_instance_id: flowId, attempt_no: 1 }),
    ]);
    const runs = await runsOf(flowId);
    expect(runs.filter((x) => x.key === 'prepare')).toEqual([
      { key: 'prepare', status: 'done', attempt: 1 },
    ]);
    expect(runs.some((x) => x.status === 'failed' || x.status === 'cancelled')).toBe(false);

    // both switches are in the operation log, by the admin
    const changes = await asUser((tx) =>
      tx
        .select()
        .from(events)
        .where(and(eq(events.entityType, 'runners'), eq(events.entityId, r.id))),
    );
    expect(
      changes.filter((e) => e.actionKind === 'update' && e.actorUserId === A.userId),
    ).toHaveLength(2);
  });

  it('只有能管理空间的人能排空执行器、看运维数字', async () => {
    const r = await enroll('not-yours');
    expect(await drain(r, true, member)).toMatchObject({
      status: 403,
      body: { code: 'auth.forbidden' },
    });
    const m = await call('GET', `/v1/workspaces/${A.workspaceId}/ops/metrics`, { token: member });
    expect(m.status).toBe(403);
    const missing = await call(
      'POST',
      `/v1/workspaces/${A.workspaceId}/runners/${crypto.randomUUID()}/drain`,
      { token: admin, body: { drain_mode: true } },
    );
    expect(missing).toMatchObject({ status: 404, body: { code: 'runner.not_found' } });
  });

  it('运维数字带阈值；cc-sys 巡检超阈值时提醒管理员，同一项一小时只提醒一次', async () => {
    // a step nobody takes
    await asUser((tx, ctx) =>
      pgOrchestrator.startFlow(tx, ctx, { projectId: A.projectId, kind: 'round', plan: SEGMENT }),
    );
    const res = await call('GET', `/v1/workspaces/${A.workspaceId}/ops/metrics`, { token: admin });
    expect(res.status).toBe(200);
    const items = (res.body as unknown as OpsMetrics).items;
    const q = items.find((m) => m.key === 'queue_length')!;
    expect(q.value).toBeGreaterThan(0);
    expect(q).toMatchObject({ threshold: 0, over: true, unit: 'count', samples: null });
    // no collecting connector, too few replays to judge a rate
    expect(items.find((m) => m.key === 'collect_age')).toMatchObject({ value: null, over: false });
    expect(items.find((m) => m.key === 'replay_pass_rate')).toMatchObject({
      value: null,
      samples: expect.any(Number),
    });

    const alerts = () =>
      asUser((tx) =>
        tx
          .select()
          .from(notifications)
          .where(and(eq(notifications.userId, A.userId), eq(notifications.eventType, 'ops.alert'))),
      );
    await ensureOpsWatch(db);
    await runOpsWatch(db, OPS, 'test');
    const first = await alerts();
    expect(first.map((n) => n.dedupeKey)).toContain(
      `ops:queue_length:${new Date().toISOString().slice(0, 13)}`,
    );
    // the next look is queued for later, one per workspace; a second run within the hour adds nothing
    const watch = await asUser((tx) =>
      tx.select().from(workItems).where(eq(workItems.kind, OPS_WATCH)),
    );
    expect(watch.filter((w) => w.status === 'queued')).toHaveLength(1);
    expect(watch.find((w) => w.status === 'queued')!.runAfter.getTime()).toBeGreaterThan(
      Date.now(),
    );
    await asUser((tx) =>
      tx
        .update(workItems)
        .set({ runAfter: sql`now()` })
        .where(eq(workItems.kind, OPS_WATCH)),
    );
    await ensureOpsWatch(db);
    await runOpsWatch(db, OPS, 'test');
    expect(await alerts()).toHaveLength(first.length);
  });

  it('备份过期提醒：没填就不查；没成功过、太久没成功都提醒，一天一次；都正常就不提醒', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-backups-'));
    const watch = async (backup: OpsSettings['backup']) => {
      await asUser((tx) => tx.delete(notifications).where(eq(notifications.userId, A.userId)));
      for (let i = 0; i < 2; i += 1) {
        await ensureOpsWatch(db);
        await asUser((tx) =>
          tx
            .update(workItems)
            .set({ runAfter: sql`now()` })
            .where(eq(workItems.kind, OPS_WATCH)),
        );
        await runOpsWatch(db, { ...OPS, queueMax: 1000, backup }, 'test');
      }
      const rows = await asUser((tx) =>
        tx.select().from(notifications).where(eq(notifications.eventType, 'ops.alert')),
      );
      return rows.map((n) => `${n.dedupeKey!.split(':')[1]} ${n.body}`).sort();
    };
    const limits = { dir, maxHours: 3, copyMaxHours: 24, drillMaxDays: 8 };
    try {
      expect(await watch({ dir })).toEqual([]);
      expect(await watch(limits)).toEqual([
        'backup_age 还没有成功过，超过 3 小时就提醒。',
        'backup_copy_age 还没有成功过，超过 24 小时就提醒。',
        'backup_drill_age 还没有成功过，超过 8 天就提醒。',
      ]);

      const put = (file: string, hoursAgo: number) => {
        const f = path.join(dir, file);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, '');
        const at = new Date(Date.now() - hoursAgo * 3600_000);
        fs.utimesSync(f, at, at);
      };
      put('2026-12-26T12-00-00-000Z/manifest.json', 5);
      // a half-written one does not count
      put('.2026-12-26T17-00-00-000Z.part/manifest.json', 0);
      put('.copied', 72);
      put('.drilled', 24);
      expect(await watch(limits)).toEqual([
        'backup_age 上一次成功是 5 小时前，超过 3 小时就提醒。',
        'backup_copy_age 上一次成功是 3 天前，超过 24 小时就提醒。',
      ]);

      put('2026-12-26T17-00-00-000Z/manifest.json', 0);
      put('.copied', 1);
      expect(await watch(limits)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
