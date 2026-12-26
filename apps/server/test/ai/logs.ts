// 服务器日志的两份测试共用：一个空间、一张单、一台扮演的执行器（经真的隧道应答）、一个扮演的日志服务，和正式的 AI
// 工作进程（模型是假的）。
import os from 'node:os';
import {
  KERNEL_LOGS,
  RUNNER_PATHS,
  type AiCommand,
  type CustomPlugin,
  type LogCheck,
  type LogLocation,
  type LogSourceList,
  type RunnerLogSearch,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { expect } from 'vitest';
import { startGitHttp, startMcpCodeService } from '../../../../fixtures/mcp-code-service/index.ts';
import type { AiReviewer } from '../../src/ai/guard.ts';
import { logTools, type LogLookupSettings } from '../../src/ai/log-tools.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { taskTools } from '../../src/ai/task-tools.ts';
import type { AiTool } from '../../src/ai/tools.ts';
import { aiWaker } from '../../src/ai/wake.ts';
import { startAiWorker } from '../../src/ai/worker.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx } from '../../src/db/client.ts';
import {
  environments,
  roleBindings,
  roles,
  users,
  workspaceMembers,
} from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { notifications } from '../../src/realtime/notifications.ts';
import { aiCommand, readAiSession, type Who } from '../../src/service/ai-colleague-service.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { issueEnrollToken } from '../../src/service/runner-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb } from '../db.ts';
import { seedSpace, testAccounts, testSources } from '../fixtures.ts';
import { answeringTunnel, runnerKeys } from '../runner-rpc.ts';
import { asked, scriptedModel, type Script } from './model.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 提单的时间：默认查的那一段就是照它算的 */
export const REPORTED = new Date('2026-10-10T06:30:00.000Z');
export const PATHS = ['/data/logs/app*.log'];

export type LogWorld = Awaited<ReturnType<typeof logWorld>>;

export async function logWorld(
  slug: string,
  o: { limits?: LogLookupSettings; tools?: AiTool[]; reviewer?: AiReviewer } = {},
) {
  const limits = o.limits ?? { maxHours: 24, perRound: 10, maxItems: 100 };
  const t = await createTestDb();
  const db = createDb(t.appUrl, { max: 6 });
  const su = new pg.Pool({ connectionString: t.superUrl, max: 2 });
  const waker = aiWaker(db);
  const S = await seedSpace(db, slug);
  const boss: Who = { userId: S.userId, workspaceId: S.workspaceId };
  const { settings } = testAccounts();
  const sources = testSources();
  const server = buildApp({
    db,
    evidenceDir: os.tmpdir(),
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
  });
  await server.ready();

  const [env, live] = await withWorkspaceTx(db, boss, async (tx, ctx) => {
    const env = (name: string, envCode: string, envTier: string) =>
      insertRow(tx, ctx, environments, {
        projectId: S.projectId,
        name,
        envCode,
        envTier,
        entryUrl: 'https://okr.test',
      });
    return [
      (await env('测试环境', 'test', 'test_gate')).id,
      (await env('正式环境', 'prod', 'production')).id,
    ];
  });
  const ticketId = crypto.randomUUID();
  await su.query(
    `insert into tickets (id, workspace_id, project_id, title, status, seq_no, created_at)
     values ($1, $2, $3, '审批点了没反应', 'fixing', 7, $4)`,
    [ticketId, S.workspaceId, S.projectId, REPORTED],
  );

  /** 空间里的一个人；`permissions` 给了就是在这个项目上有这些权限，不给就看不到项目 */
  async function person(name: string, permissions?: string[]): Promise<Who> {
    const [u] = await db.orm
      .insert(users)
      .values({ email: `${name}@${slug}.test`, displayName: name })
      .returning();
    await withWorkspaceTx(db, boss, async (tx, ctx) => {
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      if (!permissions) return;
      const role = await insertRow(tx, ctx, roles, { key: `r-${name}`, permissions });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: role.id,
        scopeType: 'project',
        scopeId: S.projectId,
      });
    });
    return { userId: u!.id, workspaceId: S.workspaceId };
  }

  async function call<T = Record<string, unknown>>(
    who: Who,
    method: string,
    url: string,
    payload?: object,
  ) {
    const res = await server.inject({
      method: method as 'GET',
      url: `/v1/workspaces/${S.workspaceId}${url}`,
      payload,
      headers: {
        authorization: `Bearer ${signAccessToken(settings, who.userId)}`,
        'idempotency-key': crypto.randomUUID(),
      },
    });
    return { status: res.statusCode, body: (res.body ? res.json() : null) as T };
  }
  const project = `/projects/${S.projectId}`;
  async function ok<T>(method: string, url: string, payload?: object): Promise<T> {
    const r = await call<T>(boss, method, url, payload);
    if (r.status >= 300) throw new Error(`${method} ${url} ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }

  // ---- 执行器 ----
  const { token } = await withWorkspaceTx(db, boss, (tx, ctx) =>
    issueEnrollToken(tx, ctx, { name: 'Windows 笔记本' }),
  );
  const rk = runnerKeys();
  const reg = await server.inject({
    method: 'POST',
    url: RUNNER_PATHS.registerRunner,
    payload: { enroll_token: token, ...rk.fields },
  });
  const runnerId = (reg.json() as { runner_id: string }).runner_id;
  type Reply = { status: number; body: unknown };
  const computer = {
    id: runnerId,
    /** 收到的查询 */
    searched: [] as RunnerLogSearch[],
    check: (): Reply => ({
      status: 200,
      body: {
        paths: PATHS.map((path) => ({ path, files: 2, latest_at: null, problem: null })),
        last: { at: '2026-10-10T06:29:00.000Z', text: 'INFO password=hunter2 started' },
        timed: true,
      },
    }),
    search: (() => ({ status: 200, body: { items: [], truncated: false } })) as (
      q: RunnerLogSearch,
    ) => Reply | Promise<Reply>,
  };
  const tunnel = await answeringTunnel(
    server,
    { id: runnerId, secret: rk.secret },
    (head, body) => {
      expect(head.module_id).toBe(KERNEL_LOGS);
      if (head.path === '/check') return Promise.resolve(computer.check());
      const q = JSON.parse(body.toString()) as RunnerLogSearch;
      computer.searched.push(q);
      return Promise.resolve(computer.search(q));
    },
  );
  await tunnel.heartbeat();

  // ---- 日志服务 ----
  const git = await startGitHttp();
  const service = {
    answer: (() => ({ items: [], truncated: false })) as (a: Record<string, unknown>) => unknown,
  };
  const mcp = await startMcpCodeService({ token: 'svc-key', git, logs: (a) => service.answer(a) });
  const plugin = await ok<CustomPlugin>('POST', '/own-plugins/mcp', {
    url: mcp.url,
    who: 'shared',
    how: 'token',
    token: 'svc-key',
    name: '日志平台',
    look: 'service',
    place: 'both',
  });

  // ---- AI ----
  const workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  const notes = notifications(workerDb);
  const errors: unknown[] = [];
  const deps = {
    db: workerDb,
    vault: localVault(workerDb, sources, undefined),
    plugins: undefined,
    evidenceDir: os.tmpdir(),
  };
  const worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200, pollMs: 100 },
    name: 'worker',
    notifications: notes,
    tools: [...logTools(deps, limits), ...taskTools(deps), ...(o.tools ?? [])],
    reviewer: o.reviewer ?? null,
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });

  let n = 0;
  const read = (who: Who, id: string) => readAiSession(db, who, id, {});
  /** 说一句，等它答完；返回会话和这一轮里模型读到的工具结果 */
  async function say(who: Who, session: string, calls: Script['calls']) {
    const said = `Done ${++n}.`;
    await send(who, session, { calls, say: said });
    return until(async () => {
      const d = await read(who, session);
      const last = d.items.findLast((x) => x.kind === 'assistant' && x.text);
      if (d.turn || d.queued.length || last?.text !== said) return null;
      const m = asked.at(-1)!.messages;
      const from = m.findLastIndex((x) => x.startsWith('user: '));
      return { d, told: m.slice(from).filter((x) => x.startsWith('toolResult: ')) };
    });
  }
  const send = (who: Who, session: string, script: Script) =>
    aiCommand(
      db,
      who,
      {
        type: 'send',
        session_id: session,
        mode: 'auto',
        text: JSON.stringify(script),
        client_msg_id: `m${++n}`,
      } as AiCommand,
      waker,
    );
  const stop = async (who: Who, session: string) => {
    const { turn } = await read(who, session);
    const c = { type: 'stop', session_id: session, turn_id: turn!.id, client_msg_id: `m${++n}` };
    return aiCommand(db, who, c as AiCommand, waker);
  };
  async function until<T>(get: () => Promise<T | null | undefined | false>, ms = 20_000) {
    for (const end = Date.now() + ms; ; await wait(30)) {
      const x = await get();
      if (x) return x;
      if (Date.now() > end) throw new Error(`timed out; errors: ${errors.map(String).join()}`);
    }
  }

  const files: LogLocation = {
    kind: 'files',
    runner_id: runnerId,
    paths: PATHS,
    module_id: null,
    remote_source: null,
  };
  const inService: LogLocation = {
    kind: 'service',
    runner_id: null,
    paths: null,
    module_id: plugin.id,
    remote_source: 'okr-api',
  };
  const check = (location: LogLocation) =>
    ok<LogCheck>('POST', `${project}/log-sources/check`, { location, timezone: null });
  const list = () => ok<LogSourceList>('GET', `${project}/log-sources`);
  const turn = async (enabled: Record<string, boolean>, over: object = {}) => {
    const now = await list();
    return ok<LogSourceList>('PUT', `${project}/log-settings`, {
      rev: now.rev,
      ...now.settings,
      enabled,
      ...over,
    });
  };
  /** 试过、加上、打开 */
  async function add(name: string, location: LogLocation, environment = env, on = true) {
    const { checked } = await check(location);
    const made = await ok<LogSourceList>('POST', `${project}/log-sources`, {
      name,
      environment_id: environment,
      location,
      timezone: null,
      checked,
    });
    const row = made.items.find((x) => x.name === name && x.environment_id === environment)!;
    expect(row.enabled).toBe(false);
    if (on) await turn({ [row.id]: true });
    return row.id;
  }

  return {
    ...{ t, db, su, waker, S, boss, server, project, ticketId, env, live, computer, tunnel },
    ...{ mcp, service, plugin, errors, files, inService },
    ...{ person, call, ok, say, send, stop, until, read, check, list, turn, add },
    async close() {
      await worker.stop(1000);
      await notes.close();
      await workerDb.close();
      await server.close();
      await mcp.close().catch(() => undefined);
      await git.close();
      await db.pool.end();
      await su.end();
      await t.drop();
    },
  };
}

/** 工具交回的文字里，日志原文外面的那些话 */
export const outside = (told: string) =>
  told.replace(/<material ref="server log">[\s\S]*<\/material>/, '');
