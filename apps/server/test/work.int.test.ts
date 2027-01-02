// 统一任务列表（docs/10 §17.16 第 18～27 条）：同一件事换个人看各在哪一组，角标就是「等你处理」那几行，列出来的按钮真的做得成。
// 单子怎么到那一步，用操作清单自动检查的演示空间。
import type { WorkDetail, WorkList, WorkMainAction, WorkRow } from '@cloudcraft/core-protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ACTIONS } from '../src/actions/index.ts';
import { actionBench, type ActionBench, type DemoSpace } from './ai/action-bench.ts';

let b: ActionBench;
beforeAll(async () => {
  b = await actionBench();
}, 60_000);
afterEach(() => expect(b.errors.splice(0).slice(0, 3)).toEqual([]));
afterAll(() => b?.stop());

async function get<T>(s: DemoSpace, as: string, url: string): Promise<T> {
  const r = await b.call(s, as, 'GET', url);
  if (r.status !== 200) throw new Error(`${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const list = (s: DemoSpace, as = s.userId, q = '') => get<WorkList>(s, as, `/work${q}`);
const one = (s: DemoSpace, id: string, as = s.userId, type = 'ticket') =>
  get<WorkDetail>(s, as, `/work/${type}/${id}`);
const row = (l: WorkList, id: string) => l.items.filter((x) => x.ref.id === id);
/** 一件在哪一组、第二行是哪一句 */
const at = (x: WorkRow) => `${x.group} ${x.line.key.replace('work.line.', '')}`;

const M1 = {
  'M-1': { title: '补卡页点了没反应', body: '点了没反应', state: 'in_review' },
} as const;

/** 有单号的能摆的那几个按钮；任务的两个另测 */
const BUTTONS = {
  'item.change': 'claim',
  'item.approve': 'review',
  'release.to_test': 'may_test',
  'release.approve_merge': 'merge_review',
  'release.retest': 'retest',
  'release.approve': 'approval',
  'release.merge_main': 'may_merge',
  'release.to_production': 'may_release',
  'release.retry': 'release_failed',
  'item.hand_in': 'taken',
} satisfies Partial<Record<WorkMainAction, string>>;

/** 交给 AI 检查要人自己填的 */
const HANDED_IN = { root_cause: '缓存没清', summary: '清一下', verification: '点过' };
const sql = (q: string, ...p: unknown[]) => b.su.query(q, p);

describe('一张单走到哪一步，该他做的人看到按钮，别人看到在等谁', () => {
  it.each(Object.entries(BUTTONS))('%s', async (id, line) => {
    const s = await b.demoSpace(undefined, M1, { of: id, items: ['M-1'] });
    const ticket = s.items.get('M-1')!;
    // 分诊完了，还没人修
    if (id === 'item.change')
      await sql(
        `with a as (delete from ticket_assignees where ticket_id = $1)
         update rounds set status = 'queued', queue_reason = 'waiting_owner' where ticket_id = $1`,
        ticket,
      );
    const d = await one(s, ticket);
    expect([at(d.row), d.foot.action]).toEqual([
      expect.stringMatching(new RegExp(`^needs_you ${line}`)),
      id,
    ]);
    // 只能看的人：看得到，不归他处理，也没有按钮
    const other = await one(s, ticket, s.viewer);
    expect([other.row.group, other.foot.action]).toEqual(['going', null]);
    // 一件只有一行，角标就是「等你处理」那几行
    for (const who of [s.userId, s.viewer]) {
      const l = await list(s, who);
      expect(row(l, ticket)).toEqual([(who === s.userId ? d : other).row]);
      expect(l.counts.needs_you).toBe(l.items.filter((x) => x.group === 'needs_you').length);
    }
    // 原样交回去，真的做得成；做完就不再是这个按钮
    const act = ACTIONS.find((a) => a.id === id)!;
    const filled = id === 'item.hand_in' ? HANDED_IN : {};
    expect(await b.asAi(s, act, { ...d.foot.args, ...filled }, 'pc_ui')).toBeNull();
    const after = await one(s, ticket);
    expect(after.foot.action).not.toBe(id);
  });

  it('发到正式环境就是已完成；原单还没确认的，要修的人先回去点一下', async () => {
    const s = await b.demoSpace(undefined, M1, { of: 'release.to_production', items: ['M-1'] });
    const ticket = s.items.get('M-1')!;
    await sql(
      `with f as (update flow_instances set status = 'done'
                   where ticket_id = $1 and kind = 'delivery' returning round_id)
       insert into release_tasks (workspace_id, project_id, seq_no, ticket_id, round_id, repo_id,
                                  environment_id, source_branch, status)
       select $2, $3, 99, $1, f.round_id, r.id, e.id, 'main', 'effective'
         from f, repos r, environments e
        where r.workspace_id = $2 and r.path = 'demo/web' and e.workspace_id = $2 and e.env_tier = 'production'`,
      ticket,
      s.workspaceId,
      s.projectId,
    );
    const over = await one(s, ticket);
    expect([at(over.row), over.foot.action, over.say?.hint.key]).toEqual([
      'done released',
      null,
      'work.say.after',
    ]);
    expect((await list(s)).counts).toMatchObject({ needs_you: 0, done: 1 });
    await sql(
      `insert into platform_confirms (workspace_id, project_id, ticket_id, connector_id, external_id)
       select $1, $2, $3, c.id, 'OKR-1' from connectors c where c.workspace_id = $1 limit 1`,
      s.workspaceId,
      s.projectId,
      ticket,
    );
    const open = await one(s, ticket);
    expect([at(open.row), open.foot]).toEqual([
      'needs_you confirm',
      { note: null, action: 'item.platform_done', args: { item: ticket, report: 'OKR-1' } },
    ]);
    expect(at((await one(s, ticket, s.viewer)).row)).toBe('going wait_confirm');
  });

  it('轮到他发、项目还没填发布参数：没有按钮，说差什么', async () => {
    const s = await b.demoSpace(undefined, M1, { of: 'release.to_test', items: ['M-1'] });
    await sql('delete from release_configs where workspace_id = $1', s.workspaceId);
    const d = await one(s, s.items.get('M-1')!);
    expect([at(d.row), d.foot]).toEqual([
      'needs_you may_test',
      {
        note: { key: 'error.delivery.no_release_config', params: { repo: 'demo/web' } },
        action: null,
        args: {},
      },
    ]);
  });
});

describe('四种人看同一张单', () => {
  it('复测的人要处理，修的人在等他；提的人只在问到他时要处理；看不到项目的人哪都没有', async () => {
    const s = await b.demoSpace(undefined, M1, { of: 'release.retest', items: ['M-1'] });
    const ticket = s.items.get('M-1')!;
    const [fixer, tester] = [s.userId, s.viewer];
    await sql(
      `with r as (update test_records set tester_id = $2 where workspace_id = $1)
       update flow_instances set plan = replace(plan::text, $3, $2::text)::jsonb
        where workspace_id = $1 and kind = 'delivery'`,
      s.workspaceId,
      tester,
      fixer,
    );
    const mine = await one(s, ticket, tester);
    expect([at(mine.row), mine.foot.action]).toEqual(['needs_you retest', 'release.retest']);
    const wait = await one(s, ticket, fixer);
    expect([at(wait.row), wait.foot.action, wait.foot.note]).toEqual([
      'going wait_retest',
      null,
      wait.row.line,
    ]);
    // 「和我有关」：复测的人没在修，也在里面
    expect(row(await list(s, tester, '?scope=me'), ticket)).toHaveLength(1);
    const gone = await b.call(s, s.outsider, 'GET', `/work/ticket/${ticket}`);
    expect([gone.status, gone.body]).toMatchObject([404, { code: 'work.not_found' }]);
    expect(await list(s, s.outsider)).toMatchObject({ items: [], counts: { going: 0, done: 0 } });
  });

  it('请提的人补充：提的人要处理，修的人那里说在等他', async () => {
    const s = await b.demoSpace(undefined, M1, { of: 'item.answer', items: ['M-1'] });
    const ticket = s.items.get('M-1')!;
    await sql('update tickets set created_by = $2 where id = $1', ticket, s.viewer);
    await sql(
      "update rounds set status = 'queued', queue_reason = null where ticket_id = $1",
      ticket,
    );
    expect([at((await one(s, ticket, s.viewer)).row), at((await one(s, ticket)).row)]).toEqual([
      'needs_you reply',
      'going wait_reply',
    ]);
  });

  it('等审核时问一句不打回，去项目对话里问；别人修的也只能问', async () => {
    const s = await b.demoSpace(undefined, M1);
    const ticket = s.items.get('M-1')!;
    const to = { kind: 'project', id: s.projectId, ref: { type: 'ticket', id: ticket } };
    expect([(await one(s, ticket)).say, (await one(s, ticket, s.viewer)).say]).toEqual([
      { to, hint: { key: 'work.say.wrong', params: {} } },
      { to, hint: { key: 'work.say.ask', params: {} } },
    ]);
  });
});
