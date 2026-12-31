// 长对话的上下文（docs/06 §16.2 D12）：记住的要求只收用户原话、每轮都带上、按话题和有效期生效；对话长了自动整理，
// 模型只读摘要和最近的原文，原文照样翻得到；换话题插分段线；查以前的对话能查到整理掉的原文，查不到别人的。
// 工作进程是正式代码，模型是假的；上下文窗口故意设得很小，几轮就要整理。
import type {
  AiCommand,
  AiSessionDetail,
  CreateAiConstraintRequest,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { addRule, deleteRule, editRule } from '../../src/actions/colleague/rules.ts';
import type { Action } from '../../src/actions/define.ts';
import { runAction } from '../../src/actions/run.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { users, workspaceMembers } from '../../src/db/schema/index.ts';
import { insertRow, NotFoundError } from '../../src/db/write.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  createAiTopic,
  listAiConstraints,
  listAiSessions,
  readAiSession,
  readAiConstraint,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import { ApiFailure } from '../../src/service/errors.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testSources } from '../fixtures.ts';
import { asked, scriptedModel, SUMMARY, testTools, type Script } from './model.ts';
import { outsideWorld } from './seed.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
let A: Who;
let B: Who;
let worker: AiWorker;
let workerDb: Db;
let notes: Notifications;
const errors: unknown[] = [];

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  await outsideWorld(su);
  const S = await seedSpace(db, 'context');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  const [u] = await db.orm
    .insert(users)
    .values({ email: 'b@context.test', displayName: 'b' })
    .returning();
  await withWorkspaceTx(db, A, (tx, ctx) =>
    insertRow(tx, ctx, workspaceMembers, { userId: u!.id }),
  );
  B = { userId: u!.id, workspaceId: S.workspaceId };
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  worker = await startAiWorker({
    db: workerDb,
    // 读满 3000 token 就整理，只留最近约 600 token 的原文；不在后台提前整理，好让每次都确定发生
    settings: {
      ...AI_WORKER_DEFAULTS,
      contextWindow: 4000,
      maxOutputTokens: 1000,
      keepRecentTokens: 600,
      compactAheadTokens: 0,
      modelRetryMs: 100,
      failureBackoffMs: 200,
    },
    name: 'worker',
    notifications: notes,
    tools: testTools(workerDb, 'worker'),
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
  await su.end();
  await t.drop();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(
  what: string,
  get: () => Promise<T | undefined | false | null>,
  ms = 15_000,
) {
  for (const end = Date.now() + ms; ; await wait(20)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}

let n = 0;
const say = (who: Who, sessionId: string, script: Script) =>
  aiCommand(
    db,
    who,
    {
      type: 'send',
      session_id: sessionId,
      mode: 'auto',
      text: JSON.stringify(script),
      client_msg_id: `x${++n}`,
    } as AiCommand,
    waker,
  );
const read = (who: Who, id: string) => readAiSession(db, who, id, {});
const mainOf = async (who: Who) =>
  (await listAiSessions(db, who)).items.find((x) => x.kind === 'main')!;
const ended = (who: Who, id: string, k: number) =>
  until(`${k} answers`, async () => {
    const d = await read(who, id);
    const answers = d.items.filter((x) => x.kind === 'assistant' && !x.aborted).length;
    return !d.turn && !d.queued.length && answers >= k && d;
  });
const userItems = (d: AiSessionDetail) => d.items.filter((x) => x.kind === 'user');
/** 模型最近一次被问时读到的全部内容 */
const lastAsked = () => asked.at(-1)!.messages.join('\n');
const failsWith = async (p: Promise<unknown>, code: string) => {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ApiFailure);
  expect((e as ApiFailure).code).toBe(code);
};
const act = (who: Who, action: Action, args: object) =>
  runAction(
    { db, vault: localVault(db, testSources(), undefined) },
    { userId: who.userId, ws: who.workspaceId },
    action,
    { ...args },
    { key: crypto.randomUUID(), clientSource: 'pc_ui' },
  );
/** 在一句话下面点「记住」 */
const addTo = async (who: Who, req: CreateAiConstraintRequest) =>
  readAiConstraint(db, who, (await act(who, addRule, req)).result.rule_id as string);
/** 一段很长的回答：几轮就能把小窗口读满 */
const LONG = 'The answer goes on. '.repeat(120);

describe('长对话的上下文', () => {
  it('记住的要求只收原话、每轮都带上；整理以后模型读摘要，原文都还在', async () => {
    const main = await mainOf(A);
    await say(A, main.id, { calls: [], note: 'turn-0 以后回答都先写结论', say: 'ok' });
    const first = await ended(A, main.id, 1);
    const said = userItems(first)[0]!;

    // 只能记自己说过的话：改写过的、不是用户说的那条、别人的会话都不行
    await failsWith(
      addTo(A, {
        session_id: main.id,
        entry_id: said.id,
        text: '回答都写结论',
        scope: 'user',
      }),
      'ai.not_your_words',
    );
    const answer = first.items.find((x) => x.kind === 'assistant')!;
    await failsWith(
      addTo(A, { session_id: main.id, entry_id: answer.id, scope: 'user' }),
      'ai.not_your_words',
    );
    await expect(
      addTo(B, { session_id: main.id, entry_id: said.id, scope: 'user' }),
    ).rejects.toThrow(NotFoundError);

    const rule = await addTo(A, {
      session_id: main.id,
      entry_id: said.id,
      text: '以后回答都先写结论',
      scope: 'user',
    });
    expect(rule).toMatchObject({ scope: 'user', session_id: null, source_entry_id: said.id });

    // 一轮比一轮长，读满了就整理
    const turns = 7;
    for (let i = 1; i <= turns; i++) {
      await say(A, main.id, { calls: [], note: `turn-${i}`, say: LONG });
      await ended(A, main.id, i + 1);
    }
    const d = await read(A, main.id);
    const marks = d.items.filter((x) => x.kind === 'compaction');
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.at(-1)!.covered).toBeGreaterThan(0);
    // 原文一条不少
    expect(userItems(d).map((x) => JSON.parse(x.text).note)).toEqual(
      Array.from({ length: turns + 1 }, (_, i) =>
        i === 0 ? 'turn-0 以后回答都先写结论' : `turn-${i}`,
      ),
    );
    // 模型读到的是摘要 + 最近的原文，要求还在最前面
    const seen = lastAsked();
    expect(seen).toContain(SUMMARY);
    expect(seen).not.toContain('turn-1"');
    expect(seen).toContain(`turn-${turns}`);
    expect(seen.indexOf('以后回答都先写结论')).toBeLessThan(seen.indexOf(SUMMARY));
  }, 60_000);

  it('只这个话题的要求只在这个话题里带；改范围、删掉都在下一轮生效', async () => {
    const main = await mainOf(A);
    const topic = await createAiTopic(db, A, { title: '发布' });
    await say(A, topic.id, { calls: [], note: '这个话题里先别动手', say: 'ok' });
    const d = await ended(A, topic.id, 1);
    const local = await addTo(A, {
      session_id: topic.id,
      entry_id: userItems(d)[0]!.id,
      text: '先别动手',
      scope: 'session',
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    const texts = async (id: string) =>
      (await listAiConstraints(db, A, id)).items.map((x) => x.text);
    expect(await texts(topic.id)).toEqual(['以后回答都先写结论', '先别动手']);
    expect(await texts(main.id)).toEqual(['以后回答都先写结论']);
    // 别人看不到
    await expect(listAiConstraints(db, B, topic.id)).rejects.toThrow(NotFoundError);
    await failsWith(act(B, deleteRule, { rule: local.id }), 'constraint.not_found');

    await say(A, topic.id, { calls: [], note: 'next', say: 'ok' });
    await ended(A, topic.id, 2);
    expect(lastAsked()).toContain('先别动手 (until');

    // 改成所有对话都带：主对话也读得到
    await act(A, editRule, { rule: local.id, scope: 'user', expires_at: null });
    expect(await texts(main.id)).toEqual(['以后回答都先写结论', '先别动手']);
    // 过去的时间不收；到了时间的不再带
    const past = new Date(Date.now() - 1000).toISOString();
    await failsWith(act(A, editRule, { rule: local.id, expires_at: past }), 'constraint.past');
    const until = (at: string | null) =>
      su.query('update constraints set expires_at = $2 where id = $1', [local.id, at]);
    await until(past);
    expect(await texts(main.id)).toEqual(['以后回答都先写结论']);
    await until(null);
    await act(A, deleteRule, { rule: local.id });
    await say(A, topic.id, { calls: [], note: 'after', say: 'ok' });
    await ended(A, topic.id, 3);
    expect(lastAsked()).not.toContain('先别动手 (until');
    expect(lastAsked()).not.toMatch(/- 先别动手$/m);
  }, 30_000);

  it('换话题插分段线；查以前的对话能查到整理掉的原文，查不到别人的', async () => {
    const bMain = await mainOf(B);
    await say(B, bMain.id, { calls: [], note: 'turn-0 of someone else', say: 'ok' });
    await ended(B, bMain.id, 1);

    const topic = await createAiTopic(db, A, {});
    await say(A, topic.id, {
      calls: [
        [{ name: 'start_topic', args: { title: '发布问题' } }],
        [{ name: 'search_history', args: { query: 'turn-0' } }],
      ],
      say: 'found',
    });
    const d = await ended(A, topic.id, 1);
    expect(d.items.filter((x) => x.kind === 'segment').map((x) => x.text)).toEqual(['发布问题']);
    // 分段线不当成一次工具调用显示
    expect(d.items.filter((x) => x.kind === 'tool').map((x) => x.tool!.name)).toEqual([
      'search_history',
    ]);
    const seen = lastAsked();
    expect(seen).toContain('[main conversation] person:');
    expect(seen).toContain('turn-0 以后回答都先写结论');
    expect(seen).not.toContain('someone else');
  }, 30_000);
});
