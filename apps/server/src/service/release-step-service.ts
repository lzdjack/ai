// Delivery steps run by executors (docs/06 §1.2, §2.10, §3.3, §3.6, §7.1, §7.3):
//   build (build sandbox, Bot executor: no credentials, no network) → uploads the artifact here;
//   merge / publish / release / verify (release executor: credentials, never repository code).
// The server decides everything a step needs when it is handed out (what to merge, which version,
// which provider environment), whose account it runs with (sealed to the release_exec key only),
// takes the serial lock, and registers outside effects first so a retry reads back.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  MergeRefused,
  type MergeOnServerResult,
  isKernelConnector,
  type CheckAncestryRequest,
  type CredentialEnvelope,
  type FetchArtifactRequest,
  type HeldLease,
  type ProviderCallMethod,
  type ProviderCallRequest,
  type ProviderCallResult,
  type ReleaseContext,
  type StepSecrets,
  type UploadArtifactRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { LeaseLostError, withRunnerTx, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import {
  connectors,
  effects,
  environments,
  mergeRequests,
  releaseConfigs,
  releaseSteps,
  releaseTasks,
  repoTargets,
  repos,
  rounds,
  runnerKeys,
  secretDeliveries,
  tickets,
  workItems,
  type nodeRuns,
  type flowInstances,
} from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import type { Plan, PlanNode } from '../orchestrator/advance.ts';
import { registerEffect } from '../orchestrator/queue.ts';
import { getNodeRunWithFlow, lockHeldLease } from '../repo/runner-repo.ts';
import {
  cfgOf,
  mainConflict,
  markStale,
  publishedOf,
  retryTrial,
  stageTask,
  stepFailed,
  reviewedSlice,
  unitBranch,
  unitHead,
} from './delivery-service.ts';
import { artifactLinks } from './artifact-links.ts';
import { PORT_PREFIX, queueMrCleanup } from './merge-cleanup.ts';
import { codeMoved } from './code-fetch-queue.ts';
import { ApiFailure } from './errors.ts';
import { openPersonal } from './personal-accounts.ts';
import {
  isExecutorDeliveryStep,
  lockReleases,
  pauseRelease,
  type ReleaseTask,
} from './release-pause.ts';
import {
  isRollbackStep,
  rollbackAccount,
  rollbackInterrupted,
  rollbackOpenFor,
  rollbackPlace,
} from './rollback-service.ts';
import { commandInterrupted, isPluginRun } from './plugin-run-service.ts';
import { sealToRunner } from './secrets.ts';
import { isServed, isServedRelease, type ServedRelease } from './service-connectors.ts';
import { openConnector, opened, projectRepoGraph, type SourceSettings } from './source-service.ts';
import { ticketNo } from './ticket-service.ts';
import { connectorsIn } from './workspace-connectors.ts';
import { tellUsable } from './round-notice.ts';

type Run = typeof nodeRuns.$inferSelect;
type Flow = typeof flowInstances.$inferSelect;

const effectKind = (n: PlanNode) =>
  n.node_kind === 'cr_merge'
    ? 'merge'
    : ['publish', 'release'].includes(String(cfgOf(n).slot))
      ? cfgOf(n).slot!
      : null;

/**
 * The serial lock (06 §7.3): one running release per target and environment. Taken when a step of a
 * release runs; held until it is effective, failed or cancelled. False: someone else holds it.
 */
async function takeLock(tx: Tx, ctx: ActorCtx, task: ReleaseTask) {
  await lockReleases(tx, [task.repoId], task.environmentId);
  // an emergency rollback goes before every release (06 §7.4 item 4)
  if (await rollbackOpenFor(tx, task)) {
    if (!['waiting_lock', 'running'].includes(task.status))
      await updateRow(tx, ctx, releaseTasks, task.id, { status: 'waiting_lock' } as never);
    return false;
  }
  if (task.status === 'running') return true;
  const others = await tx
    .select({ id: releaseTasks.id })
    .from(releaseTasks)
    .where(
      and(
        eq(releaseTasks.repoId, task.repoId),
        eq(releaseTasks.environmentId, task.environmentId),
        eq(releaseTasks.status, 'running'),
      ),
    );
  if (others.some((o) => o.id !== task.id)) {
    if (task.status !== 'waiting_lock')
      await updateRow(tx, ctx, releaseTasks, task.id, { status: 'waiting_lock' } as never);
    return false;
  }
  await updateRow(tx, ctx, releaseTasks, task.id, { status: 'running' } as never);
  return true;
}

/**
 * A bundle's build in the test environment: the repos it links to that are units of the bundle are
 * checked out at their test branch, where their reviewed changes were just merged (06 §7.4.3); the
 * others stay at their default branch. Production builds take every repo's main.
 */
async function linkedRefs(tx: Tx, flow: Flow, c: ReturnType<typeof cfgOf>) {
  if (!c.unit || c.stage !== 'test') return {};
  const plan = flow.plan as Plan;
  const refs: Record<string, string> = {};
  for (const n of plan.nodes) {
    const u = cfgOf(n);
    if (!u.unit || u.repo_id === c.repo_id || u.stage !== 'test') continue;
    const name = plan.repos?.find((r) => r.id === u.repo_id)?.name;
    const branch =
      u.target_branch ?? (await stageTask(tx, flow.id, c.env_id, u.repo_id))?.sourceBranch;
    if (name && branch) refs[name] = branch;
  }
  return Object.keys(refs).length ? { repo_refs: refs } : {};
}

/** Puts a just-claimed item back in the queue for a while (lock busy). */
export async function defer(tx: Tx, workItemId: string, seconds: number) {
  await tx
    .update(workItems)
    .set({
      status: 'queued',
      leaseToken: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      runAfter: sql`now() + make_interval(secs => ${seconds})`,
      updatedAt: sql`now()`,
    })
    .where(eq(workItems.id, workItemId));
}

/**
 * Called when a delivery step is handed to an executor: adds what the step needs to its config,
 * records the release_steps row and registers the outside effect. null: deferred (lock busy).
 */
/** The test branch a trial merge to an environment goes into. */
async function trialTarget(tx: Tx, flow: Flow, c: ReturnType<typeof cfgOf>) {
  const [rt] = await tx
    .select()
    .from(repoTargets)
    .where(and(eq(repoTargets.repoId, c.repo_id), eq(repoTargets.projectId, flow.projectId)));
  return c.target_branch ?? rt?.testBranch ?? '';
}

/** One per try: the branch a try before left is deleted after the transaction, never reused. */
async function portBranchOf(tx: Tx, flow: Flow, run: Run, target: string) {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
  const [round] = await tx.select().from(rounds).where(eq(rounds.id, flow.roundId!));
  return `${PORT_PREFIX}${ticketNo(t!.seqNo)}-r${round!.roundNo}-${run.attemptNo}-${target}`;
}

/**
 * The branches a delivery step of the executor pushes to (06 §16.13, the Git proxy): a dependency
 * upgrade the unit's fix/ branch; none else (a port/ branch is pushed by the ticket's task).
 */
export async function deliveryPushBranches(
  tx: Tx,
  run: Run,
  flow: Flow,
  node: PlanNode,
): Promise<string[]> {
  if (!isExecutorDeliveryStep(node)) return [];
  const c = cfgOf(node);
  if (node.node_kind === 'dep_upgrade') {
    const b = await unitBranch(tx, flow.roundId!, c.repo_id);
    return b ? [b] : [];
  }
  return [];
}

export async function prepareDeliveryStep(
  tx: Tx,
  ctx: ActorCtx,
  workItemId: string,
  run: Run,
  flow: Flow,
  node: PlanNode,
): Promise<Record<string, unknown> | null> {
  const c = cfgOf(node);
  const [repo] = await tx.select().from(repos).where(eq(repos.id, c.repo_id));
  const name = ((flow.plan as Plan).repos ?? []).find((r) => r.id === c.repo_id)!.name;
  let extra: Record<string, unknown>;
  let effectKey: string | null = null;

  if (node.node_kind === 'package_publish' || node.node_kind === 'dep_upgrade') {
    // 04 §5: the package is published from its reviewed fix/ head; a unit depending on it by version
    // is upgraded on its own fix/ branch, never on the test branch, and only its manifest and lockfile
    // may change (the executor checks, then builds it before pushing)
    const branch = await unitBranch(tx, flow.roundId!, c.repo_id);
    const head = await unitHead(tx, flow, c.repo_id);
    if (!branch) throw new ApiFailure(409, 'delivery.no_fix_branch');
    if (node.node_kind === 'package_publish') {
      const { packages } = await projectRepoGraph(tx, flow.projectId);
      extra = {
        action: 'package_publish',
        target_repo: name,
        ref: branch,
        expect_head: head,
        package: packages[c.repo_id] ?? name,
      };
      effectKey = `pkg_publish:${flow.id}:${c.repo_id}:${head}`;
    } else {
      const bumps = [];
      for (const id of c.bumps ?? []) {
        const pub = await publishedOf(tx, flow, id);
        if (!pub) throw new ApiFailure(409, 'delivery.package_not_published');
        bumps.push({ repo: id, package: pub.package, version: pub.version });
      }
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
      extra = {
        action: 'dep_upgrade',
        target_repo: name,
        branch,
        // a unit with no fix of its own gets its fix/ branch from the default branch
        base_ref: repo!.defaultBranch,
        expect_head: head,
        bumps,
        message: `chore(deps): ${bumps.map((b) => `${b.package}@${b.version}`).join(', ')}\n\n${ticketNo(t!.seqNo)} ${t!.title}`,
      };
    }
  } else if (node.node_kind === 'cr_merge' && c.step === 'trial') {
    // 06 §6.5: the reviewed fix/ head, merged into its target in a scratch clone before an MR opens
    const branch = await unitBranch(tx, flow.roundId!, c.repo_id);
    const head = await unitHead(tx, flow, c.repo_id);
    if (!branch || !head) throw new ApiFailure(409, 'delivery.no_fix_branch');
    let target = repo!.defaultBranch;
    let port: Record<string, unknown> = {};
    if (c.direction === 'to_env') {
      target = await trialTarget(tx, flow, c);
      // a conflict is resolved by the ticket's task on this branch; once it pushed, the step runs
      // again to check and build what it pushed (ai-node-service.ts handPortToTask)
      const found = (run.structuredOutput ?? {}) as Record<string, unknown>;
      port = {
        port_branch: await portBranchOf(tx, flow, run, target),
        ...(typeof found.port_pushed === 'string'
          ? { port_head: found.port_pushed, conflict_files: found.files ?? [] }
          : {}),
      };
    }
    // the reviewed change itself, not the Bot's upgrade on top of it: compared with the MR's diff
    const slice = await reviewedSlice(tx, flow.roundId!, c.repo_id);
    extra = {
      action: 'trial_merge',
      target_repo: name,
      fix_branch: branch,
      expect_head: head,
      ...(slice?.headSha === head ? { reviewed_base: slice.startSha } : {}),
      target_branch: target,
      ...port,
    };
  } else if (node.node_kind === 'cr_merge') {
    const [mr] = await tx
      .select()
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.flowInstanceId, flow.id),
          eq(mergeRequests.repoId, c.repo_id),
          eq(mergeRequests.direction, c.direction!),
          inArray(mergeRequests.state, ['open', 'merged']),
        ),
      );
    if (!mr) throw new ApiFailure(409, 'merge.not_found');
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
    // already_in_main (06 §6.5): merged before, by a person or another MR; nothing to merge
    if (mr.state === 'merged' && !mr.externalIid)
      return {
        action: 'merge',
        already_merged: true,
        merge_sha: mr.mergeSha,
        read_back_first: false,
      };
    extra = {
      action: 'merge',
      remote_id: repo!.remoteRepoId,
      mr_iid: mr.externalIid,
      expected_sha: mr.headSha,
      message: `Merge branch '${mr.sourceBranch}' into '${mr.targetBranch}'\n\n${ticketNo(t!.seqNo)} ${t!.title}`,
    };
    effectKey = `merge:${mr.id}`;
  } else {
    const task = await stageTask(tx, flow.id, c.env_id, c.repo_id);
    if (!task) throw new ApiFailure(409, 'release.task_missing');
    if (!(await takeLock(tx, ctx, task))) {
      await defer(tx, workItemId, 10);
      return null;
    }
    const rc = (
      await tx.select().from(releaseConfigs).where(eq(releaseConfigs.id, c.release_config_id!))
    )[0]!;
    const [env] = await tx
      .select()
      .from(environments)
      .where(eq(environments.id, task.environmentId));
    const envMap = ((rc.targetRef as { env_map?: Record<string, string> }).env_map ?? {}) as Record<
      string,
      string
    >;
    // the provider's environment code comes from the task, never from the AI or a person (06 §7.4.2)
    const providerEnv = envMap[env!.envCode] ?? env!.envCode.toUpperCase();
    const base = {
      action: c.slot,
      release_task_id: task.id,
      target_repo: name,
      // where the target lives on the provider (release_configs.target_ref), not a secret
      target: task.targetRef,
    };
    const plan = flow.plan as Plan;
    const commandOf = () => {
      const t = rc.targetRef as { deploy?: Record<string, string>; timeout_minutes?: number };
      return {
        deploy: t.deploy?.[env!.envCode]?.trim() ?? '',
        timeoutMs: (t.timeout_minutes ?? 30) * 60_000,
      };
    };
    if (c.slot === 'build')
      extra = { ...base, ref: task.sourceBranch, ...(await linkedRefs(tx, flow, c)) };
    else if (c.by_command) {
      // command release (06 §12.5): nothing to upload; the environment's deploy command runs on the
      // built commit, and what runs now is that commit
      const cmd = commandOf();
      extra = {
        ...base,
        action: `command_${c.slot}`,
        ref: task.sourceBranch,
        commit: task.buildCommit,
        build_command: plan.repos?.find((r) => r.id === c.repo_id)?.build_command ?? '',
        deploy_command: cmd.deploy,
        timeout_ms: cmd.timeoutMs,
      };
      if (c.slot === 'release') effectKey = `release:${task.id}:${task.version}`;
    } else if (c.slot === 'publish') {
      extra = {
        ...base,
        version: task.version,
        commit: task.buildCommit,
        files: task.artifactManifest,
      };
      effectKey = `publish:${task.id}:${task.version}`;
    } else if (c.slot === 'release') {
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
      extra = {
        ...base,
        provider_env: providerEnv,
        version: task.version,
        commit: task.buildCommit,
        location: task.artifactLocation,
        title: `${task.version} · ${ticketNo(t!.seqNo)}`,
        repo_id: c.repo_id,
      };
      effectKey = `release:${task.id}:${task.version}`;
    } else
      extra = {
        ...base,
        provider_env: providerEnv,
        expect_commit: task.buildCommit,
        repo_id: c.repo_id,
      };

    const [existing] = await tx
      .select()
      .from(releaseSteps)
      .where(eq(releaseSteps.nodeRunId, run.id));
    const command =
      c.slot === 'build'
        ? `${task.sourceBranch} · ${plan.repos?.find((r) => r.id === c.repo_id)?.build_command ?? ''}`
        : c.by_command
          ? c.slot === 'release'
            ? commandOf().deploy
            : '—'
          : `craft ${c.slot}${c.slot === 'publish' ? '' : ` --env ${providerEnv}`}`;
    if (existing)
      await updateRow(tx, ctx, releaseSteps, existing.id, { startedAt: sql`now()` } as never);
    else
      await insertRow(tx, ctx, releaseSteps, {
        projectId: flow.projectId,
        releaseTaskId: task.id,
        nodeRunId: run.id,
        slot: c.slot!,
        status: 'running',
        command,
        attempt: run.attemptNo,
      });
  }

  // outside effects are registered before they run; one registered earlier without an outcome means
  // the executor must read back first and skip what already happened (06 §3.3, §3.6 item 5)
  let readBack = false;
  if (effectKey) {
    const { effect, created } = await registerEffect(tx, ctx, {
      key: effectKey,
      kind: effectKind(node) ?? 'release',
      request: extra,
      nodeRunId: run.id,
    });
    if (!created) {
      readBack = effect.status !== 'succeeded';
      await tx
        .update(effects)
        .set({ status: 'pending', nodeRunId: run.id, updatedAt: sql`now()` })
        .where(eq(effects.id, effect.id));
    }
  }
  return { ...extra, read_back_first: readBack };
}

/** Write-back of an executor's delivery step, in the same transaction as advance(). */
export async function deliveryStepFinished(
  tx: Tx,
  ctx: ActorCtx,
  flowId: string,
  nodeRunId: string,
  outcome: 'done' | 'failed',
  output: Record<string, unknown>,
  error: string | undefined,
) {
  const { run, flow } = await getNodeRunWithFlow(tx, nodeRunId);
  if (flow.kind !== 'delivery') return;
  const node = (flow.plan as Plan).nodes.find((n) => n.key === run.nodeKey);
  if (!isExecutorDeliveryStep(node)) return;
  const c = cfgOf(node);
  await tx
    .update(effects)
    .set({
      status: outcome === 'done' ? 'succeeded' : 'failed',
      result: output,
      verifiedAt: output.read_back ? sql`now()` : null,
      updatedAt: sql`now()`,
    })
    .where(and(eq(effects.nodeRunId, nodeRunId), eq(effects.status, 'pending')));
  const [step] = await tx.select().from(releaseSteps).where(eq(releaseSteps.nodeRunId, nodeRunId));
  if (step)
    await updateRow(tx, ctx, releaseSteps, step.id, {
      status: outcome === 'done' ? 'succeeded' : 'failed',
      ...(typeof output.command === 'string' ? { command: output.command } : {}),
      exitCode: outcome === 'done' ? 0 : 1,
      errorSummary: error?.slice(0, 1000) ?? null,
      logTail: typeof output.log_tail === 'string' ? output.log_tail.slice(-4000) : null,
      finishedAt: sql`now()`,
    } as never);
  if (outcome === 'failed') {
    // 06 §6.5: the platform refused the merge for a conflict that came in after the trial merge
    if (node!.node_kind === 'cr_merge' && c.step === 'merge' && output.refusal === 'conflict')
      return c.direction === 'to_main'
        ? mainConflict(tx, ctx, flow, c.repo_id, [])
        : retryTrial(tx, ctx, flow, node!.key);
    return stepFailed(tx, ctx, flowId, nodeRunId, error ?? 'failed');
  }
  // 06 §6.5: a conflict with main is resolved in a new round, on fix/
  if (node!.node_kind === 'cr_merge' && c.step === 'trial') {
    if (c.direction === 'to_main' && output.conflict === true && output.already_in !== true)
      return mainConflict(tx, ctx, flow, c.repo_id, (output.files as string[] | undefined) ?? []);
    return;
  }

  // a new version of an upstream unit: what was built against the old one is stale (04 §5 rule 2)
  if (node!.node_kind === 'package_publish')
    return markStale(tx, ctx, flow, c.repo_id, c.env_id, 'pin');
  if (node!.node_kind === 'dep_upgrade') {
    // what is merged and tested from now on is the upgraded head
    const task = await stageTask(tx, flow.id, c.env_id, c.repo_id);
    if (task && typeof output.head_sha === 'string')
      await updateRow(tx, ctx, releaseTasks, task.id, {
        testedFixHeadSha: output.head_sha,
      } as never);
    return;
  }

  if (node!.node_kind === 'cr_merge') {
    const [mr] = await tx
      .select()
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.flowInstanceId, flow.id),
          eq(mergeRequests.repoId, c.repo_id),
          eq(mergeRequests.direction, c.direction!),
          eq(mergeRequests.state, 'open'),
        ),
      );
    if (mr) {
      const merged = await updateRow(tx, ctx, mergeRequests, mr.id, {
        state: 'merged',
        mergeSha: String(output.merge_sha ?? ''),
      } as never);
      await codeMoved(tx, ctx, c.repo_id, mr.targetBranch);
      // the port/ branch is done with once merged: the record and the resolution stay (06 §6.5)
      if (mr.sourceBranch.startsWith(PORT_PREFIX))
        await queueMrCleanup(tx, ctx, merged as typeof mergeRequests.$inferSelect);
      // without a production stage the fix can be used once it is on the main branch
      if (c.direction === 'to_main') await tellUsable(tx, ctx, flow.ticketId!);
    }
    // a unit's change reached the test branch the units linking to it build from
    if (c.unit && c.direction === 'to_env')
      await markStale(tx, ctx, flow, c.repo_id, c.env_id, 'link');
    return;
  }
  const task = await stageTask(tx, flow.id, c.env_id, c.repo_id);
  if (!task) return;
  // a rollback that came meanwhile: the release stops before its next step
  if (task.pausedReason && !(await pauseRelease(tx, ctx, task)))
    await updateRow(tx, ctx, releaseTasks, task.id, { pausedReason: null } as never);
  if (c.slot === 'publish')
    await updateRow(tx, ctx, releaseTasks, task.id, { artifactLocation: output.location } as never);
  if (c.slot === 'verify')
    await updateRow(tx, ctx, releaseTasks, task.id, {
      verifiedRevision: String(output.revision ?? ''),
    } as never);
}

/** The lease reaper found a delivery step that died mid-effect (06 §3.3 「失败 · 执行中断」). */
export async function deliveryStepInterrupted(
  tx: Tx,
  ctx: ActorCtx,
  flowId: string,
  nodeRunId: string,
) {
  const { flow } = await getNodeRunWithFlow(tx, nodeRunId);
  if (isRollbackStep(flow)) return rollbackInterrupted(tx, ctx, flowId);
  if (isPluginRun(flow)) return commandInterrupted(tx, ctx, flowId);
  const [step] = await tx.select().from(releaseSteps).where(eq(releaseSteps.nodeRunId, nodeRunId));
  if (step)
    await updateRow(tx, ctx, releaseSteps, step.id, {
      status: 'failed',
      errorSummary: 'interrupted',
      finishedAt: sql`now()`,
    } as never);
  await stepFailed(tx, ctx, flowId, nodeRunId, 'interrupted');
}

// ---------- runner calls ----------

async function heldStep(tx: Tx, runnerId: string, l: HeldLease) {
  const item = await lockHeldLease(tx, runnerId, l);
  if (!item) throw new LeaseLostError();
  const { run, flow } = await getNodeRunWithFlow(
    tx,
    (item.payload as { node_run_id: string }).node_run_id,
  );
  return { item, run, flow };
}

async function heldDeliveryStep(tx: Tx, runnerId: string, l: HeldLease) {
  const { item, run, flow } = await heldStep(tx, runnerId, l);
  const node = (flow.plan as Plan).nodes.find((n) => n.key === run.nodeKey);
  if (flow.kind !== 'delivery' || !isExecutorDeliveryStep(node))
    throw new ApiFailure(403, 'runner.not_a_delivery_step');
  return { item, run, flow, node: node!, c: cfgOf(node) };
}

/** Whose account a delivery step runs with, and on which connector. */
async function deliveryAccount(tx: Tx, runnerId: string, req: HeldLease) {
  const { flow, node, c } = await heldDeliveryStep(tx, runnerId, req);
  if (node.node_kind === 'release_deploy' && (c.slot === 'build' || c.by_command))
    throw new ApiFailure(403, 'runner.credential_not_in_step');
  if (node.node_kind === 'cr_merge') {
    const [mr] = await tx
      .select()
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.flowInstanceId, flow.id),
          eq(mergeRequests.repoId, c.repo_id),
          eq(mergeRequests.direction, c.direction!),
        ),
      );
    const [repo] = await tx.select().from(repos).where(eq(repos.id, c.repo_id));
    return { connectorId: repo!.connectorId!, userId: mr?.mergedBy ?? null };
  }
  if (!c.release_config_id) throw new ApiFailure(403, 'runner.credential_not_in_step');
  const rc = (
    await tx.select().from(releaseConfigs).where(eq(releaseConfigs.id, c.release_config_id))
  )[0]!;
  return {
    connectorId: rc.providerConnectorId,
    userId: (await stageTask(tx, flow.id, c.env_id, c.repo_id))?.triggeredBy ?? null,
  };
}

/**
 * What a release step needs from connectors, sealed to this runner's release_exec key: the shared
 * connector and the acting person's own account — the merger for a merge, whoever clicked release or
 * retry for the craft slots, whoever rolls back or looks at the history for a rollback. A bot_exec
 * key never gets one (06 §2.10).
 */
export async function fetchStepSecrets(
  db: Db,
  s: SourceSettings,
  auth: { runnerId: string; secret: string },
  req: HeldLease,
): Promise<CredentialEnvelope> {
  return withRunnerTx(db, auth, async (tx) => {
    const { item, flow } = await heldStep(tx, auth.runnerId, req);
    const { connectorId, userId } = isRollbackStep(flow)
      ? rollbackAccount(flow)
      : await deliveryAccount(tx, auth.runnerId, req);
    const shared = await openConnector(tx, s, connectorId);
    // the core's own Git has no personal accounts: it merges with the repository's token (06 §12.5)
    const own = isKernelConnector(shared.connector.pluginId);
    const personal =
      !own && userId ? await openPersonal(tx, s, connectorId, userId, auth.runnerId) : null;
    if (!own && !personal)
      throw new ApiFailure(409, 'delivery.account_missing', { connector_ids: [connectorId] });
    const [key] = await tx
      .select()
      .from(runnerKeys)
      .where(
        and(
          eq(runnerKeys.runnerId, auth.runnerId),
          eq(runnerKeys.keyRole, 'release_exec'),
          eq(runnerKeys.status, 'active'),
        ),
      );
    if (!key) throw new ApiFailure(403, 'runner.credential_not_for_bot');
    // a connector of a connector service is called by the server only: no secret leaves here
    const plugin = (await connectorsIn(tx, s)).get(shared.connector.pluginId);
    if (plugin && isServed(plugin)) {
      const category = plugin.manifest.category;
      if (category !== 'code_source' && category !== 'release')
        throw new ApiFailure(409, 'runner.not_a_delivery_step');
      const served: StepSecrets = {
        plugin_id: shared.connector.pluginId,
        config: {},
        credential: {},
        personal: {},
        served: { category },
      };
      return sealToRunner(
        key.publicKey,
        key.keyFingerprint,
        shared.connector.secretId!,
        served as never,
      );
    }
    const payload: StepSecrets = {
      plugin_id: shared.connector.pluginId,
      config: shared.config,
      credential: shared.credential,
      personal: personal?.credential ?? shared.credential,
    };
    for (const [secretId, epoch] of [
      [shared.connector.secretId!, 1],
      ...(personal ? [[personal.secretId, personal.keyEpoch] as const] : []),
    ] as const)
      await tx
        .insert(secretDeliveries)
        .values({
          workspaceId: item.workspaceId,
          secretId,
          runnerId: auth.runnerId,
          keyEpoch: epoch,
        })
        .onConflictDoUpdate({
          target: [
            secretDeliveries.workspaceId,
            secretDeliveries.secretId,
            secretDeliveries.runnerId,
          ],
          set: { lastDeliveredAt: sql`now()`, keyEpoch: epoch },
        });
    return sealToRunner(
      key.publicKey,
      key.keyFingerprint,
      personal?.secretId ?? shared.connector.secretId!,
      payload as never,
    );
  });
}

const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/**
 * craft build output from the build sandbox. Accepted only if the built commit contains the merge
 * that was reviewed (06 §7.1: no artifact of an unreviewed commit is ever published).
 */
export async function uploadArtifact(
  db: Db,
  s: SourceSettings,
  artifactDir: string,
  auth: { runnerId: string; secret: string },
  req: UploadArtifactRequest,
) {
  const files = req.files.map((f) => ({ ...f, data: Buffer.from(f.data_base64, 'base64') }));
  for (const f of files)
    if (sha256(f.data) !== f.sha256)
      throw new ApiFailure(400, 'artifact.sha256_mismatch', { path: f.path });
  const pre = await withRunnerTx(db, auth, async (tx) => {
    const { item, flow, node, c } = await heldDeliveryStep(tx, auth.runnerId, req);
    if (node.node_kind !== 'release_deploy' || c.slot !== 'build')
      throw new ApiFailure(403, 'runner.not_a_delivery_step');
    const [mr] = await tx
      .select()
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.flowInstanceId, flow.id),
          eq(mergeRequests.repoId, c.repo_id),
          eq(mergeRequests.direction, c.stage === 'production' ? 'to_main' : 'to_env'),
          eq(mergeRequests.state, 'merged'),
        ),
      );
    const [repo] = await tx.select().from(repos).where(eq(repos.id, c.repo_id));
    const o = await opened(tx, s, repo!.connectorId!);
    return {
      ws: item.workspaceId,
      mergeSha: mr?.mergeSha ?? null,
      // a bundle's repo released again for what it links to has no change of its own to contain
      rebuild: c.unit === 'rebuild',
      o,
      remote: repo!.remoteRepoId!,
    };
  });
  if (!pre.rebuild) {
    if (!pre.mergeSha) throw new ApiFailure(409, 'artifact.not_merged');
    // network between the two transactions
    const ok = await pre.o.plugin.isAncestor(
      pre.o.config,
      pre.o.credential,
      pre.remote,
      pre.mergeSha,
      req.commit,
    );
    if (!ok) throw new ApiFailure(409, 'artifact.unreviewed_commit');
  }
  const dir = path.join(artifactDir, pre.ws);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(dir, f.sha256), f.data);
  return withRunnerTx(db, auth, async (tx, ctx) => {
    const { flow, c } = await heldDeliveryStep(tx, auth.runnerId, req);
    const task = await stageTask(tx, flow.id, c.env_id, c.repo_id);
    await updateRow(tx, ctx, releaseTasks, task!.id, {
      version: req.version,
      buildCommit: req.commit,
      artifactManifest: files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.data.length })),
    } as never);
    return { files: files.length };
  });
}

/** One artifact file of the release the runner publishes, by sha256 (only files of that build). */
export async function fetchArtifact(
  db: Db,
  artifactDir: string,
  auth: { runnerId: string; secret: string },
  req: FetchArtifactRequest,
) {
  return withRunnerTx(db, auth, async (tx) => {
    const { item, flow, c } = await heldDeliveryStep(tx, auth.runnerId, req);
    const task = await stageTask(tx, flow.id, c.env_id, c.repo_id);
    const manifest = (task?.artifactManifest ?? []) as { sha256: string }[];
    if (!manifest.some((f) => f.sha256 === req.sha256))
      throw new ApiFailure(404, 'artifact.not_found');
    const file = path.join(artifactDir, item.workspaceId, req.sha256);
    if (!fs.existsSync(file)) throw new ApiFailure(404, 'artifact.gone');
    return { data_base64: fs.readFileSync(file).toString('base64') };
  });
}

/** git merge-base --is-ancestor through the workspace connector (06 §3.3 不倒退 / 被覆盖). */
export async function checkAncestry(
  db: Db,
  s: SourceSettings,
  auth: { runnerId: string; secret: string },
  req: CheckAncestryRequest,
) {
  const pre = await withRunnerTx(db, auth, async (tx) => {
    const { c } = await heldDeliveryStep(tx, auth.runnerId, req);
    if (c.repo_id !== req.repo_id) throw new ApiFailure(403, 'runner.repo_not_in_step');
    const [repo] = await tx.select().from(repos).where(eq(repos.id, req.repo_id));
    const [conn] = await tx.select().from(connectors).where(eq(connectors.id, repo!.connectorId!));
    return { o: await opened(tx, s, conn!.id), remote: repo!.remoteRepoId! };
  });
  return {
    is_ancestor: await pre.o.plugin.isAncestor(
      pre.o.config,
      pre.o.credential,
      pre.remote,
      req.ancestor,
      req.descendant,
    ),
  };
}

/**
 * 合入 of a repository bound to a service (06 §12.5): done here, since only the server may call the
 * service; the merge is the same as the executor's — what it was reviewed at, read back first.
 */
export async function mergeOnServer(
  db: Db,
  s: SourceSettings,
  auth: { runnerId: string; secret: string },
  req: HeldLease,
): Promise<MergeOnServerResult> {
  const pre = await withRunnerTx(db, auth, async (tx) => {
    const { flow, node, c } = await heldDeliveryStep(tx, auth.runnerId, req);
    if (node.node_kind !== 'cr_merge') throw new ApiFailure(403, 'runner.not_a_delivery_step');
    const [mr] = await tx
      .select()
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.flowInstanceId, flow.id),
          eq(mergeRequests.repoId, c.repo_id),
          eq(mergeRequests.direction, c.direction!),
          inArray(mergeRequests.state, ['open', 'merged']),
        ),
      );
    if (!mr?.externalIid || !mr.headSha) throw new ApiFailure(409, 'merge.not_found');
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId!));
    const [repo] = await tx.select().from(repos).where(eq(repos.id, c.repo_id));
    const o = await opened(tx, s, repo!.connectorId!);
    // a connector of a connector service merges with the merger's own account, as the executor would;
    // the core's own local folders with nobody's (M3k)
    if (isServed(o.plugin) && !isKernelConnector(o.connector.pluginId)) {
      const own = mr.mergedBy ? await openPersonal(tx, s, repo!.connectorId!, mr.mergedBy) : null;
      if (!own)
        throw new ApiFailure(409, 'delivery.account_missing', {
          connector_ids: [repo!.connectorId],
        });
      o.credential = own.credential;
    }
    return {
      o,
      remote: repo!.remoteRepoId!,
      iid: mr.externalIid,
      expected_sha: mr.headSha,
      message: `Merge branch '${mr.sourceBranch}' into '${mr.targetBranch}'\n\n${ticketNo(t!.seqNo)} ${t!.title}`,
    };
  });
  // network between the transactions
  const { o } = pre;
  const now = await o.plugin.getMergeRequest(o.config, o.credential, pre.remote, pre.iid);
  if (now.state === 'merged')
    return { merge_sha: now.merge_sha, read_back: true, refusal: null, error: null };
  try {
    const r = await o.plugin.mergeMergeRequest(o.config, o.credential, pre.remote, pre.iid, {
      expected_sha: pre.expected_sha,
      message: pre.message,
    });
    return { merge_sha: r.merge_sha, read_back: false, refusal: null, error: null };
  } catch (e) {
    if (!(e instanceof MergeRefused)) throw e;
    return { merge_sha: null, read_back: false, refusal: e.reason, error: e.message };
  }
}

/** What each step may have the server call on a served release connector. */
const CALLS: Record<string, readonly ProviderCallMethod[]> = {
  publish: ['publish'],
  release: ['current', 'release'],
  verify: ['current'],
  rollback: ['history', 'snapshot', 'rollback'],
};

/**
 * A release or rollback step on a connector of a connector service (06 §12.5): the executor holds the
 * step, the server makes the call, with the step's own account and target. Publishing hands the service
 * short-lived links to this build's files.
 */
export async function providerCall(
  db: Db,
  s: SourceSettings,
  auth: { runnerId: string; secret: string },
  req: ProviderCallRequest,
): Promise<ProviderCallResult> {
  const pre = await withRunnerTx(db, auth, async (tx) => {
    const { item, flow } = await heldStep(tx, auth.runnerId, req);
    const args = { ...req.args };
    let manifest: { path: string; sha256: string; size: number }[] = [];
    let target: Record<string, unknown>;
    let calls: readonly ProviderCallMethod[];
    if (isRollbackStep(flow)) {
      const place = rollbackPlace(flow);
      target = place.target;
      // the environment is the one asked for, whatever the executor says
      if ('env' in args) args.env = place.env;
      calls = CALLS.rollback!;
    } else {
      const { node, c } = await heldDeliveryStep(tx, auth.runnerId, req);
      if (node.node_kind !== 'release_deploy' || !c.slot || c.by_command)
        throw new ApiFailure(403, 'runner.not_a_delivery_step');
      const task = await stageTask(tx, flow.id, c.env_id, c.repo_id);
      if (!task) throw new ApiFailure(409, 'release.task_missing');
      target = (task.targetRef ?? {}) as Record<string, unknown>;
      manifest = (task.artifactManifest ?? []) as typeof manifest;
      calls = CALLS[c.slot] ?? [];
    }
    if (!calls.includes(req.method)) throw new ApiFailure(403, 'runner.call_not_in_step');
    const { connectorId, userId } = isRollbackStep(flow)
      ? rollbackAccount(flow)
      : await deliveryAccount(tx, auth.runnerId, req);
    const shared = await openConnector(tx, s, connectorId);
    const plugin = (await connectorsIn(tx, s)).get(shared.connector.pluginId);
    if (!plugin || !isServedRelease(plugin)) throw new ApiFailure(409, 'runner.not_served');
    const personal = userId ? await openPersonal(tx, s, connectorId, userId) : null;
    if (!personal)
      throw new ApiFailure(409, 'delivery.account_missing', { connector_ids: [connectorId] });
    return {
      ws: item.workspaceId,
      plugin,
      args,
      manifest,
      ctx: {
        config: shared.config,
        credential: shared.credential,
        personal: personal.credential,
        target,
      },
    };
  });
  // network outside the transaction; what the service says is the step's error
  try {
    return await callProvider(s, pre, req.method);
  } catch (e) {
    if (e instanceof ApiFailure) throw e;
    throw new ApiFailure(502, 'provider.failed', { error: (e as Error).message.slice(0, 500) });
  }
}

interface HeldCall {
  ws: string;
  plugin: ServedRelease;
  args: Record<string, unknown>;
  manifest: { path: string; sha256: string; size: number }[];
  ctx: ReleaseContext;
}

async function callProvider(
  s: SourceSettings,
  pre: HeldCall,
  method: ProviderCallMethod,
): Promise<ProviderCallResult> {
  const { plugin, ctx, args: a } = pre;
  const str = (k: string) => String(a[k] ?? '');
  switch (method) {
    case 'publish': {
      const want = (a.files ?? []) as { path: string; sha256: string }[];
      const files = want.map((f) => {
        const m = pre.manifest.find((x) => x.sha256 === f.sha256);
        if (!m) throw new ApiFailure(404, 'artifact.not_found');
        return { path: f.path, sha256: f.sha256, size: m.size };
      });
      if (!s.artifactLinkBase) throw new ApiFailure(409, 'runner.not_served');
      return {
        result: await plugin.publishLinks(ctx, {
          version: str('version'),
          commit: str('commit'),
          files: artifactLinks(s.masterKey, s.artifactLinkBase, pre.ws, files),
        }),
      };
    }
    case 'release':
      return {
        result: await plugin.release(ctx, {
          env: str('env'),
          version: str('version'),
          commit: str('commit'),
          location: (a.location ?? {}) as Record<string, unknown>,
          title: str('title'),
        }),
      };
    case 'current':
      return { result: await plugin.current(ctx, str('env')) };
  }
  const rb = plugin.rollback;
  if (!rb) throw new ApiFailure(409, 'rollback.not_supported');
  switch (method) {
    case 'history':
      return { result: await rb.history(ctx, str('env'), Math.min(Number(a.limit) || 50, 200)) };
    case 'snapshot':
      return {
        result: await rb.snapshot(ctx, str('env'), a.revision == null ? null : str('revision')),
      };
    default:
      return {
        result: await rb.rollback(ctx, {
          env: str('env'),
          to_revision: str('to_revision'),
          title: str('title'),
          reason: str('reason'),
        }),
      };
  }
}
