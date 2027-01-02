import { saveLayout } from '../../src/actions/layout/layouts.ts';
import { runAction } from '../../src/actions/run.ts';
import { purgeLayoutDrafts } from '../../src/repo/layout-repo.ts';
import { layoutTools } from '../../src/ai/layout-tools.ts';
import type { AiRef } from '@cloudcraft/core-protocol';
// AI 同事的定时（docs/06 §16.2 D13，AC7a）：在主对话里确认一张卡建定时（每次都要本人点，不给「以后都允许」）；
// 到点 cc-sys 往定时自己的会话写一条输入，只能用建的时候冻结的工具；跑完通知本人，连续没人看自动暂停；
// 主人不在空间了就停；别人看不到。结果卡（AC7b，§16.19）：AI 用 post_result 交卡，后端按清单校验、去掉主人看不到的
// 条目，结果放主对话的按时间插卡；没交卡记最后那句；卡上的按钮按点的人走正常的调工具流程。工作进程是正式代码，模型是假的。
import os from 'node:os';
import type { AiCommand } from '@cloudcraft/core-protocol';
import type { UiSpec } from '@cloudcraft/ui-spec';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { pressCard } from '../../src/ai/card-press.ts';
import { handoffTools } from '../../src/ai/handoff-tools.ts';
import { routineTools } from '../../src/ai/routine-tools.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { tickets } from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  decideAiCard,
  ensureMain,
  listAiSessions,
  openProjectSession,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import {
  listRoutineResults,
  listRoutines,
  nextRun,
  readRoutine,
  runRoutines,
  seenRoutine,
  updateRoutine,
} from '../../src/service/ai-routine-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testSources } from '../fixtures.ts';
import { setSkillStage } from '../skills.ts';
import type { Script } from './model.ts';
import { asked, onText, scriptedModel } from './model.ts';
import { DEFAULT_ATTENTION_SETTINGS } from '../../src/service/attention-settings.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
let A: Who;
let O: Who;
let projectA: string;
let projectO: string;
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
  projectA = S.projectId;
  const other = await seedSpace(db, 'routine-other');
  O = { userId: other.userId, workspaceId: other.workspaceId };
  projectO = other.projectId;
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
    // 卡上的按钮能调的：AI 同事的工具
    tools: [
      ...work,
      ...layoutTools(deps, 2000),
      ...handoffTools(deps),
      ...routineTools(deps, () => work.map((x) => x.name)),
    ],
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
  await runRoutines(db, { unseenPause: UNSEEN, attention: DEFAULT_ATTENTION_SETTINGS }, 'test');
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
    // 每次做什么：查单（允许），再查发布、找操作、做操作（没勾，都被拦），最后交一句早报
    const job: Script = {
      calls: [
        [{ name: 'find_tickets', args: {} }],
        [{ name: 'list_releases', args: {} }],
        [{ name: 'find_action', args: { text: '打回' } }],
        [{ name: 'do_action', args: { action: 'item.send_back', arguments: {} } }],
      ],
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
        { label: '结果放哪', value: '只放在这个定时里' },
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
      deliver: 'routine',
      skill: null,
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
    // 没交卡：记下 AI 这次最后那句；结果只放在定时里，主对话里不出
    expect(run1.runs).toMatchObject([
      {
        outcome: 'done',
        reason: null,
        result: { kind: 'text', text: 'Morning brief: nothing waits for you.' },
      },
    ]);
    expect((await listRoutineResults(db, A)).items).toEqual([]);
    expect(lastAsked()).toContain('you may hand it in with post_result');
    expect(run1.unseen_runs).toBe(1);
    expect(new Date(run1.next_at!).getTime()).toBeGreaterThan(Date.now());
    const items = (await readAiSession(db, A, r.session_id, {})).items;
    expect(items.map((x) => x.kind === 'tool' && x.tool)).toEqual(
      expect.arrayContaining([
        { name: 'find_tickets', outcome: 'done' },
        { name: 'list_releases', outcome: 'not_run' },
        { name: 'find_action', outcome: 'not_run' },
        { name: 'do_action', outcome: 'not_run' },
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
    const resume = (w: typeof A) =>
      withWorkspaceTx(db, w, (tx, ctx) => updateRoutine(tx, ctx, w, r.id, { status: 'active' }));
    await resume(A);
    const resumed = await readRoutine(db, A, r.id);
    expect(resumed).toMatchObject({ status: 'active', pause_reason: null, unseen_runs: 0 });
    expect(resumed.next_at).not.toBeNull();
    await expect(resume(O)).rejects.toMatchObject({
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

  it('结果卡：交错了照错处重交，没出处的数字拒收，看不到的条目去掉，主对话按时间插卡；没交卡记那句话；会动东西的按钮弹确认卡', async () => {
    // 上一个用例最后把 A 停用了
    await su.query("update workspace_members set status = 'active' where user_id = $1", [A.userId]);
    await withWorkspaceTx(db, A, (tx, ctx) =>
      insertRow(tx, ctx, tickets, { projectId: projectA, title: 'Alarm', seqNo: 7 }),
    );
    await withWorkspaceTx(db, O, (tx, ctx) =>
      insertRow(tx, ctx, tickets, { projectId: projectO, title: 'Other', seqNo: 8 }),
    );
    const main = (await listAiSessions(db, A)).items.find((x) => x.kind === 'main')!;
    let n = 0;
    /** 在主对话里让 AI 建一个定时，本人点确认 */
    const confirmRoutine = async (args: { title: string } & Record<string, string | string[]>) => {
      const before = (await listRoutines(db, A)).items.length;
      const create: Script = { calls: [[{ name: 'create_routine', args }]], say: 'Set.' };
      await aiCommand(
        db,
        A,
        {
          type: 'send',
          session_id: main.id,
          mode: 'auto',
          text: JSON.stringify(create),
          client_msg_id: `c${++n}`,
        } as AiCommand,
        waker,
      );
      const card = await until('the card', async () => {
        const d = await readAiSession(db, A, main.id, {});
        return d.turn?.state === 'waiting' && d.approvals[0];
      });
      await decideAiCard(db, A, card.id, { decision: 'approved' }, 'pc', waker);
      const r = await until('the routine', async () => {
        const all = (await listRoutines(db, A)).items;
        return all.length > before && all.find((x) => x.title === args.title);
      });
      await until('the turn', async () => !(await readAiSession(db, A, main.id, {})).turn);
      return { r, card };
    };
    const runOnce = async (id: string) => {
      await due(id);
      return until('the run', async () => {
        await tick();
        const d = await readRoutine(db, A, id);
        return d.runs.at(-1)?.outcome && d.runs.at(-1);
      });
    };
    const card = (blocks: Record<string, { type: string; props: Record<string, unknown> }>) => ({
      root: 'c',
      elements: { c: { type: 'card', props: {}, children: Object.keys(blocks) }, ...blocks },
    });
    const stat = (source: string) => ({
      type: 'stats',
      props: {
        items: [
          { label: '新', value: 1, source },
          { label: '审', value: 1, source },
        ],
      },
    });
    const row = (no: string) => ({ title: no, ref: `ticket:${no}`, source: '$call:0' });
    const job: Script = {
      calls: [
        [{ name: 'find_tickets', args: {} }],
        // 1. 不认识的零件；2. 数字没有出处；3. 交对了，列表里有一条不存在、一条是别的空间的
        [{ name: 'post_result', args: { card: card({ x: { type: 'chart', props: {} } }) } }],
        [{ name: 'post_result', args: { card: card({ s: stat('call_nope') }) } }],
        [
          {
            name: 'post_result',
            args: {
              card: card({
                s: stat('$call:0'),
                l: {
                  type: 'list',
                  props: {
                    items: [row('M-7'), row('M-99'), row('M-8')],
                    button: {
                      label: '补充',
                      tool: 'tell_bot',
                      args: { ticket: '$item.id', round: 1, instruction: 'x' },
                    },
                  },
                },
              }),
            },
          },
        ],
      ],
    };
    // 「每次做什么」最多 1000 字，剧本写得紧一点
    expect(JSON.stringify(job).length).toBeLessThanOrEqual(1000);
    const made = await confirmRoutine({
      title: '早报卡',
      prompt: JSON.stringify(job),
      kind: 'daily',
      time: '09:00',
      tools: ['find_tickets'],
      deliver: 'main',
      skill: 'morning-briefing',
    });
    expect(made.card.fields).toEqual(
      expect.arrayContaining([
        { label: '结果放哪', value: '这个定时里一份，主对话里也出一张卡' },
        { label: '照哪份 Skill 出卡', value: 'morning-briefing' },
      ]),
    );
    expect(made.r).toMatchObject({ deliver: 'main', skill: { name: '早报', version: 1 } });

    const run = await runOnce(made.r.id);
    // 每次照 Skill 出卡；错了拿到错在哪，重交两次后交上
    const said = lastAsked();
    expect(said).toContain('Hand in the result as a card with post_result');
    expect(said).toContain('<skill>');
    expect(said).toContain('Card rejected (try 1 of 3)');
    expect(said).toContain('elements.x');
    expect(said).toContain('"call_nope" is not a tool call of this turn');
    expect(said).toContain('Card accepted. 2 row(s)');
    expect(run).toMatchObject({
      outcome: 'done',
      result: { kind: 'card', skill: { name: '早报', version: 1 } },
    });
    const spec = (run.result as { spec: UiSpec }).spec;
    expect(spec.elements.l!.props.items).toEqual([
      { title: 'M-7', ref: 'ticket:M-7', source: expect.any(String), source_tool: 'find_tickets' },
    ]);
    expect(spec.elements.c!.children).toEqual(['s', 'l']);

    // 没交卡：记最后那句，也插进主对话
    const plain = await confirmRoutine({
      title: '只说话',
      prompt: JSON.stringify({ calls: [], say: 'Nothing needs you today.' } satisfies Script),
      kind: 'daily',
      time: '10:00',
      tools: ['find_tickets'],
      deliver: 'main',
    });
    await runOnce(plain.r.id);
    const results = (await listRoutineResults(db, A)).items;
    expect(results).toMatchObject([
      { routine_id: made.r.id, title: '早报卡', outcome: 'done', result: { kind: 'card' } },
      {
        routine_id: plain.r.id,
        outcome: 'done',
        result: { kind: 'text', text: 'Nothing needs you today.' },
      },
    ]);
    expect((await listRoutineResults(db, O)).items).toEqual([]);

    // 操作清单里还没有的按钮：页面照旧交给 AI，按点的人在主对话里调工具，会动东西的弹确认卡
    const ref: AiRef = { kind: 'card_action', result_id: results[0]!.id, block: 'l', item: 0 };
    const press = () =>
      pressCard(
        {
          db,
          vault: localVault(db, testSources(), undefined),
          plugins: undefined,
          evidenceDir: os.tmpdir(),
          userId: A.userId,
          ws: A.workspaceId,
        },
        ref,
        { key: 'b1', clientSource: 'pc_ui' },
        'zh-CN',
      );
    expect(await press()).toMatchObject({ outcome: 'ask' });
    // 按钮写的是「做操作」加编号：同样不经过 AI；还缺要人填的，就打开那张单让人填
    const button = async (tool: string, args: object) =>
      su.query(
        `update schedule_fires set result = jsonb_set(result, '{spec,elements,l,props,button}',
           (result #> '{spec,elements,l,props,button}') || $2) where id = $1`,
        [results[0]!.id, { tool, args }],
      );
    // 设置里要先确认的，没有单子可打开：交给 AI 出确认卡，不直接做
    await button('do_action', { action: 'settings.delete_project', project: '不存在的' });
    expect(await press()).toMatchObject({ outcome: 'ask', ticket_id: null });
    await button('do_action', { action: 'item.send_back', item: '$item.id' });
    expect(await press()).toMatchObject({ outcome: 'fill', action: 'item.send_back' });
    await button('tell_bot', { ticket: '$item.id', round: 1, instruction: 'x' });
    // 让 AI 改代码的按钮，全局 AI 做不了：点的那一下原样交给那个项目，在那边出确认卡（docs/10 §17.16 第 8、11 条）
    onText.script = (text) =>
      text.includes('card_button="补充"') && !text.includes('passed on to this project unchanged')
        ? { calls: [[{ name: 'hand_to_project', args: { project: projectA } }]], say: 'Handed.' }
        : undefined;
    const here = await openProjectSession(db, A, projectA);
    await aiCommand(
      db,
      A,
      {
        type: 'send',
        session_id: main.id,
        mode: 'auto',
        text: '补充',
        refs: [ref],
        client_msg_id: 'b1',
      } as AiCommand,
      waker,
    );
    const ask = await until('the button card', async () => {
      const d = await readAiSession(db, A, here.id, {});
      return d.turn?.state === 'waiting' && d.approvals[0];
    });
    onText.script = undefined;
    expect(ask.description).toContain('M-7');
    expect(lastAsked()).toContain('card_button="补充" run="tell_bot"');
    await decideAiCard(db, A, ask.id, { decision: 'denied' }, 'pc', waker);
    for (const id of [here.id, main.id])
      await until('the turn', async () => !(await readAiSession(db, A, id, {})).turn);
    // 别人的卡、卡上没有的那一块，都点不了
    await ensureMain(db, O);
    const mainO = (await listAiSessions(db, O)).items.find((x) => x.kind === 'main')!;
    for (const [who, session, ref] of [
      [O, mainO.id, { result_id: results[0]!.id, block: 'l', item: 0 }],
      [A, main.id, { result_id: results[0]!.id, block: 's' }],
    ] as const)
      await expect(
        aiCommand(
          db,
          who,
          {
            type: 'send',
            session_id: session,
            mode: 'auto',
            text: 'click',
            refs: [{ kind: 'card_action', ...ref }],
            client_msg_id: `x${++n}`,
          } as AiCommand,
          waker,
        ),
      ).rejects.toMatchObject({ code: 'ai.ref_not_found' });
  });
});

it('草稿重交后现查，按钮弹十五分钟确认卡，重复确认只存一版并带 Skill 版本', async () => {
  const s = await seedSpace(db, 'layout-confirm');
  const who = { workspaceId: s.workspaceId, userId: s.userId };
  const layouts = {
    db,
    vault: localVault(db, testSources(), undefined),
    plugins: undefined,
    evidenceDir: os.tmpdir(),
  };
  await ensureMain(db, who);
  const main = (await listAiSessions(db, who)).items.find((x) => x.kind === 'main')!;
  const detail = () => readAiSession(db, who, main.id, {}, layouts);
  const bind = { query: 'find_tickets', args: {} };
  const spec = {
    root: 'p',
    elements: {
      p: { type: 'page', props: {}, children: ['c'] },
      c: { type: 'card', props: {}, children: ['s'] },
      s: {
        type: 'stats',
        props: {
          items: [
            { label: '全部', bind },
            { label: '总数', bind },
          ],
        },
      },
    },
  };
  const draft = (source: object) => [
    { name: 'draft_layout', args: { slot: 'board', note: '待办', spec: source } },
  ];
  const send = (text: string, refs: AiRef[] = []) =>
    aiCommand(
      db,
      who,
      {
        type: 'send',
        mode: 'auto',
        session_id: main.id,
        text,
        refs,
        client_msg_id: crypto.randomUUID(),
      } as AiCommand,
      waker,
      layouts,
    );
  await send(JSON.stringify({ calls: [draft({}), draft(spec)], say: 'Ready' }));
  const card = await until('draft', async () => {
    const d = await detail();
    return !d.turn && d.items.find((x) => x.layout_draft)?.layout_draft;
  });
  expect(card.can_save).toBe(true);
  expect(card.view.spec?.elements.s?.props.items).toMatchObject([{ value: 0 }, { value: 0 }]);
  const versions = async () =>
    (
      await su.query(
        'select version_no,skill_version_no,origin from ui_layout_versions where workspace_id=$1',
        [s.workspaceId],
      )
    ).rows;
  // 卡上的「保存」直接存，不经过 AI；没权限的存不了，存过的不再存一遍
  const press = (draft_id: string) =>
    pressCard(
      { ...layouts, ws: s.workspaceId, userId: s.userId },
      { kind: 'card_action', draft_id },
      { key: crypto.randomUUID(), clientSource: 'pc_ui' },
      'zh-CN',
    );
  await su.query('delete from role_bindings where workspace_id=$1 and user_id=$2', [
    s.workspaceId,
    s.userId,
  ]);
  const may = (key: string) =>
    su.query('insert into role_bindings(workspace_id,user_id,permission_key) values ($1,$2,$3)', [
      s.workspaceId,
      s.userId,
      key,
    ]);
  await may('core:tickets:view');
  expect((await detail()).items.find((x) => x.layout_draft)?.layout_draft?.can_save).toBe(false);
  await expect(press(card.draft_id)).rejects.toMatchObject({ code: 'layout.forbidden' });
  expect(await versions()).toEqual([]);
  await may('core:layouts:manage');
  expect(await press(card.draft_id)).toMatchObject({
    outcome: 'done',
    text: '团队看板已保存为第 1 版',
  });
  await expect(press(card.draft_id)).rejects.toMatchObject({ code: 'layout.draft_saved' });
  expect(await versions()).toEqual([{ version_no: 1, skill_version_no: 1, origin: 'ai_draft' }]);

  const team = (
    await su.query(
      `insert into skills(workspace_id,skill_key,name,description,load_mode,provenance,trust_tier,status)
    select workspace_id,'team-layout','团队版',description,load_mode,'manual','T1','active' from skills where workspace_id=$1 and skill_key='layout' returning id`,
      [s.workspaceId],
    )
  ).rows[0].id;
  await su.query(
    `insert into skill_versions(workspace_id,skill_id,version_no,body,summary,token_estimate)
    values ($1,$2,2,'先列团队本周的待办','团队版',10)`,
    [s.workspaceId, team],
  );
  await setSkillStage(db, s.userId, s.workspaceId, 'layout', { skill_id: team, version_no: null });
  const beforeTeam = asked.length;
  await send(JSON.stringify({ calls: [draft(spec)], say: 'Another' }));
  const newer = await until('new draft', async () => {
    const d = await detail();
    return (
      !d.turn &&
      d.items.findLast((x) => x.layout_draft && x.layout_draft.draft_id !== card.draft_id)
        ?.layout_draft
    );
  });
  expect(
    asked
      .slice(beforeTeam)
      .find((x) => x.text.includes('Another'))
      ?.messages.join(' '),
  ).toContain('先列团队本周的待办');
  expect(
    (
      await su.query('select skill_id,skill_version_no from ui_layout_drafts where id=$1', [
        newer.draft_id,
      ])
    ).rows,
  ).toEqual([{ skill_id: team, skill_version_no: 2 }]);
  // 草稿起草以后别人存了新的一版：先去看看
  await runAction(
    layouts,
    { userId: s.userId, ws: s.workspaceId },
    saveLayout,
    { slot: 'board', spec, base_version_no: 1 },
    { key: crypto.randomUUID(), clientSource: 'pc_ui' },
  );
  await expect(press(newer.draft_id)).rejects.toMatchObject({ code: 'layout.stale' });
  expect(await versions()).toHaveLength(2);
  await su.query("update ui_layout_drafts set created_at=now()-interval '31 days' where id=$1", [
    card.draft_id,
  ]);
  await purgeLayoutDrafts(db, 30);
  expect((await detail()).items.find((x) => x.layout_draft)?.layout_draft?.view.spec).toBeNull();
});
