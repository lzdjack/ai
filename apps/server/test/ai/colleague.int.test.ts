// AI 同事的会话接口和推送（docs/06 §16.2 D1、D7，§16.9）：别人的主对话读不到、同一条消息两端同时发只算一次、
// 重答出新版本并能换回去、从某一条分叉成新话题、停下并发送、断线后从收到的位置接着收。工作进程是正式代码，模型和
// 工具是假的。
import type {
  AiCommand,
  AiSessionDetail,
  AiSessionView,
  AiWsEvent,
} from '@cloudcraft/core-protocol';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { decideAiApproval } from '../../src/ai/approvals.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { users, workspaceMembers } from '../../src/db/schema/index.ts';
import { insertRow, NotFoundError } from '../../src/db/write.ts';
import { startAiStream, type AiConn } from '../../src/realtime/ai-stream.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import { startSysLoop } from '../../src/sys.ts';
import {
  aiCommand,
  createAiTopic,
  listAiSessions,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace } from '../fixtures.ts';
import { asked, scriptedModel, testTools, type Script } from './model.ts';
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
  const S = await seedSpace(db, 'colleague');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  const [u] = await db.orm
    .insert(users)
    .values({ email: 'b@colleague.test', displayName: 'b' })
    .returning();
  await withWorkspaceTx(db, A, (tx, ctx) =>
    insertRow(tx, ctx, workspaceMembers, { userId: u!.id }),
  );
  B = { userId: u!.id, workspaceId: S.workspaceId };
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools: testTools(workerDb, 'worker', { slowMs: 3000 }),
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
  ms = 10_000,
) {
  for (const end = Date.now() + ms; ; await wait(20)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}

let n = 0;
type Body<T> = T extends unknown ? Omit<T, 'client_msg_id'> : never;
const cmd = (who: Who, c: Body<AiCommand>, id = `c${++n}`) =>
  aiCommand(db, who, { ...c, client_msg_id: id } as AiCommand, waker);
const say = (who: Who, sessionId: string, script: Script) =>
  cmd(who, { type: 'send', session_id: sessionId, mode: 'auto', text: JSON.stringify(script) });
const read = (who: Who, id: string) => readAiSession(db, who, id, {});
const mainOf = async (who: Who) =>
  (await listAiSessions(db, who)).items.find((x) => x.kind === 'main')!;
const newTopic = (who: Who) => createAiTopic(db, who, {});
/** 这个会话答完 k 句（正常答完不写结束条目，停下、出错才写） */
const ended = (who: Who, id: string, k: number) =>
  until(`${k} answers`, async () => {
    const d = await read(who, id);
    const answers = d.items.filter((x) => x.kind === 'assistant' && !x.aborted).length;
    return !d.turn && !d.queued.length && answers >= k && d;
  });
/** 扣款会出确认卡：等卡出来答复 */
const approve = async (who: Who, id: string, decision: 'approved' | 'denied' = 'approved') => {
  const card = await until('a card', async () => {
    const { rows } = await su.query<{ view: AiSessionView }>(
      'select view from ai_session_views where session_id = $1',
      [id],
    );
    const v = rows[0]?.view;
    return v?.turn?.state === 'waiting' && v.approvals[0];
  });
  await withWorkspaceTx(db, who, (tx) =>
    decideAiApproval(tx, {
      approvalId: card.id,
      decision,
      userId: who.userId,
      via: 'pc',
    }),
  );
  waker.wake(
    (await su.query('select durable_session_id from ai_sessions where id = $1', [id])).rows[0]
      .durable_session_id,
  );
};
const users_ = (d: AiSessionDetail) => d.items.filter((x) => x.kind === 'user');

describe('AI 同事会话', () => {
  it('每人一个主对话，同空间的人读不到也发不进去', async () => {
    const [a1, a2] = await Promise.all([mainOf(A), mainOf(A)]);
    expect(a1.id).toBe(a2.id);
    const b = await mainOf(B);
    expect(b.id).not.toBe(a1.id);
    await expect(read(B, a1.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(say(B, a1.id, { calls: [] })).rejects.toBeInstanceOf(NotFoundError);
    const listed = await listAiSessions(db, B);
    expect(listed.items.map((x) => x.id)).not.toContain(a1.id);
  });

  it('同一条消息两端同时发，只登记一次、只问一次', async () => {
    const s = await newTopic(A);
    const text = JSON.stringify({ calls: [], say: 'once' });
    const before = asked.length;
    const r = await Promise.all(
      [1, 2].map(() => cmd(A, { type: 'send', session_id: s.id, mode: 'auto', text }, 'same')),
    );
    expect(r.map((x) => x.status).sort()).toEqual(['accepted', 'duplicate']);
    const d = await ended(A, s.id, 1);
    expect(users_(d)).toHaveLength(1);
    expect(asked.slice(before).filter((x) => x.text === text)).toHaveLength(1);
    const { rows } = await su.query(
      'select count(*)::int as n from ai_inbox where session_id = $1',
      [s.id],
    );
    expect(rows[0].n).toBe(1);
  });

  it('只读过的一轮能重答出新版本，并能换回旧版本；动过东西的不能重答', async () => {
    const s = await newTopic(A);
    await say(A, s.id, { calls: [['lookup']], say: 'first' });
    const one = await ended(A, s.id, 1);
    const q = users_(one)[0]!;
    expect(q.read_only).toBe(true);
    const oldAnswer = one.items.find((x) => x.kind === 'assistant')!;

    expect((await cmd(A, { type: 'regenerate', session_id: s.id, entry_id: q.id })).status).toBe(
      'accepted',
    );
    const two = await until('new version', async () => {
      const d = await read(A, s.id);
      const u = users_(d)[0];
      return !d.turn && u?.versions?.of === 2 && d.items.some((x) => x.kind === 'assistant') && d;
    });
    const nq = users_(two)[0]!;
    expect(nq.versions).toEqual({ at: 2, of: 2 });
    expect(two.items.find((x) => x.kind === 'assistant')!.id).not.toBe(oldAnswer.id);

    expect(
      (await cmd(A, { type: 'select_attempt', session_id: s.id, entry_id: nq.id, attempt: 1 }))
        .status,
    ).toBe('accepted');
    const back = await until('back to v1', async () => {
      const d = await read(A, s.id);
      return users_(d)[0]?.versions?.at === 1 && d;
    });
    expect(back.items.find((x) => x.kind === 'assistant')!.id).toBe(oldAnswer.id);

    // 在旧版本上接着问一句，再换到第二版：第二版没有这句
    await say(A, s.id, { calls: [], say: 'more' });
    await ended(A, s.id, 2);
    await cmd(A, { type: 'select_attempt', session_id: s.id, entry_id: q.id, attempt: 2 });
    const v2 = await until('v2 again', async () => {
      const d = await read(A, s.id);
      return users_(d)[0]?.versions?.at === 2 && d;
    });
    expect(users_(v2)).toHaveLength(1);

    const w = await newTopic(A);
    await say(A, w.id, { calls: [['charge']], say: 'paid' });
    await approve(A, w.id);
    const paid = await ended(A, w.id, 1);
    const pq = users_(paid)[0]!;
    expect(pq.read_only).toBe(false);
    expect(await cmd(A, { type: 'regenerate', session_id: w.id, entry_id: pq.id })).toMatchObject({
      status: 'rejected',
      reason: 'not_read_only',
    });
  });

  it('从某一条分叉出新话题：带着之前的内容，模型知道已经做过什么', async () => {
    const s = await newTopic(A);
    await say(A, s.id, { calls: [['charge']], say: 'paid' });
    await approve(A, s.id);
    const d = await ended(A, s.id, 1);
    const answer = d.items.find((x) => x.kind === 'assistant')!;
    const forkId = randomUUID();
    await cmd(A, { type: 'fork', session_id: s.id, entry_id: answer.id, new_session_id: forkId });
    const f = await until('forked topic', async () => {
      const list = await listAiSessions(db, A);
      return list.items.find((x) => x.id === forkId);
    });
    expect(f.parent_session_id).toBe(s.id);
    const fd = await read(A, forkId);
    expect(fd.items.map((x) => x.id)).toContain(answer.id);
    // 分叉前的那句话不在新话题里重答
    expect(users_(fd)[0]!.read_only).toBe(false);

    const before = asked.length;
    await say(A, forkId, { calls: [], say: 'in fork' });
    await ended(A, forkId, 2);
    const seen = asked.slice(before).at(-1)!.messages.join('\n');
    expect(seen).toContain('charge: done');
    // 原话题没有被改
    expect((await read(A, s.id)).items.map((x) => x.id)).toEqual(d.items.map((x) => x.id));
  });

  it('停下并发送：正在跑的一轮停掉，这句话开新的一轮', async () => {
    const s = await newTopic(A);
    await say(A, s.id, { calls: [['slow']], say: 'never' });
    const running = await until('running', async () => (await read(A, s.id)).turn);
    const r = await cmd(A, {
      type: 'stop_and_send',
      session_id: s.id,
      turn_id: running.id,
      text: JSON.stringify({ calls: [], say: 'after stop' }),
    });
    expect(r.status).toBe('accepted');
    const d = await ended(A, s.id, 1);
    expect(d.items.find((x) => x.kind === 'turn_end')!.end!.reason).toBe('stopped');
    expect(d.items.filter((x) => x.kind === 'assistant').at(-1)!.text).toBe('after stop');
    expect(d.items.filter((x) => x.kind === 'user')).toHaveLength(2);
  });

  it('话里的密码先遮住再存：库里和发给模型的都没有原文，插话、停下并发送也一样；单号和提交号不动', async () => {
    const s = await createAiTopic(db, A, { title: '登录密码是 Title-5t5 的单' });
    expect(s.title).toBe('登录密码是 ******** 的单');
    const kept = '单号 TK-20915，提交 479f6f31b3b4b6c3018d85727c86dce888f375ba';
    const users = (d: AiSessionDetail) => d.items.filter((x) => x.kind === 'user');

    await say(A, s.id, { calls: [['slow']], say: 'one', note: `登录密码是 Send-12345，${kept}` });
    await until('running', async () => (await read(A, s.id)).turn);
    await say(A, s.id, { calls: [['slow']], say: 'two', note: '测试账号 test01 / Steer-77x9' });
    const waiting = (await read(A, s.id)).queued;
    expect(waiting).toMatchObject([{ masked: true }]);
    expect(waiting[0]!.text).toContain('测试账号 test01 / ********');
    // 插话读到以后又在跑，这时停下并发送
    const turn = await until('steered', async () => {
      const d = await read(A, s.id);
      return users(d).length === 2 && !d.queued.length && d.turn;
    });
    await cmd(A, {
      type: 'stop_and_send',
      session_id: s.id,
      turn_id: turn.id,
      text: JSON.stringify({ calls: [], say: 'three', note: 'password=Stop-88y1' }),
    });
    await ended(A, s.id, 1);
    await say(A, s.id, { calls: [], say: 'four', note: kept });
    const d = await ended(A, s.id, 2);

    expect(users(d).map((x) => x.masked ?? false)).toEqual([true, true, true, false]);
    expect(users(d)[0]!.text).toContain(`登录密码是 ********，${kept}`);
    const seen = JSON.stringify(asked);
    expect(seen).toContain(`登录密码是 ********，${kept}`);
    const stored = (
      await su.query<{ row: string }>(
        `select t::text as row from ai_inbox t
         union all select t::text from ai_record_entries t
         union all select t::text from ai_session_views t
         union all select t::text from ai_sessions t`,
      )
    ).rows
      .map((x) => x.row)
      .join('\n');
    expect(stored).toContain('test01 / ********');
    for (const secret of ['Title-5t5', 'Send-12345', 'Steer-77x9', 'Stop-88y1'])
      expect([secret, stored.includes(secret), seen.includes(secret)]).toEqual([
        secret,
        false,
        false,
      ]);
  });
});

describe('推送', () => {
  it('看着的会话收到新条目和逐字输出；重连从收到的位置接着收', async () => {
    const apiDb = createDb(t.appUrl);
    const apiNotes = notifications(apiDb);
    const conns = new Set<AiConn & { got: AiWsEvent[] }>();
    const stream = await startAiStream(apiDb, apiNotes, () => conns);
    const connect = () => {
      const got: AiWsEvent[] = [];
      const c = {
        ...A,
        got,
        socket: { send: (x: string) => got.push(JSON.parse(x) as AiWsEvent) },
      };
      conns.add(c);
      return c;
    };
    try {
      const s = await newTopic(A);
      const c1 = connect();
      await stream.watch(c1, { op: 'ai.watch', sessions: [{ session_id: s.id, last_seq: 0 }] });
      const long = 'x'.repeat(4000);
      await say(A, s.id, { calls: [], say: long });
      // 客户端把各次的条目拼起来，回合现状以最后一次为准
      const done = await until('answer pushed', async () => {
        const evs = c1.got.filter((e) => e.op === 'ai.ev');
        const latest = evs.at(-1);
        return (
          latest?.op === 'ai.ev' &&
          !latest.data.turn &&
          evs.some((e) => e.op === 'ai.ev' && e.data.items.some((x) => x.kind === 'assistant')) &&
          latest
        );
      });
      const evs = c1.got.flatMap((e) => (e.op === 'ai.ev' ? e.data.items : []));
      expect(evs.find((x) => x.kind === 'assistant')!.text).toBe(long);
      // 逐字输出按偏移接得上
      let text = '';
      for (const e of c1.got) {
        if (e.op === 'ai.snapshot') text = e.data.text;
        if (e.op === 'ai.delta') {
          expect(e.data.offset).toBe(text.length);
          text += e.data.text;
        }
      }
      expect(long.startsWith(text)).toBe(true);
      expect(c1.got.some((e) => e.op === 'ai.delta' || e.op === 'ai.snapshot')).toBe(true);

      // 断线：期间又答了一轮；重连带上收到的号，只补之后的
      conns.delete(c1);
      const last = done.op === 'ai.ev' ? done.data.head_seq : 0;
      await say(A, s.id, { calls: [], say: 'second' });
      await ended(A, s.id, 2);
      const c2 = connect();
      await stream.watch(c2, { op: 'ai.watch', sessions: [{ session_id: s.id, last_seq: last }] });
      const caught = await until('caught up', async () => c2.got.find((e) => e.op === 'ai.ev'));
      if (caught.op !== 'ai.ev') throw new Error('unreachable');
      expect(caught.data.items.find((x) => x.kind === 'assistant')!.text).toBe('second');
      expect(caught.data.items.some((x) => x.text === long)).toBe(false);

      // 那句话先推过来，动过东西是后来的事：它跟着再推一次，不再写着能重答
      const w = await newTopic(A);
      const c3 = connect();
      await stream.watch(c3, { op: 'ai.watch', sessions: [{ session_id: w.id, last_seq: 0 }] });
      const asked = () =>
        c3.got.flatMap((e) =>
          e.op === 'ai.ev' ? e.data.items.filter((x) => x.kind === 'user') : [],
        );
      await say(A, w.id, { calls: [['charge']], say: 'paid' });
      await until('question pushed', async () => asked().length > 0);
      expect(asked().at(-1)!.read_only).toBe(true);
      await approve(A, w.id);
      const q = users_(await ended(A, w.id, 1))[0]!;
      await until('question pushed again', async () => asked().at(-1)!.read_only === false);
      expect(asked().at(-1)).toMatchObject({ id: q.id, text: q.text, seq: q.seq, versions: null });

      // 别人的会话订不上
      const cb = { ...B, socket: { send: () => {} } } as AiConn;
      await stream.watch(cb, { op: 'ai.watch', sessions: [{ session_id: s.id, last_seq: 0 }] });
      expect(cb.ai!.sessions.size).toBe(0);
    } finally {
      await apiNotes.close();
      await apiDb.close();
    }
  });

  it('AI 正在回答时断线：连上以后先补上说到哪儿，接着往下收，最后是完整的回答', async () => {
    const apiDb = createDb(t.appUrl);
    const apiNotes = notifications(apiDb);
    const conns = new Set<AiConn & { got: AiWsEvent[] }>();
    const stream = await startAiStream(apiDb, apiNotes, () => conns);
    const watch = async (sessionId: string, seq: number) => {
      const got: AiWsEvent[] = [];
      const c = {
        ...A,
        got,
        socket: { send: (x: string) => got.push(JSON.parse(x) as AiWsEvent) },
      };
      conns.add(c);
      await stream.watch(c, {
        op: 'ai.watch',
        sessions: [{ session_id: sessionId, last_seq: seq }],
      });
      return c;
    };
    const live = (got: AiWsEvent[]) =>
      got.some((e) => e.op === 'ai.delta' || e.op === 'ai.snapshot');
    try {
      const s = await newTopic(A);
      const c1 = await watch(s.id, 0);
      const long = Array.from({ length: 3000 }, (_, i) => `第${i}句。`).join('');
      await say(A, s.id, { calls: [], say: long });
      await until('some words', async () => live(c1.got));
      conns.delete(c1);
      const seen = c1.got.flatMap((e) => (e.op === 'ai.ev' ? [e.data.head_seq] : [])).at(-1) ?? 0;
      expect((await readAiSession(db, A, s.id, {})).turn).not.toBeNull();
      const c2 = await watch(s.id, seen);
      const answer = await until('the whole answer', async () =>
        c2.got
          .flatMap((e) => (e.op === 'ai.ev' ? e.data.items : []))
          .find((x) => x.kind === 'assistant'),
      );
      expect(answer.text).toBe(long);
      // 先给说到哪儿，后面的字接得上，不缺也不重
      const words = c2.got.filter((e) => e.op === 'ai.delta' || e.op === 'ai.snapshot');
      expect(words[0]?.op).toBe('ai.snapshot');
      let text = '';
      for (const e of words) {
        if (e.op === 'ai.snapshot') text = e.data.text;
        if (e.op === 'ai.delta') {
          expect(e.data.offset).toBe(text.length);
          text += e.data.text;
        }
      }
      expect(long.startsWith(text)).toBe(true);
    } finally {
      await apiNotes.close();
      await apiDb.close();
    }
  });

  it('回合开始和结束、出卡、卡被处理：没在看这个会话的另一端也收到，照着重读列表就是新的', async () => {
    const apiDb = createDb(t.appUrl);
    const apiNotes = notifications(apiDb);
    const got: { kind: string; ref: string | null }[] = [];
    const c: AiConn = {
      ...A,
      socket: {
        send: (x: string) => {
          const e = JSON.parse(x) as AiWsEvent;
          if (e.op === 'ai.user') got.push({ kind: e.data.kind, ref: e.data.ref_id });
        },
      },
    };
    const stream = await startAiStream(apiDb, apiNotes, () => [c]);
    const sys = startSysLoop(apiDb, {
      stepIntervalMs: 50,
      reapIntervalMs: 60_000,
      streamIntervalMs: 20,
    });
    try {
      // 先开始听，再建话题：听之前就编好号的不会推来
      await stream.watch(c, { op: 'ai.watch', sessions: [] });
      const s = await newTopic(A);
      const kinds = () =>
        got
          .filter((x) => x.ref === s.id && x.kind !== 'session_created')
          .map((x) => x.kind)
          .sort();
      /** 等到推来这些（不多不少），马上读一次列表 */
      const pushed = async (...want: string[]) => {
        await until(want.join(), async () => kinds().length >= want.length);
        expect(kinds()).toEqual(want.sort());
        got.length = 0;
        const { turn_state, pending_cards } = (await listAiSessions(db, A)).items.find(
          (x) => x.id === s.id,
        )!;
        return { turn_state, pending_cards };
      };
      // 刚打开的页面：连上以前那一小段的事件补上；不说补多久就从现在起
      const lateGot: string[] = [];
      const late = (recent_ms?: number) => {
        lateGot.length = 0;
        const conn: AiConn = {
          userId: A.userId,
          workspaceId: A.workspaceId,
          socket: {
            send: (x) => {
              const e = JSON.parse(x) as AiWsEvent;
              if (e.op === 'ai.user' && e.data.ref_id === s.id) lateGot.push(e.data.kind);
            },
          },
        };
        return stream
          .watch(conn, { op: 'ai.watch', sessions: [], ...(recent_ms ? { recent_ms } : {}) })
          .then(() => conn.ai!.pumping);
      };
      await until('created numbered', async () => got.some((x) => x.ref === s.id));
      await late(30_000);
      expect(lateGot).toContain('session_created');
      await late();
      expect(lateGot).toEqual([]);

      const answering = { turn_state: 'running', pending_cards: 0 };
      const waiting = { turn_state: 'waiting', pending_cards: 1 };
      const done = { turn_state: 'idle', pending_cards: 0 };

      await say(A, s.id, { calls: [['slow']] });
      expect(await pushed('turn_started')).toEqual(answering);
      expect(await pushed('turn_ended')).toEqual(done);

      // 批准、不批准：卡在答复的那个事务里就没了，后面接着跑的慢工具保证读列表时回合还没完
      for (const decision of ['approved', 'denied'] as const) {
        await say(A, s.id, { calls: [['charge'], ['slow']], note: decision });
        expect(await pushed('turn_started', 'card_count')).toEqual(waiting);
        await approve(A, s.id, decision);
        expect(await pushed('card_count')).toEqual(answering);
        expect(await pushed('turn_ended')).toEqual(done);
      }

      // 等确认时来了新消息：卡作废
      await say(A, s.id, { calls: [['charge']], note: 'void' });
      expect(await pushed('turn_started', 'card_count')).toEqual(waiting);
      await say(A, s.id, { calls: [['slow']] });
      expect(await pushed('card_count')).toEqual(answering);
      expect(await pushed('turn_ended')).toEqual(done);

      // 同空间的别人不知道
      const { rows } = await su.query(
        'select count(*)::int as n from user_changes where ref_id = $1 and user_id <> $2',
        [s.id, A.userId],
      );
      expect(rows[0].n).toBe(0);
    } finally {
      await sys.stop();
      await apiNotes.close();
      await apiDb.close();
    }
  }, 40_000);
});
