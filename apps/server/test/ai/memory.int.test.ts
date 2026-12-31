// 记忆与规则（docs/06 §16.2 D12，AC7c）：AI 在主对话里记一条，没读过外部内容的那一轮直接生效，读过工单的那一轮
// 先放「待你确认」、本人点了才用；记下的带进之后的回答。个人记忆别人看不到、动不了。全队教过的在
// lessons.int.test.ts。工作进程是正式代码，模型是假的。
import os from 'node:os';
import type { AiCommand } from '@cloudcraft/core-protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { addRule } from '../../src/actions/colleague/rules.ts';
import { confirmed, editMemory, forget } from '../../src/actions/colleague/memory.ts';
import type { Action } from '../../src/actions/define.ts';
import { runAction } from '../../src/actions/run.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { pickRelevant } from '../../src/repo/relevance.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { users, workspaceMembers } from '../../src/db/schema/index.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  ensureMain,
  listAiConstraints,
  listAiSessions,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import { readMemory } from '../../src/service/ai-memory-service.ts';
import { listRemembered } from '../../src/service/remembered-service.ts';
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
    tools: workTools(deps),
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
const act = (who: Who, action: Action, args: object) =>
  runAction(
    { db, vault: localVault(db, testSources(), undefined) },
    { userId: who.userId, ws: who.workspaceId },
    action,
    { ...args },
    { key: crypto.randomUUID(), clientSource: 'pc_ui' },
  );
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
      calls: [
        [
          {
            name: 'remember',
            args: { text: '我负责审批中心，前端代码在 approval-web', about: 'me' },
          },
        ],
      ],
      say: 'Noted.',
    });
    // 读了单子再记：这一轮算读过外部内容
    await say(main, '2', {
      calls: [
        [{ name: 'find_tickets', args: {} }],
        [{ name: 'remember', args: { text: '测试环境每周三 20:00 重置数据', about: 'team' } }],
      ],
      say: 'Noted, waiting for you.',
    });
    const book = (who: Who) => listRemembered(db, who.userId, who.workspaceId, {}, 'zh-CN');
    const mine = await book(A);
    expect(mine.items).toEqual([
      // 等本人点头的在最前
      expect.objectContaining({
        text: '测试环境每周三 20:00 重置数据',
        status: 'pending',
        can: { edit: true, delete: true, decide: true },
      }),
      expect.objectContaining({
        ref: { kind: 'mine', id: expect.any(String) },
        text: '我负责审批中心，前端代码在 approval-web',
        status: 'active',
        used_60d: null,
      }),
    ]);
    // 下一轮带上生效的那条，待确认的不带
    await say(main, '3', { calls: [], say: 'Ok.' });
    expect(background()).toContain('我负责审批中心');
    expect(background()).not.toContain('每周三 20:00');

    const [pending, ai] = mine.items.map((x) => x.ref.id) as [string, string];
    // 同空间的别人看不到、确认不了、删不了
    expect((await book(P)).items).toEqual([]);
    const gone = { code: 'memory.not_found' };
    await expect(act(P, confirmed, { memory: pending })).rejects.toMatchObject(gone);
    await expect(act(P, forget, { memory: pending })).rejects.toMatchObject(gone);
    // 本人确认后带上；改过的算本人写的
    await act(A, confirmed, { memory: pending });
    await act(A, editMemory, { memory: ai, text: '我负责审批中心和工单' });
    for (const id of [pending, ai])
      expect(await readMemory(db, A, id)).toMatchObject({ status: 'active' });
    await say(main, '4', { calls: [], say: 'Ok.' });
    expect(background()).toContain('每周三 20:00');
    expect(background()).toContain('我负责审批中心和工单');
    await act(A, forget, { memory: ai });
    expect((await book(A)).items.map((x) => x.ref.id)).not.toContain(ai);
  });

  it('挑记住的（第 10 项）：没到上限全带；超过时三分之一给最近的、其余按像不像，结果稳定', async () => {
    const at = (day: number) => new Date(Date.UTC(2026, 0, day));
    const items = [
      { id: 'a', text: '导出表格走后台任务', updatedAt: at(1) },
      { id: 'b', text: '按钮用主题色', updatedAt: at(2) },
      { id: 'c', text: '导出文件名带日期', updatedAt: at(3) },
      { id: 'd', text: '时间都存 UTC', updatedAt: at(4) },
      { id: 'e', text: '接口都要鉴权', updatedAt: at(5) },
      { id: 'f', text: '提交信息写中文', updatedAt: at(6) },
    ];
    const pick = (list: typeof items, limit: number, said = '导出的表格打不开') =>
      withWorkspaceTx(db, A, async (tx) => {
        const r = await pickRelevant(tx, list, said, limit);
        return [r.recent.map((x) => x.id).join(''), r.matched.map((x) => x.id).join('')];
      });
    expect(await pick(items, 6)).toEqual(['fedcba', '']);
    // 上限 3：最近的 1 条，其余 2 条按像不像
    expect(await pick(items, 3)).toEqual(['f', 'ac']);
    expect(await pick([...items].reverse(), 3)).toEqual(['f', 'ac']);
    // 一条都不像：用最近的补满
    expect(await pick(items, 3, 'zzz')).toEqual(['f', 'ed']);
    expect(await pick(items, 0)).toEqual(['', '']);
  });

  it('记住的要求不带话题时全列出来，「只在这个话题」的带上话题标题', async () => {
    const main = (await listAiSessions(db, A)).items.find((x) => x.kind === 'main')!;
    const d = await readAiSession(db, A, main.id, {});
    const said = d.items.find((x) => x.kind === 'user')!;
    await act(A, addRule, { session_id: main.id, entry_id: said.id, scope: 'session' });
    const all = await listAiConstraints(db, A);
    expect(all.items).toEqual([
      expect.objectContaining({ scope: 'session', session_id: main.id, session_title: main.title }),
    ]);
    expect((await listAiConstraints(db, A, main.id)).items[0]).not.toHaveProperty('session_title');
    expect((await listAiConstraints(db, P)).items).toEqual([]);
  });
});
