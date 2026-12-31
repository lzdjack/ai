// Scenario test of notifications (docs/06 §2.8, §3.7 D10; 07 P10 「通知不重复轰炸」): a burst of
// failures on one ticket is one entry that pops up once, the next window pops up again, reading the
// entry on one device clears it everywhere; do-not-disturb holds ordinary notices back, critical ones
// go through, and one summary pops up when the quiet hours end; the switches per kind, locked kinds,
// and a plugin's kinds appearing while one of its connectors is enabled.
import type {
  CodeSourceConnector,
  NotificationList,
  NotifySettingsView,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { changeStream, connectors, notifications, workItems } from '../src/db/schema/index.ts';
import { findUnmatchedProbes, insertRow, updateRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import {
  NOTIFY_DIGEST,
  notify,
  runNotifyDigests,
  settleTicketNotices,
  type NotifySpec,
} from '../src/service/notify-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

// a plugin with a kind of its own (an emergency rollback, say): shown while its connector is enabled
const rollback: CodeSourceConnector = {
  manifest: {
    id: 'plugin-rollback',
    name: 'Rollback',
    category: 'release',
    configSchema: {} as never,
    authSchema: {} as never,
    notifyKinds: [{ key: 'result', name: '紧急回滚结果', hint: '回滚结果同步', locked: true }],
  },
  verify: async () => {
    throw new Error('unused');
  },
  listRepos: async () => [],
} as unknown as CodeSourceConnector;

let t: TestDb;
let db: Db;
let A: Space;
let token = '';
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
const WINDOW = 300_000;

const asOwner = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, fn);
const tell = (n: NotifySpec) => asOwner((tx, ctx) => notify(tx, ctx, A.userId, n));

async function call(method: 'GET' | 'POST' | 'PUT', url: string, body?: object) {
  const res = await server.inject({
    method,
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    ...(body ? { payload: body } : {}),
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}
const list = async () => (await call('GET', '/notifications')).body as unknown as NotificationList;
const settingsView = async () =>
  (await call('GET', '/notify-settings')).body as unknown as NotifySettingsView;

/** What the owner's devices got over the change stream for notices of this event type. */
const pushed = (eventType: string) =>
  asOwner(async (tx) =>
    (
      await tx
        .select({ row: changeStream.row })
        .from(changeStream)
        .where(eq(changeStream.entity, 'notification'))
        .orderBy(asc(changeStream.createdAt))
    )
      .map(
        (c) => c.row as { event_type: string; push: boolean; read_at: string | null; rev: number },
      )
      .filter((r) => r.event_type === eventType),
  );

// on the fake clock a second apart, so "newest first" does not depend on two writes landing in the
// same millisecond
const failed = async (ticket: string, n: number, severity: 'normal' | 'critical' = 'normal') => {
  if (vi.isFakeTimers()) vi.setSystemTime(Date.now() + 1000);
  await tell({
    eventType: 'delivery_failed',
    dedupeKey: `delivery_failed:${ticket}:${n}`,
    refType: 'ticket',
    refId: ticket,
    title: `TK-1 发布流程有一步失败（第 ${n} 次）`,
    body: `exit ${n}`,
    severity,
  });
};

/** HH:MM in a time zone, `offset` minutes from now. */
function clock(tz: string, offset: number) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(Date.now() + offset * 60_000));
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  A = await seedSpace(db, 'nt-a');
  token = signAccessToken(settings, A.userId);
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(new Map([['plugin-rollback', rollback]])),
  });
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('通知防轰炸（P10c）', () => {
  it('同一张单短时间连续报错原地合并、端外只推一次，过了时间窗再推；读一条整组消退', async () => {
    // the clock starts at the beginning of a window, so the burst does not straddle two (in the
    // past: the later tests' notices are the newest)
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(Math.floor(Date.now() / WINDOW) * WINDOW - 3 * WINDOW + 1000);
    const ticket = crypto.randomUUID();
    const other = crypto.randomUUID();

    for (const n of [1, 2, 3]) await failed(ticket, n);
    // the same notice written twice (a retried step) is still one
    await failed(ticket, 3);
    await failed(other, 1);
    // a production failure in the same minutes does not hide in the ordinary burst
    await failed(ticket, 4, 'critical');

    let l = await list();
    expect(l.items.map((i) => [i.ref_id, i.count, i.severity, i.read_at])).toEqual([
      [ticket, 1, 'critical', null],
      [other, 1, 'normal', null],
      [ticket, 3, 'normal', null],
    ]);
    // the merged entry shows the latest of its notices
    expect(l.items[2]).toMatchObject({ body: 'exit 3', kind: 'release_failed' });
    expect(l).toMatchObject({ unread: 3, burst_window_sec: 300 });
    // outside the app: the first of the burst, the other ticket, the critical one
    expect((await pushed('delivery_failed')).map((r) => r.push)).toEqual([
      true,
      false,
      false,
      true,
      true,
    ]);

    // the window passed: the next failure is a new entry and pops up again
    vi.setSystemTime(Date.now() + WINDOW);
    await failed(ticket, 5);
    l = await list();
    expect(l.items[0]).toMatchObject({ ref_id: ticket, count: 1, body: 'exit 5' });
    expect((await pushed('delivery_failed')).at(-1)?.push).toBe(true);

    // read on one device: the whole burst is read, and every device gets each change
    const burst = l.items.find((i) => i.count === 3)!;
    expect((await call('POST', `/notifications/${burst.id}/read`)).status).toBe(200);
    l = await list();
    expect(l.items.find((i) => i.count === 3)?.read_at).not.toBeNull();
    expect(l.unread).toBe(3);
    const reads = (await pushed('delivery_failed')).filter((r) => r.read_at);
    expect(reads).toHaveLength(3);
    expect(reads.every((r) => r.rev === 1)).toBe(true);

    expect((await call('POST', '/notifications/read-all')).status).toBe(200);
    l = await list();
    expect(l.unread).toBe(0);
    expect(l.items.every((i) => i.read_at)).toBe(true);
  });

  it('免打扰：普通通知只进铃铛不弹，严重事件穿透；结束时弹一条汇总', async () => {
    // quiet hours around now, in the person's own time zone (not the server's)
    const tz = 'America/New_York';
    const put = await call('PUT', '/notify-settings', {
      timezone: tz,
      dnd_enabled: true,
      dnd_start: clock(tz, -60),
      dnd_end: clock(tz, 60),
    });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ timezone: tz, dnd_enabled: true });

    const ticket = crypto.randomUUID();
    await tell({
      eventType: 'ticket_assigned',
      dedupeKey: `ticket_assigned:${ticket}`,
      refType: 'ticket',
      refId: ticket,
      title: '接到新单 TK-2',
    });
    await tell({
      eventType: 'retest_passed',
      dedupeKey: `retest_passed:${ticket}`,
      refType: 'ticket',
      refId: ticket,
      title: 'TK-2 复测通过',
    });
    // a P1 ticket blocked, a production release failed: through
    await tell({
      eventType: 'round_needs_help',
      dedupeKey: `round_needs_help:${ticket}`,
      refType: 'ticket',
      refId: ticket,
      title: 'TK-2 需要协助',
      severity: 'critical',
    });
    await failed(ticket, 1, 'critical');

    expect((await pushed('ticket_assigned')).map((r) => r.push)).toEqual([false]);
    expect((await pushed('retest_passed')).map((r) => r.push)).toEqual([false]);
    expect((await pushed('round_needs_help')).map((r) => r.push)).toEqual([true]);
    expect((await pushed('delivery_failed')).at(-1)?.push).toBe(true);
    // all four are in the drawer, unread
    const l = await list();
    expect(l.items.slice(0, 4).every((i) => !i.read_at)).toBe(true);
    expect(l.unread_actionable).toBe(1);

    // one summary waits for the end of the quiet hours, counting what was held back
    const [digest] = await asOwner((tx) =>
      tx
        .select()
        .from(workItems)
        .where(and(eq(workItems.kind, NOTIFY_DIGEST), eq(workItems.status, 'queued'))),
    );
    expect(digest?.payload).toEqual({ user_id: A.userId, count: 2 });
    const due = digest!.runAfter.getTime() - Date.now();
    expect(due).toBeGreaterThan(55 * 60_000);
    expect(due).toBeLessThanOrEqual(61 * 60_000);

    // the hour passes: the summary pops up once
    await asOwner((tx) =>
      tx
        .update(workItems)
        .set({ runAfter: sql`now()` })
        .where(eq(workItems.id, digest!.id)),
    );
    await runNotifyDigests(db, 'test');
    await runNotifyDigests(db, 'test');
    const sum = await pushed('dnd_digest');
    expect(sum).toHaveLength(1);
    expect(sum[0]).toMatchObject({ push: true });
    expect((await list()).items[0]?.title).toContain('2');

    await call('PUT', '/notify-settings', { dnd_enabled: false });
  });

  it('通知设置：按类别开关、锁定的关不掉、插件的类别随连接器启用出现', async () => {
    let v = await settingsView();
    expect(v.kinds.map((k) => k.key)).toEqual([
      'new_ticket',
      'bot_asks',
      'review',
      'retest',
      'test_result',
      'release_failed',
      'platform_confirm',
      'ai_routine',
      'ai_approval',
      'ai_proactive',
      'team_agent',
      'info_request',
    ]);
    expect(v.kinds.find((k) => k.key === 'release_failed')).toMatchObject({
      locked: true,
      desktop: true,
      mobile: true,
    });
    // recommended defaults
    expect(v.kinds.find((k) => k.key === 'test_result')).toMatchObject({ mobile: false });
    expect(v).toMatchObject({ digest_hour: 18, burst_window_sec: 300 });

    // a kind switched off on the desktop: still in the drawer, never pops up, nothing to summarise
    v = (await call('PUT', '/notify-settings', { kinds: [{ key: 'new_ticket', desktop: false }] }))
      .body as unknown as NotifySettingsView;
    expect(v.kinds.find((k) => k.key === 'new_ticket')).toMatchObject({
      desktop: false,
      mobile: true,
    });
    const ticket = crypto.randomUUID();
    await tell({
      eventType: 'ticket_assigned',
      dedupeKey: `ticket_assigned:${ticket}`,
      refType: 'ticket',
      refId: ticket,
      title: '接到新单 TK-3',
    });
    expect((await pushed('ticket_assigned')).at(-1)).toMatchObject({ push: false });
    expect((await list()).items[0]).toMatchObject({ title: '接到新单 TK-3', read_at: null });

    // locked kinds stay on; unknown kinds and zones are refused
    expect(
      await call('PUT', '/notify-settings', { kinds: [{ key: 'release_failed', desktop: false }] }),
    ).toMatchObject({ status: 409, body: { code: 'notify.kind_locked' } });
    expect(
      await call('PUT', '/notify-settings', { kinds: [{ key: 'ext:nobody:x', desktop: false }] }),
    ).toMatchObject({ status: 404, body: { code: 'notify.kind_not_found' } });
    expect(await call('PUT', '/notify-settings', { timezone: 'Mars/Base' })).toMatchObject({
      status: 400,
      body: { code: 'notify.bad_timezone' },
    });
    expect(
      (await call('PUT', '/notify-settings', { burst_window_sec: 600, digest_hour: 9 })).body,
    ).toMatchObject({ burst_window_sec: 600, digest_hour: 9 });

    // a plugin's kind shows while one of its connectors is enabled, locked as it declares
    const id = await asOwner(
      async (tx, ctx) =>
        (
          await insertRow(tx, ctx, connectors, {
            name: 'Rollback',
            pluginId: 'plugin-rollback',
            category: 'release',
          })
        ).id,
    );
    v = await settingsView();
    expect(v.kinds.at(-1)).toEqual({
      key: 'ext:plugin-rollback:result',
      source: 'plugin',
      name: '紧急回滚结果',
      hint: '回滚结果同步',
      locked: true,
      desktop: true,
      mobile: true,
    });
    await asOwner((tx, ctx) => updateRow(tx, ctx, connectors, id, { status: 'disabled' }));
    expect((await settingsView()).kinds.some((k) => k.source === 'plugin')).toBe(false);

    // 「发条测试通知」 pops up whatever the switches say
    expect((await call('POST', '/notifications/test')).status).toBe(200);
    expect((await pushed('notify_test')).map((r) => r.push)).toEqual([true]);
  });

  it('一件事办完：问过的人都标成已读，不管是谁办的；同一张单别的事、别的单不动', async () => {
    const other = (await seedSpace(db, 'nt-c')).userId;
    const [ticket, elsewhere] = [crypto.randomUUID(), crypto.randomUUID()];
    const ask = (userId: string, eventType: string, about: string, refId = ticket) =>
      asOwner((tx, ctx) =>
        notify(tx, ctx, userId, {
          eventType,
          dedupeKey: `${eventType}:${about}:${userId}`,
          refType: 'ticket',
          refId,
          title: eventType,
        }),
      );
    for (const u of [A.userId, other]) {
      await ask(u, 'merge_review', 'mr-1');
      await ask(u, 'merge_review', 'mr-2');
      await ask(u, 'retest_ready', 'rt-1');
      await ask(u, 'merge_review', 'mr-3', elsewhere);
    }
    const su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    const left = async () =>
      (
        await su.query<{ k: string }>(
          `select split_part(dedupe_key, ':', 2) || (case when user_id = $3 then ' me' else ' other' end) as k
             from notifications where ref_id in ($1, $2) and read_at is null order by 1`,
          [ticket, elsewhere, A.userId],
        )
      ).rows.map((r) => r.k);
    const before = (await list()).unread_actionable;
    await asOwner((tx, ctx) =>
      settleTicketNotices(tx, ctx, ticket, { events: ['merge_review'], about: 'mr-1' }),
    );
    expect(await left()).toEqual(
      ['mr-2', 'mr-3', 'rt-1'].flatMap((k) => [`${k} me`, `${k} other`]),
    );
    expect((await list()).unread_actionable).toBe(before - 1);
    // every row it touched is on record, and the other person's devices hear of theirs
    expect(await asOwner((tx) => findUnmatchedProbes(tx))).toEqual([]);
    const { rows: heard } = await su.query(
      `select 1 from change_stream where entity = 'notification' and recipient_user_id = $1
         and row->>'ref_id' = $2 and row->>'read_at' is not null`,
      [other, ticket],
    );
    expect(heard).toHaveLength(1);

    await asOwner((tx, ctx) => settleTicketNotices(tx, ctx, ticket));
    expect(await left()).toEqual(['mr-3 me', 'mr-3 other']);
    await su.end();
  });

  it('别人看不到我的通知', async () => {
    const B = await seedSpace(db, 'nt-b');
    const res = await server.inject({
      method: 'GET',
      url: `/v1/workspaces/${A.workspaceId}/notifications`,
      headers: { authorization: `Bearer ${signAccessToken(settings, B.userId)}` },
    });
    expect(res.statusCode).toBe(404);
    const theirs = await withWorkspaceTx(
      db,
      { userId: B.userId, workspaceId: B.workspaceId },
      (tx) => tx.select().from(notifications),
    );
    expect(theirs).toEqual([]);
  });
});
