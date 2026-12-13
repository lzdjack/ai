// Executors: enrollment and the RunnerTransport calls (docs/06 §2.12, §5.3a).
// A runner leases one node run at a time per free slot, renews while it works, and writes back
// with the lease token and fence it was handed, signed with its attest key; the write-back commits
// together with advance(). Its keys are replaced when they are older than the workspace allows.
import crypto from 'node:crypto';
import {
  DEFAULT_RISK_RULES,
  isSealed,
  KERNEL_GIT,
  SEALED_PICK,
  ENROLL_TOKEN_PREFIX,
  STEP_OUTPUT_LIMIT,
  WORKSPACE_LOST,
  attestedBytes,
  deliveryRejected,
  isolationAtLeast,
  type IsolationTier,
  type RiskRules,
  type RunnerPluginSpec,
  type RunnerPluginState,
  type CompleteStepRequest,
  type CredentialEnvelope,
  type FetchCredentialRequest,
  type HeartbeatRequest,
  type HeartbeatResponse,
  type RegisterRunnerRequest,
  type RegisterRunnerResponse,
  type RotateKeysRequest,
  type RotateKeysResponse,
  type RunnerHost,
  type SkillsSnapshot,
  type StepAssignment,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNotNull, isNull, like, sql } from 'drizzle-orm';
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
  projects,
  rounds,
  runnerKeys,
  runners,
  secretDeliveries,
  secretItems,
  workspaceModules,
} from '../db/schema/index.ts';
import { gatewayOf } from './ai-settings-service.ts';
import { ApiFailure } from './errors.ts';
import { ENV_LOGIN, envAccountRefs, loginFinished } from './env-account-service.ts';
import { codeSourceOf } from './plugins.ts';
import { accessOf, bindingOf, slotServiceOf } from './code-slots.ts';
import { headerOf } from '@cloudcraft/kernel-git';
import { carryOver, changed as encryptionChanged } from './encryption-service.ts';
import { credentialOf, sealToRunner } from './secrets.ts';
import type { SourceSettings } from './source-service.ts';
import { usedSkills } from './skill-service.ts';
import { applySupplementAcks, supplementsFor, unreadSupplements } from './supplement-service.ts';
import { answersFor, evidenceFor, retryNotesFor } from './bot-question-service.ts';
import { roundStepFinished } from './ticket-service.ts';
import { defer, deliveryStepFinished, prepareDeliveryStep } from './release-step-service.ts';
import { localRunnersOf } from './local-folders.ts';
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
  heldRunOf,
  inPersonalSpace,
  lockFlowOfWork,
  lockHeldLease,
  pluginRevision,
  renewLeases,
  touchRunner,
} from '../repo/runner-repo.ts';
import { connectorsIn } from './workspace-connectors.ts';
import { installedRows, mcpOf } from './custom-plugins.ts';
/**
 * How long a round waits before it is offered again when this executor runs another engine or keeps
 * runs apart less strongly than the round's risk asks for.
 */
const ENGINE_WAIT_SECONDS = 15;
/** how soon a step on a computer's local folders is offered again when another executor took it */
const LOCAL_WAIT_SECONDS = 10;

export interface RunnerSettings {
  leaseSeconds: number;
  pollMs: number;
  /** a runner's keys are replaced once they are this many days old (CC_RUNNER_KEY_DAYS, default 90) */
  keyDays?: number;
}

export const KEY_DAYS = 90;

/** Ed25519 signature of a runner's write-back, kept with the replay verdict it carried (06 §5.7). */
export interface Attestation {
  runner_id: string;
  key_fingerprint: string;
  /** sha256 (hex) of attestedBytes(request): what was signed */
  digest: string;
  signature: string;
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
  o: { name: string; roles?: string[]; personalOf?: string },
): Promise<{ runnerId: string; token: string }> {
  const token = ENROLL_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  const r = await insertRow(tx, ctx, runners, {
    name: o.name,
    runnerRoles: o.roles ?? ['bot'],
    ...(o.personalOf ? { scope: 'personal', ownerUserId: o.personalOf } : {}),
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
    await insertKeys(tx, ctx, runnerId, 1, {
      [releaseRole ? 'release_exec' : 'bot_exec']: publicKey,
      attest: req.attest_public_key,
    });
    // 数据加密's executor list gains it without a refresh
    await encryptionChanged(tx, ctx, runnerId);
    return {
      runner_id: runnerId,
      workspace_id: ctx.workspaceId,
      lease_seconds: s.leaseSeconds,
      poll_ms: s.pollMs,
    };
  });
}

async function insertKeys(
  tx: Tx,
  ctx: ActorCtx,
  runnerId: string,
  epoch: number,
  keys: Record<string, string>,
) {
  const out: (typeof runnerKeys.$inferSelect)[] = [];
  for (const [keyRole, publicKey] of Object.entries(keys)) {
    const der = Buffer.from(publicKey, 'base64');
    // a key that does not parse, or of the wrong kind, is refused now rather than at its first use
    let kind: string | undefined;
    try {
      kind = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }).asymmetricKeyType;
    } catch {
      kind = undefined;
    }
    if (kind !== (keyRole === 'attest' ? 'ed25519' : 'x25519'))
      throw new ApiFailure(400, 'runner.bad_key');
    out.push(
      await insertRow(tx, ctx, runnerKeys, {
        runnerId,
        keyRole,
        publicKey,
        keyFingerprint: sha256hex(der),
        epoch,
      }),
    );
  }
  return out;
}

/** The runner's keys in use (its key domain and attest). */
const activeKeys = (tx: Tx, runnerId: string) =>
  tx
    .select()
    .from(runnerKeys)
    .where(and(eq(runnerKeys.runnerId, runnerId), eq(runnerKeys.status, 'active')));

/**
 * Rotation (06 §2.10): the runner's new keys and secret replace the old ones in this transaction, so
 * a copy of the old secret or keys taken from the host stops working. The runner sends it only while
 * it holds no lease: nothing in flight was sealed to the old key.
 */
export async function rotateKeys(
  db: Db,
  auth: { runnerId: string; secret: string },
  req: RotateKeysRequest,
): Promise<RotateKeysResponse> {
  return withRunnerTx(db, auth, async (tx, ctx) => {
    const old = await activeKeys(tx, auth.runnerId);
    const domain = old.find((k) => k.keyRole !== 'attest');
    if (!domain) throw new ApiFailure(409, 'runner.no_key');
    const epoch = Math.max(...old.map((k) => k.epoch)) + 1;
    for (const k of old)
      await updateRow(tx, ctx, runnerKeys, k.id, {
        status: 'revoked',
        revokedAt: new Date(),
        revokedReason: 'rotated',
      });
    const made = await insertKeys(tx, ctx, auth.runnerId, epoch, {
      [domain.keyRole]: req.exec_public_key,
      attest: req.attest_public_key,
    });
    const next = made.find((k) => k.keyRole === domain.keyRole);
    if (next) await carryOver(tx, ctx, domain, next.id, req);
    await updateRow(tx, ctx, runners, auth.runnerId, { authTokenHash: req.secret_sha256 });
    return { epoch };
  });
}

/** Whether the runner's keys are past their age (the oldest active one decides). */
async function keysDue(tx: Tx, runnerId: string, days: number) {
  const r = await tx.execute<{ due: boolean }>(sql`
    select coalesce(min(created_at) < now() - make_interval(days => ${days}), false) as due
    from runner_keys where runner_id = ${runnerId} and status = 'active'`);
  return r.rows[0]?.due === true;
}

/** Work kinds a runner role takes: sandbox steps (incl. craft build) for bots, release steps for releasers. */
const KIND_FOR_ROLE: Record<string, string> = { bot: BOT_STEP, release: RELEASE_STEP };

export async function heartbeatAndPoll(
  db: Db,
  s: RunnerSettings,
  auth: { runnerId: string; secret: string },
  req: HeartbeatRequest,
  masterKey: Buffer,
): Promise<HeartbeatResponse> {
  // first and on its own: it locks rounds, which a write-back locks after the work item
  if (req.supplements?.length)
    await withRunnerTx(db, auth, (tx, ctx) =>
      applySupplementAcks(tx, ctx, auth.runnerId, req.supplements!),
    );
  // on its own too: it locks only the step runs
  if (req.progress?.length)
    await withRunnerTx(db, auth, (tx, ctx) =>
      reachMilestones(tx, ctx, auth.runnerId, req.progress!),
    );
  return withRunnerTx(db, auth, async (tx, ctx) => {
    await touchRunner(tx, auth.runnerId, req.host);
    const renewed = await renewLeases(tx, auth.runnerId, req.leases, s.leaseSeconds);
    const lost = req.leases.map((l) => l.work_item_id).filter((id) => !renewed.has(id));

    const runner = await getRunner(tx, auth.runnerId);
    // keys past their age: nothing new, so the runner gets idle and can replace them
    const due = await keysDue(tx, auth.runnerId, s.keyDays ?? KEY_DAYS);
    const assigned: StepAssignment[] = [];
    if (!runner.drainMode && !due)
      assigned.push(...(await claimSteps(tx, ctx, s, runner, req.free_slots)));
    const supplements = await unreadSupplements(tx, [...renewed]);
    const plugins = runner.runnerRoles.includes('bot')
      ? await pluginsToRun(tx, masterKey, auth.runnerId, req.host?.plugins ?? [])
      : null;
    return {
      lost,
      assigned,
      poll_ms: s.pollMs,
      ...(runner.drainMode ? { drain_mode: true } : {}),
      ...(due && renewed.size === 0 ? { rotate_keys: true } : {}),
      ...(supplements.length ? { supplements } : {}),
      ...(plugins ? { plugins } : {}),
    };
  });
}

/** Where the AI steps the runner holds got to (06 §5.1 里程碑): the ticket's progress bar follows. */
async function reachMilestones(
  tx: Tx,
  ctx: ActorCtx,
  runnerId: string,
  progress: NonNullable<HeartbeatRequest['progress']>,
): Promise<void> {
  for (const p of progress) {
    const runId = await heldRunOf(tx, runnerId, p.work_item_id);
    if (!runId) continue;
    const { run, flow } = await getNodeRunWithFlow(tx, runId);
    if (run.status !== 'running' || run.milestone === p.milestone) continue;
    const next = await updateRow(tx, ctx, nodeRuns, run.id, { milestone: p.milestone });
    await publishNodeRun(tx, ctx, flow.ticketId, next);
  }
}

/**
 * The plugin services this executor is to run (06 §12.6 第 4 条, M3t): every enabled plugin the workspace
 * runs on it. A revision names what it is started with — the version, the deployment notes and the
 * environment — and only a revision the executor does not run yet comes with the notes and the
 * environment, sealed to its bot_exec key and recorded like any secret it is handed (06 §2.10).
 */
async function pluginsToRun(
  tx: Tx,
  masterKey: Buffer,
  runnerId: string,
  running: RunnerPluginState[],
): Promise<RunnerPluginSpec[]> {
  const mine = await tx
    .select({
      moduleId: workspaceModules.moduleId,
      secretId: workspaceModules.deploySecretId,
      workspaceId: workspaceModules.workspaceId,
    })
    .from(workspaceModules)
    .where(
      and(
        eq(workspaceModules.runnerId, runnerId),
        eq(workspaceModules.runBy, 'executor'),
        eq(workspaceModules.status, 'enabled'),
        isNull(workspaceModules.deletedAt),
      ),
    );
  if (!mine.length) return [];
  const pkgs = new Map((await installedRows(tx)).map((r) => [r.moduleId, r]));
  const out: RunnerPluginSpec[] = [];
  for (const m of mine) {
    const p = pkgs.get(m.moduleId);
    const spec = p?.kind === 'mcp' ? mcpOf(p) : null;
    if (!p || !spec?.deploy?.port) continue;
    const deploy = { run: spec.deploy.run, port: spec.deploy.port };
    const [secret] = m.secretId
      ? await tx.select().from(secretItems).where(eq(secretItems.id, m.secretId))
      : [];
    const revision = pluginRevision(m.moduleId, p.version, deploy, secret ?? null);
    if (running.some((r) => r.module_id === m.moduleId && r.revision === revision)) {
      out.push({ module_id: m.moduleId, revision });
      continue;
    }
    let env: CredentialEnvelope | null = null;
    const value = secret ? credentialOf(masterKey, secret) : null;
    if (secret && value) {
      const key = await botKeyOf(tx, runnerId);
      // sealed (数据加密): the executor opens it with its copy of the workspace key
      env = sealToRunner(key.publicKey, key.keyFingerprint, secret.id, {
        env: isSealed(value) ? { ...value, [SEALED_PICK]: 'env' } : (value.env ?? {}),
      });
      await tx
        .insert(secretDeliveries)
        .values({
          workspaceId: m.workspaceId,
          secretId: secret.id,
          runnerId,
          keyEpoch: secret.keyEpoch,
        })
        .onConflictDoUpdate({
          target: [
            secretDeliveries.workspaceId,
            secretDeliveries.secretId,
            secretDeliveries.runnerId,
          ],
          set: { lastDeliveredAt: sql`now()`, keyEpoch: secret.keyEpoch },
        });
    }
    out.push({ module_id: m.moduleId, revision, deploy: { ...deploy, env } });
  }
  return out;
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
  // a personal executor works for its owner's personal space only (M3j), and so do the local folders
  // of its computer (M3k)
  if (runner.scope === 'personal' && !(await inPersonalSpace(tx))) return out;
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

/**
 * The weakest isolation a round may run in (06 §5.3, §13.6 item 15): the project's rule for the
 * ticket's risk. A round's own level is known only once it is delivered, so the ticket counts at the
 * highest level an earlier round of it was delivered at, L0 before any.
 */
async function isolationNeeded(
  tx: Tx,
  flow: { projectId: string; ticketId: string | null },
): Promise<IsolationTier> {
  const [p] = await tx
    .select({ rules: projects.riskRules })
    .from(projects)
    .where(eq(projects.id, flow.projectId));
  const tiers = {
    ...DEFAULT_RISK_RULES.isolation,
    ...((p?.rules ?? {}) as RiskRules).isolation,
  };
  const delivered = flow.ticketId
    ? await tx
        .selectDistinct({ level: rounds.riskLevel })
        .from(rounds)
        .where(and(eq(rounds.ticketId, flow.ticketId), isNotNull(rounds.riskLevel)))
    : [];
  const level = (['L2', 'L1'] as const).find((l) => delivered.some((d) => d.level === l)) ?? 'L0';
  return tiers[level] ?? 'process';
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
  const [r] = await tx.select({ host: runners.host }).from(runners).where(eq(runners.id, runnerId));
  const host = r?.host as RunnerHost | null;
  // 按单选模型 (M2f-2): a round whose route names an engine starts only on an executor that runs it;
  // the rest of the segment stays there (next)
  if (flow.kind === 'round' && !next) {
    const engine = plan.nodes.find((n) => n.node_kind === 'ai_agent' && n.config?.engine_id)?.config
      ?.engine_id;
    if (typeof engine === 'string' && host?.engine?.id !== engine) {
      await defer(tx, item.id, ENGINE_WAIT_SECONDS);
      return null;
    }
    // 按风险匹配隔离等级 (M3m): a segment starts only on an executor that keeps runs apart at least
    // as strongly as the project asks for the ticket's risk; one that never said counts as the weakest
    if (!isolationAtLeast(host?.isolation ?? 'process', await isolationNeeded(tx, flow))) {
      await defer(tx, item.id, ENGINE_WAIT_SECONDS);
      return null;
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
      const check = await lastRejection(tx, flow.id);
      const supplements = await supplementsFor(tx, flow.id);
      const evidence = await evidenceFor(tx, flow.id);
      config = {
        ...config,
        material: {
          ...((config.material ?? {}) as Record<string, unknown>),
          ...(answers.length ? { answers } : {}),
          ...(check ? { check } : {}),
          ...(supplements.length ? { supplements } : {}),
          ...(evidence.length ? { evidence } : {}),
        },
      };
    }
  }
  let repos = plan.repos ?? [];
  if (isPluginRun(flow)) ({ config, repos } = await prepareCommand(tx, ctx, run, flow, node));
  // 本机代码目录 (M3k): a Bot step on a repository in a computer's folders runs on that computer's
  // Bot executor only; anywhere else it waits for it
  if (item.kind === BOT_STEP) {
    const on = await localRunnersOf(tx, [
      ...repos.map((r) => r.id),
      ...(run.repoId ? [run.repoId] : []),
    ]);
    if (on.size && !(on.size === 1 && on.has(runnerId))) {
      await defer(tx, item.id, LOCAL_WAIT_SECONDS);
      return null;
    }
  }
  const taken = await updateRow(tx, ctx, nodeRuns, run.id, {
    executorId: runnerId,
    isolationTier: host?.isolation ?? null,
  });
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
 * What the machine check last turned this round's delivery down for (06 §5.7): the checks and the end
 * of what each printed, for the AI step that does the work again. Null when the last check stopped
 * for another reason.
 */
async function lastRejection(tx: Tx, flowId: string) {
  const [last] = await tx
    .select({ error: nodeRuns.errorRaw, output: nodeRuns.structuredOutput })
    .from(nodeRuns)
    .where(
      and(
        eq(nodeRuns.flowInstanceId, flowId),
        eq(nodeRuns.status, 'failed'),
        like(nodeRuns.errorRaw, 'replay failed: %'),
      ),
    )
    .orderBy(desc(nodeRuns.createdAt))
    .limit(1);
  if (!last?.error || !deliveryRejected(last.error)) return null;
  const logs = (last.output as { logs?: Record<string, string> } | null)?.logs ?? {};
  return { error: last.error.slice(0, 1000), logs };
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
    const attestation = await checkAttestation(tx, auth.runnerId, req);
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
      ...(req.milestone ? { milestone: req.milestone } : {}),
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
      attestation,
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

/** Refuses a write-back the runner's active attest key did not sign (06 §5.7). */
async function checkAttestation(
  tx: Tx,
  runnerId: string,
  req: CompleteStepRequest,
): Promise<Attestation> {
  const key = (await activeKeys(tx, runnerId)).find((k) => k.keyRole === 'attest');
  const digest = crypto.createHash('sha256').update(attestedBytes(req)).digest();
  const signature = Buffer.from(req.attestation.signature, 'base64');
  const ok =
    !!key &&
    crypto.verify(
      null,
      digest,
      { key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' },
      signature,
    );
  if (!ok) throw new ApiFailure(400, 'runner.bad_signature');
  return {
    runner_id: runnerId,
    key_fingerprint: key.keyFingerprint,
    digest: digest.toString('hex'),
    signature: req.attestation.signature,
  };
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
    const envRef = envAccountRefs(plan).includes(req.secret_id);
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
      const value = secret ? credentialOf(sources.masterKey, secret) : null;
      if (!secret || !value) throw new ApiFailure(404, 'runner.credential_gone');
      if (secret.credentialClass !== 'workspace_secret')
        throw new ApiFailure(403, 'runner.credential_not_for_bot');
      const env = sealToRunner(key.publicKey, key.keyFingerprint, req.secret_id, {
        secret: isSealed(value)
          ? { ...value, [SEALED_PICK]: 'secret' }
          : String(value.secret ?? ''),
      });
      await record(secret.keyEpoch);
      return env;
    }
    const [row] = await tx
      .select({ secret: secretItems, connector: connectors })
      .from(secretItems)
      .innerJoin(connectors, eq(connectors.secretId, secretItems.id))
      .where(eq(secretItems.id, req.secret_id));
    const credential = row ? credentialOf(sources.masterKey, row.secret) : null;
    if (!row || !credential) throw new ApiFailure(404, 'runner.credential_gone');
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
    await record(row.secret.keyEpoch);
    // the core's Git with a sealed token (数据加密): the executor opens it and makes the header itself
    if (isSealed(credential) && row.connector.pluginId === KERNEL_GIT)
      return sealToRunner(key.publicKey, key.keyFingerprint, req.secret_id, {
        git_credential: credential,
      });
    // asked between the transactions: a connector of a service answers over the network (06 §12.5)
    return { plugin, credential, key };
  });
  if ('plugin' in out && out.plugin && out.credential) {
    const h = await out.plugin.gitAuth(out.credential);
    // a connector service's answer for a sealed token comes sealed to the workspace key
    return sealToRunner(out.key.publicKey, out.key.keyFingerprint, req.secret_id, {
      ...(isSealed(h) ? { git_auth: h } : { git_http_header: `${h.header}: ${h.value}` }),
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
