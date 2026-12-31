// 「动态」收件箱与主动检查（docs/06 §16.2 D13，AC7d）。主动检查是本人名下一条 kind = proactive 的定时：
// 1. 默认关，按个人隔离；采集与执行器异常只给管理员；定时页面看不到这条。
// 2. 代码按本人权限查四项（不调模型），只出数据；一切正常不叫醒 AI、不写动态、不推送。
// 3. 有新发现才叫醒 AI：照官方出卡 Skill 用 find_attention 看一遍、交一张卡进「动态」并通知；24 小时内同样的问题不再报，
//    「暂时忽略」的也不报；手动检查 60 秒冷却。
// 4. 免打扰时段内发现静默进「动态」，结束时汇总一条；连续没看自动暂停，主人离开就停；已读和没看的次数双向同步。
// 工作进程是正式代码，模型是假的（剧本写在定时的 prompt 里）。
import os from 'node:os';
import type {
  AiFeedItem,
  AiFeedList,
  AiProactiveConfig,
  RunAiProactiveResponse,
} from '@cloudcraft/core-protocol';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { routineTools } from '../../src/ai/routine-tools.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import {
  aiTasks,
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
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import { newSession } from '../../src/service/ai-colleague-service.ts';
import { recordRunFeedTx } from '../../src/service/ai-feed-service.ts';
import { listRoutines, runRoutines, seenRoutine } from '../../src/service/ai-routine-service.ts';
import { attentionOf } from '../../src/service/attention.ts';
import { DEFAULT_ATTENTION_SETTINGS } from '../../src/service/attention-settings.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { NOTIFY_DIGEST, runNotifyDigests } from '../../src/service/notify-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testAccounts, testSources, type Space } from '../fixtures.ts';
import type { Script } from './model.ts';
import { asked, scriptedModel } from './model.ts';

let t: TestDb;
let db: Db;
let workerDb: Db;
let su: pg.Pool;
let A: Space;
let memberId: string;
let ownerToken = '';
let memberToken = '';
let server: ReturnType<typeof buildApp>;
let worker: AiWorker;
let notes: Notifications;
const errors: unknown[] = [];
const { settings } = testAccounts();
const UNSEEN = 2;
const ROUTINES = { unseenPause: UNSEEN, attention: DEFAULT_ATTENTION_SETTINGS };

const asOwner = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, fn);
const owner = () => ({ userId: A.userId, workspaceId: A.workspaceId });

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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, get: () => Promise<T | undefined | false | null>) {
  for (const end = Date.now() + 20_000; ; await wait(50)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}

/** cc-sys 走一步；看结果不等 10 秒 */
const tick = async () => {
  await su.query(
    "update work_items set run_after = now() where kind = 'routine' and status = 'queued' and singleton_key like 'routine_watch:%'",
  );
  await runRoutines(db, ROUTINES, 'test');
};

async function proactive(userId: string) {
  const { rows } = await su.query<{
    id: string;
    status: string;
    pause_reason: string | null;
    unseen_runs: number;
    tool_scope: string[];
  }>(
    `select id, status, pause_reason, unseen_runs, tool_scope from schedules
      where workspace_id = $1 and owner_user_id = $2 and kind = 'proactive' and deleted_at is null`,
    [A.workspaceId, userId],
  );
  return rows[0];
}
/** 假模型的剧本放进主动检查那条定时的 prompt（runText 把它写进给模型的输入） */
const script = (userId: string, s: Script) =>
  su.query(
    `update schedules set prompt = $3 where workspace_id = $1 and owner_user_id = $2 and kind = 'proactive'`,
    [A.workspaceId, userId, JSON.stringify(s)],
  );
const due = (id: string) =>
  su.query(
    `with s as (update schedules set next_at = now() - interval '1 second' where id = $1 returning id)
     update work_items set run_after = now() where singleton_key = 'routine:' || $1 and status = 'queued'`,
    [id],
  );
const coolDown = (userId: string) =>
  su.query('update ai_proactive_configs set manual_checked_at = null where user_id = $1', [userId]);
const fires = async (scheduleId: string) =>
  (
    await su.query<{ id: string; outcome: string | null; finding_digests: string[] | null }>(
      'select id, outcome, finding_digests from schedule_fires where schedule_id = $1 order by planned_at',
      [scheduleId],
    )
  ).rows;
/** 等这条检查跑完 n 次 */
const ran = (scheduleId: string, n: number) =>
  until(`${n} run(s)`, async () => {
    await tick();
    const all = await fires(scheduleId);
    return all.length >= n && all.slice(0, n).every((f) => f.outcome) && all;
  });
const notices = async (userId: string, event: string) =>
  (
    await su.query<{ title: string; ref_type: string; ref_id: string; push: boolean }>(
      'select title, ref_type, ref_id, push from notifications where user_id = $1 and event_type = $2 order by created_at',
      [userId, event],
    )
  ).rows;

/** 一张合格的卡：数字和条目都注明出自本回合第一次调用（find_attention） */
const job = (checks: string[], title: string, ref?: string): Script => ({
  calls: [
    [{ name: 'find_attention', args: { checks, stale_hours: 24 } }],
    [
      {
        name: 'post_result',
        args: {
          card: {
            root: 'c',
            elements: {
              c: { type: 'card', props: { title }, children: ref ? ['s', 'l'] : ['s'] },
              s: {
                type: 'stats',
                props: {
                  items: [
                    { label: '要关注', value: checks.length, tone: 'orange', source: '$call:0' },
                    { label: '紧急', value: 1, source: '$call:0' },
                  ],
                },
              },
              ...(ref
                ? {
                    l: {
                      type: 'list',
                      props: { items: [{ title: ref, ref: `ticket:${ref}`, source: '$call:0' }] },
                    },
                  }
                : {}),
            },
          },
        },
      },
    ],
  ],
  say: 'Done.',
});

let seq = 500;
/** 一张已经交付、等审核超过 30 小时的单 */
async function staleReview(title: string, createdBy = A.userId) {
  const r = await asOwner(async (tx, ctx) => {
    const tk = await insertRow(tx, ctx, tickets, {
      projectId: A.projectId,
      seqNo: ++seq,
      title,
      priority: 'P1',
      status: 'in_review',
      currentRound: 1,
      createdBy,
    });
    return insertRow(tx, ctx, rounds, {
      projectId: A.projectId,
      ticketId: tk.id,
      roundNo: 1,
      status: 'delivered',
    });
  });
  await su.query(`update rounds set updated_at = now() - interval '30 hours' where id = $1`, [
    r.id,
  ]);
  return `M-${seq}`;
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  A = await seedSpace(db, 'feed-a');
  ownerToken = signAccessToken(settings, A.userId);

  // 普通成员：没有管空间、管连接器的权限
  const [mUser] = await db.orm
    .insert(users)
    .values({ email: 'feed-dev@test.local', displayName: '普通开发' })
    .returning();
  memberId = mUser!.id;
  memberToken = signAccessToken(settings, memberId);
  await asOwner(async (tx, ctx) => {
    await insertRow(tx, ctx, workspaceMembers, { userId: memberId, status: 'active' });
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
    routines: ROUTINES,
  });
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  const deps = {
    db: workerDb,
    vault: localVault(workerDb, testSources(), undefined),
    plugins: undefined,
    evidenceDir: os.tmpdir(),
  };
  const work = workTools(deps);
  worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools: [...work, ...routineTools(deps, () => work.map((x) => x.name))],
    reviewer: null,
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
});
afterEach(() => {
  expect(errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  await worker?.stop(1000);
  await notes?.close();
  await workerDb?.close();
  if (server) await server.close();
  await db.pool.end();
  await su.end();
  await t.drop();
});

describe('AC7d 动态收件箱与主动检查', () => {
  it('默认关；采集与执行器异常只给管理员；一切正常时不叫醒 AI、不写动态不推送；定时页面看不到这条', async () => {
    const ownerFeed = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed');
    expect(ownerFeed.status).toBe(200);
    expect(ownerFeed.body.items).toEqual([]);
    expect(ownerFeed.body.proactive).toMatchObject({
      enabled: false,
      can_ops_health: true,
      checks: ['stale_reviews', 'stuck_tasks', 'pending_releases'],
      interval_kind: '2h',
      stale_hours: 24,
      pause_reason: null,
    });
    // 还没保存过设置：没有建定时
    expect(await proactive(A.userId)).toBeUndefined();

    // 不是管理员的不能查采集与执行器：说清楚，不悄悄去掉
    const admin = { checks: ['stale_reviews', 'ops_health'] };
    expect((await api(memberToken, 'PATCH', '/ai/proactive', admin)).body).toMatchObject({
      code: 'ai.proactive.admin_only',
    });
    const devCfg = await api<AiProactiveConfig>(memberToken, 'PATCH', '/ai/proactive', {
      checks: ['stale_reviews'],
      interval_kind: '4h',
      stale_hours: 12,
    });
    expect(devCfg.status).toBe(200);
    expect(devCfg.body).toMatchObject({
      enabled: false,
      can_ops_health: false,
      checks: ['stale_reviews'],
      interval_kind: '4h',
      stale_hours: 12,
      pause_reason: null,
      next_check_at: null,
    });
    // 保存时建好一条关着的定时，只能用 find_attention，引用官方出卡 Skill
    const devSchedule = await proactive(memberId);
    expect(devSchedule).toMatchObject({
      status: 'paused',
      pause_reason: 'by_user',
      tool_scope: ['find_attention'],
    });
    const { rows: sk } = await su.query<{ skill_key: string }>(
      'select k.skill_key from schedules s join skills k on k.id = s.skill_id where s.id = $1',
      [devSchedule!.id],
    );
    expect(sk).toEqual([{ skill_key: 'proactive-check' }]);
    expect(
      (await listRoutines(db, { userId: memberId, workspaceId: A.workspaceId })).items,
    ).toEqual([]);

    expect((await api(ownerToken, 'PATCH', '/ai/proactive', { stale_hours: 7 })).status).toBe(400);

    const run = await api<RunAiProactiveResponse>(ownerToken, 'POST', '/ai/proactive/run');
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({ findings: 0, created: 0 });
    expect(run.body.config.last_summary?.ok).toBe(true);
    expect((await api(ownerToken, 'POST', '/ai/proactive/run')).status).toBe(429);
    expect(await fires((await proactive(A.userId))!.id)).toEqual([]);
    expect((await api<AiFeedList>(ownerToken, 'GET', '/ai/feed')).body.items).toEqual([]);
    expect(
      (await su.query('select 1 from notifications where user_id = $1', [A.userId])).rowCount,
    ).toBe(0);
  });

  it('四项按本人权限查对；有新发现由 AI 照 Skill 交卡进动态；24 小时去重、暂时忽略、跨成员隔离', async () => {
    const ids = await asOwner(async (tx, ctx) => {
      const ticket = (seqNo: number, title: string, status: string, createdBy = A.userId) =>
        insertRow(tx, ctx, tickets, {
          projectId: A.projectId,
          seqNo,
          title,
          priority: 'P1',
          status,
          currentRound: 1,
          createdBy,
        });
      const stale = await ticket(101, '超时待审核工单', 'in_review');
      await insertRow(tx, ctx, ticketAssignees, {
        projectId: A.projectId,
        ticketId: stale.id,
        userId: A.userId,
      });
      const staleRound = await insertRow(tx, ctx, rounds, {
        projectId: A.projectId,
        ticketId: stale.id,
        roundNo: 1,
        status: 'delivered',
      });
      const fresh = await ticket(102, '刚交付待审核工单', 'in_review');
      await insertRow(tx, ctx, rounds, {
        projectId: A.projectId,
        ticketId: fresh.id,
        roundNo: 1,
        status: 'delivered',
      });
      const help = await ticket(103, '需要协助的工单', 'needs_help');
      // 别人发起、也不归我修的要协助单：不算我的
      await ticket(105, '别人的要协助单', 'needs_help', memberId);
      await ticket(104, '排队等待执行器的工单', 'pending');

      const sess = await newSession(tx, owner(), { kind: 'task', title: 'R-112 审批单加导出' });
      await tx.insert(aiTasks).values({
        workspaceId: A.workspaceId,
        ownerUserId: A.userId,
        sessionId: sess.id,
        kind: 'code',
        status: 'active',
        workItemKind: 'none',
        lastActivityAt: new Date(Date.now() - 4 * 3_600_000),
      });

      const conn = await insertRow(tx, ctx, connectors, {
        pluginId: 'test-intake',
        category: 'ticket_source',
        name: 'Tita 测试来源',
        status: 'enabled',
      });
      for (let i = 0; i < 3; i++)
        await insertRow(tx, ctx, collectRuns, {
          connectorId: conn.id,
          startedAt: new Date(Date.now() - (i + 1) * 60_000),
          finishedAt: new Date(Date.now() - (i + 1) * 60_000 + 5_000),
          ok: false,
          error: 'token expired',
        });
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
      const release = (seqNo: number, ticketId: string, status: string) =>
        insertRow(tx, ctx, releaseTasks, {
          projectId: A.projectId,
          seqNo,
          ticketId,
          roundId: staleRound.id,
          repoId: repo.id,
          environmentId: env.id,
          sourceBranch: `fix/${seqNo}`,
          status,
          triggeredBy: A.userId,
        });
      const retest = await release(201, stale.id, 'effective_pending_retest');
      await insertRow(tx, ctx, testRecords, {
        projectId: A.projectId,
        releaseTaskId: retest.id,
        testerId: A.userId,
        result: 'pending',
      });
      await release(202, help.id, 'failed');
      return { staleRound, retest };
    });
    // 「30 小时前」按本进程的时钟写：检查也拿本进程的时间去减，用数据库的 now() 时两边的时钟差几毫秒就会算成 29 小时
    const thirtyHoursAgo = new Date(Date.now() - 30 * 3_600_000);
    await su.query(`update rounds set updated_at = $2 where id = $1`, [
      ids.staleRound.id,
      thirtyHoursAgo,
    ]);
    await su.query(`update release_tasks set updated_at = $2 where id = $1`, [
      ids.retest.id,
      thirtyHoursAgo,
    ]);

    // 只读检查本身：按本人权限、只出数据
    const all = ['stale_reviews', 'stuck_tasks', 'pending_releases', 'ops_health'] as const;
    const ask = { checks: all, staleHours: 24, settings: DEFAULT_ATTENTION_SETTINGS };
    const found = await asOwner((tx) => attentionOf(tx, A.userId, ask));
    const of = (c: string) => found.find((f) => f.check === c)!;
    expect(found.map((f) => f.check)).toEqual([...all]);
    expect(of('stale_reviews').items).toEqual([
      expect.objectContaining({
        ref: 'ticket:M-101',
        waiting_hours: 30,
        fixed_by_this_person: true,
      }),
    ]);
    expect(of('stuck_tasks').items).toEqual([
      expect.objectContaining({ kind: 'task', state: 'no_progress', hours_since_activity: 4 }),
      expect.objectContaining({ kind: 'ticket', ref: 'ticket:M-103', state: 'needs_help' }),
    ]);
    expect(
      of('pending_releases')
        .items.map((x) => x.state)
        .sort(),
    ).toEqual(['failed_not_retried', 'waits_for_retest']);
    expect(of('ops_health').items.map((x) => x.state)).toEqual([
      'collect_failing',
      'no_team_runner_online',
    ]);
    // 阈值走部署配置：没动静 4 小时的任务在「6 小时算卡住」时不算；连续 3 次失败在「要 4 次」时不算
    const lax = await asOwner((tx) =>
      attentionOf(tx, A.userId, { ...ask, settings: { idleHours: 6, failedCollects: 4 } }),
    );
    expect(lax.find((f) => f.check === 'stuck_tasks')!.items).toEqual([
      expect.objectContaining({ kind: 'ticket', ref: 'ticket:M-103', state: 'needs_help' }),
    ]);
    expect(lax.find((f) => f.check === 'ops_health')!.items.map((x) => x.state)).toEqual([
      'no_team_runner_online',
    ]);
    // 普通成员：没有管理员那项；没授权的项目里的单（连他自己发起的 M-105）也看不到
    expect(
      await withWorkspaceTx(db, { userId: memberId, workspaceId: A.workspaceId }, (tx) =>
        attentionOf(tx, memberId, ask),
      ),
    ).toEqual([]);

    // 管理员勾上四项、立即检查：代码查到 4 项新发现，叫醒 AI 照 Skill 出卡
    await api(ownerToken, 'PATCH', '/ai/proactive', { checks: [...all], stale_hours: 24 });
    const sched = (await proactive(A.userId))!;
    await script(A.userId, job([...all], '有 1 张单等审核超过 24 小时', 'M-101'));
    await coolDown(A.userId);
    const run1 = await api<RunAiProactiveResponse>(ownerToken, 'POST', '/ai/proactive/run');
    expect(run1.body).toMatchObject({ findings: 4, created: 4 });
    const [fire1] = await ran(sched.id, 1);
    expect(fire1).toMatchObject({ outcome: 'done' });
    expect(fire1!.finding_digests).toHaveLength(4);
    const input = asked.at(-1)!.text;
    expect(input).toContain('call find_attention with');
    expect(input).toContain('<skill>');

    const feed = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed');
    expect(feed.body.unread_count).toBe(1);
    const item = feed.body.items[0]!;
    expect(item).toMatchObject({
      kind: 'proactive',
      title: '有 1 张单等审核超过 24 小时',
      skill: { name: '主动检查', version: 1 },
    });
    expect(JSON.stringify(item.card)).toContain('ticket:M-101');
    expect(await notices(A.userId, 'proactive_finding')).toEqual([
      expect.objectContaining({
        title: '有 1 张单等审核超过 24 小时',
        ref_type: 'ai_feed',
        ref_id: item.id,
      }),
    ]);
    // 普通成员看不到
    expect((await api<AiFeedList>(memberToken, 'GET', '/ai/feed')).body.items).toEqual([]);

    // 24 小时内同样的问题：查到了，但不叫醒 AI
    await coolDown(A.userId);
    const run2 = await api<RunAiProactiveResponse>(ownerToken, 'POST', '/ai/proactive/run');
    expect(run2.body).toMatchObject({ findings: 4, created: 0 });
    expect(await fires(sched.id)).toHaveLength(1);

    // 暂时忽略这条：过了 24 小时它报过的也不再报
    const dis = await api<AiFeedItem>(ownerToken, 'POST', `/ai/feed/${item.id}/dismiss`);
    expect(dis.body.read_at).toBeTruthy();
    expect(dis.body.dismissed_until).toBeTruthy();
    await su.query(
      `update schedule_fires set planned_at = planned_at - interval '25 hours' where schedule_id = $1`,
      [sched.id],
    );
    await coolDown(A.userId);
    const run3 = await api<RunAiProactiveResponse>(ownerToken, 'POST', '/ai/proactive/run');
    expect(run3.body).toMatchObject({ findings: 4, created: 0 });

    await su.query(`delete from ai_feed_items where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from notifications where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from test_records where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from release_tasks where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from collect_runs where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from ai_tasks where workspace_id = $1`, [A.workspaceId]);
    await su.query(`update tickets set status = 'done' where workspace_id = $1`, [A.workspaceId]);
  });

  it('到点检查：免打扰时段内静默进动态不推送，结束后汇总一条', async () => {
    const clock = (offset: number) =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(Date.now() + offset * 60_000));
    const put = await api(ownerToken, 'PUT', '/notify-settings', {
      timezone: 'UTC',
      dnd_enabled: true,
      dnd_start: clock(-30),
      dnd_end: clock(30),
    });
    expect(put.status).toBe(200);
    const no = await staleReview('免打扰时段超时待审单');

    const cfg = await api<AiProactiveConfig>(ownerToken, 'PATCH', '/ai/proactive', {
      enabled: true,
      checks: ['stale_reviews', 'stuck_tasks'],
      interval_kind: '2h',
    });
    expect(cfg.body).toMatchObject({ enabled: true, dnd: { enabled: true } });
    expect(cfg.body.next_check_at).toBeTruthy();
    const sched = (await proactive(A.userId))!;
    await script(A.userId, job(['stale_reviews'], '免打扰时段有单等审核', no));
    const before = (await fires(sched.id)).length;
    await due(sched.id);
    await ran(sched.id, before + 1);

    const feed = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed?filter=unread');
    expect(feed.body.items.map((x) => x.title)).toEqual(['免打扰时段有单等审核']);
    expect(await notices(A.userId, 'proactive_finding')).toEqual([
      expect.objectContaining({ push: false }),
    ]);
    const { rows: digests } = await su.query<{ payload: { count: number } }>(
      `select payload from work_items where workspace_id = $1 and kind = $2 and status = 'queued'`,
      [A.workspaceId, NOTIFY_DIGEST],
    );
    expect(digests.map((d) => d.payload.count)).toEqual([1]);

    await su.query(
      `update work_items set run_after = now() - interval '1 second' where workspace_id = $1 and kind = $2 and status = 'queued'`,
      [A.workspaceId, NOTIFY_DIGEST],
    );
    await runNotifyDigests(db, 'test-dnd');
    expect(await notices(A.userId, 'dnd_digest')).toEqual([
      expect.objectContaining({ push: true }),
    ]);

    await api(ownerToken, 'PUT', '/notify-settings', { dnd_enabled: false });
    await su.query(`delete from ai_feed_items where workspace_id = $1`, [A.workspaceId]);
    await su.query(`delete from notifications where workspace_id = $1`, [A.workspaceId]);
    await su.query(`update tickets set status = 'done' where workspace_id = $1`, [A.workspaceId]);
  });

  it('连续没看自动暂停、主人离开就停；已读与没看的次数双向同步', async () => {
    // 上一条用例跑过一次没看：全部标为已读，主动检查那条定时没看的次数也清零
    expect((await proactive(A.userId))!.unseen_runs).toBe(1);
    await api(ownerToken, 'POST', '/ai/feed/read-all');
    const cfg = await api<AiProactiveConfig>(ownerToken, 'PATCH', '/ai/proactive', {
      enabled: true,
      checks: ['stale_reviews'],
    });
    expect(cfg.body.unseen_count).toBe(0);
    const sched = (await proactive(A.userId))!;
    // 两次都有新发现（每次多一张超时单），都没人看：第二次跑完自动暂停
    for (const n of [1, 2]) {
      const no = await staleReview(`自动暂停测试待审单 ${n}`);
      await script(A.userId, job(['stale_reviews'], `第 ${n} 次：有单等审核`, no));
      const before = (await fires(sched.id)).length;
      await due(sched.id);
      await ran(sched.id, before + 1);
    }
    const paused = await api<AiProactiveConfig>(ownerToken, 'GET', '/ai/proactive');
    expect(paused.body).toMatchObject({
      enabled: false,
      pause_reason: 'unseen',
      unseen_count: 2,
      next_check_at: null,
    });
    expect(await notices(A.userId, 'proactive_paused')).toHaveLength(1);
    const pFeed = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed?filter=proactive');
    expect(pFeed.body.items[0]).toMatchObject({ title: '第 2 次：有单等审核', tone: 'orange' });
    expect(pFeed.body.items[0]!.summary).toContain('已自动暂停');

    // 在动态里看过一条：没看的次数清零；重新打开从零算
    await api(ownerToken, 'POST', `/ai/feed/${pFeed.body.items[0]!.id}/read`);
    expect((await proactive(A.userId))!.unseen_runs).toBe(0);
    const back = await api<AiProactiveConfig>(ownerToken, 'PATCH', '/ai/proactive', {
      enabled: true,
    });
    expect(back.body).toMatchObject({ enabled: true, pause_reason: null });

    // 定时的结果也进动态：动态里标已读 ↔ 定时页「看过了」
    const routineId = await asOwner(async (tx) => {
      const sess = await newSession(tx, owner(), { kind: 'routine_run', title: '每天 09:00 早报' });
      const [sc] = await tx
        .insert(schedules)
        .values({
          workspaceId: A.workspaceId,
          ownerUserId: A.userId,
          agentProfileId: sess.agentProfileId,
          title: '每天 09:00 早报',
          prompt: '发早报',
          rule: { kind: 'daily', time: '09:00', timezone: 'Asia/Shanghai' },
          toolScope: ['find_tickets'],
          sessionId: sess.id,
          unseenRuns: 2,
        })
        .returning();
      return sc!.id;
    });
    const routineRun = (at: number, text: string) =>
      asOwner(async (tx) => {
        const [fire] = await tx
          .insert(scheduleFires)
          .values({
            workspaceId: A.workspaceId,
            scheduleId: routineId,
            plannedAt: new Date(Date.now() + at),
            outcome: 'done',
            finishedAt: new Date(),
            result: { kind: 'text', text },
          })
          .returning();
        await recordRunFeedTx(tx, owner(), {
          kind: 'routine',
          scheduleId: routineId,
          fireId: fire!.id,
          title: '每天 09:00 早报',
          outcome: 'done',
          reason: null,
          result: { kind: 'text', text },
        });
      });
    await routineRun(0, '今天新进 3 张单，1 张待审。');
    const rFeed = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed?filter=routine');
    expect(rFeed.body.items).toEqual([
      expect.objectContaining({ summary: '今天新进 3 张单，1 张待审。', read_at: null }),
    ]);
    await api(ownerToken, 'POST', `/ai/feed/${rFeed.body.items[0]!.id}/read`);
    const [afterRead] = await asOwner((tx) =>
      tx.select({ n: schedules.unseenRuns }).from(schedules).where(eq(schedules.id, routineId)),
    );
    expect(afterRead!.n).toBe(0);
    await routineRun(60_000, '第二条早报。');
    await seenRoutine(db, owner(), routineId);
    const seen = await api<AiFeedList>(ownerToken, 'GET', '/ai/feed?filter=routine');
    expect(seen.body.items.every((x) => x.read_at !== null)).toBe(true);
    await api(ownerToken, 'POST', '/ai/feed/read-all');
    expect((await api<AiFeedList>(ownerToken, 'GET', '/ai/feed')).body.unread_count).toBe(0);

    // 成员离开空间：他的主动检查到点就停
    await api(memberToken, 'PATCH', '/ai/proactive', { enabled: true });
    await su.query(
      `update workspace_members set status = 'disabled' where workspace_id = $1 and user_id = $2`,
      [A.workspaceId, memberId],
    );
    const left = (await proactive(memberId))!;
    await due(left.id);
    await until('stopped', async () => {
      await tick();
      return (await proactive(memberId))!.pause_reason === 'owner_left';
    });
    expect(await proactive(memberId)).toMatchObject({
      status: 'paused',
      pause_reason: 'owner_left',
    });
    // 不留会话外的东西：主动检查的会话不进话题列表
    const { rows: kinds } = await su.query<{ kind: string }>(
      'select distinct s.kind from ai_sessions s join schedules d on d.session_id = s.id where d.kind = $1',
      ['proactive'],
    );
    expect(kinds).toEqual([{ kind: 'routine_run' }]);
  });
});
