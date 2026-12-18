// 「动态」收件箱与主动检查（docs/06 §16.2 D13，AC7d）：
// 1. 默认关闭，按个人隔离；管理员可配 ops_health，普通成员无权开启。
// 2. 四项只读检查（超时待审核、修复卡住/需要协助、发布待复测/停滞、采集与执行器异常）按本人权限实查拼卡，一切正常不发动态不推送。
// 3. 24 小时指纹去重与「暂时忽略」、60 秒手动检查冷却、已读与定时未看次数双向同步。
// 4. 免打扰时段内发现静默进「动态」不推通知，免打扰结束后由 notify_digest 汇总推送一条。
// 5. 连续达到未看上限自动暂停，成员离开空间自动停用。
import type {
  AiFeedItem,
  AiFeedList,
  AiProactiveConfig,
  NotificationList,
  RunAiProactiveResponse,
} from '@cloudcraft/core-protocol';
import { and, asc, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import {
  aiAgentProfiles,
  aiDurableSessions,
  aiSessions,
  aiTasks,
  changeStream,
  collectRuns,
  connectors,
  environments,
  releaseTasks,
  repos,
  roleBindings,
  roles,
  rounds,
  scheduleFires,
  schedules,
  testRecords,
  ticketAssignees,
  tickets,
  users,
  workspaceMembers,
} from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { recordRoutineFeedTx } from '../../src/service/ai-feed-service.ts';
import { PROACTIVE, runProactiveChecks } from '../../src/service/ai-proactive-service.ts';
import { seenRoutine } from '../../src/service/ai-routine-service.ts';
import { NOTIFY_DIGEST, runNotifyDigests } from '../../src/service/notify-service.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testAccounts, testSources, type Space } from '../fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let A: Space;
let memberId: string;
let ownerToken = '';
let memberToken = '';
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
const UNSEEN_PAUSE = 2;

const asOwner = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, fn);

async function api<T = Record<string, unknown>>(
  tok: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  body?: object,
) {
  const res = await server.inject({
    method,
    url: `/v1/workspaces/${A.workspaceId}${path}`,
    ...(body ? { payload: body } : {}),
    headers: { authorization: `Bearer ${tok}` },
  });
  return { status: res.statusCode, body: res.json() as T };
}

function clock(tz: string, offsetMinutes: number) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(Date.now() + offsetMinutes * 60_000));
}

async function clearManualCooldown(userId: string) {
  await su.query('update ai_proactive_configs set manual_checked_at = null where user_id = $1', [
    userId,
  ]);
}

async function dueProactive(userId: string) {
  await su.query(
    `update ai_proactive_configs set next_check_at = now() - interval '1 minute' where workspace_id = $1 and user_id = $2`,
    [A.workspaceId, userId],
  );
  await su.query(
    `update work_items set run_after = now() - interval '1 minute' where workspace_id = $1 and kind = $2 and status = 'queued'`,
    [A.workspaceId, PROACTIVE],
  );
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  A = await seedSpace(db, 'feed-a');
  ownerToken = signAccessToken(settings, A.userId);

  // 加一个没有管理权限的普通成员（developer 角色，仅能看已授权项目，无 workspace:manage / connectors:manage）
  const [mUser] = await db.orm
    .insert(users)
    .values({ email: 'feed-dev@test.local', displayName: '普通开发' })
    .returning();
  memberId = mUser!.id;
  memberToken = signAccessToken(settings, memberId);
  await asOwner(async (tx, ctx) => {
    await insertRow(tx, ctx, workspaceMembers, {
      userId: memberId,
      status: 'active',
    });
    const [devRole] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.workspaceId, A.workspaceId), eq(roles.key, 'member')));
    await insertRow(tx, ctx, roleBindings, {
      userId: memberId,
      roleId: devRole!.id,
      scopeType: 'workspace',
    });
  });

  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
    proactive: { unseenPause: UNSEEN_PAUSE },
  });
});

afterAll(async () => {
  if (server) await server.close();
  await db.pool.end();
  await su.end();
  await t.drop();
});

describe('AC7d 动态收件箱与主动检查', () => {
  it('默认关闭，按个人权限区分管理员专属检查，一切正常时不写动态不推送', async () => {
    const ownerFeed = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed');
    expect(ownerFeed.status).toBe(200);
    expect(ownerFeed.body.items).toEqual([]);
    expect(ownerFeed.body.unread_count).toBe(0);
    expect(ownerFeed.body.proactive.enabled).toBe(false);
    expect(ownerFeed.body.proactive.can_ops_health).toBe(true);
    expect(ownerFeed.body.proactive.checks).toEqual([
      'stale_reviews',
      'stuck_tasks',
      'pending_releases',
    ]);
    expect(ownerFeed.body.proactive.interval_kind).toBe('2h');
    expect(ownerFeed.body.proactive.stale_hours).toBe(24);

    // 普通成员看不到 ops_health，即使提交也会被过滤
    const devCfg = await api<AiProactiveConfig>(memberToken, 'PATCH', '/ai/proactive', {
      checks: ['stale_reviews', 'ops_health'],
      interval_kind: '4h',
      stale_hours: 12,
    });
    expect(devCfg.status).toBe(200);
    expect(devCfg.body.can_ops_health).toBe(false);
    expect(devCfg.body.checks).toEqual(['stale_reviews']);
    expect(devCfg.body.interval_kind).toBe('4h');
    expect(devCfg.body.stale_hours).toBe(12);

    // 非法超时阈值直接拒绝
    const bad = await api(ownerToken, 'PATCH', '/ai/proactive', { stale_hours: 7 });
    expect(bad.status).toBe(400);

    // 一切正常时立即检查：零发现、零动态、零通知，并触发 60 秒冷却
    const run = await api<RunAiProactiveResponse>(ownerToken, 'POST', '/ai/proactive/run');
    expect(run.status).toBe(200);
    expect(run.body.findings).toBe(0);
    expect(run.body.created).toBe(0);
    expect(run.body.config.last_summary?.ok).toBe(true);
    expect(run.body.config.last_checked_at).toBeTruthy();

    const again = await api(ownerToken, 'POST', '/ai/proactive/run');
    expect(again.status).toBe(429);

    const after = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed');
    expect(after.body.items).toEqual([]);
    const notices = await api<NotificationList>(ownerToken, 'GET', '/notifications');
    expect(notices.body.items).toEqual([]);
  });

  it('四项只读检查准确命中并生成结果卡，支持 24h 去重、暂时忽略与跨成员隔离', async () => {
    // 1. 超时待审核（P1 超 30h）+ 未超阈值待审核（2h）
    // 2. 修复卡住（needs_help 工单 + 超 3h 无进展活跃任务）
    // 3. 发布待复测超时（30h）+ 失败发布
    // 4. 采集连续 3 次失败 + pending 工单且无在线团队执行器
    const ids = await asOwner(async (tx, ctx) => {
      const staleTk = await insertRow(tx, ctx, tickets, {
        projectId: A.projectId,
        seqNo: 101,
        title: '超时待审核工单',
        priority: 'P1',
        status: 'in_review',
        currentRound: 1,
        createdBy: A.userId,
      });
      await insertRow(tx, ctx, ticketAssignees, {
        projectId: A.projectId,
        ticketId: staleTk.id,
        userId: A.userId,
      });
      const staleRound = await insertRow(tx, ctx, rounds, {
        projectId: A.projectId,
        ticketId: staleTk.id,
        roundNo: 1,
        status: 'delivered',
      });

      const freshTk = await insertRow(tx, ctx, tickets, {
        projectId: A.projectId,
        seqNo: 102,
        title: '刚交付待审核工单',
        priority: 'P2',
        status: 'in_review',
        currentRound: 1,
        createdBy: A.userId,
      });
      await insertRow(tx, ctx, rounds, {
        projectId: A.projectId,
        ticketId: freshTk.id,
        roundNo: 1,
        status: 'delivered',
      });

      const helpTk = await insertRow(tx, ctx, tickets, {
        projectId: A.projectId,
        seqNo: 103,
        title: '需要协助的工单',
        priority: 'P2',
        status: 'needs_help',
        currentRound: 1,
        createdBy: A.userId,
      });

      const pendingTk = await insertRow(tx, ctx, tickets, {
        projectId: A.projectId,
        seqNo: 104,
        title: '排队等待执行器的工单',
        priority: 'P2',
        status: 'pending',
        createdBy: A.userId,
      });

      const [prof] = await tx
        .insert(aiAgentProfiles)
        .values({
          workspaceId: A.workspaceId,
          kind: 'personal',
          userId: A.userId,
          displayName: 'AI 同事',
        })
        .onConflictDoNothing()
        .returning();
      const profileId =
        prof?.id ??
        (
          await tx
            .select({ id: aiAgentProfiles.id })
            .from(aiAgentProfiles)
            .where(eq(aiAgentProfiles.userId, A.userId))
        )[0]!.id;
      const [dur] = await tx
        .insert(aiDurableSessions)
        .values({ workspaceId: A.workspaceId, ownerUserId: A.userId })
        .returning();
      const [sess] = await tx
        .insert(aiSessions)
        .values({
          workspaceId: A.workspaceId,
          durableSessionId: dur!.id,
          ownerUserId: A.userId,
          agentProfileId: profileId,
          kind: 'task',
          title: 'R-112 审批单加导出',
        })
        .returning();
      const [task] = await tx
        .insert(aiTasks)
        .values({
          workspaceId: A.workspaceId,
          ownerUserId: A.userId,
          sessionId: sess!.id,
          kind: 'code',
          status: 'active',
          workItemKind: 'none',
          lastActivityAt: new Date(Date.now() - 4 * 3_600_000),
        })
        .returning();

      const conn = await insertRow(tx, ctx, connectors, {
        pluginId: 'test-intake',
        category: 'ticket_source',
        name: 'Tita 测试来源',
        status: 'enabled',
      });
      for (let i = 0; i < 3; i++) {
        await insertRow(tx, ctx, collectRuns, {
          connectorId: conn.id,
          startedAt: new Date(Date.now() - (i + 1) * 60_000),
          finishedAt: new Date(Date.now() - (i + 1) * 60_000 + 5_000),
          ok: false,
          error: 'token expired',
        });
      }

      const repo = await insertRow(tx, ctx, repos, {
        sourceType: 'connector',
        connectorId: conn.id,
        path: 'team/approval-web',
        cloneUrl: 'https://git.test/team/approval-web.git',
        defaultBranch: 'main',
      });
      const env = await insertRow(tx, ctx, environments, {
        projectId: A.projectId,
        envCode: 'test',
        name: '测试环境',
        envTier: 'test_gate',
        entryUrl: 'https://test.local',
      });
      const relRetest = await insertRow(tx, ctx, releaseTasks, {
        projectId: A.projectId,
        seqNo: 201,
        ticketId: staleTk.id,
        roundId: staleRound.id,
        repoId: repo.id,
        environmentId: env.id,
        sourceBranch: 'fix/m-101',
        status: 'effective_pending_retest',
        triggeredBy: A.userId,
      });
      await insertRow(tx, ctx, testRecords, {
        projectId: A.projectId,
        releaseTaskId: relRetest.id,
        testerId: A.userId,
        result: 'pending',
      });
      const relFail = await insertRow(tx, ctx, releaseTasks, {
        projectId: A.projectId,
        seqNo: 202,
        ticketId: helpTk.id,
        roundId: staleRound.id,
        repoId: repo.id,
        environmentId: env.id,
        sourceBranch: 'fix/m-103',
        status: 'failed',
        triggeredBy: A.userId,
      });

      return { staleTk, staleRound, helpTk, pendingTk, task, relRetest, relFail };
    });

    // 把超时对象的时间拨回 30 小时前
    await su.query(`update rounds set updated_at = now() - interval '30 hours' where id = $1`, [
      ids.staleRound.id,
    ]);
    await su.query(
      `update release_tasks set updated_at = now() - interval '30 hours' where id = $1`,
      [ids.relRetest.id],
    );

    // 管理员开启全部 4 项检查并立即运行
    await api(ownerToken, 'PATCH', '/ai/proactive', {
      checks: ['stale_reviews', 'stuck_tasks', 'pending_releases', 'ops_health'],
      stale_hours: 24,
    });
    await clearManualCooldown(A.userId);
    const run1 = await api<RunAiProactiveResponse>(ownerToken, 'POST', '/ai/proactive/run');
    expect(run1.status).toBe(200);
    expect(run1.body.findings).toBe(4);
    expect(run1.body.created).toBe(4);

    const feed = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed');
    expect(feed.body.unread_count).toBe(4);
    const keys = feed.body.items.map((x) => x.source_key).sort();
    expect(keys).toEqual(['ops_health', 'pending_releases', 'stale_reviews', 'stuck_tasks']);

    // 验证 stale_reviews 卡片只含超时单（M-101），不含未超时的 M-102
    const staleCard = feed.body.items.find((x) => x.source_key === 'stale_reviews')!;
    expect(staleCard.card).toBeTruthy();
    const cardJson = JSON.stringify(staleCard.card);
    expect(cardJson).toContain('M-101');
    expect(cardJson).not.toContain('M-102');

    // 普通成员完全看不到管理员的动态（严格 user_id 隔离）
    const devFeed = await api<AiFeedList>(memberToken, 'GET', '/ai/feed');
    expect(devFeed.body.items).toEqual([]);
    expect(devFeed.body.unread_count).toBe(0);

    // 24 小时内同样指纹再跑不重复生成动态
    await clearManualCooldown(A.userId);
    const run2 = await api<RunAiProactiveResponse>(ownerToken, 'POST', '/ai/proactive/run');
    expect(run2.body.findings).toBe(4);
    expect(run2.body.created).toBe(0);

    // 暂时忽略 stale_reviews：即使该条 created_at 超过 24 小时，仍在 dismissed_until 内也不再提醒
    const dis = await api<AiFeedItem>(ownerToken, 'POST', `/ai/feed/${staleCard.id}/dismiss`);
    expect(dis.status).toBe(200);
    expect(dis.body.read_at).toBeTruthy();
    expect(dis.body.dismissed_until).toBeTruthy();
    await su.query(
      `update ai_feed_items set created_at = now() - interval '25 hours' where id = $1`,
      [staleCard.id],
    );
    await clearManualCooldown(A.userId);
    const run3 = await api<RunAiProactiveResponse>(ownerToken, 'POST', '/ai/proactive/run');
    expect(run3.body.created).toBe(0);

    // 清理这些测试数据，避免影响后续用例
    await su.query(`delete from ai_feed_items where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from notifications where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from change_stream where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from test_records where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from release_tasks where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from collect_runs where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from ai_tasks where workspace_id = $1`, [A.workspaceId]);
    await su.query(`update tickets set status = 'done' where workspace_id = $1`, [A.workspaceId]);
  });

  it('免打扰时段内主动检查发现静默进动态不推送，免打扰结束后汇总推送一条', async () => {
    // 1. 设当前时刻处于个人免打扰时段内（前后各 30 分钟）
    const tz = 'UTC';
    const dndStart = clock(tz, -30);
    const dndEnd = clock(tz, 30);
    const put = await api(ownerToken, 'PUT', '/notify-settings', {
      timezone: tz,
      dnd_enabled: true,
      dnd_start: dndStart,
      dnd_end: dndEnd,
    });
    expect(put.status).toBe(200);

    // 2. 造两条可命中检查的异常（stale_reviews + stuck_tasks）
    const dndRoundId = await asOwner(async (tx, ctx) => {
      const tk1 = await insertRow(tx, ctx, tickets, {
        projectId: A.projectId,
        seqNo: 301,
        title: '免打扰时段超时待审单',
        priority: 'P1',
        status: 'in_review',
        currentRound: 1,
        createdBy: A.userId,
      });
      const r1 = await insertRow(tx, ctx, rounds, {
        projectId: A.projectId,
        ticketId: tk1.id,
        roundNo: 1,
        status: 'delivered',
      });
      await insertRow(tx, ctx, tickets, {
        projectId: A.projectId,
        seqNo: 302,
        title: '免打扰时段需要协助单',
        priority: 'P2',
        status: 'needs_help',
        currentRound: 1,
        createdBy: A.userId,
      });
      return r1.id;
    });
    await su.query(`update rounds set updated_at = now() - interval '30 hours' where id = $1`, [
      dndRoundId,
    ]);

    // 3. 开启主动检查（只勾前 2 项），让 cc-sys 到点执行
    const cfg = await api<AiProactiveConfig>(ownerToken, 'PATCH', '/ai/proactive', {
      enabled: true,
      checks: ['stale_reviews', 'stuck_tasks'],
      interval_kind: '2h',
      stale_hours: 24,
    });
    expect(cfg.status).toBe(200);
    expect(cfg.body.enabled).toBe(true);
    expect(cfg.body.dnd.enabled).toBe(true);

    await dueProactive(A.userId);
    await runProactiveChecks(db, { unseenPause: 10 }, 'test-dnd');

    // 动态收件箱已有 2 条未读发现（静默落箱）
    const feed = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed?filter=unread');
    expect(feed.body.unread_count).toBe(2);
    expect(feed.body.items).toHaveLength(2);

    // 免打扰时段内：两条 proactive_finding 通知的 push 均为 false（不弹窗、不推手机）
    const events = await asOwner(async (tx) =>
      (
        await tx
          .select({ row: changeStream.row })
          .from(changeStream)
          .where(eq(changeStream.entity, 'notification'))
          .orderBy(asc(changeStream.createdAt))
      ).map((c) => c.row as { event_type: string; push: boolean; title: string }),
    );
    const findings = events.filter((e) => e.event_type === 'proactive_finding');
    expect(findings).toHaveLength(2);
    expect(findings.every((e) => e.push === false)).toBe(true);
    expect(events.filter((e) => e.event_type === 'dnd_digest')).toHaveLength(0);

    // 汇总队列里累积了 count = 2 的单条待汇总项
    const { rows: digests } = await su.query<{ payload: { user_id: string; count: number } }>(
      `select payload from work_items where workspace_id = $1 and kind = $2 and status = 'queued'`,
      [A.workspaceId, NOTIFY_DIGEST],
    );
    expect(digests).toHaveLength(1);
    expect(digests[0]!.payload.count).toBe(2);

    // 4. 免打扰结束：让 digest work_item 到点，由 cc-sys 汇总推送唯一一条通知
    await su.query(
      `update work_items set run_after = now() - interval '1 second' where workspace_id = $1 and kind = $2 and status = 'queued'`,
      [A.workspaceId, NOTIFY_DIGEST],
    );
    await runNotifyDigests(db, 'test-dnd');

    const afterEvents = await asOwner(async (tx) =>
      (
        await tx
          .select({ row: changeStream.row })
          .from(changeStream)
          .where(eq(changeStream.entity, 'notification'))
          .orderBy(asc(changeStream.createdAt))
      ).map((c) => c.row as { event_type: string; push: boolean; title: string }),
    );
    const summaries = afterEvents.filter((e) => e.event_type === 'dnd_digest');
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.push).toBe(true);
    expect(summaries[0]!.title).toContain('2');

    // 关回免打扰并清理
    await api(ownerToken, 'PUT', '/notify-settings', { dnd_enabled: false });
    await su.query(`delete from ai_feed_items where workspace_id = $1`, [A.workspaceId]);
    await su.query(`update tickets set status = 'done' where workspace_id = $1`, [A.workspaceId]);
  });

  it('连续未看达到上限自动暂停、成员离开即停，且定时动态与未看次数双向同步', async () => {
    // 1. 连续未看自动暂停（UNSEEN_PAUSE = 2）：本次一次命中 2 条（stale_reviews + stuck_tasks）即触发自动暂停
    const pauseRoundId = await asOwner(async (tx, ctx) => {
      const tk1 = await insertRow(tx, ctx, tickets, {
        projectId: A.projectId,
        seqNo: 401,
        title: '自动暂停测试待审单',
        priority: 'P1',
        status: 'in_review',
        currentRound: 1,
        createdBy: A.userId,
      });
      const r1 = await insertRow(tx, ctx, rounds, {
        projectId: A.projectId,
        ticketId: tk1.id,
        roundNo: 1,
        status: 'delivered',
      });
      await insertRow(tx, ctx, tickets, {
        projectId: A.projectId,
        seqNo: 402,
        title: '自动暂停测试协助单',
        priority: 'P2',
        status: 'needs_help',
        currentRound: 1,
        createdBy: A.userId,
      });
      return r1.id;
    });
    await su.query(`update rounds set updated_at = now() - interval '30 hours' where id = $1`, [
      pauseRoundId,
    ]);

    await api(ownerToken, 'PATCH', '/ai/proactive', {
      enabled: false,
      checks: ['stale_reviews', 'stuck_tasks'],
    });
    await api(ownerToken, 'PATCH', '/ai/proactive', {
      enabled: true,
      checks: ['stale_reviews', 'stuck_tasks'],
    });
    await dueProactive(A.userId);
    await runProactiveChecks(db, { unseenPause: UNSEEN_PAUSE }, 'test-pause');

    const pausedCfg = await api<AiProactiveConfig>(ownerToken, 'GET', '/ai/proactive');
    expect(pausedCfg.body.enabled).toBe(false);
    expect(pausedCfg.body.pause_reason).toBe('unseen');

    const pausedFeed = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed?filter=proactive');
    expect(pausedFeed.body.items.some((x) => x.source_key === 'paused')).toBe(true);

    // 2. 定时结果进动态，且「动态」标记已读 / seenRoutine 双向同步 unseen_runs
    const schedId = await asOwner(async (tx) => {
      const [insertedProf] = await tx
        .insert(aiAgentProfiles)
        .values({
          workspaceId: A.workspaceId,
          kind: 'personal',
          userId: A.userId,
          displayName: 'AI 同事',
        })
        .onConflictDoNothing()
        .returning();
      const profileId =
        insertedProf?.id ??
        (
          await tx
            .select({ id: aiAgentProfiles.id })
            .from(aiAgentProfiles)
            .where(eq(aiAgentProfiles.userId, A.userId))
        )[0]!.id;
      const [dur] = await tx
        .insert(aiDurableSessions)
        .values({ workspaceId: A.workspaceId, ownerUserId: A.userId })
        .returning();
      const [sess] = await tx
        .insert(aiSessions)
        .values({
          workspaceId: A.workspaceId,
          durableSessionId: dur!.id,
          ownerUserId: A.userId,
          agentProfileId: profileId,
          kind: 'routine_run',
          title: '每天 09:00 早报',
        })
        .returning();
      const [sc] = await tx
        .insert(schedules)
        .values({
          workspaceId: A.workspaceId,
          ownerUserId: A.userId,
          agentProfileId: profileId,
          title: '每天 09:00 早报',
          prompt: '发早报',
          rule: { kind: 'daily', time: '09:00', timezone: 'Asia/Shanghai' },
          toolScope: ['find_tickets'],
          sessionId: sess!.id,
          unseenRuns: 2,
        })
        .returning();
      const [fire] = await tx
        .insert(scheduleFires)
        .values({
          workspaceId: A.workspaceId,
          scheduleId: sc!.id,
          plannedAt: new Date(),
          outcome: 'done',
          finishedAt: new Date(),
          result: { kind: 'text', text: '今天新进 3 张单，1 张待审。' },
        })
        .returning();
      await recordRoutineFeedTx(
        tx,
        { userId: A.userId, workspaceId: A.workspaceId },
        {
          scheduleId: sc!.id,
          fireId: fire!.id,
          title: sc!.title,
          outcome: 'done',
          reason: null,
          result: { kind: 'text', text: '今天新进 3 张单，1 张待审。' },
        },
      );
      return sc!.id;
    });

    const routineFeed = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed?filter=routine');
    expect(routineFeed.body.items).toHaveLength(1);
    expect(routineFeed.body.items[0]!.read_at).toBeNull();

    // 在动态里标已读 -> schedules.unseen_runs 清零
    await api(ownerToken, 'POST', `/ai/feed/${routineFeed.body.items[0]!.id}/read`);
    const [afterRead] = await asOwner((tx) =>
      tx.select({ unseen: schedules.unseenRuns }).from(schedules).where(eq(schedules.id, schedId)),
    );
    expect(afterRead!.unseen).toBe(0);

    // 反向：再写一条未读定时动态，调 seenRoutine -> 动态条也自动标为已读
    await asOwner(async (tx) => {
      const [fire2] = await tx
        .insert(scheduleFires)
        .values({
          workspaceId: A.workspaceId,
          scheduleId: schedId,
          plannedAt: new Date(Date.now() + 60_000),
          outcome: 'done',
          finishedAt: new Date(),
          result: { kind: 'text', text: '第二条早报。' },
        })
        .returning();
      await tx.update(schedules).set({ unseenRuns: 1 }).where(eq(schedules.id, schedId));
      await recordRoutineFeedTx(
        tx,
        { userId: A.userId, workspaceId: A.workspaceId },
        {
          scheduleId: schedId,
          fireId: fire2!.id,
          title: '每天 09:00 早报',
          outcome: 'done',
          reason: null,
          result: { kind: 'text', text: '第二条早报。' },
        },
      );
    });
    await seenRoutine(db, { userId: A.userId, workspaceId: A.workspaceId }, schedId);
    const routineAfterSeen = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed?filter=routine');
    expect(routineAfterSeen.body.items.every((x) => x.read_at !== null)).toBe(true);

    // 全部标为已读清零全部未读
    await api(ownerToken, 'POST', '/ai/feed/read-all');
    const allRead = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed');
    expect(allRead.body.unread_count).toBe(0);

    // 3. 成员离开空间（disabled）后主动检查到点即停（owner_left）
    await api(memberToken, 'PATCH', '/ai/proactive', { enabled: true });
    await su.query(
      `update workspace_members set status = 'disabled' where workspace_id = $1 and user_id = $2`,
      [A.workspaceId, memberId],
    );
    await dueProactive(memberId);
    await runProactiveChecks(db, { unseenPause: UNSEEN_PAUSE }, 'test-left');
    const { rows: leftCfg } = await su.query<{ enabled: boolean; pause_reason: string | null }>(
      `select enabled, pause_reason from ai_proactive_configs where workspace_id = $1 and user_id = $2`,
      [A.workspaceId, memberId],
    );
    expect(leftCfg[0]).toEqual({ enabled: false, pause_reason: 'owner_left' });
  });
});
