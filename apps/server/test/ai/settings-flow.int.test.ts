// 修单的流程：各过一遍共用的检查，再看去掉一步以后接得对不对、有问题的启用不了、换回的是哪一版。
import type { WorkflowTemplateView } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import {
  activateFlow,
  editFlow,
  publishFlow,
  usePreset,
} from '../../src/actions/settings/workflow.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([editFlow, usePreset, publishFlow, activateFlow]);

const project = '商城';

it('去掉一步，前后接起来；加一条要求，原来的都在；启用前现在的流程不变', async () => {
  const b = bench();
  const s = await b.demoSpace(editFlow);
  const view = async () =>
    (await b.call(s, s.userId, 'GET', `/projects/${s.projectId}/workflow`))
      .body as WorkflowTemplateView;
  const was = await view();
  const edits = [
    { step: '写验收测试', remove: true },
    { step: 'AI 修复', instructions_more: '改完先跑一遍 lint' },
  ];
  expect(await b.talk(s, s.userId, editFlow, { project, edits })).toBeNull();
  const now = await view();
  expect(now.graph).toEqual(was.graph);
  expect(now.draft_issues).toEqual([]);
  expect(now.draft!.nodes.map((n) => n.key)).toEqual(
    was.draft!.nodes.map((n) => n.key).filter((k) => k !== 'acceptance'),
  );
  expect(now.draft!.edges).toHaveLength(was.draft!.edges.length - 1);
  const told = (v: WorkflowTemplateView) =>
    v.draft!.nodes.find((n) => n.key === 'fix')!.skill_bindings.node_instructions;
  expect(told(now)).toBe(`${told(was)}\n改完先跑一遍 lint`);
  expect(await b.talk(s, s.userId, publishFlow, { project })).toBeNull();
  expect((await view()).graph.nodes.map((n) => n.key)).not.toContain('acceptance');
}, 60_000);

it('去掉少不了的一步：草稿能存，启用不了，也不出确认卡；没有草稿的、正在用的那一版，说清楚', async () => {
  const b = bench();
  const s = await b.demoSpace(editFlow);
  const cut = { project, edits: [{ step: '代码审查', remove: true }] };
  expect(await b.talk(s, s.userId, editFlow, cut)).toBeNull();
  expect(await b.talk(s, s.userId, publishFlow, { project })).toBe('workflow.invalid');
  const [run] = await b.runs(s);
  expect(await b.undo(s, s.userId, run!.id)).toBeNull();
  expect(await b.talk(s, s.userId, publishFlow, { project })).toBeNull();
  expect(await b.talk(s, s.userId, publishFlow, { project })).toBe('workflow.no_draft');
  for (const [version, no] of [
    ['4', 'workflow.version_is_current'],
    ['9', 'workflow.version_not_found'],
    ['上一版', 'workflow.version_not_found'],
  ] as const)
    expect(await b.talk(s, s.userId, activateFlow, { project, version }), version).toBe(no);
  expect(
    await b.talk(s, s.userId, editFlow, { project, edits: [{ step: '喝咖啡', remove: true }] }),
  ).toBe('workflow.step_not_found');
}, 60_000);
