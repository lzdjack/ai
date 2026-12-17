// AI 同事的定时（docs/06 §16.2 D13，AC7a）：在主对话里确认一张卡建定时（每次都要本人点，不给「以后都允许」）；
// 到点 cc-sys 往定时自己的会话写一条输入，只能用建的时候冻结的工具；跑完通知本人，连续没人看自动暂停；
// 主人不在空间了就停；别人看不到。早报（AC7b）另数三格数字、记下 AI 那句，主对话里出早报卡。工作进程是正式代码，模型是假的。
import os from 'node:os';
import type { AiCommand } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { routineTools } from '../../src/ai/routine-tools.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  decideAiCard,
  ensureMain,
  listAiSessions,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import {
  listBriefings,
  listRoutines,
  nextRun,
  readRoutine,
  runRoutines,
  seenRoutine,
  setRoutineStatus,
} from '../../src/service/ai-routine-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testSources } from '../fixtures.ts';
import type { Script } from './model.ts';
import { asked, scriptedModel } from './model.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
let A: Who;
let O: Who;
let worker: AiWorker;
let workerDb: Db;
let notes: Notifications;
const errors: unknown[] = [];
const UNSEEN = 2;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  const S = await seedSpace(db, 'routine');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  const other = await seedSpace(db, 'routine-other');
  O = { userId: other.userId, workspaceId: other.workspaceId };
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  const deps = {
    db: workerDb,
    vault: localVault(workerDb, testSources(), undefined),
    plugins: undefined,
    evidenceDir: os.tmpdir(),
  };
  worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools: [...workTools(deps), ...routineTools(deps)],
    reviewer: null,
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
});
afterEach(() => {
  expect(errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  await worker.stop(1000);
  await notes.close();
  await workerDb.close();
  await db.pool.end();
  await su.end();
  await t.drop();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, get: () => Promise<T | undefined | false | null>) {
  for (const end = Date.now() + 20_000; ; await wait(50)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}

const lastAsked = () => asked.at(-1)!.messages.join('\n');
/** cc-sys 走一步；看结果的定时器不等 10 秒 */
const tick = async () => {
  await su.query(
    "update work_items set run_after = now() where kind = 'routine' and status = 'queued' and singleton_key like 'routine_watch:%'",
  );
  await runRoutines(db, { unseenPause: UNSEEN }, 'test');
};
/** 让这个定时现在就到点 */
const due = (id: string) =>
  su.query(
    `with s as (update schedules set next_at = now() - interval '1 second' where id = $1 returning id)
     update work_items set run_after = now() where singleton_key = 'routine:' || $1 and status = 'queued'`,
    [id],
  );
const notices = async (event: string) =>
  (
    await su.query<{ title: string; ref_id: string }>(
      'select title, ref_id from notifications where user_id = $1 and event_type = $2 order by created_at',
      [A.userId, event],
    )
  ).rows;

describe('AI 同事的定时', () => {
  it('下一次的时间按本人的时区算：工作日跳过周末，每隔几小时从起点算', () => {
    const tz = 'Asia/Shanghai';
    // 2026-12-18 是周五；当地 10:00 之后，工作日 09:00 的下一次是周一
    const fri = new Date('2026-12-18T02:00:00Z');
    expect(nextRun({ kind: 'weekdays', time: '09:00', timezone: tz }, fri)?.toISOString()).toBe(
      '2026-12-21T01:00:00.000Z',
    );
    expect(nextRun({ kind: 'daily', time: '09:00', timezone: tz }, fri)?.toISOString()).toBe(
      '2026-12-19T01:00:00.000Z',
    );
    expect(
      nextRun({ kind: 'weekly', time: '18:30', weekday: 5, timezone: tz }, fri)?.toISOString(),
    ).toBe('2026-12-18T10:30:00.000Z');
    expect(
      nextRun({ kind: 'hourly', time: '08:00', every_hours: 3, timezone: tz }, fri)?.toISOString(),
    ).toBe('2026-12-18T03:00:00.000Z');
    expect(nextRun({ kind: 'once', at: '2026-12-01T00:00:00Z', timezone: tz }, fri)).toBeNull();
    // 夏令时：纽约 3 月 8 日 02:30 不存在，往后挪到 03:30
    expect(
      nextRun(
        { kind: 'daily', time: '02:30', timezone: 'America/New_York' },
        new Date('2026-03-08T05:00:00Z'),
      )?.toISOString(),
    ).toBe('2026-03-08T07:30:00.000Z');
  });

  it('确认卡建定时，到点只用冻结的工具跑，跑完通知；连续没人看暂停，主人走了就停', async () => {
    await ensureMain(db, A);
    const main = (await listAiSessions(db, A)).items.find((x) => x.kind === 'main')!;
    // 每次做什么：查单（允许），再查发布（没勾，被拦），最后交一句早报
    const job: Script = {
      calls: [[{ name: 'find_tickets', args: {} }], [{ name: 'list_releases', args: {} }]],
      say: 'Morning brief: nothing waits for you.',
    };
    const create: Script = {
      calls: [
        [
          {
            name: 'create_routine',
            args: {
              title: '早报',
              prompt: JSON.stringify(job),
              kind: 'daily',
              time: '09:00',
              tools: ['find_tickets'],
              briefing: true,
            },
          },
        ],
      ],
      say: 'Set.',
    };
    await aiCommand(
      db,
      A,
      {
        type: 'send',
        session_id: main.id,
        mode: 'auto',
        text: JSON.stringify(create),
        client_msg_id: 'r1',
      } as AiCommand,
      waker,
    );
    const card = await until('the card', async () => {
      const d = await readAiSession(db, A, main.id, {});
      return d.turn?.state === 'waiting' && d.approvals[0];
    });
    expect(card.description).toBe('建一个定时：早报');
    expect(card.can_remember).toBe(false);
    expect(card.fields).toEqual(
      expect.arrayContaining([
        { label: '什么时候', value: '每天 09:00' },
        { label: '能用的工具', value: '查单' },
        { label: '早报', value: expect.stringContaining('早报卡') },
      ]),
    );
    expect(await listRoutines(db, A)).toMatchObject({ items: [] });
    await decideAiCard(db, A, card.id, { decision: 'approved' }, 'pc', waker);
    const r = await until('the routine', async () => (await listRoutines(db, A)).items[0]);
    expect(r).toMatchObject({
      title: '早报',
      status: 'active',
      tools: ['find_tickets'],
      unseen_runs: 0,
      briefing: true,
    });
    expect(new Date(r.next_at!).getTime()).toBeGreaterThan(Date.now());
    // 定时的会话不在话题列表里；别人看不到这个定时
    expect((await listAiSessions(db, A)).items.map((x) => x.id)).not.toContain(r.session_id);
    await expect(readRoutine(db, O, r.id)).rejects.toMatchObject({ code: 'routine.not_found' });
    await expect(listRoutines(db, O)).resolves.toMatchObject({ items: [] });

    // 到点：跑一次，查发布被拦下，答完记成跑完并通知
    await due(r.id);
    const run1 = await until('the first run', async () => {
      await tick();
      const d = await readRoutine(db, A, r.id);
      return d.runs[0]?.outcome && d;
    });
    expect(run1.runs).toMatchObject([
      { outcome: 'done', reason: null, counts: { new_tickets: 0, to_review: 0, fixed: 0 } },
    ]);
    // 早报卡：数字是系统数的，下面是 AI 这次最后那句；只有本人看得到
    expect((await listBriefings(db, A)).items).toMatchObject([
      {
        routine_id: r.id,
        title: '早报',
        outcome: 'done',
        counts: { new_tickets: 0, to_review: 0, fixed: 0 },
        note: 'Morning brief: nothing waits for you.',
      },
    ]);
    expect((await listBriefings(db, O)).items).toEqual([]);
    expect(lastAsked()).toContain('This is a briefing');
    expect(run1.unseen_runs).toBe(1);
    expect(new Date(run1.next_at!).getTime()).toBeGreaterThan(Date.now());
    const items = (await readAiSession(db, A, r.session_id, {})).items;
    expect(items.map((x) => x.kind === 'tool' && x.tool)).toEqual(
      expect.arrayContaining([
        { name: 'find_tickets', failed: false },
        { name: 'list_releases', failed: true },
      ]),
    );
    expect(items.at(-1)).toMatchObject({
      kind: 'assistant',
      text: 'Morning brief: nothing waits for you.',
    });
    expect(lastAsked()).toContain('only the tools the person allowed');
    expect(await notices('routine_done')).toEqual([{ title: '定时「早报」跑完了', ref_id: r.id }]);
    // 同一刻不会跑两次
    expect(
      (await su.query('select 1 from schedule_fires where schedule_id = $1', [r.id])).rowCount,
    ).toBe(1);

    // 第二次跑完还是没人看：到了上限自动暂停
    await due(r.id);
    const paused = await until('paused', async () => {
      await tick();
      const d = await readRoutine(db, A, r.id);
      return d.status === 'paused' && d;
    });
    expect(paused).toMatchObject({ pause_reason: 'unseen', next_at: null, unseen_runs: 2 });
    expect((await notices('routine_paused')).map((x) => x.title)).toEqual([
      '定时「早报」已自动暂停',
    ]);

    // 看过、继续：清零，从现在起算下一次
    await seenRoutine(db, A, r.id);
    const resumed = await setRoutineStatus(db, A, r.id, 'active');
    expect(resumed).toMatchObject({ status: 'active', pause_reason: null, unseen_runs: 0 });
    expect(resumed.next_at).not.toBeNull();
    await expect(setRoutineStatus(db, O, r.id, 'paused')).rejects.toMatchObject({
      code: 'routine.not_found',
    });

    // 主人被停用：到点不跑，定时停下
    await su.query("update workspace_members set status = 'disabled' where user_id = $1", [
      A.userId,
    ]);
    await due(r.id);
    const gone = await until('stopped', async () => {
      await tick();
      const [row] = (
        await su.query<{ status: string; pause_reason: string }>(
          'select status, pause_reason from schedules where id = $1',
          [r.id],
        )
      ).rows;
      return row?.status === 'paused' && row;
    });
    expect(gone.pause_reason).toBe('owner_left');
    const fires = await su.query<{ outcome: string; reason: string; inbox_id: string | null }>(
      'select outcome, reason, inbox_id from schedule_fires where schedule_id = $1 order by planned_at',
      [r.id],
    );
    expect(fires.rows.at(-1)).toEqual({ outcome: 'skipped', reason: 'owner_left', inbox_id: null });
    expect(fires.rowCount).toBe(3);
  });
});
