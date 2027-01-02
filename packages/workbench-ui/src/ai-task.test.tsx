// 两件合成一件做以后，停掉的那件怎么说（docs/10 §17.13 第 32、35 条）：并到了哪、没合成为什么，不说「不做了」
import type { AiReport, AiReportItem, AiTaskSummary } from '@cloudcraft/core-protocol';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import {
  ReportCard,
  TaskHead,
  TaskLine,
  TaskStepList,
  progressOf,
  taskSub,
  TaskPlanBar,
  TaskPlanCard,
} from './ai-task.tsx';

const into = { no: 'M-12', title: '导出报表慢', ticket_id: 'k1', session_id: null };
const task = (x: Partial<AiTaskSummary>): AiTaskSummary => ({
  id: 't1',
  state: 'running',
  steps: [],
  plan: null,
  owner_name: '林某',
  work_item_id: null,
  parent_task_id: null,
  children: 0,
  started_at: '2027-01-01T00:00:00Z',
  last_activity_at: null,
  stopped_at: null,
  merged: null,
  merge_left: null,
  ...x,
});
const head = (x: AiTaskSummary) =>
  renderToStaticMarkup(
    <TaskHead
      title="按钮点不动"
      task={x}
      busy={false}
      onStop={() => {}}
      onGoOn={() => {}}
      onInto={() => {}}
    />,
  );

it('任务页：在保存代码时、并过去以后，说并到哪，没有停止和接着做', () => {
  for (const [state, word] of [
    ['running', 'aic.task.merging'],
    ['stopped', 'aic.task.merging'],
    ['cancelled', 'aic.task.merged'],
  ] as const) {
    const html = head(task({ state, merged: into, merge_left: 'own' }));
    for (const x of [word, 'aic.task.merged.open', 'merge.left.own']) expect(html).toContain(x);
    for (const x of ['aic.task.stop_btn', 'aic.task.go_on', `aic.task.state.${state}`])
      expect(html).not.toContain(x);
  }
  expect(taskSub(task({ state: 'cancelled', merged: into }), (k) => k)).toBe('aic.task.merged');
  // 停掉了，不再转圈
  expect(head(task({ state: 'cancelled', merged: into }))).not.toContain('aic-spin');
  expect(head(task({}))).toContain('aic.task.stop_btn');
});

it('回报：并走了的能点到留下的那件，没合成的说为什么', () => {
  const item = (x: Partial<AiReportItem>): AiReportItem => ({
    ref: { type: 'task', id: 'a' },
    no: null,
    title: '导出明细',
    state: 'dropped',
    ticket_id: null,
    session_id: null,
    ...x,
  });
  const html = (x: Partial<AiReportItem>) => {
    const report: AiReport = { items: [item(x)], wait: null };
    return renderToStaticMarkup(<ReportCard report={report} onTicket={() => {}} />);
  };
  const merged = html({ merged: into, left: 'task' });
  for (const x of ['<button', 'ai.report.merged', 'ai.report.left.task'])
    expect(merged).toContain(x);
  expect(merged).not.toContain('ai.report.dropped');
  expect(html({ state: 'working', not_merged: 'task.merge_closed' })).toContain(
    'ai.report.not_merged',
  );
  expect(html({})).toContain('ai.report.dropped');
});

it('步骤：没做完一步一行，都做完收成一行；对话里只占一行', () => {
  const t = (k: string) => k;
  const steps = [
    { title: '加导出按钮', state: 'done' as const, ms: 190_000 },
    { title: '导出的列', state: 'doing' as const, ms: null },
  ];
  const html = renderToStaticMarkup(<TaskStepList task={task({ steps })} />);
  for (const x of ['加导出按钮', '导出的列', 'aic.task.steps.ms', 'aic-spin'])
    expect(html).toContain(x);
  const done = steps.map((s) => ({ ...s, state: 'done' as const }));
  const over = renderToStaticMarkup(<TaskStepList task={task({ steps: done })} />);
  expect(over).toContain('aic.task.steps.done');
  // 点开才看每一步
  expect(over).toMatch(/^<details class="[^"]*"><summary>/);
  expect(renderToStaticMarkup(<TaskStepList task={task({})} />)).toBe('');
  expect(progressOf(task({ steps }), t)).toBe('aic.task.steps.at');
  expect(progressOf(task({ steps: done }), t)).toBe('aic.task.steps.done');
  expect(taskSub(task({ steps }), t)).toBe('aic.task.list.running');
  // 还没列步骤的只写状态
  expect(taskSub(task({}), t)).toBe('aic.task.state.running');
  const line = renderToStaticMarkup(<TaskLine title="审批单加导出" task={task({ steps })} />);
  for (const x of ['审批单加导出', 'aic.task.steps.at']) expect(line).toContain(x);
});

it('先写的计划：四块内容，空的不显示；写好了才有按钮；左栏和回报写等你点头', () => {
  const t = (k: string) => k;
  const plan = {
    version: 2,
    at: '2027-01-01T00:00:00Z',
    agreed: false,
    steps: ['表里加一列归档时间', '详情加归档'],
    not_doing: ['批量归档'],
    done_when: ['归档后列表里看不到'],
    touches: [{ where: '审批服务', what: '1 张表' }],
  };
  const html = renderToStaticMarkup(<TaskPlanCard plan={plan} />);
  for (const x of [...plan.steps, '批量归档', '归档后列表里看不到', 'aic.task.plan.touch'])
    expect(html).toContain(x);
  const less = renderToStaticMarkup(
    <TaskPlanCard plan={{ ...plan, not_doing: [], touches: [] }} />,
  );
  expect(less).not.toContain('aic.task.plan.not_doing');
  expect(less).not.toContain('aic.task.plan.touches');
  const bar = (waiting: boolean) =>
    renderToStaticMarkup(<TaskPlanBar waiting={waiting} busy={false} onAgree={() => {}} />);
  expect(bar(true)).toContain('aic.task.plan.agree');
  expect(bar(false)).not.toContain('<button');
  expect(taskSub(task({ state: 'asking', plan: 'waiting' }), t)).toBe('aic.task.plan.waiting');
});
