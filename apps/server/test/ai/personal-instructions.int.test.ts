// 「个性化」（docs/06 §16.20.1 第 18 条、第 50 条第 7 项）：主对话、话题、定时带上，任务会话里一个字都没有（修单、分诊、
// 找代码在 lessons.int.test.ts 和 find-code.int.test.ts 里一起验）；两个人各写各的；换空间仍在；像密码的存不进去；
// 别人的接口和操作记录里看不到写了什么。工作进程是正式代码，模型是假的。
import os from 'node:os';
import type { AiCommand, Me } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KEY_RULES } from '../../src/ai/role-rules.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { roleBindings, roles, users, workspaceMembers } from '../../src/db/schema/index.ts';
import { createWorkspace, insertRow } from '../../src/db/write.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  createAiTopic,
  ensureMain,
  listAiSessions,
  openProjectSession,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import { listAiRoles } from '../../src/service/ai-roles-service.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testAccounts, testSources } from '../fixtures.ts';
import { saveStageBody } from '../skills.ts';
import { asked, scriptedModel } from './model.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
let A: Who;
let P: Who;
/** A 自己的空间 */
let own = '';
/** 空间里的那个项目 */
let projectId = '';
let server: ReturnType<typeof buildApp>;
let worker: AiWorker;
let workerDb: Db;
let notes: Notifications;
const errors: unknown[] = [];
const { settings } = testAccounts();

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Pool({ connectionString: t.superUrl, max: 2 });
  waker = aiWaker(db);
  const S = await seedSpace(db, 'personal');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  projectId = S.projectId;
  own = await db.orm.transaction(
    async (tx) =>
      (await createWorkspace(tx, A.userId, { kind: 'personal', slug: 'own', name: '我的' }))
        .workspaceId,
  );
  await withWorkspaceTx(db, A, async (tx, ctx) => {
    const [u] = await db.orm
      .insert(users)
      .values({ email: 'peer@personal.test', displayName: '李娜' })
      .returning();
    P = { userId: u!.id, workspaceId: S.workspaceId };
    const [admin] = await tx.select().from(roles).where(eq(roles.key, 'ws_admin'));
    await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
    await insertRow(tx, ctx, roleBindings, {
      userId: u!.id,
      roleId: admin!.id,
      scopeType: 'workspace',
    });
  });
  server = buildApp({
    db,
    evidenceDir: os.tmpdir(),
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200, pollMs: 100 },
    name: 'worker',
    notifications: notes,
    tools: workTools({
      db: workerDb,
      vault: localVault(workerDb, testSources(), undefined),
      plugins: undefined,
      evidenceDir: os.tmpdir(),
    }),
    reviewer: null,
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
});
afterEach(() => {
  expect(errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  await worker?.stop(1000);
  await notes?.close();
  await workerDb?.close();
  await server?.close();
  await db?.pool.end();
  await su?.end();
  await t?.drop();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function call(who: Who, method: string, url: string, payload?: object) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload,
    headers: {
      authorization: `Bearer ${signAccessToken(settings, who.userId)}`,
      'idempotency-key': crypto.randomUUID(),
    },
  });
  return { status: res.statusCode, body: res.body ? res.json() : null, raw: res.body };
}
const write = (who: Who, text: string | null) =>
  call(who, 'PATCH', '/v1/me/preferences', { ai_instructions: text });
const kept = async (who: Who) => ((await call(who, 'GET', '/v1/me')).body as Me).ai_instructions;

let n = 0;
/** 说一句，返回模型读到的整段话 */
async function heard(who: Who, session: string): Promise<string> {
  const said = `Answer ${++n}.`;
  await aiCommand(
    db,
    who,
    {
      type: 'send',
      session_id: session,
      mode: 'auto',
      text: JSON.stringify({ calls: [], say: said }),
      client_msg_id: `p${n}`,
    } as AiCommand,
    waker,
  );
  for (const end = Date.now() + 20_000; ; await wait(30)) {
    const d = await readAiSession(db, who, session, {});
    if (!d.turn && d.items.findLast((x) => x.kind === 'assistant')?.text === said)
      return [asked.at(-1)!.system, ...asked.at(-1)!.messages].join('\n');
    if (Date.now() > end) throw new Error(`no answer; errors: ${errors.map(String).join()}`);
  }
}
const mainOf = async (who: Who) => {
  await ensureMain(db, who);
  return (await listAiSessions(db, who)).items.find((x) => x.kind === 'main')!.id;
};

const MINE = '叫我老刘，先说结论再说理由';
const THEIRS = '用英文回我，越短越好';

describe('个性化', () => {
  it('存之前去首尾空格，空的算清掉；太长、像密码的不收，以前写的还在', async () => {
    expect((await write(A, `  ${MINE}\n `)).body.ai_instructions).toBe(MINE);
    expect(await write(A, '登录用 password=Hunter2abcXYZ')).toMatchObject({
      status: 400,
      body: { code: 'account.ai_instructions_secret' },
    });
    expect((await write(A, '字'.repeat(1501))).body.code).toBe('account.ai_instructions_too_long');
    expect(await kept(A)).toBe(MINE);
    for (const none of ['   ', null]) {
      expect((await write(A, none)).body.ai_instructions).toBeNull();
      await write(A, MINE);
    }
  });

  it('主对话、话题、定时带上，任务会话里一个字都没有；两个人各写各的；换空间仍在', async () => {
    await write(A, MINE);
    await write(P, THEIRS);
    const main = await heard(A, await mainOf(A));
    expect(main).toContain(MINE);
    expect(main).not.toContain(THEIRS);
    const peer = await heard(P, await mainOf(P));
    expect(peer).toContain(THEIRS);
    expect(peer).not.toContain(MINE);

    const topic = (await createAiTopic(db, A, {})).id;
    expect(await heard(A, topic)).toContain(MINE);
    // 同一个会话换成别的种类：背景只看种类和主人
    const as = async (kind: 'routine_run' | 'task') => {
      const { id } = await createAiTopic(db, A, {});
      await su.query(`update ai_sessions set kind = $2 where id = $1`, [id, kind]);
      return heard(A, id);
    };
    expect(await as('routine_run')).toContain(MINE);
    expect(await as('task')).not.toContain(MINE);

    const elsewhere = { userId: A.userId, workspaceId: own };
    expect(await heard(elsewhere, await mainOf(elsewhere))).toContain(MINE);

    await write(A, null);
    expect(await heard(A, topic)).not.toContain('How this person wants you to talk');
  });

  it('「给 AI 的说明」页面上写的就是模型收到的：固定规则一条不少，改了「怎么做」下一次就照新的', async () => {
    const page = async (role: string) =>
      (await listAiRoles(db, [], A.userId, A.workspaceId)).items.find((x) => x.role === role)!;
    /** `not`：这种对话里没有的那几组，全局 AI 和项目对话各有一组自己的 */
    const lines = (r: Awaited<ReturnType<typeof page>>, ...not: string[]) => [
      r.body!,
      // 这一条只在写了个性化时带上，先查好单子那条只在说到某张单时带上（work.int.test.ts），那句「主动检查」只在它跑的时候带上；拿登录钥匙来说话时才有的那几条在 access-keys 里看
      ...r.groups
        .filter((g) => !not.includes(g.key))
        .flatMap((g) => g.rules)
        .filter((x) => !['personal', 'proactive', 'ahead', 'found'].includes(x.key))
        .map((x) => x.text)
        .filter((x) => !Object.values(KEY_RULES).some((k) => k.text === x)),
    ];
    const { id: inProject } = await openProjectSession(db, A, projectId);
    const before = await page('colleague');
    const first = await heard(A, inProject);
    for (const x of lines(before, 'global')) expect(first).toContain(x);
    const global = await heard(A, await mainOf(A));
    for (const x of lines(before, 'project')) expect(global).toContain(x);

    for (const [stage, body] of [
      ['colleague', '每次先说结论，再说依据'],
      ['routine', '定时的结果只写三行'],
    ] as const) {
      const now = (await page(stage)).skill!;
      await saveStageBody(db, A.userId, A.workspaceId, stage, {
        body,
        base_skill_id: now.skill_id,
        base_version_no: now.version_no,
      });
    }
    const run = (await createAiTopic(db, A, {})).id;
    await su.query(`update ai_sessions set kind = 'routine_run' where id = $1`, [run]);
    const got = await heard(A, run);
    for (const role of ['colleague', 'routine'])
      for (const x of lines(await page(role), 'global', 'project')) expect(got).toContain(x);
    expect(got).not.toContain(before.body!);
    expect(await heard(A, (await createAiTopic(db, A, {})).id)).not.toContain('定时的结果只写三行');
  });

  it('别人的接口和操作记录里看不到写了什么，只记「改了个性化」，记在本人自己的空间', async () => {
    await write(A, '只有我自己知道的说话方式');
    const { rows } = await su.query(
      `select workspace_id, e::text as all from events e where entity_type = 'users' order by created_at`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const e of rows) expect(e.all).not.toMatch(/只有我自己|叫我老刘|用英文回我/);
    expect(rows.at(-1).workspace_id).toBe(own);

    // P 是这个空间的管理员
    for (const url of ['/members', '/operation-logs', '/remembered', '/ai/sessions']) {
      const r = await call(P, 'GET', `/v1/workspaces/${A.workspaceId}${url}`);
      expect([url, r.status]).toEqual([url, 200]);
      expect(r.raw).not.toContain('只有我自己知道');
    }
    expect(await kept(P)).toBe(THEIRS);
  });
});
