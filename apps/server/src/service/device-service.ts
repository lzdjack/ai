// A person's phones and the pushes to their lock screens (docs/06 §2.8 devices, §3.7 D10; 07 M3e).
//   - A phone signs itself up under an id of its own with the session it is signed in with; pushes go
//     to it only while that session lives (signing out, a password reset or an ended session stop them).
//   - notify() decides once whether a notice goes to the phone (the person's 「推送到这台手机」 switch,
//     quiet hours, bursts) and queues one `phone_push` item in its own transaction; cc-sys sends it
//     afterwards, outside any transaction (06 §3.6), one try per device.
import type {
  DeviceList,
  NotifySeverity,
  PhonePush,
  RegisterDeviceRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Lease, Tx } from '../db/client.ts';
import { withLeaseTx } from '../db/client.ts';
import { devices, refreshTokens, workItems } from '../db/schema/index.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { sha256 } from './auth-crypto.ts';
import { ApiFailure } from './errors.ts';
import type { PushChannelAdapter } from './push-channels.ts';
import type { PushChannel } from '@cloudcraft/core-protocol';

export const PHONE_PUSH = 'phone_push';

/** Signs a phone up (or updates its token) and ties it to the session it is signed in with. */
export async function registerDevice(
  db: Db,
  userId: string,
  deviceId: string,
  b: RegisterDeviceRequest,
) {
  await db.orm.transaction(async (tx) => {
    const [session] = await tx
      .select({ id: refreshTokens.id })
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.tokenHash, sha256(b.refresh_token)),
          eq(refreshTokens.userId, userId),
          isNull(refreshTokens.revokedAt),
          gt(refreshTokens.expiresAt, sql`now()`),
        ),
      );
    if (!session) throw new ApiFailure(401, 'auth.session_expired');
    const [other] = await tx
      .select({ userId: devices.userId })
      .from(devices)
      .where(eq(devices.id, deviceId));
    // another account signed in on this phone before: the phone is theirs no longer
    if (other && other.userId !== userId) await tx.delete(devices).where(eq(devices.id, deviceId));
    const token = b.push_channel && b.push_token ? b.push_token : null;
    // a token moves with the app: no other device of anyone keeps it
    if (token)
      await tx
        .update(devices)
        .set({ pushToken: null, updatedAt: sql`now()` })
        .where(and(eq(devices.pushToken, token), sql`${devices.id} <> ${deviceId}`));
    await tx
      .insert(devices)
      .values({
        id: deviceId,
        userId,
        platform: b.platform,
        pushChannel: token ? b.push_channel : null,
        pushToken: token,
        lastSeenAt: sql`now()`,
      })
      .onConflictDoUpdate({
        target: devices.id,
        set: {
          platform: b.platform,
          pushChannel: token ? b.push_channel : null,
          pushToken: token,
          lastSeenAt: sql`now()`,
          updatedAt: sql`now()`,
        },
      });
    // pushes follow this session (and the ones it is refreshed into: they keep the device)
    await tx.update(refreshTokens).set({ deviceId }).where(eq(refreshTokens.id, session.id));
  });
}

/** A live session on the device: not signed out, not ended. */
const liveSession = sql`exists (select 1 from ${refreshTokens} r where r.device_id = ${devices.id}::text
  and r.user_id = ${devices.userId} and r.revoked_at is null and r.expires_at > now())`;

/** The caller's devices, newest first; a device without a live session is not pushed to. */
export async function listDevices(db: Db, userId: string): Promise<DeviceList> {
  const rows = await db.orm
    .select({
      id: devices.id,
      platform: devices.platform,
      token: devices.pushToken,
      live: sql<boolean>`${liveSession}`,
      lastSeenAt: devices.lastSeenAt,
    })
    .from(devices)
    .where(eq(devices.userId, userId))
    .orderBy(sql`${devices.lastSeenAt} desc nulls last`);
  return {
    items: rows.map((r) => ({
      id: r.id,
      platform: r.platform as DeviceList['items'][number]['platform'],
      push_on: !!r.token && r.live,
      last_seen_at: r.lastSeenAt?.toISOString() ?? null,
    })),
  };
}

/** Called by notify() in its transaction: one push for a notice that goes to the phone. */
export async function queuePhonePush(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  n: {
    id: string;
    title: string;
    body: string;
    refType: string | null;
    refId: string | null;
    severity: NotifySeverity;
    kind: string | null;
  },
) {
  // nobody to push to: no work item at all
  const [any] = await tx
    .select({ id: devices.id })
    .from(devices)
    .where(and(eq(devices.userId, userId), isNotNull(devices.pushToken)))
    .limit(1);
  if (!any) return;
  await enqueueWork(tx, ctx, {
    kind: PHONE_PUSH,
    payload: {
      user_id: userId,
      push: {
        title: n.title,
        body: n.body,
        ticket_id: n.refType === 'ticket' ? n.refId : null,
        kind: n.kind,
        workspace_id: ctx.workspaceId,
        notification_id: n.id,
        critical: n.severity === 'critical',
      } satisfies PhonePush,
    },
  });
}

/** cc-sys: sends the queued pushes. */
export async function runPhonePushes(
  db: Db,
  owner: string,
  channels: Map<PushChannel, PushChannelAdapter>,
) {
  const leases = await claimWork(db, { kinds: [PHONE_PUSH], limit: 50, owner, leaseSeconds: 60 });
  for (const lease of leases) await pushOne(db, lease, channels);
}

async function pushOne(db: Db, lease: Lease, channels: Map<PushChannel, PushChannelAdapter>) {
  const pl = await withLeaseTx(db, lease, async (tx) => {
    const [w] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
    return (w?.payload ?? {}) as { user_id?: string; push?: PhonePush };
  });
  const targets =
    pl.user_id && pl.push
      ? await db.orm
          .select({ id: devices.id, channel: devices.pushChannel, token: devices.pushToken })
          .from(devices)
          .where(and(eq(devices.userId, pl.user_id), isNotNull(devices.pushToken), liveSession))
      : [];
  // network calls outside any transaction (06 §3.6); a failed device is not retried
  const gone: string[] = [];
  let failed = 0;
  for (const d of targets) {
    const ch = channels.get(d.channel as PushChannel);
    const r = ch ? await ch.send(d.token!, pl.push!) : 'failed';
    if (r === 'gone') gone.push(d.id);
    if (r === 'failed') failed++;
  }
  if (gone.length)
    await db.orm
      .update(devices)
      .set({ pushToken: null, pushChannel: null, updatedAt: sql`now()` })
      .where(inArray(devices.id, gone));
  await withLeaseTx(db, lease, (tx) =>
    completeWork(
      tx,
      lease,
      failed && failed === targets.length ? 'failed' : 'done',
      failed ? `${failed} of ${targets.length} devices failed` : undefined,
    ),
  );
}
