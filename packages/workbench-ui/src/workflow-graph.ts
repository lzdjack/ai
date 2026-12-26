// Pure edits of a workflow draft for the template editor (01 §12.6, 06 §5.1a): insert a step on a
// `next` edge, copy, delete, lay out, and what the canvas draws besides the chain (the orange
// "back to" edges). The server validates again on save and publish; these only keep the chain whole.
import {
  AI_STEP_TOOLS,
  isCodeReview,
  isTestRelease,
  snakePosition,
  workflowChain,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
} from '@cloudcraft/core-protocol';

/** Kinds the ＋ on an edge can insert; plugin steps come with installed plugins. */
export type InsertKind =
  'acceptance_test' | 'ai_agent' | 'deterministic_verify' | 'human_gate' | 'plugin_step';

const KEY_PREFIX: Record<WorkflowNodeKind, string> = {
  host_prepare: 'prepare',
  acceptance_test: 'acceptance',
  ai_agent: 'ai',
  deterministic_verify: 'check',
  human_gate: 'gate',
  cr_merge: 'merge',
  release_deploy: 'release',
  plugin_step: 'plugin',
};

function freeKey(g: WorkflowGraph, kind: WorkflowNodeKind): string {
  const used = new Set(g.nodes.map((n) => n.key));
  for (let i = 1; ; i++) {
    const k = `${KEY_PREFIX[kind]}_${i}`;
    if (!used.has(k)) return k;
  }
}

/** The nodes in chain order, or as stored when they do not form one chain (being edited). */
export const chainOrder = (g: WorkflowGraph): WorkflowNode[] => workflowChain(g) ?? g.nodes;

function defaults(kind: InsertKind): Pick<WorkflowNode, 'config' | 'stage_mode' | 'retry_policy'> {
  switch (kind) {
    case 'acceptance_test':
      return { config: {}, stage_mode: null, retry_policy: { max_attempts: 3 } };
    case 'ai_agent':
      return {
        config: { page_repro: true, allowed_tools: [...AI_STEP_TOOLS] },
        stage_mode: 'ai_phase',
        retry_policy: { max_attempts: 3 },
      };
    case 'deterministic_verify':
      return {
        config: { checks: ['build', 'typecheck', 'unit'], gate: 'hard' },
        stage_mode: null,
        retry_policy: { max_attempts: 3 },
      };
    case 'human_gate':
      return { config: { gate: 'approval' }, stage_mode: null, retry_policy: { max_attempts: 1 } };
    case 'plugin_step':
      return { config: { arguments: {} }, stage_mode: null, retry_policy: { max_attempts: 1 } };
  }
}

/** A new step between `from` and `to` (a `next` edge); it takes the phase of the step before it. */
export function insertNode(
  g: WorkflowGraph,
  from: string,
  to: string,
  kind: InsertKind,
  title: string,
  /** a plugin step: which plugin's tool (plugin_id, step_id) */
  config: Record<string, unknown> = {},
  /** the instructions it starts with, to be changed on the panel */
  instructions = '',
): { graph: WorkflowGraph; key: string } {
  const before = g.nodes.find((n) => n.key === from)!;
  const key = freeKey(g, kind);
  const node: WorkflowNode = {
    key,
    title,
    description: '',
    phase: before.phase,
    node_kind: kind,
    fanout_mode: 'per_ticket',
    skill_bindings: { skills: [], node_instructions: instructions },
    run_when: null,
    position: before.position,
    ...defaults(kind),
  };
  node.config = { ...node.config, ...config };
  const at = g.nodes.indexOf(before) + 1;
  const graph: WorkflowGraph = {
    ...g,
    nodes: [...g.nodes.slice(0, at), node, ...g.nodes.slice(at)],
    edges: [
      ...g.edges.filter((e) => !(e.kind === 'next' && e.from === from && e.to === to)),
      { from, to: key, kind: 'next', condition: null },
      { from: key, to, kind: 'next', condition: null },
    ],
  };
  return { graph: layout(graph), key };
}

/**
 * Whether 「写验收测试」 may go in front of `to`: a template has one, before the first AI step that
 * changes code (validateWorkflow says the same on save).
 */
export function canInsertAcceptance(g: WorkflowGraph, to: string): boolean {
  if (g.nodes.some((n) => n.node_kind === 'acceptance_test')) return false;
  const chain = chainOrder(g);
  const at = chain.findIndex((n) => n.key === to);
  const end = chain.findIndex((n) => n.node_kind === 'ai_agent');
  return at >= 0 && at <= end;
}

/** A copy of a step right after it, without the back edges that point at the original. */
export function copyNode(g: WorkflowGraph, key: string): { graph: WorkflowGraph; key: string } {
  const src = g.nodes.find((n) => n.key === key)!;
  const copy: WorkflowNode = structuredClone({ ...src, key: freeKey(g, src.node_kind) });
  const next = g.edges.find((e) => e.kind === 'next' && e.from === key);
  const at = g.nodes.indexOf(src) + 1;
  const graph: WorkflowGraph = {
    ...g,
    nodes: [...g.nodes.slice(0, at), copy, ...g.nodes.slice(at)],
    edges: [
      ...g.edges.filter((e) => e !== next),
      { from: key, to: copy.key, kind: 'next', condition: null },
      ...(next ? [{ ...next, from: copy.key }] : []),
    ],
  };
  return { graph: layout(graph), key: copy.key };
}

/** Removes a step and joins the steps on either side; routing that pointed at it is cleared. */
export function removeNode(g: WorkflowGraph, key: string): WorkflowGraph {
  const into = g.edges.find((e) => e.kind === 'next' && e.to === key);
  const out = g.edges.find((e) => e.kind === 'next' && e.from === key);
  const r = g.retry_routing;
  const clear = (v: string | null) => (v === key ? null : v);
  return layout({
    ...g,
    nodes: g.nodes.filter((n) => n.key !== key),
    edges: [
      ...g.edges.filter((e) => e.from !== key && e.to !== key),
      ...(into && out
        ? [{ from: into.from, to: out.to, kind: 'next' as const, condition: null }]
        : []),
    ],
    retry_routing: {
      ...r,
      on_gate_fail: clear(r.on_gate_fail),
      on_review_reject: clear(r.on_review_reject),
      on_retest_fail: clear(r.on_retest_fail),
      on_human_takeover_submit: clear(r.on_human_takeover_submit),
    },
  });
}

/** Snake layout in chain order (01 §12.6): first row to the right, the next to the left. */
export function layout(g: WorkflowGraph): WorkflowGraph {
  const order = chainOrder(g).map((n) => n.key);
  return {
    ...g,
    nodes: g.nodes.map((n) => ({ ...n, position: snakePosition(order.indexOf(n.key)) })),
  };
}

export function patchNode(
  g: WorkflowGraph,
  key: string,
  patch: Partial<WorkflowNode>,
): WorkflowGraph {
  return { ...g, nodes: g.nodes.map((n) => (n.key === key ? { ...n, ...patch } : n)) };
}

/** The machine check right before the code review: where a failed check goes back from. */
export function gateNode(g: WorkflowGraph): WorkflowNode | undefined {
  const chain = chainOrder(g);
  const review = chain.findIndex(isCodeReview);
  return chain
    .slice(0, review < 0 ? chain.length : review)
    .filter((n) => n.node_kind === 'deterministic_verify')
    .at(-1);
}

/** Where a failed check goes back to; the automatic `on_fail` edge follows it (06 §5.1a). */
export function setGateFail(g: WorkflowGraph, to: string | null): WorkflowGraph {
  const gate = gateNode(g);
  return {
    ...g,
    retry_routing: { ...g.retry_routing, on_gate_fail: to },
    edges: [
      ...g.edges.filter((e) => e.kind !== 'on_fail'),
      ...(gate && to ? [{ from: gate.key, to, kind: 'on_fail' as const, condition: null }] : []),
    ],
  };
}

/** The orange dashed edges: the graph's own back edges and the default send-back targets. */
export function backEdges(g: WorkflowGraph): { from: string; to: string }[] {
  const keys = new Set(g.nodes.map((n) => n.key));
  const r = g.retry_routing;
  // a check that only reminds goes on to the review (06 §5.7): nothing goes back from it
  const soft = new Set(g.nodes.filter((n) => n.config.gate === 'soft').map((n) => n.key));
  const out: { from: string; to: string }[] = g.edges
    .filter((e) => e.kind !== 'next' && !(e.kind === 'on_fail' && soft.has(e.from)))
    .map((e) => ({ from: e.from, to: e.to }));
  const review = g.nodes.find(isCodeReview);
  if (review && r.on_review_reject) out.push({ from: review.key, to: r.on_review_reject });
  const test = g.nodes.find((n) => isTestRelease(n) && n.config.retest);
  if (test && r.on_retest_fail && r.on_retest_fail !== test.key)
    out.push({ from: test.key, to: r.on_retest_fail });
  const seen = new Set<string>();
  return out.filter((e) => {
    const id = `${e.from}>${e.to}`;
    if (seen.has(id) || !keys.has(e.from) || !keys.has(e.to)) return false;
    seen.add(id);
    return true;
  });
}

// key order is not kept by storage, so compare with sorted keys
const canon = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canon).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${k}:${canon((v as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : JSON.stringify(v ?? null);
const stripPos = (n: WorkflowNode) => canon({ ...n, position: null });

/** How many places the draft differs from the version in use; moving cards or rewiring alone
 * counts as one, and a draft that only reorders keys counts as none. */
export function changeCount(base: WorkflowGraph, draft: WorkflowGraph | null): number {
  if (!draft) return 0;
  const was = new Map(base.nodes.map((n) => [n.key, n]));
  const now = new Map(draft.nodes.map((n) => [n.key, n]));
  let n = 0;
  let moved = false;
  for (const [k, v] of now) {
    const o = was.get(k);
    if (!o || stripPos(o) !== stripPos(v)) n++;
    else if (canon(o.position) !== canon(v.position)) moved = true;
  }
  for (const k of was.keys()) if (!now.has(k)) n++;
  const rest = (g: WorkflowGraph) => canon({ ...g, nodes: null });
  if (n === 0 && (moved || rest(base) !== rest(draft))) n = 1;
  return n;
}
