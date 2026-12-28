// 不打开页面，只说话，从新建走到发正式（docs/10 §1.5 第 1 条）
import crypto from 'node:crypto';
import { expect, it } from 'vitest';
import { ACTIONS } from '../../src/actions/index.ts';
import { useBench } from './action-checks.ts';
import { fromReportToProduction } from './action-walk.ts';

const bench = useBench();

it('不打开页面，只说话，一个 Bug 从新建走到发正式；每一步都记着是说话来的', async () => {
  const { steps, runs } = await fromReportToProduction(bench());
  expect(steps.map((x) => [x.action, x.refused, x.release])).toEqual([
    ['request.new', null, null],
    ['item.approve', null, 'test_mr_trial'],
    ['release.approve_merge', null, 'test_mr_merge'],
    ['release.retest', null, 'prod_request'],
    ['release.to_production', null, 'main_mr_trial'],
    ['release.approve_merge', null, 'main_mr_merge'],
  ]);
  expect(runs.map((r) => [r.action, r.client_source, r.words])).toEqual(
    steps.map((x) => [x.action, 'ai', true]),
  );
}, 60_000);

const action = (id: string) => ACTIONS.find((a) => a.id === id)!;
const M8 = { item: 'M-8' };

it('合并请求的卡出来以后又推了新代码：点了也不合，要重新看', async () => {
  const b = bench();
  const a = action('release.approve_merge');
  const s = await b.demoSpace(a);
  const card = await b.cardFor(s, a, M8);
  await b.su.query(`update merge_requests set head_sha = repeat('c', 40) where workspace_id = $1`, [
    s.workspaceId,
  ]);
  const r = await b.rerun(s, a, M8, crypto.randomUUID(), 'found', card);
  expect(r.text).toContain('action.card_changed');
  expect(await b.runs(s)).toEqual([]);
});

it('发正式：每一种不能发的情况都说得出原因；出了卡以后才变成不能发的，点了也不发', async () => {
  const b = bench();
  const a = action('release.to_production');
  for (const [sql, why] of [
    // 审核又改成不通过
    [`update reviews set result = 'rejected' where workspace_id = $1`, 'delivery.prod_gates_open'],
    // 复测又改成不通过
    [
      `update test_records set result = 'rejected' where workspace_id = $1`,
      'delivery.prod_gates_open',
    ],
    // 有人先点了
    [
      `update node_runs set status = 'done' where workspace_id = $1 and node_key = 'prod_request'`,
      'delivery.prod_not_ready',
    ],
    // 这次发布停掉了
    [
      `update flow_instances set status = 'cancelled' where workspace_id = $1`,
      'delivery.not_running',
    ],
  ] as const) {
    const s = await b.demoSpace(a);
    const card = await b.cardFor(s, a, M8);
    await b.su.query(sql, [s.workspaceId]);
    const late = await b.rerun(s, a, M8, crypto.randomUUID(), 'found', card);
    expect(/^Not done: ([a-z0-9_.]+)\./.exec(late.text)?.[1], sql).toBe(why);
    expect(await b.talk(s, s.userId, a, M8).catch(String), sql).toBe(why);
    expect(await b.runs(s)).toEqual([]);
  }
}, 60_000);
