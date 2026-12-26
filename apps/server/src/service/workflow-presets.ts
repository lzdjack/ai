// The five factory presets (docs/06 §5.1): standard frontend bug fix, backend / SDK unit tests,
// single-trunk MR, merge to main only and high-compliance. The execution segment of each writes the
// ticket's tests first, then has one free-looping AI step that changes the code.
// Titles are data once a project uses a preset (people rename them), so they are written in the
// workspace's language when the preset is copied.
import {
  snakePosition,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowPreset,
} from '@cloudcraft/core-protocol';
import { tr } from './i18n.ts';

type NodeSpec = Pick<WorkflowNode, 'key' | 'phase' | 'node_kind'> &
  Partial<Omit<WorkflowNode, 'key' | 'phase' | 'node_kind'>> & { text?: string };

function node(s: NodeSpec, i: number): WorkflowNode {
  const text = s.text ?? s.key;
  return {
    key: s.key,
    title: s.title ?? tr(`workflow.node.${text}.title`),
    description: s.description ?? tr(`workflow.node.${text}.desc`),
    phase: s.phase,
    node_kind: s.node_kind,
    stage_mode: s.stage_mode ?? (s.node_kind === 'ai_agent' ? 'ai_phase' : null),
    fanout_mode: s.fanout_mode ?? 'per_ticket',
    config: s.config ?? {},
    skill_bindings: s.skill_bindings ?? {
      skills: [],
      // how the tests are to be written: the step's own text, for the team to read and change
      node_instructions:
        s.node_kind === 'acceptance_test' ? tr('workflow.node.acceptance.instructions') : '',
    },
    // steps with outside effects run once and wait for a person (06 §2.4 retry_policy)
    retry_policy: s.retry_policy ?? { max_attempts: 1 },
    run_when: s.run_when ?? null,
    position: s.position ?? snakePosition(i),
  };
}

const chain = (nodes: WorkflowNode[]): WorkflowEdge[] =>
  nodes.slice(1).map((n, i) => ({ from: nodes[i]!.key, to: n.key, kind: 'next', condition: null }));

const FRONTEND_TOOLS = ['browser', 'edit_code', 'submit_delivery'];
const BACKEND_TOOLS = ['edit_code', 'submit_delivery'];

const prepare: NodeSpec = { key: 'prepare', phase: 'execution', node_kind: 'host_prepare' };
const acceptance: NodeSpec = {
  key: 'acceptance',
  phase: 'execution',
  node_kind: 'acceptance_test',
};
const fix = (tools: string[], text = 'fix'): NodeSpec => ({
  key: 'fix',
  phase: 'execution',
  node_kind: 'ai_agent',
  text,
  config: {
    page_repro: tools.includes('browser'),
    allowed_tools: tools,
  },
  retry_policy: { max_attempts: 3 },
});
const verify = (checks: string[], text = 'verify'): NodeSpec => ({
  key: 'verify',
  phase: 'execution',
  node_kind: 'deterministic_verify',
  text,
  config: { checks, gate: 'hard' },
  retry_policy: { max_attempts: 3 },
});
const review: NodeSpec = {
  key: 'review',
  phase: 'delivery',
  node_kind: 'human_gate',
  config: { gate: 'code_review' },
};
const testRelease: NodeSpec = {
  key: 'test_release',
  phase: 'delivery',
  node_kind: 'release_deploy',
  fanout_mode: 'per_repo',
  config: { stage: 'test', retest: true },
};
const mainMerge: NodeSpec = {
  key: 'main_merge',
  phase: 'delivery',
  node_kind: 'cr_merge',
  config: { direction: 'to_main' },
};
const prodRelease: NodeSpec = {
  key: 'prod_release',
  phase: 'delivery',
  node_kind: 'release_deploy',
  config: { stage: 'production', merge_main: true },
};

const SPECS: Record<WorkflowPreset, NodeSpec[]> = {
  standard_frontend: [
    prepare,
    acceptance,
    fix(FRONTEND_TOOLS),
    verify(['build', 'typecheck', 'unit', 'replay']),
    review,
    testRelease,
    prodRelease,
  ],
  backend_unit: [
    prepare,
    acceptance,
    fix(BACKEND_TOOLS, 'fix_backend'),
    verify(['build', 'typecheck', 'unit'], 'verify_backend'),
    review,
    testRelease,
    prodRelease,
  ],
  // no test branch: the fix branch goes to main through one MR, then to production (02 mr_only)
  single_trunk: [
    prepare,
    acceptance,
    fix(FRONTEND_TOOLS),
    verify(['build', 'typecheck', 'unit', 'replay']),
    review,
    mainMerge,
    {
      ...prodRelease,
      key: 'prod_release',
      text: 'prod_release_trunk',
      config: { stage: 'production', merge_main: false },
    },
  ],
  // nothing is released from here (a library, or a project released elsewhere): done once merged
  main_only: [
    prepare,
    acceptance,
    fix(FRONTEND_TOOLS),
    verify(['build', 'typecheck', 'unit', 'replay']),
    review,
    mainMerge,
  ],
  // a person in charge approves before production; retests are done by another tester; every step waits
  // for its own click (auto_start: false)
  high_compliance: [
    prepare,
    acceptance,
    fix(FRONTEND_TOOLS),
    verify(['build', 'typecheck', 'unit', 'replay']),
    { ...review, config: { gate: 'code_review', line_by_line: true } },
    {
      ...testRelease,
      config: { stage: 'test', retest: true, retest_by: 'other_tester', auto_start: false },
    },
    { key: 'approval', phase: 'delivery', node_kind: 'human_gate', config: { gate: 'approval' } },
    prodRelease,
  ],
};

/** A preset as a fresh graph, titles in the workspace's language. */
export function presetGraph(preset: WorkflowPreset): WorkflowGraph {
  const nodes = SPECS[preset].map(node);
  return {
    nodes,
    edges: [
      ...chain(nodes),
      // a failed machine check goes back to the AI step: the orange dashed edge (01 §12.6)
      { from: 'verify', to: 'fix', kind: 'on_fail', condition: null },
    ],
    retry_routing: {
      on_gate_fail: 'fix',
      on_review_reject: 'fix',
      on_retest_fail: 'fix',
      on_crash_resume: 'resume',
      on_human_takeover_submit: 'verify',
    },
    upstream_evidence_policy: 'carry_forward_if_git_unchanged',
  };
}

export const DEFAULT_PRESET: WorkflowPreset = 'standard_frontend';
