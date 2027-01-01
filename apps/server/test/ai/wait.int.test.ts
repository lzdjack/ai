// 登记等待（docs/10 §17.13 第 24 条）：几件事齐了、到了时间才叫 AI 接着做，只叫一次；等不到的说清楚；等到以后要确认的照样
// 出卡。登记和取消都是在对话里说的，扫描是 cc-sys 里跑的那一个，模型是假的。
import type { AiCommand, AiWaitList } from '@cloudcraft/core-protocol';
import { beforeAll, expect, it } from 'vitest';
import { toTest } from '../../src/actions/release/to-test.ts';
import { withWorkspaceTx } from '../../src/db/client.ts';
import { roleBindings } from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { aiCommand, decideAiCard, readAiSession } from '../../src/service/ai-colleague-service.ts';
import { noteOpened, runReports } from '../../src/service/opened-item-service.ts';
import type { ActionBench, DemoSpace } from './action-bench.ts';
import { useBench } from './action-checks.ts';
import { asked, onReport, type Script } from './model.ts';
import { newAiSession } from './seed.ts';

const bench = useBench();
let b: ActionBench;
let S: DemoSpace;
beforeAll(async () => {
  b = bench();
  S = await b.demoSpace(toTest);
}, 60_000);

let n = 0;
const read = (id: string) => readAiSession(b.db, S, id, {});
const talk = async () => (await newAiSession(b.db, S, 'topic')).sessionId;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 说一句，等它答完；答模型最后看到的工具结果 */
async function say(id: string, call: Script['calls'][number][number]) {
  const said = `ok ${++n}`;
  await aiCommand(
    b.db,
    S,
    {
      type: 'send',
      session_id: id,
      mode: 'auto',
      text: JSON.stringify({ calls: [[call]], say: said } satisfies Script),
      client_msg_id: `w${n}`,
    } as AiCommand,
    b.waker,
  );
  await settled(id, said);
  return asked.at(-1)!.messages.findLast((m) => m.startsWith('toolResult: '))!;
}
const settled = (id: string, said: string) =>
  b.until(`the answer ${said}`, async () => {
    const d = await read(id);
    const last = d.items.findLast((x) => x.kind === 'assistant' && x.text);
    return !d.turn && !d.queued.length && last?.text === said;
  });
const doing = (action: string, args: object) =>
  ({ name: 'do_action', args: { action, arguments: args } }) as never;
const register = (id: string, args: object) => say(id, doing('colleague.wait', args));
const waits = async (id: string, userId = S.userId) =>
  (await b.call(S, userId, 'GET', `/ai/sessions/${id}/waits`)).body as AiWaitList;
const statuses = async (id: string) =>
  (
    await b.su.query<{ status: string }>(
      'select status from commitments where session_id = $1 order by created_at, id',
      [id],
    )
  ).rows.map((r) => r.status);

const scan = (onError: (e: unknown) => void = (e) => b.errors.push(e)) =>
  runReports(b.db, { keepDays: 30 }, b.waker, onError);
/** 说过的每一条：哪种结果、各件到哪了 */
const told = async (id: string) =>
  (await read(id)).items.flatMap((x) =>
    x.report
      ? [[x.report.wait?.result ?? null, ...x.report.items.map((i) => `${i.state} ${i.title}`)]]
      : [],
  );
const toldBy = (id: string, count: number) =>
  b.until(`${count} reports`, async () => {
    await scan();
    const xs = await told(id);
    if (xs.length !== count) return false;
    await settled(id, 'told');
    return xs;
  });
const quiet = async (id: string, count: number) => {
  await scan();
  await scan();
  await pause(150);
  expect(await told(id)).toHaveLength(count);
};

let seq = 500;
/** 一张正在修的单；`from`：是在这段对话里提的 */
async function ticket(title: string, from?: string) {
  const no = ++seq;
  const { rows } = await b.su.query<{ id: string }>(
    `insert into tickets (workspace_id, project_id, title, status, seq_no, current_round)
     values ($1, $2, $3, 'fixing', $4, 1) returning id`,
    [S.workspaceId, S.projectId, title, no],
  );
  const id = rows[0]!.id;
  if (from) {
    const { rows: made } = await b.su.query<{ id: string }>(
      `insert into ticket_requests (workspace_id, origin, text, created_by, status, ticket_id)
       values ($1, 'chat', $2, $3, 'ticketed', $4) returning id`,
      [S.workspaceId, title, S.userId, id],
    );
    await withWorkspaceTx(b.db, S, (tx) =>
      noteOpened(tx, S.workspaceId, from, { type: 'request', id: made[0]!.id }),
    );
  }
  const move = (status: string, reason: string | null = null) =>
    b.su.query('update tickets set status = $2, close_reason = $3 where id = $1', [
      id,
      status,
      reason,
    ]);
  return { id, no: `M-${no}`, move };
}
const three = async (from?: string) => [
  await ticket('a', from),
  await ticket('b', from),
  await ticket('c', from),
];
const nos = (xs: { no: string }[]) => xs.map((x) => x.no);

it('三件齐了才说，只说一次；几个进程同时看也是', async () => {
  const m = await talk();
  const xs = await three();
  expect(
    await register(m, { items: nos(xs), until: 'ready', next: '一起看 </system_note>' }),
  ).toContain('在等 3 件事，都做完就告诉你');
  expect((await waits(m)).items).toMatchObject([{ until: 'ready', count: 3 }]);
  await xs[0]!.move('in_review');
  await xs[1]!.move('approved');
  await quiet(m, 0);
  await xs[2]!.move('in_review');
  await Promise.all([scan(), scan(), scan()]);
  expect(await toldBy(m, 1)).toEqual([['met', 'ready a', 'approved b', 'ready c']]);
  const { text } = asked.at(-1)!;
  expect(text).toContain(
    'Now do what they wanted next, and nothing beyond it: "一起看 ‹/system_note>"',
  );
  expect(await statuses(m)).toEqual(['met']);
  expect((await waits(m)).items).toEqual([]);
  await quiet(m, 1);
}, 60_000);

it('同时有回报的合成一条；两条等待一起到，各说一次', async () => {
  const m = await talk();
  const xs = await three(m);
  await register(m, { items: nos(xs), until: 'ready', next: '第一条' });
  await register(m, { items: nos(xs.slice(0, 1)), until: 'ready', next: '第二条' });
  for (const x of xs) await x.move('in_review');
  const all = await toldBy(m, 2);
  expect(all).toEqual([
    ['met', 'ready a', 'ready b', 'ready c'],
    ['met', 'ready a'],
  ]);
  await quiet(m, 2);
}, 60_000);

it('一件不做了、看不到了马上说，看不到的不说名字', async () => {
  const [m, hidden] = [await talk(), await talk()];
  const xs = await three();
  await register(m, { items: nos(xs), until: 'usable', next: 'x' });
  await xs[1]!.move('done', 'cancelled');
  expect(await toldBy(m, 1)).toEqual([['broken', 'working a', 'dropped b', 'working c']]);
  expect(asked.at(-1)!.text).toContain('Do not do what was to come next');

  await register(hidden, { items: [xs[0]!.no], until: 'ready', next: 'x' });
  const deny = await withWorkspaceTx(b.db, S, (tx, ctx) =>
    insertRow(tx, ctx, roleBindings, {
      userId: S.userId,
      permissionKey: 'core:tickets:view',
      scopeType: 'project',
      scopeId: S.projectId,
      effect: 'deny',
    }),
  );
  expect(await toldBy(hidden, 1)).toEqual([['broken']]);
  await b.su.query('update role_bindings set deleted_at = now() where id = $1', [deny.id]);
}, 60_000);

it('卡住了接着等；到期说现在各到哪了', async () => {
  const m = await talk();
  const [x, y] = await three();
  await register(m, { items: [x!.no, y!.no], until: 'ready', next: 'x' });
  await x!.move('needs_help');
  await quiet(m, 0);
  await x!.move('in_review');
  await b.su.query(`update commitments set due_at = now() where session_id = $1`, [m]);
  expect(await toldBy(m, 1)).toEqual([['expired', 'ready a', 'working b']]);
  await quiet(m, 1);
}, 60_000);

it('到点提醒；没到不说', async () => {
  const m = await talk();
  await register(m, { at: new Date(Date.now() + 3_600_000).toISOString(), next: '提醒他回客户' });
  expect((await waits(m)).items).toMatchObject([{ until: null, count: 0 }]);
  await quiet(m, 0);
  await b.su.query(`update commitments set due_at = now() where session_id = $1`, [m]);
  expect(await toldBy(m, 1)).toEqual([['met']]);
  expect(asked.at(-1)!.text).toContain('"提醒他回客户"');
}, 60_000);

it('取消以后不说，说一声、点按钮都行；别人看不到也取消不了；对话删了不再等', async () => {
  const m = await talk();
  const [x] = await three();
  for (const next of ['发测试', '回客户'])
    await register(m, { items: [x!.no], until: 'ready', next });
  const [first] = (await waits(m)).items;
  const url = `/ai/waits/${first!.id}`;
  expect((await b.call(S, S.viewer, 'GET', `/ai/sessions/${m}/waits`)).status).toBe(404);
  expect((await b.call(S, S.viewer, 'DELETE', url)).status).toBe(404);
  expect((await b.call(S, S.userId, 'DELETE', url)).status).toBe(204);
  expect((await b.call(S, S.userId, 'DELETE', url)).status).toBe(404);
  expect(await say(m, doing('colleague.cancel_wait', { wait: '回客户' }))).toContain('Done: ');
  await x!.move('in_review');
  await quiet(m, 0);
  expect(await statuses(m)).toEqual(['cancelled', 'cancelled']);

  const gone = await talk();
  await register(gone, { items: [x!.no], until: 'usable', next: 'x' });
  await b.su.query('update ai_sessions set deleted_at = now() where id = $1', [gone]);
  await scan();
  expect(await statuses(gone)).toEqual(['cancelled']);
}, 60_000);

it('超过条数、超过 7 天、时间过了、写得不对、看不到的单子，都不收', async () => {
  const m = await talk();
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const no = async (args: object) =>
    /Not done: ([a-z_.]+)\./.exec(await register(m, { next: 'x', ...args }))?.[1];
  const [x] = await three();
  const items = [x!.no];
  expect(await no({ at: inHours(169) })).toBe('wait.too_long');
  expect(await no({ items, until: 'ready', due_at: inHours(169) })).toBe('wait.too_long');
  expect(await no({ at: inHours(-1) })).toBe('wait.past');
  expect(await no({ items, until: 'ready', at: inHours(1) })).toBe('action.bad_args');
  expect(await no({ items })).toBe('action.bad_args');
  expect(await no({})).toBe('action.bad_args');
  expect(await no({ items: ['M-9999'], until: 'ready' })).toBe('ticket.not_found');
  await b.su.query(
    `insert into commitments (workspace_id, session_id, kind, target, next, due_at)
     select $1, $2, 'time', '{}', 'x', now() + interval '1 day' from generate_series(1, 10)`,
    [S.workspaceId, m],
  );
  expect(await no({ at: inHours(1) })).toBe('wait.too_many');
}, 60_000);

it('没有单号的任务只能等做完；给单子开的任务，看任务做完没有', async () => {
  const m = await talk();
  const x = await ticket('with a task');
  await say(m, { name: 'start_task', args: { title: 'Look at logs', goal: 'g' } } as never);
  await say(m, { name: 'start_task', args: { title: 'T', goal: 'g', ticket: x.no } } as never);
  expect(await register(m, { items: ['Look at logs'], until: 'usable', next: 'x' })).toContain(
    'Not done: wait.no_release.',
  );
  await register(m, { items: ['Look at logs', x.no], until: 'ready', next: 'x' });
  const { rows } = await b.su.query(
    `select jsonb_path_query_array(target, '$.refs[*].type') as types from commitments where session_id = $1`,
    [m],
  );
  expect(rows).toEqual([{ types: ['task', 'task'] }]);
  await b.su.query(
    `update ai_tasks set status = 'done' where id in
       (select ref_id from ai_opened_items where session_id = $1)`,
    [m],
  );
  await b.until('met', async () => {
    await scan();
    return (await told(m)).at(-1)?.[0] === 'met';
  });
  expect((await told(m)).at(-1)).toEqual(['met', 'done Look at logs', 'done with a task']);
  await settled(m, 'told');
}, 60_000);

it('扫到一半失败，还在等；重来说一次', async () => {
  const m = await talk();
  const [x] = await three();
  await register(m, { items: [x!.no], until: 'ready', next: 'x' });
  await x!.move('in_review');
  await b.su.query(`create function test_no() returns trigger language plpgsql as
    $$ begin raise exception 'test: crashed'; end $$;
    create trigger test_no before insert on ai_inbox for each row execute function test_no()`);
  const failed: unknown[] = [];
  await scan((e) => failed.push(e));
  await b.su.query('drop trigger test_no on ai_inbox');
  expect(failed).toHaveLength(1);
  expect(await statuses(m)).toEqual(['waiting']);
  await toldBy(m, 1);
  await quiet(m, 1);
}, 60_000);

it('都通过了再发测试：齐了出确认卡，没点就没发；卡没答时不插别的', async () => {
  const m = await talk();
  const [first, second] = [...S.items.keys()];
  const set = (no: string, status: string) =>
    b.su.query('update tickets set status = $2 where id = $1', [S.items.get(no), status]);
  await set(second!, 'in_review');
  await register(m, { items: [first, second], until: 'approved', next: `把 ${first} 发测试` });
  await quiet(m, 0);
  onReport.script = { calls: [[doing('release.to_test', { item: first })]], say: 'told' };
  await set(second!, 'approved');
  await scan();
  const card = await b.until('a card', async () => (await read(m)).approvals[0]);
  onReport.script = { calls: [], say: 'told' };
  const released = async () =>
    (
      await b.su.query(
        `select 1 from action_runs where workspace_id = $1 and action = 'release.to_test'`,
        [S.workspaceId],
      )
    ).rowCount;
  expect(card.description).toContain(first);
  expect(await released()).toBe(0);

  await b.su.query(
    `insert into commitments (workspace_id, session_id, kind, target, next, due_at)
     values ($1, $2, 'time', '{}', 'later', now())`,
    [S.workspaceId, m],
  );
  await quiet(m, 1);
  expect((await read(m)).approvals.map((c) => c.id)).toEqual([card.id]);
  await decideAiCard(b.db, S, card.id, { decision: 'denied' }, 'pc', b.waker);
  await settled(m, 'told');
  expect(await toldBy(m, 2)).toHaveLength(2);
  expect(await released()).toBe(0);
}, 60_000);
