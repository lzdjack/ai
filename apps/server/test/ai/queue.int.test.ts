// AI 的活分两队、各个空间轮着来、用量和上限（docs/10 §12.5、§12.8）：20 个 Bug 在修，对话照样马上有反应；一个空间排再多
// 也不挡别的空间；到了上限说清楚找谁，加了接着做。工作进程是正式代码，模型和工具是假的。
import type { AiLimits, AiSessionKind, AiTurnEnd } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { postAiInbox } from '../../src/ai/inbox.ts';
import { claimAiSession, releaseAiSession } from '../../src/ai/sessions.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker } from '../../src/ai/worker.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { notifications } from '../../src/realtime/notifications.ts';
import { aiLine } from '../../src/repo/ai-usage-repo.ts';
import { readAiLine, readAiSession } from '../../src/service/ai-colleague-service.ts';
import { countUsage, readAiUsage, usedUp } from '../../src/service/ai-usage-service.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, type Space } from '../fixtures.ts';
import { scriptedModel, testTools, type Script } from './model.ts';
import { newAiSession, outsideWorld, type AiSession } from './seed.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
const spaces: Space[] = [];
let leave: (() => Promise<void>) | undefined;
const errors: unknown[] = [];

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  await outsideWorld(su);
  for (const name of ['a', 'b', 'c']) spaces.push(await seedSpace(db, name));
});
afterEach(async () => {
  await leave?.();
  leave = undefined;
  await su.query(
    'update ai_durable_sessions set wake_at = null, lease_owner = null, lease_expires_at = null',
  );
  await su.query("update ai_settings set limits = '{}'");
  expect(errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  await db.pool.end();
  await su.end();
  await t.drop();
});

async function hire(hold?: Promise<unknown>) {
  const own = createDb(t.appUrl, { max: 45 });
  const n = notifications(own);
  const worker = await startAiWorker({
    db: own,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: n,
    tools: testTools(own, 'worker', { hold }),
    reviewer: null,
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
  leave = async () => {
    await worker.stop(500);
    await n.close();
    await own.close();
  };
}

const rows = async <T>(q: string, ...params: unknown[]) => (await su.query(q, params)).rows as T[];
async function until<T>(what: string, get: () => Promise<T | undefined | false>, ms = 10_000) {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 20))) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end) throw new Error(`${what}: timed out; ${errors.map(String).join()}`);
  }
}
let count = 0;
async function ask(space: Space, kind: AiSessionKind, script: Script, at?: AiSession) {
  const s = at ?? (await newAiSession(db, space, kind));
  await withWorkspaceTx(db, space, (tx) =>
    postAiInbox(tx, {
      sessionId: s.sessionId,
      clientMsgId: `m${++count}`,
      kind: 'message',
      payload: { text: JSON.stringify(script) },
    }),
  );
  waker.wake(s.durableSessionId);
  return s;
}
const limit = (space: Space, limits: Partial<AiLimits>) =>
  su.query(
    `insert into ai_settings (workspace_id, limits) values ($1, $2)
     on conflict (workspace_id) do update set limits = excluded.limits`,
    [space.workspaceId, JSON.stringify(limits)],
  );
const running = async (space: Space) =>
  (
    await rows<{ n: number }>(
      `select count(*)::int as n from ai_durable_sessions
       where workspace_id = $1 and queue = 'work' and lease_owner is not null`,
      space.workspaceId,
    )
  )[0]!.n;
/** 模型已经叫它做事、正在做的修单有几个 */
const atWork = async () =>
  (
    await rows<{ n: number }>(
      `select count(distinct d.id)::int as n from ai_durable_sessions d
       join ai_record_entries e on e.durable_session_id = d.id and e.record->>'kind' = 'pi.assistant'
       where d.queue = 'work' and d.lease_owner is not null`,
    )
  )[0]!.n;
const answered = (s: AiSession) =>
  until('an answer', async () => {
    const [x] = await rows(
      `select 1 from ai_record_entries where durable_session_id = $1 and record->>'kind' = 'pi.assistant'`,
      s.durableSessionId,
    );
    return !!x;
  });

it('20 个 Bug 在修，对话照样马上有反应', async () => {
  const [a, b] = spaces as [Space, Space];
  for (const s of [a, b]) await limit(s, { at_once: 10 });
  let done = () => {};
  await hire(new Promise<void>((r) => (done = r)));
  const fix: Script = { calls: [['slow']] };
  await Promise.all([a, b].flatMap((s) => Array.from({ length: 15 }, () => ask(s, 'task', fix))));
  // 领走了还不算在修：等 20 个都启动完、停在做事那一步，再开始计时
  await until('20 at work', async () => (await atWork()) === 20, 20_000);

  const since = Date.now();
  await answered(await ask(a, 'topic', { calls: [], say: 'hi' }));
  expect(Date.now() - since).toBeLessThan(2000);
  // 一个空间最多 10 个，剩下的等着
  expect([await running(a), await running(b)]).toEqual([10, 10]);
  done();
});

const due = async (space: Space, n: number, minutesAgo: number) => {
  const made: AiSession[] = [];
  for (let i = 0; i < n; i++) {
    const s = await newAiSession(db, space, 'task');
    await su.query(
      `update ai_durable_sessions set wake_at = now() - make_interval(mins => $2, secs => $3) where id = $1`,
      [s.durableSessionId, minutesAgo, -i],
    );
    made.push(s);
  }
  return made;
};
const claim = (owner = 'w') =>
  claimAiSession(db, {
    owner,
    workerVersion: 0,
    leaseMs: 60_000,
    stopAnswerMs: 60_000,
    queue: 'work',
  });

it('各个空间轮着来，一个空间最多同时做几个；说得出前面还有几个', async () => {
  const [a, b, c] = spaces as [Space, Space, Space];
  await su.query('update ai_durable_sessions set claimed_at = null, held_ms = null');
  const mine = await due(a, 5, 30);
  await due(b, 2, 20);
  await due(c, 1, 10);
  await limit(a, { at_once: 3 });

  const line = (s: Space, x: AiSession) => withWorkspaceTx(db, s, (tx) => aiLine(tx, x.sessionId));
  // 自己前面 2 个，别的空间最多各插进来 3 个：b 有 2 个，c 有 1 个
  expect(await line(a, mine[2]!)).toEqual({ ahead: 5, seconds: null });
  expect(await line(b, mine[2]!)).toBeNull();

  const name = new Map(spaces.map((s, i) => [s.workspaceId, 'abc'[i]]));
  const got: string[] = [];
  const leases = [];
  for (let x = await claim(); x; x = await claim()) {
    leases.push(x);
    got.push(name.get(x.workspaceId)!);
  }
  // a 排得早、排得多，也只是轮到一次做一个；做满 3 个就不再给
  expect(got).toEqual(['a', 'b', 'c', 'a', 'b', 'a']);
  expect(await line(a, mine[4]!)).toEqual({ ahead: 1, seconds: null });

  // 还了三次，知道一个大约多久
  for (const x of leases.filter((x) => x.workspaceId === a.workspaceId)) {
    await su.query(
      `update ai_durable_sessions set claimed_at = now() - interval '60 s' where id = $1`,
      [x.durableSessionId],
    );
    await releaseAiSession(db, x, null);
  }
  const next = (await claim())!;
  expect(name.get(next.workspaceId)).toBe('a');
  const at = await line(a, mine[4]!);
  expect(at).toMatchObject({ ahead: 0 });
  expect(at!.seconds).toBeGreaterThanOrEqual(15);
  expect(at!.seconds).toBeLessThanOrEqual(30);

  // 满了，人点了停止的照样马上处理
  await limit(a, { at_once: 1 });
  expect(await claim()).toBeUndefined();
  await su.query(
    `update ai_durable_sessions set stop_since = now() - interval '2 min' where id = $1`,
    [mine[4]!.durableSessionId],
  );
  expect((await claim())?.durableSessionId).toBe(mine[4]!.durableSessionId);
});

it('「AI 用量」按人、按用途、按天数清楚，只有管理员能看；排到第几只告诉本人', async () => {
  const [a, b] = spaces as [Space, Space];
  await su.query('truncate ai_usage');
  const used = (who: string | null, source: string, output: number, ago = '0 s') =>
    su.query(
      `insert into ai_usage (workspace_id, user_id, source, model, input, cache_read, output, created_at)
       values ($1, $2, $3, 'm', 10, 1000, $4, now() - $5::interval)`,
      [a.workspaceId, who, source, output, ago],
    );
  await used(a.userId, 'talk', 90);
  await used(a.userId, 'task', 190);
  await used(null, 'triage', 40);
  await used(a.userId, 'task', 990, '29 days');
  await used(a.userId, 'task', 5000, '70 days');
  const u = await readAiUsage(db, a.userId, a.workspaceId);
  expect(u.days).toHaveLength(30);
  expect(u.days.at(-1)!.tokens).toBe(350);
  expect(u.people.map((x) => x.today)).toEqual([300, 50]);
  expect(u.people[1]!.name).toBeNull();
  expect(Object.fromEntries(u.sources.map((x) => [x.source, x.today]))).toEqual({
    talk: 100,
    task: 200,
    triage: 50,
  });
  // 每个人加起来、每种用途加起来，都是这个月的总数
  const month = u.month.input + u.month.output;
  for (const all of [u.people, u.sources]) expect(all.reduce((n, x) => n + x.month, 0)).toBe(month);
  await expect(readAiUsage(db, b.userId, a.workspaceId)).rejects.toThrow();

  const [mine] = await due(a, 1, 5);
  const who = { workspaceId: a.workspaceId, userId: a.userId };
  expect(await readAiLine(db, who, mine!.sessionId)).toEqual({ line: { ahead: 0, seconds: null } });
  await expect(
    readAiLine(db, { workspaceId: b.workspaceId, userId: b.userId }, mine!.sessionId),
  ).rejects.toMatchObject({ code: 'common.not_found' });
});

it('两个进程同时领，也不会多领', async () => {
  const [a] = spaces as [Space];
  await due(a, 8, 5);
  await limit(a, { at_once: 3 });
  const got = await Promise.all(Array.from({ length: 8 }, (_, i) => claim(`w${i}`)));
  expect(got.filter(Boolean)).toHaveLength(3);
});

it('每次请求都记下用了多少；到了上限说清楚找谁，加了接着答；到八成、用完各提醒管理员一次', async () => {
  const [a, b] = spaces as [Space, Space];
  await su.query('truncate ai_usage');
  await limit(a, {});
  await hire();
  const s = await ask(a, 'topic', { calls: [['lookup']], say: 'hi' });
  await until('two requests noted', async () => {
    const [x] = await rows<{ n: number }>('select count(*)::int as n from ai_usage');
    return x!.n === 2;
  });
  const noted = await rows<{ user_id: string; source: string; actions: string[]; output: string }>(
    'select user_id, source, actions, output from ai_usage order by created_at',
  );
  expect(noted.map((x) => [x.user_id, x.source, x.actions])).toEqual([
    [a.userId, 'talk', ['lookup']],
    [a.userId, 'talk', []],
  ]);
  expect(noted.every((x) => Number(x.output) > 0)).toBe(true);
  // 别的空间看不到
  const seen = await withWorkspaceTx(db, b, (tx) => tx.execute('select 1 from ai_usage'));
  expect(seen.rows).toHaveLength(0);

  const notices = () =>
    rows<{ dedupe_key: string }>(
      `select dedupe_key from notifications where event_type = 'ai_usage' and workspace_id = $1 order by created_at`,
      a.workspaceId,
    );
  const count = (output: number) =>
    withWorkspaceTx(db, a, (tx) =>
      countUsage(tx, a.workspaceId, {
        userId: a.userId,
        source: 'task',
        model: 'm',
        input: 0,
        cacheRead: 1_000_000,
        output,
      }),
    );
  await su.query('truncate ai_usage');
  await limit(a, { month_tokens: 1000 });
  await count(700); // 读过再用的不算
  expect(await notices()).toHaveLength(0);
  await count(150);
  await count(10);
  expect((await notices()).map((x) => x.dedupe_key.split(':')[2])).toEqual(['near']);
  await count(200);
  await count(1);
  expect((await notices()).map((x) => x.dedupe_key.split(':')[2])).toEqual(['near', 'full']);

  await ask(a, 'topic', { calls: [], say: 'later' }, s);
  const end = await until('the turn ended', async () => {
    const [x] = await rows<{ data: AiTurnEnd }>(
      `select record->'data' as data from ai_record_entries
       where durable_session_id = $1 and record->>'kind' = 'cc.turn_end'`,
      s.durableSessionId,
    );
    return x?.data;
  });
  expect(end.reason).toBe('month_used_up');
  expect(end.admins).toHaveLength(1);
  // 没问模型，就没有一条空的回答：自己说的话下面直接是这一句
  const { items } = await readAiSession(
    db,
    { workspaceId: a.workspaceId, userId: a.userId },
    s.sessionId,
    {},
  );
  expect(items.slice(-2).map((x) => x.kind)).toEqual(['user', 'turn_end']);
  // 上个月用的不算这个月；这个人今天的单独算
  await su.query('truncate ai_usage');
  await su.query(
    `insert into ai_usage (workspace_id, user_id, source, model, input, cache_read, output, created_at)
     values ($1, $2, 'talk', 'm', 0, 0, 5000, now() - interval '40 days')`,
    [a.workspaceId, a.userId],
  );
  const full = () => withWorkspaceTx(db, a, (tx) => usedUp(tx, a.workspaceId, a.userId));
  expect(await full()).toBeNull();
  await limit(a, { person_day_tokens: 100 });
  await count(100);
  expect(await full()).toBe('day');

  await limit(a, {});
  const more = await ask(a, 'topic', { calls: [], say: 'hello again' }, s);
  await until('answered again', async () => {
    const [x] = await rows(
      `select 1 from ai_record_entries where durable_session_id = $1 and record::text like '%hello again%'
         and record->>'kind' = 'pi.assistant'`,
      more.durableSessionId,
    );
    return !!x;
  });
});
