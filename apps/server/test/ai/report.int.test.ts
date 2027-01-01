// 从对话里开的事自己回报（docs/10 §17.13 第 16 条）：做完、卡住、停下来问人时回那段对话说一声，不漏、不重复，不打断
// 人，也不替人做主。扫描是 cc-sys 里跑的那一个，工作进程是正式代码，模型是假的。
import crypto from 'node:crypto';
import os from 'node:os';
import type { AiCommand, AiSessionKind } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { newRequest } from '../../src/actions/request/new.ts';
import { runAction } from '../../src/actions/run.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { taskTools } from '../../src/ai/task-tools.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { roleBindings } from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import { aiCommand, decideAiCard, readAiSession } from '../../src/service/ai-colleague-service.ts';
import { itemStates, noteOpened, runReports } from '../../src/service/opened-item-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testSources, type Space } from '../fixtures.ts';
import { asked, onReport, scriptedModel, testTools, type Script } from './model.ts';
import { newAiSession, outsideWorld } from './seed.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
let S: Space;
let worker: AiWorker;
let workerDb: Db;
let notes: Notifications;
const errors: unknown[] = [];
let release: () => void = () => {};
const deps = () => ({
  db: workerDb,
  vault: localVault(workerDb, testSources(), undefined),
  plugins: undefined,
  evidenceDir: os.tmpdir(),
});

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  await outsideWorld(su);
  S = await seedSpace(db, 'report');
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools: [
      ...workTools(deps()),
      ...taskTools(deps()),
      ...testTools(workerDb, 'worker', { hold: new Promise<void>((r) => (release = r)) }),
    ],
    // 开任务答不上来，出卡；别的都说行：回报的回合里照样要出卡，不是它拦下的
    reviewer: async (o) => {
      if (o.action.includes('start_task')) throw new Error('no answer');
      return { allow: true, reason: 'fine' };
    },
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
});
afterEach(() => {
  onReport.script = { calls: [], say: 'told' };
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
async function until<T>(what: string, get: () => Promise<T | undefined | false | null>) {
  for (const end = Date.now() + 15_000; ; await wait(20)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}
let n = 0;
const say = (sessionId: string, script: Script) =>
  aiCommand(
    db,
    S,
    {
      type: 'send',
      session_id: sessionId,
      mode: 'auto',
      text: JSON.stringify(script),
      client_msg_id: `r${++n}`,
    } as AiCommand,
    waker,
  );
const read = (id: string) => readAiSession(db, S, id, {});
/** 说的是这句，而且都停下了，工作进程也把会话还回去了 */
const settled = (id: string, said: string) =>
  until(`the answer ${said}`, async () => {
    const d = await read(id);
    const last = d.items.findLast((x) => x.kind === 'assistant' && x.text);
    return !d.turn && !d.queued.length && last?.text === said && d;
  });
const scan = (onError: (e: unknown) => void = (e) => errors.push(e)) =>
  runReports(db, { keepDays: 30 }, waker, onError);
/** 对话里回报过的，一条一行：状态和标题 */
const told = async (id: string) =>
  (await read(id)).items
    .filter((x) => x.kind === 'report')
    .map((x) => x.report!.items.map((i) => `${i.state} ${i.title}`));
/** 扫到对话里有这么多条为止；AI 接着说了一句 */
const toldBy = (id: string, count: number) =>
  until(`${count} reports`, async () => {
    await scan();
    const xs = await told(id);
    if (xs.length !== count) return false;
    await settled(id, 'told');
    return xs;
  });
const quiet = async (id: string, count: number) => {
  await scan();
  await scan();
  await wait(150);
  expect(await told(id)).toHaveLength(count);
};
const talk = async (kind: AiSessionKind = 'topic') => (await newAiSession(db, S, kind)).sessionId;

/** 在这段对话里提过的一个问题，单子已经建好 */
let seq = 100;
async function problem(sessionId: string, title: string, o: { noted?: boolean } = {}) {
  const [id, ticketId] = [crypto.randomUUID(), crypto.randomUUID()];
  await su.query(
    `insert into tickets (id, workspace_id, project_id, title, status, seq_no, current_round)
     values ($1, $2, $3, $4, 'fixing', $5, 1)`,
    [ticketId, S.workspaceId, S.projectId, title, ++seq],
  );
  await su.query(
    `insert into ticket_requests (id, workspace_id, origin, text, created_by, status, ticket_id)
     values ($1, $2, 'chat', $3, $4, 'ticketed', $5)`,
    [id, S.workspaceId, title, S.userId, ticketId],
  );
  if (o.noted !== false)
    await withWorkspaceTx(db, S, (tx) =>
      noteOpened(tx, S.workspaceId, sessionId, { type: 'request', id }),
    );
  return { id, ticketId };
}
const move = (x: { ticketId: string }, set: string) =>
  su.query(`update tickets set ${set} where id = $1`, [x.ticketId]);
const openRows = async (sessionId: string) =>
  (
    await su.query(
      `select ref_type, state, closed_at is null as open from ai_opened_items
       where session_id = $1 order by created_at, id`,
      [sessionId],
    )
  ).rows;

describe('从对话里开的事自己回报', () => {
  it('在对话里提的问题、开的任务都记下；任务停下来问人就回来说，AI 照看到的说一句', async () => {
    const m = await talk();
    await say(m, {
      calls: [
        [{ name: 'new_ticket', args: { text: '补卡页点了没反应' } }],
        [{ name: 'start_task', args: { title: 'Look at <b>logs</b>', goal: 'find the cause' } }],
      ],
      say: 'started',
    });
    const card = await until('a card', async () => {
      const d = await read(m);
      return d.turn?.state === 'waiting' && d.approvals[0];
    });
    await decideAiCard(db, S, card.id, { decision: 'approved' }, 'pc', waker);
    await settled(m, 'started');
    expect(await openRows(m)).toEqual([
      { ref_type: 'request', state: 'working', open: true },
      { ref_type: 'task', state: 'working', open: true },
    ]);
    expect(await toldBy(m, 1)).toEqual([['asking Look at <b>logs</b>']]);
    const text = asked.at(-1)!.text;
    expect(text).toContain('"Look at ‹b>logs‹/b>": stopped, it waits for an answer');
    const [item] = (await read(m)).items.find((x) => x.kind === 'report')!.report!.items;
    expect(item).toMatchObject({ no: null, ticket_id: null, session_id: expect.any(String) });
    // 回过它，它又停下来问：再说一次
    await say(item!.session_id!, { calls: [], say: 'more' });
    await settled(item!.session_id!, 'more');
    expect(await toldBy(m, 2)).toHaveLength(2);
    await quiet(m, 2);
  });

  it('三件各自做完，各说一次；做完就不再看', async () => {
    const m = await talk();
    const xs = [await problem(m, 'a'), await problem(m, 'b'), await problem(m, 'c')];
    await quiet(m, 0);
    for (const [i, x] of xs.entries()) {
      await move(x, `status = 'done', close_reason = 'released'`);
      await toldBy(m, i + 1);
    }
    expect(await told(m)).toEqual([['done a'], ['done b'], ['done c']]);
    expect((await openRows(m)).every((r) => !r.open)).toBe(true);
    await quiet(m, 3);
  });

  it('三件同时做完，合成一条；同一个状态扫几遍、几个进程一起扫，也只有一条', async () => {
    const m = await talk();
    for (const x of [await problem(m, 'a'), await problem(m, 'b'), await problem(m, 'c')])
      await move(x, `status = 'in_review'`);
    await Promise.all([scan(), scan(), scan()]);
    expect(await toldBy(m, 1)).toEqual([['ready a', 'ready b', 'ready c']]);
    await quiet(m, 1);
  });

  it('做完的一起说它替人定了什么、什么没做；还在做的不说', async () => {
    const m = await talk();
    const [a, b] = [await problem(m, 'a'), await problem(m, 'b')];
    await su.query(
      `insert into rounds (workspace_id, project_id, ticket_id, round_no, cause, delivery_payload)
       values ($1, $2, $3, 1, 'new', $4)`,
      [
        S.workspaceId,
        S.projectId,
        a.ticketId,
        {
          decisions: [{ question: '导出几列？', chose: '和表格<b>一样', why: null, options: [] }],
          not_done: ['没有超过一万条的数据可以试'],
        },
      ],
    );
    await move(a, `status = 'in_review'`);
    await move(b, `status = 'needs_help'`);
    await toldBy(m, 1);
    const { items } = (await read(m)).items.find((x) => x.kind === 'report')!.report!;
    expect(items[0]).toMatchObject({
      decided: [{ question: '导出几列？', chose: '和表格<b>一样' }],
      not_done: ['没有超过一万条的数据可以试'],
    });
    expect(Object.keys(items[1]!)).not.toContain('decided');
    const text = asked.at(-1)!.text;
    expect(text).toContain('settled without asking: 导出几列？ -> 和表格‹b>一样');
    expect(text).toContain('not done or not tested: 没有超过一万条的数据可以试');
  });

  it('一次最多说 10 件，多的下次再说', async () => {
    const m = await talk();
    for (let i = 0; i < 12; i++) await move(await problem(m, `p${i}`), `status = 'needs_help'`);
    expect((await toldBy(m, 2)).map((x) => x.length)).toEqual([10, 2]);
  });

  it('通过了还没发的只记下，发了才说；不做了的也说', async () => {
    const m = await talk();
    const [a, b] = [await problem(m, 'a'), await problem(m, 'b')];
    await move(a, `status = 'approved'`);
    await quiet(m, 0);
    expect((await openRows(m))[0]!.state).toBe('approved');
    await move(a, `status = 'done', close_reason = 'released'`);
    await move(b, `status = 'done', close_reason = 'cancelled'`);
    expect(await toldBy(m, 1)).toEqual([['done a', 'dropped b']]);
  });

  it('对话正忙着不插进去，忙完补上', async () => {
    const m = await talk();
    const x = await problem(m, 'a');
    await say(m, { calls: [['slow']], say: 'done' });
    await until('running', async () => (await read(m)).turn?.state === 'running');
    await move(x, `status = 'in_review'`);
    await quiet(m, 0);
    release();
    await settled(m, 'done');
    expect(await toldBy(m, 1)).toEqual([['ready a']]);
  });

  it('打回又做好，再说一次：两次扫描之间变了又变回来也看得出', async () => {
    const m = await talk();
    const x = await problem(m, 'a');
    await move(x, `status = 'in_review'`);
    await toldBy(m, 1);
    await move(x, `status = 'in_review', current_round = 2`);
    expect(await toldBy(m, 2)).toEqual([['ready a'], ['ready a']]);
    await quiet(m, 2);
  });

  it('扫到一半失败，什么都没留下；重来说一次，不重复', async () => {
    const m = await talk();
    await move(await problem(m, 'a'), `status = 'in_review'`);
    await su.query(`create function test_no() returns trigger language plpgsql as
      $$ begin raise exception 'test: crashed'; end $$;
      create trigger test_no before insert on ai_inbox for each row execute function test_no()`);
    const failed: unknown[] = [];
    await scan((e) => failed.push(e));
    await su.query('drop trigger test_no on ai_inbox');
    expect(failed).toHaveLength(1);
    expect((await openRows(m))[0]!.state).toBe('working');
    expect(await toldBy(m, 1)).toEqual([['ready a']]);
    await quiet(m, 1);
  });

  it('没答的确认卡不作废，答完再说', async () => {
    const m = await talk();
    const x = await problem(m, 'a');
    await say(m, {
      calls: [[{ name: 'start_task', args: { title: 'T', goal: 'g' } }]],
      say: 'started',
    });
    const card = await until('a card', async () => (await read(m)).approvals[0]);
    await move(x, `status = 'in_review'`);
    await quiet(m, 0);
    expect((await read(m)).approvals.map((c) => c.id)).toEqual([card.id]);
    await decideAiCard(db, S, card.id, { decision: 'denied' }, 'pc', waker);
    await settled(m, 'started');
    expect(await toldBy(m, 1)).toEqual([['ready a']]);
  });

  it('子任务不说：拆出来的不往对话里记', async () => {
    const m = await talk();
    const task = await talk('task');
    await problem(task, 'a');
    expect(await openRows(task)).toEqual([]);
    await quiet(m, 0);
  });

  it('页面上提的问题不说', async () => {
    const before = (await su.query('select count(*)::int as n from ai_opened_items')).rows[0].n;
    await runAction(
      deps(),
      { userId: S.userId, ws: S.workspaceId },
      newRequest,
      { text: '页面上提的' },
      { key: crypto.randomUUID(), clientSource: 'pc_ui' },
    );
    const after = (await su.query('select count(*)::int as n from ai_opened_items')).rows[0].n;
    expect(after).toBe(before);
  });

  it('看不到那个项目了、离开空间了、对话删了：不说，也不再看', async () => {
    const [m, gone] = [await talk(), await talk()];
    const a = await problem(m, 'a');
    const b = await problem(gone, 'b');
    for (const x of [a, b]) await move(x, `status = 'in_review'`);
    const deny = await withWorkspaceTx(db, S, (tx, ctx) =>
      insertRow(tx, ctx, roleBindings, {
        userId: S.userId,
        permissionKey: 'core:tickets:view',
        scopeType: 'project',
        scopeId: S.projectId,
        effect: 'deny',
      }),
    );
    await su.query('update ai_sessions set deleted_at = now() where id = $1', [gone]);
    await quiet(m, 0);
    expect(await openRows(m)).toEqual([{ ref_type: 'request', state: 'working', open: false }]);
    expect(await openRows(gone)).toEqual([{ ref_type: 'request', state: 'working', open: false }]);
    await su.query('update role_bindings set deleted_at = now() where id = $1', [deny.id]);

    const left = await talk();
    await move(await problem(left, 'c'), `status = 'in_review'`);
    const member = `where workspace_id = '${S.workspaceId}' and user_id = '${S.userId}'`;
    await su.query(`update workspace_members set status = 'disabled' ${member}`);
    await scan();
    await su.query(`update workspace_members set status = 'active' ${member}`);
    await quiet(left, 0);
    expect(await openRows(left)).toEqual([{ ref_type: 'request', state: 'working', open: false }]);
  });

  it('回报的回合里没有人说话：AI 想直接提一个没说过的问题，出的是确认卡', async () => {
    const m = await talk();
    const x = await problem(m, 'a');
    onReport.script = {
      calls: [[{ name: 'new_ticket', args: { text: '顺手发现的另一个' } }]],
      say: 'told',
    };
    await move(x, `status = 'in_review'`);
    await scan();
    const card = await until('a card', async () => (await read(m)).approvals[0]);
    expect(JSON.stringify(card.fields)).toContain('顺手发现的另一个');
    const made = await su.query(`select 1 from ticket_requests where text = '顺手发现的另一个'`);
    expect(made.rows).toEqual([]);
    await decideAiCard(db, S, card.id, { decision: 'denied' }, 'pc', waker);
    await settled(m, 'told');
  });

  it('给一张单开的任务停下来问人：单子还没动静也说；这张单正在做的任务停下来问，单子也算在问', async () => {
    const m = await talk();
    const x = await problem(m, 'with a task');
    await move(x, `status = 'pending'`);
    await say(m, {
      calls: [[{ name: 'start_task', args: { title: 'T', goal: 'g', ticket: `M-${seq}` } }]],
      say: 'started',
    });
    const card = await until('a card', async () => (await read(m)).approvals[0]);
    await decideAiCard(db, S, card.id, { decision: 'approved' }, 'pc', waker);
    await settled(m, 'started');
    expect(await toldBy(m, 1)).toEqual([['asking with a task']]);
    const report = (await read(m)).items.find((i) => i.kind === 'report')!.report!;
    expect(report.items[0]).toMatchObject({ no: `M-${seq}`, ticket_id: x.ticketId });

    await su.query(
      `insert into rounds (workspace_id, project_id, ticket_id, round_no, status, flow_instance_id)
       values ($1, $2, $3, 1, 'fixing', $4)`,
      [S.workspaceId, S.projectId, x.ticketId, S.flowId],
    );
    await su.query('update ai_tasks set workflow_instance_id = $2 where work_item_id = $1', [
      x.ticketId,
      S.flowId,
    ]);
    await move(x, `status = 'fixing'`);
    expect(await toldBy(m, 2)).toEqual([['asking with a task'], ['asking with a task']]);
  });

  it('怎么样了只看记录：单子、还没建单的问题', async () => {
    const m = await talk();
    const x = await problem(m, 'a');
    const now = async () =>
      (await withWorkspaceTx(db, S, (tx) => itemStates(tx, [{ type: 'request', id: x.id }]))).get(
        `request:${x.id}`,
      )?.state;
    for (const [set, state] of [
      [`status = 'pending'`, 'working'],
      [`status = 'rework'`, 'working'],
      [`status = 'needs_help'`, 'stuck'],
      [`status = 'in_review'`, 'ready'],
      [`status = 'approved'`, 'approved'],
      [`status = 'done', close_reason = 'cancelled'`, 'dropped'],
      [`status = 'done', close_reason = 'no_code_fix'`, 'done'],
    ]) {
      await move(x, set!);
      expect([set, await now()]).toEqual([set, state]);
    }
    await su.query(
      "update ticket_requests set ticket_id = null, status = 'finding' where id = $1",
      [x.id],
    );
    for (const [status, state, reason = null] of [
      ['finding', 'working'],
      ['asking', 'asking'],
      ['waiting', 'asking', 'not_found'],
      ['archived', 'dropped'],
    ]) {
      await su.query('update ticket_requests set status = $2, reason = $3 where id = $1', [
        x.id,
        status,
        reason,
      ]);
      expect([status, await now()]).toEqual([status, state]);
    }
  });
});
