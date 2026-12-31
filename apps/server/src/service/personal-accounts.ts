// A person's own accounts on shared connectors (docs/06 §2.3 Plane B, §2.10 personal_exec; 01
// PC-第一次发布-配账号, 设置 → 我的账号): merging an MR with your own GitLab token, releasing with your
// own Apollo account. Stored as a scope='user' connector under the shared one, readable by nobody
// else, never inherited; only sealed to the release executor's key (release-step-service.ts). With
// 数据加密 on, the client seals it to the executors that use it (the plugin's, else release executors)
// and the platform keeps only those copies.
import type {
  ConnectorPlugin,
  CredentialEnvelope,
  PersonalAccountCheck,
  PersonalAccountRow,
  SavePersonalAccountRequest,
  Sealed,
  SealedToRunners,
  VerifyResult,
} from '@cloudcraft/core-protocol';
import {
  isCodeSource,
  isKernelConnector,
  isReleaseProvider,
  KERNEL_GIT,
  SEALED,
  SEALED_HINT,
  SEALED_RUNNERS,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull, isNotNull, ne } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { connectors, credentialEnvelopes, runnerKeys, secretItems } from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { purgeSecret } from './oplog-service.ts';
import { connectorOf } from './plugins.ts';
import { moduleRows } from './module-keys.ts';
import { sealedGit } from './sealed-git.ts';
import { credentialOf, liveWorkspaceKey, secretColumns, type SecretColumns } from './secrets.ts';
import type { SourceSettings } from './source-service.ts';
import { connectorsIn, typeOwners } from './workspace-connectors.ts';

/** The person's account under a shared connector, or null. */
export async function personalAccountOf(tx: Tx, parentConnectorId: string, userId: string) {
  const [row] = await tx
    .select({ c: connectors, secret: secretItems })
    .from(connectors)
    .innerJoin(secretItems, eq(secretItems.id, connectors.secretId))
    .where(
      and(
        eq(connectors.parentConnectorId, parentConnectorId),
        eq(connectors.ownerUserId, userId),
        eq(connectors.scope, 'user'),
        isNull(connectors.deletedAt),
      ),
    );
  return row && row.secret.rotationState !== 'revoked_purged' ? row : null;
}

/**
 * Of these shared connectors, those the person still has to add their own account to. The core's own
 * Git and command release run with nobody's own account (06 §12.5): they never miss one.
 */
export async function accountsMissing(
  tx: Tx,
  userId: string,
  connectorIds: (string | null)[],
): Promise<string[]> {
  const ids = [...new Set(connectorIds.filter((x): x is string => !!x))];
  if (!ids.length) return [];
  const own = new Set(
    (
      await tx
        .select({ id: connectors.id, pluginId: connectors.pluginId })
        .from(connectors)
        .where(inArray(connectors.id, ids))
    )
      .filter((c) => isKernelConnector(c.pluginId))
      .map((c) => c.id),
  );
  const missing: string[] = [];
  for (const id of ids)
    if (!own.has(id) && !(await personalAccountOf(tx, id, userId))) missing.push(id);
  return missing;
}

/**
 * The executor that runs the plugin of a connector type (M3t): the one a personal account is sealed
 * to while 数据加密 is on, since the plugin is called there. Null for the core's own Git and plugins
 * run elsewhere: the account then goes to the release executors, which merge with it themselves.
 */
export async function pluginRunnerOf(tx: Tx, typeId: string): Promise<string | null> {
  const owner = (await typeOwners(tx)).get(typeId);
  const m = (await moduleRows(tx)).find((x) => x.moduleId === owner);
  return m?.runBy === 'executor' ? m.runnerId : null;
}

/** The account's copy sealed to a key of `runnerId` (or of the plugin's executor). */
async function sealedFor(tx: Tx, secretId: string, runnerIds: string[]) {
  const rows = await tx
    .select({ envelope: credentialEnvelopes.envelope, runnerId: runnerKeys.runnerId })
    .from(credentialEnvelopes)
    .innerJoin(
      runnerKeys,
      and(eq(runnerKeys.id, credentialEnvelopes.runnerKeyId), eq(runnerKeys.status, 'active')),
    )
    .where(eq(credentialEnvelopes.secretId, secretId));
  const hit = runnerIds.map((id) => rows.find((r) => r.runnerId === id)).find(Boolean);
  return hit ? ({ [SEALED]: hit.envelope as CredentialEnvelope } satisfies Sealed) : null;
}

/**
 * The person's account for a call: in clear, or (数据加密) its copy sealed to the release executor
 * `runnerId` that takes the step, else to the executor the plugin runs on; null when it has none.
 */
export async function openPersonal(
  tx: Tx,
  s: SourceSettings,
  parentConnectorId: string,
  userId: string,
  runnerId?: string,
) {
  const row = await personalAccountOf(tx, parentConnectorId, userId);
  if (!row) return null;
  const credential =
    row.secret.protection === 'runner'
      ? await sealedFor(
          tx,
          row.secret.id,
          [runnerId, await pluginRunnerOf(tx, row.c.pluginId)].filter((x): x is string => !!x),
        )
      : credentialOf(s.masterKey, row.secret);
  if (!credential) return null;
  return { secretId: row.secret.id, keyEpoch: row.secret.keyEpoch, credential };
}

/** Shared connectors whose plugin takes personal accounts, with the caller's account if set up. */
export function listPersonalAccounts(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
): Promise<PersonalAccountRow[]> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const shared = await tx
      .select()
      .from(connectors)
      .where(and(eq(connectors.scope, 'workspace'), isNull(connectors.deletedAt)))
      .orderBy(asc(connectors.createdAt));
    const mine = await tx
      .select({ c: connectors, hint: secretItems.hint })
      .from(connectors)
      .innerJoin(secretItems, eq(secretItems.id, connectors.secretId))
      .where(
        and(
          eq(connectors.ownerUserId, userId),
          isNotNull(connectors.parentConnectorId),
          ne(secretItems.rotationState, 'revoked_purged'),
          isNull(connectors.deletedAt),
        ),
      );
    const reg = await connectorsIn(tx, s);
    return shared.flatMap((c) => {
      const plugin = reg.get(c.pluginId);
      if (!plugin?.manifest.personalAuthSchema) return [];
      const m = mine.find((x) => x.c.parentConnectorId === c.id);
      return [
        {
          connector_id: c.id,
          connector_name: c.name,
          plugin_id: c.pluginId,
          category: c.category,
          personal_auth_schema: plugin.manifest.personalAuthSchema,
          account: m
            ? {
                identity: (m.c.config as { identity?: string }).identity ?? null,
                hint: m.hint ? `•••• ${m.hint}` : '••••',
                updated_at: m.c.updatedAt.toISOString(),
              }
            : null,
        },
      ];
    });
  });
}

async function sharedConnector(tx: Tx, id: string) {
  const [c] = await tx
    .select()
    .from(connectors)
    .where(
      and(eq(connectors.id, id), eq(connectors.scope, 'workspace'), isNull(connectors.deletedAt)),
    );
  if (!c) throw new ApiFailure(404, 'connector.not_found');
  return c;
}

/** A personal account sealed on the client to release executors' keys (数据加密). */
function sealedToRunners(v: Record<string, unknown>): SealedToRunners | null {
  const list = v[SEALED_RUNNERS];
  return Array.isArray(list) ? (list as SealedToRunners) : null;
}

/**
 * Where an account sealed to executors is checked: the executor the plugin runs on, else (the core's
 * own Git) each release executor it was sealed to, with the copy sealed to that one.
 */
async function checkTargets(
  tx: Tx,
  pluginId: string,
  copies: { key_id: string; envelope: CredentialEnvelope }[],
) {
  const runner = await pluginRunnerOf(tx, pluginId);
  const keys = await tx
    .select({ id: runnerKeys.id, runnerId: runnerKeys.runnerId })
    .from(runnerKeys)
    .where(
      and(
        inArray(runnerKeys.id, copies.length ? copies.map((c) => c.key_id) : [NONE]),
        ne(runnerKeys.keyRole, 'attest'),
        eq(runnerKeys.status, 'active'),
      ),
    );
  const out = copies.flatMap((c) => {
    const k = keys.find((x) => x.id === c.key_id);
    return k && (!runner || k.runnerId === runner)
      ? [{ runnerId: k.runnerId, credential: { [SEALED]: c.envelope } satisfies Sealed }]
      : [];
  });
  if (!out.length) throw new ApiFailure(409, 'encryption.account_runner');
  return { onPluginRunner: !!runner, targets: out };
}

const NONE = '00000000-0000-0000-0000-000000000000';

/**
 * Signs in with an account sealed to executors: through the plugin (the call goes to its executor,
 * which opens the copy), or for the core's own Git on a release executor holding a copy.
 */
async function verifySealed(
  plugin: ConnectorPlugin,
  config: Record<string, unknown>,
  t: Awaited<ReturnType<typeof checkTargets>>,
) {
  if (t.onPluginRunner) return verifyWith(plugin, config, t.targets[0]!.credential);
  if (plugin.manifest.id !== KERNEL_GIT || !isCodeSource(plugin))
    throw new ApiFailure(409, 'encryption.account_runner');
  let last: unknown = new ApiFailure(409, 'encryption.no_runner');
  for (const x of t.targets) {
    try {
      return await sealedGit(plugin, [x.runnerId]).verify(config, x.credential);
    } catch (e) {
      // not connected: the next one
      if (!(e instanceof ApiFailure && e.code === 'encryption.no_runner')) throw e;
      last = e;
    }
  }
  throw last;
}

/** Columns of an account kept only as copies sealed to executors; each key checked. */
async function runnerColumns(tx: Tx, list: SealedToRunners, v: Record<string, unknown>) {
  const roles = new Map<string, string>();
  for (const e of list) {
    const [k] = await tx
      .select()
      .from(runnerKeys)
      .where(
        and(
          eq(runnerKeys.id, e.key_id),
          ne(runnerKeys.keyRole, 'attest'),
          eq(runnerKeys.status, 'active'),
        ),
      );
    if (!k || k.keyFingerprint !== e.envelope.key_fingerprint)
      throw new ApiFailure(409, 'encryption.runner_key_changed');
    roles.set(k.id, k.keyRole);
  }
  return {
    roles,
    cols: {
      protection: 'runner' as const,
      recoveryKeyId: null,
      ciphertext: null,
      wrappedDek: null,
      hint: String(v[SEALED_HINT] ?? '').slice(-4),
    },
  };
}

const verifyWith = (
  plugin: ConnectorPlugin,
  config: Record<string, unknown>,
  credential: Record<string, unknown>,
) =>
  isReleaseProvider(plugin)
    ? plugin.verifyPersonal(config, credential)
    : plugin.verify(config, credential);

/** 试连接: signs in to the system with the stored account, now. Only its owner can. */
export async function checkPersonalAccount(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  connectorId: string,
): Promise<PersonalAccountCheck> {
  const { parent, account, sealed, plugin } = await inWorkspace(db, userId, ws, async (tx) => {
    const parent = await sharedConnector(tx, connectorId);
    const row = await personalAccountOf(tx, connectorId, userId);
    const sealed =
      row?.secret.protection === 'runner'
        ? await checkTargets(
            tx,
            parent.pluginId,
            (
              await tx
                .select({
                  key_id: credentialEnvelopes.runnerKeyId,
                  envelope: credentialEnvelopes.envelope,
                })
                .from(credentialEnvelopes)
                .where(eq(credentialEnvelopes.secretId, row.secret.id))
            ).map((e) => ({ key_id: e.key_id, envelope: e.envelope as CredentialEnvelope })),
          )
        : null;
    return {
      parent,
      account: sealed ? null : await openPersonal(tx, s, connectorId, userId),
      sealed,
      plugin: connectorOf(await connectorsIn(tx, s), parent.pluginId),
    };
  });
  if (!account && !sealed) throw new ApiFailure(404, 'account.not_set');
  const config = parent.config as Record<string, unknown>;
  // network outside any transaction
  const r = sealed
    ? await verifySealed(plugin, config, sealed)
    : await verifyWith(plugin, config, account!.credential);
  return r.ok
    ? { ok: true, identity: r.identity ?? null, error: null }
    : { ok: false, identity: null, error: r.error_raw ?? null };
}

/** 移除: the stored account is gone for good, its password with it. */
export async function removePersonalAccount(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  connectorId: string,
): Promise<void> {
  const old = await personalAccountOf(tx, connectorId, userId);
  if (!old) throw new ApiFailure(404, 'account.not_set');
  await purgeSecret(tx, ctx, old.secret.id);
  await updateRow(tx, ctx, connectors, old.c.id, { deletedAt: new Date() } as never, {
    action: 'soft_delete',
    revertMode: 'non_revertible',
  });
}

/** 试过登录的账号，封好了等着存；`cols` 空的是只封给执行器的（数据加密） */
export interface TriedAccount {
  verify: VerifyResult;
  cols: SecretColumns | null;
}

/** Verifies the account against the system first (01: 「登录成功 · 能发布」); storing it is `savePersonalAccount`. */
export async function tryPersonalAccount(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  { id, credential }: SavePersonalAccountRequest & { id: string },
): Promise<TriedAccount> {
  const toRunners = sealedToRunners(credential);
  const { parent, plugin, targets } = await inWorkspace(db, userId, ws, async (tx) => {
    const parent = await sharedConnector(tx, id);
    const plugin = connectorOf(await connectorsIn(tx, s), parent.pluginId);
    if (!plugin.manifest.personalAuthSchema)
      throw new ApiFailure(400, 'account.not_supported', { plugin_id: plugin.manifest.id });
    if (toRunners && !(await liveWorkspaceKey(tx))) throw new ApiFailure(409, 'encryption.off');
    // 数据加密: checked on an executor it is sealed to, with the copy sealed to that one
    const targets = toRunners && (await checkTargets(tx, parent.pluginId, toRunners));
    return { parent, plugin, targets };
  });
  const config = parent.config as Record<string, unknown>;
  // network outside any transaction
  const verify = targets
    ? await verifySealed(plugin, config, targets)
    : await verifyWith(plugin, config, credential);
  if (!verify.ok)
    throw new ApiFailure(400, 'account.verify_failed', { error_raw: verify.error_raw });
  const cols = toRunners
    ? null
    : await inWorkspace(db, userId, ws, (tx) =>
        secretColumns(tx, s.masterKey, credential, { personal: true }),
      );
  return { verify, cols };
}

export async function savePersonalAccount(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  parent: typeof connectors.$inferSelect,
  { credential }: SavePersonalAccountRequest,
  { verify, cols }: TriedAccount,
): Promise<void> {
  const toRunners = cols ? null : sealedToRunners(credential);
  const sealed = toRunners ? await runnerColumns(tx, toRunners, credential) : null;
  const secretCols = cols ?? sealed!.cols;
  const old = await personalAccountOf(tx, parent.id, userId);
  let secretId: string;
  if (old) {
    await updateRow(tx, ctx, secretItems, old.secret.id, {
      ...secretCols,
      keyEpoch: old.secret.keyEpoch + 1,
    } as never);
    await tx.delete(credentialEnvelopes).where(eq(credentialEnvelopes.secretId, old.secret.id));
    await updateRow(tx, ctx, connectors, old.c.id, {
      config: { identity: verify.identity },
    } as never);
    secretId = old.secret.id;
  } else {
    const secret = await insertRow(tx, ctx, secretItems, {
      credentialClass: 'personal_exec',
      ownerUserId: userId,
      ...secretCols,
    });
    secretId = secret.id;
    await insertRow(tx, ctx, connectors, {
      name: parent.name,
      pluginId: parent.pluginId,
      category: parent.category,
      // only who the account is; the base URL stays on the shared connector
      config: { identity: verify.identity },
      credentialClass: 'personal_exec',
      scope: 'user',
      ownerUserId: userId,
      parentConnectorId: parent.id,
      secretId: secret.id,
    });
  }
  for (const e of toRunners ?? [])
    await insertRow(tx, ctx, credentialEnvelopes, {
      secretId,
      runnerKeyId: e.key_id,
      secretClassSnap: 'personal_exec',
      targetKeyRole: sealed!.roles.get(e.key_id)!,
      envelope: e.envelope,
    });
}
