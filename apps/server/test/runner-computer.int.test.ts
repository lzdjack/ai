// 团队执行器上的 AI 同事电脑（docs/06 §16.2 D4、§16.8「设计（AC8c）」）：
// 1. 控制面与选电脑（假执行器隧道，不挑 Docker）：
//    - 团队修单执行器默认带 computer 角色；无可用运行时拒勾选；管理员可改并发上限与开关
//    - 本人电脑在线优先用本人电脑；本人电脑离线自动切到团队执行器个人电脑，并给 AI 带来换电脑提示
//    - 托管模式下团队执行器只跑本空间任务，不受试点白名单拦；本机代码目录任务仍在本人电脑
//    - 首次选空位最多的执行器并记进 runner_id 固定绑定；该执行器离线时等它回来（报 computer.runner_offline），
//      不换机重建，也不阻塞其他执行器上的排队电脑
//    - 管理员解绑执行器时，它上面所有成员（跨 owner）的电脑一起回收并断开
// 2. 真实 Docker 端到端（本机无 Docker 时跳过；设 CC_TEST_DOCKER_RUNTIME=kata 或 auto 可在 Windows WSL 实测 Kata）：
//    - 起真实的 apps/bot-executor/src/main.ts，服务端 provider=null（不开服务端电脑），经执行器出站隧道开关个人电脑
//      和任务工作区；电脑经网关桥连回、经出网桥走服务端出口代理（占位符在服务端换真值、真密钥不落执行器、云元数据拦下）
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  RUNNER_PATHS,
  type ComputerIsolation,
  type RunnerEnrollment,
  type RunnerHost,
  type RunnerSummary,
  type TunnelEnvCall,
} from '@cloudcraft/core-protocol';
import { COMPUTER_LABEL, refOf } from '@cloudcraft/docker-sandbox';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMPUTER_TOOL_DEFAULTS, computerTools } from '../src/ai/computer-tools.ts';
import { throughOutlet } from '../src/ai/outlet.ts';
import type { AiSessionLease } from '../src/ai/sessions.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, users, workspaceMembers } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { updateAiEgress } from '../src/service/ai-egress-service.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { computerFor, useComputer } from '../src/service/computer-service.ts';
import { startEgressProxy, type EgressProxy } from '../src/service/egress-proxy.ts';
import { egressCa } from '../src/service/egress-tls.ts';
import {
  ENV_CONTROLLER_DEFAULTS,
  startEnvController,
  type EnvController,
} from '../src/service/env-controller.ts';
import { runnerProvider } from '../src/service/runner-provider.ts';
import { eq } from 'drizzle-orm';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { claimOnly, newAiSession, type AiSession } from './ai/seed.ts';
import { openTunnel, runnerKeys } from './runner-rpc.ts';

const REPO = path.resolve(import.meta.dirname, '../../..');
const RUNTIME = (process.env.CC_TEST_DOCKER_RUNTIME ?? 'runc') as
  'auto' | 'runc' | 'runsc' | 'kata';
const hasDocker = (() => {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
})();
const hasKata = () =>
  hasDocker &&
  'kata' in
    JSON.parse(execFileSync('docker', ['info', '--format', '{{json .Runtimes}}']).toString());

const hostWith = (
  isolation: ComputerIsolation | null,
  slots: { personal: number; task: number },
  unavailable?: 'process_mode' | 'no_docker' | 'no_runtime',
): RunnerHost => ({
  os: 'Linux',
  arch: 'x64',
  cpus: 8,
  memory_gb: 16,
  cpu_used: 0.1,
  memory_used: 0.25,
  slots: 4,
  isolation: isolation ? 'container' : 'process_sandboxed',
  version: 'test',
  computers: {
    isolation,
    ...(unavailable ? { unavailable } : {}),
    slots,
  },
});

describe('团队执行器上的电脑（控制面、选电脑、固定绑定与解绑回收）', () => {
  let t: TestDb;
  let db: Db;
  let su: pg.Client;
  let A: Space;
  let userB: { id: string; token: string };
  let tokenA = '';
  let server: ReturnType<typeof buildApp>;
  let controller: EnvController;
  const { settings } = testAccounts();
  const sources = testSources();

  async function api<T = Record<string, unknown>>(
    method: string,
    url: string,
    body?: unknown,
    tok = tokenA,
  ) {
    const res = await server.inject({
      method: method as 'GET',
      url: `/v1/workspaces/${A.workspaceId}${url}`,
      ...(body !== undefined ? { payload: body as object } : {}),
      headers: { authorization: `Bearer ${tok}` },
    });
    return { status: res.statusCode, body: (res.body ? res.json() : {}) as T };
  }

  async function enrollTeamRunner(name: string, host: RunnerHost, role: 'bot' | 'release' = 'bot') {
    const made = await api<RunnerEnrollment>('POST', '/runners', { name, role });
    expect(made.status).toBe(201);
    const keys = runnerKeys(role === 'release' ? 'release_exec' : 'bot_exec');
    const reg = await server.inject({
      method: 'POST',
      url: RUNNER_PATHS.registerRunner,
      payload: { enroll_token: made.body.token, ...keys.fields },
    });
    expect(reg.statusCode).toBe(200);
    const id = made.body.runner.id;
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const tun = await openTunnel(server, { id, secret: keys.secret });
    if ('refused' in tun) throw new Error(`refused ${tun.refused}`);
    let seq = 0;
    const waiting = new Map<number, (r: unknown) => void>();
    tun.ws.on('message', (raw: Buffer) => {
      const f = JSON.parse(raw.toString()) as { id: number | string; op?: string };
      if (f.op === 'env_call') {
        const c = f as unknown as TunnelEnvCall;
        calls.push({ method: c.method, params: c.params });
        const result =
          c.method === 'env.ensure'
            ? {
                ref: refOf(String(c.params.env_id)),
                isolation: host.computers?.isolation ?? 'container',
              }
            : c.method === 'env.status'
              ? { status: 'running' }
              : { ok: true };
        tun.ws.send(JSON.stringify({ op: 'env_reply', id: c.id, result }));
        return;
      }
      waiting.get(f.id as number)?.(f);
    });
    const heartbeat = (h: RunnerHost = host) =>
      new Promise<void>((resolve, reject) => {
        const n = ++seq;
        waiting.set(n, (reply) => {
          waiting.delete(n);
          if ((reply as { error?: unknown }).error) reject(new Error(JSON.stringify(reply)));
          else resolve();
        });
        tun.ws.send(
          JSON.stringify({
            id: n,
            method: 'heartbeatAndPoll',
            body: { free_slots: 0, leases: [], host: h },
          }),
        );
      });
    await heartbeat();
    return {
      id,
      secret: keys.secret,
      runner: made.body.runner,
      calls,
      heartbeat,
      close: () => tun.ws.terminate(),
    };
  }

  beforeAll(async () => {
    t = await createTestDb();
    db = createDb(t.appUrl, { max: 8 });
    su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    A = await seedSpace(db, 'runner-computer-ctrl');
    tokenA = signAccessToken(settings, A.userId);
    // 空间里再加一个普通成员 B，用来测跨成员解绑回收和并发排队
    const [u] = await db.orm
      .insert(users)
      .values({ email: 'runner-comp-b@test.local', displayName: '成员B' })
      .returning();
    userB = { id: u!.id, token: signAccessToken(settings, u!.id) };
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      const [role] = await tx.select().from(roles).where(eq(roles.key, 'member'));
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: role!.id,
        scopeType: 'workspace',
      });
    });
    server = buildApp({
      db,
      runner: { leaseSeconds: 60, pollMs: 100 },
      accounts: settings,
      sources,
    });
    await server.ready();
    controller = startEnvController({
      db,
      provider: null,
      runners: runnerProvider(),
      masterKey: sources.masterKey,
      ca: await egressCa(sources.masterKey),
      settings: {
        ...ENV_CONTROLLER_DEFAULTS,
        gatewayUrl: 'http://127.0.0.1:1',
        egressAddress: '127.0.0.1:2',
        sweepMs: 3_600_000,
      },
    });
  }, 60_000);

  afterAll(async () => {
    await controller?.stop();
    await server?.close();
    await su?.end();
    await db?.close();
    await t?.drop();
  });

  it('团队修单执行器默认带 computer 角色；无可用运行时拒勾选；管理员可改并发和开关', async () => {
    const noRt = await enrollTeamRunner(
      '无运行时执行器',
      hostWith(null, { personal: 0, task: 0 }, 'no_runtime'),
    );
    expect(noRt.runner.roles).toEqual(['bot', 'computer']);
    expect(noRt.runner.scope).toBe('team');

    const list1 = await api<{ items: RunnerSummary[] }>('GET', '/runners');
    const rowNoRt = list1.body.items.find((x) => x.id === noRt.id)!;
    // 机器无可用运行时：勾选 computer 被拒（409 runner.computer_unavailable）
    const bad = await api('PUT', `/runners/${noRt.id}/computers`, {
      enabled: true,
      rev: rowNoRt.rev,
    });
    expect(bad.status).toBe(409);
    expect(bad.body.code).toBe('runner.computer_unavailable');
    // 没有可用运行时，选电脑不会选中它
    const s0 = await newAiSession(db, A);
    expect(await computerFor(db, { ...A, sessionId: s0.sessionId }, null)).toBeNull();

    // 发布执行器不能开电脑
    const rel = await enrollTeamRunner(
      '发布执行器',
      hostWith(null, { personal: 0, task: 0 }),
      'release',
    );
    expect(rel.runner.roles).toEqual(['release']);
    const list2 = await api<{ items: RunnerSummary[] }>('GET', '/runners');
    const rowRel = list2.body.items.find((x) => x.id === rel.id)!;
    const badRel = await api('PUT', `/runners/${rel.id}/computers`, {
      enabled: true,
      rev: rowRel.rev,
    });
    expect(badRel.status).toBe(409);
    expect(badRel.body.code).toBe('runner.computer_team_bot_only');

    // 有可用运行时的执行器：管理员可改并发和开关
    const okRunner = await enrollTeamRunner(
      '主力执行器',
      hostWith('gvisor', { personal: 2, task: 2 }),
    );
    const list3 = await api<{ items: RunnerSummary[] }>('GET', '/runners');
    const rowOk = list3.body.items.find((x) => x.id === okRunner.id)!;
    const upd = await api<RunnerSummary>('PUT', `/runners/${okRunner.id}/computers`, {
      enabled: true,
      slots: { personal: 3, task: 1 },
      rev: rowOk.rev,
    });
    expect(upd.status).toBe(200);
    expect(upd.body.computer_slots).toEqual({ personal: 3, task: 1 });
    const off = await api<RunnerSummary>('PUT', `/runners/${okRunner.id}/computers`, {
      enabled: false,
      rev: upd.body.rev,
    });
    expect(off.status).toBe(200);
    expect(off.body.roles).toEqual(['bot']);

    // 清理掉本用例临时建的执行器，避免干扰后续用例
    for (const r of [noRt, rel, okRunner]) {
      r.close();
      const cur = (await api<{ items: RunnerSummary[] }>('GET', '/runners')).body.items.find(
        (x) => x.id === r.id,
      )!;
      await api('POST', `/runners/${r.id}/revoke`, { rev: cur.rev });
    }
  });

  it('D4 选电脑优先级、空位多者优先、固定绑定不换机、换电脑提示与解绑回收', async () => {
    const r1 = await enrollTeamRunner('执行器-小', hostWith('gvisor', { personal: 1, task: 1 }));
    const r2 = await enrollTeamRunner('执行器-大', hostWith('gvisor', { personal: 2, task: 2 }));
    const sessionA = await newAiSession(db, A);
    const sessionB = await newAiSession(db, { ...A, userId: userB.id });

    // 1) 本人电脑在线时优先用本人电脑
    const deviceA = (
      await su.query<{ id: string }>(
        `insert into ai_environments (workspace_id, env_key, owner_user_id, kind, provider, isolation_level, state)
         values ($1, $2, $3, 'device', 'local-host', 'sandbox', 'online') returning id`,
        [A.workspaceId, `device:${A.userId}`, A.userId],
      )
    ).rows[0]!.id;
    const pick1 = await computerFor(db, { ...A, sessionId: sessionA.sessionId }, null);
    expect(pick1).toMatchObject({ id: deviceA, provider: 'local-host', server: false });

    // 2) 本人电脑离线 → 自动选团队执行器上的个人电脑（哪怕托管模式且不是 microVM，也不受试点白名单拦）
    await su.query(`update ai_environments set state = 'offline' where id = $1`, [deviceA]);
    const pick2 = await computerFor(
      db,
      { ...A, sessionId: sessionA.sessionId },
      { provider: 'docker', isolation: async () => 'gvisor', pilots: new Set(['other-space']) },
    );
    expect(pick2).toMatchObject({
      kind: 'personal',
      provider: 'runner',
      server: true,
      isolation: 'gvisor',
    });

    // 3) 首次开机挑空位最多的 r2（personal=2 > r1 的 1），runner_id 记下 r2 固定绑定
    expect(
      await useComputer(
        db,
        { ...A, sessionId: sessionA.sessionId },
        pick2!.id,
        new Date(Date.now() + 300_000),
      ),
    ).toBe('queued');
    await controller.tick();
    expect(r2.calls.map((c) => c.method)).toEqual(['env.ensure']);
    expect(r1.calls).toHaveLength(0);
    const envRowA = (
      await su.query<{
        state: string;
        runner_id: string;
        provider_ref: string;
        isolation_level: string;
      }>(
        'select state, runner_id, provider_ref, isolation_level from ai_environments where id = $1',
        [pick2!.id],
      )
    ).rows[0]!;
    expect(envRowA).toEqual({
      state: 'starting',
      runner_id: r2.id,
      provider_ref: refOf(pick2!.id),
      isolation_level: 'gvisor',
    });

    // 列表里能看到 r2 上有 1 台运行中的个人电脑
    const runnersList = (await api<{ items: RunnerSummary[] }>('GET', '/runners')).body.items;
    expect(runnersList.find((x) => x.id === r2.id)!.running_computers).toEqual({
      personal: 1,
      task: 0,
    });

    // 4) r2 离线：成员 A 的电脑固定绑在 r2，不换机到 r1，且 AI 工具报 computer.runner_offline；
    //    成员 B 的新个人电脑不被 A 阻塞，直接派到在线的 r1
    r2.close();
    await su.query(
      `update runners set last_heartbeat_at = now() - interval '5 minutes' where id = $1`,
      [r2.id],
    );
    await su.query(`update ai_environments set state = 'suspended' where id = $1`, [pick2!.id]);
    const pickAOffline = await computerFor(db, { ...A, sessionId: sessionA.sessionId }, null);
    expect(pickAOffline).toMatchObject({ id: pick2!.id, provider: 'runner', runnerOffline: true });

    const leaseA = await claimOnly(su, db, sessionA);
    const runTool = computerTools(db, { ...COMPUTER_TOOL_DEFAULTS, offlineWaitMs: 300 }).find(
      (x) => x.name === 'computer_run',
    )!;
    const offlineOut = await throughOutlet(
      db,
      {
        lease: leaseA,
        callKey: 'offline-1',
        sessionId: sessionA.sessionId,
        tool: { name: runTool.name, version: runTool.version, effect: runTool.effect },
        args: { command: 'echo hi' },
        envId: pick2!.id,
      },
      async (idempotencyKey) => {
        const res = await runTool.run(
          { command: 'echo hi' },
          {
            userId: A.userId,
            workspaceId: A.workspaceId,
            sessionId: sessionA.sessionId,
            idempotencyKey,
            outlet: {
              durableSessionId: leaseA.durableSessionId,
              token: leaseA.token,
              callKey: 'offline-1',
            },
            envId: pick2!.id,
            signal: AbortSignal.timeout(10_000),
          },
        );
        return { value: res.text };
      },
    );
    expect(offlineOut).toBe('Not done: computer.runner_offline.');
    // 仍然绑在 r2、没被挪去 r1
    expect(
      (
        await su.query<{ runner_id: string }>(
          'select runner_id from ai_environments where id = $1',
          [pick2!.id],
        )
      ).rows[0]!.runner_id,
    ).toBe(r2.id);

    // 成员 B 没绑定任何机器，直接落到在线的 r1
    const pickB = await computerFor(
      db,
      { userId: userB.id, workspaceId: A.workspaceId, sessionId: sessionB.sessionId },
      null,
    );
    expect(pickB).toMatchObject({ kind: 'personal', provider: 'runner' });
    await useComputer(
      db,
      { userId: userB.id, workspaceId: A.workspaceId, sessionId: sessionB.sessionId },
      pickB!.id,
      new Date(Date.now() + 300_000),
    );
    await controller.tick();
    expect(r1.calls.map((c) => c.method)).toEqual(['env.ensure']);
    expect(
      (
        await su.query<{ runner_id: string }>(
          'select runner_id from ai_environments where id = $1',
          [pickB!.id],
        )
      ).rows[0]!.runner_id,
    ).toBe(r1.id);

    // 5) 管理员（A）解绑 r1 → 成员 B（不同 owner）绑在 r1 上的电脑一起回收、清掉绑定
    const r1Summary = (await api<{ items: RunnerSummary[] }>('GET', '/runners')).body.items.find(
      (x) => x.id === r1.id,
    )!;
    const rev = await api('POST', `/runners/${r1.id}/revoke`, { rev: r1Summary.rev });
    expect(rev.status).toBe(200);
    r1.close();
    const envRowB = (
      await su.query<{
        state: string;
        runner_id: string | null;
        provider_ref: string | null;
        device_key_fpr: string | null;
      }>(
        'select state, runner_id, provider_ref, device_key_fpr from ai_environments where id = $1',
        [pickB!.id],
      )
    ).rows[0]!;
    expect(envRowB).toEqual({
      state: 'removed',
      runner_id: null,
      provider_ref: null,
      device_key_fpr: null,
    });
  });

  it('同一个会话中途从本人电脑切到团队执行器电脑时，AI 收到换电脑提示（不重复）', async () => {
    const r = await enrollTeamRunner(
      '切换提示执行器',
      hostWith('gvisor', { personal: 1, task: 1 }),
    );
    const session = await newAiSession(db, { ...A, userId: userB.id });
    const lease = await claimOnly(su, db, session);
    // 成员 B 有一台本机（已离线）和一台团队执行器个人电脑（模拟在线且挂上假连接回答）
    const devId = (
      await su.query<{ id: string }>(
        `insert into ai_environments (workspace_id, env_key, owner_user_id, kind, provider, isolation_level, state)
         values ($1, $2, $3, 'device', 'local-host', 'sandbox', 'offline') returning id`,
        [A.workspaceId, `device:${userB.id}`, userB.id],
      )
    ).rows[0]!.id;
    // 先记录一次本机上的成功调用（模拟此前在本人电脑上跑过）
    await throughOutlet(
      db,
      {
        lease,
        callKey: 'prev-on-device',
        sessionId: session.sessionId,
        tool: { name: 'computer_list_files', version: '1', effect: 'read' },
        args: { path: '.' },
        envId: devId,
      },
      async () => ({ value: 'ok' }),
    );
    // 成员 B 之前绑在 r1 上的个人电脑被回收过（state=removed, provider_ref=null），现在重新选会复用并改成新的
    const pc = await computerFor(
      db,
      { userId: userB.id, workspaceId: A.workspaceId, sessionId: session.sessionId },
      null,
    );
    expect(pc).toMatchObject({ kind: 'personal', provider: 'runner' });
    await su.query(`update ai_environments set state = 'online' where id = $1`, [pc!.id]);

    // 给电脑网关注册一个假目标，直接回答 fs.list
    const { linkTarget } = await import('../src/service/runner-relay.ts');
    const unlink = linkTarget(`computer:${pc!.id}`, async () => ({
      head: { result: { entries: [{ name: 'hello.txt', kind: 'file', size: 5 }] } },
      body: Buffer.alloc(0),
    }));
    try {
      const listTool = computerTools(db, COMPUTER_TOOL_DEFAULTS).find(
        (x) => x.name === 'computer_list_files',
      )!;
      const runCall = (callKey: string) =>
        throughOutlet(
          db,
          {
            lease,
            callKey,
            sessionId: session.sessionId,
            tool: { name: listTool.name, version: listTool.version, effect: listTool.effect },
            args: { path: '.' },
            envId: pc!.id,
          },
          async (idempotencyKey) => {
            const out = await listTool.run(
              { path: '.' },
              {
                userId: userB.id,
                workspaceId: A.workspaceId,
                sessionId: session.sessionId,
                idempotencyKey,
                outlet: { durableSessionId: lease.durableSessionId, token: lease.token, callKey },
                envId: pc!.id,
                signal: AbortSignal.timeout(10_000),
              },
            );
            return { value: out.text };
          },
        );
      // 第一次切到团队执行器电脑：带换电脑提示
      const out1 = await runCall('after-switch-1');
      expect(out1).toContain('switched to a different computer');
      expect(out1).toContain('hello.txt');
      // 第二次还在同一台电脑上：不再重复提示
      const out2 = await runCall('after-switch-2');
      expect(out2).not.toContain('switched to a different computer');
      expect(out2).toContain('hello.txt');
    } finally {
      unlink();
      r.close();
    }
  });
});

describe.skipIf(!hasDocker)(`真实团队执行器上的电脑（Docker ${RUNTIME}）`, () => {
  let t: TestDb;
  let db: Db;
  let su: pg.Client;
  let A: Space;
  let server: ReturnType<typeof buildApp>;
  let controller: EnvController;
  let egress: EgressProxy;
  let upstream: https.Server;
  let upPort = 0;
  let runnerProc: ChildProcess | null = null;
  let runnerDir = '';
  let runnerId = '';
  let personalEnvId = '';
  let taskEnvId = '';
  let session: AiSession;
  let lease: AiSessionLease;
  let call = 0;
  const seen: string[] = [];
  const { settings } = testAccounts();
  const sources = testSources();
  const ownKernel =
    RUNTIME === 'kata' || (RUNTIME === 'auto' && hasKata() && fs.existsSync('/dev/kvm'));

  async function useTool(s: AiSession, l: AiSessionLease, name: string, args: object) {
    const tool = computerTools(db, {
      ...COMPUTER_TOOL_DEFAULTS,
      offlineWaitMs: 120_000,
      servers: null,
    }).find((x) => x.name === name)!;
    const who = { sessionId: s.sessionId, userId: A.userId, workspaceId: A.workspaceId };
    const envId = (await tool.env!(who)) ?? undefined;
    expect(envId).toBeTruthy();
    const callKey = `rc${++call}`;
    const r = await throughOutlet(
      db,
      {
        lease: l,
        callKey,
        sessionId: s.sessionId,
        tool: { name: tool.name, version: tool.version, effect: tool.effect },
        args,
        envId,
      },
      async (idempotencyKey) => {
        const out = await tool.run(args, {
          ...who,
          idempotencyKey,
          outlet: { durableSessionId: l.durableSessionId, token: l.token, callKey },
          envId,
          signal: AbortSignal.timeout(180_000),
        });
        return { value: out.text };
      },
    );
    return { envId: envId!, text: String(r) };
  }

  const alive = (envId: string) =>
    execFileSync('docker', ['ps', '-q', '--filter', `label=${COMPUTER_LABEL}=${envId}`])
      .toString()
      .trim() !== '';

  beforeAll(async () => {
    t = await createTestDb();
    db = createDb(t.appUrl, { max: 8 });
    su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    A = await seedSpace(db, 'runner-computer-real');

    const upCa = await egressCa(testSources().masterKey);
    upstream = https.createServer(await upCa.leafFor('localhost'), (req, res) => {
      seen.push(`${req.url} ${req.headers.authorization}`);
      res.end('site-ok');
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    upPort = (upstream.address() as net.AddressInfo).port;
    await updateAiEgress(db, sources.masterKey, A.userId, A.workspaceId, {
      rev: 0,
      upload_limit_mb: 20,
      rules: [
        {
          host: `localhost:${upPort}`,
          path_prefix: '/api',
          write: false,
          kinds: ['personal'],
          secret_env: 'SITE_TOKEN',
          secret_value: 'runner-secret-0088',
          note: '',
        },
      ],
    });
    const ca = await egressCa(sources.masterKey);
    egress = await startEgressProxy({
      db,
      masterKey: sources.masterKey,
      ca,
      settings: { host: '127.0.0.1', port: 0, extraCaPem: upCa.certPem },
      onError: (e) => console.error('egress', e),
    });
    server = buildApp({
      db,
      runner: { leaseSeconds: 60, pollMs: 200 },
      accounts: settings,
      sources,
      egress: { host: '127.0.0.1', port: egress.port },
    });
    const baseUrl = await server.listen({ port: 0, host: '127.0.0.1' });

    // 服务端 provider=null（不开服务端电脑），完全靠团队执行器开电脑
    controller = startEnvController({
      db,
      provider: null,
      runners: runnerProvider(),
      masterKey: sources.masterKey,
      ca,
      settings: {
        ...ENV_CONTROLLER_DEFAULTS,
        gatewayUrl: baseUrl,
        egressAddress: `127.0.0.1:${egress.port}`,
      },
      onError: (e) => console.error('controller', e),
    });

    // 签发团队修单执行器令牌并起真正的 apps/bot-executor/src/main.ts
    const tok = signAccessToken(settings, A.userId);
    const made = await server.inject({
      method: 'POST',
      url: `/v1/workspaces/${A.workspaceId}/runners`,
      payload: { name: '真实测试执行器', role: 'bot' },
      headers: { authorization: `Bearer ${tok}` },
    });
    expect(made.statusCode).toBe(201);
    const enrollment = made.json() as RunnerEnrollment;
    runnerId = enrollment.runner.id;
    runnerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ac8c-runner-'));
    runnerProc = spawn(
      process.execPath,
      ['--import', 'tsx', path.join(REPO, 'apps/bot-executor/src/main.ts')],
      {
        cwd: REPO,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          CC_RUNNER_SERVER: baseUrl,
          CC_DATA_DIR: runnerDir,
          CC_RUNNER_ENROLL_TOKEN: enrollment.token,
          CC_EXECUTOR_ISOLATION: 'docker',
          CC_COMPUTER_DOCKER_RUNTIME: RUNTIME,
          CC_COMPUTER_SLOTS_PERSONAL: '2',
          CC_COMPUTER_SLOTS_TASK: '2',
        },
      },
    );
    let logs = '';
    runnerProc.stdout?.on('data', (d: Buffer) => (logs += d.toString()));
    runnerProc.stderr?.on('data', (d: Buffer) => (logs += d.toString()));
    // 等真实执行器接入并上报 host.computers.isolation
    const deadline = Date.now() + 120_000;
    let iso: string | null = null;
    while (Date.now() < deadline) {
      if (runnerProc.exitCode !== null)
        throw new Error(`runner exited (${runnerProc.exitCode}):\n${logs}`);
      const r = await su.query<{ iso: string | null }>(
        `select host->'computers'->>'isolation' as iso from runners where id = $1`,
        [runnerId],
      );
      iso = r.rows[0]?.iso ?? null;
      if (iso) break;
      await new Promise((res) => setTimeout(res, 500));
    }
    if (!iso) throw new Error(`runner did not report host.computers.isolation in time:\n${logs}`);

    session = await newAiSession(db, A);
    lease = await claimOnly(su, db, session);
  }, 180_000);

  afterAll(async () => {
    await controller?.stop();
    const rp = runnerProvider();
    for (const id of [personalEnvId, taskEnvId]) {
      if (id && runnerId) await rp.destroy(runnerId, refOf(id)).catch(() => undefined);
    }
    if (runnerProc && runnerProc.exitCode === null) {
      runnerProc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          runnerProc?.kill('SIGKILL');
          resolve();
        }, 10_000);
        runnerProc!.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    if (runnerDir) fs.rmSync(runnerDir, { recursive: true, force: true });
    await egress?.close();
    upstream?.close();
    await server?.close();
    await su?.end();
    await db?.close();
    await t?.drop();
  }, 60_000);

  it('本人电脑没开时在团队执行器上开个人电脑：普通用户、休眠留盘、出网经服务端出口代理换真值', async () => {
    const r1 = await useTool(session, lease, 'computer_run', {
      command:
        'id -u; echo kept-on-runner > note.txt; ls /var/lib/cc-computer 2>&1 | head -1; touch /usr/x 2>&1 | head -1; echo "kernel $(uname -r)"',
      wait_seconds: 60,
    });
    personalEnvId = r1.envId;
    expect(r1.text).toContain('Exit code 0.');
    expect(r1.text).toMatch(/^1000$/m);
    expect(r1.text).toMatch(/Permission denied/);
    expect(r1.text).toMatch(/Read-only file system/);
    if (ownKernel) {
      const kernel = /^kernel (.+)$/m.exec(r1.text)?.[1];
      expect(kernel).not.toBe(os.release());
    }
    const envRow = (
      await su.query<{ provider: string; state: string; runner_id: string; provider_ref: string }>(
        'select provider, state, runner_id, provider_ref from ai_environments where id = $1',
        [personalEnvId],
      )
    ).rows[0]!;
    expect(envRow).toEqual({
      provider: 'runner',
      state: 'online',
      runner_id: runnerId,
      provider_ref: refOf(personalEnvId),
    });
    expect(alive(personalEnvId)).toBe(true);

    // 休眠删容器、留磁盘；再醒来文件还在
    await su.query(
      `update ai_environments set last_active_at = now() - interval '1 hour' where id = $1`,
      [personalEnvId],
    );
    await su.query(
      `update ai_env_leases set expires_at = now() - interval '1 second' where env_id = $1`,
      [personalEnvId],
    );
    await controller.tick();
    expect(alive(personalEnvId)).toBe(false);
    const r2 = await useTool(session, lease, 'computer_run', {
      command: 'cat note.txt',
      wait_seconds: 60,
    });
    expect(r2.text).toContain('kept-on-runner');

    // 出网经执行器出网桥 → 网关 /v1/computers/egress → 服务端出口代理：占位符换真值、云元数据拦下
    const js = (code: string) => `NODE_USE_ENV_PROXY=1 node -e ${JSON.stringify(code)}`;
    const r3 = await useTool(session, lease, 'computer_run', {
      command: [
        'echo "token=$SITE_TOKEN"',
        `${js(`fetch('http://host.docker.internal:${upPort}/',{signal:AbortSignal.timeout(5000)}).then(()=>console.log('direct-open'),()=>console.log('direct-closed'))`).replace('NODE_USE_ENV_PROXY=1 ', '')}`,
        js(
          `fetch('https://localhost:${upPort}/api/x',{headers:{authorization:'Bearer '+process.env.SITE_TOKEN}}).then(r=>r.text()).then(t=>console.log('site='+t),e=>console.log('site-failed',e.cause?.code??e.message))`,
        ),
        js(
          `fetch('http://169.254.169.254/latest/meta-data/').then(r=>console.log('metadata-open',r.status),e=>console.log('metadata-closed',e.cause?.message))`,
        ),
      ].join('; '),
      wait_seconds: 60,
    });
    expect(r3.text).toMatch(/token=ccph_[A-Za-z0-9_-]{40}/);
    expect(r3.text).not.toContain('runner-secret-0088');
    expect(r3.text).toContain('direct-closed');
    expect(r3.text).toContain('site=site-ok');
    expect(seen.at(-1)).toBe('/api/x Bearer runner-secret-0088');
    expect(r3.text).toContain('metadata-closed');
    await expect
      .poll(async () =>
        (
          await su.query<{ reason: string }>(
            `select reason from ai_egress_events where env_id = $1 and outcome = 'blocked'`,
            [personalEnvId],
          )
        ).rows.map((r) => r.reason),
      )
      .toContain('egress.metadata_address');
  }, 240_000);

  it('任务工作区也开在团队执行器上，和个人电脑隔离；移除后连卷一起删', async () => {
    const taskSession = await newAiSession(db, A);
    const taskLease = await claimOnly(su, db, taskSession);
    const [task] = (
      await su.query<{ id: string }>(
        `insert into ai_tasks (workspace_id, work_item_kind, kind, owner_user_id, session_id)
         values ($1, 'bug', 'code', $2, $3) returning id`,
        [A.workspaceId, A.userId, taskSession.sessionId],
      )
    ).rows;
    await su.query(`update ai_sessions set kind = 'task' where id = $1`, [taskSession.sessionId]);

    const r = await useTool(taskSession, taskLease, 'computer_run', {
      command: 'test ! -f note.txt && echo task-isolated',
      wait_seconds: 60,
    });
    taskEnvId = r.envId;
    expect(r.text).toContain('Exit code 0.');
    expect(r.text).toContain('task-isolated');
    expect(taskEnvId).not.toBe(personalEnvId);
    expect(
      (await su.query<{ env_id: string }>('select env_id from ai_tasks where id = $1', [task!.id]))
        .rows[0]!.env_id,
    ).toBe(taskEnvId);

    // 标记移除 → 控制器经执行器隧道连卷一起删
    await su.query(`update ai_environments set state = 'removed' where id = $1`, [taskEnvId]);
    await controller.tick();
    expect(alive(taskEnvId)).toBe(false);
    expect(
      execFileSync('docker', [
        'volume',
        'ls',
        '-q',
        '--filter',
        `label=${COMPUTER_LABEL}=${taskEnvId}`,
      ])
        .toString()
        .trim(),
    ).toBe('');
    expect(
      (
        await su.query<{ provider_ref: string | null }>(
          'select provider_ref from ai_environments where id = $1',
          [taskEnvId],
        )
      ).rows[0]!.provider_ref,
    ).toBeNull();
    taskEnvId = '';
  }, 240_000);
});
