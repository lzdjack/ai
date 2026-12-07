// Executors: enrollment and the RunnerTransport calls implemented in E1 (docs/06 §2.12, §5.3a).
// A runner leases one node run at a time per free slot, renews while it works, and writes back
// with the lease token and fence it was handed; the write-back commits together with advance().
import crypto from 'node:crypto';
import {
  KERNEL_GIT,
  ENROLL_TOKEN_PREFIX,
  STEP_OUTPUT_LIMIT,
  WORKSPACE_LOST,
  type CompleteStepRequest,
  type CredentialEnvelope,
  type FetchCredentialRequest,
  type HeartbeatRequest,
  type HeartbeatResponse,
  type RegisterRunnerRequest,
  type RegisterRunnerResponse,
  type RunnerHost,
  type SkillsSnapshot,
  type StepAssignment,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  LeaseLostError,
  withEnrollTx,
  withRunnerTx,
  type ActorCtx,
  type Db,
  type Tx,
} from '../db/client.ts';
import {
  connectors,
  nodeRuns,
  rounds,
  runnerKeys,
  runners,
  secretDeliveries,
  secretItems,
} from '../db/schema/index.ts';
import { gatewayOf } from './ai-settings-service.ts';
import { ApiFailure } from './errors.ts';
import { ENV_LOGIN, envLoginRefs, loginFinished } from './env-account-service.ts';
import { codeSourceOf } from './plugins.ts';
import { accessOf, bindingOf, slotServiceOf } from './code-slots.ts';
import { headerOf } from '@cloudcraft/kernel-git';
import { openSecret, sealToRunner } from './secrets.ts';
import type { SourceSettings } from './source-service.ts';
import { usedSkills } from './skill-service.ts';
import { applySupplementAcks, supplementsFor, unreadSupplements } from './supplement-service.ts';
import { answersFor, evidenceFor, retryNotesFor } from './bot-question-service.ts';
import { roundStepFinished } from './ticket-service.ts';
import { defer, deliveryStepFinished, prepareDeliveryStep } from './release-step-service.ts';
import { isExecutorDeliveryStep } from './release-pause.ts';
import { commandFinished, isPluginRun, prepareCommand } from './plugin-run-service.ts';
import { isRollbackStep, prepareRollbackStep, rollbackStepFinished } from './rollback-service.ts';
import { insertRow, updateRow } from '../db/write.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { BOT_STEP, RELEASE_STEP, pgOrchestrator, publishNodeRun } from '../orchestrator/flow.ts';
import { completeWork } from '../orchestrator/queue.ts';
import {
  claimForRunner,
  getNodeRunWithFlow,
  getRunner,
  lockFlowOfWork,
  lockHeldLease,
  renewLeases,
  touchRunner,
} from '../repo/runner-repo.ts';
import { connectorsIn } from './workspace-connectors.ts';
/** How long a round waits before it is offered again when this executor runs another engine. */
const ENGINE_WAIT_SECONDS = 15;

export interface RunnerSettings {
  leaseSeconds: number;
  pollMs: number;
}

export class OutputTooLargeError extends Error {
  readonly code = 'runner.output_too_large';
}

const sha256hex = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');

/** Valid for 15 minutes, shown once (06 §5.3a). Who may issue one is checked by the caller (P2). */
export const ENROLL_TOKEN_MINUTES = 15;

export async function issueEnrollToken(
  tx: Tx,
  ctx: ActorCtx,
  o: { name: string; roles?: string[] },
): Promise<{ runnerId: string; token: string }> {
  const token = ENROLL_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  const r = await insertRow(tx, ctx, runners, {
    name: o.name,
    runnerRoles: o.roles ?? ['bot'],
    enrollTokenHash: sha256hex(token),
    enrollExpiresAt: sql`now() + make_interval(mins => ${ENROLL_TOKEN_MINUTES})`,
  });
  return { runnerId: r.id, token };
}

export async function registerRunner(
  db: Db,
  s: RunnerSettings,
  req: RegisterRunnerRequest,
): Promise<RegisterRunnerResponse> {
  return withEnrollTx(db, req.enroll_token, async (tx, ctx, runnerId) => {
    // a runner holds exactly one key domain (06 §2.10): bot_exec, or release_exec for the release role
    const runner = await getRunner(tx, runnerId);
    const releaseRole = runner.runnerRoles.includes('release');
    const publicKey = releaseRole ? req.release_exec_public_key : req.bot_exec_public_key;
    if (!publicKey || (req.bot_exec_public_key && req.release_exec_public_key))
      throw new ApiFailure(400, 'runner.key_role_mismatch');
    await updateRow(tx, ctx, runners, runnerId, {
      status: 'online',
      enrollTokenHash: null,
      enrollExpiresAt: null,
      authTokenHash: req.secret_sha256,
      lastHeartbeatAt: sql`now()`,
    });
    await insertRow(tx, ctx, runnerKeys, {
      runnerId,
      keyRole: releaseRole ? 'release_exec' : 'bot_exec',
      publicKey,
      keyFingerprint: sha256hex(Buffer.from(publicKey, 'base64')),
    });
    return {
      runner_id: runnerId,
      workspace_id: ctx.workspaceId,
      lease_seconds: s.leaseSeconds,
      poll_ms: s.pollMs,
    };
  });
}

/** Work kinds a runner role takes: sandbox steps (incl. craft build) for bots, release steps for releasers. */
const KIND_FOR_ROLE: Record<string, string> = { bot: BOT_STEP, release: RELEASE_STEP };

export async function heartbeatAndPoll(
  db: Db,
  s: RunnerSettings,
  auth: { runnerId: string; secret: string },
  req: HeartbeatRequest,
): Promise<HeartbeatResponse> {
  // first and on its own: it locks rounds, which a write-back locks after the work item
  if (req.supplements?.length)
    await withRunnerTx(db, auth, (tx, ctx) =>
      applySupplementAcks(tx, ctx, auth.runnerId, req.supplements!),
    );
  return withRunnerTx(db, auth, async (tx, ctx) => {
    await touchRunner(tx, auth.runnerId, req.host);
    const renewed = await renewLeases(tx, auth.runnerId, req.leases, s.leaseSeconds);
    const lost = req.leases.map((l) => l.work_item_id).filter((id) => !renewed.has(id));

    const runner = await getRunner(tx, auth.runnerId);
    const assigned: StepAssignment[] = [];
    if (!runner.drainMode) assigned.push(...(await claimSteps(tx, ctx, s, runner, req.free_slots)));
    const supplements = await unreadSupplements(tx, [...renewed]);
    return {
      lost,
      assigned,
      poll_ms: s.pollMs,
      ...(runner.drainMode ? { drain_mode: true } : {}),
      ...(supplements.length ? { supplements } : {}),
    };
  });
}

/** Leases up to `limit` sandbox steps of the kinds the runner's roles take. */
async function claimSteps(
  tx: Tx,
  ctx: ActorCtx,
  s: RunnerSettings,
  runner: Awaited<ReturnType<typeof getRunner>>,
  limit: number,
  flowId?: string,
): Promise<StepAssignment[]> {
  const out: StepAssignment[] = [];
  for (const role of runner.runnerRoles) {
    const kind = KIND_FOR_ROLE[role];
    if (!kind) continue;
    const items = await claimForRunner(tx, {
      runnerId: runner.id,
      kind,
      limit: limit - out.length,
      seconds: s.leaseSeconds,
      flowId,
    });
    for (const item of items) {
      const a = await assignment(tx, ctx, runner.id, item, flowId !== undefined);
      if (a) out.push(a);
    }
  }
  return out;
}

/** The branch the round's prepare step left its workspace on (it reports it when done). */
export async function preparedBranch(tx: Tx, flowId: string, plan: Plan): Promise<string | null> {
  const keys = plan.nodes.filter((n) => n.node_kind === 'host_prepare').map((n) => n.key);
  if (!keys.length) return null;
  const [r] = await tx
    .select({ out: nodeRuns.structuredOutput })
    .from(nodeRuns)
    .where(
      and(
        eq(nodeRuns.flowInstanceId, flowId),
        inArray(nodeRuns.nodeKey, keys),
        eq(nodeRuns.status, 'done'),
      ),
    )
    .orderBy(desc(nodeRuns.createdAt))
    .limit(1);
  const branch = (r?.out as { branch?: unknown } | null)?.branch;
  return typeof branch === 'string' && branch ? branch : null;
}

async function assignment(
  tx: Tx,
  ctx: ActorCtx,
  runnerId: string,
  item: Awaited<ReturnType<typeof claimForRunner>>[number],
  /** it goes on in the segment the runner is in, with that segment's workspace */
  next: boolean,
): Promise<StepAssignment | null> {
  const p = item.payload as { node_run_id: string };
  const { run, flow } = await getNodeRunWithFlow(tx, p.node_run_id);
  const plan = flow.plan as Plan;
  const node = plan.nodes.find((n) => n.key === run.nodeKey)!;
  // delivery steps get what they need decided here (and may wait for the serial lock)
  let config = node.config ?? {};
  if (flow.kind === 'delivery' && isExecutorDeliveryStep(node)) {
    const extra = await prepareDeliveryStep(tx, ctx, item.id, run, flow, node);
    if (!extra) return null;
    config = { ...config, ...extra };
  }
  // a rollback waits while a release is changing the same place
  if (isRollbackStep(flow) && !(await prepareRollbackStep(tx, ctx, run, flow))) {
    await defer(tx, item.id, 3);
    return null;
  }
  // 按单选模型 (M2f-2): a round whose route names an engine starts only on an executor that runs it;
  // the rest of the segment stays there (next)
  if (flow.kind === 'round' && !next) {
    const engine = plan.nodes.find((n) => n.node_kind === 'ai_agent' && n.config?.engine_id)?.config
      ?.engine_id;
    if (typeof engine === 'string') {
      const [r] = await tx
        .select({ host: runners.host })
        .from(runners)
        .where(eq(runners.id, runnerId));
      if ((r?.host as RunnerHost | null)?.engine?.id !== engine) {
        await defer(tx, item.id, ENGINE_WAIT_SECONDS);
        return null;
      }
    }
  }
  // a step run again after its workspace was dropped builds it on the branch this round's prepare
  // took: the plan names fix/<project>/M-n, prepare may have moved to -2 when that name was taken
  if (flow.kind === 'round' && node.node_kind === 'ai_agent') {
    const branch = await preparedBranch(tx, flow.id, plan);
    if (branch) config = { ...config, branch };
  }
  // run again, by itself or sent on by a person: without what the attempt before left in a workspace
  // (06 §5.8); a check that goes back to the AI step in the same segment keeps it. A later AI step
  // goes on from what the first one did this time; one whose executor went down goes on from its
  // checkpoint. A person's hand-over starts clean anyway (config.human).
  if (
    flow.kind === 'round' &&
    config.human !== true &&
    (run.autoRetryNo > 0 || (!next && run.attemptNo > 1)) &&
    item.attempts === 1 &&
    (node.node_kind === 'host_prepare' ||
      node === plan.nodes.find((n) => n.node_kind === 'ai_agent' && !n.skip))
  )
    config = { ...config, fresh_workspace: true };
  // the workspace's own model goes with the step, sealed for the model proxy and never stored in the plan
  if (node.node_kind === 'ai_agent') {
    const gateway = await gatewayOf(tx);
    // a route's model replaces the main one; the gateway's credential stays the same (M2f-2)
    const model = typeof config.model === 'string' ? config.model : null;
    if (gateway) config = { ...config, gateway: model ? { ...gateway, model } : gateway };
    // what this step asked people and was answered, for the attempt the answer started (06 §5.6)
    if (flow.kind === 'round') {
      const answers = [
        ...(await answersFor(tx, flow.id, run.nodeKey)),
        ...(await retryNotesFor(tx, flow.id, run.nodeKey)),
      ];
      const supplements = await supplementsFor(tx, flow.id);
      const evidence = await evidenceFor(tx, flow.id);
      config = {
        ...config,
        material: {
          ...((config.material ?? {}) as Record<string, unknown>),
          ...(answers.length ? { answers } : {}),
          ...(supplements.length ? { supplements } : {}),
          ...(evidence.length ? { evidence } : {}),
        },
      };
    }
  }
  let repos = plan.repos ?? [];
  if (isPluginRun(flow)) ({ config, repos } = await prepareCommand(tx, ctx, run, flow, node));
  const taken = await updateRow(tx, ctx, nodeRuns, run.id, { executorId: runnerId });
  // handing a delivery step out also starts its release record
  await publishNodeRun(tx, ctx, flow.ticketId, taken);
  return {
    work_item_id: item.id,
    lease_token: item.leaseToken!,
    fence: item.fence,
    lease_expires_at: item.leaseExpiresAt!.toISOString(),
    flow_instance_id: flow.id,
    node_run_id: run.id,
    node_key: run.nodeKey,
    node_kind: node.node_kind ?? run.nodeKind,
    attempt_no: run.attemptNo,
    repo_id: run.repoId,
    config,
    repos,
  };
}

/**
 * Write-back: refused unless this runner still holds the lease with the same fence. With take_next,
 * a sandbox step of the same flow that the write-back opened is leased to this runner in the same
 * transaction, so a segment of execution nodes stays where its workspace is (06 §2.12).
 */
export async function completeRoundStep(
  db: Db,
  s: RunnerSettings,
  auth: { runnerId: string; secret: string },
  req: CompleteStepRequest,
): Promise<StepAssignment | null> {
  if (JSON.stringify(req.output).length > STEP_OUTPUT_LIMIT)
    throw new OutputTooLargeError('step output too large');
  return withRunnerTx(db, auth, async (tx, ctx) => {
    // the flow before the work item, like everything else that stops a step (flow.ts)
    await lockFlowOfWork(tx, req.work_item_id);
    const item = await lockHeldLease(tx, auth.runnerId, req);
    if (!item) throw new LeaseLostError();
    const p = item.payload as {
      flow_instance_id: string;
      node_run_id: string;
      fence_token?: number;
    };
    // the Skills the step used: what the round loaded into it, plus what it read on demand (06 §5.9)
    const [step] = await tx
      .select({
        key: nodeRuns.nodeKey,
        snapshot: rounds.skillsSnapshot,
        fence: rounds.fenceToken,
      })
      .from(nodeRuns)
      .leftJoin(rounds, eq(rounds.flowInstanceId, nodeRuns.flowInstanceId))
      .where(eq(nodeRuns.id, p.node_run_id));
    // the round was taken over after this step was queued (06 §3.1 我来接手)
    if (step?.fence != null && p.fence_token !== undefined && step.fence !== p.fence_token)
      throw new LeaseLostError();
    if (req.supplements?.length)
      await applySupplementAcks(
        tx,
        ctx,
        auth.runnerId,
        req.supplements.map((s) => ({ work_item_id: item.id, ...s })),
      );
    const snapshot = step?.snapshot as SkillsSnapshot | null | undefined;
    const used = step ? usedSkills(snapshot?.[step.key], req.output.skills_read) : [];
    await updateRow(tx, ctx, nodeRuns, p.node_run_id, {
      structuredOutput: req.output,
      ...(used.length ? { usedSkillVersions: used } : {}),
      ...(req.error ? { errorRaw: req.error } : {}),
    });
    await completeWork(tx, {
      workspaceId: ctx.workspaceId,
      workItemId: item.id,
      leaseToken: req.lease_token,
      fence: req.fence,
    });
    const commands = await pgOrchestrator.signal(tx, ctx, p.flow_instance_id, {
      type: 'node_finished',
      nodeRunId: p.node_run_id,
      outcome: req.outcome,
      retryable: req.retryable === true,
      workspaceLost: req.error?.startsWith(WORKSPACE_LOST) === true,
    });
    // an environment sign-in writes its results onto the accounts it tried
    const [ran] = await tx.select().from(nodeRuns).where(eq(nodeRuns.id, p.node_run_id));
    if (ran?.nodeKey === ENV_LOGIN)
      await loginFinished(tx, ctx, p.flow_instance_id, ran.nodeKey, req.output);
    // a round's ticket follows its flow (06 §3.1, §3.2); a delivery step records what it did
    await roundStepFinished(tx, ctx, p.flow_instance_id, p.node_run_id, req.outcome, {
      retried: req.outcome === 'failed' && commands.some((c) => c.type === 'open_node'),
    });
    await deliveryStepFinished(
      tx,
      ctx,
      p.flow_instance_id,
      p.node_run_id,
      // only a round's AI step asks people
      req.outcome === 'asked' ? 'failed' : req.outcome,
      req.output,
      req.error,
    );
    await rollbackStepFinished(
      tx,
      ctx,
      p.flow_instance_id,
      p.node_run_id,
      req.outcome === 'done' ? 'done' : 'failed',
      req.output,
      req.error,
    );
    await commandFinished(tx, ctx, p.flow_instance_id, p.node_run_id, req.outcome === 'done');
    if (!req.take_next) return null;
    const runner = await getRunner(tx, auth.runnerId);
    if (runner.drainMode) return null;
    const [next] = await claimSteps(tx, ctx, s, runner, 1, p.flow_instance_id);
    return next ?? null;
  });
}

/**
 * The credential of a repo in the step this runner holds, sealed to its bot_exec key (06 §2.10). Only
 * secrets the step's plan references, never personal_exec, and every delivery is recorded so a stolen
 * executor's secrets can be re-issued.
 */
export async function fetchCredential(
  db: Db,
  sources: SourceSettings,
  auth: { runnerId: string; secret: string },
  req: FetchCredentialRequest,
): Promise<CredentialEnvelope> {
  const out = await withRunnerTx(db, auth, async (tx) => {
    const item = await lockHeldLease(tx, auth.runnerId, req);
    if (!item) throw new LeaseLostError();
    const { flow } = await getNodeRunWithFlow(
      tx,
      (item.payload as { node_run_id: string }).node_run_id,
    );
    const plan = flow.plan as Plan;
    const envRef = envLoginRefs(plan).includes(req.secret_id);
    const refs = (plan.repos ?? []).map((r) => r.credential_ref);
    if (!envRef && !refs.includes(req.secret_id))
      throw new ApiFailure(403, 'runner.credential_not_in_step');
    const key = await botKeyOf(tx, auth.runnerId);
    const record = (keyEpoch: number) =>
      tx
        .insert(secretDeliveries)
        .values({
          workspaceId: item.workspaceId,
          secretId: req.secret_id,
          runnerId: auth.runnerId,
          keyEpoch,
        })
        .onConflictDoUpdate({
          target: [
            secretDeliveries.workspaceId,
            secretDeliveries.secretId,
            secretDeliveries.runnerId,
          ],
          set: { lastDeliveredAt: sql`now()`, keyEpoch },
        });
    if (envRef) {
      // an environment account (06 §2.4): the secret as it was typed, for the browser sign-in
      const [secret] = await tx.select().from(secretItems).where(eq(secretItems.id, req.secret_id));
      if (!secret?.ciphertext || !secret.wrappedDek)
        throw new ApiFailure(404, 'runner.credential_gone');
      if (secret.credentialClass !== 'workspace_secret')
        throw new ApiFailure(403, 'runner.credential_not_for_bot');
      const value = openSecret(sources.masterKey, {
        ciphertext: secret.ciphertext,
        wrappedDek: secret.wrappedDek,
      });
      const env = sealToRunner(key.publicKey, key.keyFingerprint, req.secret_id, {
        secret: String(value.secret ?? ''),
      });
      await record(secret.keyEpoch);
      return env;
    }
    const [row] = await tx
      .select({ secret: secretItems, connector: connectors })
      .from(secretItems)
      .innerJoin(connectors, eq(connectors.secretId, secretItems.id))
      .where(eq(secretItems.id, req.secret_id));
    if (!row?.secret.ciphertext || !row.secret.wrappedDek)
      throw new ApiFailure(404, 'runner.credential_gone');
    if (row.secret.credentialClass === 'personal_exec')
      throw new ApiFailure(403, 'runner.credential_not_for_bot');
    const bound =
      row.connector.pluginId === KERNEL_GIT ? bindingOf(row.connector.config as never) : null;
    if (bound) {
      // bound to a service: the way to the code it gives now, asked between the transactions
      const svc = await slotServiceOf(tx, sources.masterKey, item.workspaceId, bound);
      await record(row.secret.keyEpoch);
      return { svc, key };
    }
    const plugin = codeSourceOf(await connectorsIn(tx, sources), row.connector.pluginId);
    const credential = openSecret(sources.masterKey, {
      ciphertext: row.secret.ciphertext,
      wrappedDek: row.secret.wrappedDek,
    });
    await record(row.secret.keyEpoch);
    // asked between the transactions: a connector of a service answers over the network (06 §12.5)
    return { plugin, credential, key };
  });
  if ('plugin' in out && out.plugin && out.credential) {
    const h = await out.plugin.gitAuth(out.credential);
    return sealToRunner(out.key.publicKey, out.key.keyFingerprint, req.secret_id, {
      git_http_header: `${h.header}: ${h.value}`,
    });
  }
  if (!('svc' in out)) return out;
  const header = headerOf((await accessOf(out.svc)).credential);
  if (!header) throw new ApiFailure(409, 'code_slot.no_git_access');
  return sealToRunner(out.key.publicKey, out.key.keyFingerprint, req.secret_id, {
    git_http_header: header,
  });
}

async function botKeyOf(tx: Tx, runnerId: string) {
  const [key] = await tx
    .select()
    .from(runnerKeys)
    .where(
      and(
        eq(runnerKeys.runnerId, runnerId),
        eq(runnerKeys.keyRole, 'bot_exec'),
        eq(runnerKeys.status, 'active'),
      ),
    );
  if (!key) throw new ApiFailure(409, 'runner.no_key');
  return key;
}
