// 项目对话和全局 AI 的测试共用：一个空间、两个项目（考勤、薪酬）、一个只在「考勤」里的人。工作进程、工具和服务是正式代码，
// 模型是假的。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiCommand, AiProjectSession } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiToolSet } from '../../src/ai/tool-set.ts';
import { aiWaker } from '../../src/ai/wake.ts';
import { startAiWorker } from '../../src/ai/worker.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx } from '../../src/db/client.ts';
import { projects, repos, repoTargets } from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { notifications } from '../../src/realtime/notifications.ts';
import { aiCommand, readAiSession } from '../../src/service/ai-colleague-service.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { runReports } from '../../src/service/opened-item-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb } from '../db.ts';
import { seedSpace, testAccounts, testSources, type Space } from '../fixtures.ts';
import { scriptedModel, testTools, type Script } from './model.ts';
import { outsideWorld } from './seed.ts';

export type ProjectBench = Awaited<ReturnType<typeof projectBench>>;

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function projectBench(slug: string) {
  const t = await createTestDb();
  const db = createDb(t.appUrl);
  const waker = aiWaker(db);
  const su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  const { settings } = testAccounts();
  const errors: unknown[] = [];
  await outsideWorld(su);
  /** 空间的主人，两个项目都看得到 */
  const S = await seedSpace(db, slug);
  await su.query("update projects set name = '考勤' where id = $1", [S.projectId]);
  /** 第二个项目「薪酬」 */
  const other = await withWorkspaceTx(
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
  /** 同一个空间、只在「考勤」里的人 */
  const P: Space = { ...S, userId: user.id };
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
  const evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), `cc-${slug}-`));
  const workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  const notes = notifications(workerDb);
  const vault = localVault(workerDb, testSources(), undefined);
  const none = {} as never;
  let hold: () => void = () => {};
  const tools = [
    ...aiToolSet({
      work: { db: workerDb, vault, plugins: undefined, evidenceDir },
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
  ];
  const worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools,
    reviewer: () => Promise.resolve({ allow: true, reason: 'fine' }),
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
  const server = buildApp({
    db,
    evidenceDir,
    accounts: settings,
    sources: testSources(),
    runner: { leaseSeconds: 30, pollMs: 100 },
  });

  const headers = (who: Space) => ({
    authorization: `Bearer ${signAccessToken(settings, who.userId)}`,
  });
  const open = async (who: Space, projectId = S.projectId) => {
    const r = await server.inject({
      method: 'POST',
      url: `/v1/workspaces/${who.workspaceId}/ai/projects/${projectId}/session`,
      headers: headers(who),
    });
    return {
      status: r.statusCode,
      id: (r.json() as AiProjectSession).id,
      body: r.json() as object,
    };
  };
  async function until<T>(what: string, get: () => Promise<T | undefined | false | null>) {
    for (const end = Date.now() + 15_000; ; await wait(20)) {
      const x = await get();
      if (x) return x;
      if (Date.now() > end) throw new Error(`${what}: timed out; ${errors.map(String).join()}`);
    }
  }
  let n = 0;
  const say = (who: Space, sessionId: string, script: Script, more: object = {}) =>
    aiCommand(
      db,
      who,
      {
        type: 'send',
        session_id: sessionId,
        mode: 'auto',
        text: JSON.stringify(script),
        client_msg_id: `p${++n}`,
        ...more,
      } as AiCommand,
      waker,
    );
  const read = (who: Space, id: string) => readAiSession(db, who, id, {});
  const settled = (who: Space, id: string, said: string) =>
    until(`the answer ${said}`, async () => {
      const d = await read(who, id);
      const last = d.items.findLast((x) => x.kind === 'assistant' && x.text);
      return !d.turn && !d.queued.length && last?.text === said && d;
    });

  return {
    db,
    workerDb,
    su,
    waker,
    vault,
    tools,
    server,
    headers,
    errors,
    evidenceDir,
    S,
    P,
    other,
    join,
    leave,
    open,
    until,
    say,
    read,
    settled,
    /** cc-sys 定时看一遍 */
    scan: () => runReports(db, { keepDays: 30 }, waker, (e) => errors.push(e)),
    /** 让停在 `slow` 上的工具做完 */
    release: () => hold(),
    async stop() {
      hold();
      await worker.stop(1000);
      await notes.close();
      await server.close();
      await workerDb.close();
      await db.pool.end();
      await su.end();
      await t.drop();
      fs.rmSync(evidenceDir, { recursive: true, force: true });
    },
  };
}
