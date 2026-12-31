// AI 同事替人办事（docs/06 §16.1、§16.16）：以会话主人的身份查单；让 Bot 接着做要先出确认卡，批准时这张单还在
// 卡上那一轮才做，轮次变了就不做；一张单一个工作项话题，再点进来回到原来那个；别的空间的人查不到、开不了。
// 工作进程是正式代码，模型是假的。
import crypto from 'node:crypto';
import os from 'node:os';
import type { AiCommand, AiRef } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sendCard } from '../../src/actions/colleague/inbox.ts';
import { ACTIONS } from '../../src/actions/index.ts';
import { runAction } from '../../src/actions/run.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { NotFoundError } from '../../src/db/write.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  createAiTopic,
  decideAiCard,
  listAiSessions,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import { getRequest } from '../../src/service/request-service.ts';
import { skillDetail } from '../../src/service/skill-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testSources, type Space } from '../fixtures.ts';
import { createSkill } from '../skills.ts';
import { AHEAD_RULE, FOUND_RULE } from '../../src/ai/role-rules.ts';
import { asked, scriptedModel, type Script } from './model.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
let S: Space;
let A: Who;
let O: Who;
let worker: AiWorker;
let workerDb: Db;
let notes: Notifications;
const errors: unknown[] = [];
const ticketId = crypto.randomUUID();

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  S = await seedSpace(db, 'work');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  const other = await seedSpace(db, 'work-other');
  O = { userId: other.userId, workspaceId: other.workspaceId };
  // M-7 正在由 Bot 修第 1 轮，A 是修复人（直接写表，不走整条修复流程）
  const q = (sql: string, v: unknown[]) => su.query(sql, v);
  await q(
    `insert into tickets (id, workspace_id, project_id, title, status, seq_no, current_round)
     values ($1, $2, $3, 'Login button does nothing', 'fixing', 7, 1)`,
    [ticketId, S.workspaceId, S.projectId],
  );
  await q(
    `insert into ticket_assignees (workspace_id, project_id, ticket_id, user_id) values ($1, $2, $3, $4)`,
    [S.workspaceId, S.projectId, ticketId, S.userId],
  );
  await q(
    `insert into rounds (workspace_id, project_id, ticket_id, round_no, status) values ($1, $2, $3, 1, 'fixing')`,
    [S.workspaceId, S.projectId, ticketId],
  );
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools: workTools({
      db: workerDb,
      vault: localVault(workerDb, testSources(), undefined),
      plugins: undefined,
      evidenceDir: os.tmpdir(),
    }),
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
async function until<T>(
  what: string,
  get: () => Promise<T | undefined | false | null>,
  ms = 15_000,
) {
  for (const end = Date.now() + ms; ; await wait(20)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}

let n = 0;
const say = (who: Who, sessionId: string, script: Script, refs?: AiRef[]) =>
  aiCommand(
    db,
    who,
    {
      type: 'send',
      session_id: sessionId,
      mode: 'auto',
      text: JSON.stringify(script),
      ...(refs ? { refs } : {}),
      client_msg_id: `w${++n}`,
    } as AiCommand,
    waker,
  );
const read = (who: Who, id: string) => readAiSession(db, who, id, {});
const ended = (who: Who, id: string, k: number) =>
  until(`${k} answers`, async () => {
    const d = await read(who, id);
    const answers = d.items.filter((x) => x.kind === 'assistant' && !x.aborted).length;
    return !d.turn && !d.queued.length && answers >= k && d;
  });
/** 工具交回给模型的原文（界面上不显示）：模型最近一次被问时读到的全部内容 */
const lastAsked = () => asked.at(-1)!.messages.join('\n');
const toPc = (who: Who, card: string) =>
  runAction(
    { db, vault: localVault(db, testSources(), undefined) },
    { userId: who.userId, ws: who.workspaceId },
    sendCard,
    { card },
    { key: crypto.randomUUID(), clientSource: 'mobile_ui' },
  );
/** 等卡出来（客户端读会话时拿到），看卡上写的；PC 和手机同时批准，只有一个算数，另一个知道是谁先批的 */
const approve = async (who: Who, id: string) => {
  const card = await until('a card', async () => {
    const d = await read(who, id);
    return d.turn?.state === 'waiting' && d.approvals[0];
  });
  expect(card.mobile_allowed).toBe(true);
  // 「在电脑上提醒我」：给自己的电脑发一条通知，点开到这个话题；别的空间的人发不了
  await toPc(who, card.id);
  const sent = await su.query<{ ref_id: string; body: string }>(
    "select ref_id, body from notifications where user_id = $1 and event_type = 'send_to_pc' and ref_type = 'ai_session'",
    [who.userId],
  );
  expect(sent.rows.at(-1)).toEqual({ ref_id: id, body: card.description });
  await expect(toPc(O, card.id)).rejects.toMatchObject({ code: 'ai.card_gone' });
  const both = await Promise.all([
    decideAiCard(db, who, card.id, { decision: 'approved' }, 'pc', waker),
    decideAiCard(db, who, card.id, { decision: 'approved' }, 'mobile', waker),
  ]);
  expect(both.filter((x) => x.status === 'done')).toHaveLength(1);
  expect(both.find((x) => x.status !== 'done')).toMatchObject({ status: 'approved' });
  // 答完马上读：worker 还没重写快照，答过的卡也不再下发，列表里等你决定的数跟着变
  expect((await read(who, id)).approvals.map((c) => c.id)).not.toContain(card.id);
  expect((await listAiSessions(db, who)).items.find((x) => x.id === id)?.pending_cards).toBe(0);
  expect(
    (await decideAiCard(db, who, card.id, { decision: 'denied' }, 'pc', waker)).decided_by_name,
  ).toBeTruthy();
  // 答过的卡不再发到电脑
  await expect(toPc(who, card.id)).rejects.toMatchObject({ code: 'ai.card_gone' });
  return card;
};
const supplements = async () =>
  (
    await su.query<{ s: { text: string }[] }>(
      'select supplements as s from rounds where ticket_id = $1 and round_no = 1',
      [ticketId],
    )
  ).rows[0]!.s.map((x) => x.text);

describe('AI 同事替人办事', () => {
  it('说一句报个问题：带着贴的截图建单；别人传的附件指不了', async () => {
    const shot = async (who: Who) => {
      const id = crypto.randomUUID();
      await su.query(
        `insert into request_files (id, workspace_id, uploaded_by, name, sha256, content_type, size_bytes)
         values ($1, $2, $3, 'shot.png', 'x', 'image/png', 10)`,
        [id, who.workspaceId, who.userId],
      );
      return id;
    };
    const a = await createAiTopic(db, A, {});
    const [mine, theirs] = [await shot(A), await shot(O)];
    await expect(
      say(A, a.id, { calls: [] }, [{ kind: 'file', file_id: theirs }]),
    ).rejects.toMatchObject({ code: 'ai.ref_not_found' });
    await say(
      A,
      a.id,
      { calls: [[{ name: 'new_ticket', args: { text: '补卡点了没反应', file_ids: [mine] } }]] },
      [{ kind: 'file', file_id: mine }],
    );
    // 这里没有审查的 AI，问他一句
    expect((await approve(A, a.id)).tool_name).toBe('new_ticket');
    const d = await ended(A, a.id, 1);
    expect(d.approvals).toEqual([]);
    expect(lastAsked()).toContain(`file_id="${mine}"`);
    expect(d.items.find((x) => x.kind === 'user')?.refs).toEqual([
      { kind: 'file', file_id: mine, title: 'shot.png' },
    ]);
    const id = d.items.find((x) => x.tool?.name === 'new_ticket')?.request_id;
    const r = await getRequest(db, A.userId, A.workspaceId, id!);
    expect(r).toMatchObject({ origin: 'chat', text: '补卡点了没反应', created_by: A.userId });
    expect(r.files.map((f) => f.id)).toEqual([mine]);
    // 交出去的不能再跟着另一句话交一次
    await expect(
      say(A, a.id, { calls: [] }, [{ kind: 'file', file_id: mine }]),
    ).rejects.toMatchObject({ code: 'ai.ref_not_found' });
  });

  it('一张单一个话题：再点回到原来那个，模型知道在哪张单上，别的空间的人开不了', async () => {
    const a = await createAiTopic(db, A, { work_item_id: ticketId });
    expect(a).toMatchObject({ kind: 'topic', title: 'Login button does nothing' });
    expect((await createAiTopic(db, A, { work_item_id: ticketId })).id).toBe(a.id);
    expect(
      (await listAiSessions(db, A)).items.filter((x) => x.work_item_id === ticketId),
    ).toHaveLength(1);
    await expect(createAiTopic(db, O, { work_item_id: ticketId })).rejects.toBeInstanceOf(
      NotFoundError,
    );

    const at = { repo: 'web', path: 'src/login.ts', line: 3 };
    await say(A, a.id, { calls: [[{ name: 'read_ticket', args: { ticket: 'M-7' } }]] }, [
      {
        kind: 'code',
        work_item_id: ticketId,
        round_no: 1,
        location: { ...at, text: "password: 'Pick-3d3'" },
      },
    ]);
    const d = await ended(A, a.id, 1);
    // 选中的那行跟着存下来给人看，像密码的一样遮住
    expect(d.items.find((x) => x.kind === 'user')?.refs?.[0]?.location).toEqual({
      ...at,
      text: "password: '********'",
    });
    expect(lastAsked()).toContain('This topic is about ticket M-7');
    expect(lastAsked()).toMatch(/toolResult: M-7 status fixing.*Login button does nothing/s);
  });

  it('先查好单子：话里写了单号的、在单子的话题里问的，和话一起给模型；只有状态，没有别人写的字；看不到的不带', async () => {
    const ahead = () => asked.at(-1)!.messages.find((m) => m.includes(AHEAD_RULE.text));
    const sources = async (id: string) =>
      (await su.query('select taint_sources as s from ai_sessions where id = $1', [id])).rows[0].s;
    // 主对话里，紧挨着中文也认得出；单号写两遍只带一次
    const main = (await listAiSessions(db, A)).items.find((x) => x.kind === 'main')!;
    await say(A, main.id, { calls: [], note: '把m-7打回，UTF-8 的问题，M-7' });
    await ended(A, main.id, 1);
    expect(
      ahead()!.match(/M-7: status fixing, round 1, priority P2, this person fixes it/g),
    ).toHaveLength(1);
    // 别人写的字没有带，不算读过外部内容，确认的规矩不变
    expect(lastAsked()).not.toContain('Login button');
    expect(await sources(main.id)).toEqual([]);
    // 没说单号的不带
    await say(A, main.id, { calls: [], note: '怎么邀请同事' });
    await ended(A, main.id, 2);
    expect(ahead()).toBeUndefined();
    // 话题挂着的那张，不用说（用另一张单：M-7 的话题后面的用例还要用）
    const mine = crypto.randomUUID();
    await su.query(
      `insert into tickets (id, workspace_id, project_id, title, status, seq_no, current_round)
       values ($1, $2, $3, 'Export drops a column', 'fixing', 9, 0)`,
      [mine, S.workspaceId, S.projectId],
    );
    const about = await createAiTopic(db, A, { work_item_id: mine });
    await say(A, about.id, { calls: [], note: '这个怎么样了' });
    await ended(A, about.id, 1);
    expect(ahead()).toContain('M-9: status fixing');
    expect(ahead()).not.toContain('Export drops');
    // 别的空间的人写同一个单号，什么也没有
    const other = await createAiTopic(db, O, {});
    await say(O, other.id, { calls: [], note: 'M-7 怎么样了' });
    await ended(O, other.id, 1);
    expect(ahead()).toBeUndefined();
  });

  it('先替它找好 5 个操作：和话一起给模型，手边的工具不占地方；别人的钥匙只有勾上的；不能算照外面的话做', async () => {
    const found = () => {
      const m = asked.at(-1)!.messages.find((x) => x.includes(FOUND_RULE.text));
      return [...(m ?? '').matchAll(/"action": ?"([^"]+)"/g)].map((x) => x[1]!);
    };
    const main = (await listAiSessions(db, A)).items.find((x) => x.kind === 'main')!;
    const had = (await readAiSession(db, A, main.id, {})).head_seq;
    await say(A, main.id, { calls: [], note: '以后任务失败了别发邮件给我' });
    await until('answered', async () => {
      const d = await readAiSession(db, A, main.id, {});
      return !d.turn && d.head_seq > had;
    });
    expect(found()).toHaveLength(5);
    expect(found()).toContain('me.notify_settings');
    const hand = ACTIONS.filter((a) => a.at_hand).map((a) => a.id);
    expect(found().filter((id) => hand.includes(id))).toEqual([]);
  });

  it('让 Bot 接着做：先出卡，批准后按这一轮补给 Bot', async () => {
    const a = await createAiTopic(db, A, { work_item_id: ticketId });
    await say(A, a.id, {
      calls: [
        [{ name: 'tell_bot', args: { ticket: 'M-7', round: 1, instruction: 'Check Safari too' } }],
      ],
    });
    const card = await approve(A, a.id);
    expect(card.fields).toEqual([{ label: '让 Bot 做', value: 'Check Safari too' }]);
    expect(await supplements()).toEqual([]);
    await ended(A, a.id, 2);
    expect(lastAsked()).toContain('Told the Bot on M-7 (supplement)');
    expect(await supplements()).toEqual(['Check Safari too']);
  });

  it('卡还没批，单子已经到了下一轮：批准后不做，告诉模型为什么', async () => {
    const a = await createAiTopic(db, A, { work_item_id: ticketId });
    await say(A, a.id, {
      calls: [[{ name: 'tell_bot', args: { ticket: 'M-7', round: 1, instruction: 'Stale' } }]],
    });
    await until('a card', async () => (await read(A, a.id)).turn?.state === 'waiting');
    await su.query(`update rounds set status = 'delivered' where ticket_id = $1`, [ticketId]);
    await su.query(
      `insert into rounds (workspace_id, project_id, ticket_id, round_no, status) values ($1, $2, $3, 2, 'fixing')`,
      [S.workspaceId, S.projectId, ticketId],
    );
    await su.query('update tickets set current_round = 2 where id = $1', [ticketId]);
    await approve(A, a.id);
    await ended(A, a.id, 3);
    expect(lastAsked()).toContain('Not done: bot_instruct.round_changed');
    expect(await supplements()).toEqual(['Check Safari too']);
  });

  it('别的空间的人在自己的主对话里查不到这张单', async () => {
    const main = (await listAiSessions(db, O)).items.find((x) => x.kind === 'main')!;
    await say(O, main.id, { calls: [[{ name: 'read_ticket', args: { ticket: 'M-7' } }]] });
    await ended(O, main.id, 1);
    expect(lastAsked()).toMatch(/toolResult: /);
    expect(lastAsked()).not.toContain('Login button');
  });

  it('带着引用问：核对过的名字进记录，模型只拿到该读什么；看不见的、不存在的整条退回', async () => {
    const a = await createAiTopic(db, A, { work_item_id: ticketId });
    const before = (await read(A, a.id)).items.length;
    const location = {
      repo: 'demo-web',
      path: 'src/login.tsx',
      side: 'head',
      line: 4,
      end_line: 6,
    };
    const code = { kind: 'code', work_item_id: ticketId, round_no: 1, location } as AiRef;
    const script = { calls: [], say: '因为要兜住空值。' };
    await say(A, a.id, script, [code]);
    const d = await ended(A, a.id, 4);
    const mine = d.items.slice(before).find((x) => x.kind === 'user')!;
    expect(mine).toMatchObject({
      text: JSON.stringify(script),
      refs: [{ kind: 'code', title: 'M-7' }],
    });
    expect(asked.at(-1)!.text).toContain(
      '<reference read_with="read_change" ticket="M-7" round="1" file="demo-web/src/login.tsx" from="4" to="6"/>',
    );
    for (const bad of [
      { ...code, work_item_id: crypto.randomUUID() },
      { ...code, round_no: 99 },
      { kind: 'log', work_item_id: ticketId, round_no: 1, step_key: 'fix', attempt_no: 1 },
    ] as AiRef[])
      await expect(say(A, a.id, script, [bad])).rejects.toMatchObject({ code: 'ai.ref_not_found' });
    const others = (await listAiSessions(db, O)).items.find((x) => x.kind === 'main')!;
    await expect(say(O, others.id, script, [code])).rejects.toMatchObject({
      code: 'ai.ref_not_found',
    });

    // 重答带着原来的引用
    await aiCommand(
      db,
      A,
      { type: 'regenerate', session_id: a.id, entry_id: mine.id, client_msg_id: 'again' },
      waker,
    );
    const r = await until('the second answer', async () => {
      const x = await read(A, a.id);
      return !x.turn && x.items.find((i) => i.versions?.of === 2) && x;
    });
    expect(r.items.filter((x) => x.kind === 'user').at(-1)!.refs).toHaveLength(1);
  });

  it('一份 Skill、一个空间的向导各一个话题；建议稿作为卡交给人看，什么都没存', async () => {
    const skill = await createSkill(db, A.userId, A.workspaceId, {
      name: 'Check twice',
      load_mode: 'on_demand',
      body: '# Check twice\n1. Run the tests.',
      draft: true,
    });
    const a = await createAiTopic(db, A, { skill_id: skill.id });
    expect(a).toMatchObject({ title: 'Check twice', about: { kind: 'skill', skill_id: skill.id } });
    expect((await createAiTopic(db, A, { skill_id: skill.id })).id).toBe(a.id);
    await expect(createAiTopic(db, O, { skill_id: skill.id })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const body = '# Check twice\n1. Run the tests.\n2. Run them again.';
    await say(
      A,
      a.id,
      { calls: [[{ name: 'suggest_skill', args: { skill: skill.id, rev: skill.rev, body } }]] },
      [{ kind: 'skill', skill_id: skill.id }],
    );
    const d = await ended(A, a.id, 1);
    expect(d.items.find((x) => x.suggestion)!.suggestion).toMatchObject({
      skill_id: skill.id,
      body,
    });
    expect(lastAsked()).toContain('This topic is about one Skill');
    expect((await skillDetail(db, A.userId, A.workspaceId, skill.id)).latest.body).not.toContain(
      'again',
    );

    const setup = await createAiTopic(db, A, { setup: true });
    expect(setup.about).toEqual({ kind: 'setup', skill_id: null });
    expect((await createAiTopic(db, A, { setup: true })).id).toBe(setup.id);
    await say(A, setup.id, { calls: [[{ name: 'setup_status', args: {} }]] }, [
      { kind: 'setup', setup_step: 'repos' },
    ]);
    await ended(A, setup.id, 1);
    expect(lastAsked()).toContain('"own_gateway":false');
  });
});
