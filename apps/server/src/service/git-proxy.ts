// The Git proxy (06 §16.2 D9, §16.13; AC4d-2). A Bot executor never holds a repository's credential:
// it reaches each repository of its step as `RUNNER_PATHS.git/<repo_id>` on the server with a token
// good for 15 minutes and for that step's lease only, and the server adds the credential on the way
// to the platform. Fetches pass through. A push is read first: its objects go into a scratch
// directory beside a mirror of the repository, and each ref update is checked against the step's
// rules (only the step's own branch, fast-forward only, no tag, no delete, no change to the CI paths
// of risk.ci_paths); a refused push never reaches the platform and git shows why. Every push the
// proxy let through or refused is a row of git_pushes, which is audited; a delivery whose head did
// not come through here is not taken (ticket-service deliverOne).
//
// 数据加密: where the server cannot open the credential, the executor gets it sealed as before, with
// the same rules to check on its own clone before it pushes, and reports the push (reportPush).
//
// An AI colleague's task (06 §16.2 D4, D9; AC6-2) reaches the repositories of the task the same way
// from its task workspace: a token for the task and one repository, good while the task is open, that
// pushes only to the task's own branch under the same rules. The workspace never holds the
// credential. A 数据加密 workspace's credential the server cannot open, so its tasks cannot use git.
import {
  DEFAULT_RISK_RULES,
  isSealed,
  KERNEL_GIT,
  KERNEL_LOCAL,
  RUNNER_PATHS,
  type RunnerGitAccess,
  type GitAccessRequest,
  type GitPushPolicy,
  type ReportPushRequest,
  type RiskRules,
} from '@cloudcraft/core-protocol';
import { headerOf, lsRemote, mirror } from '@cloudcraft/kernel-git';
import {
  parseReceivePack,
  pushRefusals,
  refusedAnswer,
  withPushedObjects,
  type PushRefusal,
  type RefUpdate,
} from '@cloudcraft/kernel-git/push';
import { and, asc, eq, isNull } from 'drizzle-orm';
import {
  LeaseLostError,
  withLeaseTx,
  withRunnerTx,
  withWorkspaceTx,
  type ActorCtx,
  type Db,
  type Lease,
  type Tx,
} from '../db/client.ts';
import {
  aiTasks,
  connectors,
  gitPushes,
  projects,
  repoTargets,
  repos,
  secretItems,
  tickets,
  workItems,
} from '../db/schema/index.ts';
import { insertRow } from '../db/write.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { inTaskSession } from '../ai/global-rules.ts';
import { planLocked } from '../repo/plan-repo.ts';
import { getNodeRunWithFlow, lockHeldLease } from '../repo/runner-repo.ts';
import { codeMoved } from './code-fetch-queue.ts';
import { accessOf, bindingOf, slotServiceOf } from './code-slots.ts';
import { readClaims, signClaims } from './signed-claims.ts';
import { ApiFailure } from './errors.ts';
import { codeSourceOf } from './plugins.ts';
import { deliveryPushBranches } from './release-step-service.ts';
import { botKeyOf, preparedBranch, recordDelivery } from './runner-service.ts';
import { workspaceRiskRules } from './scoped-config-service.ts';
import { credentialOf, sealToRunner } from './secrets.ts';
import type { SourceSettings } from './source-service.ts';
import { connectorsIn } from './workspace-connectors.ts';

export interface GitProxySettings {
  /** where the mirrors pushes are checked against are kept */
  cacheDir: string;
  /** the largest push taken, in bytes */
  pushLimit: number;
}

const TOKEN_MS = 15 * 60_000;

// ---------- the token ----------

/** a Bot step's: good while the executor holds the step's lease */
interface StepClaims {
  ws: string;
  wi: string;
  lt: string;
  f: number;
  repo: string;
  exp: number;
}

/** an AI colleague task's: good while the task is open; acts as the task's owner */
interface TaskClaims {
  ws: string;
  u: string;
  task: string;
  repo: string;
  exp: number;
}

type Claims = StepClaims | TaskClaims;
const forTask = (c: Claims): c is TaskClaims => 'task' in c;

const TOKEN_LABEL = 'cloudcraft git proxy';

// ---------- what a step may do with a repository ----------

type Credential =
  | { kind: 'none' }
  | {
      kind: 'bound';
      svc: Awaited<ReturnType<typeof slotServiceOf>>;
      secretId: string;
      keyEpoch: number;
    }
  | {
      kind: 'plugin';
      plugin: NonNullable<ReturnType<typeof codeSourceOf>>;
      pluginId: string;
      credential: Record<string, unknown>;
      secretId: string;
      keyEpoch: number;
    };

interface StepGit {
  projectId: string;
  /** whose pushes: a Bot step's node run, or an AI colleague's task */
  nodeRunId: string | null;
  taskId: string | null;
  cloneUrl: string;
  policy: GitPushPolicy;
  credential: Credential;
}

/** The CI paths of the project: the workspace's setting over the project's own, else the default. */
async function ciPathsOf(tx: Tx, projectId: string): Promise<string[]> {
  const [p] = await tx
    .select({ rules: projects.riskRules })
    .from(projects)
    .where(eq(projects.id, projectId));
  const rules = { ...((p?.rules ?? {}) as RiskRules), ...(await workspaceRiskRules(tx)) };
  return rules.ci_paths ?? [...DEFAULT_RISK_RULES.ci_paths];
}

/**
 * A round pushes to its fix/ branch: the one its prepare step took, or, before that, the name the
 * plan gives it or a numbered one beside it (a first round whose name was taken). A delivery step
 * pushes to the branch it was handed; any other step only reads.
 */
async function policyOf(
  tx: Tx,
  run: Awaited<ReturnType<typeof getNodeRunWithFlow>>['run'],
  flow: Awaited<ReturnType<typeof getNodeRunWithFlow>>['flow'],
): Promise<GitPushPolicy> {
  const plan = flow.plan as Plan;
  const node = plan.nodes.find((n) => n.key === run.nodeKey)!;
  const ci_paths = await ciPathsOf(tx, flow.projectId);
  if (flow.kind === 'round') {
    const prepared = await preparedBranch(tx, flow.id, plan);
    if (prepared) return { branches: [prepared], ci_paths };
    const named = plan.nodes
      .map((n) => n.config?.branch)
      .find((b): b is string => typeof b === 'string' && !!b);
    return named ? { branches: [named], numbered: named, ci_paths } : { branches: [], ci_paths };
  }
  if (flow.kind === 'delivery')
    return { branches: await deliveryPushBranches(tx, run, flow, node), ci_paths };
  return { branches: [], ci_paths };
}

export async function credentialIn(
  tx: Tx,
  sources: SourceSettings,
  workspaceId: string,
  secretId: string | undefined,
): Promise<Credential> {
  if (!secretId) return { kind: 'none' };
  // only what the step's plan references (the repo is in its plan), never a personal credential
  const [row] = await tx
    .select({ secret: secretItems, connector: connectors })
    .from(secretItems)
    .innerJoin(connectors, eq(connectors.secretId, secretItems.id))
    .where(eq(secretItems.id, secretId));
  const credential = row ? credentialOf(sources.masterKey, row.secret) : null;
  if (!row || !credential) throw new ApiFailure(404, 'runner.credential_gone');
  if (row.secret.credentialClass === 'personal_exec')
    throw new ApiFailure(403, 'runner.credential_not_for_bot');
  const keyEpoch = row.secret.keyEpoch;
  const bound =
    row.connector.pluginId === KERNEL_GIT ? bindingOf(row.connector.config as never) : null;
  // bound to a service: the way to the code it gives now, asked between the transactions
  if (bound)
    return {
      kind: 'bound',
      svc: await slotServiceOf(tx, sources.masterKey, workspaceId, bound),
      secretId,
      keyEpoch,
    };
  const plugin = codeSourceOf(await connectorsIn(tx, sources), row.connector.pluginId);
  if (!plugin) throw new ApiFailure(409, 'runner.credential_gone');
  return {
    kind: 'plugin',
    plugin,
    pluginId: row.connector.pluginId,
    credential,
    secretId,
    keyEpoch,
  };
}

async function stepGitOf(
  tx: Tx,
  sources: SourceSettings,
  item: { workspaceId: string; payload: unknown },
  repoId: string,
): Promise<StepGit> {
  const { run, flow } = await getNodeRunWithFlow(
    tx,
    (item.payload as { node_run_id: string }).node_run_id,
  );
  const spec = ((flow.plan as Plan).repos ?? []).find((r) => r.id === repoId);
  if (!spec) throw new ApiFailure(403, 'runner.repo_not_in_step');
  return {
    projectId: flow.projectId,
    nodeRunId: run.id,
    taskId: null,
    cloneUrl: spec.clone_url,
    policy: await policyOf(tx, run, flow),
    credential: await credentialIn(tx, sources, item.workspaceId, spec.credential_ref),
  };
}

/** An open task's repository as the task's owner sees it, its branch and the rules its pushes go by. */
async function taskRepoOf(tx: Tx, taskId: string, repoId: string) {
  const [task] = await tx
    .select()
    .from(aiTasks)
    .where(and(eq(aiTasks.id, taskId), eq(aiTasks.status, 'active')));
  if (!task?.branch || !task.repos.includes(repoId)) return null;
  // 只认任务自己的会话：别的对话改不了代码（docs/10 §17.16 第 8 条）
  if (!(await inTaskSession(tx, task.sessionId))) return null;
  // the project the pushes are recorded under: the work item's when the repo is in it, else the first
  const rows = await tx
    .select({ repo: repos, secretId: connectors.secretId, projectId: repoTargets.projectId })
    .from(repoTargets)
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .leftJoin(connectors, eq(connectors.id, repos.connectorId))
    .where(and(eq(repos.id, repoId), isNull(repos.deletedAt), isNull(repoTargets.deletedAt)))
    .orderBy(asc(repoTargets.createdAt));
  if (!rows.length) return null;
  const [item] = task.workItemId
    ? await tx
        .select({ projectId: tickets.projectId })
        .from(tickets)
        .where(eq(tickets.id, task.workItemId))
    : [];
  const mine = item?.projectId ?? task.projectId;
  const row = rows.find((r) => r.projectId === mine) ?? rows[0]!;
  const policy: GitPushPolicy = {
    // 说了先看计划、还没点头：只能拉（docs/10 §17.15 第 13 条）。并到别处去的，系统要先把以前写的推上去
    branches: !task.mergeInto && (await planLocked(tx, task.id)) ? [] : [task.branch],
    ci_paths: await ciPathsOf(tx, row.projectId),
  };
  return { task, row, policy };
}

/** A token's task, while it is open: the repository as the task's owner sees it, the task's branch. */
async function taskGitOf(tx: Tx, sources: SourceSettings, c: TaskClaims): Promise<StepGit | null> {
  const t = await taskRepoOf(tx, c.task, c.repo);
  if (!t) return null;
  return {
    projectId: t.row.projectId,
    nodeRunId: null,
    taskId: t.task.id,
    cloneUrl: t.row.repo.cloneUrl,
    policy: t.policy,
    credential: await credentialIn(tx, sources, c.ws, t.row.secretId ?? undefined),
  };
}

/**
 * 本机代码目录的任务推回目录（AC6-7f）：按这份规则查，查的是成员电脑上的执行器（Git 代理够不着目录）；null：不是
 * 这个任务的代码目录
 */
export async function folderPushPolicy(
  tx: Tx,
  taskId: string,
  repoId: string,
): Promise<GitPushPolicy | null> {
  const t = await taskRepoOf(tx, taskId, repoId);
  return t && t.row.repo.sourceType === 'local' ? t.policy : null;
}

/** 推回目录的结果记一行：推了的交付门禁才认，拒了的写明原因 */
export async function recordFolderPush(
  tx: Tx,
  ctx: ActorCtx,
  o: { taskId: string; repoId: string; update: RefUpdate; refused?: Omit<PushRefusal, 'ref'> },
): Promise<void> {
  const t = await taskRepoOf(tx, o.taskId, o.repoId);
  if (!t || t.row.repo.sourceType !== 'local') return;
  await insertRow(tx, ctx, gitPushes, {
    projectId: t.row.projectId,
    repoId: o.repoId,
    nodeRunId: null,
    taskId: o.taskId,
    runnerId: null,
    ref: o.update.ref,
    oldSha: o.update.old,
    newSha: o.update.new,
    outcome: o.refused ? 'refused' : 'pushed',
    reason: o.refused ? [o.refused.reason, ...(o.refused.paths ?? [])].join(' ') : null,
    via: 'computer',
  });
}

/** How long a task's token is good for: it sits in the task workspace's git config (taskGitAccess) */
const TASK_TOKEN_MS = 7 * 24 * 3_600_000;

/**
 * A task workspace's way to one repository of the task (AC6-2): the path under the server and the
 * header git sends. Asked as the task's owner; the token stays good only while the task is open.
 */
export function taskGitAccess(
  masterKey: Buffer,
  t: { workspaceId: string; ownerUserId: string; taskId: string; repoId: string },
): { path: string; header: string } {
  const token = signClaims<TaskClaims>(masterKey, TOKEN_LABEL, {
    ws: t.workspaceId,
    u: t.ownerUserId,
    task: t.taskId,
    repo: t.repoId,
    exp: Date.now() + TASK_TOKEN_MS,
  });
  return { path: `${RUNNER_PATHS.git}/${t.repoId}`, header: `Authorization: Bearer ${token}` };
}

/** The header the platform takes, made here (the network, outside any transaction). */
export async function headerFor(c: Credential): Promise<string | null> {
  if (c.kind === 'none') return null;
  if (c.kind === 'bound') {
    const h = headerOf((await accessOf(c.svc)).credential);
    if (!h) throw new ApiFailure(409, 'code_slot.no_git_access');
    return h;
  }
  const h = await c.plugin.gitAuth(c.credential);
  return `${h.header}: ${h.value}`;
}

export const sealedHere = (c: Credential) => c.kind === 'plugin' && isSealed(c.credential);
/** 本机代码目录: the folder is on the executor's computer, out of the proxy's reach */
const localHere = (c: Credential) => c.kind === 'plugin' && c.pluginId === KERNEL_LOCAL;

// ---------- what the executor asks for ----------

/** How the executor reaches a repository of the step it holds (RUNNER_RPCS fetchGitAccess). */
export async function fetchGitAccess(
  db: Db,
  sources: SourceSettings,
  auth: { runnerId: string; secret: string },
  req: GitAccessRequest,
): Promise<RunnerGitAccess> {
  type Out =
    | { access: RunnerGitAccess }
    | {
        service: Extract<Credential, { kind: 'plugin' }>;
        key: Awaited<ReturnType<typeof botKeyOf>>;
        policy: GitPushPolicy;
      };
  const out = await withRunnerTx(db, auth, async (tx): Promise<Out> => {
    const item = await lockHeldLease(tx, auth.runnerId, req);
    if (!item) throw new LeaseLostError();
    const g = await stepGitOf(tx, sources, item, req.repo_id);
    if (g.credential.kind === 'none') return { access: { mode: 'none' } satisfies RunnerGitAccess };
    if (localHere(g.credential))
      return { access: { mode: 'local', policy: g.policy } satisfies RunnerGitAccess };
    if (!sealedHere(g.credential) || g.credential.kind !== 'plugin') {
      const exp = Date.now() + TOKEN_MS;
      const token = signClaims<Claims>(sources.masterKey, TOKEN_LABEL, {
        ws: item.workspaceId,
        wi: item.id,
        lt: req.lease_token,
        f: req.fence,
        repo: req.repo_id,
        exp,
      });
      return {
        access: {
          mode: 'proxy',
          path: `${RUNNER_PATHS.git}/${req.repo_id}`,
          header: `Authorization: Bearer ${token}`,
          expires_at: new Date(exp).toISOString(),
        } satisfies RunnerGitAccess,
      };
    }
    // 数据加密: only an executor opens it; it is handed out sealed, as before, with the rules
    const c = g.credential;
    const key = await botKeyOf(tx, auth.runnerId);
    await recordDelivery(tx, item.workspaceId, c.secretId, auth.runnerId, c.keyEpoch);
    if (c.pluginId === KERNEL_GIT)
      return {
        access: {
          mode: 'direct',
          envelope: sealToRunner(key.publicKey, key.keyFingerprint, c.secretId, {
            git_credential: c.credential,
          }),
          policy: g.policy,
        } satisfies RunnerGitAccess,
      };
    return { service: c, key, policy: g.policy };
  });
  if ('access' in out) return out.access;
  // a connector service's answer for a sealed token comes sealed to the workspace key
  const h = await out.service.plugin.gitAuth(out.service.credential);
  return {
    mode: 'direct',
    envelope: sealToRunner(out.key.publicKey, out.key.keyFingerprint, out.service.secretId, {
      git_auth: h,
    }),
    policy: out.policy,
  };
}

/** A push the executor made directly (数据加密, 本机代码目录), after checking it against the rules itself. */
export async function reportPush(
  db: Db,
  sources: SourceSettings,
  auth: { runnerId: string; secret: string },
  req: ReportPushRequest,
): Promise<{ ok: true }> {
  await withRunnerTx(db, auth, async (tx, ctx) => {
    const item = await lockHeldLease(tx, auth.runnerId, req);
    if (!item) throw new LeaseLostError();
    const g = await stepGitOf(tx, sources, item, req.repo_id);
    if (!sealedHere(g.credential) && !localHere(g.credential))
      throw new ApiFailure(409, 'git_proxy.use_proxy');
    await insertRow(tx, ctx, gitPushes, {
      projectId: g.projectId,
      repoId: req.repo_id,
      nodeRunId: g.nodeRunId,
      runnerId: auth.runnerId,
      ref: req.ref,
      oldSha: req.old_sha,
      newSha: req.new_sha,
      outcome: 'pushed',
      via: 'runner',
    });
    await codeMoved(tx, ctx, req.repo_id, req.ref);
  });
  return { ok: true };
}

// ---------- the proxy ----------

const leaseOf = (c: StepClaims): Lease => ({
  workspaceId: c.ws,
  workItemId: c.wi,
  leaseToken: c.lt,
  fence: c.f,
});

/** A request to the proxy, its token checked against a lease that is still held. */
export interface ProxiedStep {
  claims: Claims;
  step: StepGit;
  /** the platform's address of the repository and the header that reaches it */
  reach: { url: string; header: string | null };
}

/** `Authorization: Bearer <token>` of a request for `repo`: the step it was given to, or null. */
export async function proxiedStep(
  db: Db,
  sources: SourceSettings,
  authorization: string | undefined,
  repo: string,
): Promise<ProxiedStep | null> {
  const bearer = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
  const claims = bearer ? readClaims<Claims>(sources.masterKey, TOKEN_LABEL, bearer) : null;
  if (!claims || claims.repo !== repo) return null;
  const step = forTask(claims)
    ? await withWorkspaceTx(db, { userId: claims.u, workspaceId: claims.ws }, (tx) =>
        taskGitOf(tx, sources, claims),
      )
    : await withLeaseTx(db, leaseOf(claims), async (tx) => {
        const [item] = await tx
          .select({ workspaceId: workItems.workspaceId, payload: workItems.payload })
          .from(workItems)
          .where(eq(workItems.id, claims.wi));
        if (!item) throw new LeaseLostError();
        return stepGitOf(tx, sources, item, claims.repo);
      });
  if (!step) return null;
  // 数据加密: the server cannot open the credential; the executor pushes directly
  if (sealedHere(step.credential)) throw new ApiFailure(409, 'git_proxy.sealed');
  return {
    claims,
    step,
    reach: { url: step.cloneUrl, header: await headerFor(step.credential) },
  };
}

async function recordPushes(
  db: Db,
  p: ProxiedStep,
  rows: { u: RefUpdate; refused?: PushRefusal }[],
) {
  if (!rows.length) return;
  const c = p.claims;
  const write = async (tx: Tx, ctx: ActorCtx) => {
    for (const { u, refused } of rows)
      await insertRow(tx, ctx, gitPushes, {
        projectId: p.step.projectId,
        repoId: c.repo,
        nodeRunId: p.step.nodeRunId,
        taskId: p.step.taskId,
        runnerId: null,
        ref: u.ref,
        oldSha: u.old,
        newSha: u.new,
        outcome: refused ? 'refused' : 'pushed',
        reason: refused ? [refused.reason, ...(refused.paths ?? [])].join(' ') : null,
        via: 'proxy',
      });
    for (const { u, refused } of rows) if (!refused) await codeMoved(tx, ctx, c.repo, u.ref);
  };
  if (forTask(c)) await withWorkspaceTx(db, { userId: c.u, workspaceId: c.ws }, write);
  else await withLeaseTx(db, leaseOf(c), write);
}

const MESSAGE: Record<PushRefusal['reason'], string> = {
  tag: 'CloudCraft: tags are not pushed from here',
  not_task_branch: "CloudCraft: only this step's or task's own branch can be pushed",
  delete: 'CloudCraft: branches are not deleted from here',
  force: 'CloudCraft: the branch can only move forward (no force push)',
  ci_path: 'CloudCraft: CI files are changed by a person, not by the Bot or the AI',
};

/**
 * A push read whole, checked against the step's rules on a mirror of the repository. Refused: what
 * git is answered (the platform never sees it), recorded. Passed: null, to go on to the platform.
 */
export async function checkPush(
  db: Db,
  o: GitProxySettings,
  p: ProxiedStep,
  body: Buffer,
): Promise<{ answer: Buffer | null; updates: RefUpdate[] }> {
  let push;
  try {
    push = parseReceivePack(body);
  } catch {
    throw new ApiFailure(400, 'git_proxy.bad_push');
  }
  const dir = await mirror(o.cacheDir, p.reach, { tags: true });
  const refused = await withPushedObjects(dir, push.pack, (env) =>
    pushRefusals(dir, push.updates, p.step.policy, { known: ['--all'], env }),
  );
  if (!refused.length) return { answer: null, updates: push.updates };
  await recordPushes(
    db,
    p,
    refused.map((r) => ({ u: push.updates.find((u) => u.ref === r.ref)!, refused: r })),
  );
  const message = [...new Set(refused.map((r) => MESSAGE[r.reason]))].join('\n');
  return { answer: refusedAnswer(push, refused, message), updates: push.updates };
}

/** After the platform took a push: what it now shows at each pushed ref is what came through here. */
export async function recordPassed(db: Db, p: ProxiedStep, updates: RefUpdate[]) {
  const now = await lsRemote(p.reach);
  await recordPushes(
    db,
    p,
    updates
      .filter((u) => now.branches.get(u.ref.slice('refs/heads/'.length)) === u.new)
      .map((u) => ({ u })),
  );
}
