// advance(): the pure step function of orchestration (docs/06 §3.6).
// Input: the frozen plan, the instance's node runs and one signal. Output: commands. No I/O, so it
// can be property-tested and replayed; flow.ts applies the commands inside the caller's transaction.
//
// Plan v1: a linear list of auto / human nodes. A node may fan out per repo (06 §5.1a: all must
// succeed by default, or allow partial continue) and may route its failure back to an earlier node
// (`on_fail`, compiled from retry_routing.on_gate_fail). People can send the flow back to any node
// (`rework`, the "all nodes" dropdown of §5.1a). A hold_on_fail node that failed waits for a person
// like an interruption does. Every retry appends attempt_no + 1 rows.
// A node compiled with `skip` is passed over: it gets a closed `skipped` row (its condition did not
// hold) or `skipped_inherited` row (a later round started after it and keeps the earlier round's
// result), and the next node opens. Sending the flow back to a skipped node runs it.
// A step that could not be run (the executor says `retryable`, 06 §5.8) is run again by itself while its
// auto retries last (`auto_retry`); auto_retry_no counts them and starts over when a person sends the
// flow back.
// An AI node that asked people (06 §5.6) closes like an interruption: the flow waits, and the answer
// sends it back to that node (rework to itself).

import type { RepoSpec } from '@cloudcraft/core-protocol';

export const PLAN_SCHEMA_VERSION = 1;

export type NodeKind = 'auto' | 'human';

export interface PlanNode {
  key: string;
  kind: NodeKind;
  /** workflow node kind (06 §2.4); decides who runs an auto node, see flow.ts workKindFor */
  node_kind?: string;
  /** the node's title in the template version, for progress bars */
  title?: string;
  /** node config frozen from the template version (tools, commands, gate switches) */
  config?: Record<string, unknown>;
  /** one node run per repo in `plan.repos` (06 §2.4 fanout_mode = per_repo) */
  per_repo?: boolean;
  /** how per-repo runs join; default all_must_succeed */
  join?: 'all_must_succeed' | 'allow_partial_continue';
  /**
   * when the node ran and turned the work down (`rejected`), go back to `rework_to` by itself, at
   * most `max_returns` times since a person last sent the flow on (06 §5.7). Any other failure does
   * not go back: doing the work again would not change it.
   */
  on_fail?: { rework_to: string; max_returns: number };
  /**
   * on failure (once on_fail no longer applies) the flow stays open and waits for a person to retry
   * this node or send it back, instead of failing the flow: steps with outside effects (merge,
   * publish, release) are retried by people, never automatically (06 §3.3).
   */
  hold_on_fail?: boolean;
  /**
   * how often the node is run again by itself when it could not be run (retryable), before
   * on_fail / hold_on_fail apply (06 §5.8). Set on a round's sandbox steps; without it never.
   */
  auto_retry?: number;
  /** passed over when reached (06 §5.1a run_when, skipped_inherited); a rework to it runs it */
  skip?: PlanSkip;
}

export interface PlanSkip {
  status: 'skipped' | 'skipped_inherited';
  /** run_when, or the round the result is inherited from */
  reason: string;
  /** skipped_inherited: the earlier node run whose result stands */
  from_node_run_id?: string;
}

/** A repo of the round as frozen into the plan: where to clone it and how to build it. No secrets. */
export type { RepoSpec };

export interface Plan {
  plan_schema_version: typeof PLAN_SCHEMA_VERSION;
  nodes: PlanNode[];
  /** repos of the round, in dependency order */
  repos?: RepoSpec[];
}

export type FlowStatus = 'running' | 'done' | 'failed' | 'cancelled';
export type NodeStatus =
  'running' | 'waiting_human' | 'done' | 'failed' | 'cancelled' | 'skipped' | 'skipped_inherited';

export interface NodeRunView {
  id: string;
  nodeKey: string;
  attemptNo: number;
  repoId: string | null;
  status: string;
  /** `interrupted` marks a run that died with an external side effect in flight */
  error?: string | null;
  /** automatic retries up to this run since a person last sent the flow on */
  autoRetryNo: number;
  /** how often on_fail sent the flow back up to this run since then */
  autoReturnNo: number;
  /** it failed because it ran and turned down what it checked */
  rejected?: boolean;
}

export interface FlowView {
  status: FlowStatus;
  plan: Plan;
  nodeRuns: NodeRunView[];
}

export type Signal =
  | { type: 'start' }
  /**
   * An executor or a person finished a node run. `interrupted`: the run died while an external
   * side effect was in flight (06 §3.6 item 5) — the run fails and the flow waits for a person to
   * retry or send it back, instead of routing automatically. `asked`: an AI node stopped with a
   * question for people; it fails and the flow waits for the answer the same way. `retryable`: it
   * failed because it could not be run, not because of what it found; `workspaceLost`: what earlier
   * steps left in the workspace is gone.
   */
  | {
      type: 'node_finished';
      nodeRunId: string;
      outcome: 'done' | 'failed' | 'interrupted' | 'asked';
      retryable?: boolean;
      workspaceLost?: boolean;
    }
  /** a person sends the flow back to any node of the plan (retrying a node is rework to itself) */
  | { type: 'rework'; toNodeKey: string }
  /** a person takes the work over (06 §3.1 我来接手): what runs stops, the flow waits for a rework */
  | { type: 'hold' }
  | { type: 'cancel' };

export type Command =
  | {
      type: 'open_node';
      nodeKey: string;
      nodeKind: NodeKind;
      attemptNo: number;
      /** above 0: opened by an automatic retry, or after one that went back further */
      autoRetryNo: number;
      /** above 0: opened after on_fail sent the flow back this many times */
      autoReturnNo: number;
      repoId: string | null;
      status: 'running' | 'waiting_human' | 'skipped' | 'skipped_inherited';
      /** skipped rows: why, and the run whose result is inherited */
      skip?: PlanSkip;
    }
  /** work for the node run opened by the preceding open_node with the same key, attempt and repo */
  | { type: 'enqueue_work'; nodeKey: string; attemptNo: number; repoId: string | null }
  | {
      type: 'close_node';
      nodeRunId: string;
      status: 'done' | 'failed' | 'cancelled';
      error?: string;
    }
  | { type: 'finish_flow'; status: 'done' | 'failed' | 'cancelled' };

export const INTERRUPTED = 'interrupted';
/** the error of a node run that ended with a question for people */
export const ASKED = 'asked';
/** a person decides what happens after these, not on_fail or the flow's end */
const WAITS_FOR_PEOPLE = new Set([INTERRUPTED, ASKED]);

const ACTIVE = new Set(['running', 'waiting_human']);
export const isActive = (r: { status: string }) => ACTIVE.has(r.status);

/** Opens a node attempt, one run per repo when it fans out; a skipped one is opened closed. */
function open(
  plan: Plan,
  node: PlanNode,
  no: { attemptNo: number; autoRetryNo: number; autoReturnNo: number },
  skip?: PlanSkip,
): Command[] {
  const { attemptNo } = no;
  const repos: (string | null)[] =
    node.per_repo && plan.repos?.length ? plan.repos.map((r) => r.id) : [null];
  return repos.flatMap((repoId): Command[] =>
    skip
      ? [
          {
            type: 'open_node',
            nodeKey: node.key,
            nodeKind: node.kind,
            ...no,
            repoId,
            status: skip.status,
            skip,
          },
        ]
      : [
          {
            type: 'open_node',
            nodeKey: node.key,
            nodeKind: node.kind,
            ...no,
            repoId,
            status: node.kind === 'human' ? 'waiting_human' : 'running',
          },
          // human nodes only wait for a signal; auto nodes need someone to run them
          ...(node.kind === 'auto'
            ? [{ type: 'enqueue_work' as const, nodeKey: node.key, attemptNo, repoId }]
            : []),
        ],
  );
}

const lastAttempt = (runs: NodeRunView[], key: string) =>
  Math.max(0, ...runs.filter((r) => r.nodeKey === key).map((r) => r.attemptNo));

/**
 * Opens the node at `index`, passing over skipped nodes after it (or the flow is done). `run` makes
 * the first node run even if it is compiled to be skipped: a person or a route chose it. `retries` is
 * the auto_retry_no the flow goes on with: the chosen step and those that have run before take it over
 * (an automatic retry may have gone back past them), a step reached for the first time starts at 0.
 * `returns` is the auto_return_no, the same for every step the flow goes on with.
 */
function enter(
  flow: FlowView,
  index: number,
  cmds: Command[],
  { run = false, retries = 0, returns = 0 } = {},
): Command[] {
  const { nodes } = flow.plan;
  const out = [...cmds];
  for (let i = index; ; i++) {
    const n = nodes[i];
    if (!n) return [...out, { type: 'finish_flow', status: 'done' }];
    const last = lastAttempt(flow.nodeRuns, n.key);
    const chosen = run && i === index;
    const no = {
      attemptNo: last + 1,
      autoRetryNo: chosen || last > 0 ? retries : 0,
      autoReturnNo: returns,
    };
    if (!n.skip || chosen) return [...out, ...open(flow.plan, n, no)];
    out.push(...open(flow.plan, n, no, n.skip));
  }
}

const indexOf = (flow: FlowView, key: string) => flow.plan.nodes.findIndex((n) => n.key === key);

function openNext(flow: FlowView, after: PlanNode, run: NodeRunView, cmds: Command[]): Command[] {
  return enter(flow, indexOf(flow, after.key) + 1, cmds, {
    retries: run.autoRetryNo,
    returns: run.autoReturnNo,
  });
}

/** Closes every active run that `cmds` does not close already. */
function closeActive(flow: FlowView, cmds: Command[] = []): Command[] {
  const closed = new Set(cmds.flatMap((c) => (c.type === 'close_node' ? [c.nodeRunId] : [])));
  return flow.nodeRuns
    .filter((r) => isActive(r) && !closed.has(r.id))
    .map((r): Command => ({ type: 'close_node', nodeRunId: r.id, status: 'cancelled' }));
}

function rework(
  flow: FlowView,
  to: PlanNode,
  cmds: Command[],
  by: { retries?: number; returns?: number } = {},
): Command[] {
  return enter(flow, indexOf(flow, to.key), [...cmds, ...closeActive(flow, cmds)], {
    run: true,
    ...by,
  });
}

/**
 * Where a step that did not get done starts again, by itself or because a person sends it on. An AI
 * step runs in a clean workspace, and a check may find that its workspace is gone: either way what the
 * AI steps left there is lost, so the first AI step that runs does its work again (after a hand-over
 * there is none: the workspace is prepared again). Anything else runs again where it is.
 */
export function retryAt(plan: Plan, node: PlanNode, workspaceLost: boolean): PlanNode {
  if (node.node_kind !== 'ai_agent' && !workspaceLost) return node;
  const before = plan.nodes.slice(0, plan.nodes.findIndex((n) => n.key === node.key) + 1);
  return (
    before.find((n) => n.node_kind === 'ai_agent' && !n.skip) ??
    (workspaceLost ? before.find((n) => n.node_kind === 'host_prepare') : undefined) ??
    node
  );
}

function nodeFinished(flow: FlowView, s: Extract<Signal, { type: 'node_finished' }>): Command[] {
  const run = flow.nodeRuns.find((r) => r.id === s.nodeRunId);
  // late or duplicate signals for a run that is no longer active change nothing
  if (!run || !isActive(run)) return [];
  const node = flow.plan.nodes.find((n) => n.key === run.nodeKey)!;
  const close: Extract<Command, { type: 'close_node' }> =
    s.outcome === 'interrupted' || s.outcome === 'asked'
      ? {
          type: 'close_node',
          nodeRunId: run.id,
          status: 'failed',
          error: s.outcome === 'asked' ? ASKED : INTERRUPTED,
        }
      : { type: 'close_node', nodeRunId: run.id, status: s.outcome };
  const cmds: Command[] = [close];

  // the join: all runs of this node attempt (one per repo, or just this one)
  const siblings = flow.nodeRuns
    .filter((r) => r.nodeKey === run.nodeKey && r.attemptNo === run.attemptNo)
    .map((r) => (r.id === run.id ? { ...r, status: close.status, error: close.error } : r));
  if (siblings.some(isActive)) return cmds;
  // a person decides what happens after an interruption or a question, even if the other repos succeeded
  if (siblings.some((r) => WAITS_FOR_PEOPLE.has(r.error ?? ''))) return cmds;

  const ok = siblings.filter((r) => r.status === 'done').length;
  const succeeded = ok === siblings.length || (node.join === 'allow_partial_continue' && ok > 0);
  if (succeeded) return openNext(flow, node, run, cmds);

  // a fanned-out node is left to on_fail and people: some of its repos may have succeeded
  if (s.retryable && siblings.length === 1 && run.autoRetryNo < (node.auto_retry ?? 0)) {
    const to = retryAt(flow.plan, node, !!s.workspaceLost);
    // a step gone back to does not get retries back that it has used
    const used = flow.nodeRuns
      .filter((r) => r.nodeKey === to.key)
      .reduce((a, r) => (r.attemptNo > a.attemptNo ? r : a), run).autoRetryNo;
    return rework(flow, to, cmds, {
      retries: Math.max(run.autoRetryNo, used) + 1,
      returns: run.autoReturnNo,
    });
  }

  const back = node.on_fail && flow.plan.nodes.find((n) => n.key === node.on_fail!.rework_to);
  const rejected = siblings.every((r) => r.status !== 'failed' || r.rejected);
  if (back && rejected && run.autoReturnNo < node.on_fail!.max_returns)
    return rework(flow, back, cmds, { returns: run.autoReturnNo + 1 });
  if (node.hold_on_fail) return cmds;
  return [...cmds, { type: 'finish_flow', status: 'failed' }];
}

export function advance(flow: FlowView, signal: Signal): Command[] {
  if (flow.status !== 'running') return [];
  const { nodes } = flow.plan;

  switch (signal.type) {
    case 'start': {
      if (flow.nodeRuns.length > 0) return [];
      return enter(flow, 0, []);
    }

    case 'node_finished':
      return nodeFinished(flow, signal);

    case 'rework': {
      const to = nodes.find((n) => n.key === signal.toNodeKey);
      // before start there is nothing to send back; unknown nodes are rejected by the caller
      if (!to || flow.nodeRuns.length === 0) return [];
      return rework(flow, to, []);
    }

    case 'hold':
      return closeActive(flow);

    case 'cancel':
      return [...closeActive(flow), { type: 'finish_flow', status: 'cancelled' }];
  }
}
