// 数据加密 (docs/06 §2.10 end-to-end tier, docs/02「零知识恢复与端到端加密」, M3r; designs PC-企业管理
// 后台-数据加密, PC-数据加密-打开 / 找回 / 核对执行器). The workspace key is made, held and used on the
// holders' own computers: the platform stores its public half, one sealed copy per holder
// (workspace_recovery_escrows) and one per executor a holder checked (runner_keys.workspace_key_*), and
// never anything it could open them with. Only the workspace owner turns it on and off and picks the
// holders; any holder checks executors, confirms another holder and replaces the key. Every secret
// written while it is on comes sealed from the client (secrets.ts secretColumns).
import {
  ADMIN_PERMISSION,
  connectorTypesOf,
  grants,
  type ConfirmHolderRequest,
  type CredentialEnvelope,
  type DisableEncryptionRequest,
  type EnableEncryptionRequest,
  type EncryptionHolder,
  type EncryptionRunner,
  type EncryptionStatus,
  type GrantRunnerRequest,
  type HolderKeyRequest,
  type MyHolderKey,
  type ReleaseRunnerKeyList,
  type RotateWorkspaceKeyRequest,
  type RunnerSealedKeys,
  type SealedSecretList,
  type WorkspaceKey,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, isNotNull, isNull, ne, notInArray, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db, Tx } from '../db/client.ts';
import { events } from '../db/events.ts';
import { withRunnerTx, type ActorCtx } from '../db/client.ts';
import {
  aiSettings,
  connectors,
  credentialEnvelopes,
  pluginMarkets,
  recoveryKeys,
  roleBindings,
  roles,
  runnerKeys,
  runners,
  secretItems,
  users,
  workspaceMembers,
  workspaceRecoveryEscrows,
  workspaces,
} from '../db/schema/index.ts';
import { insertRow, recordEvent, updateRow } from '../db/write.ts';
import { asAdmin } from './admin-service.ts';
import { installedRows } from './custom-plugins.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { manifestOf, moduleRows } from './module-keys.ts';
import { notify } from './notify-service.ts';
import { pluginRunnerOf } from './personal-accounts.ts';
import { settingFields } from './plugin-settings-service.ts';
import { RUNNER_REVOKED } from './runner-admin-service.ts';
import {
  keyHashOf,
  liveWorkspaceKey,
  openSecret,
  platformColumns,
  sealToRunner,
} from './secrets.ts';

const ENTITY = 'recovery_keys';
const iso = (d: Date | string) => new Date(d).toISOString();

// ---------- reading ----------

async function isOwner(tx: Tx, userId: string) {
  const [r] = await tx
    .select({ id: roleBindings.id })
    .from(roleBindings)
    .innerJoin(roles, and(eq(roles.id, roleBindings.roleId), eq(roles.isOwner, true)))
    .where(
      and(
        eq(roleBindings.userId, userId),
        eq(roleBindings.scopeType, 'workspace'),
        eq(roleBindings.effect, 'allow'),
        isNull(roleBindings.deletedAt),
      ),
    );
  return !!r;
}

async function needOwner(tx: Tx, userId: string) {
  if (!(await isOwner(tx, userId))) throw new ApiFailure(403, 'encryption.owner_only');
}

async function needKey(tx: Tx) {
  const key = await liveWorkspaceKey(tx);
  if (!key) throw new ApiFailure(409, 'encryption.off');
  return key;
}

/** Each person's live own key (user_recovery), by person. */
async function userKeys(tx: Tx, userIds: string[]) {
  if (!userIds.length) return new Map<string, typeof recoveryKeys.$inferSelect>();
  const rows = await tx
    .select()
    .from(recoveryKeys)
    .where(
      and(
        eq(recoveryKeys.scope, 'user_recovery'),
        inArray(recoveryKeys.ownerUserId, userIds),
        isNull(recoveryKeys.retiredAt),
        isNull(recoveryKeys.deletedAt),
      ),
    );
  return new Map(rows.map((r) => [r.ownerUserId!, r]));
}

const inviters = alias(users, 'inviters');

async function escrowsOf(tx: Tx, keyId: string) {
  return tx
    .select({
      e: workspaceRecoveryEscrows,
      name: users.displayName,
      email: users.email,
      inviter: inviters.displayName,
    })
    .from(workspaceRecoveryEscrows)
    .innerJoin(users, eq(users.id, workspaceRecoveryEscrows.holderUserId))
    .leftJoin(inviters, eq(inviters.id, workspaceRecoveryEscrows.invitedBy))
    .where(
      and(
        eq(workspaceRecoveryEscrows.recoveryKeyId, keyId),
        isNull(workspaceRecoveryEscrows.deletedAt),
      ),
    )
    .orderBy(workspaceRecoveryEscrows.createdAt);
}

async function holdersOf(tx: Tx, keyId: string): Promise<EncryptionHolder[]> {
  const rows = await escrowsOf(tx, keyId);
  const keys = await userKeys(
    tx,
    rows.map((r) => r.e.holderUserId),
  );
  return rows.map(({ e, name, email, inviter }) => {
    const own = keys.get(e.holderUserId) ?? null;
    return {
      user_id: e.holderUserId,
      name,
      email,
      state: e.encryptedPrivateKey
        ? e.lostAt
          ? 'lost'
          : 'ready'
        : own
          ? 'awaiting_confirm'
          : 'invited',
      public_key: own?.publicKey ?? null,
      since: iso(e.createdAt),
      lost_at: e.encryptedPrivateKey && e.lostAt ? iso(e.lostAt) : null,
      invited_by: inviter ?? '',
    };
  });
}

/** The caller's own copy of the live key, when they have one. */
async function myEscrow(tx: Tx, keyId: string, userId: string) {
  const [e] = await tx
    .select()
    .from(workspaceRecoveryEscrows)
    .where(
      and(
        eq(workspaceRecoveryEscrows.recoveryKeyId, keyId),
        eq(workspaceRecoveryEscrows.holderUserId, userId),
        isNull(workspaceRecoveryEscrows.deletedAt),
      ),
    );
  return e ?? null;
}

async function needHolder(tx: Tx, keyId: string, userId: string) {
  const e = await myEscrow(tx, keyId, userId);
  if (!e?.encryptedPrivateKey) throw new ApiFailure(403, 'encryption.not_holder');
  return e;
}

/** The workspace's executors with the key the workspace key is sealed to (not the signing key). */
async function runnerRows(tx: Tx) {
  return tx
    .select({
      id: runners.id,
      name: runners.name,
      roles: runners.runnerRoles,
      online: sql<boolean>`coalesce(${runners.status} = 'online'
        and ${runners.lastHeartbeatAt} > now() - interval '1 minute', false)`,
      seen: runners.lastHeartbeatAt,
      created: runners.createdAt,
      key: runnerKeys,
    })
    .from(runners)
    .leftJoin(
      runnerKeys,
      and(
        eq(runnerKeys.runnerId, runners.id),
        eq(runnerKeys.status, 'active'),
        ne(runnerKeys.keyRole, 'attest'),
      ),
    )
    .where(and(isNull(runners.deletedAt), notInArray(runners.status, ['revoked', 'pending'])))
    .orderBy(runners.createdAt);
}

function runnerOf(
  r: Awaited<ReturnType<typeof runnerRows>>[number],
  keyId: string | null,
): EncryptionRunner {
  const granted = !!r.key && !!keyId && r.key.workspaceKeyId === keyId;
  return {
    runner_id: r.id,
    name: r.name,
    roles: r.roles,
    online: r.online,
    last_seen_at: r.seen ? iso(r.seen) : null,
    registered_at: iso(r.created),
    key_id: r.key?.id ?? null,
    public_key: r.key?.publicKey ?? null,
    state: granted ? 'granted' : 'waiting',
    vouch: granted ? (r.key!.workspaceKeyVouch ?? null) : null,
  };
}

/**
 * Plugins that need a secret and whose service is not on one of the workspace's executors: only an
 * executor holding the workspace key can open a secret for them, so while the tier is on they are
 * not called (encryption.plugin_paused).
 */
export async function pausedPlugins(tx: Tx) {
  const mcp = new Set(
    (await installedRows(tx)).filter((r) => r.kind === 'mcp').map((r) => r.moduleId),
  );
  return (await moduleRows(tx))
    .filter(
      (m) =>
        m.status === 'enabled' &&
        m.runBy !== 'executor' &&
        mcp.has(m.moduleId) &&
        (connectorTypesOf(manifestOf(m)).length > 0 || settingFields(m).some((f) => f.secret)),
    )
    .map((m) => ({ module_id: m.moduleId, name: manifestOf(m).name }));
}

/** Secrets sealed to the workspace key. */
async function sealedRows(tx: Tx) {
  return tx
    .select({
      id: secretItems.id,
      ciphertext: secretItems.ciphertext,
      keyEpoch: secretItems.keyEpoch,
    })
    .from(secretItems)
    .where(
      and(
        eq(secretItems.protection, 'workspace'),
        isNotNull(secretItems.ciphertext),
        isNull(secretItems.deletedAt),
      ),
    );
}

/**
 * What turning it on seals: the managed secrets of connectors, test accounts, plugin settings and
 * plugin services, not the model token or a market's read token (the platform keeps those in any tier),
 * nor anyone's own accounts (sealed to release executors when they fill them in again).
 */
async function inScopeRows(tx: Tx) {
  const kept = [
    ...(await tx.select({ id: aiSettings.secretId }).from(aiSettings)),
    ...(await tx.select({ id: pluginMarkets.secretId }).from(pluginMarkets)),
  ].flatMap((r) => (r.id ? [r.id] : []));
  return tx
    .select()
    .from(secretItems)
    .where(
      and(
        eq(secretItems.protection, 'platform'),
        isNotNull(secretItems.ciphertext),
        isNotNull(secretItems.wrappedDek),
        ne(secretItems.credentialClass, 'personal_exec'),
        ...(kept.length ? [notInArray(secretItems.id, kept)] : []),
        isNull(secretItems.deletedAt),
      ),
    );
}

async function statusIn(tx: Tx, userId: string): Promise<EncryptionStatus> {
  const key = await liveWorkspaceKey(tx);
  // who made the key and how: the record written when it was turned on or replaced
  const [made] = key
    ? await tx
        .select({ change: sql<string>`${events.afterSnapshot}->>'change'`, by: users.displayName })
        .from(events)
        .leftJoin(users, eq(users.id, events.actorUserId))
        .where(
          and(
            eq(events.eventCategory, 'security_audit'),
            eq(events.entityType, ENTITY),
            eq(events.entityId, key.id),
            sql`${events.afterSnapshot}->>'change' in ('enable', 'rotate')`,
          ),
        )
        .orderBy(events.createdAt)
        .limit(1)
    : [];
  const holders = key ? await holdersOf(tx, key.id) : [];
  return {
    mode: key ? 'e2e' : 'platform',
    can_manage: await isOwner(tx, userId),
    am_holder: holders.some(
      (h) => h.user_id === userId && h.state !== 'invited' && h.state !== 'awaiting_confirm',
    ),
    workspace_key: key
      ? {
          id: key.id,
          public_key: key.publicKey,
          created_at: iso(key.createdAt),
          created_by: made?.by ?? '',
          replaced: made?.change === 'rotate',
        }
      : null,
    holders,
    runners: (await runnerRows(tx)).map((r) => runnerOf(r, key?.id ?? null)),
    paused_plugins: await pausedPlugins(tx),
    secret_count: key ? (await sealedRows(tx)).length : (await inScopeRows(tx)).length,
  };
}

/** 管理后台 · 数据加密. */
export function encryptionStatus(db: Db, userId: string, ws: string) {
  return asAdmin(db, userId, ws, (tx) => statusIn(tx, userId));
}

/** The same for the workbench and the phone (组织 · 数据加密, read only): any member may see it. */
export function encryptionOverview(db: Db, userId: string, ws: string) {
  return inWorkspace(db, userId, ws, (tx) => statusIn(tx, userId));
}

/** What a client seals a secret to before it sends it. */
export function workspaceKeyOf(db: Db, userId: string, ws: string): Promise<WorkspaceKey> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const key = await liveWorkspaceKey(tx);
    return {
      mode: key ? 'e2e' : 'platform',
      key: key ? { id: key.id, public_key: key.publicKey } : null,
    };
  });
}

/**
 * Executors a person seals their own account to: for a connector whose plugin runs on an executor,
 * that one, where the account is used; else (the core's own Git) the release executors, which merge.
 */
export function releaseRunnerKeys(
  db: Db,
  userId: string,
  ws: string,
  connectorId?: string,
): Promise<ReleaseRunnerKeyList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    let only: string | null | undefined;
    if (connectorId) {
      const [c] = await tx
        .select({ pluginId: connectors.pluginId })
        .from(connectors)
        .where(and(eq(connectors.id, connectorId), isNull(connectors.deletedAt)));
      if (!c) throw new ApiFailure(404, 'connector.not_found');
      only = await pluginRunnerOf(tx, c.pluginId);
    }
    return {
      items: (await runnerRows(tx))
        .filter(
          (r) =>
            !!r.key &&
            // the plugin's executor, whatever it is; else (the core's own Git) the release executors
            (only
              ? r.id === only
              : r.roles.includes('release') && r.key.keyRole === 'release_exec'),
        )
        .map((r) => ({
          runner_id: r.id,
          name: r.name,
          key_id: r.key!.id,
          public_key: r.key!.publicKey,
          online: r.online,
        })),
    };
  });
}

/** the admin page and the clients read the state again (数据加密 on or off, holders, executors) */
export const changed = (tx: Tx, ctx: ActorCtx, id: string) =>
  publish(tx, ctx, { entity: 'encryption', entityId: id, op: 'upsert', rev: 0, row: {} });

async function audit(tx: Tx, ctx: ActorCtx, id: string, change: string, after: object = {}) {
  await changed(tx, ctx, id);
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: 'update',
    entityType: ENTITY,
    entityId: id,
    display: tr('encryption.audit_display'),
    after: { change, ...after },
  });
}

const fingerprintOf = (env: CredentialEnvelope, publicKey: string, what: string) => {
  if (env.key_fingerprint !== keyHashOf(publicKey))
    throw new ApiFailure(400, 'encryption.wrong_key', { what });
};

/** Replaces the caller's own key (their recovery code changed, or they have none yet). */
async function setOwnKey(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  k: { public_key: string; private_key: string },
) {
  const old = (await userKeys(tx, [userId])).get(userId);
  if (old) await updateRow(tx, ctx, recoveryKeys, old.id, { retiredAt: new Date() });
  return insertRow(tx, ctx, recoveryKeys, {
    scope: 'user_recovery',
    ownerUserId: userId,
    publicKey: k.public_key,
    encryptedPrivateKey: k.private_key,
  });
}

// ---------- turning it on and off ----------

/**
 * 打开端到端加密: the key made on the owner's computer, the owner its first holder. Secrets kept the
 * managed way are sealed to it here, once, and their managed copies dropped in the same transaction.
 */
export function enableEncryption(
  db: Db,
  masterKey: Buffer,
  userId: string,
  ws: string,
  req: EnableEncryptionRequest,
) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    await needOwner(tx, userId);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:e2e'), hashtext(${ws}))`);
    if (await liveWorkspaceKey(tx)) throw new ApiFailure(409, 'encryption.already_on');
    fingerprintOf(req.escrow, req.holder_public_key, 'escrow');
    const key = await insertRow(tx, ctx, recoveryKeys, {
      scope: 'workspace_recovery',
      publicKey: req.public_key,
    });
    await setOwnKey(tx, ctx, userId, {
      public_key: req.holder_public_key,
      private_key: req.holder_private_key,
    });
    await insertRow(tx, ctx, workspaceRecoveryEscrows, {
      recoveryKeyId: key.id,
      holderUserId: userId,
      encryptedPrivateKey: req.escrow,
      invitedBy: userId,
    });
    const hash = keyHashOf(req.public_key);
    const rows = await inScopeRows(tx);
    for (const s of rows) {
      const value = openSecret(masterKey, { ciphertext: s.ciphertext!, wrappedDek: s.wrappedDek! });
      const env = sealToRunner(req.public_key, hash, s.id, value);
      await updateRow(tx, ctx, secretItems, s.id, {
        protection: 'workspace',
        recoveryKeyId: key.id,
        ciphertext: JSON.stringify(env),
        wrappedDek: null,
        keyEpoch: s.keyEpoch + 1,
      } as never);
    }
    await audit(tx, ctx, key.id, 'enable', { secrets: rows.length });
    return statusIn(tx, userId);
  });
}

/** The secrets sealed to the workspace key, for a holder to open on their computer. */
export function sealedSecrets(db: Db, userId: string, ws: string): Promise<SealedSecretList> {
  return asAdmin(db, userId, ws, async (tx) => {
    const key = await needKey(tx);
    await needHolder(tx, key.id, userId);
    return {
      items: (await sealedRows(tx)).map((r) => ({
        id: r.id,
        ciphertext: JSON.parse(r.ciphertext!) as CredentialEnvelope,
      })),
    };
  });
}

const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && new Set([...a, ...b]).size === a.length;

/**
 * 关闭端到端加密: the owner, as a holder, opened every sealed secret on their computer and hands them
 * back; the platform keeps them the managed way again and the workspace key and its copies are gone.
 * People's own accounts stay sealed to their release executors.
 */
export function disableEncryption(
  db: Db,
  masterKey: Buffer,
  userId: string,
  ws: string,
  req: DisableEncryptionRequest,
) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    await needOwner(tx, userId);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:e2e'), hashtext(${ws}))`);
    const key = await needKey(tx);
    await needHolder(tx, key.id, userId);
    const rows = await sealedRows(tx);
    if (
      !sameIds(
        rows.map((r) => r.id),
        req.secrets.map((s) => s.id),
      )
    )
      throw new ApiFailure(409, 'encryption.secrets_changed');
    const epoch = new Map(rows.map((r) => [r.id, r.keyEpoch]));
    for (const s of req.secrets)
      await updateRow(tx, ctx, secretItems, s.id, {
        ...platformColumns(masterKey, s.value),
        keyEpoch: epoch.get(s.id)! + 1,
      } as never);
    await retire(tx, ctx, key.id);
    await audit(tx, ctx, key.id, 'disable', { secrets: rows.length });
    return statusIn(tx, userId);
  });
}

/** The key replaced or turned off: its copies go with it. */
async function retire(tx: Tx, ctx: ActorCtx, keyId: string) {
  await updateRow(tx, ctx, recoveryKeys, keyId, { retiredAt: new Date() });
  await dropEscrows(tx, ctx, eq(workspaceRecoveryEscrows.recoveryKeyId, keyId));
  const given = await tx
    .select({ id: runnerKeys.id })
    .from(runnerKeys)
    .where(eq(runnerKeys.workspaceKeyId, keyId));
  for (const k of given)
    await updateRow(tx, ctx, runnerKeys, k.id, {
      workspaceKeyId: null,
      workspaceKeyEnvelope: null,
      workspaceKeyVouch: null,
      workspaceKeyGrantedBy: null,
      workspaceKeyGrantedAt: null,
    });
}

/** Holders' copies are deleted for good; the record keeps whose they were, never the copy. */
async function dropEscrows(tx: Tx, ctx: ActorCtx, where: SQL) {
  const gone = await tx.delete(workspaceRecoveryEscrows).where(where).returning({
    id: workspaceRecoveryEscrows.id,
    user_id: workspaceRecoveryEscrows.holderUserId,
    recovery_key_id: workspaceRecoveryEscrows.recoveryKeyId,
  });
  for (const { id, ...before } of gone)
    await recordEvent(tx, ctx, {
      action: 'bind_change',
      entityType: 'workspace_recovery_escrows',
      entityId: id,
      before,
      after: null,
    });
}

// ---------- holders ----------

/** 请托管人: someone who can open the admin pages; they set their own recovery code next. */
export function inviteHolder(db: Db, userId: string, ws: string, holderId: string) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    await needOwner(tx, userId);
    const key = await needKey(tx);
    const [m] = await tx
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.userId, holderId),
          eq(workspaceMembers.status, 'active'),
          isNull(workspaceMembers.deletedAt),
        ),
      );
    if (!m || !grants(await permissionsOf(tx, holderId), ADMIN_PERMISSION))
      throw new ApiFailure(400, 'encryption.holder_not_admin');
    if (await myEscrow(tx, key.id, holderId)) throw new ApiFailure(409, 'encryption.holder_exists');
    await insertRow(tx, ctx, workspaceRecoveryEscrows, {
      recoveryKeyId: key.id,
      holderUserId: holderId,
      invitedBy: userId,
    });
    const [me] = await tx
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, userId));
    await notify(tx, ctx, holderId, {
      eventType: 'encryption_holder_invited',
      dedupeKey: `encryption_holder_invited:${key.id}`,
      refType: 'recovery_key',
      refId: key.id,
      title: tr('notify.encryption_holder_invited.title', { name: me?.name ?? '' }),
      body: tr('notify.encryption_holder_invited.body'),
    });
    await audit(tx, ctx, key.id, 'invite_holder', { holder_user_id: holderId });
    return statusIn(tx, userId);
  });
}

/** 移除托管人. The last holder with a copy stays: without one nobody could recover the key. */
export function removeHolder(db: Db, userId: string, ws: string, holderId: string) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    await needOwner(tx, userId);
    const key = await needKey(tx);
    const e = await myEscrow(tx, key.id, holderId);
    if (!e) throw new ApiFailure(404, 'encryption.holder_not_found');
    const ready = (await holdersOf(tx, key.id)).filter(
      (h) => h.state === 'ready' || h.state === 'lost',
    );
    if (e.encryptedPrivateKey && ready.length <= 1)
      throw new ApiFailure(409, 'encryption.last_holder');
    await dropEscrows(tx, ctx, eq(workspaceRecoveryEscrows.id, e.id));
    await audit(tx, ctx, key.id, 'remove_holder', { holder_user_id: holderId });
    return statusIn(tx, userId);
  });
}

/**
 * 提醒他: a holder who has not set their key yet (invited), or whose client found no key on their
 * device (lost), is told again; any holder with a copy may ask.
 */
export function remindHolder(db: Db, userId: string, ws: string, holderId: string) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    const key = await needKey(tx);
    await needHolder(tx, key.id, userId);
    const h = (await holdersOf(tx, key.id)).find((x) => x.user_id === holderId);
    if (!h || (h.state !== 'invited' && h.state !== 'lost'))
      throw new ApiFailure(409, 'encryption.holder_not_waiting');
    const [me] = await tx
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, userId));
    const k = h.state === 'lost' ? 'encryption_holder_recover' : 'encryption_holder_invited';
    await notify(tx, ctx, holderId, {
      eventType: k,
      dedupeKey: `${k}:${key.id}:${holderId}:${Date.now()}`,
      refType: 'recovery_key',
      refId: key.id,
      title: tr(`notify.${k}.title`, { name: me?.name ?? '' }),
      body: tr(`notify.${k}.body`),
    });
    return statusIn(tx, userId);
  });
}

/**
 * The caller's own key: an invited holder's first, or a new recovery code. With `escrow` (they hold
 * the workspace key and sealed it to the new key themselves) their copy stays usable; without it
 * they wait for another holder to confirm them.
 */
export function setHolderKey(db: Db, userId: string, ws: string, req: HolderKeyRequest) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    const key = await needKey(tx);
    const e = await myEscrow(tx, key.id, userId);
    if (!e) throw new ApiFailure(403, 'encryption.not_holder');
    if (req.escrow) {
      if (!e.encryptedPrivateKey) throw new ApiFailure(403, 'encryption.not_holder');
      fingerprintOf(req.escrow, req.public_key, 'escrow');
    }
    await setOwnKey(tx, ctx, userId, req);
    await updateRow(tx, ctx, workspaceRecoveryEscrows, e.id, {
      encryptedPrivateKey: req.escrow ?? null,
      lostAt: null,
    });
    if (!req.escrow)
      for (const h of await holdersOf(tx, key.id))
        if (h.state === 'ready' && h.user_id !== userId)
          await notify(tx, ctx, h.user_id, {
            eventType: 'encryption_holder_waiting',
            dedupeKey: `encryption_holder_waiting:${key.id}:${userId}:${Date.now()}`,
            refType: 'recovery_key',
            refId: key.id,
            title: tr('notify.encryption_holder_waiting.title'),
            body: tr('notify.encryption_holder_waiting.body'),
          });
    await audit(tx, ctx, key.id, req.escrow ? 'replace_code' : 'holder_key', {});
    return statusIn(tx, userId);
  });
}

/** A holder seals the workspace key to a holder who set their key (确认托管人). */
export function confirmHolder(
  db: Db,
  userId: string,
  ws: string,
  holderId: string,
  req: ConfirmHolderRequest,
) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    const key = await needKey(tx);
    await needHolder(tx, key.id, userId);
    const e = await myEscrow(tx, key.id, holderId);
    const own = (await userKeys(tx, [holderId])).get(holderId);
    if (!e || !own || e.encryptedPrivateKey)
      throw new ApiFailure(409, 'encryption.holder_not_waiting');
    fingerprintOf(req.escrow, own.publicKey, 'escrow');
    await updateRow(tx, ctx, workspaceRecoveryEscrows, e.id, {
      encryptedPrivateKey: req.escrow,
      lostAt: null,
    });
    await audit(tx, ctx, key.id, 'confirm_holder', { holder_user_id: holderId });
    return statusIn(tx, userId);
  });
}

/** The holder's client found their key on this device (found) or not (lost): what others see. */
export function markMyDevice(db: Db, userId: string, ws: string, lost: boolean) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    const key = await needKey(tx);
    const e = await needHolder(tx, key.id, userId);
    if (!!e.lostAt !== lost) {
      await updateRow(tx, ctx, workspaceRecoveryEscrows, e.id, {
        lostAt: lost ? new Date() : null,
      });
      await changed(tx, ctx, key.id);
    }
    return statusIn(tx, userId);
  });
}

/** What the caller needs on a new computer: their key, under their recovery code, and their copy. */
export function myHolderKey(db: Db, userId: string, ws: string): Promise<MyHolderKey> {
  return asAdmin(db, userId, ws, async (tx) => {
    const key = await needKey(tx);
    const e = await myEscrow(tx, key.id, userId);
    const own = (await userKeys(tx, [userId])).get(userId);
    if (!e || !own) throw new ApiFailure(404, 'encryption.no_holder_key');
    return {
      public_key: own.publicKey,
      private_key: own.encryptedPrivateKey!,
      escrow: (e.encryptedPrivateKey as CredentialEnvelope | null) ?? null,
    };
  });
}

// ---------- executors ----------

async function runnerKeyOf(tx: Tx, runnerId: string, keyId: string) {
  const [k] = await tx
    .select()
    .from(runnerKeys)
    .where(
      and(
        eq(runnerKeys.id, keyId),
        eq(runnerKeys.runnerId, runnerId),
        eq(runnerKeys.status, 'active'),
        ne(runnerKeys.keyRole, 'attest'),
      ),
    );
  if (!k) throw new ApiFailure(409, 'encryption.runner_key_changed');
  return k;
}

/** 核对执行器 → 一致: the holder sealed the workspace key to the key whose fingerprint they compared. */
export function grantRunner(
  db: Db,
  userId: string,
  ws: string,
  runnerId: string,
  req: GrantRunnerRequest,
) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    const key = await needKey(tx);
    await needHolder(tx, key.id, userId);
    const k = await runnerKeyOf(tx, runnerId, req.key_id);
    fingerprintOf(req.envelope, k.publicKey, 'runner');
    await updateRow(tx, ctx, runnerKeys, k.id, {
      workspaceKeyId: key.id,
      workspaceKeyEnvelope: req.envelope,
      workspaceKeyVouch: req.vouch,
      workspaceKeyGrantedBy: userId,
      workspaceKeyGrantedAt: new Date(),
    });
    await audit(tx, ctx, key.id, 'grant_runner', { runner_id: runnerId, key_id: k.id });
    return statusIn(tx, userId);
  });
}

/**
 * 核对执行器 → 不一致: the key shown is not the one on the executor, so someone stands between them.
 * The executor is unbound at once and the mismatch recorded.
 */
export function rejectRunner(db: Db, userId: string, ws: string, runnerId: string) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    const key = await needKey(tx);
    await needHolder(tx, key.id, userId);
    const [r] = await tx.select().from(runners).where(eq(runners.id, runnerId));
    if (!r || r.deletedAt || r.status === 'revoked') throw new ApiFailure(404, 'runner.not_found');
    await updateRow(
      tx,
      ctx,
      runners,
      runnerId,
      { status: 'revoked', authTokenHash: null, enrollTokenHash: null, enrollExpiresAt: null },
      { revertMode: 'non_revertible' },
    );
    for (const k of await tx
      .select({ id: runnerKeys.id })
      .from(runnerKeys)
      .where(and(eq(runnerKeys.runnerId, runnerId), ne(runnerKeys.status, 'revoked'))))
      await updateRow(tx, ctx, runnerKeys, k.id, {
        status: 'revoked',
        revokedAt: new Date(),
        revokedReason: 'fingerprint_mismatch',
      });
    await tx.execute(sql`select pg_notify(${RUNNER_REVOKED}, ${runnerId})`);
    await audit(tx, ctx, key.id, 'runner_mismatch', { runner_id: runnerId, name: r.name });
    // the owners hear of it: someone may have enrolled an executor in the workspace's name
    const owners = await tx
      .selectDistinct({ id: roleBindings.userId })
      .from(roleBindings)
      .innerJoin(roles, and(eq(roles.id, roleBindings.roleId), eq(roles.isOwner, true)))
      .where(
        and(
          eq(roleBindings.scopeType, 'workspace'),
          eq(roleBindings.effect, 'allow'),
          isNull(roleBindings.deletedAt),
        ),
      );
    for (const o of owners)
      if (o.id !== userId)
        await notify(tx, ctx, o.id, {
          eventType: 'encryption_runner_mismatch',
          dedupeKey: `encryption_runner_mismatch:${runnerId}`,
          refType: 'runner',
          refId: runnerId,
          title: tr('notify.encryption_runner_mismatch.title', { name: r.name }),
          body: tr('notify.encryption_runner_mismatch.body'),
        });
    return statusIn(tx, userId);
  });
}

// ---------- replacing the key ----------

/**
 * 更换空间密钥: done on a holder's computer. Every secret is sealed again to the new key, every holder
 * with a key of their own gets a copy (the others confirm again), and only executors whose mark the
 * old key checks out get one; the rest wait to be checked again.
 */
export function rotateWorkspaceKey(
  db: Db,
  userId: string,
  ws: string,
  req: RotateWorkspaceKeyRequest,
) {
  return asAdmin(db, userId, ws, async (tx, ctx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:e2e'), hashtext(${ws}))`);
    const old = await needKey(tx);
    await needHolder(tx, old.id, userId);
    const rows = await sealedRows(tx);
    if (
      !sameIds(
        rows.map((r) => r.id),
        req.secrets.map((s) => s.id),
      )
    )
      throw new ApiFailure(409, 'encryption.secrets_changed');
    // the holders stay as they were: same order, same person who asked them, same date
    const holders = await escrowsOf(tx, old.id);
    await retire(tx, ctx, old.id);
    const key = await insertRow(tx, ctx, recoveryKeys, {
      scope: 'workspace_recovery',
      publicKey: req.public_key,
    });
    const hash = keyHashOf(req.public_key);
    const epoch = new Map(rows.map((r) => [r.id, r.keyEpoch]));
    for (const s of req.secrets) {
      if (s.ciphertext.key_fingerprint !== hash)
        throw new ApiFailure(400, 'encryption.wrong_key', { what: 'secret' });
      await updateRow(tx, ctx, secretItems, s.id, {
        recoveryKeyId: key.id,
        ciphertext: JSON.stringify(s.ciphertext),
        keyEpoch: epoch.get(s.id)! + 1,
      } as never);
    }
    await setOwnKey(tx, ctx, userId, req.my_key);
    const given = new Map(req.escrows.map((e) => [e.user_id, e.escrow]));
    const keys = await userKeys(
      tx,
      holders.map((h) => h.e.holderUserId),
    );
    for (const { e: h } of holders) {
      const escrow = given.get(h.holderUserId) ?? null;
      const own = keys.get(h.holderUserId);
      if (escrow && own) fingerprintOf(escrow, own.publicKey, 'escrow');
      await insertRow(tx, ctx, workspaceRecoveryEscrows, {
        recoveryKeyId: key.id,
        holderUserId: h.holderUserId,
        encryptedPrivateKey: escrow && own ? escrow : null,
        invitedBy: h.invitedBy,
        createdAt: h.createdAt,
      });
    }
    for (const g of req.runners) {
      const [k] = await tx.select().from(runnerKeys).where(eq(runnerKeys.id, g.key_id));
      if (!k || k.status !== 'active') continue;
      fingerprintOf(g.envelope, k.publicKey, 'runner');
      await updateRow(tx, ctx, runnerKeys, k.id, {
        workspaceKeyId: key.id,
        workspaceKeyEnvelope: g.envelope,
        workspaceKeyVouch: g.vouch,
        workspaceKeyGrantedBy: userId,
        workspaceKeyGrantedAt: new Date(),
      });
    }
    await audit(tx, ctx, key.id, 'rotate', { secrets: rows.length, runners: req.runners.length });
    return statusIn(tx, userId);
  });
}

// ---------- the executor's side ----------

/** sealedKeys: the runner's copy of the live workspace key and the personal accounts sealed to it. */
export function runnerSealedKeys(
  db: Db,
  auth: { runnerId: string; secret: string },
): Promise<RunnerSealedKeys> {
  return withRunnerTx(db, auth, async (tx, ctx) => {
    const key = await liveWorkspaceKey(tx);
    const [me] = await tx
      .select({ name: runners.name })
      .from(runners)
      .where(eq(runners.id, auth.runnerId));
    const [space] = await tx
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, ctx.workspaceId));
    const [mine] = await tx
      .select()
      .from(runnerKeys)
      .where(
        and(
          eq(runnerKeys.runnerId, auth.runnerId),
          eq(runnerKeys.status, 'active'),
          ne(runnerKeys.keyRole, 'attest'),
        ),
      );
    const personal = mine
      ? await tx
          .select({
            secret_id: credentialEnvelopes.secretId,
            envelope: credentialEnvelopes.envelope,
          })
          .from(credentialEnvelopes)
          .where(eq(credentialEnvelopes.runnerKeyId, mine.id))
      : [];
    return {
      runner: { name: me?.name ?? '', workspace_name: space?.name ?? '' },
      workspace_key:
        key && mine?.workspaceKeyId === key.id && mine.workspaceKeyEnvelope
          ? {
              id: key.id,
              public_key: key.publicKey,
              envelope: mine.workspaceKeyEnvelope as CredentialEnvelope,
            }
          : null,
      personal: personal.map((p) => ({
        secret_id: p.secret_id,
        envelope: p.envelope as CredentialEnvelope,
      })),
    };
  });
}

/**
 * At a key rotation (runner-service.ts rotateKeys): what the runner sealed again to its new key itself.
 * Its copy of the workspace key moves only if the old key had the live one; personal accounts only
 * those that were sealed to the old key.
 */
export async function carryOver(
  tx: Tx,
  ctx: ActorCtx,
  oldKey: typeof runnerKeys.$inferSelect,
  newKeyId: string,
  req: {
    workspace_key?: { id: string; envelope: CredentialEnvelope; vouch: string };
    personal?: { secret_id: string; envelope: CredentialEnvelope }[];
  },
) {
  const [k] = await tx.select().from(runnerKeys).where(eq(runnerKeys.id, newKeyId));
  const live = await liveWorkspaceKey(tx);
  const w = req.workspace_key;
  if (w && live && oldKey.workspaceKeyId === live.id && w.id === live.id) {
    fingerprintOf(w.envelope, k!.publicKey, 'runner');
    await updateRow(tx, ctx, runnerKeys, newKeyId, {
      workspaceKeyId: live.id,
      workspaceKeyEnvelope: w.envelope,
      workspaceKeyVouch: w.vouch,
      workspaceKeyGrantedBy: oldKey.workspaceKeyGrantedBy,
      workspaceKeyGrantedAt: oldKey.workspaceKeyGrantedAt,
    });
  }
  const had = await tx
    .select()
    .from(credentialEnvelopes)
    .where(eq(credentialEnvelopes.runnerKeyId, oldKey.id));
  const sent = new Map((req.personal ?? []).map((p) => [p.secret_id, p.envelope]));
  for (const h of had) {
    const env = sent.get(h.secretId);
    if (!env) continue;
    fingerprintOf(env, k!.publicKey, 'runner');
    await insertRow(tx, ctx, credentialEnvelopes, {
      secretId: h.secretId,
      runnerKeyId: newKeyId,
      secretClassSnap: h.secretClassSnap,
      targetKeyRole: h.targetKeyRole,
      envelope: env,
    });
  }
}
