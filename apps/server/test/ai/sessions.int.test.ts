// AI 会话的持久底座（docs/06 §16.3～§16.6）：官方存储验收、换手之后旧进程写不进、收件箱不丢、别人读不到、
// 确认卡和出口对得上。进程被杀、被冻住的场景在 chaos.int.test.ts。
import { PgStorage } from '@cloudcraft/durable-session';
import { registerStorageConformance } from '@cloudcraft/durable-session/testing';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postAiInbox, queuedInbox, settleInbox } from '../../src/ai/inbox.ts';
import { argsDigest, throughOutlet, type OutletCall } from '../../src/ai/outlet.ts';
import {
  AiLeaseLostError,
  claimAiSession,
  releaseAiSession,
  renewAiSession,
  sessionTransaction,
  withAiSessionTx,
} from '../../src/ai/sessions.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import {
  aiApprovals,
  aiDurableSessions,
  aiInbox,
  aiOutletClaims,
  aiRecordConversations,
  aiSessions,
  users,
  workspaceMembers,
} from '../../src/db/schema/index.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, type Space } from '../fixtures.ts';
import { claimOnly, newAiSession } from './seed.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let B: Space;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'a');
  B = await seedSpace(db, 'b');
});
afterAll(async () => {
  await db.pool.end();
  await su.end();
  await t.drop();
});

const open = (lease: Awaited<ReturnType<typeof claimOnly>>) =>
  PgStorage.open(lease, sessionTransaction(db, lease));
const conversation = (id: number) =>
  [[{ type: 'conversation', value: { id } }]] as unknown as Parameters<PgStorage['commit']>[0];

registerStorageConformance(
  { describe, expect, it } as unknown as Parameters<typeof registerStorageConformance>[0],
  'PgStorage',
  async (use) => {
    const storage = await open(await claimOnly(su, db, await newAiSession(db, A)));
    try {
      await use(storage);
    } finally {
      await storage.close();
    }
  },
);

describe('租约', () => {
  it('换手之后旧进程写不进、续不了租、还不掉会话，也不留痕迹', async () => {
    const s = await newAiSession(db, A);
    const old = await claimOnly(su, db, s);
    const storage = await open(old);
    await storage.commit(conversation(await storage.mintId()), () => {});
    const next = await claimOnly(su, db, s);
    expect(next.token).toBe(old.token + 1);

    await expect(
      storage.commit(conversation(await storage.mintId()), () => {}),
    ).rejects.toBeInstanceOf(AiLeaseLostError);
    await expect(storage.conversation(2 as never)).rejects.toBeInstanceOf(AiLeaseLostError);
    await expect(releaseAiSession(db, old, null)).rejects.toBeInstanceOf(AiLeaseLostError);
    expect(await renewAiSession(db, old, 1000)).toBe(false);
    expect(await renewAiSession(db, next, 60_000)).toBe(true);
    const rows = await withAiSessionTx(db, next, (tx) =>
      tx
        .select({ id: aiRecordConversations.id })
        .from(aiRecordConversations)
        .where(eq(aiRecordConversations.durableSessionId, s.durableSessionId)),
    );
    expect(rows).toHaveLength(1);
  });

  it('旧版本的工作进程不认领只给新版本的会话', async () => {
    const s = await newAiSession(db, A);
    await su.query(
      'update ai_durable_sessions set wake_at = now(), min_worker_version = 2 where id = $1',
      [s.durableSessionId],
    );
    const o = { owner: 'w', leaseMs: 60_000, stopAnswerMs: 60_000, queue: 'talk' as const };
    expect(await claimAiSession(db, { ...o, workerVersion: 1 })).toBeUndefined();
    expect((await claimAiSession(db, { ...o, workerVersion: 2 }))?.durableSessionId).toBe(
      s.durableSessionId,
    );
  });
});

describe('收件箱', () => {
  it('同一条重发只算一次；还会话时刚到的消息会马上叫醒它', async () => {
    const s = await newAiSession(db, A);
    const post = (clientMsgId: string) =>
      withWorkspaceTx(db, A, (tx) =>
        postAiInbox(tx, { sessionId: s.sessionId, clientMsgId, kind: 'message' }),
      );
    const first = await post('m1');
    expect((await post('m1')).id).toBe(first.id);
    await post('m2');

    const lease = await claimOnly(su, db, s);
    const inbox = await withAiSessionTx(db, lease, (tx) => queuedInbox(tx, s.durableSessionId));
    expect(inbox.map((m) => m.id)[0]).toBe(first.id);
    expect(inbox).toHaveLength(2);
    await withAiSessionTx(db, lease, (tx) => settleInbox(tx, inbox[0]!.id));
    await releaseAiSession(db, lease, null); // 第二条还没处理
    const again = await claimAiSession(db, worker);
    expect(again?.durableSessionId).toBe(s.durableSessionId);

    await withAiSessionTx(db, again!, (tx) => settleInbox(tx, inbox[1]!.id));
    await releaseAiSession(db, again!, null);
    expect(await claimAiSession(db, worker)).toBeUndefined();
  });
});

describe('隔离', () => {
  it('同空间的别人、别的空间都看不到也写不进我的会话', async () => {
    const s = await newAiSession(db, A);
    const lease = await claimOnly(su, db, s);
    const storage = await open(lease);
    await storage.commit(conversation(await storage.mintId()), () => {});

    await withWorkspaceTx(db, A, (tx) =>
      postAiInbox(tx, { sessionId: s.sessionId, clientMsgId: 'm', kind: 'message' }),
    );
    await throughOutlet(db, outletCall(s.sessionId, lease), ok);

    const [peer] = await db.orm
      .insert(users)
      .values({ email: 'peer@test.local', displayName: 'peer' })
      .returning();
    await withWorkspaceTx(db, A, (tx) =>
      tx.insert(workspaceMembers).values({ workspaceId: A.workspaceId, userId: peer!.id }),
    );
    for (const who of [{ userId: peer!.id, workspaceId: A.workspaceId }, B]) {
      await withWorkspaceTx(db, who, async (tx) => {
        for (const table of [
          aiDurableSessions,
          aiSessions,
          aiRecordConversations,
          aiInbox,
          aiOutletClaims,
        ])
          expect(await tx.select({ id: table.id }).from(table)).toEqual([]);
        await expect(
          postAiInbox(tx, { sessionId: s.sessionId, clientMsgId: 'x', kind: 'message' }),
        ).rejects.toMatchObject({ code: 'common.not_found' });
      });
      await expect(
        withWorkspaceTx(db, who, (tx) =>
          tx.insert(aiRecordConversations).values({
            workspaceId: who.workspaceId,
            durableSessionId: s.durableSessionId,
            id: 99,
            record: {},
          }),
        ),
      ).rejects.toMatchObject({ cause: { code: '42501' } });
    }
    // 带着自己空间的身份，也不能拿别的空间的会话过出口
    const call = outletCall(s.sessionId, { ...lease, workspaceId: B.workspaceId });
    await expect(throughOutlet(db, call, ok)).rejects.toMatchObject({ answer: 'lease_lost' });
  });
});

const worker = {
  owner: 'w',
  workerVersion: 0,
  leaseMs: 60_000,
  stopAnswerMs: 60_000,
  queue: 'talk' as const,
};
const ok = async () => ({ value: 'ok' });
const outletCall = (
  sessionId: string,
  lease: OutletCall['lease'],
  o: Partial<OutletCall> = {},
): OutletCall => ({
  lease,
  callKey: '10',
  sessionId,
  tool: { name: 'charge', version: '1', effect: 'irreversible' },
  args: { amount: 1 },
  ...o,
});

describe('出口', () => {
  it('不可逆的只放行一次；可重来的换手后再放行，幂等键不变，参数变了就拒绝', async () => {
    const s = await newAiSession(db, A);
    let lease = await claimOnly(su, db, s);
    const charge = () => throughOutlet(db, outletCall(s.sessionId, lease), ok);
    expect(await charge()).toBe('ok');
    await expect(charge()).rejects.toMatchObject({ answer: 'already_claimed' });

    const keys: string[] = [];
    const write = (args: unknown) =>
      throughOutlet(
        db,
        outletCall(s.sessionId, lease, {
          callKey: '11',
          tool: { name: 'comment', version: '1', effect: 'idempotent' },
          args,
        }),
        async (key) => ({ value: keys.push(key) }),
      );
    await write({ a: 1, b: 2 });
    lease = await claimOnly(su, db, s);
    await write({ b: 2, a: 1 });
    expect(new Set(keys).size).toBe(1);
    await expect(write({ a: 2, b: 2 })).rejects.toMatchObject({ answer: 'call_changed' });
    await expect(charge()).rejects.toMatchObject({ answer: 'already_claimed' });
  });

  it('要确认的调用：没批、参数和卡上不一样都不放行；运行账号改不了认领记录', async () => {
    const s = await newAiSession(db, A);
    const lease = await claimOnly(su, db, s);
    const [card] = await withAiSessionTx(db, lease, (tx) =>
      tx
        .insert(aiApprovals)
        .values({
          workspaceId: A.workspaceId,
          durableSessionId: s.durableSessionId,
          callKey: '10',
          sessionId: s.sessionId,
          toolName: 'charge',
          tier: 'irreversible',
          actionDigest: argsDigest({ amount: 1 }),
          systemDescription: '扣款 1 元',
          riskLevel: 'high',
          policyVersion: '1',
          origin: 'background',
          expiresAt: new Date(Date.now() + 60_000),
        })
        .returning(),
    );
    const go = (args: unknown) =>
      throughOutlet(db, outletCall(s.sessionId, lease, { args, approvalId: card!.id }), ok);
    const refused = { answer: 'approval_invalid' };
    await expect(go({ amount: 1 })).rejects.toMatchObject(refused);
    await withAiSessionTx(db, lease, (tx) =>
      tx
        .update(aiApprovals)
        .set({ status: 'approved', decidedBy: A.userId, decidedVia: 'pc', decidedAt: sql`now()` })
        .where(eq(aiApprovals.id, card!.id)),
    );
    await expect(go({ amount: 100 })).rejects.toMatchObject(refused);
    expect(await go({ amount: 1 })).toBe('ok');

    await expect(
      withAiSessionTx(db, lease, (tx) => tx.delete(aiOutletClaims)),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });
});
