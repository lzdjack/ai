// Compiles a workflow version into the frozen plan of one flow (docs/06 §3.6, §5.1). Pure: the
// round's facts (branch, material, environment) come in, a Plan comes out. The code-review gate ends
// a round; what follows it is the delivery of the approved round (delivery-service).
import {
  type BotEnvAccount,
  VERIFY_CHECKS,
  isAiTaskNode,
  isCodeReview,
  isTestRelease,
  runWhenMatches,
  workflowChain,
  type RestartChoices,
  type NodeSkills,
  type RatchetTest,
  type RoundLesson,
  type RunWhenFacts,
  type WorkflowGraph,
  type WorkflowNode,
} from '@cloudcraft/core-protocol';
import { PLAN_SCHEMA_VERSION, type Plan, type PlanNode } from '../orchestrator/advance.ts';

/** Host tools among a node's tools; the engine's own tools are gated by the host per node. */
const HOST_TOOLS = new Set(['submit_delivery', 'browser']);

export interface RoundFacts {
  repos: Plan['repos'];
  branch: string;
  /** first round: start a new branch (a free name if this one is taken), never continue one */
  fresh: boolean;
  material: Record<string, unknown>;
  envUrl: string | null;
  /** the environment is production: the Bot's browser may only look (06 §5.2) */
  envReadOnly?: boolean;
  /** the environment's accounts the Bot and the browser replay may sign in as (06 §5.2 browser_login) */
  envAccounts?: BotEnvAccount[];
  /** later rounds: what the last delivered round ended at, by repository name (06 §6.2) */
  prevHeads?: Record<string, string>;
  /** repro tests of sent-back rounds the machine check keeps running (06 §5.7 item 3) */
  ratchet?: RatchetTest[];
  /** what the steps' conditions test (06 §5.1a run_when) */
  conditions: RunWhenFacts;
  /**
   * sent back to a later step (06 §5.1a): the steps before `from` keep what the earlier round got
   * (skipped_inherited), except preparing, which always runs on the new round's workspace
   */
  inherit?: { from: string; round_no: number; runs: Record<string, InheritedRun> };
  /** the Skills each AI step loads, by node key (06 §5.9, skill-service) */
  skills: Record<string, NodeSkills>;
  /** what the team wrote down that this round carries (06 §16.20.1 item 13), the same for every AI step */
  lessons?: RoundLesson[];
  /** what every AI step carries from 全局 AI (ai-settings-service aiStepConfig) */
  ai?: Record<string, unknown>;
  /** how often a step that could not be run is run again by itself (06 §5.8) */
  autoRetry: number;
}

/** An earlier round's finished run of a step: its id and what it returned. */
export interface InheritedRun {
  id: string;
  output: Record<string, unknown> | null;
}

/** What a round's conditions test (RunWhenFacts): its repos, ticket and why it started. */
export const roundConditions = (
  repos: Plan['repos'],
  ticket: { sourceType: string; priority: string },
  cause: string,
): RunWhenFacts => ({
  'repo.verify_strategy': (repos ?? []).map((r) => r.verify_strategy ?? 'test_suite'),
  'ticket.source_type': ticket.sourceType,
  'ticket.priority': ticket.priority,
  'round.cause': cause,
});

/** What a plugin step runs, frozen into the plan. */
export const pluginStepConfig = (n: WorkflowNode) => ({
  plugin_id: String(n.config.plugin_id ?? ''),
  step_id: String(n.config.step_id ?? ''),
  arguments: (n.config.arguments as Record<string, unknown> | undefined) ?? {},
});

/** The execution segment of the version: prepare … AI … machine check, then the code review. */
export function compileRound(g: WorkflowGraph, f: RoundFacts): Plan {
  const chain = workflowChain(g)!;
  const review = chain.findIndex(isCodeReview);
  const exec = chain.slice(0, review);
  const picked = f.inherit ? exec.findIndex((n) => n.key === f.inherit!.from) : -1;
  // a conclusion that no code has to change leaves nothing to go on with: its step runs again
  // (the task of an AI step hands it over in task_delivery, 06 §16.2 D6)
  const concluded = exec.findIndex((n) => {
    const out = f.inherit?.runs[n.key]?.output;
    return !!(
      out?.diagnosis ?? (out?.task_delivery as { diagnosis?: unknown } | undefined)?.diagnosis
    );
  });
  const from = concluded >= 0 ? Math.min(picked, concluded) : picked;
  // what each step does this round: run, keep the earlier round's result, or skip by condition
  const skips = exec.map((n, i): PlanNode['skip'] => {
    const earlier = f.inherit?.runs[n.key];
    if (i > 0 && i < from && earlier)
      return {
        status: 'skipped_inherited',
        reason: `round:${f.inherit!.round_no}`,
        from_node_run_id: earlier.id,
      };
    if (!runWhenMatches(n.run_when, f.conditions)) return { status: 'skipped', reason: 'run_when' };
    return undefined;
  });
  // the last check before the review goes back to the AI step the template names (06 §5.1a
  // on_gate_fail); one the conditions leave out this round is not gone back to. A check set to only
  // remind goes on to the review instead (06 §5.7)
  const gate = exec.findLastIndex((n) => n.node_kind === 'deterministic_verify');
  const to = exec.findIndex((n) => n.key === g.retry_routing.on_gate_fail);
  const returns = (exec[gate]?.retry_policy.max_attempts ?? 1) - 1;
  const onFail =
    to >= 0 &&
    to < gate &&
    exec[gate]!.config.gate !== 'soft' &&
    skips[to]?.status !== 'skipped' &&
    returns > 0
      ? { on_fail: { rework_to: exec[to]!.key, max_returns: returns } }
      : {};
  // browser steps nobody replays prove nothing: the AI is not asked for any (06 §5.7)
  const replays = exec.some(
    (n, i) =>
      n.node_kind === 'deterministic_verify' &&
      !skips[i] &&
      ((n.config.checks as string[] | undefined) ?? VERIFY_CHECKS).includes('replay'),
  );
  const nodes = chain.slice(0, review + 1).map((n, i): PlanNode => {
    const base = {
      key: n.key,
      node_kind: n.node_kind,
      title: n.title,
      ...(skips[i] ? { skip: skips[i] } : {}),
      // a step that fails holds the round for a person (「补充后让 Bot 重试」, 06 §3.1), after it was
      // run again by itself when it could not be run (06 §5.8)
      ...(n.node_kind === 'host_prepare' ||
      isAiTaskNode(n.node_kind) ||
      n.node_kind === 'deterministic_verify' ||
      n.node_kind === 'plugin_step'
        ? { hold_on_fail: true, auto_retry: f.autoRetry }
        : {}),
    };
    switch (n.node_kind) {
      case 'host_prepare':
        return {
          ...base,
          kind: 'auto',
          config: { branch: f.branch, ...(f.fresh ? { fresh: true } : {}) },
        };
      case 'acceptance_test': {
        const instructions = n.skill_bindings.node_instructions.trim();
        const skills = f.skills[n.key];
        const model = String(n.config.model ?? '').trim();
        return {
          ...base,
          kind: 'auto',
          config: {
            branch: f.branch,
            material: f.material,
            ...(instructions ? { instructions } : {}),
            ...f.ai,
            // its own model instead of the one the round's route chose, thinking and all
            ...(model ? { model, thinking: 'default', route: null } : {}),
            ...(skills && (skills.rules.length || skills.catalog.length) ? { skills } : {}),
            ...(f.lessons?.length ? { lessons: f.lessons } : {}),
          },
        };
      }
      case 'ai_agent': {
        const tools = (n.config.allowed_tools as string[] | undefined) ?? [];
        const instructions = n.skill_bindings.node_instructions.trim();
        const skills = f.skills[n.key];
        // 「接着上一步继续」: the AI step before it that runs in this round (06 §5.1 ai_phase)
        const before =
          n.stage_mode === 'ai_phase'
            ? exec.findLast((x, k) => k < i && x.node_kind === 'ai_agent' && !skips[k])
            : undefined;
        return {
          ...base,
          kind: 'auto',
          config: {
            branch: f.branch,
            material: f.material,
            ...(before ? { continue_from: before.key } : {}),
            page_repro: n.config.page_repro !== false,
            allowed_tools: tools.filter((t) => HOST_TOOLS.has(t)),
            ...(tools.includes('edit_code') ? {} : { read_only: true }),
            ...(replays ? {} : { browser_replay: false }),
            // the Bot's own browser (06 §5.2): only with an environment to open
            ...(tools.includes('browser') && f.envUrl
              ? { browser: { env_url: f.envUrl, read_only: !!f.envReadOnly } }
              : {}),
            ...(f.envUrl && f.envAccounts?.length ? { env_accounts: f.envAccounts } : {}),
            ...(instructions ? { instructions } : {}),
            ...f.ai,
            ...(f.ratchet?.length
              ? { ratchet: [...new Set(f.ratchet.map((x) => `${x.repo}/${x.path}`))] }
              : {}),
            ...(skills && (skills.rules.length || skills.catalog.length) ? { skills } : {}),
            ...(f.lessons?.length ? { lessons: f.lessons } : {}),
          },
        };
      }
      case 'deterministic_verify':
        // the host replays the delivery: repro tests, the browser repro, the push (06 §5.7)
        return {
          ...base,
          ...(i === gate ? onFail : {}),
          kind: 'auto',
          config: {
            action: 'replay',
            checks: n.config.checks ?? [...VERIFY_CHECKS],
            gate: n.config.gate ?? 'hard',
            ...(f.envUrl ? { env_url: f.envUrl } : {}),
            ...(f.envUrl && f.envAccounts?.length ? { env_accounts: f.envAccounts } : {}),
            ...(f.prevHeads ? { prev_heads: f.prevHeads } : {}),
            ...(f.ratchet?.length ? { ratchet: f.ratchet } : {}),
          },
        };
      case 'plugin_step':
        return { ...base, kind: 'auto', config: pluginStepConfig(n) };
      default:
        return { ...base, kind: 'human' };
    }
  });
  return { plan_schema_version: PLAN_SCHEMA_VERSION, repos: f.repos, nodes };
}

/** The decision a send-back comes from: the code review, an MR review, a retest or an approval. */
export type RestartAt = 'code_review' | 'merge_review' | 'retest' | 'approval';

/**
 * The "all nodes" dropdown when sending back (06 §5.1a, 01 PC-打回原因): every node of the
 * version, 1 → N. Any execution step may be picked (the next round starts from it) but the one that
 * writes the acceptance tests: they are written once, before the change, and every round uses them; after a
 * retest or an approval also the test release that ran before it (rerun in place, no new round).
 * Preselected: retry_routing, or the first AI step when that cannot be picked here.
 */
export function restartChoices(
  g: WorkflowGraph,
  at: RestartAt,
  /** delivery steps (template keys) that ran before the decision and may run again in place */
  rerunnable: ReadonlySet<string> = new Set(),
): RestartChoices {
  const chain = workflowChain(g) ?? g.nodes;
  const review = chain.findIndex(isCodeReview);
  const inPlace = at === 'retest' || at === 'approval';
  const nodes = chain.map((n, i) => ({
    key: n.key,
    title: n.title,
    phase: n.phase,
    node_kind: n.node_kind,
    selectable:
      (review < 0 || i < review) && n.phase === 'execution'
        ? n.node_kind !== 'acceptance_test'
        : inPlace && isTestRelease(n) && rerunnable.has(n.key),
  }));
  const want = inPlace ? g.retry_routing.on_retest_fail : g.retry_routing.on_review_reject;
  const ok = (k: string | null) => !!k && nodes.some((n) => n.key === k && n.selectable);
  const firstAi = chain.find((n) => n.node_kind === 'ai_agent')?.key ?? null;
  return { nodes, default: ok(want) ? want : ok(firstAi) ? firstAi : null };
}
