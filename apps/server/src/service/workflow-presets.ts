// The four factory presets (docs/06 §5.1): standard frontend bug fix, backend / SDK unit tests,
// single-trunk MR and high-compliance. The execution segment of each has one free-looping AI step;
// reading, reproducing, locating and changing code are milestones on its progress bar.
// Titles are data once a project uses a preset (people rename them), so they are written in the
// workspace's language when the preset is copied.
import type {
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
  WorkflowPreset,
} from '@cloudcraft/core-protocol';
import { tr } from './i18n.ts';

type NodeSpec = Pick<WorkflowNode, 'key' | 'phase' | 'node_kind'> &
  Partial<Omit<WorkflowNode, 'key' | 'phase' | 'node_kind'>> & { text?: string };

// snake layout as the canvas draws it: three per row, the second row right to left (01 §12.6)
const COL = 470;
const ROW = 600;
const at = (i: number) => {
  const row = Math.floor(i / 3);
  const col = row % 2 === 0 ? i % 3 : 2 - (i % 3);
  return { x: col * COL, y: row * ROW };
};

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
      skill_ids: [],
      override_mode: 'merge',
      node_instructions: '',
    },
    // steps with outside effects run once and wait for a person (06 §2.4 retry_policy)
    retry_policy: s.retry_policy ?? { max_attempts: 1 },
    run_when: s.run_when ?? null,
    position: s.position ?? at(i),
  };
}

const chain = (nodes: WorkflowNode[]): WorkflowEdge[] =>
  nodes.slice(1).map((n, i) => ({ from: nodes[i]!.key, to: n.key, kind: 'next', condition: null }));

const FRONTEND_TOOLS = ['read_code', 'browser', 'save_evidence', 'edit_code', 'submit_delivery'];
const BACKEND_TOOLS = ['read_code', 'save_evidence', 'edit_code', 'submit_delivery'];

const prepare: NodeSpec = { key: 'prepare', phase: 'execution', node_kind: 'host_prepare' };
const fix = (tools: string[], milestones: string): NodeSpec => ({
  key: 'fix',
  phase: 'execution',
  node_kind: 'ai_agent',
  text: milestones === 'backend' ? 'fix_backend' : 'fix',
  config: {
    milestones: tr(`workflow.milestones.${milestones}`).split('|'),
    require_repro: true,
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
const prodRelease: NodeSpec = {
  key: 'prod_release',
  phase: 'delivery',
  node_kind: 'release_deploy',
  config: { stage: 'production', merge_main: true },
};

const SPECS: Record<WorkflowPreset, NodeSpec[]> = {
  standard_frontend: [
    prepare,
    fix(FRONTEND_TOOLS, 'frontend'),
    verify(['build', 'unit', 'replay']),
    review,
    testRelease,
    prodRelease,
  ],
  backend_unit: [
    prepare,
    fix(BACKEND_TOOLS, 'backend'),
    verify(['build', 'typecheck', 'unit'], 'verify_backend'),
    review,
    testRelease,
    prodRelease,
  ],
  // no test branch: the fix branch goes to main through one MR, then to production (02 mr_only)
  single_trunk: [
    prepare,
    fix(FRONTEND_TOOLS, 'frontend'),
    verify(['build', 'unit', 'replay']),
    review,
    {
      key: 'main_merge',
      phase: 'delivery',
      node_kind: 'cr_merge',
      config: { direction: 'to_main' },
    },
    {
      ...prodRelease,
      key: 'prod_release',
      text: 'prod_release_trunk',
      config: { stage: 'production', merge_main: false },
    },
  ],
  // a person in charge approves before production; retests are done by another tester
  high_compliance: [
    prepare,
    fix(FRONTEND_TOOLS, 'frontend'),
    verify(['build', 'typecheck', 'unit', 'replay']),
    { ...review, config: { gate: 'code_review', line_by_line: true } },
    { ...testRelease, config: { stage: 'test', retest: true, retest_by: 'other_tester' } },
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
