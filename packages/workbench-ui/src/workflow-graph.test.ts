import type { WorkflowGraph } from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import { canInsertAcceptance, insertNode } from './workflow-graph.ts';

const node = (key: string, node_kind: string) =>
  ({
    key,
    title: key,
    description: '',
    phase: 'fixing',
    node_kind,
    fanout_mode: 'per_ticket',
    stage_mode: null,
    config: {},
    skill_bindings: { skills: [], node_instructions: '' },
    run_when: null,
    retry_policy: { max_attempts: 1 },
    position: { x: 0, y: 0 },
  }) as unknown as WorkflowGraph['nodes'][number];
const next = (from: string, to: string) => ({ from, to, kind: 'next', condition: null }) as const;
const graph = {
  nodes: [
    node('prepare', 'host_prepare'),
    node('fix', 'ai_agent'),
    node('verify', 'deterministic_verify'),
  ],
  edges: [next('prepare', 'fix'), next('fix', 'verify')],
} as unknown as WorkflowGraph;

describe('画布上插入「写验收测试」', () => {
  it('只能插在第一个 AI 步骤前面', () => {
    expect(canInsertAcceptance(graph, 'fix')).toBe(true);
    expect(canInsertAcceptance(graph, 'verify')).toBe(false);
  });

  it('插入时带上默认说明；已经有一步就不能再插', () => {
    const { graph: g, key } = insertNode(
      graph,
      'prepare',
      'fix',
      'acceptance_test',
      '写验收测试',
      {},
      '照着已有的测试写',
    );
    expect(g.nodes.map((n) => n.key)).toEqual(['prepare', key, 'fix', 'verify']);
    expect(g.nodes[1]!.skill_bindings.node_instructions).toBe('照着已有的测试写');
    expect(canInsertAcceptance(g, 'fix')).toBe(false);
  });
});
