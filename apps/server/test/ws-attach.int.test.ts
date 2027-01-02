// Opening a WebSocket takes two database round trips: its ticket, then the latest change number
// (src/realtime/hub.ts, docs/06 §3.7). What happens in between must reach the connection too: the
// end of the user's sessions or membership closes it, a change is sent after its hello. Each test
// holds back the answer of one of the round trips until the hub has handled the notification, so
// nothing here depends on how fast the machine is.
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { projects } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { publish } from '../src/service/changes.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { testAccounts, testSources } from './fixtures.ts';

const PASSWORD = 'correct horse battery 9';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let sys: SysLoop;
let base: string;
let close: () => Promise<void>;
const { settings, mails } = testAccounts();

/** the ticket is taken with `execute`, the latest number read in a `transaction` */
type Step = 'execute' | 'transaction';
/** transactions the server has begun */
let begun = 0;
let hold: { step: Step; reached: () => void; released: Promise<void> } | null = null;

/** Holds back the answer of the server's next `step`; it has been committed by then. */
function holdNext(step: Step) {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  const reached = new Promise<void>((r) => (hold = { step, reached: r, released }));
  return { reached, release };
}

function holdable(real: Db): Db {
  const orm = new Proxy(real.orm, {
    get(target, key) {
      const fn = Reflect.get(target, key) as unknown;
      if (key !== 'execute' && key !== 'transaction') return fn;
      return async (...args: unknown[]) => {
        if (key === 'transaction') begun++;
        const held = hold?.step === key ? hold : null;
        if (held) hold = null;
        const out = await (fn as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        held?.reached();
        await held?.released;
        return out;
      };
    },
  });
  return { ...real, orm };
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Pool({ connectionString: t.superUrl, max: 1 });
  const app = buildApp({
    db: holdable(db),
    runner: { leaseSeconds: 60, pollMs: 5000 },
    accounts: settings,
    sources: testSources(),
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  // on the database itself: what is held back is the server's
  sys = startSysLoop(db, { stepIntervalMs: 50, reapIntervalMs: 60_000, streamIntervalMs: 30 });
  close = () => app.close();
});
afterAll(async () => {
  await sys?.stop();
  await close?.();
  await su?.end();
  await db?.close();
  await t?.drop();
});

type Json = Record<string, unknown>;
async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
}

async function until(done: () => boolean | Promise<boolean>, what: string) {
  const end = Date.now() + 10_000;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

interface User {
  token: string;
  userId: string;
  workspaceId: string;
}
async function signUp(name: string): Promise<User> {
  const email = `${name}@test.local`;
  await call('POST', '/v1/auth/otp', { email, purpose: 'register' });
  const code = /\b(\d{6})\b/.exec(mails.findLast((m) => m.to === email)?.text ?? '')?.[1];
  const r = await call('POST', '/v1/auth/register', {
    email,
    code,
    password: PASSWORD,
    display_name: name,
  });
  expect(r.status).toBe(201);
  return {
    token: (r.body.tokens as Json).access_token as string,
    userId: r.body.user_id as string,
    workspaceId: r.body.workspace_id as string,
  };
}

/** A client connection: what it got, in order; the code it was closed with comes last. */
async function open(u: User, since?: number, recent?: number) {
  const tk = await call('POST', '/v1/ws-ticket', { workspace_id: u.workspaceId }, u.token);
  expect(tk.status).toBe(200);
  return () => {
    const got: (Json | number)[] = [];
    const ws = new WebSocket(
      `${base.replace('http', 'ws')}/v1/ws?ticket=${tk.body.ticket}${since === undefined ? '' : `&since=${since}`}${recent === undefined ? '' : `&recent=${recent}`}`,
    );
    ws.onmessage = (m) => got.push(JSON.parse(String(m.data)) as Json);
    ws.onclose = (e) => got.push(e.code);
    return { got, close: () => ws.close() };
  };
}
type Conn = ReturnType<Awaited<ReturnType<typeof open>>>;

/** `hello 3`, `change 4`, … or the close code; that the task list moved is told besides, and read on its own */
const brief = (c: Conn) =>
  c.got.flatMap((m) => {
    if (typeof m === 'number') return m;
    if (m.op === 'work_updated') return [];
    const d = m.data as Json;
    return `${m.op as string} ${(d.seq ?? d.from) as number}`;
  });
const has = (c: Conn, what: string | number) => () => brief(c).includes(what);

let rev = 0;
/** a change of the workspace, which the relay numbers next */
const change = (u: User) =>
  withWorkspaceTx(db, u, (tx, ctx) =>
    publish(tx, ctx, {
      entity: 'member',
      entityId: u.userId,
      op: 'upsert',
      rev: ++rev,
      row: { user_id: u.userId },
    }),
  );

/** the workspace's latest number, once all of its changes have one */
async function latest(u: User): Promise<number> {
  const read = async () =>
    (
      await su.query<{ top: number; open: number }>(
        `select coalesce(max(stream_seq), 0)::int as top,
                (count(*) filter (where stream_seq is null))::int as open
         from change_stream where workspace_id = $1`,
        [u.workspaceId],
      )
    ).rows[0]!;
  await until(async () => (await read()).open === 0, 'changes numbered');
  return (await read()).top;
}

const STEPS: [string, Step][] = [
  ['票据已核销、结果还没回来', 'execute'],
  ['最新序号已读出、结果还没回来', 'transaction'],
];

describe('长连接建立途中', () => {
  it.each(STEPS)('%s时改了密码：旧登录的这条连接被关掉', async (_, step) => {
    const u = await signUp(`signout-${step}`);
    const dial = await open(u);
    const held = holdNext(step);
    const c = dial();
    await held.reached;
    const r = await call(
      'POST',
      '/v1/me/password',
      { current_password: PASSWORD, password: 'newpass123' },
      u.token,
    );
    expect(r.status).toBe(200);
    // refused by the notification that cuts the connections: the hub has handled it
    await until(
      async () => (await call('GET', '/v1/me', undefined, u.token)).status === 401,
      'sign-out announced',
    );
    held.release();
    await until(() => c.got.length > 0, 'an answer');
    expect(brief(c)).toEqual([4001]);

    // the sign-in opened by the change is not affected
    const again = (await open({ ...u, token: r.body.access_token as string }))();
    await until(() => again.got.length > 0, 'an answer');
    expect(brief(again)).toEqual([expect.stringMatching(/^hello /)]);
    again.close();
  });

  it.each(STEPS)('%s时成员被停用：以 4003 关掉', async (_, step) => {
    const u = await signUp(`left-${step}`);
    await latest(u);
    const dial = await open(u);
    const held = holdNext(step);
    const c = dial();
    await held.reached;
    await su.query(
      `update workspace_members set status = 'disabled' where workspace_id = $1 and user_id = $2`,
      [u.workspaceId, u.userId],
    );
    held.release();
    if (step === 'transaction') {
      // it was still a member when the number was read: cut by the next change, as any open one
      await until(has(c, `hello ${await latest(u)}`), 'hello');
      await su.query(`select pg_notify('cc_change', $1)`, [u.workspaceId]);
    }
    await until(() => typeof c.got.at(-1) === 'number', 'closed');
    expect(c.got.at(-1)).toBe(4003);
  });

  it.each(STEPS)('%s时有了新变更：hello 之后照样收到，不重不漏', async (_, step) => {
    const u = await signUp(`change-${step}`);
    await change(u);
    const top = await latest(u);
    const witness = (await open(u))();
    await until(has(witness, `hello ${top}`), 'hello');

    for (const since of [undefined, top - 1]) {
      const from = await latest(u);
      const dial = await open(u, since);
      const held = holdNext(step);
      const c = dial();
      await held.reached;
      await change(u);
      // the witness has it: the hub has handled the notification
      await until(has(witness, `change ${from + 1}`), 'the witness got the change');
      held.release();
      const head = since ?? (step === 'execute' ? from + 1 : from);
      await until(has(c, `hello ${head}`), 'hello');
      await until(() => head === from + 1 || has(c, `change ${from + 1}`)(), 'the change');
      // one more, so that anything sent twice would be in before it
      await change(u);
      await until(has(c, `change ${from + 2}`), 'the next change');
      const seqs = Array.from({ length: from + 2 - head }, (_, i) => `change ${head + 1 + i}`);
      expect(brief(c)).toEqual([`hello ${head}`, ...seqs]);
      c.close();
    }
    witness.close();
  });

  it('落后太多：先要求整页重读再 hello，途中的变更跟在后面', async () => {
    const u = await signUp('behind');
    await su.query(
      `insert into change_stream (workspace_id, entity, entity_id, op, entity_rev, row)
       select $1, 'member', $2, 'upsert', 1, '{}' from generate_series(1, 1001)`,
      [u.workspaceId, u.userId],
    );
    const top = await latest(u);
    const witness = (await open(u))();
    await until(has(witness, `hello ${top}`), 'hello');
    const dial = await open(u, 0);
    const held = holdNext('transaction');
    const c = dial();
    await held.reached;
    await change(u);
    await until(has(witness, `change ${top + 1}`), 'the witness got the change');
    held.release();
    await until(has(c, `change ${top + 1}`), 'the change');
    expect(brief(c)).toEqual(['resync_required 0', `hello ${top}`, `change ${top + 1}`]);
    c.close();
    witness.close();
  });

  it('刚打开的页面按时间补：只补最近的，hello 说清哪些是连上以前的', async () => {
    const u = await signUp('fresh');
    // 一分多钟以前的不补，哪怕编号紧挨着
    await su.query(
      `update change_stream set created_at = now() - interval '70 seconds' where workspace_id = $1`,
      [u.workspaceId],
    );
    const old = await latest(u);
    await change(u);
    await change(u);
    await until(async () => (await latest(u)) === old + 2, 'numbered');

    const c = (await open(u, undefined, 30_000))();
    await until(has(c, `change ${old + 2}`), 'the changes');
    expect(brief(c)).toEqual([`hello ${old}`, `change ${old + 1}`, `change ${old + 2}`]);
    expect((c.got[0] as { data: Json }).data.head).toBe(old + 2);
    c.close();

    // 最近没有变过：什么都不补
    await su.query(
      `update change_stream set created_at = now() - interval '70 seconds' where workspace_id = $1`,
      [u.workspaceId],
    );
    const q = (await open(u, undefined, 30_000))();
    await until(has(q, `hello ${old + 2}`), 'hello');
    expect(brief(q)).toEqual([`hello ${old + 2}`]);
    q.close();
  });

  it('途中客户端自己断开：不留下登记，之后的变更不再替它查', async () => {
    const u = await signUp('gone');
    const top = await latest(u);
    const witness = (await open(u))();
    await until(has(witness, `hello ${top}`), 'hello');
    const dial = await open(u);
    const held = holdNext('execute');
    const c = dial();
    await held.reached;
    c.close();
    await until(() => c.got.length > 0, 'closed');
    const before = begun;
    held.release();
    await change(u);
    await until(has(witness, `change ${top + 1}`), 'the witness got the change');
    // the witness's read of the change, nothing else
    expect(begun - before).toBe(1);
    witness.close();
  });
});

it('单子变了就说任务列表变了，只说是哪个项目；和列表无关的变更不说', async () => {
  const u = await signUp('worklist');
  const c = (await open(u))();
  await until(() => c.got.length > 0, 'hello');
  const projectId = await withWorkspaceTx(
    db,
    u,
    async (tx, ctx) => (await insertRow(tx, ctx, projects, { name: '考勤', slug: 'kq' })).id,
  );
  const moved = (entity: 'ticket' | 'repo') =>
    withWorkspaceTx(db, u, (tx, ctx) =>
      publish(tx, ctx, {
        entity,
        entityId: crypto.randomUUID(),
        op: 'upsert',
        rev: ++rev,
        projectId,
        row: {},
      }),
    );
  await moved('repo');
  await moved('ticket');
  const told = () => c.got.filter((m) => typeof m !== 'number' && m.op === 'work_updated');
  await until(() => told().length > 0, 'the list moved');
  expect(told().map((m) => (m as Json).data)).toEqual([{ project_id: projectId }]);
  c.close();
});
