// 官方验收测试，对着 PostgreSQL 存储跑；用的是受行级隔离约束的普通账号。
import { registerStorageConformance } from '@earendil-works/pi-durable/testing';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, app, newSession, reset } from './db.ts';
import { LeaseLost, PgStorage } from './pg-storage.ts';

const root = admin();
const pool = app();
beforeAll(() => reset(root));
afterAll(async () => {
  await pool.end();
  await root.end();
});

registerStorageConformance({ describe, expect, it } as never, 'PgStorage', async (use) => {
  const s = await newSession(root);
  const storage = await PgStorage.open({ pool, ...s, leaseToken: 0 });
  try {
    await use(storage);
  } finally {
    await storage.close(ctx);
  }
});

const conversation = (id: number) => [[{ type: 'conversation', value: { id } }]] as never;

describe('租约和隔离', () => {
  it('换手之后，旧进程的提交失败且不留痕迹', async () => {
    const s = await newSession(root);
    const old = await PgStorage.open({ pool, ...s, leaseToken: 0 });
    await old.commit(conversation(await old.mintId()), () => {}, ctx);
    await root.query('update pd.sessions set lease_token = 1 where session_id = $1', [s.sessionId]);
    await expect(
      old.commit(conversation(await old.mintId()), () => {}, ctx),
    ).rejects.toBeInstanceOf(LeaseLost);
    const { rows } = await root.query(
      'select count(*)::int n from pd.conversations where session_id = $1',
      [s.sessionId],
    );
    expect(rows[0].n).toBe(1);
  });
  it('换一个空间的身份读不到', async () => {
    const s = await newSession(root);
    const mine = await PgStorage.open({ pool, ...s, leaseToken: 0 });
    const id = await mine.mintId();
    await mine.commit(conversation(id), () => {}, ctx);
    const other = await newSession(root);
    await expect(
      PgStorage.open({
        pool,
        sessionId: s.sessionId,
        workspaceId: other.workspaceId,
        leaseToken: 0,
      }),
    ).rejects.toBeInstanceOf(LeaseLost);
  });
});
