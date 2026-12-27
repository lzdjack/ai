// Workflow templates (docs/06 §2.4, §5.1, §5.1a): a project's flow as a graph of nodes and edges,
// edited as a draft and published as immutable versions. A round binds the version current when it
// starts; the delivery of an approved round goes on with that same version (06 §5.1a, D1).
import { Type, type Static } from 'typebox';
import { pluginStepKey, WorkflowPluginStep } from './capabilities.ts';
import { SkillMount } from './skills.ts';

export const WORKFLOW_NODE_KINDS = [
  'host_prepare',
  'acceptance_test',
  'ai_agent',
  'deterministic_verify',
  'human_gate',
  'cr_merge',
  'release_deploy',
  'plugin_step',
] as const;
export type WorkflowNodeKind = (typeof WORKFLOW_NODE_KINDS)[number];

/**
 * Steps a task of the AI colleague's does (06 §16.2 D6): `acceptance_test` writes the ticket's tests
 * before anyone changes the code (06 §16.12 第 2 步), `ai_agent` changes it.
 */
export const AI_TASK_NODE_KINDS = ['acceptance_test', 'ai_agent'] as const;
export const isAiTaskNode = (kind: string | null | undefined): boolean =>
  (AI_TASK_NODE_KINDS as readonly string[]).includes(kind ?? '');

/** The text a new step of this kind starts with, as a dictionary key; null: nothing is told to it. */
export const instructionsKey = (kind: string): string | null =>
  kind === 'acceptance_test'
    ? 'workflow.node.acceptance.instructions'
    : kind === 'ai_agent'
      ? 'workflow.node.fix.instructions'
      : null;

export const WORKFLOW_PHASES = ['execution', 'delivery'] as const;
export const WORKFLOW_EDGE_KINDS = ['next', 'on_fail', 'rework'] as const;
export const WORKFLOW_PRESETS = [
  'standard_frontend',
  'backend_unit',
  'single_trunk',
  'main_only',
  'high_compliance',
] as const;
export type WorkflowPreset = (typeof WORKFLOW_PRESETS)[number];

/**
 * What an AI step may do, as the node editor shows it; reading the code and running its tests is
 * always allowed. `browser`: the Bot's own browser on the test environment; `edit_code`: without it
 * the host undoes whatever the step changed; `submit_delivery`: the host tool that ends the step.
 */
export const AI_STEP_TOOLS = ['browser', 'edit_code', 'submit_delivery'] as const;

/** The longest text a step's instructions may have. */
export const NODE_INSTRUCTIONS_MAX = 4000;

/** Checks a machine-check node runs (06 §5.1 deterministic_verify). */
export const VERIFY_CHECKS = ['build', 'typecheck', 'unit', 'replay'] as const;
export type VerifyCheck = (typeof VERIFY_CHECKS)[number];

/** Facts a condition may test, known when the round's plan is compiled (06 §5.1a item 2). */
export const RUN_WHEN_FIELDS = [
  'repo.verify_strategy',
  'ticket.source_type',
  'ticket.priority',
  'round.cause',
] as const;

/** A safe rule list instead of code (06 §5.1a item 2: no eval). */
export const RunWhen = Type.Object(
  {
    match: Type.Union([Type.Literal('all'), Type.Literal('any')]),
    rules: Type.Array(
      Type.Object(
        {
          field: Type.Enum(RUN_WHEN_FIELDS),
          op: Type.Enum(['eq', 'neq', 'in', 'not_in']),
          value: Type.Union([Type.String(), Type.Array(Type.String())]),
        },
        { additionalProperties: false },
      ),
      { maxItems: 20 },
    ),
  },
  { additionalProperties: false },
);
export type RunWhen = Static<typeof RunWhen>;

const Key = Type.String({ pattern: '^[a-z][a-z0-9_]{0,39}$' });

export const WorkflowNode = Type.Object(
  {
    key: Key,
    title: Type.String({ minLength: 1, maxLength: 40 }),
    description: Type.String({ maxLength: 120 }),
    phase: Type.Enum(WORKFLOW_PHASES),
    node_kind: Type.Enum(WORKFLOW_NODE_KINDS),
    /** ai_agent only: go on in the same session as the step before, or start apart (06 §5.1) */
    stage_mode: Type.Union([
      Type.Literal('ai_phase'),
      Type.Literal('isolated_checkpoint'),
      Type.Null(),
    ]),
    fanout_mode: Type.Union([Type.Literal('per_ticket'), Type.Literal('per_repo')]),
    /**
     * By kind — acceptance_test: model (left out: the one the round uses); ai_agent: page_repro
     * (hand in the steps that show the bug on a page), allowed_tools; deterministic_verify: checks,
     * gate (hard / soft); human_gate: gate (code_review / approval); release_deploy: stage
     * (test / production), retest, merge_main, auto_start (test: passing the review starts the
     * delivery, see stepByStep; default true), upgrade_review (`mr` / `code_review`: where a
     * Bot's pure dependency upgrade goes, 04 §5 rule 3; default mr); cr_merge: direction; plugin_step: plugin_id, step_id, arguments.
     */
    config: Type.Record(Type.String(), Type.Unknown()),
    skill_bindings: Type.Object(
      {
        /** P3 of 06 §5.9: loaded in this step only */
        skills: Type.Array(SkillMount, { maxItems: 20 }),
        node_instructions: Type.String({ maxLength: NODE_INSTRUCTIONS_MAX }),
      },
      { additionalProperties: false },
    ),
    retry_policy: Type.Object(
      {
        max_attempts: Type.Integer({ minimum: 1, maximum: 5 }),
        heartbeat_timeout_sec: Type.Optional(Type.Integer({ minimum: 30, maximum: 7200 })),
      },
      { additionalProperties: false },
    ),
    run_when: Type.Union([RunWhen, Type.Null()]),
    /** where the canvas draws it */
    position: Type.Object({ x: Type.Number(), y: Type.Number() }, { additionalProperties: false }),
  },
  { additionalProperties: false },
);
export type WorkflowNode = Static<typeof WorkflowNode>;

export const WorkflowEdge = Type.Object(
  {
    from: Key,
    to: Key,
    /** only rework / on_fail edges may go back (06 §2.4) */
    kind: Type.Enum(WORKFLOW_EDGE_KINDS),
    condition: Type.Union([RunWhen, Type.Null()]),
  },
  { additionalProperties: false },
);
export type WorkflowEdge = Static<typeof WorkflowEdge>;

/** Default start nodes when going back (06 §5.1a); people may pick any node in the dropdown. */
export const RetryRouting = Type.Object(
  {
    on_gate_fail: Type.Union([Key, Type.Null()]),
    on_review_reject: Type.Union([Key, Type.Null()]),
    on_retest_fail: Type.Union([Key, Type.Null()]),
    on_crash_resume: Type.Union([Type.Literal('resume'), Type.Literal('verify_only')]),
    on_human_takeover_submit: Type.Union([Key, Type.Null()]),
  },
  { additionalProperties: false },
);
export type RetryRouting = Static<typeof RetryRouting>;

export const WorkflowGraph = Type.Object(
  {
    nodes: Type.Array(WorkflowNode, { minItems: 1, maxItems: 40 }),
    edges: Type.Array(WorkflowEdge, { maxItems: 120 }),
    retry_routing: RetryRouting,
    upstream_evidence_policy: Type.Union([
      Type.Literal('carry_forward_if_git_unchanged'),
      Type.Literal('always_carry_forward'),
      Type.Literal('fresh_run'),
    ]),
  },
  { additionalProperties: false },
);
export type WorkflowGraph = Static<typeof WorkflowGraph>;

/** Card size on the template canvas (01 §12.6); layout and edge sides are worked out from it. */
export const WORKFLOW_NODE_SIZE = { width: 230, height: 116 } as const;

/** Snake layout as the canvas draws it: three per row, every other row right to left (01 §12.6). */
export function snakePosition(i: number): { x: number; y: number } {
  const row = Math.floor(i / 3);
  const col = row % 2 === 0 ? i % 3 : 2 - (i % 3);
  return { x: col * 280, y: row * 356 };
}

export interface WorkflowIssue {
  /** i18n key suffix: workflow.issue.<code> */
  code: string;
  node_key?: string;
}

/** the code-review gate ends a round; what follows it is the delivery of the approved round */
export const isCodeReview = (n: WorkflowNode) =>
  n.node_kind === 'human_gate' && n.config.gate === 'code_review';

/** The nodes along `next` edges from the start, or null when they do not form one chain. */
export function workflowChain(g: WorkflowGraph): WorkflowNode[] | null {
  const next = g.edges.filter((e) => e.kind === 'next');
  const into = new Set(next.map((e) => e.to));
  const starts = g.nodes.filter((n) => !into.has(n.key));
  if (starts.length !== 1) return null;
  const chain: WorkflowNode[] = [];
  const seen = new Set<string>();
  for (let n: WorkflowNode | undefined = starts[0]; n;) {
    if (seen.has(n.key)) return null;
    seen.add(n.key);
    chain.push(n);
    const out = next.filter((e) => e.from === n!.key);
    if (out.length > 1) return null;
    n = out[0] && g.nodes.find((x) => x.key === out[0]!.to);
  }
  return chain.length === g.nodes.length ? chain : null;
}

/**
 * The structural hard errors that block publishing (06 §5.1a item 1). Everything else is a choice
 * the team may make.
 */
export function validateWorkflow(
  g: WorkflowGraph,
  /** pluginStepKey of the steps enabled plugins offer */
  o: { plugins: ReadonlySet<string> },
): WorkflowIssue[] {
  const issues: WorkflowIssue[] = [];
  const keys = new Set<string>();
  for (const n of g.nodes) {
    if (keys.has(n.key)) issues.push({ code: 'duplicate_key', node_key: n.key });
    keys.add(n.key);
    if (n.stage_mode !== null && n.node_kind !== 'ai_agent')
      issues.push({ code: 'stage_mode_not_ai', node_key: n.key });
    if (n.node_kind === 'ai_agent' && n.stage_mode === null)
      issues.push({ code: 'stage_mode_missing', node_key: n.key });
    if (
      n.node_kind === 'plugin_step' &&
      !o.plugins.has(pluginStepKey(n.config.plugin_id, n.config.step_id))
    )
      issues.push({ code: 'plugin_missing', node_key: n.key });
  }
  for (const e of g.edges)
    if (!keys.has(e.from) || !keys.has(e.to)) issues.push({ code: 'edge_dangling' });
  for (const [k, v] of Object.entries(g.retry_routing))
    if (k !== 'on_crash_resume' && v !== null && !keys.has(v as string))
      issues.push({ code: 'routing_dangling', node_key: v as string });
  if (issues.length) return issues;

  const chain = workflowChain(g);
  if (!chain) return [{ code: 'not_a_chain' }];
  const review = chain.findIndex(isCodeReview);
  if (review < 0) return [{ code: 'no_code_review' }];
  const exec = chain.slice(0, review);
  const delivery = chain.slice(review + 1);
  if (exec[0]?.node_kind !== 'host_prepare') issues.push({ code: 'first_not_prepare' });
  if (exec.filter((n) => n.node_kind === 'host_prepare').length > 1)
    issues.push({ code: 'prepare_twice' });
  for (const n of exec)
    if (n.phase !== 'execution') issues.push({ code: 'phase_order', node_key: n.key });
  for (const n of [chain[review]!, ...delivery])
    if (n.phase !== 'delivery') issues.push({ code: 'phase_order', node_key: n.key });
  for (const n of exec)
    if (
      ![
        'host_prepare',
        'acceptance_test',
        'ai_agent',
        'deterministic_verify',
        'plugin_step',
      ].includes(n.node_kind)
    )
      issues.push({ code: 'kind_not_in_execution', node_key: n.key });
  // the acceptance tests are written once, by someone who cannot see the change: before any AI step
  const writes = exec.filter((n) => n.node_kind === 'acceptance_test');
  if (writes.length > 1) issues.push({ code: 'acceptance_twice', node_key: writes[1]!.key });
  const firstAi = exec.findIndex((n) => n.node_kind === 'ai_agent');
  if (writes[0] && firstAi >= 0 && exec.indexOf(writes[0]) > firstAi)
    issues.push({ code: 'acceptance_after_fix', node_key: writes[0].key });
  // an AI step ends by submitting what it did; no other finishing tool exists yet. One that may not
  // change code works on what a step before it changed: first in line it could deliver nothing
  let edited = false;
  for (const n of exec)
    if (n.node_kind === 'ai_agent') {
      const tools = (n.config.allowed_tools as string[] | undefined) ?? [];
      if (!tools.includes('submit_delivery'))
        issues.push({ code: 'ai_cannot_submit', node_key: n.key });
      if (tools.includes('edit_code')) edited = true;
      else if (!edited) issues.push({ code: 'ai_nothing_to_check', node_key: n.key });
    }
  const lastAi = exec.map((n) => n.node_kind).lastIndexOf('ai_agent');
  if (lastAi < 0) issues.push({ code: 'no_ai_step' });
  else {
    // the host replays the delivery right before review (06 §5.7)
    if (exec.length - 1 === lastAi || exec[exec.length - 1]!.node_kind !== 'deterministic_verify')
      issues.push({ code: 'no_verify_before_review' });
  }
  issues.push(...deliveryIssues(delivery));
  // conditions skip steps that are a choice; the round always prepares, replays and is reviewed
  const fixed = new Set([exec[0]?.key, exec[exec.length - 1]?.key, chain[review]!.key]);
  for (const n of chain)
    if (n.run_when && (fixed.has(n.key) || n.node_kind === 'cr_merge'))
      issues.push({ code: 'run_when_not_allowed', node_key: n.key });
  const ais = exec.filter((n) => n.node_kind === 'ai_agent');
  if (ais.length && ais.every((n) => n.run_when)) issues.push({ code: 'ai_all_conditional' });
  // where going back starts by default (06 §5.1a): a failed check goes back to an AI step before
  // it, a code review to the execution segment; a retest may also rerun a delivery step before it
  const r = g.retry_routing;
  for (const v of new Set([r.on_review_reject, r.on_human_takeover_submit, r.on_retest_fail]))
    if (writes.some((n) => n.key === v)) issues.push({ code: 'routing_acceptance', node_key: v! });
  if (r.on_gate_fail !== null && !ais.some((n) => n.key === r.on_gate_fail))
    issues.push({ code: 'routing_not_ai', node_key: r.on_gate_fail });
  for (const v of [r.on_review_reject, r.on_human_takeover_submit])
    if (v !== null && !exec.some((n) => n.key === v))
      issues.push({ code: 'routing_not_execution', node_key: v });
  if (r.on_retest_fail !== null) {
    const test = delivery.findIndex((n) => isTestRelease(n));
    const at = delivery.findIndex((n) => n.key === r.on_retest_fail);
    const ok =
      exec.some((n) => n.key === r.on_retest_fail) ||
      (at >= 0 && at <= test && !['human_gate', 'plugin_step'].includes(delivery[at]!.node_kind));
    if (!ok) issues.push({ code: 'routing_invalid', node_key: r.on_retest_fail });
  }
  return issues;
}

export const isTestRelease = (n: WorkflowNode) =>
  n.node_kind === 'release_deploy' && n.config.stage === 'test';
export const isProdRelease = (n: WorkflowNode) =>
  n.node_kind === 'release_deploy' && n.config.stage === 'production';
/**
 * The stages a delivery runs (06 §17.1 item 5): from the started flow's plan (skipped steps left
 * out), before that from the round's workflow version. Both false: a single trunk.
 */
export const DeliveryStages = Type.Object({
  test: Type.Boolean(),
  production: Type.Boolean(),
});
export type DeliveryStages = Static<typeof DeliveryStages>;

/**
 * 一步一点 (06 §16.20.1 U9): the test release is not started by the passed review, and then every step
 * of the delivery waits for its own click, whether or not this round's conditions run the test.
 */
export const stepByStep = (nodes: WorkflowNode[]) =>
  nodes.some((n) => isTestRelease(n) && n.config.auto_start === false);

export const isMainMerge = (n: WorkflowNode) =>
  n.node_kind === 'cr_merge' && n.config.direction === 'to_main';
export const isApproval = (n: WorkflowNode) =>
  n.node_kind === 'human_gate' && n.config.gate === 'approval';

/**
 * The delivery steps the core runs (06 §3.3, §5.1a item 1): at most one test release (with or
 * without a retest), one merge to main, one production release, and approvals anywhere. Production
 * comes last and runs a main that has the fix: merged by itself (`merge_main`) or by the merge step
 * before it. An empty delivery is allowed: the ticket is done once approved.
 */
function deliveryIssues(all: WorkflowNode[]): WorkflowIssue[] {
  // plugin steps may stand anywhere and change nothing about the order of the core's own
  const delivery = all.filter((n) => n.node_kind !== 'plugin_step');
  const issues: WorkflowIssue[] = [];
  for (const n of delivery)
    if (!isTestRelease(n) && !isProdRelease(n) && !isMainMerge(n) && !isApproval(n))
      issues.push({ code: 'kind_not_in_delivery', node_key: n.key });
  if (issues.length) return issues;
  const tests = delivery.filter(isTestRelease);
  const prods = delivery.filter(isProdRelease);
  const mains = delivery.filter(isMainMerge);
  for (const xs of [tests, prods, mains])
    if (xs.length > 1) issues.push({ code: 'delivery_step_twice', node_key: xs[1]!.key });
  if (issues.length) return issues;
  const at = (n: WorkflowNode | undefined) => (n ? delivery.indexOf(n) : -1);
  const [test, prod, main] = [tests[0], prods[0], mains[0]];
  if (prod && delivery.slice(at(prod) + 1).some((n) => !isApproval(n)))
    issues.push({ code: 'production_not_last', node_key: prod.key });
  if (test && ((main && at(main) < at(test)) || (prod && at(prod) < at(test))))
    issues.push({ code: 'delivery_order', node_key: test.key });
  if (prod?.config.merge_main && main)
    issues.push({ code: 'main_merged_twice', node_key: main.key });
  if (prod && !prod.config.merge_main && !main)
    issues.push({ code: 'production_without_main', node_key: prod.key });
  return issues;
}

/** Facts a round's conditions are tested against (RUN_WHEN_FIELDS). Repos: any of the round's. */
export interface RunWhenFacts {
  'repo.verify_strategy': string[];
  'ticket.source_type': string;
  'ticket.priority': string;
  'round.cause': string;
}

/** Whether a step runs (06 §5.1a item 2): a rule list, never code. No condition runs it. */
export function runWhenMatches(rw: RunWhen | null, f: RunWhenFacts): boolean {
  if (!rw || !rw.rules.length) return true;
  const test = (r: RunWhen['rules'][number]) => {
    const have = ([] as string[]).concat(f[r.field]);
    const want = ([] as string[]).concat(r.value);
    const hit = have.some((h) => want.includes(h));
    return r.op === 'eq' || r.op === 'in' ? hit : !hit;
  };
  return rw.match === 'all' ? rw.rules.every(test) : rw.rules.some(test);
}

// ---------- API ----------

export const WorkflowVersionView = Type.Object({
  id: Type.String(),
  version_no: Type.Integer(),
  published_at: Type.String(),
  published_by: Type.Union([Type.String(), Type.Null()]),
  note: Type.Union([Type.String(), Type.Null()]),
  preset_key: Type.Union([Type.String(), Type.Null()]),
});
export type WorkflowVersionView = Static<typeof WorkflowVersionView>;

export const WorkflowTemplateView = Type.Object({
  id: Type.String(),
  project_id: Type.String(),
  name: Type.String(),
  /** the version new rounds bind */
  current: WorkflowVersionView,
  graph: WorkflowGraph,
  /** unpublished edits, null when none */
  draft: Type.Union([WorkflowGraph, Type.Null()]),
  draft_issues: Type.Array(
    Type.Object({ code: Type.String(), node_key: Type.Optional(Type.String()) }),
  ),
  /** what enabled plugins offer as steps */
  plugin_steps: Type.Array(WorkflowPluginStep),
  /** optimistic lock for draft edits */
  rev: Type.Integer(),
  /** open tickets whose current round runs an older version (they keep it to the end) */
  tickets_on_older: Type.Integer(),
  can_edit: Type.Boolean(),
});
export type WorkflowTemplateView = Static<typeof WorkflowTemplateView>;

export const SaveWorkflowDraftRequest = Type.Object(
  { graph: WorkflowGraph, rev: Type.Integer() },
  { additionalProperties: false },
);
export type SaveWorkflowDraftRequest = Static<typeof SaveWorkflowDraftRequest>;

export const PublishWorkflowRequest = Type.Object(
  { rev: Type.Integer(), note: Type.Optional(Type.String({ maxLength: 200 })) },
  { additionalProperties: false },
);
export type PublishWorkflowRequest = Static<typeof PublishWorkflowRequest>;

export const UseWorkflowPresetRequest = Type.Object(
  {
    preset_key: Type.Enum(WORKFLOW_PRESETS),
    rev: Type.Integer(),
  },
  { additionalProperties: false },
);
export type UseWorkflowPresetRequest = Static<typeof UseWorkflowPresetRequest>;

export const ActivateWorkflowVersionRequest = Type.Object(
  { rev: Type.Integer() },
  { additionalProperties: false },
);
export type ActivateWorkflowVersionRequest = Static<typeof ActivateWorkflowVersionRequest>;

export const WorkflowVersionList = Type.Object({
  items: Type.Array(WorkflowVersionView),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
});
export type WorkflowVersionList = Static<typeof WorkflowVersionList>;

export const WorkflowVersionDetail = Type.Object({
  version: WorkflowVersionView,
  graph: WorkflowGraph,
});
export type WorkflowVersionDetail = Static<typeof WorkflowVersionDetail>;
