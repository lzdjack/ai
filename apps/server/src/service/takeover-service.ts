// 「我来接手」(docs/06 §3.1, §5.6): a fixer stops the Bot on a running round, changes the same fix/
// branch locally and hands it to the machine gate.
//   take over: the steps of the flow stop and their work is taken back (flow.ts), the round's fence
//           goes up, the round is the person's; it stays fixing and waits for the hand-over
//   self-delivery: the branch must hold something on the platform; the same flow then goes on as
//           prepare → (AI steps passed over) → machine check → review, a failed check waits for the
//           person again
//   give up: the round stops, the next one starts on the same branch
//   stop (停止本轮): the Bot's round stops, the ticket waits in 需要协助 until 「重新开始」 starts the next
// Network calls stay outside transactions. Locks: the round's queued delivery, then its flow, then the
// ticket and the round — the order the write-backs take them in.
import type {
  HumanDelivery,
  RestartChoices,
  SelfDeliveryRequest,
  TakeoverInfo,
  WorkflowGraph,
} from '@cloudcraft/core-protocol';
import { ROUND_STOPPED, workflowChain } from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  flowInstances,
  nodeRuns,
  projects,
  repos,
  roundRepoSlices,
  rounds,
  tickets,
} from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { isActive, type Plan } from '../orchestrator/advance.ts';
import { pgOrchestrator } from '../orchestrator/flow.ts';
import { cancelWork } from '../orchestrator/queue.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { settleTicketNotices } from './notify-service.ts';
import { preparedBranch } from './runner-service.ts';
import { opened, projectRepoSpecs, type SourceSettings } from './source-service.ts';
import { deliverKey, fixes, startRound, ticketSummary } from './ticket-service.ts';
import { graphOfVersion } from './workflow-service.ts';

type Ticket = typeof tickets.$inferSelect;
type Round = typeof rounds.$inferSelect;
type Flow = typeof flowInstances.$inferSelect;
interface Current {
  t: Ticket;
  round: Round;
  flow: Flow;
  plan: Plan;
}

const ACTIVE: string[] = ['fixing', 'needs_help'];

/** The ticket with the round it runs; only its fixers take part in a takeover. */
async function current(tx: Tx, userId: string, ticketId: string): Promise<Current> {
  const [t] = await tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)));
  if (!t) throw new ApiFailure(404, 'ticket.not_found');
  if (!(await fixes(tx, userId, ticketId))) throw new ApiFailure(403, 'takeover.not_assignee');
  const [row] = await tx
    .select({ round: rounds, flow: flowInstances })
    .from(rounds)
    .innerJoin(flowInstances, eq(flowInstances.id, rounds.flowInstanceId))
    .where(
      and(
        eq(rounds.ticketId, ticketId),
        eq(rounds.roundNo, t.currentRound),
        inArray(rounds.status, ACTIVE),
        isNull(rounds.deletedAt),
      ),
    );
  if (!row) throw new ApiFailure(409, 'takeover.not_running');
  return { t, ...row, plan: row.flow.plan as Plan };
}

/**
 * Locks the round a ticket runs, in the order the write-backs take them; a ticket that runs none, or
 * whose round changed meanwhile, says so when it is read again.
 */
export async function lockRound(tx: Tx, ticketId: string): Promise<void> {
  const [round] = await tx
    .select({ id: rounds.id, flowId: rounds.flowInstanceId })
    .from(rounds)
    .innerJoin(
      tickets,
      and(eq(tickets.id, rounds.ticketId), eq(tickets.currentRound, rounds.roundNo)),
    )
    .where(and(eq(rounds.ticketId, ticketId), isNull(rounds.deletedAt)));
  if (round) {
    await tx.execute(sql`
      select id from work_items where singleton_key = ${deliverKey(round.id)}
         and status in ('queued', 'leased') for update`);
    await tx.execute(sql`select id from flow_instances where id = ${round.flowId} for update`);
  }
  await tx.execute(sql`select id from tickets where id = ${ticketId} for update`);
  if (round) await tx.execute(sql`select id from rounds where id = ${round.id} for update`);
}

/** A round the Bot works on: what may be taken over. */
export async function takeable(tx: Tx, userId: string, ticketId: string): Promise<Current> {
  const c = await current(tx, userId, ticketId);
  if (c.round.executorType === 'human') throw new ApiFailure(409, 'takeover.already');
  if (c.flow.status !== 'running') throw new ApiFailure(409, 'takeover.not_running');
  return c;
}

/** A round a person took over. */
export async function taken(tx: Tx, userId: string, ticketId: string): Promise<Current> {
  const c = await current(tx, userId, ticketId);
  if (c.round.executorType !== 'human' || !c.round.takeoverBranch)
    throw new ApiFailure(409, 'takeover.not_taken');
  return c;
}

/** The Bot's round, which its fixer may stop. */
export async function stoppable(tx: Tx, userId: string, ticketId: string): Promise<Current> {
  const c = await current(tx, userId, ticketId);
  if (c.round.executorType === 'human') throw new ApiFailure(409, 'ticket.stop_taken');
  return c;
}

async function publishTicket(tx: Tx, ctx: ActorCtx, t: Ticket) {
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: t.id,
    op: 'upsert',
    rev: t.rev,
    projectId: t.projectId,
    row: ticketSummary(t),
  });
}

/** Reads branch heads from the code platform; undefined: not a repository of a connector. */
async function headReader(tx: Tx, sources: SourceSettings, plan: Plan) {
  const ids = (plan.repos ?? []).map((r) => r.id);
  const rows = ids.length ? await tx.select().from(repos).where(inArray(repos.id, ids)) : [];
  const open = new Map<string, Awaited<ReturnType<typeof opened>>>();
  for (const id of new Set(rows.flatMap((r) => (r.connectorId ? [r.connectorId] : []))))
    open.set(id, await opened(tx, sources, id));
  return async (repoId: string, branch: string): Promise<string | null | undefined> => {
    const repo = rows.find((r) => r.id === repoId);
    const o = repo?.connectorId ? open.get(repo.connectorId) : undefined;
    if (!o || !repo?.remoteRepoId) return undefined;
    try {
      return await o.plugin.branchHead(o.config, o.credential, repo.remoteRepoId, branch);
    } catch (e) {
      throw new ApiFailure(502, 'takeover.platform_unreachable', {
        error_raw: (e as Error).message,
      });
    }
  };
}
type HeadReader = Awaited<ReturnType<typeof headReader>>;

/**
 * The branch the round would work on when its prepare step has not said yet: the plan's, or for a
 * first round the first name that is free, as preparing picks it (workspace.ts).
 */
async function plannedBranch(plan: Plan, head: HeadReader): Promise<string> {
  const config = plan.nodes.find((n) => n.node_kind === 'host_prepare')?.config ?? {};
  const wanted = String(config.branch ?? '');
  if (!wanted) throw new ApiFailure(409, 'takeover.not_running');
  const onRemote = async (name: string) => {
    for (const r of plan.repos ?? []) if (await head(r.id, name)) return true;
    return false;
  };
  let branch = wanted;
  if (config.fresh === true) for (let n = 2; await onRemote(branch); n++) branch = `${wanted}-${n}`;
  return branch;
}

/** The branch taking over would go on with; asked of the code platform, so outside a transaction. */
export async function branchToTake(
  db: Db,
  sources: SourceSettings,
  userId: string,
  ws: string,
  ticketId: string,
): Promise<string> {
  const seen = await inWorkspace(db, userId, ws, async (tx) => {
    const c = await takeable(tx, userId, ticketId);
    const branch = await preparedBranch(tx, c.flow.id, c.plan);
    return { c, branch, head: branch ? null : await headReader(tx, sources, c.plan) };
  });
  return seen.branch ?? (await plannedBranch(seen.c.plan, seen.head!));
}

/** 「我来接手」: the Bot stops at once, what it still writes back is refused. Locked by lockRound. */
export async function takeOverIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ticketId: string,
  planned: string,
): Promise<string> {
  const c = await takeable(tx, userId, ticketId);
  // preparing may have finished in the meantime
  const branch = (await preparedBranch(tx, c.flow.id, c.plan)) ?? planned;
  await cancelWork(tx, { singletonKey: deliverKey(c.round.id) });
  await updateRow(tx, ctx, rounds, c.round.id, {
    status: 'fixing',
    helpReason: null,
    executorType: 'human',
    origin: 'human_takeover',
    fenceToken: c.round.fenceToken + 1,
    takenOverBy: userId,
    takenOverAt: new Date(),
    takeoverBranch: branch,
  } as never);
  await pgOrchestrator.signal(tx, ctx, c.flow.id, { type: 'hold' });
  const t = await updateRow(tx, ctx, tickets, ticketId, { status: 'fixing' } as never);
  await settleTicketNotices(tx, ctx, ticketId, { events: ['round_needs_help'] });
  await publishTicket(tx, ctx, t);
  return branch;
}

/**
 * The steps a hand-over may go on from: every node of the version, the machine checks may be picked.
 * An AI step would be the Bot again (放弃接手); straight to the review there would be no change the
 * server has checked. Preselected: retry_routing, or the first machine check.
 */
export function takeoverChoices(g: WorkflowGraph): RestartChoices {
  const chain = workflowChain(g) ?? g.nodes;
  const nodes = chain.map((n) => ({
    key: n.key,
    title: n.title,
    phase: n.phase,
    node_kind: n.node_kind,
    selectable: n.phase === 'execution' && n.node_kind === 'deterministic_verify',
  }));
  const want = g.retry_routing.on_human_takeover_submit;
  const first = nodes.find((n) => n.selectable)?.key ?? null;
  return { nodes, default: nodes.some((n) => n.key === want && n.selectable) ? want : first };
}

const choicesOf = async (tx: Tx, round: Round) =>
  takeoverChoices(await graphOfVersion(tx, round.workflowTemplateVersionId!));

/**
 * What the AI changed last in this flow, by repository name: the check of what the task pushed reads
 * it from the branch (06 §16.2 D6).
 */
async function botFiles(tx: Tx, c: Current): Promise<Record<string, string[]>> {
  const keys = c.plan.nodes
    .filter((n) => n.node_kind === 'ai_agent' || n.node_kind === 'deterministic_verify')
    .map((n) => n.key);
  if (!keys.length) return {};
  const runs = await tx
    .select({ out: nodeRuns.structuredOutput })
    .from(nodeRuns)
    .where(
      and(
        eq(nodeRuns.flowInstanceId, c.flow.id),
        inArray(nodeRuns.nodeKey, keys),
        inArray(nodeRuns.status, ['done', 'skipped_inherited']),
      ),
    )
    .orderBy(desc(nodeRuns.createdAt));
  const run = runs.find((r) => Array.isArray((r.out as { changes?: unknown } | null)?.changes));
  const changes = ((run?.out as { changes?: unknown } | null)?.changes ?? []) as {
    repo: string;
    files?: string[];
  }[];
  return Object.fromEntries(changes.map((x) => [x.repo, x.files ?? []]));
}

/** A clone address without whatever sign-in it carries. */
function bareUrl(url: string) {
  return url.replace(/^([a-z+]+:\/\/)[^/@]*@/i, '$1');
}

export async function takeoverInfo(
  db: Db,
  sources: SourceSettings,
  userId: string,
  ws: string,
  ticketId: string,
): Promise<TakeoverInfo> {
  const x = await inWorkspace(db, userId, ws, async (tx) => {
    const c = await taken(tx, userId, ticketId);
    return {
      c,
      files: await botFiles(tx, c),
      restart: await choicesOf(tx, c.round),
      head: await headReader(tx, sources, c.plan),
      readOnly: (
        await tx
          .select({ id: repos.id })
          .from(repos)
          .where(
            and(
              inArray(
                repos.id,
                (c.plan.repos ?? []).map((r) => r.id),
              ),
              eq(repos.accessMode, 'read_only'),
            ),
          )
      ).map((r) => r.id),
    };
  });
  const branch = x.c.round.takeoverBranch!;
  const list = [];
  // a repository connected for reading only is not one to change
  for (const r of (x.c.plan.repos ?? []).filter((r) => !x.readOnly.includes(r.id))) {
    const head = await x.head(r.id, branch).catch(() => undefined);
    list.push({
      repo: r.name,
      clone_url: bareUrl(r.clone_url),
      base_ref: r.ref,
      remote_head: head ?? null,
      reachable: head !== undefined,
      bot_files: x.files[r.name] ?? [],
    });
  }
  const env = x.c.plan.nodes.find((n) => n.node_kind === 'deterministic_verify')?.config?.env_url;
  return {
    branch,
    repos: list,
    env_url: typeof env === 'string' ? env : null,
    restart: x.restart,
  };
}

/** What the person who took over may hand over now, and the step it goes on from. */
export async function handable(tx: Tx, userId: string, ticketId: string, restartNode?: string) {
  const c = await taken(tx, userId, ticketId);
  if (c.round.takenOverBy !== userId) throw new ApiFailure(403, 'takeover.not_taker');
  if (c.flow.status !== 'running') throw new ApiFailure(409, 'takeover.not_running');
  const runs = await tx
    .select({ status: nodeRuns.status })
    .from(nodeRuns)
    .where(eq(nodeRuns.flowInstanceId, c.flow.id));
  // after a failed check the review may still be open: the hand-over closes it
  if (c.round.status === 'fixing' && runs.some(isActive))
    throw new ApiFailure(409, 'takeover.checking');
  const choices = await choicesOf(tx, c.round);
  const at = restartNode ?? choices.default;
  if (!choices.nodes.some((n) => n.key === at && n.selectable))
    throw new ApiFailure(422, 'takeover.restart_invalid', { node_key: at });
  return { ...c, at: at! };
}

/** What the person pushed, by repository; read from the code platform, so outside a transaction. */
export async function headsToHandIn(
  db: Db,
  sources: SourceSettings,
  userId: string,
  ws: string,
  ticketId: string,
): Promise<Record<string, string>> {
  const x = await inWorkspace(db, userId, ws, async (tx) => {
    const c = await handable(tx, userId, ticketId);
    return { c, head: await headReader(tx, sources, c.plan) };
  });
  const branch = x.c.round.takeoverBranch!;
  const heads: Record<string, string> = {};
  let changed = false;
  for (const r of x.c.plan.repos ?? []) {
    const head = await x.head(r.id, branch);
    if (head) heads[r.name] = head;
    // a repository the platform cannot be asked about is left to the executor
    if (head === undefined || (head && head !== (await x.head(r.id, r.ref)))) changed = true;
  }
  if (!changed) throw new ApiFailure(422, 'takeover.no_changes', { branch });
  return heads;
}

/** 「提交人工交付」: what the person pushed goes through the machine gate. */
export async function handInIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ticketId: string,
  req: SelfDeliveryRequest,
  heads: Record<string, string>,
): Promise<void> {
  const text = {
    root_cause: req.root_cause.trim(),
    summary: req.summary.trim(),
    verification: req.verification.trim(),
  };
  if (!text.root_cause || !text.summary || !text.verification)
    throw new ApiFailure(400, 'takeover.text_required');
  const { at, ...c } = await handable(tx, userId, ticketId, req.restart_node_key);
  const plan = humanPlan(c.plan, c.round.takeoverBranch!, at, { ...text, heads });
  await updateRow(tx, ctx, flowInstances, c.flow.id, { plan } as never);
  await updateRow(tx, ctx, rounds, c.round.id, { status: 'fixing', helpReason: null } as never);
  const t = await updateRow(tx, ctx, tickets, ticketId, { status: 'fixing' } as never);
  await settleTicketNotices(tx, ctx, ticketId, { events: ['round_needs_help'] });
  const prepare = plan.nodes.find((n) => n.node_kind === 'host_prepare');
  await pgOrchestrator.signal(tx, ctx, c.flow.id, {
    type: 'rework',
    toNodeKey: prepare?.key ?? at,
  });
  await publishTicket(tx, ctx, t);
}

/**
 * The round's plan from a hand-over on: prepare on the person's branch, the AI steps and the checks
 * before the picked one passed over, the other checks run on what the person pushed.
 */
export function humanPlan(plan: Plan, branch: string, at: string, delivery: HumanDelivery): Plan {
  const from = plan.nodes.findIndex((n) => n.key === at);
  const nodes = plan.nodes.map((n, i) => {
    const rest = { ...n };
    delete rest.skip;
    // a person's work is not sent back to the AI: they are told instead (06 §3.1)
    delete rest.on_fail;
    const passed = { ...rest, skip: { status: 'skipped' as const, reason: 'human_takeover' } };
    switch (n.node_kind) {
      case 'host_prepare':
        return { ...rest, config: { branch, human: true } };
      case 'acceptance_test':
      case 'ai_agent':
        return passed;
      case 'deterministic_verify': {
        if (i < from) return passed;
        const config: Record<string, unknown> = { ...n.config, human_delivery: delivery };
        delete config.inherited;
        return { ...rest, config };
      }
      default:
        return n;
    }
  });
  return { ...plan, nodes };
}

/** 「放弃接手，退回 AI 重跑」: this round stops, the next one goes on on the same branch. */
export async function giveBackIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ticketId: string,
): Promise<void> {
  const c = await taken(tx, userId, ticketId);
  const [project] = await tx.select().from(projects).where(eq(projects.id, c.t.projectId));
  const repoSpecs = await projectRepoSpecs(tx, c.t.projectId);
  if (!repoSpecs.length) throw new ApiFailure(409, 'project.no_repos');
  await cancelWork(tx, { singletonKey: deliverKey(c.round.id) });
  await updateRow(tx, ctx, rounds, c.round.id, {
    status: 'stopped',
    fenceToken: c.round.fenceToken + 1,
  } as never);
  await pgOrchestrator.signal(tx, ctx, c.flow.id, { type: 'cancel' });
  const t = await updateRow(tx, ctx, tickets, ticketId, {
    status: 'fixing',
    currentRound: c.t.currentRound + 1,
  } as never);
  await startRound(tx, ctx, {
    ticket: t,
    project: project!,
    repoSpecs,
    roundNo: t.currentRound,
    cause: 'manual_restart',
    branch: c.round.takeoverBranch!,
  });
  await publishTicket(tx, ctx, t);
}

/**
 * 「停止本轮」(06 §3.1, §5.6): a fixer stops the Bot's round; it becomes stopped, the ticket waits in
 * 需要协助 saying so, until someone starts again or takes another way out. A round a person took
 * over is given up instead (「放弃接手」).
 */
export async function stopIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ticketId: string,
): Promise<void> {
  const c = await stoppable(tx, userId, ticketId);
  await cancelWork(tx, { singletonKey: deliverKey(c.round.id) });
  await updateRow(tx, ctx, rounds, c.round.id, {
    status: 'stopped',
    helpReason: ROUND_STOPPED,
    fenceToken: c.round.fenceToken + 1,
  } as never);
  if (c.flow.status === 'running')
    await pgOrchestrator.signal(tx, ctx, c.flow.id, { type: 'cancel' });
  const t = await updateRow(tx, ctx, tickets, ticketId, { status: 'needs_help' } as never);
  await publishTicket(tx, ctx, t);
}

/** A round somebody stopped, which starts again from the start. */
export async function restartable(tx: Tx, userId: string, t: Ticket): Promise<void> {
  if (!(await fixes(tx, userId, t.id))) throw new ApiFailure(403, 'takeover.not_assignee');
  const [round] = await tx
    .select()
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
  if (
    t.status !== 'needs_help' ||
    round?.status !== 'stopped' ||
    round.helpReason !== ROUND_STOPPED
  )
    throw new ApiFailure(409, 'ticket.restart_not_stopped');
}

/**
 * 「重新开始」after 「停止本轮」: the next round starts from the start, on the branch the ticket last
 * pushed (a new one when nothing was pushed yet).
 */
export async function restartIn(tx: Tx, ctx: ActorCtx, userId: string, t: Ticket): Promise<void> {
  await restartable(tx, userId, t);
  const [project] = await tx.select().from(projects).where(eq(projects.id, t.projectId));
  const repoSpecs = await projectRepoSpecs(tx, t.projectId);
  if (!repoSpecs.length) throw new ApiFailure(409, 'project.no_repos');
  const [coded] = await tx
    .select({ branch: roundRepoSlices.branch })
    .from(roundRepoSlices)
    .innerJoin(rounds, eq(rounds.id, roundRepoSlices.roundId))
    .where(eq(rounds.ticketId, t.id))
    .orderBy(desc(rounds.roundNo))
    .limit(1);
  const fresh = await updateRow(tx, ctx, tickets, t.id, {
    status: 'fixing',
    currentRound: t.currentRound + 1,
  } as never);
  await startRound(tx, ctx, {
    ticket: fresh,
    project: project!,
    repoSpecs,
    roundNo: fresh.currentRound,
    cause: 'manual_restart',
    ...(coded?.branch ? { branch: coded.branch } : { fresh: true }),
  });
  await publishTicket(tx, ctx, fresh);
}
