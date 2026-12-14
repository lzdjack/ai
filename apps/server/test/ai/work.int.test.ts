// AI 同事替人办事（docs/06 §16.1、§16.16）：以会话主人的身份查单；让 Bot 接着做要先出确认卡，批准时这张单还在
// 卡上那一轮才做，轮次变了就不做；一张单一个工作项话题，再点进来回到原来那个；别的空间的人查不到、开不了。
// 工作进程是正式代码，模型是假的。
import crypto from 'node:crypto';
import os from 'node:os';
import type { AiCommand } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { effectPolicy } from '../../src/ai/tools.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { NotFoundError } from '../../src/db/write.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  createAiTopic,
  decideAiCard,
  listAiSessions,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testSources, type Space } from '../fixtures.ts';
import { asked, scriptedModel, type Script } from './model.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
let S: Space;
let A: Who;
let O: Who;
let worker: AiWorker;
let workerDb: Db;
let notes: Notifications;
const errors: unknown[] = [];
const ticketId = crypto.randomUUID();

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  S = await seedSpace(db, 'work');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  const other = await seedSpace(db, 'work-other');
  O = { userId: other.userId, workspaceId: other.workspaceId };
  // M-7 正在由 Bot 修第 1 轮，A 是修复人（直接写表，不走整条修复流程）
  const q = (sql: string, v: unknown[]) => su.query(sql, v);
  await q(
    `insert into tickets (id, workspace_id, project_id, title, status, seq_no, current_round)
     values ($1, $2, $3, 'Login button does nothing', 'fixing', 7, 1)`,
    [ticketId, S.workspaceId, S.projectId],
  );
  await q(
    `insert into ticket_assignees (workspace_id, project_id, ticket_id, user_id) values ($1, $2, $3, $4)`,
    [S.workspaceId, S.projectId, ticketId, S.userId],
  );
  await q(
    `insert into rounds (workspace_id, project_id, ticket_id, round_no, status) values ($1, $2, $3, 1, 'fixing')`,
    [S.workspaceId, S.projectId, ticketId],
  );
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools: workTools({
      db: workerDb,
      sources: testSources(),
      plugins: undefined,
      evidenceDir: os.tmpdir(),
    }),
    policy: effectPolicy,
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
      client_msg_id: `w${++n}`,
    } as AiCommand,
    waker,
  );
const read = (who: Who, id: string) => readAiSession(db, who, id, {});
const ended = (who: Who, id: string, k: number) =>
  until(`${k} answers`, async () => {
    const d = await read(who, id);
    const answers = d.items.filter((x) => x.kind === 'assistant' && !x.aborted).length;
    return !d.turn && !d.queued.length && answers >= k && d;
  });
/** 工具交回给模型的原文（界面上不显示）：模型最近一次被问时读到的全部内容 */
const lastAsked = () => asked.at(-1)!.messages.join('\n');
/** 等卡出来（客户端读会话时拿到），看卡上写的；PC 和手机同时批准，只有一个算数，另一个知道是谁先批的 */
const approve = async (who: Who, id: string) => {
  const card = await until('a card', async () => {
    const d = await read(who, id);
    return d.turn?.state === 'waiting' && d.approvals[0];
  });
  expect(card.mobile_allowed).toBe(true);
  const both = await Promise.all([
    decideAiCard(db, who, card.id, 'approved', 'pc', waker),
    decideAiCard(db, who, card.id, 'approved', 'mobile', waker),
  ]);
  expect(both.filter((x) => x.status === 'done')).toHaveLength(1);
  expect(both.find((x) => x.status !== 'done')).toMatchObject({ status: 'approved' });
  // 答完马上读：worker 还没重写快照，答过的卡也不再下发，列表里等你决定的数跟着变
  expect((await read(who, id)).approvals.map((c) => c.id)).not.toContain(card.id);
  expect((await listAiSessions(db, who)).items.find((x) => x.id === id)?.pending_cards).toBe(0);
  expect(
    (await decideAiCard(db, who, card.id, 'denied', 'pc', waker)).decided_by_name,
  ).toBeTruthy();
  return card;
};
const supplements = async () =>
  (
    await su.query<{ s: { text: string }[] }>(
      'select supplements as s from rounds where ticket_id = $1 and round_no = 1',
      [ticketId],
    )
  ).rows[0]!.s.map((x) => x.text);

describe('AI 同事替人办事', () => {
  it('一张单一个话题：再点回到原来那个，模型知道在哪张单上，别的空间的人开不了', async () => {
    const a = await createAiTopic(db, A, { work_item_id: ticketId });
    expect(a).toMatchObject({ kind: 'topic', title: 'Login button does nothing' });
    expect((await createAiTopic(db, A, { work_item_id: ticketId })).id).toBe(a.id);
    expect(
      (await listAiSessions(db, A)).items.filter((x) => x.work_item_id === ticketId),
    ).toHaveLength(1);
    await expect(createAiTopic(db, O, { work_item_id: ticketId })).rejects.toBeInstanceOf(
      NotFoundError,
    );

    await say(A, a.id, { calls: [[{ name: 'read_ticket', args: { ticket: 'M-7' } }]] });
    await ended(A, a.id, 1);
    expect(lastAsked()).toContain('This topic is about ticket M-7');
    expect(lastAsked()).toMatch(/toolResult: M-7 status fixing.*Login button does nothing/s);
  });

  it('让 Bot 接着做：先出卡，批准后按这一轮补给 Bot', async () => {
    const a = await createAiTopic(db, A, { work_item_id: ticketId });
    await say(A, a.id, {
      calls: [
        [{ name: 'tell_bot', args: { ticket: 'M-7', round: 1, instruction: 'Check Safari too' } }],
      ],
    });
    const card = await approve(A, a.id);
    expect(card.description).toContain('Check Safari too');
    expect(await supplements()).toEqual([]);
    await ended(A, a.id, 2);
    expect(lastAsked()).toContain('Told the Bot on M-7 (supplement)');
    expect(await supplements()).toEqual(['Check Safari too']);
  });

  it('卡还没批，单子已经到了下一轮：批准后不做，告诉模型为什么', async () => {
    const a = await createAiTopic(db, A, { work_item_id: ticketId });
    await say(A, a.id, {
      calls: [[{ name: 'tell_bot', args: { ticket: 'M-7', round: 1, instruction: 'Stale' } }]],
    });
    await until('a card', async () => (await read(A, a.id)).turn?.state === 'waiting');
    await su.query(`update rounds set status = 'delivered' where ticket_id = $1`, [ticketId]);
    await su.query(
      `insert into rounds (workspace_id, project_id, ticket_id, round_no, status) values ($1, $2, $3, 2, 'fixing')`,
      [S.workspaceId, S.projectId, ticketId],
    );
    await su.query('update tickets set current_round = 2 where id = $1', [ticketId]);
    await approve(A, a.id);
    await ended(A, a.id, 3);
    expect(lastAsked()).toContain('Not done: bot_instruct.round_changed');
    expect(await supplements()).toEqual(['Check Safari too']);
  });

  it('别的空间的人在自己的主对话里查不到这张单', async () => {
    const main = (await listAiSessions(db, O)).items.find((x) => x.kind === 'main')!;
    await say(O, main.id, { calls: [[{ name: 'read_ticket', args: { ticket: 'M-7' } }]] });
    await ended(O, main.id, 1);
    expect(lastAsked()).toMatch(/toolResult: /);
    expect(lastAsked()).not.toContain('Login button');
  });
});
