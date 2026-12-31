// 故意弄断、两边同时改（docs/10 §13.4、§14.4）：点按钮的时候数据库断了；两个人同时点一个按钮；同时改同一处、改不同处；
// AI 要改的刚刚被人改过。测试和 pnpm ai:try 都用它。程序停掉、冻住、换新版的在 chaos.int.test.ts、drive.int.test.ts，
// 模型断的在 models.int.test.ts，断网重连的在 colleague.int.test.ts。
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ApiError, OrgUnitList, SkillDetail, SkillList } from '@cloudcraft/core-protocol';
import { ACTIONS } from '../../src/actions/index.ts';
import { DO_ACTION } from '../../src/ai/action-names.ts';
import { readAiSession } from '../../src/service/ai-colleague-service.ts';
import type { ActionBench, DemoSpace } from './action-bench.ts';
import { asked, type Script } from './model.ts';

/** 应该怎样，哪里不对；空的就是对的 */
export type Checked = [what: string, wrong: string[]];
const same = (got: unknown, want: unknown): string[] =>
  isDeepStrictEqual(got, want)
    ? []
    : [`应该是 ${JSON.stringify(want)}，现在是 ${JSON.stringify(got)}`];

const action = (id: string) => ACTIONS.find((a) => a.id === id)!;
const codeOf = (r: { body: unknown }) => (r.body as ApiError).code;
const severity = (item: string, value: string) => ({ item, field: 'severity', value });

/** 另一个什么都能做的人 */
async function teammate(b: ActionBench, s: DemoSpace, name: string): Promise<string> {
  const { rows } = await b.su.query<{ id: string }>(
    'insert into users (email, display_name) values ($1, $2) returning id',
    [`${crypto.randomUUID()}@test.local`, name],
  );
  const id = rows[0]!.id;
  await b.su.query('insert into workspace_members (workspace_id, user_id) values ($1, $2)', [
    s.workspaceId,
    id,
  ]);
  await b.su.query(
    `insert into role_bindings (workspace_id, user_id, role_id, scope_type, scope_id)
     select workspace_id, $2, role_id, scope_type, scope_id from role_bindings
      where workspace_id = $1 and user_id = $3 and role_id is not null and deleted_at is null`,
    [s.workspaceId, id, s.userId],
  );
  return id;
}

/** 占住一张单：动它的都停在这里等；`blocked` 等到有人停在这里，给出那条数据库连接 */
async function hold(b: ActionBench, s: DemoSpace, no: string) {
  const c = await b.su.connect();
  const { rows: me } = await c.query<{ pid: number }>('select pg_backend_pid() as pid');
  await c.query('begin');
  await c.query('select 1 from tickets where id = $1 for update', [s.items.get(no)]);
  return {
    blocked: () =>
      b.until(`someone at ${no}`, async () => {
        const { rows } = await b.su.query<{ pid: number }>(
          `select pid from pg_stat_activity
            where datname = current_database() and $1 = any(pg_blocking_pids(pid))`,
          [me[0]!.pid],
        );
        return rows[0]?.pid;
      }),
    async free() {
      await c.query('rollback');
      c.release();
    },
  };
}

/** 点按钮的时候数据库断了：说没做成；恢复以后同一次点击再送，只有一份结果 */
async function databaseCut(b: ActionBench): Promise<Checked[]> {
  const a = action('item.change');
  const s = await b.demoSpace(a);
  const args = severity('M-8', 'P1');
  const key = crypto.randomUUID();
  const before = await b.nowOf(s, a);
  const held = await hold(b, s, 'M-8');
  const click = b.page(s, s.userId, a, args, { key });
  await b.su.query('select pg_terminate_backend($1)', [await held.blocked()]);
  await held.free();
  const cut = await click;
  const out: Checked[] = [
    ['点按钮的时候数据库断了：说没做成', same(cut.status, 500)],
    ['什么都没改，也没有记一次', same([await b.nowOf(s, a), await b.runs(s)], [before, []])],
  ];
  const again = await b.page(s, s.userId, a, args, { key });
  const third = await b.page(s, s.userId, a, args, { key });
  out.push(
    ['恢复以后再点，做成了', same([b.refusal(again), b.refusal(third)], [null, null])],
    ['再送几次都只有一份结果', same((await b.runs(s)).length, 1)],
  );
  return out;
}

/** 两个人同时点同一个按钮：只算先到的，后到的看到是谁点过了 */
async function samePress(b: ActionBench): Promise<Checked[]> {
  const a = action('item.adopt');
  const s = await b.demoSpace(a);
  const args = a.examples[0]!.args as Record<string, unknown>;
  const names = new Map([
    [await teammate(b, s, '赵一'), '赵一'],
    [await teammate(b, s, '钱二'), '钱二'],
  ]);
  const both = await Promise.all(
    [...names.keys()].map(async (who) => ({ who, r: await b.page(s, who, a, args) })),
  );
  const [first, late] = [true, false].map((ok) => both.find((x) => !b.refusal(x.r) === ok));
  const no = late?.r.body as ApiError | undefined;
  return [
    ['两个人同时点同一个按钮：只算一次', same((await b.runs(s)).length, 1)],
    ['一个做成了，一个没做', same([!!first, late?.r.status], [true, 409])],
    [
      `后到的看到：${no?.message}`,
      no?.message.includes(names.get(first?.who ?? '') ?? '没有人') ? [] : ['没说是谁'],
    ],
  ];
}

/** 两个人打开了同一个部门：改不同处都留下，改同一处先停下来，看过两边再选 */
async function bothEdit(b: ActionBench): Promise<Checked[]> {
  const s = await b.demoSpace();
  const mate = await teammate(b, s, '孙三');
  const made = await b.call(s, s.userId, 'POST', '/org-units', {
    key: crypto.randomUUID(),
    body: { name: '前端组' },
  });
  const { id } = made.body as { id: string };
  const unit = async () => {
    const { body } = await b.call(s, s.userId, 'GET', '/org-units');
    const u = (body as OrgUnitList).items.find((x) => x.id === id)!;
    return { rev: u.rev, name: u.name, lead: u.lead_user_id };
  };
  const edit = (who: string, body: object, over?: number) =>
    b.call(s, who, 'PATCH', `/org-units/${id}`, {
      key: crypto.randomUUID(),
      body,
      ...(over === undefined ? {} : { over }),
    });
  const { rev } = await unit();
  const one = await edit(mate, { rev, name: '前端一组' });
  const two = await edit(s.userId, { rev, lead_user_id: s.userId });
  const after = await unit();
  const clash = await edit(s.userId, { rev, name: '前端平台组' });
  const { data } = clash.body as { data?: Record<string, unknown> };
  const kept = (await unit()).name;
  const mine = await edit(s.userId, { rev, name: '前端平台组' }, Number(data?.rev));
  return [
    [
      '一个改名字，一个改负责人：两个都留下',
      same(
        [b.refusal(one), b.refusal(two), after.name, after.lead],
        [null, null, '前端一组', s.userId],
      ),
    ],
    [
      '两个人都改了名字：后来的先不改，说清楚谁改的、两边各是什么',
      same(
        [clash.status, codeOf(clash), data?.by, data?.fields, kept],
        [
          409,
          'common.rev_conflict',
          '孙三',
          [{ field: 'name', now: '前端一组', mine: '前端平台组' }],
          '前端一组',
        ],
      ),
    ],
    [
      '看过以后选「改成我写的」：改了，负责人还在',
      same(
        [b.refusal(mine), (await unit()).name, (await unit()).lead],
        [null, '前端平台组', s.userId],
      ),
    ],
  ];
}

/** Skill 的草稿：谁存的、几点存的每次都不一样，不算两个人改了同一处 */
async function bothWrite(b: ActionBench): Promise<Checked[]> {
  const s = await b.demoSpace(action('skills.edit_draft'));
  const mate = await teammate(b, s, '李四');
  const { items } = (await b.call(s, s.userId, 'GET', '/skills')).body as SkillList;
  const { id } = items.find((x) => x.name === '发版说明')!;
  const read = async () => (await b.call(s, s.userId, 'GET', `/skills/${id}`)).body as SkillDetail;
  const { rev, draft } = await read();
  const { name, description, body } = draft!;
  const save = (who: string, more: object) =>
    b.call(s, who, 'PUT', `/skills/${id}/draft`, {
      key: crypto.randomUUID(),
      body: { name, description, body, rev, ...more },
    });
  const one = await save(mate, { description: '要写发版说明时' });
  const two = await save(s.userId, { body: '# 发版说明\n一条一行。' });
  const now = (await read()).draft!;
  return [
    [
      '两个人改同一份 Skill 草稿的不同处：两个都留下',
      same(
        [b.refusal(one), b.refusal(two), now.description, now.body],
        [null, null, '要写发版说明时', '# 发版说明\n一条一行。'],
      ),
    ],
  ];
}

/** 说完话，AI 还没做到，别人先改了同一处：不盖掉，写「没有做」，把现在的样子告诉 AI */
async function justChanged(b: ActionBench): Promise<Checked[]> {
  const a = action('item.change');
  const s = await b.demoSpace(a);
  const mate = await teammate(b, s, '周五');
  const { rows } = await b.su.query<{ id: string }>(
    "select id from ai_sessions where workspace_id = $1 and owner_user_id = $2 and kind = 'main'",
    [s.workspaceId, s.userId],
  );
  const main = rows[0]!.id;
  const change = (no: string, value: string) => ({
    name: DO_ACTION,
    args: { action: a.id, arguments: severity(no, value) } as never,
  });
  const script: Script = {
    calls: [[change('M-12', 'P0')], [change('M-8', 'P0')]],
    say: '改了一张',
  };
  const heard = asked.length;
  // AI 正停在前一张上的时候，别人改了后一张
  const held = await hold(b, s, 'M-12');
  const said = await b.call(s, s.userId, 'POST', '/ai/commands', {
    body: {
      type: 'send',
      mode: 'auto',
      session_id: main,
      text: JSON.stringify(script),
      client_msg_id: crypto.randomUUID(),
    },
  });
  if (b.refusal(said)) throw new Error(`the words were not taken: ${JSON.stringify(said)}`);
  await held.blocked();
  const other = await b.page(s, mate, a, severity('M-8', 'P1'));
  await held.free();
  const items = await b.until('the answer', async () => {
    const d = await readAiSession(b.db, { userId: s.userId, workspaceId: s.workspaceId }, main, {});
    return !d.turn && d.items.some((x) => x.text === '改了一张') && d.items;
  });
  const { rows: now } = await b.su.query<{ priority: string }>(
    'select priority from tickets where id = any($1) order by seq_no',
    [[s.items.get('M-8'), s.items.get('M-12')]],
  );
  const { rows: pushed } = await b.su.query<{ by_ai: boolean }>(
    `select by_ai from (
       select distinct on (entity_id) entity_id, by_ai from change_stream
        where entity = 'ticket' and entity_id = any($1) order by entity_id, entity_rev desc) last
      order by by_ai`,
    [[s.items.get('M-8'), s.items.get('M-12')]],
  );
  const told = asked.slice(heard).at(-1)?.messages.at(-1) ?? '';
  return [
    ['别人先改好了', same(b.refusal(other), null)],
    [
      'AI 要改的刚刚被人改过：没有盖掉；没人动过的那张照样改了',
      same(
        now.map((x) => x.priority),
        ['P1', 'P0'],
      ),
    ],
    [
      '推给页面的变更说得出哪些是 AI 改的',
      same(
        pushed.map((x) => x.by_ai),
        [false, true],
      ),
    ],
    [
      '对话里一张写做成了，一张写没有做',
      same(
        items.flatMap((x) => (x.tool ? [x.tool.outcome] : [])),
        ['done', 'not_run'],
      ),
    ],
    [
      'AI 知道是谁改的、现在是什么，要先问人',
      told.includes('set by 周五') && told.includes('"P1"') && told.includes('Nothing was changed')
        ? []
        : [told],
    ],
  ];
}

export const BROKEN: Record<string, (b: ActionBench) => Promise<Checked[]>> = {
  点按钮的时候数据库断了: databaseCut,
  两个人同时点同一个按钮: samePress,
  两个人改同一个部门: bothEdit,
  两个人改同一份草稿: bothWrite,
  'AI 要改的刚刚被人改过': justChanged,
};
