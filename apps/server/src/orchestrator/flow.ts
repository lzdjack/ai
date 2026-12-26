// Applies advance() to the database (docs/06 §3.6). Runs inside the caller's transaction — the same
// one as the write that produced the signal — after locking the flow instance row.
import { deliveryRejected, isAiTaskNode } from '@cloudcraft/core-protocol';
import { asc, eq, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { flowInstances, nodeRuns, rounds } from '../db/schema/index.ts';
import { NotFoundError, insertRow, updateRow } from '../db/write.ts';
import { publish } from '../service/changes.ts';
import { approvalOpened } from '../service/delivery-service.ts';
import { freezeApprovedRound } from '../service/eval-case-service.ts';
import { stopRunsOf } from '../service/plugin-run-service.ts';
import {
  PLAN_SCHEMA_VERSION,
  advance,
  type Command,
  type FlowStatus,
  type Plan,
  type PlanNode,
  type Signal,
} from './advance.ts';
import { cancelWork, enqueueWork } from './queue.ts';

export const RUN_NODE = 'run_node';
/** work for the Bot executor, handed out over RunnerTransport (06 §2.12, §5.3a) */
export const BOT_STEP = 'bot_step';

/** work for the release executor: merges and craft publish / release / verify (06 §1.2, §7.1) */
export const RELEASE_STEP = 'release_step';

/** a plugin's tool as a step of a flow (06 §12.2), run by cc-sys in a thread */
export const PLUGIN_STEP = 'plugin_step';

/**
 * A round's AI step, done by an AI colleague's task (06 §16.2 D6): cc-sys opens the task and watches
 * it until it hands over or ends (ai-node-service.ts); `stop` takes the task back.
 */
export const AI_TASK_STEP = 'ai_task_step';

/** Node kinds that run in the code sandbox of a Bot executor (06 §5.1). */
export const BOT_NODE_KINDS = new Set([
  'host_prepare',
  'deterministic_verify',
  // a command of a workspace's own YAML plugin (06 §12.1 L1)
  'plugin_command',
]);
/** craft slots the release executor runs; build runs in a build sandbox, notify in cc-sys */
const RELEASE_SLOTS = new Set(['publish', 'release', 'verify', 'rollback']);

/**
 * Who runs an auto node: the Bot executor for sandbox nodes and craft build (no credentials, no
 * network), the release executor for merges and the publish / release / verify slots (credentials,
 * never repository code), cc-sys workers for the rest (opening MRs, notifications).
 */
export function workKindFor(node: PlanNode | undefined) {
  const kind = node?.node_kind;
  const c = node?.config ?? {};
  // an AI step is a task of the AI colleague's, not a step of an executor (06 §16.16)
  if (isAiTaskNode(kind)) return AI_TASK_STEP;
  if (kind && BOT_NODE_KINDS.has(kind)) return BOT_STEP;
  if (kind === 'release_deploy' && c.slot === 'build') return BOT_STEP;
  // a command release deploys with the repository's own command: repository code, so a Bot executor
  if (kind === 'release_deploy' && c.by_command && RELEASE_SLOTS.has(String(c.slot)))
    return BOT_STEP;
  // a bundle's package publish and dependency upgrade build repository code (04 §5)
  if (kind === 'package_publish' || kind === 'dep_upgrade') return BOT_STEP;
  // a trial merge, and a test branch's conflict resolved by the Bot on a port/ branch (06 §6.5)
  if (kind === 'cr_merge' && c.step === 'trial') return BOT_STEP;
  if (kind === 'release_deploy' && RELEASE_SLOTS.has(String(c.slot))) return RELEASE_STEP;
  if (kind === 'cr_merge' && c.step === 'merge') return RELEASE_STEP;
  if (kind === 'plugin_step') return PLUGIN_STEP;
  return RUN_NODE;
}

/**
 * A step of a ticket's flow moved: tells the screens showing that ticket (06 §3.7). What they show
 * under a ticket changes together with one of these or with the ticket's own row.
 */
export async function publishNodeRun(
  tx: Tx,
  ctx: ActorCtx,
  ticketId: string | null,
  run: typeof nodeRuns.$inferSelect,
) {
  if (!ticketId) return;
  await publish(tx, ctx, {
    entity: 'node_run',
    entityId: run.id,
    op: 'upsert',
    rev: run.rev,
    projectId: run.projectId,
    row: { ticket_id: ticketId, node_key: run.nodeKey, status: run.status },
  });
}

/** A round's fence; its flow's first step opens before the round is linked, a new round has 1. */
async function roundFence(tx: Tx, roundId: string | null) {
  if (!roundId) return 1;
  const [r] = await tx
    .select({ fence: rounds.fenceToken })
    .from(rounds)
    .where(eq(rounds.id, roundId));
  return r?.fence ?? 1;
}

/** The swappable seam in front of the orchestration engine (06 §3.6 item 8). */
export interface OrchestratorPort {
  startFlow(
    tx: Tx,
    ctx: ActorCtx,
    f: {
      projectId: string;
      kind:
        | 'round'
        | 'delivery'
        | 'bundle'
        | 'eval'
        | 'trial_build'
        | 'health_check'
        | 'rollback'
        | 'plugin_run';
      plan: Plan;
      /** what it was started by */
      parent?: { type: string; id: string };
    },
  ): Promise<string>;
  signal(tx: Tx, ctx: ActorCtx, flowInstanceId: string, signal: Signal): Promise<Command[]>;
}

async function signal(
  tx: Tx,
  ctx: ActorCtx,
  flowInstanceId: string,
  s: Signal,
): Promise<Command[]> {
  const locked = await tx
    .select()
    .from(flowInstances)
    .where(eq(flowInstances.id, flowInstanceId))
    .for('update');
  const flow = locked[0];
  if (!flow) throw new NotFoundError(`flow instance ${flowInstanceId} not found`);
  const runs = await tx
    .select()
    .from(nodeRuns)
    .where(eq(nodeRuns.flowInstanceId, flowInstanceId))
    .orderBy(asc(nodeRuns.createdAt));
  const commands = advance(
    {
      status: flow.status as FlowStatus,
      plan: flow.plan as Plan,
      nodeRuns: runs.map((r) => ({
        ...r,
        error: r.errorRaw,
        rejected: r.errorRaw !== null && deliveryRejected(r.errorRaw),
      })),
    },
    s,
  );

  const opened = new Map<string, string>();
  const runKey = (c: { nodeKey: string; attemptNo: number; repoId: string | null }) =>
    `${c.nodeKey}#${c.attemptNo}#${c.repoId ?? ''}`;
  for (const c of commands) {
    switch (c.type) {
      case 'open_node': {
        // a skipped node is closed as it opens; an inherited one carries the earlier round's output
        // so whatever reads this flow's results finds it here (06 §5.1a skipped_inherited)
        const from = c.skip?.from_node_run_id
          ? (await tx.select().from(nodeRuns).where(eq(nodeRuns.id, c.skip.from_node_run_id)))[0]
          : undefined;
        const run = await insertRow(tx, ctx, nodeRuns, {
          projectId: flow.projectId,
          flowInstanceId,
          nodeKey: c.nodeKey,
          nodeKind: c.nodeKind,
          attemptNo: c.attemptNo,
          autoRetryNo: c.autoRetryNo,
          autoReturnNo: c.autoReturnNo,
          repoId: c.repoId,
          status: c.status,
          actorUserId: ctx.actorUserId,
          startedAt: sql`now()`,
          ...(c.skip
            ? {
                skipReason: c.skip.reason,
                finishedAt: sql`now()`,
                ...(from
                  ? {
                      structuredOutput: from.structuredOutput,
                      usedSkillVersions: from.usedSkillVersions,
                    }
                  : {}),
              }
            : {}),
        });
        opened.set(runKey(c), run.id);
        await publishNodeRun(tx, ctx, flow.ticketId, run);
        const node = (flow.plan as Plan).nodes.find((n) => n.key === c.nodeKey);
        if (c.status === 'waiting_human' && node?.config?.stage === 'approval')
          await approvalOpened(tx, ctx, flow, node, run.id);
        break;
      }
      case 'enqueue_work': {
        const nodeRunId = opened.get(runKey(c))!;
        const kind = workKindFor((flow.plan as Plan).nodes.find((n) => n.key === c.nodeKey));
        await enqueueWork(tx, ctx, {
          kind,
          singletonKey: `node_run:${nodeRunId}`,
          payload: {
            flow_instance_id: flowInstanceId,
            node_run_id: nodeRunId,
            // a round's step is bound to who works on the round now (06 §3.1 我来接手)
            ...(flow.kind === 'round' && (kind === BOT_STEP || kind === AI_TASK_STEP)
              ? { fence_token: await roundFence(tx, flow.roundId) }
              : {}),
          },
        });
        // 一次修复的最长时间（全局 AI，06 §5.4）：到点还在做就停下交给人（ai-node-service.ts）
        const minutes = (
          (flow.plan as Plan).nodes.find((n) => n.key === c.nodeKey)?.config?.limits as
            { timeout_minutes?: number } | undefined
        )?.timeout_minutes;
        if (kind === AI_TASK_STEP && minutes)
          await enqueueWork(tx, ctx, {
            kind: AI_TASK_STEP,
            singletonKey: `ai_task_timeout:${nodeRunId}`,
            payload: { flow_instance_id: flowInstanceId, node_run_id: nodeRunId, limit: 'timeout' },
            runAfter: new Date(Date.now() + minutes * 60_000),
          });
        break;
      }
      case 'close_node': {
        // a step that is stopped gives its work back. A leased sandbox or plugin step is cut off; a step with
        // outside effects (merge, publish, release) is left to write back what it did. The work
        // item goes first: executors lock it before the node run, too
        await cancelWork(tx, {
          singletonKey: `ai_task_timeout:${c.nodeRunId}`,
          queuedOnly: true,
        });
        if (c.status === 'cancelled') {
          const key = `node_run:${c.nodeRunId}`;
          await cancelWork(tx, {
            singletonKey: key,
            kinds: [BOT_STEP, PLUGIN_STEP, AI_TASK_STEP],
          });
          await cancelWork(tx, { singletonKey: key, queuedOnly: true });
          // the task doing an AI step stops too, in its owner's name (ai-node-service.ts)
          const stopped = runs.find((r) => r.id === c.nodeRunId);
          const of = (flow.plan as Plan).nodes.find((n) => n.key === stopped?.nodeKey);
          // so does the one resolving a trial merge's conflict (06 §6.5)
          const resolving =
            (stopped?.structuredOutput as { resolve?: boolean } | null)?.resolve === true;
          if (workKindFor(of) === AI_TASK_STEP || resolving)
            await enqueueWork(tx, ctx, {
              kind: AI_TASK_STEP,
              singletonKey: `ai_task_stop:${c.nodeRunId}`,
              payload: { flow_instance_id: flowInstanceId, node_run_id: c.nodeRunId, stop: true },
            });
          if (
            (flow.plan as Plan).nodes.some(
              (n) =>
                n.node_kind === 'plugin_step' &&
                runs.some((r) => r.id === c.nodeRunId && r.nodeKey === n.key),
            )
          )
            await stopRunsOf(tx, ctx, c.nodeRunId);
        }
        const run = await updateRow(tx, ctx, nodeRuns, c.nodeRunId, {
          status: c.status,
          // keep what the executor wrote back unless the orchestrator has its own reason
          ...(c.error !== undefined ? { errorRaw: c.error } : {}),
          finishedAt: sql`now()`,
        });
        await publishNodeRun(tx, ctx, flow.ticketId, run);
        break;
      }
      case 'finish_flow':
        await updateRow(tx, ctx, flowInstances, flowInstanceId, { status: c.status });
        // the ticket is released: its approved round joins the eval set (06 §8 item 6)
        if (c.status === 'done' && flow.kind === 'delivery' && flow.roundId)
          await freezeApprovedRound(tx, ctx, flow.roundId);
        break;
    }
  }
  return commands;
}

export const pgOrchestrator: OrchestratorPort = {
  async startFlow(tx, ctx, f) {
    const flow = await insertRow(tx, ctx, flowInstances, {
      projectId: f.projectId,
      kind: f.kind,
      plan: f.plan,
      planSchemaVersion: PLAN_SCHEMA_VERSION,
      ...(f.parent ? { parentRefType: f.parent.type, parentRefId: f.parent.id } : {}),
    });
    await signal(tx, ctx, flow.id, { type: 'start' });
    return flow.id;
  },
  signal,
};
