// 流程画布上的节点设置编进本轮计划（06 §5.1）：能用的工具、和上一步的关系、要跑的检查。
import { validateWorkflow, type WorkflowGraph } from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import { tr } from './i18n.ts';
import { compileRound, restartChoices, type RoundFacts } from './workflow-compile.ts';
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
    config: { page_repro: true, allowed_tools: check.tools },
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

  it('写验收测试：节点上的说明和模型进计划，没填模型就用这一轮选的；打回不能从它开始', () => {
    const g = structuredClone(presetGraph('backend_unit')) as WorkflowGraph;
    const step = g.nodes.find((n) => n.node_kind === 'acceptance_test')!;
    const ai = { model: 'round-model', thinking: 'high', route: 'r1' } as never;
    expect(config(g, step.key, { ai })).toMatchObject({
      instructions: step.skill_bindings.node_instructions,
      model: 'round-model',
      thinking: 'high',
    });
    step.skill_bindings.node_instructions = '照着 test/ 里的写';
    step.config.model = 'own-model';
    expect(config(g, step.key, { ai })).toMatchObject({
      instructions: '照着 test/ 里的写',
      model: 'own-model',
      thinking: 'default',
      route: null,
    });
    expect(config(g, 'fix', { ai })).toMatchObject({ model: 'round-model' });
    expect(restartChoices(g, 'code_review').nodes.find((n) => n.key === step.key)!.selectable).toBe(
      false,
    );
  });

  it('AI 修复：出厂就写着怎么做，改了照改的，清空就什么都不给', () => {
    const g = structuredClone(presetGraph('standard_frontend')) as WorkflowGraph;
    const step = g.nodes.find((n) => n.key === 'fix')!;
    expect(step.skill_bindings.node_instructions).toBe(tr('workflow.node.fix.instructions'));
    expect(config(g, 'fix')).toMatchObject({ instructions: tr('workflow.node.fix.instructions') });
    step.skill_bindings.node_instructions = '改接口先问人';
    expect(config(g, 'fix')).toMatchObject({ instructions: '改接口先问人' });
    step.skill_bindings.node_instructions = ' ';
    expect(config(g, 'fix')).not.toHaveProperty('instructions');
  });

  it('写验收测试可以不要；只能有一步、排在 AI 修复前面，打回和没过都不能回到它', () => {
    const codes = (change: (g: WorkflowGraph, key: string) => void) => {
      const g = structuredClone(presetGraph('backend_unit')) as WorkflowGraph;
      change(g, g.nodes.find((n) => n.node_kind === 'acceptance_test')!.key);
      return validateWorkflow(g, { plugins: new Set() }).map((i) => i.code);
    };
    /** takes the step out of the chain, or puts it back after `after` */
    const move = (g: WorkflowGraph, key: string, after?: string) => {
      const [n] = g.nodes.splice(
        g.nodes.findIndex((x) => x.key === key),
        1,
      );
      const out = g.edges.find((e) => e.from === key && e.kind === 'next')!;
      g.edges.find((e) => e.to === key && e.kind === 'next')!.to = out.to;
      g.edges.splice(g.edges.indexOf(out), 1);
      if (!after) return;
      g.nodes.splice(g.nodes.findIndex((x) => x.key === after) + 1, 0, n!);
      const e = g.edges.find((x) => x.from === after && x.kind === 'next')!;
      g.edges.push({ ...e, from: key });
      e.to = key;
    };
    expect(codes((g, key) => move(g, key))).toEqual([]);
    expect(codes((g, key) => move(g, key, 'fix'))).toContain('acceptance_after_fix');
    expect(
      codes((g, key) => {
        const again = { ...structuredClone(g.nodes.find((n) => n.key === key)!), key: 'again' };
        g.nodes.push(again);
        move(g, 'verify', 'fix');
        const e = g.edges.find((x) => x.from === key && x.kind === 'next')!;
        g.edges.push({ ...e, from: 'again' });
        e.to = 'again';
      }),
    ).toContain('acceptance_twice');
    expect(codes((g, key) => (g.retry_routing.on_review_reject = key))).toContain(
      'routing_acceptance',
    );
    expect(codes((g, key) => (g.retry_routing.on_gate_fail = key))).toContain('routing_not_ai');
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
