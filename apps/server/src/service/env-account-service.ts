// Environment accounts and the onboarding health check (docs/06 §2.4 env_accounts, §2.10, §10.3; 01
// §11 steps 3–4). Secrets are sealed like connector credentials (workspace_secret: Bot side, never
// personal) and responses carry no secret at all. Every sign-in the Bot tries is an env_login node of a
// health_check flow run by a Bot executor; when the node ends its results are written back to the
// accounts here, and a secret that only existed for a try before saving is destroyed.
import {
  parseCookieInput,
  SEALED,
  type CreateEnvAccountRequest,
  type CredentialEnvelope,
  type EnvAccountRow,
  type EnvLoginResult,
  type BotEnvAccount,
  type EnvLoginTarget,
  type HealthCheckResponse,
  type UpdateEnvAccountRequest,
  type DeleteConfigQuery,
  type DeleteResult,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  connectors,
  envAccounts,
  environments,
  flowInstances,
  projects,
  repoTargets,
  secretItems,
} from '../db/schema/index.ts';
import { insertRow, onTopOf, softDelete, updateRow } from '../db/write.ts';
import { PLAN_SCHEMA_VERSION, type Plan, type PlanNode } from '../orchestrator/advance.ts';
import { pgOrchestrator } from '../orchestrator/flow.ts';
import { accountAdded } from './account-added.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { activeUseOf, deleteEventOf, purgeSecret } from './oplog-service.ts';
import { secretColumns, type SecretColumns } from './secrets.ts';
import { need, projectRepoSpecs, repoRows, type SourceSettings } from './source-service.ts';

const MANAGE = 'core:projects:manage';
export const ENV_LOGIN = 'env_login';

type AccountRow = typeof envAccounts.$inferSelect;
export type EnvAccount = AccountRow;

function rowOf(a: AccountRow, hint: string): EnvAccountRow {
  return {
    id: a.id,
    environment_id: a.environmentId,
    role_name: a.roleName,
    account_name: a.accountName,
    credential_type: a.credentialType as EnvAccountRow['credential_type'],
    data_permission: a.dataPermission as EnvAccountRow['data_permission'],
    hint,
    login: {
      state: a.loginState as EnvAccountRow['login']['state'],
      at: a.loginAt?.toISOString() ?? null,
      error: a.loginError,
      identity: a.identity,
      expires_at: a.expiresAt?.toISOString() ?? null,
    },
  };
}

async function accountRows(tx: Tx, where: ReturnType<typeof and>) {
  const rows = await tx
    .select({ a: envAccounts, hint: secretItems.hint })
    .from(envAccounts)
    .innerJoin(secretItems, eq(secretItems.id, envAccounts.secretId))
    .where(and(isNull(envAccounts.deletedAt), where))
    .orderBy(asc(envAccounts.sortOrder), asc(envAccounts.createdAt));
  return rows.map((r) => rowOf(r.a, r.hint));
}

async function environmentOf(tx: Tx, projectId: string, envId: string) {
  const [e] = await tx
    .select()
    .from(environments)
    .where(
      and(
        eq(environments.id, envId),
        eq(environments.projectId, projectId),
        isNull(environments.deletedAt),
      ),
    );
  if (!e) throw new ApiFailure(404, 'environment.not_found');
  return e;
}

/** A password needs its account name; a cookie must hold at least one cookie. */
function checkInput(type: string, accountName: string | null | undefined, secret?: string) {
  if (type === 'password' && !accountName?.trim())
    throw new ApiFailure(400, 'env_account.name_required');
  if (type === 'cookie' && secret !== undefined && !parseCookieInput(secret).cookies.length)
    throw new ApiFailure(400, 'env_account.cookie_unreadable');
}

/**
 * Stored the workspace's way (sealed on the client while 数据加密 is on, else here); no hint, a
 * password's tail is not something to show.
 */
async function seal(
  tx: Tx,
  s: SourceSettings,
  req: { secret?: string; sealed_secret?: CredentialEnvelope },
) {
  const value = req.sealed_secret ? { [SEALED]: req.sealed_secret } : { secret: req.secret! };
  return { ...(await secretColumns(tx, s.masterKey, value)), hint: '' };
}

/** One of the secret in clear or sealed, never both. */
function given(req: { secret?: string; sealed_secret?: CredentialEnvelope }, required: boolean) {
  if (req.secret !== undefined && req.sealed_secret)
    throw new ApiFailure(400, 'env_account.secret_twice');
  if (required && req.secret === undefined && !req.sealed_secret)
    throw new ApiFailure(400, 'env_account.secret_required');
  return req.secret !== undefined || !!req.sealed_secret;
}

const expiryOf = (type: string, secret: string) => {
  const at = type === 'cookie' ? parseCookieInput(secret).expires_at : null;
  return at ? new Date(at) : null;
};

/** Starts a health_check flow that signs in with the given targets (one env_login node). */
async function startLogin(tx: Tx, ctx: ActorCtx, projectId: string, targets: EnvLoginTarget[]) {
  const plan: Plan = {
    plan_schema_version: PLAN_SCHEMA_VERSION,
    nodes: [loginNode(targets)],
  };
  return pgOrchestrator.startFlow(tx, ctx, { projectId, kind: 'health_check', plan });
}

const loginNode = (targets: EnvLoginTarget[]): PlanNode => ({
  key: ENV_LOGIN,
  kind: 'auto',
  node_kind: 'deterministic_verify',
  config: { action: ENV_LOGIN, targets },
});

async function targetsOf(tx: Tx, ids: string[]): Promise<EnvLoginTarget[]> {
  if (!ids.length) return [];
  const rows = await tx
    .select({ a: envAccounts, e: environments })
    .from(envAccounts)
    .innerJoin(environments, eq(environments.id, envAccounts.environmentId))
    .where(and(inArray(envAccounts.id, ids), isNull(envAccounts.deletedAt)))
    .orderBy(asc(environments.sortOrder), asc(envAccounts.sortOrder), asc(envAccounts.createdAt));
  return rows.map(({ a, e }) => ({
    account_id: a.id,
    environment_id: e.id,
    entry_url: e.entryUrl,
    credential_type: a.credentialType as EnvLoginTarget['credential_type'],
    ...(a.accountName ? { account_name: a.accountName } : {}),
    credential_ref: a.secretId,
  }));
}

export function listEnvAccounts(db: Db, userId: string, ws: string, projectId: string) {
  return inWorkspace(db, userId, ws, async (tx) => ({
    items: await accountRows(tx, eq(envAccounts.projectId, projectId)),
    next_cursor: null,
    has_more: false,
  }));
}

/** One account as the page shows it. */
export function getEnvAccount(db: Db, userId: string, ws: string, id: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    const [a] = await accountRows(tx, eq(envAccounts.id, id));
    if (!a) throw new ApiFailure(404, 'env_account.not_found');
    return a;
  });
}

type AccountInput = Partial<CreateEnvAccountRequest> | UpdateEnvAccountRequest;

/** What was typed fits the account; gives what is to be sealed, null when no new secret came. */
export function accountSecret(req: AccountInput, old?: EnvAccount) {
  const type = req.credential_type ?? old?.credentialType;
  if (!type) throw new ApiFailure(400, 'env_account.method_required');
  const fresh = given(req, type !== old?.credentialType);
  checkInput(type, req.account_name ?? old?.accountName, req.secret);
  if (!fresh) return null;
  return req.sealed_secret ? { [SEALED]: req.sealed_secret } : { secret: req.secret! };
}

/** Saves the account and lets the Bot try it right away (「保存并识别账号」). */
export async function createEnvAccount(
  tx: Tx,
  ctx: ActorCtx,
  projectId: string,
  envId: string,
  req: Omit<CreateEnvAccountRequest, 'sealed_secret'>,
  sealed: SecretColumns,
) {
  await environmentOf(tx, projectId, envId);
  const secret = await insertRow(tx, ctx, secretItems, {
    credentialClass: 'workspace_secret',
    ...sealed,
    hint: '',
  });
  const [{ n }] = (await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(envAccounts)
    .where(eq(envAccounts.environmentId, envId))) as [{ n: number }];
  const a = await insertRow(tx, ctx, envAccounts, {
    projectId,
    environmentId: envId,
    roleName: req.role_name.trim(),
    accountName: req.credential_type === 'password' ? req.account_name!.trim() : null,
    credentialType: req.credential_type,
    secretId: secret.id,
    dataPermission: req.data_permission,
    expiresAt: req.secret === undefined ? null : expiryOf(req.credential_type, req.secret),
    sortOrder: n,
  } as never);
  const flowId = await startLogin(tx, ctx, projectId, await targetsOf(tx, [a.id]));
  await accountAdded(tx, ctx, envId);
  return { id: a.id, flow_id: flowId };
}

/**
 * Changes an account; a new secret (`sealed`) replaces the old ciphertext in place (the old one is gone,
 * 06 §2.11) and the Bot tries the account again.
 */
export async function updateEnvAccount(
  tx: Tx,
  ctx: ActorCtx,
  old: EnvAccount,
  req: Omit<UpdateEnvAccountRequest, 'sealed_secret'>,
  sealed: SecretColumns | null,
) {
  const said = await onTopOf(
    tx,
    ctx,
    { type: 'env_accounts', id: old.id, rev: old.rev },
    req.was,
    {
      role_name: old.roleName,
      account_name: old.accountName,
      data_permission: old.dataPermission,
    },
    {
      role_name: req.role_name?.trim() || undefined,
      account_name: req.account_name?.trim(),
      data_permission: req.data_permission,
    },
  );
  const type = req.credential_type ?? old.credentialType;
  const name = type === 'password' ? (said.account_name ?? old.accountName) : null;
  if (sealed) {
    const [sec] = await tx.select().from(secretItems).where(eq(secretItems.id, old.secretId));
    await updateRow(tx, ctx, secretItems, old.secretId, {
      ...sealed,
      hint: '',
      keyEpoch: (sec?.keyEpoch ?? 0) + 1,
    } as never);
  }
  const a = await updateRow(tx, ctx, envAccounts, old.id, {
    ...(said.role_name ? { roleName: said.role_name } : {}),
    ...(said.data_permission ? { dataPermission: said.data_permission } : {}),
    credentialType: type,
    accountName: name,
    ...(sealed
      ? {
          expiresAt: req.secret === undefined ? null : expiryOf(type, req.secret),
          loginState: 'unchecked',
          loginAt: null,
          loginError: null,
          identity: null,
        }
      : {}),
  } as never);
  const retry = !!sealed || (req.account_name !== undefined && type === 'password');
  const flowId = retry
    ? await startLogin(tx, ctx, old.projectId, await targetsOf(tx, [old.id]))
    : null;
  await accountAdded(tx, ctx, a.environmentId);
  return { flow_id: flowId };
}

/** The project's live accounts, each with the environment it signs in to. */
export const accountsOf = (tx: Tx, projectId: string) =>
  tx
    .select({ a: envAccounts, environment: environments.name })
    .from(envAccounts)
    .innerJoin(environments, eq(environments.id, envAccounts.environmentId))
    .where(and(eq(envAccounts.projectId, projectId), isNull(envAccounts.deletedAt)))
    .orderBy(asc(environments.sortOrder), asc(envAccounts.sortOrder), asc(envAccounts.createdAt));

/** No release on its environment is under way. */
export async function accountUnused(tx: Tx, a: EnvAccount) {
  const releases = await activeUseOf(tx, 'env_accounts', a);
  if (releases) throw new ApiFailure(409, 'oplog.entity_in_use', { releases });
}

/**
 * Soft delete (06 §2.11): the account can come back; its secret stays sealed until purged. Refused
 * with oplog.entity_in_use while a release on its environment is under way; with purge_secret (the
 * password leaked) the secret is destroyed now and a restore brings back an account to re-enter.
 */
export async function deleteEnvAccount(
  tx: Tx,
  ctx: ActorCtx,
  a: EnvAccount,
  q: DeleteConfigQuery = {},
): Promise<DeleteResult> {
  if (q.purge_secret) await purgeSecret(tx, ctx, a.secretId);
  await softDelete(tx, ctx, envAccounts, a.id, { reason: q.reason?.trim() || null });
  return { ok: true as const, event_id: await deleteEventOf(tx, a.id) };
}

/** The Bot tries the project's accounts again (all of them, or the given ones). */
export async function checkEnvAccounts(tx: Tx, ctx: ActorCtx, projectId: string, ids?: string[]) {
  const all = await tx
    .select({ id: envAccounts.id })
    .from(envAccounts)
    .where(and(eq(envAccounts.projectId, projectId), isNull(envAccounts.deletedAt)));
  const pick = all.map((x) => x.id).filter((x) => !ids || ids.includes(x));
  if (!pick.length) throw new ApiFailure(409, 'env_account.none');
  return { flow_id: await startLogin(tx, ctx, projectId, await targetsOf(tx, pick)) };
}

/**
 * 「保存前试登录」: the Bot tries an account that is not saved. Its secret is sealed only for this try
 * and destroyed when the try ends (loginFinished); the result is read from the flow.
 */
export function tryEnvAccount(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  projectId: string,
  envId: string,
  req: CreateEnvAccountRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, MANAGE);
    const e = await environmentOf(tx, projectId, envId);
    given(req, true);
    checkInput(req.credential_type, req.account_name, req.secret);
    const secret = await insertRow(tx, ctx, secretItems, {
      credentialClass: 'workspace_secret',
      ...(await seal(tx, s, req)),
    });
    const flowId = await startLogin(tx, ctx, projectId, [
      {
        environment_id: e.id,
        entry_url: e.entryUrl,
        credential_type: req.credential_type,
        ...(req.credential_type === 'password' ? { account_name: req.account_name!.trim() } : {}),
        credential_ref: secret.id,
      },
    ]);
    return { flow_id: flowId };
  });
}

/**
 * Who the Bot may sign in as on an environment (06 §5.2 browser_login), in the accounts' order. On
 * production only accounts that may only look: the page runs the Bot's build there, which could get
 * past the look-only guard of the buttons.
 */
export function botAccounts(envTier: string, rows: AccountRow[]): BotEnvAccount[] {
  return rows
    .filter((a) => !a.deletedAt && (envTier !== 'production' || a.dataPermission === 'read_only'))
    .map((a) => {
      const name = a.accountName ?? a.identity;
      return {
        role: a.roleName,
        ...(name ? { account_name: name } : {}),
        credential_type: a.credentialType as BotEnvAccount['credential_type'],
        credential_ref: a.secretId,
        read_only: a.dataPermission === 'read_only',
      };
    });
}

/**
 * The environment account secrets this plan may hand to its executor: an env_login node's targets, and
 * the accounts a fix or replay step may sign in as (06 §5.2 browser_login).
 */
export function envAccountRefs(plan: Plan): string[] {
  return plan.nodes.flatMap((n) => [
    ...(n.config?.action === ENV_LOGIN
      ? ((n.config?.targets ?? []) as EnvLoginTarget[]).map((t) => t.credential_ref)
      : []),
    ...((n.config?.env_accounts ?? []) as BotEnvAccount[]).map((a) => a.credential_ref),
  ]);
}

/**
 * An env_login node ended (inside the executor's write-back transaction): results go onto the
 * accounts; a cookie account takes the identity the Bot found as its name; secrets made only for a
 * try before saving are destroyed whatever the outcome.
 */
export async function loginFinished(
  tx: Tx,
  ctx: ActorCtx,
  flowId: string,
  nodeKey: string,
  output: Record<string, unknown>,
) {
  if (nodeKey !== ENV_LOGIN) return;
  const [flow] = await tx.select().from(flowInstances).where(eq(flowInstances.id, flowId));
  if (!flow || flow.kind !== 'health_check') return;
  const node = (flow.plan as Plan).nodes.find((n) => n.key === ENV_LOGIN);
  const targets = (node?.config?.targets ?? []) as EnvLoginTarget[];
  const results = ((output.results ?? []) as EnvLoginResult[]).filter((r) =>
    targets.some((t) => t.credential_ref === r.credential_ref),
  );
  for (const r of results) {
    const t = targets.find((x) => x.credential_ref === r.credential_ref)!;
    if (!t.account_id) continue;
    const [a] = await tx.select().from(envAccounts).where(eq(envAccounts.id, t.account_id));
    // the secret changed after this try started: the result is not about the current one
    if (!a || a.deletedAt || a.secretId !== t.credential_ref) continue;
    await updateRow(tx, ctx, envAccounts, a.id, {
      loginState: r.state,
      loginAt: sql`now()`,
      loginError: r.error ?? null,
      identity: r.identity ?? null,
      ...(r.expires_at ? { expiresAt: new Date(r.expires_at) } : {}),
      ...(a.credentialType === 'cookie' && r.identity ? { accountName: r.identity } : {}),
    } as never);
  }
  for (const t of targets.filter((x) => !x.account_id))
    await updateRow(tx, ctx, secretItems, t.credential_ref, {
      ciphertext: null,
      wrappedDek: null,
      rotationState: 'revoked_purged',
    } as never);
}

/** What is known about a workspace's set-up without running anything. */
export async function setupFacts(tx: Tx): Promise<HealthCheckResponse['facts']> {
  const conns = await tx
    .select({ name: connectors.name, status: connectors.status })
    .from(connectors)
    .where(and(eq(connectors.scope, 'workspace'), isNull(connectors.deletedAt)))
    .orderBy(asc(connectors.createdAt), asc(connectors.name));
  const repoList = await repoRows(tx);
  const rw = repoList.filter((r) => r.access_mode === 'read_write');
  const envs = await tx
    .select({
      id: environments.id,
      name: environments.name,
      tier: environments.envTier,
      accounts: sql<number>`(select count(*)::int from env_accounts a where a.environment_id = "environments"."id" and a.deleted_at is null)`,
    })
    .from(environments)
    .where(isNull(environments.deletedAt))
    .orderBy(asc(environments.sortOrder), asc(environments.createdAt));
  return {
    connectors: conns.map((c) => ({ name: c.name, enabled: c.status === 'enabled' })),
    repos: {
      read_write: rw.length,
      read_only: repoList.length - rw.length,
      not_probed: rw
        .filter((r) => r.probe.state !== 'done' || !r.settings?.build_command)
        .map((r) => r.path),
    },
    environments: envs,
  };
}

/**
 * 「AI 体检」(01 §11 step 4): what is known without running anything, and per project one flow that
 * signs in with every account (if it has any) and then trial-builds its repos (if they are probed).
 */
export async function healthCheck(tx: Tx, ctx: ActorCtx): Promise<HealthCheckResponse> {
  const startedAt = new Date().toISOString();
  const facts = await setupFacts(tx);
  const projectIds = (
    await tx.select({ id: projects.id }).from(projects).where(isNull(projects.deletedAt))
  ).map((x) => x.id);
  const flows: HealthCheckResponse['flows'] = [];
  for (const projectId of projectIds) {
    const accounts = await tx
      .select({ id: envAccounts.id })
      .from(envAccounts)
      .where(and(eq(envAccounts.projectId, projectId), isNull(envAccounts.deletedAt)));
    const [hasTarget] = await tx
      .select({ id: repoTargets.id })
      .from(repoTargets)
      .where(and(eq(repoTargets.projectId, projectId), isNull(repoTargets.deletedAt)))
      .limit(1);
    const nodes: PlanNode[] = [];
    if (accounts.length)
      nodes.push(
        loginNode(
          await targetsOf(
            tx,
            accounts.map((a) => a.id),
          ),
        ),
      );
    let repoSpecs: Plan['repos'] = [];
    if (hasTarget)
      try {
        repoSpecs = await projectRepoSpecs(tx, projectId);
        nodes.push({
          key: 'trial_build',
          kind: 'auto',
          node_kind: 'deterministic_verify',
          config: { action: 'trial_build' },
        });
      } catch {
        // not probed yet: reported under facts.repos.not_probed, nothing to build
      }
    if (!nodes.length) continue;
    const plan: Plan = { plan_schema_version: PLAN_SCHEMA_VERSION, nodes, repos: repoSpecs };
    flows.push({
      project_id: projectId,
      flow_id: await pgOrchestrator.startFlow(tx, ctx, {
        projectId,
        kind: 'health_check',
        plan,
      }),
    });
  }
  return { started_at: startedAt, facts, flows };
}
