// 项目对话（docs/10 §17.16 第 1～6 条、第 45 条）：一个人在一个项目里只有一段，别人读不到；每次都按现在的权限看，
// 离开了就没有这段对话，回来了还在。工作进程是正式代码，模型是假的。
import crypto from 'node:crypto';
import os from 'node:os';
import type { AiCommand, AiProjectSession } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiToolSet } from '../../src/ai/tool-set.ts';
import { PROJECT_RULES } from '../../src/ai/role-rules.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { projects, repos, repoTargets } from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  listAiSessions,
  readAiSession,
} from '../../src/service/ai-colleague-service.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { runReports } from '../../src/service/opened-item-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testAccounts, testSources, type Space } from '../fixtures.ts';
import { asked, scriptedModel, testTools, type Script } from './model.ts';
import { outsideWorld } from './seed.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
let S: Space;
let worker: AiWorker;
let workerDb: Db;
let notes: Notifications;
let server: ReturnType<typeof buildApp>;
/** 同一个空间、只在「考勤」里的人 */
let P: Space;
let other: string;
let hold: () => void = () => {};
const errors: unknown[] = [];
const { settings } = testAccounts();

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  await outsideWorld(su);
  S = await seedSpace(db, 'projtalk');
  await su.query("update projects set name = '考勤' where id = $1", [S.projectId]);
  other = await withWorkspaceTx(
    db,
    S,
    async (tx, ctx) => (await insertRow(tx, ctx, projects, { name: '薪酬', slug: 'pay' })).id,
  );
  const [user] = (
    await su.query(
      "insert into users (email, display_name) values ('p@test.local', 'P') returning id",
    )
  ).rows;
  await su.query('insert into workspace_members (workspace_id, user_id) values ($1, $2)', [
    S.workspaceId,
    user.id,
  ]);
  P = { ...S, userId: user.id };
  await join();
  await withWorkspaceTx(db, S, async (tx, ctx) => {
    for (const [name, projectId] of [
      ['g/attendance', S.projectId],
      ['g/pay', other],
    ] as const) {
      const r = await insertRow(tx, ctx, repos, {
        path: name,
        cloneUrl: `https://git.test/${name}.git`,
        defaultBranch: 'main',
      } as never);
      await insertRow(tx, ctx, repoTargets, {
        projectId,
        repoId: r.id,
        probeState: 'done',
        autoDetectedMeta: {
          default_branch: 'main',
          build_command: 'pnpm build',
          asset_url_patterns: [],
        },
      } as never);
    }
  });
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  const vault = localVault(workerDb, testSources(), undefined);
  const none = {} as never;
  worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools: [
      ...aiToolSet({
        work: { db: workerDb, vault, plugins: undefined, evidenceDir: os.tmpdir() },
        layout: { timeoutMs: 1000, viewTimeoutMs: 1000 },
        taskRecallMax: 5,
        logs: none,
        computer: none,
        vault,
        codeLook: { maxSearches: 2, maxReads: 2 },
        findCode: none,
        triage: none,
      }).filter((x) => !x.triageOnly),
      ...testTools(workerDb, 'worker', { hold: new Promise<void>((r) => (hold = r)) }),
    ],
    reviewer: () => Promise.resolve({ allow: true, reason: 'fine' }),
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
  server = buildApp({
    db,
    accounts: settings,
    sources: testSources(),
    runner: { leaseSeconds: 30, pollMs: 100 },
  });
});
afterEach(() => expect(errors.splice(0).slice(0, 3)).toEqual([]));
afterAll(async () => {
  hold();
  await worker.stop(1000);
  await notes.close();
  await server.close();
  await workerDb.close();
  await db.pool.end();
  await su.end();
  await t.drop();
});

/** 让 P 在「考勤」里 */
const join = async () => {
  for (const at of [null, S.projectId])
    await su.query(
      `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
       values ($1, $2, 'core:tickets:view', $3, $4)`,
      [S.workspaceId, P.userId, at ? 'project' : 'workspace', at],
    );
};
const leave = () => su.query('delete from role_bindings where user_id = $1', [P.userId]);

const open = async (who: Space, projectId = S.projectId) => {
  const r = await server.inject({
    method: 'POST',
    url: `/v1/workspaces/${who.workspaceId}/ai/projects/${projectId}/session`,
    headers: { authorization: `Bearer ${signAccessToken(settings, who.userId)}` },
  });
  return { status: r.statusCode, id: (r.json() as AiProjectSession).id, body: r.json() as object };
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, get: () => Promise<T | undefined | false | null>) {
  for (const end = Date.now() + 15_000; ; await wait(20)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end) throw new Error(`${what}: timed out; ${errors.map(String).join()}`);
  }
}
let n = 0;
const say = (who: Space, sessionId: string, script: Script) =>
  aiCommand(
    db,
    who,
    {
      type: 'send',
      session_id: sessionId,
      mode: 'auto',
      text: JSON.stringify(script),
      client_msg_id: `p${++n}`,
    } as AiCommand,
    waker,
  );
const settled = (who: Space, id: string, said: string) =>
  until(`the answer ${said}`, async () => {
    const d = await readAiSession(db, who, id, {});
    const last = d.items.findLast((x) => x.kind === 'assistant' && x.text);
    return !d.turn && !d.queued.length && last?.text === said && d;
  });
const listed = async (who: Space) =>
  (await listAiSessions(db, who)).items.filter((x) => x.kind === 'project');

it('同一个人同时打开同一个项目只有一段；两个人各一段，互相读不到；别的空间读不到', async () => {
  const both = await Promise.all([open(S), open(S), open(S)]);
  expect(both.map((x) => x.status)).toEqual([200, 200, 200]);
  expect(new Set(both.map((x) => x.id)).size).toBe(1);
  const mine = both[0].id;
  expect(await listed(S)).toMatchObject([
    { id: mine, title: '考勤', project: { id: S.projectId, name: '考勤' } },
  ]);
  const theirs = (await open(P)).id;
  expect(theirs).not.toBe(mine);
  await expect(readAiSession(db, P, mine, {})).rejects.toMatchObject({ code: 'common.not_found' });
  await expect(readAiSession(db, S, theirs, {})).rejects.toMatchObject({
    code: 'common.not_found',
  });
  const far = await seedSpace(db, 'projtalk-far');
  await expect(readAiSession(db, far, mine, {})).rejects.toMatchObject({
    code: 'common.not_found',
  });
  // 别的空间的、没权限的、不存在的，说同一句话
  const no = [await open(far), await open(P, other), await open(P, crypto.randomUUID())];
  expect(no.map((x) => x.status)).toEqual([404, 404, 404]);
  expect(new Set(no.map((x) => (x.body as { code: string }).code)).size).toBe(1);
});

it('离开项目：列表里没有、读不到、说不了，正在答的停下；再加回来还是原来那段', async () => {
  const { id } = await open(P);
  await say(P, id, { calls: [], say: 'hello' });
  await settled(P, id, 'hello');
  await say(P, id, { calls: [['slow'], ['lookup']], say: 'never said' });
  await until('the tool to run', async () => {
    const { rows } = await su.query(
      "select 1 from ai_outlet_claims where session_id = $1 and tool_name = 'slow'",
      [id],
    );
    return rows.length > 0;
  });
  await leave();
  expect(await listed(P)).toEqual([]);
  expect((await open(P)).status).toBe(404);
  await expect(readAiSession(db, P, id, {})).rejects.toMatchObject({ code: 'common.not_found' });
  await expect(say(P, id, { calls: [], say: 'x' })).rejects.toMatchObject({
    code: 'common.not_found',
  });
  hold();
  await until('the turn to stop', async () => {
    const { rows } = await su.query(
      `select d.lease_owner from ai_durable_sessions d join ai_sessions s on s.durable_session_id = d.id
        where s.id = $1 and d.lease_owner is null`,
      [id],
    );
    return rows.length > 0;
  });
  await join();
  expect((await open(P)).id).toBe(id);
  const d = await readAiSession(db, P, id, {});
  expect(d.turn).toBeNull();
  expect(d.items.map((x) => x.text)).toContain('hello');
  expect(d.items.map((x) => x.text)).not.toContain('never said');
  const { rows } = await su.query(
    "select tool from test_effects where session_id = $1 and tool = 'lookup'",
    [id],
  );
  expect(rows).toEqual([]);
});

it('离开项目：登记的等待取消；项目删了先放着，恢复以后还在', async () => {
  const { id } = await open(P);
  const waiting = async () => {
    await su.query(
      `insert into commitments (workspace_id, session_id, kind, next, target, due_at)
       values ($1, $2, 'time', '接着做', '{}', now() + interval '1 day')`,
      [S.workspaceId, id],
    );
  };
  const states = async () =>
    (
      await su.query('select status from commitments where session_id = $1 order by created_at', [
        id,
      ])
    ).rows;
  await su.query('delete from commitments where session_id = $1', [id]);
  await waiting();
  await su.query('update projects set deleted_at = now() where id = $1', [S.projectId]);
  expect(await listed(P)).toEqual([]);
  await runReports(db, { keepDays: 30 }, waker, (e) => errors.push(e));
  expect(await states()).toEqual([{ status: 'waiting' }]);
  await su.query('update projects set deleted_at = null where id = $1', [S.projectId]);
  expect(await listed(P)).toMatchObject([{ id }]);
  await leave();
  await runReports(db, { keepDays: 30 }, waker, (e) => errors.push(e));
  expect(await states()).toEqual([{ status: 'cancelled' }]);
  await join();
});

it('在项目对话里提问题、开任务不用说项目，就是这个项目；别的项目的单子在这里开不了任务', async () => {
  const { id } = await open(S, other);
  await say(S, id, {
    calls: [
      [{ name: 'new_ticket', args: { text: '工资条金额不对' } }],
      [{ name: 'start_task', args: { title: '看看日志', goal: '找原因' } }],
    ],
    say: 'both',
  });
  await settled(S, id, 'both');
  const { rows: made } = await su.query(
    `select r.status, t.project_id from ticket_requests r left join tickets t on t.id = r.ticket_id
      where r.text = '工资条金额不对'`,
  );
  expect(made).toEqual([{ status: 'ticketed', project_id: other }]);
  const { rows: tasks } = await su.query(
    'select project_id, work_item_id from ai_tasks where work_item_id is null',
  );
  expect(tasks).toEqual([{ project_id: other, work_item_id: null }]);

  await su.query(
    `insert into tickets (workspace_id, project_id, title, status, seq_no, current_round)
     values ($1, $2, '考勤的单', 'pending', 900, 1)`,
    [S.workspaceId, S.projectId],
  );
  const { rows } = await su.query("select no from tickets where title = '考勤的单'");
  await say(S, id, {
    calls: [[{ name: 'start_task', args: { title: '修它', goal: '修它', ticket: rows[0].no } }]],
    say: 'no',
  });
  await settled(S, id, 'no');
  expect(asked.at(-1)!.messages.join('\n')).toContain('task.other_project');
});

it('带给 AI 的：这个项目的和全团队的知识，别的项目的不带；五条做法都在', async () => {
  for (const [project, text] of [
    [S.projectId, '考勤的导出都走队列'],
    [other, '薪酬的金额用分存'],
    [null, '提交信息写中文'],
  ])
    await su.query(
      `insert into shared_lessons (workspace_id, project_id, text, status, proposed_by, source, source_trust)
       values ($1, $2, $3, 'active', $4, 'chat', 'trusted')`,
      [S.workspaceId, project, text, S.userId],
    );
  const { id } = await open(S);
  await say(S, id, { calls: [], say: 'known' });
  await settled(S, id, 'known');
  const heard = asked.at(-1)!.messages.join('\n');
  expect(heard).toContain('考勤的导出都走队列');
  expect(heard).toContain('提交信息写中文');
  expect(heard).not.toContain('薪酬的金额用分存');
  for (const r of PROJECT_RULES) expect(heard).toContain(r.text);
});
