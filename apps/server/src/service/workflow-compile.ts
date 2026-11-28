// Compiles a workflow version into the frozen plan of one flow (docs/06 §3.6, §5.1). Pure: the
// round's facts (branch, material, environment) come in, a Plan comes out. The code-review gate ends
// a round; what follows it is the delivery of the approved round (delivery-service).
import { isCodeReview, workflowChain, type WorkflowGraph } from '@cloudcraft/core-protocol';
import { PLAN_SCHEMA_VERSION, type Plan, type PlanNode } from '../orchestrator/advance.ts';

/** Host tools among a node's tools; the engine's own tools are gated by the host per node. */
const HOST_TOOLS = new Set(['submit_delivery']);

export interface RoundFacts {
  repos: Plan['repos'];
  branch: string;
  /** first round: start a new branch (a free name if this one is taken), never continue one */
  fresh: boolean;
  material: Record<string, unknown>;
  envUrl: string | null;
}

/** The execution segment of the version: prepare … AI … machine check, then the code review. */
export function compileRound(g: WorkflowGraph, f: RoundFacts): Plan {
  const chain = workflowChain(g)!;
  const review = chain.findIndex(isCodeReview);
  const nodes = chain.slice(0, review + 1).map((n): PlanNode => {
    const base = { key: n.key, node_kind: n.node_kind, title: n.title };
    switch (n.node_kind) {
      case 'host_prepare':
        return {
          ...base,
          kind: 'auto',
          config: { branch: f.branch, ...(f.fresh ? { fresh: true } : {}) },
        };
      case 'ai_agent': {
        const tools = (n.config.allowed_tools as string[] | undefined) ?? [];
        const instructions = n.skill_bindings.node_instructions.trim();
        return {
          ...base,
          kind: 'auto',
          config: {
            branch: f.branch,
            material: f.material,
            stage_mode: n.stage_mode,
            milestones: n.config.milestones ?? [],
            require_repro: n.config.require_repro !== false,
            allowed_tools: tools.filter((t) => HOST_TOOLS.has(t)),
            ...(instructions ? { instructions } : {}),
          },
        };
      }
      case 'deterministic_verify':
        // the host replays the delivery: repro tests, the browser repro, the push (06 §5.7)
        return {
          ...base,
          kind: 'auto',
          config: {
            action: 'replay',
            checks: n.config.checks ?? [],
            gate: n.config.gate ?? 'hard',
            ...(f.envUrl ? { env_url: f.envUrl } : {}),
          },
        };
      default:
        return { ...base, kind: 'human' };
    }
  });
  return { plan_schema_version: PLAN_SCHEMA_VERSION, repos: f.repos, nodes };
}
