// Notifications (docs/06 §2.8, §3.7 D10; 01 §10.8): one notice per (person, dedupe key), pushed over the
// change stream to that person only. Whether it also pops up outside the app is decided here, once:
//   - the person's desktop switch for its kind (locked kinds cannot be switched off);
//   - do-not-disturb in the person's time zone holds it back unless it is critical, and one summary
//     pops up when the quiet hours end (work item `notify_digest`);
//   - a burst — the same kind about the same thing within the person's window (default 5 minutes) —
//     is one entry in the drawer: its first notice pops up, the rest only count.
// Bursts need no read of the recipient's notices (RLS only lets their owner read them): the window's
// bucket is part of the key, and a unique index lets exactly one notice of a bucket be its head.
import {
  NOTIFY_BURST_WINDOW_DEFAULT,
  NOTIFY_KINDS,
  pluginEventType,
  type Notification,
  type NotificationItem,
  type NotificationList,
  type NotifyKindSetting,
  type NotifyKindSpec,
  type NotifySettingsView,
  type NotifySeverity,
  type UpdateNotifySettings,
  SEND_TO_PC,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, getTableColumns, inArray, isNull, or, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Lease, Tx } from '../db/client.ts';
import { withLeaseTx } from '../db/client.ts';
import { connectors, notifications, notifySettings, users, workItems } from '../db/schema/index.ts';
import { insertRow, recordWritten, updateRow } from '../db/write.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { publish } from './changes.ts';
import { queuePhonePush } from './device-service.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { manifestOf, moduleRows } from './module-keys.ts';
import { CONFIRM_REF, confirmCards } from './module-records.ts';
import { namedIn } from './named.ts';
import type { ConnectorRegistry } from './plugins.ts';

export const NOTIFY_DIGEST = 'notify_digest';
const DEFAULT_TZ = 'Asia/Shanghai';

const kindOfEvent = (eventType: string): NotifyKindSpec | undefined =>
  NOTIFY_KINDS.find((k) => k.events.includes(eventType));
/** the settings row a notice is switched by: a core kind, or a plugin's own event type */
const kindKeyOf = (eventType: string) =>
  kindOfEvent(eventType)?.key ?? (eventType.startsWith('ext:') ? eventType : null);

// ---------- the recipient's settings ----------

export interface Prefs {
  timezone: string;
  dndEnabled: boolean;
  dndStart: string;
  dndEnd: string;
  digestHour: number;
  /** the daily digest (待原平台确认) */
  digestEnabled: boolean;
  burstWindowSec: number;
  kinds: Record<string, { desktop?: boolean; mobile?: boolean }>;
}

/** A person's settings in the current workspace; the recommended defaults where there is no row. */
export async function prefsOf(tx: Tx, userId: string): Promise<Prefs & { rowId: string | null }> {
  const [row] = await tx
    .select()
    .from(notifySettings)
    .where(and(eq(notifySettings.userId, userId), isNull(notifySettings.deletedAt)));
  const [u] = await tx.select({ tz: users.timezone }).from(users).where(eq(users.id, userId));
  return {
    rowId: row?.id ?? null,
    timezone: row?.timezone ?? u?.tz ?? DEFAULT_TZ,
    dndEnabled: row?.dndEnabled ?? false,
    dndStart: row?.dndStart ?? '22:00',
    dndEnd: row?.dndEnd ?? '08:00',
    digestHour: row?.digestHour ?? 18,
    digestEnabled: row?.digestEnabled ?? true,
    burstWindowSec: row?.burstWindowSec ?? NOTIFY_BURST_WINDOW_DEFAULT,
    kinds: (row?.kinds ?? {}) as Prefs['kinds'],
  };
}

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h! * 60 + m!;
};

/** Minutes since local midnight in `tz`. */
export function localMinutes(tz: string, at: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return n('hour') * 60 + n('minute');
}

/** The calendar day in `tz`, as YYYY-MM-DD. */
export function localDate(tz: string, at: Date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/** When the quiet hours holding `at` end, or null when `at` is not in them. */
export function quietUntil(p: Prefs, at: Date): Date | null {
  if (!p.dndEnabled) return null;
  const now = localMinutes(p.timezone, at);
  const start = minutesOf(p.dndStart);
  const end = minutesOf(p.dndEnd);
  if (start === end) return null;
  const inside = start < end ? now >= start && now < end : now >= start || now < end;
  if (!inside) return null;
  const left = (end - now + 1440) % 1440;
  const until = new Date(at.getTime() + left * 60_000);
  until.setUTCSeconds(0, 0);
  return until;
}

function validZone(tz: string) {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ---------- writing a notice ----------

const toWire = (n: typeof notifications.$inferSelect): Notification => ({
  id: n.id,
  event_type: n.eventType,
  title: n.title,
  body: n.body,
  link: n.link,
  ref_type: n.refType,
  ref_id: n.refId,
  read_at: n.readAt?.toISOString() ?? null,
  created_at: n.createdAt.toISOString(),
  rev: n.rev,
  severity: n.severity as NotifySeverity,
  push: n.push,
});

export interface NotifySpec {
  eventType: string;
  /** one notice per (person, key): writing the same key again does nothing */
  dedupeKey: string;
  title: string;
  body?: string;
  link?: string;
  refType?: string;
  refId?: string;
  /** critical goes through do-not-disturb (06 §3.7 D10: production release failed, P1 blocked …) */
  severity?: NotifySeverity;
  /** a plugin's notice (06 §12.3 notify.send): whether its kind pops up unless a person says otherwise */
  plugin?: { desktop: boolean; mobile?: boolean };
  /** pops up whatever the switches and quiet hours say (「发条测试通知」) */
  alwaysPush?: boolean;
  /**
   * notices of this event about different things within this many seconds are one entry (06 §16.20.1
   * U10: 「修好 5 张，等你看」); instead of the kind's own burst about one thing
   */
  mergeSec?: number;
}

/** One notification per (user, dedupe key); pushed to that user only. */
export async function notify(tx: Tx, ctx: ActorCtx, userId: string, n: NotifySpec) {
  const p = await prefsOf(tx, userId);
  const spec = kindOfEvent(n.eventType);
  const kindKey = kindKeyOf(n.eventType);
  const severity = n.severity ?? 'normal';
  const now = new Date();
  // the person's switch for this kind; a locked kind always pops up
  let push =
    n.alwaysPush || spec?.locked || !kindKey
      ? true
      : (p.kinds[kindKey]?.desktop ?? spec?.desktop ?? n.plugin?.desktop ?? true);
  // the phone's own switch (「什么事推送到这台手机」), held back by the same quiet hours; 「发到 PC」 is for
  // the person's computer only
  let mobile =
    n.eventType === SEND_TO_PC
      ? false
      : n.alwaysPush || spec?.locked || !kindKey
        ? true
        : (p.kinds[kindKey]?.mobile ?? spec?.mobile ?? n.plugin?.mobile ?? true);
  const quiet =
    (push || mobile) && !n.alwaysPush && severity !== 'critical' ? quietUntil(p, now) : null;
  if (quiet) {
    push = false;
    mobile = false;
  }
  // a burst: same kind, same thing, same window (bucket in the key, 06 §3.7); a critical notice
  // never hides in a burst of ordinary ones
  const bucket = Math.floor(now.getTime() / 1000 / (n.mergeSec ?? p.burstWindowSec));
  const burstKey = n.mergeSec
    ? `merge:${n.eventType}:${severity}:w${bucket}`
    : (spec?.burst || n.plugin) && n.refId
      ? `burst:${n.eventType}:${n.refId}:${severity}:w${bucket}`
      : null;

  const row = {
    id: crypto.randomUUID(),
    workspaceId: ctx.workspaceId,
    userId,
    eventType: n.eventType,
    dedupeKey: n.dedupeKey,
    title: n.title,
    body: n.body ?? '',
    link: n.link ?? null,
    refType: n.refType ?? null,
    refId: n.refId ?? null,
    rule: n.plugin ? 'plugin' : 'core',
    readAt: null,
    severity,
    push,
    burstKey,
    burstHead: !!burstKey,
    rev: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  // the row may belong to someone else, whom RLS lets us write to but not read back: no RETURNING.
  // A burst's head conflicts on the head index once the bucket has one; then it joins as a member,
  // which never pops up. Either insert conflicting on the dedupe key means "already told".
  let r = await tx.insert(notifications).values(row).onConflictDoNothing();
  if (!r.rowCount && burstKey) {
    row.burstHead = false;
    row.push = false;
    mobile = false;
    r = await tx.insert(notifications).values(row).onConflictDoNothing();
    if (!r.rowCount) return;
  } else if (!r.rowCount) return;
  // held back by the quiet hours; the rest of a burst would not have popped up anyway
  if (quiet && (!burstKey || row.burstHead)) await holdForDigest(tx, ctx, userId, quiet);
  await recordWritten(tx, ctx, notifications, row);
  if (mobile) await queuePhonePush(tx, ctx, userId, { ...row, kind: kindKey });
  await publish(tx, ctx, {
    entity: 'notification',
    entityId: row.id,
    op: 'upsert',
    rev: row.rev,
    row: toWire(row) as unknown as Record<string, unknown>,
    recipientUserId: userId,
  });
}

/** A notice held back by the quiet hours: one summary pops up when they end, counting them. */
async function holdForDigest(tx: Tx, ctx: ActorCtx, userId: string, until: Date) {
  const key = `${NOTIFY_DIGEST}:${userId}`;
  const queued = await enqueueWork(tx, ctx, {
    kind: NOTIFY_DIGEST,
    singletonKey: key,
    payload: { user_id: userId, count: 1 },
    runAfter: until,
  });
  if (queued) return;
  await tx
    .update(workItems)
    .set({
      payload: sql`jsonb_set(${workItems.payload}, '{count}', to_jsonb(coalesce((${workItems.payload}->>'count')::int, 0) + 1))`,
    })
    .where(and(eq(workItems.singletonKey, key), eq(workItems.status, 'queued')));
}

/** cc-sys: the summaries of quiet hours that ended. */
export async function runNotifyDigests(db: Db, owner: string) {
  const leases = await claimWork(db, {
    kinds: [NOTIFY_DIGEST],
    limit: 50,
    owner,
    leaseSeconds: 60,
  });
  for (const lease of leases) await digestOne(db, lease);
}

async function digestOne(db: Db, lease: Lease) {
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const [w] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
    const pl = (w?.payload ?? {}) as { user_id?: string; count?: number };
    if (pl.user_id)
      await notify(tx, ctx, pl.user_id, {
        eventType: 'dnd_digest',
        dedupeKey: `dnd_digest:${lease.workItemId}`,
        title: tr('notify.dnd_digest.title', { count: pl.count ?? 1 }),
        body: tr('notify.dnd_digest.body'),
        alwaysPush: true,
      });
    await completeWork(tx, lease, 'done');
  });
}

// ---------- the bell drawer ----------

const isRead = (rows: (typeof notifications.$inferSelect)[]) => rows.every((r) => r.readAt);

/** The caller's notices, a burst merged into one entry (newest first). */
export function listNotifications(db: Db, userId: string, wsId: string): Promise<NotificationList> {
  return inWorkspace(db, userId, wsId, async (tx) => {
    const p = await prefsOf(tx, userId);
    const rows = await tx
      .select()
      .from(notifications)
      .where(isNull(notifications.deletedAt))
      .orderBy(desc(notifications.createdAt))
      .limit(500);
    const groups = new Map<string, (typeof notifications.$inferSelect)[]>();
    for (const r of rows) {
      const k = r.burstKey ?? r.id;
      const g = groups.get(k);
      if (g) g.push(r);
      else groups.set(k, [r]);
    }
    const shown = [...groups.values()].slice(0, 100);
    const cards = await confirmCards(
      tx,
      shown.flatMap((g) => (g[0]!.refType === CONFIRM_REF && g[0]!.refId ? [g[0]!.refId] : [])),
    );
    const items: NotificationItem[] = shown.map((g) => {
      const latest = g[0]!;
      const spec = kindOfEvent(latest.eventType);
      const read = isRead(g);
      const confirm = latest.refType === CONFIRM_REF ? (cards.get(latest.refId!) ?? null) : null;
      // merged over several tickets: how many, and which
      const about = [...new Map(g.map((r) => [r.refId, r])).values()];
      const merged = latest.burstKey?.startsWith('merge:') && about.length > 1;
      return {
        id: latest.id,
        event_type: latest.eventType,
        kind: kindKeyOf(latest.eventType),
        title: merged ? tr(`notify.${latest.eventType}.merged`, { n: about.length }) : latest.title,
        body: merged ? about.map((r) => r.body).join(tr('ob.list_sep')) : latest.body,
        link: latest.link,
        ref_type: latest.refType,
        ref_id: latest.refId,
        severity: g.some((r) => r.severity === 'critical') ? 'critical' : 'normal',
        actionable: confirm
          ? confirm.state === 'pending' || confirm.state === 'unsure'
          : !!spec?.actionable,
        count: g.length,
        read_at: read ? latest.readAt!.toISOString() : null,
        created_at: latest.createdAt.toISOString(),
        confirm,
      };
    });
    const unread = items.filter((i) => !i.read_at);
    return {
      items,
      next_cursor: null,
      has_more: groups.size > items.length,
      unread: unread.length,
      unread_actionable: unread.filter((i) => i.actionable).length,
      burst_window_sec: p.burstWindowSec,
    };
  });
}

async function markRead(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  rows: (typeof notifications.$inferSelect)[],
) {
  for (const n of rows) {
    if (n.readAt) continue;
    const row = await updateRow(tx, ctx, notifications, n.id, { readAt: sql`now()` } as never);
    await publish(tx, ctx, {
      entity: 'notification',
      entityId: n.id,
      op: 'upsert',
      rev: row.rev,
      row: toWire(row) as unknown as Record<string, unknown>,
      recipientUserId: userId,
    });
  }
}

/**
 * Read on one device — the whole burst when the entry merges several: every other device of the
 * user gets the change and drops its unread mark.
 */
/** The caller's notices about one thing, read (a confirmation card they answered). */
export async function readNoticesAbout(tx: Tx, ctx: ActorCtx, userId: string, refId: string) {
  const rows = await tx
    .select()
    .from(notifications)
    .where(and(eq(notifications.refId, refId), isNull(notifications.deletedAt)));
  await markRead(tx, ctx, userId, rows);
}

/** The notices written under these keys, read: what they asked for is settled. */
export async function readNoticesByKey(tx: Tx, ctx: ActorCtx, keys: string[]) {
  const rows = await tx
    .select()
    .from(notifications)
    .where(and(inArray(notifications.dedupeKey, keys), isNull(notifications.deletedAt)));
  for (const n of rows) await markRead(tx, ctx, n.userId, [n]);
}

/** The columns as expressions: drizzle takes a table's own columns only when it reads that table */
const noticeColumns = Object.fromEntries(
  Object.entries(getTableColumns(notifications)).map(([k, c]) => [k, sql`${c}`.mapWith(c)]),
);

/** What a ticket asks of people: over once anyone did it, for everyone who was asked */
const TICKET_ASKS = [
  'round_needs_help',
  'round_delivered',
  'merge_review',
  'approval_waiting',
  'release_relay',
  'retest_ready',
] as const;
/** Asked of the reporter: open until answered, or until nothing needs asking (closeInfoRequestsTx) */
type TicketAsk = (typeof TICKET_ASKS)[number] | 'info_requested';

/**
 * What these notices about a ticket asked for is done, whoever did it: they are read for everyone who
 * was asked and leave 「待我处理」 (06 §3.7 D10). `about`: only the ones about this step or MR (the part
 * of the dedupe key after the event); without `events`, all the ticket asks.
 */
export async function settleTicketNotices(
  tx: Tx,
  ctx: ActorCtx,
  ticketId: string,
  o: { events?: readonly TicketAsk[]; about?: string } = {},
) {
  await settle(tx, ctx, 'ticket', ticketId, o.events ?? TICKET_ASKS, o.about);
}

/** What a request asks of people (06 §16.20.1 第 36、38 条); over the same way. */
const REQUEST_ASKS = ['request_asking', 'request_handed_over'] as const;
export const settleRequestNotices = (tx: Tx, ctx: ActorCtx, requestId: string) =>
  settle(tx, ctx, 'request', requestId, REQUEST_ASKS);

/** 没额度了要人去充值（credit-notice.ts）：充上了就办完了 */
export const settleModelNotices = (tx: Tx, ctx: ActorCtx) =>
  settle(tx, ctx, 'model', ctx.workspaceId, ['model_no_credit']);

/** 「你教的那句被换掉了」：新的那条撤销了、旧的接着用，这条通知就不用看了 */
export const settleLessonNotices = (tx: Tx, ctx: ActorCtx, lessonId: string) =>
  settle(tx, ctx, 'shared_lesson', lessonId, ['lesson_replaced']);

async function settle(
  tx: Tx,
  ctx: ActorCtx,
  refType: string,
  refId: string,
  events: readonly string[],
  about?: string,
) {
  // other people's notices are not readable here (RLS): the function marks them and hands them back
  const rows = await tx
    .select(noticeColumns)
    .from(
      sql`app_settle_notices(${refType}, ${refId}::uuid, ${sql.param([...events])}::text[], ${about ?? null}::text) as notifications`,
    );
  for (const n of rows as (typeof notifications.$inferSelect)[]) {
    await recordWritten(tx, ctx, notifications, n, 'update');
    await publish(tx, ctx, {
      entity: 'notification',
      entityId: n.id,
      op: 'upsert',
      rev: n.rev,
      row: toWire(n) as unknown as Record<string, unknown>,
      recipientUserId: n.userId,
    });
  }
}

/** 标成已读：一条（同一阵里合成一条的一起），或者没读的全部 */
export async function readNotices(tx: Tx, ctx: ActorCtx, userId: string, one: Notice | null) {
  const rows = await tx
    .select()
    .from(notifications)
    .where(
      !one
        ? and(isNull(notifications.readAt), isNull(notifications.deletedAt))
        : one.burstKey
          ? eq(notifications.burstKey, one.burstKey)
          : eq(notifications.id, one.id),
    );
  await markRead(tx, ctx, userId, rows);
  return rows.length;
}
export type Notice = typeof notifications.$inferSelect;

/** 页面给编号；人和 AI 说的是标题，在最近没读的里面找 */
export async function noticeNamed(tx: Tx, said: string): Promise<Notice> {
  if (/^[0-9a-f-]{36}$/i.test(said)) {
    const [n] = await tx.select().from(notifications).where(eq(notifications.id, said));
    if (!n) throw new ApiFailure(404, 'notification.not_found');
    return n;
  }
  const unread = await tx
    .select()
    .from(notifications)
    .where(
      and(
        isNull(notifications.readAt),
        isNull(notifications.deletedAt),
        // 合成一条的只算打头的那条
        or(isNull(notifications.burstKey), notifications.burstHead),
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(200);
  return namedIn(
    unread.map((n) => ({ ...n, name: n.title })),
    said,
    'notification.named',
  );
}

/** 「发条测试通知」: a notice to oneself that pops up whatever the switches say. */
export const sendTestNotification = (tx: Tx, ctx: ActorCtx, userId: string) =>
  notify(tx, ctx, userId, {
    eventType: 'notify_test',
    dedupeKey: `notify_test:${crypto.randomUUID()}`,
    title: tr('notify.test.title'),
    body: tr('notify.test.body'),
    alwaysPush: true,
  });

// ---------- 设置 → 通知 ----------

interface KindRow {
  key: string;
  source: 'core' | 'plugin';
  name: string | null;
  hint: string | null;
  locked: boolean;
  desktop: boolean;
  mobile: boolean;
}

/** Core kinds, then those of enabled plugins and of connectors in use in the workspace (06 §12). */
async function kindsOf(tx: Tx, reg: ConnectorRegistry): Promise<KindRow[]> {
  const out: KindRow[] = NOTIFY_KINDS.map((k) => ({
    key: k.key,
    source: 'core',
    name: null,
    hint: null,
    locked: !!k.locked,
    desktop: k.desktop,
    mobile: k.mobile,
  }));
  const enabled = await tx
    .selectDistinct({ pluginId: connectors.pluginId })
    .from(connectors)
    .where(and(eq(connectors.status, 'enabled'), isNull(connectors.deletedAt)))
    .orderBy(connectors.pluginId);
  for (const { pluginId } of enabled)
    for (const k of reg.get(pluginId)?.manifest.notifyKinds ?? [])
      out.push({
        key: `ext:${pluginId}:${k.key}`,
        source: 'plugin',
        name: k.name,
        hint: k.hint,
        locked: !!k.locked,
        desktop: k.desktop ?? true,
        mobile: k.mobile ?? true,
      });
  for (const m of await moduleRows(tx))
    if (m.status === 'enabled')
      for (const k of manifestOf(m).notify_kinds ?? [])
        out.push({
          key: pluginEventType(m.moduleId, k.key),
          source: 'plugin',
          name: k.name,
          hint: k.hint,
          locked: false,
          desktop: k.desktop ?? true,
          mobile: k.mobile ?? true,
        });
  return out;
}

function view(p: Prefs, kinds: KindRow[]): NotifySettingsView {
  return {
    timezone: p.timezone,
    dnd_enabled: p.dndEnabled,
    dnd_start: p.dndStart,
    dnd_end: p.dndEnd,
    digest_hour: p.digestHour,
    burst_window_sec: p.burstWindowSec,
    kinds: kinds.map((k): NotifyKindSetting => ({
      ...k,
      desktop: k.locked || (p.kinds[k.key]?.desktop ?? k.desktop),
      mobile: k.locked || (p.kinds[k.key]?.mobile ?? k.mobile),
    })),
  };
}

export async function notifySettingsOf(tx: Tx, reg: ConnectorRegistry, userId: string) {
  return view(await prefsOf(tx, userId), await kindsOf(tx, reg));
}

/** 通知叫什么：自带的在词条里，插件的它自己写着 */
export const kindName = (k: Pick<NotifyKindSetting, 'key' | 'name'>) =>
  k.name ?? tr(`notify.kind.${k.key}.name`);

/** 改完会是什么样；做不成的抛出原因。哪类通知，页面给它的编号，人说的是名字 */
export async function plannedNotify(
  tx: Tx,
  reg: ConnectorRegistry,
  userId: string,
  req: UpdateNotifySettings,
) {
  const p = await prefsOf(tx, userId);
  const kinds = await kindsOf(tx, reg);
  if (req.timezone !== undefined && !validZone(req.timezone))
    throw new ApiFailure(400, 'notify.bad_timezone');
  const next = structuredClone(p.kinds);
  for (const k of req.kinds ?? []) {
    const known =
      kinds.find((x) => x.key === k.key) ??
      namedIn(
        kinds.map((x) => ({ ...x, id: x.key, name: kindName(x) })),
        k.key,
        'notify.kind',
      );
    if (known.locked && (k.desktop === false || k.mobile === false))
      throw new ApiFailure(409, 'notify.kind_locked', { key: known.key });
    next[known.key] = {
      ...next[known.key],
      ...(k.desktop === undefined ? {} : { desktop: k.desktop }),
      ...(k.mobile === undefined ? {} : { mobile: k.mobile }),
    };
  }
  const after = {
    ...p,
    timezone: req.timezone ?? p.timezone,
    dndEnabled: req.dnd_enabled ?? p.dndEnabled,
    dndStart: req.dnd_start ?? p.dndStart,
    dndEnd: req.dnd_end ?? p.dndEnd,
    digestHour: req.digest_hour ?? p.digestHour,
    burstWindowSec: req.burst_window_sec ?? p.burstWindowSec,
    kinds: next,
  };
  return { now: view(p, kinds), after: view(after, kinds), next };
}

/** 第一次改之前先有一行推荐的默认值，撤回时写回它 */
export async function ensureNotifySettings(tx: Tx, ctx: ActorCtx, userId: string) {
  const { rowId } = await prefsOf(tx, userId);
  return rowId ?? (await insertRow(tx, ctx, notifySettings, { userId })).id;
}

/** Only the person changes their own settings; a locked kind cannot be switched off. */
export async function updateNotifySettings(
  tx: Tx,
  ctx: ActorCtx,
  reg: ConnectorRegistry,
  userId: string,
  req: UpdateNotifySettings,
) {
  const { next } = await plannedNotify(tx, reg, userId, req);
  await updateRow(tx, ctx, notifySettings, await ensureNotifySettings(tx, ctx, userId), {
    ...(req.timezone === undefined ? {} : { timezone: req.timezone }),
    ...(req.dnd_enabled === undefined ? {} : { dndEnabled: req.dnd_enabled }),
    ...(req.dnd_start === undefined ? {} : { dndStart: req.dnd_start }),
    ...(req.dnd_end === undefined ? {} : { dndEnd: req.dnd_end }),
    ...(req.digest_hour === undefined ? {} : { digestHour: req.digest_hour }),
    ...(req.burst_window_sec === undefined ? {} : { burstWindowSec: req.burst_window_sec }),
    kinds: next,
  });
}
