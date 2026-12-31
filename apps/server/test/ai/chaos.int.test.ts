// 故障注入（docs/06 §16.17）：在会话推进的每个步骤边界把工作进程杀掉、冻住再放醒或发版换掉，同时跑着一批会话。要求：
// 会话都跑完，同一个不可逆调用外面只执行一次，没有会话同时在两处写，旧进程醒来后过不了出口。
// 每个故障点杀一次、冻一次、发一次版；CC_CHAOS_ROUNDS=<n> 把整轮重复 n 遍。
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FAULT_MARK, FAULT_POINTS } from '../../src/ai/faults.ts';
import { postAiInbox } from '../../src/ai/inbox.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, type Space } from '../fixtures.ts';
import { newAiSession, outsideWorld, type AiSession } from './seed.ts';
import { steps, type Script } from './model.ts';
import type { WorkerConfig } from './worker.ts';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const WORKER = path.join(import.meta.dirname, 'worker.ts');
const ROUNDS = Number(process.env.CC_CHAOS_ROUNDS ?? 1);
const LEASE_MS = 2000;

let t: TestDb;
let db: Db;
let su: pg.Client;
let S: Space;
const workers: Worker[] = [];

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  await outsideWorld(su);
  S = await seedSpace(db, 'a');
});
const killAll = () => Promise.all(workers.splice(0).map((w) => w.kill()));
afterEach(killAll);
afterAll(async () => {
  await db.pool.end();
  await su.end();
  await t.drop();
});

interface Worker {
  name: string;
  proc: ChildProcess;
  output(): string;
  /** 走到了配好的故障点：杀掉了，或者停在那里 */
  hit(): boolean;
  kill(): Promise<void>;
}
let count = 0;
function startWorker(o: Partial<WorkerConfig> = {}): Worker {
  const name = `w${++count}`;
  const cfg: WorkerConfig = {
    appUrl: t.appUrl,
    name,
    settings: {
      slots: { talk: 4, work: 4 },
      leaseMs: LEASE_MS,
      idleInTxMs: 1000,
      pollMs: 50,
      // 演练里同一个会话会被连着打断很多次，上限放宽，免得先撞上熔断
      modelRetries: 50,
      modelRetryMs: 50,
      restartLimit: 50,
    },
    ...o,
  };
  const proc = spawn(process.execPath, ['--import', 'tsx', WORKER, JSON.stringify(cfg)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout!.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr!.on('data', (d: Buffer) => (out += d.toString()));
  const w: Worker = {
    name,
    proc,
    output: () => out,
    hit: () => out.includes(FAULT_MARK),
    async kill() {
      if (proc.exitCode !== null || proc.signalCode !== null) return;
      const exited = new Promise((r) => proc.once('exit', r));
      proc.kill('SIGKILL');
      await exited;
    },
  };
  workers.push(w);
  return w;
}

/** 冻住的过了租约再放醒，让它和接手的进程碰上；留几秒给它补做，再收掉，免得越攒越多占满数据库连接 */
async function thaw(w: Worker) {
  await wait(LEASE_MS + 500 + Math.random() * 1500);
  w.proc.kill('SIGCONT');
  await wait(4000);
  await w.kill();
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 30_000) {
  for (const end = Date.now() + ms; !(await ok()); await wait(50))
    if (Date.now() > end)
      throw new Error(
        `${what}: timed out\n${workers.map((w) => w.output().slice(-1500)).join('\n')}`,
      );
}
const rows = async <T>(q: string, ...params: unknown[]) => (await su.query(q, params)).rows as T[];

async function ask(script: Script): Promise<AiSession> {
  const s = await newAiSession(db, S);
  await withWorkspaceTx(db, S, (tx) =>
    postAiInbox(tx, {
      sessionId: s.sessionId,
      clientMsgId: 'ask',
      kind: 'message',
      payload: { text: JSON.stringify(script) },
    }),
  );
  return s;
}
/** 回答完、还回去、不会再被叫醒 */
const finished = async () =>
  (
    await rows<{ id: string }>(`
      select d.id from ai_durable_sessions d
      where d.lease_owner is null and d.wake_at is null and exists (
        select 1 from ai_record_submissions r where r.durable_session_id = d.id and r.status = 'done')`)
  ).map((r) => r.id);
const effects = (s: AiSession) =>
  rows<{ worker: string }>(
    `select worker from test_effects where session_id = $1 and tool like 'charge%'`,
    s.sessionId,
  );
const claimStatus = async (s: AiSession) =>
  (
    await rows<{ status: string }>(
      'select status from ai_outlet_claims where durable_session_id = $1 order by claimed_at limit 1',
      s.durableSessionId,
    )
  )[0]?.status;

describe('旧进程醒来', () => {
  it('停在出口前面：别人接手以后它过不了出口，外面一次都没执行', async () => {
    const s = await ask(steps(1));
    const old = startWorker({ faults: 'outlet:before:stop' });
    await until('old worker to stop', old.hit);
    startWorker();
    await until('the other worker to finish', async () =>
      (await finished()).includes(s.durableSessionId),
    );
    old.proc.kill('SIGCONT');
    await until('the outlet to refuse', () =>
      old.output().includes(`refused lease_lost ${s.durableSessionId}`),
    );
    await wait(500);
    expect(await effects(s)).toEqual([]);
    expect(await claimStatus(s)).toBeUndefined();
  }, 60_000);

  it('停在认领之后：先记成结果不确定，醒来补执行的那一次会更正，总共还是一次', async () => {
    const s = await ask(steps(1));
    const old = startWorker({ faults: 'outlet:claimed:stop' });
    await until('old worker to stop', old.hit);
    startWorker();
    await until('the other worker to finish', async () =>
      (await finished()).includes(s.durableSessionId),
    );
    expect(await claimStatus(s)).toBe('in_doubt');
    expect(await effects(s)).toEqual([]);
    old.proc.kill('SIGCONT');
    await until('the doubt to settle', async () => (await claimStatus(s)) === 'succeeded');
    expect(await effects(s)).toEqual([{ worker: old.name }]);
  }, 60_000);
});

it('按参数才知道不可逆的（做操作）：停在认领之后，接手的不再做一次，总共还是一次', async () => {
  const s = await ask({ calls: [['charge_as_told']] });
  const old = startWorker({ faults: 'outlet:claimed:stop' });
  await until('old worker to stop', old.hit);
  startWorker();
  await until('the other worker to finish', async () =>
    (await finished()).includes(s.durableSessionId),
  );
  expect(await effects(s)).toEqual([]);
  old.proc.kill('SIGCONT');
  await until('the doubt to settle', async () => (await claimStatus(s)) === 'succeeded');
  expect(await effects(s)).toEqual([{ worker: old.name }]);
}, 60_000);

/** 给这些故障点每个都杀一次、冻一次、发一次版，会话要全部跑完 */
async function storm(points: readonly string[]) {
  const faults = Array.from({ length: ROUNDS }, () =>
    points.flatMap((p) =>
      ['kill', 'stop', 'drain'].map((a) => `${p}@${1 + Math.floor(Math.random() * 6)}:${a}`),
    ),
  )
    .flat()
    .sort(() => Math.random() - 0.5);
  const total = faults.length;
  let fired = 0;
  const asked: string[] = [];
  const thawing: Promise<void>[] = [];
  let crew: Worker[] = [];
  const next = () => startWorker({ faults: faults.pop() });

  const end = Date.now() + 120_000 * ROUNDS;
  for (;;) {
    for (const w of crew.filter((x) => x.hit())) {
      fired++;
      if (w.proc.signalCode === null && w.output().includes(`${FAULT_MARK} stop`))
        thawing.push(thaw(w));
    }
    crew = crew.filter((w) => !w.hit());
    while (crew.length < 3) crew.push(next());
    const open = asked.length - (await finished()).filter((id) => asked.includes(id)).length;
    if (fired < total)
      for (let i = open; i < 10; i++) asked.push((await ask(steps(6))).durableSessionId);
    else if (open === 0) break;
    if (Date.now() > end)
      throw new Error(
        `${fired}/${total} faults, ${open} of ${asked.length} sessions open\n${workers.map((w) => w.output().slice(-600)).join('\n')}`,
      );
    await wait(100);
  }
  await Promise.all(thawing);
  // 发版换下来的都交完班自己退出了，不是被杀掉的
  const drained = workers.filter((w) => w.output().includes(`${FAULT_MARK} drain`));
  expect(drained).toHaveLength(points.length * ROUNDS);
  await until('the replaced workers to leave', () =>
    drained.every((w) => w.proc.exitCode !== null || w.proc.signalCode !== null),
  );
  expect(drained.filter((w) => w.proc.exitCode !== 0)).toEqual([]);

  const [charges] = await rows<{ calls: number; runs: number }>(
    `select count(distinct call_key)::int calls, count(*)::int runs
     from test_effects where tool = 'charge'`,
  );
  const [writes] = await rows<{ sessions: number; commits: number; takeovers: number }>(
    `select count(distinct durable_session_id)::int sessions, count(*)::int commits,
       count(distinct (durable_session_id, token))::int takeovers from test_commits`,
  );
  console.log('chaos', { faults: fired, sessions: asked.length, ...charges, ...writes });
  expect(charges!.runs).toBe(charges!.calls);
  expect(charges!.calls).toBeGreaterThan(asked.length);
  // 提交顺序里令牌只增不减，一个令牌只属于一个进程：没有交错
  expect(
    await rows(`select * from (
        select token, lag(token) over (partition by durable_session_id order by id) as before
        from test_commits) x where token < before`),
  ).toEqual([]);
  expect(
    await rows(`select durable_session_id, token from test_commits
                group by 1, 2 having count(distinct worker) > 1`),
  ).toEqual([]);
  const noise = workers.flatMap((w) =>
    w
      .output()
      .split('\n')
      .filter((l) => l.includes('UNHANDLED')),
  );
  expect(noise).toEqual([]);
}

// 全放一条里要跑一分钟左右，分成四条：GitHub 上几台机器同时跑（tools/ci/shard.mjs 按标题分）
const share = (i: number) => FAULT_POINTS.filter((_, n) => n % 4 === i);
const CLEAN = '每一步都杀一次、冻一次、发一次版，会话全部跑完，不可逆调用 0 重复，没有两处同时写';
it(`故障点第 1 份：${CLEAN}`, () => storm(share(0)), 150_000 * ROUNDS);
it(`故障点第 2 份：${CLEAN}`, () => storm(share(1)), 150_000 * ROUNDS);
it(`故障点第 3 份：${CLEAN}`, () => storm(share(2)), 150_000 * ROUNDS);
it(`故障点第 4 份：${CLEAN}`, () => storm(share(3)), 150_000 * ROUNDS);
