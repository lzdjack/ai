// 流程画布上的节点设置编进本轮计划（06 §5.1）：能用的工具、和上一步的关系、要跑的检查。
import { validateWorkflow, type WorkflowGraph } from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import { compileRound, type RoundFacts } from './workflow-compile.ts';
import { presetGraph } from './workflow-presets.ts';

const facts: RoundFacts = {
  repos: [],
  branch: 'fix/M-1',
  fresh: true,
  material: {},
  envUrl: null,
  conditions: {
    'repo.verify_strategy': ['unit_test'],
    'ticket.source_type': 'manual',
    'ticket.priority': 'P2',
    'round.cause': 'first',
  },
  skills: {},
  autoRetry: 0,
};

/** the backend preset with a second AI step after the fix, set up as `check` says */
function withCheck(check: { tools: string[]; stage: 'ai_phase' | 'isolated_checkpoint' }) {
  const g = structuredClone(presetGraph('backend_unit')) as WorkflowGraph;
  const fix = g.nodes.find((n) => n.key === 'fix')!;
  g.nodes.splice(g.nodes.indexOf(fix) + 1, 0, {
    ...structuredClone(fix),
    key: 'check',
    stage_mode: check.stage,
    config: { milestones: [], require_repro: true, allowed_tools: check.tools },
  });
  const e = g.edges.find((x) => x.from === 'fix' && x.kind === 'next')!;
  g.edges.push({ ...e, from: 'check' });
  e.to = 'check';
  return g;
}
const config = (g: WorkflowGraph, key: string, f: Partial<RoundFacts> = {}) =>
  compileRound(g, { ...facts, ...f }).nodes.find((n) => n.key === key)!.config as Record<
    string,
    unknown
  >;

describe('节点设置编进计划', () => {
  it('不勾改代码：这一步只读；接着上一步：带上前一个 AI 步骤；单独开始：不带', () => {
    const g = withCheck({ tools: ['submit_delivery'], stage: 'ai_phase' });
    expect(validateWorkflow(g, { plugins: new Set() })).toEqual([]);
    expect(config(g, 'fix')).not.toHaveProperty('read_only');
    expect(config(g, 'fix')).not.toHaveProperty('continue_from');
    expect(config(g, 'check')).toMatchObject({ read_only: true, continue_from: 'fix' });
    expect(config(g, 'check')).not.toHaveProperty('stage_mode');

    const alone = withCheck({
      tools: ['edit_code', 'submit_delivery'],
      stage: 'isolated_checkpoint',
    });
    expect(config(alone, 'check')).not.toHaveProperty('continue_from');
    expect(config(alone, 'check')).not.toHaveProperty('read_only');
  });

  it('前一个 AI 步骤本轮按条件跳过：不接着它', () => {
    const g = withCheck({ tools: ['edit_code', 'submit_delivery'], stage: 'ai_phase' });
    g.nodes.find((n) => n.key === 'fix')!.run_when = {
      rules: [{ field: 'ticket.priority', op: 'eq', value: 'P0' }],
    } as never;
    expect(config(g, 'check')).not.toHaveProperty('continue_from');
  });

  it('不能改代码的 AI 步骤排在最前：发布时拦下', () => {
    const g = withCheck({ tools: ['edit_code', 'submit_delivery'], stage: 'ai_phase' });
    g.nodes.find((n) => n.key === 'fix')!.config.allowed_tools = ['submit_delivery'];
    expect(validateWorkflow(g, { plugins: new Set() }).map((i) => [i.code, i.node_key])).toEqual([
      ['ai_nothing_to_check', 'fix'],
    ]);
  });

  it('检查项：没设按全跑；没有检查回放工单步骤时，AI 不交浏览器复现', () => {
    const g = presetGraph('standard_frontend');
    expect(config(g, 'verify').checks).toEqual(['build', 'typecheck', 'unit', 'replay']);
    expect(config(g, 'fix')).not.toHaveProperty('browser_replay');

    const verify = g.nodes.find((n) => n.key === 'verify')!;
    delete verify.config.checks;
    expect(config(g, 'verify').checks).toEqual(['build', 'typecheck', 'unit', 'replay']);
    verify.config.checks = ['build', 'unit'];
    expect(config(g, 'verify').checks).toEqual(['build', 'unit']);
    expect(config(g, 'fix')).toMatchObject({ browser_replay: false });
  });
});
