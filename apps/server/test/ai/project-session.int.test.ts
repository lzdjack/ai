// 项目对话（docs/10 §17.16 第 1～6 条、第 45 条）：一个人在一个项目里只有一段，别人读不到；每次都按现在的权限看，
// 离开了就没有这段对话，回来了还在。
import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { PROJECT_RULES } from '../../src/ai/role-rules.ts';
import { listAiSessions } from '../../src/service/ai-colleague-service.ts';
import { seedSpace, type Space } from '../fixtures.ts';
import { asked } from './model.ts';
import { projectBench, type ProjectBench } from './project-bench.ts';

let b: ProjectBench;
let S: Space;
let P: Space;
let other: string;
beforeAll(async () => {
  b = await projectBench('projtalk');
  ({ S, P, other } = b);
});
afterEach(() => expect(b.errors.splice(0).slice(0, 3)).toEqual([]));
afterAll(() => b.stop());

const listed = async (who: Space) =>
  (await listAiSessions(b.db, who)).items.filter((x) => x.kind === 'project');

it('同一个人同时打开同一个项目只有一段；两个人各一段，互相读不到；别的空间读不到', async () => {
  const both = await Promise.all([b.open(S), b.open(S), b.open(S)]);
  expect(both.map((x) => x.status)).toEqual([200, 200, 200]);
  expect(new Set(both.map((x) => x.id)).size).toBe(1);
  const mine = both[0].id;
  expect(await listed(S)).toMatchObject([
    { id: mine, title: '考勤', project: { id: S.projectId, name: '考勤' } },
  ]);
  const theirs = (await b.open(P)).id;
  expect(theirs).not.toBe(mine);
  await expect(b.read(P, mine)).rejects.toMatchObject({ code: 'common.not_found' });
  await expect(b.read(S, theirs)).rejects.toMatchObject({
    code: 'common.not_found',
  });
  const far = await seedSpace(b.db, 'projtalk-far');
  await expect(b.read(far, mine)).rejects.toMatchObject({
    code: 'common.not_found',
  });
  // 别的空间的、没权限的、不存在的，说同一句话
  const no = [await b.open(far), await b.open(P, other), await b.open(P, crypto.randomUUID())];
  expect(no.map((x) => x.status)).toEqual([404, 404, 404]);
  expect(new Set(no.map((x) => (x.body as { code: string }).code)).size).toBe(1);
});

it('离开项目：列表里没有、读不到、说不了，正在答的停下；再加回来还是原来那段', async () => {
  const { id } = await b.open(P);
  await b.say(P, id, { calls: [], say: 'hello' });
  await b.settled(P, id, 'hello');
  await b.say(P, id, { calls: [['slow'], ['lookup']], say: 'never said' });
  await b.until('the tool to run', async () => {
    const { rows } = await b.su.query(
      "select 1 from ai_outlet_claims where session_id = $1 and tool_name = 'slow'",
      [id],
    );
    return rows.length > 0;
  });
  await b.leave();
  expect(await listed(P)).toEqual([]);
  expect((await b.open(P)).status).toBe(404);
  await expect(b.read(P, id)).rejects.toMatchObject({ code: 'common.not_found' });
  await expect(b.say(P, id, { calls: [], say: 'x' })).rejects.toMatchObject({
    code: 'common.not_found',
  });
  b.release();
  await b.until('the turn to stop', async () => {
    const { rows } = await b.su.query(
      `select d.lease_owner from ai_durable_sessions d join ai_sessions s on s.durable_session_id = d.id
        where s.id = $1 and d.lease_owner is null`,
      [id],
    );
    return rows.length > 0;
  });
  await b.join();
  expect((await b.open(P)).id).toBe(id);
  const d = await b.read(P, id);
  expect(d.turn).toBeNull();
  expect(d.items.map((x) => x.text)).toContain('hello');
  expect(d.items.map((x) => x.text)).not.toContain('never said');
  const { rows } = await b.su.query(
    "select tool from test_effects where session_id = $1 and tool = 'lookup'",
    [id],
  );
  expect(rows).toEqual([]);
});

it('离开项目：登记的等待取消；项目删了先放着，恢复以后还在', async () => {
  const { id } = await b.open(P);
  const waiting = async () => {
    await b.su.query(
      `insert into commitments (workspace_id, session_id, kind, next, target, due_at)
       values ($1, $2, 'time', '接着做', '{}', now() + interval '1 day')`,
      [S.workspaceId, id],
    );
  };
  const states = async () =>
    (
      await b.su.query('select status from commitments where session_id = $1 order by created_at', [
        id,
      ])
    ).rows;
  await b.su.query('delete from commitments where session_id = $1', [id]);
  await waiting();
  await b.su.query('update projects set deleted_at = now() where id = $1', [S.projectId]);
  expect(await listed(P)).toEqual([]);
  await b.scan();
  expect(await states()).toEqual([{ status: 'waiting' }]);
  await b.su.query('update projects set deleted_at = null where id = $1', [S.projectId]);
  expect(await listed(P)).toMatchObject([{ id }]);
  await b.leave();
  await b.scan();
  expect(await states()).toEqual([{ status: 'cancelled' }]);
  await b.join();
});

it('在项目对话里提问题、开任务不用说项目，就是这个项目；别的项目的单子在这里开不了任务', async () => {
  const { id } = await b.open(S, other);
  await b.say(S, id, {
    calls: [
      [{ name: 'new_ticket', args: { text: '工资条金额不对' } }],
      [{ name: 'start_task', args: { title: '看看日志', goal: '找原因' } }],
    ],
    say: 'both',
  });
  await b.settled(S, id, 'both');
  const { rows: made } = await b.su.query(
    `select r.status, t.project_id from ticket_requests r left join tickets t on t.id = r.ticket_id
      where r.text = '工资条金额不对'`,
  );
  expect(made).toEqual([{ status: 'ticketed', project_id: other }]);
  const { rows: tasks } = await b.su.query(
    'select project_id, work_item_id from ai_tasks where work_item_id is null',
  );
  expect(tasks).toEqual([{ project_id: other, work_item_id: null }]);

  await b.su.query(
    `insert into tickets (workspace_id, project_id, title, status, seq_no, current_round)
     values ($1, $2, '考勤的单', 'pending', 900, 1)`,
    [S.workspaceId, S.projectId],
  );
  const { rows } = await b.su.query("select no from tickets where title = '考勤的单'");
  await b.say(S, id, {
    calls: [[{ name: 'start_task', args: { title: '修它', goal: '修它', ticket: rows[0].no } }]],
    say: 'no',
  });
  await b.settled(S, id, 'no');
  expect(asked.at(-1)!.messages.join('\n')).toContain('task.other_project');
});

it('带给 AI 的：这个项目的和全团队的知识，别的项目的不带；五条做法都在', async () => {
  for (const [project, text] of [
    [S.projectId, '考勤的导出都走队列'],
    [other, '薪酬的金额用分存'],
    [null, '提交信息写中文'],
  ])
    await b.su.query(
      `insert into shared_lessons (workspace_id, project_id, text, status, proposed_by, source, source_trust)
       values ($1, $2, $3, 'active', $4, 'chat', 'trusted')`,
      [S.workspaceId, project, text, S.userId],
    );
  const { id } = await b.open(S);
  await b.say(S, id, { calls: [], say: 'known' });
  await b.settled(S, id, 'known');
  const heard = asked.at(-1)!.messages.join('\n');
  expect(heard).toContain('考勤的导出都走队列');
  expect(heard).toContain('提交信息写中文');
  expect(heard).not.toContain('薪酬的金额用分存');
  for (const r of PROJECT_RULES) expect(heard).toContain(r.text);
});
