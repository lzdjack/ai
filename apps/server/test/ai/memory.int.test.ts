// 记忆与规则（docs/06 §16.2 D12，AC7c）：AI 在主对话里记一条，没读过外部内容的那一轮直接生效，读过工单的那一轮
// 先放「待你确认」、本人点了才用；记下的带进之后的回答。个人记忆别人看不到、动不了；团队知识成员提、能管 AI 设置的
// 人批准才生效，批准后每个人的 AI 同事都带上。工作进程是正式代码，模型是假的。
import os from 'node:os';
import type { AiCommand } from '@cloudcraft/core-protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { memoryTools } from '../../src/ai/memory-tools.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { NotFoundError } from '../../src/db/write.ts';
import { users, workspaceMembers } from '../../src/db/schema/index.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  createAiConstraint,
  ensureMain,
  listAiConstraints,
  listAiSessions,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import {
  confirmMemory,
  createMemory,
  deleteMemory,
  listMemories,
  updateMemory,
} from '../../src/service/ai-memory-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testSources } from '../fixtures.ts';
import type { Script } from './model.ts';
import { asked, scriptedModel } from './model.ts';

let t: TestDb;
let db: Db;
let waker: AiWaker;
let A: Who;
/** 同一个空间的普通成员 */
let P: Who;
let worker: AiWorker;
let workerDb: Db;
let notes: Notifications;
const errors: unknown[] = [];

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  const S = await seedSpace(db, 'memory');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  const [peer] = await db.orm
    .insert(users)
    .values({ email: 'memory-peer@test.local', displayName: '李娜' })
    .returning();
  await withWorkspaceTx(db, A, (tx) =>
    tx.insert(workspaceMembers).values({ workspaceId: A.workspaceId, userId: peer!.id }),
  );
  P = { userId: peer!.id, workspaceId: A.workspaceId };
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  const deps = {
    db: workerDb,
    vault: localVault(workerDb, testSources(), undefined),
    plugins: undefined,
    evidenceDir: os.tmpdir(),
  };
  worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools: [...workTools(deps), ...memoryTools(deps)],
    reviewer: null,
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
});
afterEach(() => {
  expect(errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  await worker.stop(1000);
  await notes.close();
  await workerDb.close();
  await db.pool.end();
  await t.drop();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, get: () => Promise<T | undefined | false | null>) {
  for (const end = Date.now() + 20_000; ; await wait(50)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}
const lastAsked = () => asked.at(-1)!.messages.join('\n');
/** 这一轮背景资料里的记忆和团队知识（对话记录里的原话不算） */
const background = () => /<background>([\s\S]*?)<\/background>/.exec(lastAsked())?.[1] ?? '';

async function say(main: string, n: string, s: Script) {
  await aiCommand(
    db,
    A,
    {
      type: 'send',
      session_id: main,
      mode: 'auto',
      text: JSON.stringify(s),
      client_msg_id: n,
    } as AiCommand,
    waker,
  );
  await until(`turn ${n}`, async () => {
    const d = await readAiSession(db, A, main, {});
    return d.turn === null && d.items.filter((x) => x.kind === 'assistant').length >= Number(n);
  });
}

describe('记忆与规则', () => {
  it('AI 记的：干净的一轮直接用，读过工单的一轮等本人确认；别人看不到也动不了', async () => {
    await ensureMain(db, A);
    const main = (await listAiSessions(db, A)).items.find((x) => x.kind === 'main')!.id;
    await say(main, '1', {
      calls: [[{ name: 'remember', args: { text: '我负责审批中心，前端代码在 approval-web' } }]],
      say: 'Noted.',
    });
    // 读了单子再记：这一轮算读过外部内容
    await say(main, '2', {
      calls: [
        [{ name: 'find_tickets', args: {} }],
        [{ name: 'remember', args: { text: '测试环境每周三 20:00 重置数据' } }],
      ],
      say: 'Noted, waiting for you.',
    });
    const mine = await listMemories(db, A);
    expect(mine.can_approve).toBe(true);
    expect(mine.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: '我负责审批中心，前端代码在 approval-web',
          status: 'active',
          by: 'ai',
          source_session_id: main,
        }),
        expect.objectContaining({
          text: '测试环境每周三 20:00 重置数据',
          status: 'pending_confirm',
        }),
      ]),
    );
    // 下一轮带上生效的那条，待确认的不带
    await say(main, '3', { calls: [], say: 'Ok.' });
    expect(background()).toContain('我负责审批中心');
    expect(background()).not.toContain('每周三 20:00');

    const pending = mine.items.find((x) => x.status === 'pending_confirm')!;
    // 同空间的别人看不到、确认不了、删不了
    expect((await listMemories(db, P)).items).toEqual([]);
    await expect(confirmMemory(db, P, pending.id)).rejects.toThrow(NotFoundError);
    await expect(deleteMemory(db, P, pending.id)).rejects.toThrow(NotFoundError);
    // 本人确认后带上；改过的算本人写的
    expect(await confirmMemory(db, A, pending.id)).toMatchObject({ status: 'active' });
    const ai = mine.items.find((x) => x.status === 'active')!;
    expect(await updateMemory(db, A, ai.id, { text: '我负责审批中心和工单' })).toMatchObject({
      by: 'person',
      mine: true,
      source_session_id: null,
    });
    await say(main, '4', { calls: [], say: 'Ok.' });
    expect(background()).toContain('每周三 20:00');
    expect(background()).toContain('我负责审批中心和工单');
    await deleteMemory(db, A, ai.id);
    expect((await listMemories(db, A)).items.map((x) => x.id)).not.toContain(ai.id);
  });

  it('团队知识：成员提的等批准，能管 AI 设置的人批准后大家都带上；成员批不了', async () => {
    const asked1 = await createMemory(db, P, {
      scope: 'space',
      text: '老接口 /v1/flow 下个月下线',
    });
    expect(asked1).toMatchObject({ status: 'pending_confirm', author: '李娜', mine: true });
    expect((await listMemories(db, P)).can_approve).toBe(false);
    await expect(confirmMemory(db, P, asked1.id)).rejects.toMatchObject({ code: 'auth.forbidden' });
    // 管理员看得到、批准；批准后提的人不能再改
    expect((await listMemories(db, A)).items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: asked1.id, mine: false })]),
    );
    expect(await confirmMemory(db, A, asked1.id)).toMatchObject({ status: 'active' });
    await expect(updateMemory(db, P, asked1.id, { text: 'x' })).rejects.toMatchObject({
      code: 'auth.forbidden',
    });
    // 管理员自己写的直接生效
    expect(
      await createMemory(db, A, { scope: 'space', text: '发布窗口是工作日 10:00–17:00' }),
    ).toMatchObject({ status: 'active' });
    const main = (await listAiSessions(db, A)).items.find((x) => x.kind === 'main')!.id;
    await say(main, '5', { calls: [], say: 'Ok.' });
    expect(background()).toContain('Team knowledge');
    expect(background()).toContain('/v1/flow');
  });

  it('记住的要求不带话题时全列出来，「只在这个话题」的带上话题标题', async () => {
    const main = (await listAiSessions(db, A)).items.find((x) => x.kind === 'main')!;
    const d = await readAiSession(db, A, main.id, {});
    const said = d.items.find((x) => x.kind === 'user')!;
    await createAiConstraint(db, A, { session_id: main.id, entry_id: said.id, scope: 'session' });
    const all = await listAiConstraints(db, A);
    expect(all.items).toEqual([
      expect.objectContaining({ scope: 'session', session_id: main.id, session_title: main.title }),
    ]);
    expect((await listAiConstraints(db, A, main.id)).items[0]).not.toHaveProperty('session_title');
    expect((await listAiConstraints(db, P)).items).toEqual([]);
  });
});
