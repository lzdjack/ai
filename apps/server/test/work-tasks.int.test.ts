// 统一任务列表里没有单号的那几样（docs/10 §17.16 第 18～22、27 条）：自己开的任务、它拆出来的、还不知道放哪个项目的问题，
// 还有每个项目几件在等、一万张单时多快。工作进程是正式代码，模型是假的。
import type { ProjectRow, WorkDetail, WorkList, WorkRow } from '@cloudcraft/core-protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { withWorkspaceTx } from '../src/db/client.ts';
import { connectors, ticketRequests } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { projectBench, type ProjectBench } from './ai/project-bench.ts';
import type { Space } from './fixtures.ts';
import { newTicket } from './new-ticket.ts';

let b: ProjectBench;
beforeAll(async () => {
  b = await projectBench('work');
}, 60_000);
afterEach(() => expect(b.errors.splice(0).slice(0, 3)).toEqual([]));
afterAll(() => b?.stop());

async function call(who: Space, url: string, body?: object) {
  const r = await b.server.inject({
    method: body ? 'POST' : 'GET',
    url: `/v1/workspaces/${who.workspaceId}${url}`,
    headers: { ...b.headers(who), 'idempotency-key': crypto.randomUUID() },
    ...(body ? { payload: body } : {}),
  });
  return { status: r.statusCode, body: r.json() as unknown };
}
async function get<T>(who: Space, url: string): Promise<T> {
  const r = await call(who, url);
  if (r.status !== 200) throw new Error(`${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const list = (who: Space, q = '') => get<WorkList>(who, `/work${q}`);
const at = (x: WorkRow) => `${x.group} ${x.line.key.replace('work.line.', '')}`;
const rows = async (who: Space, q = '') =>
  (await list(who, q)).items.map((x) => `${x.ref.type} ${x.title}: ${at(x)}`);

const ask = (question: string) => [
  { name: 'ask_person', args: { question, options: ['要', '不要'], blocked: 'only_person' } },
];

describe('没有单号的任务', () => {
  let here: string;
  let task: WorkRow;

  it('自己在项目对话里开的只有自己看得到；做完了没留问题，等他看', async () => {
    here = (await b.open(b.S)).id;
    await b.say(b.S, here, {
      calls: [[{ name: 'start_task', args: { title: '看看日志', goal: '找原因' } }]],
      say: '开了',
    });
    await b.settled(b.S, here, '开了');
    [task] = (await b.until('done', async () => {
      const { items } = await list(b.S);
      return items.length === 1 && items[0]!.group === 'needs_you' && items;
    })) as [WorkRow];
    expect(task).toMatchObject({
      ref: { type: 'task' },
      no: null,
      title: '看看日志',
      project: { id: b.S.projectId, name: '考勤' },
      fixer: { id: b.S.userId, me: true },
      line: { key: 'work.line.result' },
    });
    expect(await list(b.P)).toMatchObject({ items: [], counts: { needs_you: 0 } });
    expect((await call(b.P, `/work/task/${task.ref.id}`)).status).toBe(404);
  });

  const detail = () => get<WorkDetail>(b.S, `/work/task/${task.ref.id}`);

  it('拆出来的不单独成一行；它停下来问，主任务变成等你处理，答完回到做完，只说一次', async () => {
    const { session_id: session } = await detail();
    const part = (title: string) => ({ title, goal: `做${title}`, paths: [`src/${title}`] });
    await b.say(b.S, session!, {
      calls: [[{ name: 'split_task', args: { parts: [part('后端'), part('页面')] } }]],
      say: '拆了',
    });
    await b.settled(b.S, session!, '拆了');
    const kids = await b.until('both done', async () => {
      const d = await detail();
      return d.children.every((x) => x.state === 'done') && d.children;
    });
    expect(kids.map((x) => [x.name, x.answerable])).toEqual([
      ['后端', false],
      ['页面', false],
    ]);
    expect(await rows(b.S)).toEqual(['task 看看日志: needs_you result']);

    await b.say(b.S, kids[0]!.session_id, { calls: [ask('导出要表头吗？')], say: '问了' });
    const d = await b.until('the child asks', async () => {
      const x = await detail();
      return x.row.line.key === 'work.line.child_asking' && x;
    });
    expect([d.row.group, d.row.line.params, d.row.warn]).toEqual([
      'needs_you',
      { child: '后端' },
      true,
    ]);
    expect(d.children.map((x) => [x.state, x.answerable])).toEqual([
      ['asking', true],
      ['done', false],
    ]);
    // 一件算一件：角标不因为子任务多一件
    expect((await list(b.S)).counts.needs_you).toBe(1);
    const told = async () =>
      (await b.read(b.S, here)).items.flatMap((x) =>
        (x.report?.items ?? []).flatMap((i) => i.child ?? []),
      );
    await b.until('told', async () => {
      await b.scan();
      return (await told()).length > 0;
    });
    await b.scan();
    await b.scan();
    expect(await told()).toHaveLength(1);

    await b.say(b.S, kids[0]!.session_id, { calls: [['slow']], say: '好了' });
    await b.until('going', async () => (await rows(b.S))[0]?.includes(': going '));
    b.release();
    await b.settled(b.S, kids[0]!.session_id, '好了');
    // 拆出去的做完了，主任务自己还要再看一眼
    await b.until('done again', async () => (await rows(b.S))[0]?.endsWith(': needs_you result'));
  });

  it('它自己在问，写出问的那一句；那句话发到它的对话里', async () => {
    await b.say(b.S, here, {
      calls: [[{ name: 'start_task', args: { title: '看看样式', goal: '对一遍' } }]],
      say: '又开了',
    });
    await b.settled(b.S, here, '又开了');
    const { ref } = (await list(b.S)).items.find((x) => x.title === '看看样式')!;
    const read = () => get<WorkDetail>(b.S, `/work/task/${ref.id}`);
    const session = (await read()).session_id!;
    await b.say(b.S, session, { calls: [ask('保留旧按钮吗？')], say: '等你' });
    const d = await b.until('it asks', async () => {
      const x = await read();
      return x.row.line.key === 'work.line.asked' && x;
    });
    expect([d.row.line.params, d.say?.to, d.foot.action]).toEqual([
      { what: '保留旧按钮吗？' },
      { kind: 'task', id: session, ref: null },
      null,
    ]);
  });

  it('给有单号的开任务不多一行，在那张单上看得到', async () => {
    const t = await newTicket(b.db, b.S, { title: '补卡页点了没反应' });
    const before = (await list(b.S)).items.length;
    await b.say(b.S, here, {
      calls: [[{ name: 'start_task', args: { title: '修它', goal: '修它', ticket: t.no } }]],
      say: '修了',
    });
    await b.settled(b.S, here, '修了');
    await b.until('on the ticket', async () => {
      const d = await get<WorkDetail>(b.S, `/work/ticket/${t.id}`);
      return d.session_id && d.row.group === 'needs_you';
    });
    expect((await list(b.S)).items).toHaveLength(before);
  });

  it('每个项目几件在等，和列表数的一样；看不到的项目不列', async () => {
    const { items } = await get<{ items: ProjectRow[] }>(b.S, '/projects');
    const { counts } = await list(b.S);
    expect(items.map((x) => [x.name, x.needs_you])).toEqual([
      ['考勤', counts.needs_you],
      ['薪酬', 0],
    ]);
    expect(items[0]!.people).toMatchObject({ total: 2 });
    const his = await get<{ items: ProjectRow[] }>(b.P, '/projects');
    expect(his.items.map((x) => [x.name, x.needs_you])).toEqual([['考勤', 0]]);
  });
});

describe('还不知道放哪个项目的', () => {
  /** 收来的一条，没说给谁：能管项目的都看得到 */
  const collected = (text: string) =>
    withWorkspaceTx(b.db, b.S, async (tx, ctx) =>
      insertRow(tx, ctx, ticketRequests, {
        origin: 'collect',
        connectorId: (
          await insertRow(tx, ctx, connectors, {
            name: text,
            pluginId: 'test.tracker',
            category: 'issue',
          })
        ).id,
        externalId: text,
        deliveryKey: text,
        item: {
          external_id: text,
          delivery_key: text,
          key: 'OKR-7',
          title: text,
          url: null,
          entered_at: null,
          still_in_target: true,
          priority_raw: null,
          env_raw: null,
          fixers: [],
          testers: [],
          matched: [],
          snapshot: { reporter: '小李', body: '看不出来', attachments: [], comments: [] },
        },
        text,
        status: 'waiting',
        reason: 'not_found',
      }),
    );

  it('两个人同时选：只放一次，后选的那个说是谁放到了哪', async () => {
    const r = await collected('报表导出乱码');
    // P 也能管项目、能在「考勤」里建单
    await b.su.query(
      `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
       select workspace_id, $2, permission_key, scope_type, scope_id from role_bindings
        where user_id = $1 and permission_key is not null on conflict do nothing`,
      [b.S.userId, b.P.userId],
    );
    await b.su.query(
      `insert into role_bindings (workspace_id, user_id, role_id, scope_type, scope_id)
       select workspace_id, $2, role_id, scope_type, scope_id from role_bindings
        where user_id = $1 and role_id is not null on conflict do nothing`,
      [b.S.userId, b.P.userId],
    );
    for (const who of [b.S, b.P]) {
      const x = (await list(who)).items.find((i) => i.ref.id === r.id)!;
      expect([at(x), x.project, x.by]).toEqual(['needs_you place', null, '小李']);
      expect(x.places!.map((p) => p.name).sort()).toEqual(['考勤', '薪酬']);
    }
    const choose = (who: Space, place: string) =>
      call(who, `/requests/${r.id}/answer`, { place, rev: r.rev });
    const two = await Promise.all([choose(b.S, b.S.projectId), choose(b.P, b.other)]);
    expect(two.map((x) => x.status).sort()).toEqual([200, 409]);
    const won = two[0].status === 200 ? '考勤' : '薪酬';
    expect(two.find((x) => x.status === 409)!.body).toMatchObject({
      code: 'place.taken',
      message: expect.stringContaining(`已经放到「${won}」了`),
    });
    const made = await b.su.query(
      "select count(*)::int as n from tickets where title = '报表导出乱码'",
    );
    expect(made.rows).toEqual([{ n: 1 }]);
  });

  it('按项目看时不在里面；看不到任何能放的地方也照样列出来', async () => {
    const r = await collected('不知道是哪');
    const ids = async (q: string) => (await list(b.S, q)).items.map((x) => x.ref.id);
    expect(await ids('')).toContain(r.id);
    expect(await ids(`?project=${b.S.projectId}`)).not.toContain(r.id);
  });
});

it('一万张单：列表第一页、角标都在 300 毫秒以内，翻页不漏不重', async () => {
  await b.su.query(
    `with t as (
       insert into tickets (workspace_id, project_id, title, status, close_reason, seq_no, current_round,
                            created_by, updated_at)
       select $1, $2, '第 ' || i || ' 张', s, case when s = 'done' then 'released' end, 1000 + i, 1, $3,
              now() - i * interval '1 minute'
         from generate_series(1, 10000) i,
              lateral (select (array['pending','fixing','in_review','needs_help','approved',
                                     'done','done','done','done','done'])[1 + i % 10] as s) x
       returning id, workspace_id, project_id, seq_no, status),
     r as (
       insert into rounds (workspace_id, project_id, ticket_id, round_no, cause, status)
       select workspace_id, project_id, id, 1, 'new',
              case status when 'pending' then 'queued' when 'fixing' then 'fixing'
                when 'needs_help' then 'needs_help' else 'delivered' end from t)
     insert into ticket_assignees (workspace_id, project_id, ticket_id, user_id)
     select workspace_id, project_id, id, $3 from t where seq_no % 50 < 10`,
    [b.S.workspaceId, b.other, b.S.userId],
  );
  await b.su.query('analyze tickets, rounds, ticket_assignees');
  // 机器上还有别的在跑：各读三遍，看最快的一遍
  const timed = async (read: () => Promise<unknown>) => {
    const ms: number[] = [];
    for (let i = 0; i < 3; i++) {
      const from = performance.now();
      await read();
      ms.push(performance.now() - from);
    }
    return Math.min(...ms);
  };
  for (const read of [() => list(b.S), () => list(b.S, '?scope=me'), () => get(b.S, '/projects')])
    expect(await timed(read)).toBeLessThan(300);
  const seen = new Set<string>();
  let [n, cursor] = [0, ''];
  do {
    const l = await list(b.S, `?project=${b.other}&group=needs_you&limit=100${cursor}`);
    for (const x of l.items) seen.add(x.ref.id);
    n += l.items.length;
    cursor = l.next_cursor ? `&cursor=${encodeURIComponent(l.next_cursor)}` : '';
  } while (cursor);
  const { counts } = await list(b.S, `?project=${b.other}`);
  expect([n, seen.size]).toEqual([counts.needs_you, counts.needs_you]);
});
