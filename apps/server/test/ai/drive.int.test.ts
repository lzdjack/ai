// AI 会话跑起来以后（docs/06 §16.4～§16.7、§16.10）：停止、插话、确认卡、熔断、发版排空、断数据库、工作进程冻住时
// 换人接手，各走一段完整的流程。工作进程是正式代码，模型和工具是假的。
import {
  AI_TURN_END_ENTRY,
  type AiInboxKind,
  type AiSessionView,
  type AiTurnEnd,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { decideAiApproval } from '../../src/ai/approvals.ts';
import { postAiInbox } from '../../src/ai/inbox.ts';
import { AI_WORKER_DEFAULTS, type AiWorkerSettings } from '../../src/ai/settings.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { aiTasks, constraints, memoryItems } from '../../src/db/schema/index.ts';
import { notifications } from '../../src/realtime/notifications.ts';
import { readAiSession } from '../../src/service/ai-colleague-service.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, type Space } from '../fixtures.ts';
import { asked, scriptedModel, testTools, type Script, peeks } from './model.ts';
import { newAiSession, outsideWorld, type AiSession } from './seed.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let S: Space;
let waker: AiWaker;
const crew: { worker: AiWorker; db: Db }[] = [];
const errors: unknown[] = [];

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  await outsideWorld(su);
  S = await seedSpace(db, 'a');
});
afterEach(async () => {
  await Promise.all(crew.splice(0).map((x) => dismiss(x)));
  expect(errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  await db.pool.end();
  await su.end();
  await t.drop();
});

async function hire(
  o: Partial<AiWorkerSettings> & { name?: string; slowMs?: number; hold?: Promise<unknown> } = {},
) {
  const { name = 'worker', slowMs, hold, ...settings } = o;
  const own = createDb(`${t.appUrl}?application_name=${name}`, { max: 20 });
  const n = notifications(own);
  const worker = await startAiWorker({
    db: own,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200, ...settings },
    name,
    notifications: n,
    tools: testTools(own, name, { slowMs, hold }),
    reviewer: null,
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
  const x = { worker, db: { ...own, close: () => n.close().then(() => own.close()) } };
  crew.push(x);
  return x;
}
async function dismiss(x: { worker: AiWorker; db: Db }, grace?: number) {
  if (crew.includes(x)) crew.splice(crew.indexOf(x), 1);
  await x.worker.stop(grace ?? 1000);
  await x.db.close();
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(
  what: string,
  get: () => Promise<T | undefined | false | null>,
  ms = 10_000,
): Promise<T> {
  for (const end = Date.now() + ms; ; await wait(20)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}
const rows = async <T>(q: string, ...params: unknown[]) => (await su.query(q, params)).rows as T[];

let count = 0;
async function post(
  s: AiSession,
  kind: AiInboxKind,
  payload: Record<string, unknown> = {},
  expectedTurnId?: number,
) {
  const clientMsgId = `m${++count}`;
  const row = await withWorkspaceTx(db, S, (tx) =>
    postAiInbox(tx, { sessionId: s.sessionId, clientMsgId, kind, payload, expectedTurnId }),
  );
  waker.wake(s.durableSessionId);
  return { ...row, clientMsgId };
}
async function ask(script: Script) {
  const s = await newAiSession(db, S);
  await post(s, 'message', { text: JSON.stringify(script) });
  return s;
}
const viewOf = async (s: AiSession) =>
  (
    await rows<{ view: AiSessionView }>(
      'select view from ai_session_views where session_id = $1',
      s.sessionId,
    )
  )[0]?.view;
const inboxOf = async (id: string) =>
  (
    await rows<{ status: string; reject_reason: string | null }>(
      'select status, reject_reason from ai_inbox where id = $1',
      id,
    )
  )[0];
/** 没有回合在跑，会话已经还回去，收件箱空了 */
const idle = (s: AiSession) =>
  until('idle', async () => {
    const [x] = await rows(
      `select 1 from ai_durable_sessions d where d.id = $1 and d.lease_owner is null and d.wake_at is null
         and not exists (select 1 from ai_inbox i where i.session_id = $2 and i.status = 'queued')`,
      s.durableSessionId,
      s.sessionId,
    );
    return x ? await viewOf(s) : undefined;
  });
const cardOf = (s: AiSession) =>
  until('a card', async () => {
    const v = await viewOf(s);
    return v?.turn?.state === 'waiting' && v.approvals[0];
  });
const effects = async (s: AiSession) =>
  (
    await rows<{ tool: string }>(
      'select tool from test_effects where session_id = $1 order by id',
      s.sessionId,
    )
  ).map((x) => x.tool);
const ends = async (s: AiSession) =>
  (
    await rows<{ data: AiTurnEnd }>(
      `select record -> 'data' as data from ai_record_entries
       where durable_session_id = $1 and record ->> 'kind' = $2 order by id`,
      s.durableSessionId,
      AI_TURN_END_ENTRY,
    )
  ).map((x) => ({
    reason: x.data.reason,
    calls: x.data.calls.map((c) => `${c.tool} ${c.outcome}`),
  }));
/** 某个工具已经开始执行 */
const claimed = (s: AiSession, tool: string) =>
  until(tool, async () => {
    const q = 'select 1 from ai_outlet_claims where session_id = $1 and tool_name = $2';
    return (await rows(q, s.sessionId, tool))[0];
  });
/** 模型为这个会话收到的最后一次请求 */
const lastAsked = (script: Script) =>
  asked.findLast((x) => x.text === JSON.stringify(script))!.messages;
const decide = (id: string, decision: 'approved' | 'denied') =>
  withWorkspaceTx(db, S, (tx) =>
    decideAiApproval(tx, { approvalId: id, decision, userId: S.userId, via: 'pc' }),
  ).then((r) => {
    if (r.ok) waker.wake(r.durableSessionId);
    return r;
  });

describe('停止', () => {
  // 「1 秒内停」（docs/06 §16.5）不按钟表测：停止要依次提交六七次，机器忙时每次提交都慢，测出来的是机器有多忙。
  // 这里把轮询拉到 1 分钟、让手上的活远比等待时限（10 秒）长：只有通知叫醒了进程、当场中断了生成或工具，才停得下来。
  it('正在说话时停：马上不再出字，留下说明，之后能接着聊', async () => {
    await hire({ pollMs: 60_000 });
    // 整段说完要 30 秒；没被打断、自己说完的回合不会以 stopped 结束
    const s = await ask({ calls: [], say: '很长的回答 '.repeat(40_000) });
    const said = async () =>
      (
        await rows<{ n: number }>(
          `select coalesce(sum(length(r.content::text)), 0)::int n
           from ai_record_document_revisions r where r.durable_session_id = $1`,
          s.durableSessionId,
        )
      )[0]?.n ?? 0;
    await until('some text', async () => (await said()) > 500);
    await post(s, 'stop');
    await until('the turn to end', async () => (await viewOf(s))?.turn === null);
    expect(await ends(s)).toEqual([{ reason: 'stopped', calls: [] }]);
    expect((await idle(s)).last_end?.reason).toBe('stopped');

    const again: Script = { calls: [['lookup']], say: '接着聊' };
    await post(s, 'message', { text: JSON.stringify(again) });
    expect((await idle(s)).last_end).toBeNull();
    expect(lastAsked(again).join('\n')).toContain('The user stopped this turn.');
  });

  it('工具跑到一半时停：马上返回，没开始的不再开始；做完的、说不准的、没做的分开列', async () => {
    await hire({ slowMs: 20_000, pollMs: 60_000 });
    const s = await ask({ calls: [['lookup'], ['slow', 'charge']] });
    await claimed(s, 'slow');
    await post(s, 'stop');
    await until('the turn to end', async () => (await viewOf(s))?.turn === null);
    expect(await ends(s)).toEqual([
      { reason: 'stopped', calls: ['slow in_doubt', 'charge not_run'] },
    ]);
    expect(await effects(s)).toEqual(['lookup']);
  });

  it('只查看的一起查；同一步里有要改东西的，就一件一件照顺序做', async () => {
    let letGo!: () => void;
    await hire({ hold: new Promise<void>((r) => (letGo = r)) });
    Object.assign(peeks, { now: 0, most: 0 });
    const reads = await ask({ calls: [['peek', 'peek', 'peek']] });
    await until('three at once', async () => peeks.now === 3);
    const mixed = await ask({ calls: [['peek', 'charge', 'peek']] });
    await until('the mixed one to start', async () => peeks.now === 4);
    // 该一起跑的话，这时早跑起来了
    await wait(300);
    expect(peeks.now).toBe(4);
    expect(await effects(mixed)).toEqual([]);
    expect(await rows('select 1 from ai_approvals where session_id = $1', mixed.sessionId)).toEqual(
      [],
    );
    letGo();
    await idle(reads);
    expect(await effects(reads)).toEqual(['peek', 'peek', 'peek']);
    await decide((await cardOf(mixed)).id, 'approved');
    await until('the mixed one', async () => (await effects(mixed)).length === 3);
    expect(await effects(mixed)).toEqual(['peek', 'charge', 'peek']);
    await idle(mixed);
  });

  it('持有会话的进程没反应：别人 1 秒多就接手并停下，不等租约过期', async () => {
    const s = await ask({ calls: [['slow']] });
    // 一个认领了就不再动的进程
    await su.query(
      `update ai_durable_sessions set lease_owner = 'frozen', lease_token = lease_token + 1,
         lease_expires_at = now() + interval '10 minutes' where id = $1`,
      [s.durableSessionId],
    );
    await hire({ pollMs: 100 });
    await wait(500);
    expect(await viewOf(s)).toBeUndefined();
    const at = Date.now();
    const stop = await post(s, 'stop');
    await until(
      'the stop to be handled',
      async () => (await inboxOf(stop.id))?.status === 'consumed',
    );
    expect(Date.now() - at).toBeLessThan(2500);
    await idle(s);
    expect(await effects(s)).toEqual([]);
  });
});

describe('确认卡', () => {
  it('停在卡上不占进程；服务重启后批准，只执行一次，晚到的答复得到已有结论', async () => {
    const first = await hire({ name: 'first' });
    const script: Script = { calls: [['charge']] };
    const s = await ask(script);
    const card = await cardOf(s);
    expect(card).toMatchObject({ description: 'charge 0', risk_level: 'high' });
    await until(
      'the lease to be given back',
      async () =>
        (
          await rows(
            'select 1 from ai_durable_sessions where id = $1 and lease_owner is null',
            s.durableSessionId,
          )
        )[0],
    );
    await dismiss(first);
    await hire({ name: 'second' });
    expect(await effects(s)).toEqual([]);

    const answers = await Promise.all([decide(card.id, 'approved'), decide(card.id, 'approved')]);
    expect(answers.filter((x) => x.ok)).toHaveLength(1);
    expect(await decide(card.id, 'denied')).toEqual({
      ok: false,
      reason: 'approved',
      decidedBy: S.userId,
      voidReason: null,
    });
    expect(await idle(s)).toMatchObject({ turn: null, last_end: null, approvals: [] });
    expect(await effects(s)).toEqual(['charge']);
    expect(lastAsked(script).join('\n')).toContain('toolResult: charge 0 done');
  });

  it('不同意、过期：都不执行，并告诉模型原因', async () => {
    await hire({ approvalMs: { foreground: 1500, background: 1500 } });
    const script: Script = { calls: [['charge'], ['charge']] };
    const s = await ask(script);
    const { id } = await cardOf(s);
    await decide(id, 'denied');
    const second = await until('the second card', async () =>
      (await viewOf(s))?.approvals.find((x) => x.id !== id),
    );
    await idle(s);
    expect(await decide(second.id, 'approved')).toMatchObject({ ok: false, reason: 'expired' });
    // 两张卡各出一次、各处理一次（不同意、过期），主人的各个端都要知道
    expect(
      await rows(
        "select 1 from user_changes where ref_id = $1 and kind = 'card_count'",
        s.sessionId,
      ),
    ).toHaveLength(4);
    expect(await effects(s)).toEqual([]);
    const read = lastAsked(script).join('\n');
    expect(read).toContain('the user declined this action');
    expect(read).toContain('nobody confirmed this action in time');
  });

  it('等确认时发来新消息：卡当场作废，模型读到新消息接着做', async () => {
    await hire();
    const script: Script = { calls: [['charge']] };
    const s = await ask(script);
    const card = await cardOf(s);
    expect(await post(s, 'message', { text: '先别扣' })).toMatchObject({ kind: 'steer' });
    expect(await decide(card.id, 'approved')).toMatchObject({ ok: false, reason: 'voided' });
    expect((await idle(s)).last_end).toBeNull();
    expect(await effects(s)).toEqual([]);
    expect(lastAsked(script).slice(-2)).toEqual([
      expect.stringContaining('Not executed: the user sent a new message first.'),
      'user: 先别扣',
    ]);
  });
});

describe('插话、排队和撤回', () => {
  it('插话让同一批里还没开始的工具不再执行；回合号对不上的插话被退回', async () => {
    await hire();
    const script: Script = { calls: [['slow', 'charge']] };
    const s = await ask(script);
    await claimed(s, 'slow');
    const turn = (await until('the turn', async () => (await viewOf(s))?.turn)).id;
    const stray = await post(s, 'steer', { text: '给别的回合的' }, turn + 1000);
    await post(s, 'steer', { text: '换个做法' }, turn);
    await idle(s);
    expect(await effects(s)).toEqual(['slow']);
    expect(await inboxOf(stray.id)).toEqual({ status: 'rejected', reject_reason: 'turn_changed' });
    const read = lastAsked(script);
    expect(read.at(-1)).toBe('user: 换个做法');
    expect(read.join('\n')).not.toContain('给别的回合的');
  });

  it('排队的消息等这一轮答完再处理；读到之前能撤回，读过的撤不回', async () => {
    await hire();
    const s = await ask({ calls: [['slow']] });
    await until('the turn', async () => (await viewOf(s))?.turn);
    const gone = await post(s, 'message', { text: '撤掉的' });
    const next: Script = { calls: [], say: '第二轮' };
    const kept = await post(s, 'message', { text: JSON.stringify(next) });
    const queue = await until('the queue', async () => {
      const v = await viewOf(s);
      return v?.queued.length === 2 && v.queued.map((x) => x.inbox_id);
    });
    expect(queue).toEqual([gone.id, kept.id]);
    await post(s, 'withdraw', { client_msg_id: gone.clientMsgId });
    await idle(s);
    expect((await inboxOf(gone.id))?.status).toBe('withdrawn');
    expect(lastAsked(next).join('\n')).not.toContain('撤掉的');
    const late = await post(s, 'withdraw', { client_msg_id: kept.clientMsgId });
    await idle(s);
    expect(await inboxOf(late.id)).toEqual({ status: 'rejected', reject_reason: 'already_read' });
  });

  it('还没轮到就撤回的：马上不再显示，轮到时也不交给 AI', async () => {
    const s = await newAiSession(db, S);
    const gone = await post(s, 'message', { text: '还没轮到就撤掉的' });
    const next: Script = { calls: [], say: '只答这句' };
    const kept = await post(s, 'message', { text: JSON.stringify(next) });
    const back = await post(s, 'withdraw', { client_msg_id: gone.clientMsgId });
    const shown = await readAiSession(
      db,
      { workspaceId: S.workspaceId, userId: S.userId },
      s.sessionId,
      {},
    );
    expect(shown.queued.map((x) => x.client_msg_id)).toEqual([kept.clientMsgId]);
    await hire();
    await idle(s);
    expect((await inboxOf(gone.id))?.status).toBe('withdrawn');
    expect((await inboxOf(back.id))?.status).toBe('consumed');
    expect(lastAsked(next).join('\n')).not.toContain('还没轮到就撤掉的');
  });

  it('系统叫它接着做的话在排队：不当成人说的显示出来', async () => {
    const s = await newAiSession(db, S);
    await post(s, 'message', { text: JSON.stringify({ calls: [], say: '接着做' }), hidden: true });
    const who = { workspaceId: S.workspaceId, userId: S.userId };
    expect((await readAiSession(db, who, s.sessionId, {})).queued).toEqual([]);
  });
});

describe('背景资料', () => {
  it('确认过的约束和记忆放最前面，活跃任务放在这一轮的问话前面；没确认、过期的不带', async () => {
    const s = await newAiSession(db, S);
    const from = { sourceSessionId: s.sessionId, sourceEntryId: 1 };
    const mine = { workspaceId: S.workspaceId, ownerUserId: S.userId };
    await withWorkspaceTx(db, S, async (tx) => {
      const rule = (text: string, o: object = {}) => ({
        ...mine,
        ...from,
        scope: 'user',
        text,
        confirmedBy: S.userId,
        ...o,
      });
      await tx
        .insert(constraints)
        .values([
          rule('正式环境一律不碰'),
          rule('没确认的', { confirmedBy: null }),
          rule('过期的', { expiresAt: new Date(Date.now() - 1000) }),
        ]);
      await tx
        .insert(memoryItems)
        .values({ ...mine, text: '喜欢先看日志', sourceTrust: 'untrusted' });
      await tx
        .insert(aiTasks)
        .values({ ...mine, workItemKind: 'none', kind: 'code', branch: 'fix/login' });
    });
    await hire();
    const first: Script = { calls: [['lookup']] };
    const second: Script = { calls: [['lookup']], say: '第二轮' };
    for (const script of [first, second]) {
      await post(s, 'message', { text: JSON.stringify(script) });
      await idle(s);
    }
    const read = lastAsked(second).filter((m) => m.startsWith('user:'));
    expect(read).toHaveLength(4);
    expect(read[0]).toContain('- 正式环境一律不碰');
    expect(read[0]).toMatch(/喜欢先看日志 \(\d{4}-\d\d-\d\d, unverified\)/);
    expect(read[0]).not.toMatch(/没确认的|过期的/);
    expect(read[1]).toContain(JSON.stringify(first));
    expect(read[2]).toContain('branch fix/login');
    expect(read[3]).toContain(JSON.stringify(second));
  });
});

describe('熔断', () => {
  // 步数和时长两种上限分开测：放在同一个进程里，机器忙时步数多的会话会先撞上时长上限
  it('同一个调用连着失败、步数太多：都停下并写明原因', async () => {
    await hire({ maxTurns: 6, sameCallFailures: 3, pollMs: 100 });
    const many = (tool: 'broken' | 'lookup', n: number): Script => ({
      calls: Array.from({ length: n }, () => [tool]),
    });
    const [same, long] = await Promise.all([ask(many('broken', 10)), ask(many('lookup', 10))]);
    for (const [s, reason] of [
      [same, 'same_call_failed'],
      [long, 'step_limit'],
    ] as const) {
      expect((await idle(s)).last_end?.reason).toBe(reason);
      expect((await ends(s)).map((x) => x.reason)).toEqual([reason]);
    }
    expect((await ends(same))[0]!.calls).toEqual([
      'broken failed',
      'broken failed',
      'broken failed',
    ]);
    expect(await effects(long)).toHaveLength(6);
  });

  it('跑得太久：停下并写明原因', async () => {
    await hire({ turnMs: 2500, pollMs: 100 });
    const late = await ask({
      calls: [['slow', 'slow', 'slow', 'slow', 'slow', 'slow', 'slow', 'slow', 'slow']],
    });
    expect((await idle(late)).last_end?.reason).toBe('time_limit');
    expect((await ends(late)).map((x) => x.reason)).toEqual(['time_limit']);
  });
});

describe('工作进程', () => {
  it('一个进程同时跑多个会话', async () => {
    // 12 个 slow 都卡住不放：只有一个进程同时带着 12 个会话，才能看到它们都已经开始执行
    let release!: () => void;
    await hire({ hold: new Promise<void>((r) => (release = r)) });
    const all = await Promise.all(Array.from({ length: 12 }, () => ask({ calls: [['slow']] })));
    await until('all 12 running at once', async () => {
      const q = 'select count(*)::int as n from ai_outlet_claims where session_id = any($1)';
      const [x] = await rows<{ n: number }>(
        q,
        all.map((s) => s.sessionId),
      );
      return x!.n === 12;
    });
    expect(
      await rows(
        'select 1 from test_effects where session_id = any($1)',
        all.map((s) => s.sessionId),
      ),
    ).toEqual([]);
    release();
    await Promise.all(all.map(idle));
    for (const s of all) expect(await effects(s)).toEqual(['slow']);
  });

  it('发版：做完当前这一步就交出去，别的进程接着跑完，没有哪一步做两遍', async () => {
    const first = await hire({ name: 'first', slowMs: 800 });
    const script: Script = { calls: [['slow'], ['lookup'], ['slow']] };
    const s = await ask(script);
    await until(
      'the first step',
      async () =>
        (await rows('select 1 from ai_outlet_claims where session_id = $1', s.sessionId))[0],
    );
    await dismiss(first, 30_000);
    expect(await effects(s)).toEqual(['slow']);
    const [left] = await rows(
      'select 1 from ai_durable_sessions where id = $1 and lease_owner is null and wake_at <= now()',
      s.durableSessionId,
    );
    expect(left).toBeDefined();
    await hire({ name: 'second' });
    expect((await idle(s)).last_end).toBeNull();
    expect(await effects(s)).toEqual(['slow', 'lookup', 'slow']);
  });

  it('数据库断开连接：过一会儿自己接着跑，不可逆的不重复', async () => {
    await hire({ pollMs: 100 });
    const s = await ask({ calls: [['lookup'], ['slow'], ['lookup'], ['slow'], ['lookup']] });
    for (const n of [1, 3]) {
      await until('some steps', async () => (await effects(s)).length >= n);
      await su.query(
        `select pg_terminate_backend(pid) from pg_stat_activity
         where application_name = 'worker' and datname = current_database()`,
      );
    }
    expect((await idle(s)).turn).toBeNull();
    const done = await effects(s);
    expect(done.filter((e) => e === 'lookup').length).toBeGreaterThanOrEqual(3);
    // 通知也接上了，不是只靠轮询
    await until('LISTEN again', async () => {
      const q = `select 1 from pg_stat_activity where application_name = 'worker' and query = 'listen cc_ai'`;
      return (await rows(q))[0];
    });
    // 断线本来就会报错，别的用例不该有
    errors.length = 0;
  });
});
