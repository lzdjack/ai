// RunnerTransport on cc-app (docs/06 §2.12, §5.3a; 07 E1): enrollment, handing out sandbox steps
// with leases, write-back guarded by lease token + fence, and cc-sys reclaiming expired leases.
import crypto from 'node:crypto';
import {
  RUNNER_CLOSE,
  RUNNER_FRAME_LIMIT,
  RUNNER_PATHS,
  type HeartbeatResponse,
  type IsolationTier,
  type StepAssignment,
} from '@cloudcraft/core-protocol';
import { and, asc, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  changeStream,
  flowInstances,
  nodeRuns,
  projects,
  rounds,
  runnerKeys as runnerKeys_,
  runners,
  tickets,
  users,
  workItems,
} from '../src/db/schema/index.ts';
import { createWorkspace, insertRow, updateRow } from '../src/db/write.ts';
import { PLAN_SCHEMA_VERSION, type Plan } from '../src/orchestrator/advance.ts';
import { pgOrchestrator } from '../src/orchestrator/flow.ts';
import { ModelProxyError, type ModelProxy } from '../src/service/model-proxy.ts';
import { createThisComputer, revokeRunner } from '../src/service/runner-admin-service.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { startSysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { attest, openTunnel, rememberAttestKey, rpc, runnerKeys } from './runner-rpc.ts';

let t: TestDb;
let db: Db;
let A: Space;
let B: Space;
// short leases so expiry can be watched
const app = () =>
  buildApp({
    db,
    runner: { leaseSeconds: 2, pollMs: 100 },
    accounts: testAccounts().settings,
    sources: testSources(),
  });
let server: ReturnType<typeof app>;

const PLAN: Plan = {
  plan_schema_version: PLAN_SCHEMA_VERSION,
  repos: [
    {
      id: 'r1',
      name: 'demo-lib',
      clone_url: 'http://git.test/demo-lib.git',
      ref: 'main',
      build_command: 'pnpm build',
    },
    {
      id: 'r2',
      name: 'demo-web',
      clone_url: 'http://git.test/demo-web.git',
      ref: 'main',
      build_command: 'pnpm build',
    },
  ],
  nodes: [
    {
      key: 'trial_build',
      kind: 'auto',
      node_kind: 'deterministic_verify',
      config: { action: 'trial_build' },
    },
    { key: 'review', kind: 'human' },
  ],
};

interface Runner {
  id: string;
  secret: string;
  attestKey: crypto.KeyObject;
}

const asUser = <T>(s: Space, fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: s.userId, workspaceId: s.workspaceId }, fn);

async function post(path: string, body: unknown, r?: Runner) {
  const res = await server.inject({
    method: 'POST',
    url: path,
    payload: body as object,
    headers: r ? { authorization: `Runner ${r.id}:${r.secret}` } : {},
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function enroll(s: Space, name: string): Promise<Runner> {
  const { token } = await asUser(s, (tx, ctx) => issueEnrollToken(tx, ctx, { name }));
  const keys = runnerKeys();
  const r = await post(RUNNER_PATHS.registerRunner, { enroll_token: token, ...keys.fields });
  expect(r.status).toBe(200);
  return { id: r.body.runner_id as string, secret: keys.secret, attestKey: keys.attestKey };
}

const heartbeat = async (r: Runner, freeSlots: number, held: StepAssignment[] = []) => {
  const res = await rpc(server, r, 'heartbeatAndPoll', {
    free_slots: freeSlots,
    leases: held.map((s) => ({ work_item_id: s.work_item_id, lease_token: s.lease_token })),
  });
  expect(res.status).toBe(200);
  return res.body as unknown as HeartbeatResponse;
};

const complete = (
  r: Runner,
  s: StepAssignment,
  o: Partial<{ fence: number; output: object }> = {},
) =>
  rpc(server, r, 'completeRoundStep', {
    work_item_id: s.work_item_id,
    lease_token: s.lease_token,
    fence: o.fence ?? s.fence,
    outcome: 'done',
    output: o.output ?? { builds: [{ repo: 'demo-web', ok: true }] },
  });

const startFlow = (s: Space, plan: Plan = PLAN) =>
  asUser(s, (tx, ctx) =>
    pgOrchestrator.startFlow(tx, ctx, { projectId: s.projectId, kind: 'round', plan }),
  );

const runsOf = (s: Space, flowId: string) =>
  asUser(s, (tx) =>
    tx
      .select()
      .from(nodeRuns)
      .where(eq(nodeRuns.flowInstanceId, flowId))
      .orderBy(asc(nodeRuns.createdAt)),
  );

async function waitFor<T>(
  what: string,
  fn: () => Promise<T | null | undefined | false>,
  ms = 10_000,
) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  server = app();
  // the fixture flows only have run_node work (no node_kind): runners must not see it
  A = await seedSpace(db, 'run-a');
  B = await seedSpace(db, 'run-b');
}, 60_000);

afterAll(async () => {
  await server?.close();
  await db?.close();
  await t?.drop();
});

// the admin page's 数据加密 executor list reads again on these
const encryptionChanges = (s: Space, runnerId: string) =>
  asUser(s, (tx) =>
    tx
      .select({ id: changeStream.entityId })
      .from(changeStream)
      .where(and(eq(changeStream.entity, 'encryption'), eq(changeStream.entityId, runnerId))),
  ).then((xs) => xs.length);

describe('执行器协议（RunnerTransport）', () => {
  it('一次性令牌注册：只能用一次，换来的长期密钥才能领活；注册成功后台不刷新就看得到', async () => {
    const { runnerId, token } = await asUser(A, (tx, ctx) =>
      issueEnrollToken(tx, ctx, { name: 'once' }),
    );
    const keys = runnerKeys();
    const body = { enroll_token: token, ...keys.fields };
    // no attest key, or not an Ed25519 one: refused before the token is used
    const noAttest = { ...body, attest_public_key: undefined };
    expect((await post(RUNNER_PATHS.registerRunner, noAttest)).status).toBe(400);
    const wrongKind = { ...body, attest_public_key: keys.execPublic };
    expect(await post(RUNNER_PATHS.registerRunner, wrongKind)).toMatchObject({
      status: 400,
      body: { code: 'runner.bad_key' },
    });
    expect(await encryptionChanges(A, runnerId)).toBe(0);
    expect((await post(RUNNER_PATHS.registerRunner, body)).status).toBe(200);
    expect(await encryptionChanges(A, runnerId)).toBe(1);
    const again = await post(RUNNER_PATHS.registerRunner, body);
    expect(again).toMatchObject({ status: 401, body: { code: 'runner.unauthorized' } });
    const r = await enroll(A, 'r');
    expect(
      (
        await rpc(server, { ...r, secret: 'wrong' }, 'heartbeatAndPoll', {
          free_slots: 0,
          leases: [],
        })
      ).status,
    ).toBe(401);
    expect((await heartbeat(r, 1)).assigned).toEqual([]); // fixture work is not sandbox work
  });

  it('领活、续租、写回：写回带错 fence 被拒，对的 fence 和推进函数一起提交', async () => {
    const r = await enroll(A, 'builder');
    const flowId = await startFlow(A);
    const [step] = (await heartbeat(r, 2)).assigned;
    expect(step).toMatchObject({
      node_key: 'trial_build',
      node_kind: 'deterministic_verify',
      config: { action: 'trial_build' },
      repos: PLAN.repos,
      repo_id: null,
    });
    expect((await runsOf(A, flowId))[0]!.executorId).toBe(r.id);

    // renewing a held lease keeps it; nothing new while no slot is free
    expect(await heartbeat(r, 0, [step!])).toMatchObject({ lost: [], assigned: [] });

    expect(await complete(r, step!, { fence: step!.fence - 1 })).toMatchObject({
      status: 409,
      body: { code: 'runner.lease_lost' },
    });
    expect((await complete(r, step!, { output: { x: 'y'.repeat(20_000) } })).status).toBe(413);
    expect(await complete(r, step!)).toMatchObject({ status: 200, body: { accepted: true } });
    const runs = await runsOf(A, flowId);
    expect(runs.map((x) => `${x.nodeKey}:${x.status}`)).toEqual([
      'trial_build:done',
      'review:waiting_human',
    ]);
    expect(runs[0]!.structuredOutput).toEqual({ builds: [{ repo: 'demo-web', ok: true }] });
    // the same result again is refused: the lease is finished
    expect((await complete(r, step!)).status).toBe(409);
  });

  it('执行器失联：租约过期后 cc-sys 回收，换一台执行器接着做，旧执行器的写回被拒', async () => {
    const r1 = await enroll(A, 'dies');
    const r2 = await enroll(A, 'takes-over');
    const flowId = await startFlow(A);
    const [step1] = (await heartbeat(r1, 1)).assigned;
    expect(step1).toBeDefined();
    // r1 goes silent; cc-sys reaps the expired lease (no external change in flight: back to the queue)
    const sys = startSysLoop(db, { reapIntervalMs: 200 });
    const step2 = await waitFor(
      'the step to be handed out again',
      async () => (await heartbeat(r2, 1)).assigned[0],
    );
    await sys.stop();
    expect(step2.node_run_id).toBe(step1!.node_run_id); // same node run resumes, no new attempt
    expect(step2.fence).toBeGreaterThan(step1!.fence);

    expect((await heartbeat(r1, 0, [step1!])).lost).toEqual([step1!.work_item_id]);
    expect((await complete(r1, step1!)).status).toBe(409);
    expect((await complete(r2, step2)).status).toBe(200);
    expect((await runsOf(A, flowId)).map((x) => `${x.nodeKey}#${x.attemptNo}:${x.status}`)).toEqual(
      ['trial_build#1:done', 'review#1:waiting_human'],
    );
    expect((await runsOf(A, flowId))[0]!.executorId).toBe(r2.id);
  });

  it('执行器失联到了上限：没到就回队列从检查点续跑，到了就失败、停住等人；没编上限的步骤照旧一直回队列', async () => {
    const r = await enroll(A, 'keeps-dying');
    const sys = startSysLoop(db, { reapIntervalMs: 200 });
    const take = () =>
      waitFor('the step to be handed out', async () => (await heartbeat(r, 1)).assigned[0]);
    const plan = (auto_retry?: number): Plan => ({
      ...PLAN,
      nodes: [
        {
          ...PLAN.nodes[0]!,
          hold_on_fail: true,
          ...(auto_retry === undefined ? {} : { auto_retry }),
        },
        PLAN.nodes[1]!,
      ],
    });
    try {
      const flowId = await startFlow(A, plan(1));
      const first = await take();
      const second = await take();
      expect(second.node_run_id).toBe(first.node_run_id);
      // the second executor is lost as well: the step fails, the flow waits for a person
      const run = await waitFor('the step to fail', async () => {
        const [x] = await runsOf(A, flowId);
        return x?.status === 'failed' && x;
      });
      expect([run.attemptNo, run.errorRaw]).toEqual([1, 'executor_lost']);
      expect((await runsOf(A, flowId)).length).toBe(1);
      const [flow] = await asUser(A, (tx) =>
        tx.select().from(flowInstances).where(eq(flowInstances.id, flowId)),
      );
      expect(flow!.status).toBe('running');
      expect((await complete(r, second)).status).toBe(409);

      // a person sends it on: a new attempt, handed out as often again
      await asUser(A, (tx, ctx) =>
        pgOrchestrator.signal(tx, ctx, flowId, { type: 'rework', toNodeKey: 'trial_build' }),
      );
      await take();
      const back = await take();
      expect(back.attempt_no).toBe(2);
      expect((await complete(r, back)).status).toBe(200);

      const old = await startFlow(A, plan());
      for (let i = 0; i < 3; i++) await take();
      await complete(r, await take());
      expect((await runsOf(A, old))[0]!.status).toBe('done');
    } finally {
      await sys.stop();
    }
  }, 60_000);

  it('隔离与排空：别的空间的执行器领不到这里的活，排空中的执行器不接新活', async () => {
    const rb = await enroll(B, 'other-space');
    const ra = await enroll(A, 'draining');
    await asUser(A, (tx, ctx) => updateRow(tx, ctx, runners, ra.id, { drainMode: true }));
    await startFlow(A);
    expect((await heartbeat(rb, 4)).assigned).toEqual([]);
    expect((await heartbeat(ra, 4)).assigned).toEqual([]);
    const queued = await asUser(A, (tx) =>
      tx.select().from(workItems).where(eq(workItems.status, 'queued')),
    );
    expect(queued.some((w) => w.kind === 'bot_step')).toBe(true);
    // flows of B are untouched by all of this
    const flowsB = await asUser(B, (tx) => tx.select().from(flowInstances));
    expect(flowsB).toHaveLength(1);
  });

  it('按风险匹配隔离等级：单以前交付过 L2，只派给隔离够强的执行器，并记下实际等级', async () => {
    const host = (isolation: IsolationTier) => ({
      os: 'macOS',
      arch: 'arm64',
      cpus: 4,
      memory_gb: 8,
      cpu_used: 0,
      memory_used: null,
      slots: 2,
      isolation,
      version: 'test',
      engine: null,
    });
    const beat = async (r: Runner, isolation: IsolationTier) => {
      const res = await rpc(server, r, 'heartbeatAndPoll', {
        free_slots: 4,
        leases: [],
        host: host(isolation),
      });
      expect(res.status).toBe(200);
      return (res.body as unknown as HeartbeatResponse).assigned;
    };
    const plain = await enroll(A, 'plain-process');
    const fenced = await enroll(A, 'sandbox-exec');
    // a ticket whose earlier round was delivered at L2; its next round is a flow of the ticket
    const roundOf = async (level: 'L0' | 'L2') => {
      const flowId = await startFlow(A);
      await asUser(A, async (tx, ctx) => {
        const tk = await insertRow(tx, ctx, tickets, { projectId: A.projectId, title: level });
        await insertRow(tx, ctx, rounds, {
          projectId: A.projectId,
          ticketId: tk.id,
          roundNo: 1,
          status: 'delivered',
          riskLevel: level,
        });
        await updateRow(tx, ctx, flowInstances, flowId, { ticketId: tk.id });
      });
      return flowId;
    };
    const su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    // the round waited its turn: offer it again now
    const due = (flowId: string) =>
      su.query(
        `update work_items set run_after = now() where status = 'queued' and payload->>'flow_instance_id' = $1`,
        [flowId],
      );
    try {
      const low = await roundOf('L0');
      const high = await roundOf('L2');
      // a plain host process takes the L0 ticket's round, not the L2 one's
      const toPlain = await beat(plain, 'process');
      expect(toPlain.some((s) => s.flow_instance_id === low)).toBe(true);
      expect(toPlain.some((s) => s.flow_instance_id === high)).toBe(false);
      await due(high);
      const toFenced = await beat(fenced, 'process_sandboxed');
      const step = toFenced.find((s) => s.flow_instance_id === high);
      expect(step).toBeDefined();
      const runs = await runsOf(A, high);
      expect(runs.find((x) => x.id === step!.node_run_id)!.isolationTier).toBe('process_sandboxed');
      expect((await runsOf(A, low))[0]!.isolationTier).toBe('process');

      // the project asks for containers at L2: sandbox-exec is not enough any more
      await asUser(A, (tx, ctx) =>
        updateRow(tx, ctx, projects, A.projectId, {
          riskRules: { isolation: { L2: 'container' } },
        }),
      );
      const higher = await roundOf('L2');
      expect(
        (await beat(fenced, 'process_sandboxed')).some((s) => s.flow_instance_id === higher),
      ).toBe(false);
      await due(higher);
      expect((await beat(fenced, 'container')).some((s) => s.flow_instance_id === higher)).toBe(
        true,
      );
    } finally {
      await asUser(A, (tx, ctx) => updateRow(tx, ctx, projects, A.projectId, { riskRules: {} }));
      await su.end();
    }
  });

  it('一段执行节点留在同一台执行器：写回时要下一步，就在同一事务里把它租给自己；排空中不给', async () => {
    const plan: Plan = {
      plan_schema_version: PLAN_SCHEMA_VERSION,
      repos: PLAN.repos,
      nodes: [
        { key: 'prepare', kind: 'auto', node_kind: 'host_prepare' },
        // executor steps in a row (an AI step is done by a task, not by the executor: 06 §16.2 D6)
        {
          key: 'check',
          kind: 'auto',
          node_kind: 'deterministic_verify',
          config: { action: 'replay' },
        },
        {
          key: 'verify',
          kind: 'auto',
          node_kind: 'deterministic_verify',
          config: { action: 'replay' },
        },
        { key: 'review', kind: 'human' },
      ],
    };
    // a space of its own: earlier tests leave sandbox work queued in A
    const C = await seedSpace(db, 'run-c');
    const r = await enroll(C, 'segment');
    const other = await enroll(C, 'bystander');
    const flowId = await asUser(C, (tx, ctx) =>
      pgOrchestrator.startFlow(tx, ctx, { projectId: C.projectId, kind: 'round', plan }),
    );
    const [prep] = (await heartbeat(r, 1)).assigned;
    expect(prep).toMatchObject({ node_key: 'prepare', flow_instance_id: flowId });

    const done1 = await rpc(server, r, 'completeRoundStep', {
      work_item_id: prep!.work_item_id,
      lease_token: prep!.lease_token,
      fence: prep!.fence,
      outcome: 'done',
      output: {},
      take_next: true,
    });
    const fix = (done1.body as { next?: StepAssignment }).next;
    expect(fix).toMatchObject({
      node_key: 'check',
      node_kind: 'deterministic_verify',
      flow_instance_id: flowId,
    });
    // already leased to r: nobody else gets it, and r can renew it
    expect((await heartbeat(other, 4)).assigned).toEqual([]);
    expect((await heartbeat(r, 0, [fix!])).lost).toEqual([]);

    // a draining runner finishes its step but is handed nothing more
    await asUser(C, (tx, ctx) => updateRow(tx, ctx, runners, r.id, { drainMode: true }));
    const done2 = await rpc(server, r, 'completeRoundStep', {
      work_item_id: fix!.work_item_id,
      lease_token: fix!.lease_token,
      fence: fix!.fence,
      outcome: 'done',
      output: {},
      take_next: true,
    });
    expect(done2).toMatchObject({ status: 200, body: { accepted: true } });
    expect((done2.body as { next?: unknown }).next).toBeUndefined();
    expect((await heartbeat(other, 4)).assigned.map((x) => x.node_key)).toEqual(['verify']);
  });
});

describe('远程执行器：隧道、吊销、轮换、签名（M3l）', () => {
  it('隧道：不说 hello 或密钥不对的连接被关；超过 64KB 的帧被断开', async () => {
    const r = await enroll(A, 'tunnel');
    expect(await openTunnel(server, { ...r, secret: 'cc_run_key_wrong_secret_x' })).toEqual({
      refused: RUNNER_CLOSE.unauthorized,
    });
    const t = await openTunnel(server, r);
    if ('refused' in t) throw new Error('refused');
    t.ws.send(
      JSON.stringify({ id: 1, method: 'heartbeatAndPoll', body: 'x'.repeat(RUNNER_FRAME_LIMIT) }),
    );
    expect(await t.closed).toBe(1009);
    // the same call that fits is answered
    expect((await rpc(server, r, 'heartbeatAndPoll', { free_slots: 0, leases: [] })).status).toBe(
      200,
    );
  });

  it('解绑：连着的隧道当场断开（4403），旧密钥再也连不上', async () => {
    const r = await enroll(A, 'unbound');
    const t = await openTunnel(server, r);
    if ('refused' in t) throw new Error('refused');
    const [row] = await asUser(A, (tx) => tx.select().from(runners).where(eq(runners.id, r.id)));
    const at = Date.now();
    await revokeRunner(db, A.userId, A.workspaceId, r.id, { rev: row!.rev });
    expect(await encryptionChanges(A, r.id)).toBe(2); // registered, then revoked
    expect(await t.closed).toBe(RUNNER_CLOSE.revoked);
    expect(Date.now() - at).toBeLessThan(2000);
    expect(await openTunnel(server, r)).toEqual({ refused: RUNNER_CLOSE.unauthorized });
  });

  it('签名对不上的结果被拒、不生效；签名对的才写回', async () => {
    const r = await enroll(A, 'signer');
    const flowId = await startFlow(A);
    // steps other tests left queued may come too
    const step = (await heartbeat(r, 8)).assigned.find((x) => x.flow_instance_id === flowId);
    const result = {
      work_item_id: step!.work_item_id,
      lease_token: step!.lease_token,
      fence: step!.fence,
      outcome: 'done' as const,
      output: { builds: [{ repo: 'demo-web', ok: true }] },
    };
    // someone else's key; a result changed after it was signed
    const other = crypto.generateKeyPairSync('ed25519').privateKey;
    const forged = await rpc(server, r, 'completeRoundStep', attest(other, result));
    expect(forged).toMatchObject({ status: 400, body: { code: 'runner.bad_signature' } });
    const tampered = { ...attest(r.attestKey, result), output: { builds: [] } };
    expect((await rpc(server, r, 'completeRoundStep', tampered)).body).toMatchObject({
      code: 'runner.bad_signature',
    });
    expect((await runsOf(A, flowId))[0]!.status).toBe('running');
    expect((await rpc(server, r, 'completeRoundStep', attest(r.attestKey, result))).status).toBe(
      200,
    );
    expect((await runsOf(A, flowId))[0]!.status).toBe('done');
  });

  it('密钥到期：不再派新活，空闲时要求轮换；换完旧密钥和旧签名都失效，新的接着领活', async () => {
    const r = await enroll(A, 'rotator');
    const flowId = await startFlow(A);
    const su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    await su.query(
      `update runner_keys set created_at = now() - interval '91 days' where runner_id = $1`,
      [r.id],
    );
    await su.end();
    const due = await heartbeat(r, 1);
    expect(due).toMatchObject({ assigned: [], rotate_keys: true });

    const next = runnerKeys();
    const rotated = await rpc(server, r, 'rotateKeys', {
      exec_public_key: next.execPublic,
      attest_public_key: next.fields.attest_public_key,
      secret_sha256: next.fields.secret_sha256,
    });
    expect(rotated).toMatchObject({ status: 200, body: { epoch: 2 } });
    const keys = await asUser(A, (tx) =>
      tx.select().from(runnerKeys_).where(eq(runnerKeys_.runnerId, r.id)),
    );
    expect(keys.map((k) => [k.keyRole, k.epoch, k.status, k.revokedReason]).sort()).toEqual([
      ['attest', 1, 'revoked', 'rotated'],
      ['attest', 2, 'active', null],
      ['bot_exec', 1, 'revoked', 'rotated'],
      ['bot_exec', 2, 'active', null],
    ]);

    expect((await rpc(server, r, 'heartbeatAndPoll', { free_slots: 0, leases: [] })).status).toBe(
      401,
    );
    const r2: Runner = { id: r.id, secret: next.secret, attestKey: next.attestKey };
    rememberAttestKey(next.secret, next.attestKey);
    const step = (await heartbeat(r2, 8)).assigned.find((x) => x.flow_instance_id === flowId);
    expect(step).toBeDefined();
    const result = {
      work_item_id: step!.work_item_id,
      lease_token: step!.lease_token,
      fence: step!.fence,
      outcome: 'done' as const,
      output: {},
    };
    expect((await rpc(server, r2, 'completeRoundStep', attest(r.attestKey, result))).status).toBe(
      400,
    );
    expect(
      (await rpc(server, r2, 'completeRoundStep', attest(next.attestKey, result))).status,
    ).toBe(200);
  });
});

describe('PC 客户端里的本机执行器（M3j）', () => {
  /** a personal space as signing up makes one, with a round waiting for an executor */
  async function personalSpace(slug: string): Promise<Space> {
    const [user] = await db.orm
      .insert(users)
      .values({ email: `${slug}@test.local`, displayName: slug })
      .returning();
    const { workspaceId, projectId } = await db.orm.transaction(async (tx) => {
      const ctx = await createWorkspace(tx, user!.id, { kind: 'personal', slug, name: slug });
      const p = await insertRow(tx, ctx, projects, { name: `${slug} project`, slug: 'main' });
      return { workspaceId: ctx.workspaceId, projectId: p.id };
    });
    const s = { userId: user!.id, workspaceId, projectId, flowId: '' };
    return { ...s, flowId: await startFlow(s) };
  }
  async function register(token: string): Promise<Runner> {
    const keys = runnerKeys();
    const r = await post(RUNNER_PATHS.registerRunner, { enroll_token: token, ...keys.fields });
    expect(r.status).toBe(200);
    return { id: r.body.runner_id as string, secret: keys.secret, attestKey: keys.attestKey };
  }

  it('「使用这台电脑」只在个人空间：登记成本人的个人执行器，接个人空间的单；个人执行器不接团队空间的单', async () => {
    const team = await seedSpace(db, 'pc-team');
    const thisComputer = (s: Space) =>
      createThisComputer(db, s.userId, s.workspaceId, { name: '我的 MacBook', role: 'bot' });
    await expect(thisComputer(team)).rejects.toMatchObject({
      status: 409,
      code: 'runner.personal_space_only',
    });

    const me = await personalSpace('pc-me');
    const made = await thisComputer(me);
    expect(made.runner).toMatchObject({ name: '我的 MacBook', roles: ['bot'] });
    const [row] = await asUser(me, (tx) =>
      tx.select().from(runners).where(eq(runners.id, made.runner.id)),
    );
    expect(row).toMatchObject({ scope: 'personal', ownerUserId: me.userId });
    const mine = await register(made.token);
    const [step] = (await heartbeat(mine, 2)).assigned;
    expect(step?.flow_instance_id).toBe(me.flowId);
    expect(await complete(mine, step!)).toMatchObject({ status: 200 });

    // a personal executor that somehow belongs to a team space claims nothing there
    const { token } = await asUser(team, (tx, ctx) =>
      issueEnrollToken(tx, ctx, { name: 'stray', personalOf: team.userId }),
    );
    const stray = await register(token);
    await startFlow(team);
    expect((await heartbeat(stray, 2)).assigned).toEqual([]);
  });

  it('模型轮次经服务器：拿着这一步的租约才开得出来，没配模型如实报；收尾交回用量', async () => {
    const opened: { token: string; o: object }[] = [];
    let noModel = false;
    const proxy: ModelProxy = {
      info: () => Promise.reject(new Error('not used')),
      try: () => Promise.reject(new Error('not used')),
      openRound: async (token, o) => {
        if (noModel) throw new ModelProxyError('/rounds', 409);
        opened.push({ token, o });
        return { api: 'openai-responses', model: 'server-model' };
      },
      closeRound: async () => ({
        requests: 2,
        failed: 0,
        ms: 900,
        input: 120,
        output: 30,
        cacheRead: 0,
      }),
    };
    const withProxy = buildApp({
      db,
      runner: { leaseSeconds: 30, pollMs: 100 },
      accounts: testAccounts().settings,
      sources: testSources(),
      modelProxy: proxy,
    });
    await withProxy.ready();
    try {
      const me = await personalSpace('pc-model');
      const made = await createThisComputer(db, me.userId, me.workspaceId, {
        name: 'pc',
        role: 'bot',
      });
      const r = await register(made.token);
      const [step] = (await heartbeat(r, 1)).assigned;
      const held = {
        work_item_id: step!.work_item_id,
        lease_token: step!.lease_token,
        fence: step!.fence,
      };
      const token = 'a'.repeat(64);
      const open = (lease: typeof held) =>
        rpc(withProxy, r, 'openModelRound', { ...lease, token, max_requests: 5, max_tokens: null });

      expect(await open({ ...held, lease_token: crypto.randomUUID() })).toMatchObject({
        status: 409,
        body: { code: 'runner.lease_lost' },
      });
      expect(opened).toEqual([]);
      expect(await open(held)).toMatchObject({
        status: 200,
        body: { api: 'openai-responses', model: 'server-model' },
      });
      expect(opened).toEqual([{ token, o: { max_requests: 5, max_tokens: null } }]);
      noModel = true;
      expect(await open(held)).toMatchObject({
        status: 409,
        body: { code: 'model.not_available' },
      });
      expect(await rpc(withProxy, r, 'closeModelRound', { token })).toMatchObject({
        status: 200,
        body: { requests: 2, input: 120, output: 30 },
      });
    } finally {
      await withProxy.close();
    }
  });
});
