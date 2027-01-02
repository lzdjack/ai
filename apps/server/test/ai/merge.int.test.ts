// 两件合成一件做（docs/10 §17.13 第 36 条）：先保住停掉那件的代码再停，它的目标、说过的话、附件、分支都到留下的那件；
// 合不成的接着做。扫描是 cc-sys 里跑的那一个；电脑是真的执行器进程，仓库是它上面的代码目录；模型是假的。
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiCommand, AiReportItem } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mergeTask } from '../../src/actions/colleague/tasks.ts';
import { merge } from '../../src/actions/item/same.ts';
import { runAction } from '../../src/actions/run.ts';
import type { Action } from '../../src/actions/define.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { checkoutScript } from '../../src/ai/task-workspace.ts';
import { aiWaker } from '../../src/ai/wake.ts';
import { startAiWorker } from '../../src/ai/worker.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import {
  aiTasks,
  repos,
  repoTargets,
  requestFiles,
  rounds,
  tickets,
} from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { pgOrchestrator } from '../../src/orchestrator/flow.ts';
import { aiCommand, readAiSession } from '../../src/service/ai-colleague-service.ts';
import { createTask, readAiTask } from '../../src/service/ai-task-service.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { ApiFailure } from '../../src/service/errors.ts';
import { saveScript } from '../../src/service/merge-save.ts';
import { runMerges } from '../../src/service/merge-service.ts';
import { itemStates, runReports } from '../../src/service/opened-item-service.ts';
import { takenOver } from '../../src/service/same-tell.ts';
import { localVault } from '../../src/service/vault.ts';
import { createWait, DEFAULT_WAIT_SETTINGS, plannedWait } from '../../src/service/wait-service.ts';
import { notifications } from '../../src/realtime/notifications.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testAccounts, testSources, type Space } from '../fixtures.ts';
import { startExecutor, type Computer } from '../computer-process.ts';
import { asked, scriptedModel, testTools, type Script } from './model.ts';
import { newAiSession, outsideWorld } from './seed.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let S: Space;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-merge-')));
const vault = () => localVault(db, testSources(), undefined);
const who = () => ({ userId: S.userId, ws: S.workspaceId });
const inWs = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) => withWorkspaceTx(db, S, fn);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(
  what: string,
  get: () => Promise<T | undefined | false | null>,
  ms = 15_000,
) {
  for (const end = Date.now() + ms; ; await wait(30)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end) throw new Error(`${what}: timed out`);
  }
}
const g = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'pipe' })
    .toString()
    .trim();

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 10 });
  su = new pg.Pool({ connectionString: t.superUrl, max: 4 });
  await outsideWorld(su);
  S = await seedSpace(db, 'merge');
}, 60_000);
afterAll(async () => {
  await db.close();
  await su.end();
  await t.drop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------- 摆场面 ----------

let seq = 100;
/** 一张单和提它的那句话；`round`：正在修的一轮，由 AI 做 */
async function ticket(
  title: string,
  o: { status?: string; round?: boolean; project?: string; file?: string } = {},
) {
  const projectId = o.project ?? S.projectId;
  return inWs(async (tx, ctx) => {
    const k = await insertRow(tx, ctx, tickets, {
      projectId,
      title,
      body: `${title} 的说明`,
      status: o.status ?? 'fixing',
      seqNo: ++seq,
      currentRound: 1,
    } as never);
    const requestId = crypto.randomUUID();
    await tx.execute(
      // 提的问题是另一个事务里建的，这里只要那一行
      `insert into ticket_requests (id, workspace_id, origin, text, created_by, scope_user_id, status, ticket_id)
       values ('${requestId}', '${S.workspaceId}', 'chat', '${title} 原话', '${S.userId}', '${S.userId}', 'ticketed', '${k.id}')`,
    );
    if (o.file)
      await insertRow(tx, ctx, requestFiles, {
        requestId,
        name: o.file,
        contentType: 'image/png',
        sizeBytes: 3,
        sha256: crypto.randomBytes(32).toString('hex'),
        uploadedBy: S.userId,
      });
    const flowId = await pgOrchestrator.startFlow(tx, ctx, {
      projectId,
      kind: 'round',
      plan: { plan_schema_version: 1, nodes: [{ key: 'review', kind: 'human' }] } as never,
    });
    const round = await insertRow(tx, ctx, rounds, {
      projectId,
      ticketId: k.id,
      roundNo: 1,
      status: o.status && o.status !== 'fixing' ? 'delivered' : 'fixing',
      flowInstanceId: flowId,
    });
    return { id: k.id, no: k.no as string, requestId, flowId, roundId: round.id, title };
  });
}
type Made = Awaited<ReturnType<typeof ticket>>;

/** 一个任务；`on` 是哪张单正在修的那一轮的 */
const task = (
  title: string,
  o: { on?: Made; repos?: string[]; parent?: string; paths?: string[] } = {},
) =>
  inWs(async (tx) => {
    const [k] = o.on ? await tx.select().from(tickets).where(eq(tickets.id, o.on.id)) : [];
    return createTask(tx, S, {
      title,
      goal: `${title} 的目标`,
      ticket: k ?? null,
      acceptance: [],
      constraints: [],
      repoPaths: o.repos ?? [],
      paths: o.paths ?? [],
      aiNotes: null,
      parentTaskId: o.parent ?? null,
      // 没说改哪个仓库的，就是这个项目的
      projectId: o.on || o.repos?.length ? null : S.projectId,
      ...(o.on
        ? {
            node: {
              flowId: o.on.flowId,
              nodeRunId: crypto.randomUUID(),
              roundNo: 1,
              branch: `fix/main/${o.on.no}`,
            },
          }
        : {}),
    });
  });
const row = async (id: string) =>
  (await inWs((tx) => tx.select().from(aiTasks).where(eq(aiTasks.id, id))))[0]!;
const ticketRow = async (id: string) =>
  (await su.query('select * from tickets where id = $1', [id])).rows[0];
/** 已经读过的输入当没有了：没有工作进程，任务不会自己读 */
const quietInbox = (sessionId: string) =>
  su.query(`update ai_inbox set status = 'consumed' where session_id = $1`, [sessionId]);
const say = (taskId: string, text: string, refs?: object[]) =>
  su.query(
    `insert into ai_inbox (workspace_id, session_id, client_msg_id, channel, kind, payload, status, order_no)
     select workspace_id, session_id, gen_random_uuid()::text, 'pc', 'message', $2, 'consumed',
       (select max(order_no) + 1 from ai_inbox i where i.session_id = t.session_id)
     from ai_tasks t where id = $1`,
    [taskId, JSON.stringify({ text, ...(refs ? { refs } : {}) })],
  );
/** 交给这段会话的材料 */
const given = async (sessionId: string) =>
  (
    await su.query(
      `select payload from ai_inbox where session_id = $1 and kind = 'material' order by order_no`,
      [sessionId],
    )
  ).rows.map(
    (x) =>
      x.payload as {
        text?: string;
        merged?: boolean;
        hidden?: boolean;
        report?: { items: AiReportItem[] };
      },
  );

const talk = async () => (await newAiSession(db, S, 'topic')).sessionId;
/** 在对话里说、点了确认卡 */
const ask = async (a: Action, args: Record<string, unknown>, sessionId: string | null = null) =>
  (
    await runAction({ db, vault: vault() }, who(), a, args, {
      key: crypto.randomUUID(),
      clientSource: sessionId ? 'ai' : 'pc_ui',
      ...(sessionId
        ? {
            confirmed: { by: S.userId, via: 'pc', card: await cardOf(a, args) },
            turn: { sessionId, no: 1, said: '合成一件', sure: true },
          }
        : {}),
    })
  ).result;
const together = (a: Made, b: Made, more: object = {}, sessionId: string | null = null) =>
  ask(merge, { item: a.no, into: b.no, how: 'together', ...more }, sessionId);
const errors: unknown[] = [];
const sweep = (saveMs = 600_000) =>
  runMerges(db, { saveMs, vault: vault() }, 'test', (e) => errors.push(e));
/** 扫到没有排着的为止 */
const settle = (saveMs?: number) =>
  until(
    'the merge to end',
    async () => {
      await sweep(saveMs);
      const { rows } = await su.query(
        `select 1 from work_items where kind = 'ai_merge' and status in ('queued', 'leased')`,
      );
      if (errors.length) throw errors.splice(0)[0];
      return !rows.length;
    },
    30_000,
  );
const failing = (p: Promise<unknown>) =>
  p.then(
    () => 'merged',
    (e: unknown) => (e instanceof ApiFailure ? e.code : Promise.reject(e as Error)),
  );
const cardOf = (a: Action, args: Record<string, unknown>) =>
  inWs(async (tx) => {
    const target = await a.on.find(tx, String(args[a.ref!]), false);
    return a.card(tx, S.userId, target, args, { db, vault: vault() });
  });
const card = async (a: Action, args: Record<string, unknown>) =>
  Object.fromEntries((await cardOf(a, args)).fields.map((f) => [f.label, f.value]));

async function repo(name: string, o: { project?: string; local?: string } = {}) {
  return inWs(async (tx, ctx) => {
    const r = await insertRow(tx, ctx, repos, {
      path: name,
      cloneUrl: o.local ?? `https://git.test/${name}.git`,
      defaultBranch: 'main',
      ...(o.local ? { sourceType: 'local', localPath: o.local } : {}),
    } as never);
    await insertRow(tx, ctx, repoTargets, {
      projectId: o.project ?? S.projectId,
      repoId: r.id,
    } as never);
    return r.id as string;
  });
}
const pushed = (taskId: string, repoId: string, branch: string, sha: string) =>
  su.query(
    `insert into git_pushes (workspace_id, project_id, repo_id, task_id, ref, old_sha, new_sha, outcome, via)
     values ($1, $2, $3, $4, $5, $6, $7, 'pushed', 'proxy')`,
    [S.workspaceId, S.projectId, repoId, taskId, `refs/heads/${branch}`, '0'.repeat(40), sha],
  );

describe('两张单合成一件做', () => {
  it('只剩一件在做；目标、说过的话、附件、分支都到了留下的那件，界面写「一起做」', async () => {
    const repoId = await repo('g/web');
    const [kept, gone] = [
      await ticket('导出报表慢', { round: true }),
      await ticket('按钮点不动', { round: true, file: '按钮.png' }),
    ];
    const [a, b] = [await task('导出报表慢', { on: kept }), await task('按钮点不动', { on: gone })];
    await quietInbox(a.sessionId);
    await quietInbox(b.sessionId);
    await say(b.taskId, `只在手机上点不动，令牌 ghp_${'a1B2'.repeat(9)}`);
    await pushed(b.taskId, repoId, `fix/main/${gone.no}`, 'c'.repeat(40));
    const m = await talk();

    const seen = await card(merge, { item: gone.no, into: kept.no, how: 'together' });
    expect(seen['留下']).toContain(kept.no);
    expect(seen['停掉']).toContain(gone.no);
    expect(seen['停掉的代码']).toContain(`g/web fix/main/${gone.no}`);

    expect(await together(gone, kept, {}, m)).toEqual({
      item: gone.no,
      into: kept.no,
      state: 'saving_code',
    });
    // 保存代码期间：单子还在，任务还开着（推得上去），不会自己接着做
    expect((await ticketRow(gone.id)).deleted_at).toBeNull();
    expect(await row(b.taskId)).toMatchObject({
      status: 'active',
      mergeInto: kept.id,
      mergeIntoType: 'ticket',
    });
    await settle();

    expect(await ticketRow(gone.id)).toMatchObject({
      status: 'done',
      context_meta: { merged_into: kept.id, together: true },
    });
    expect((await ticketRow(gone.id)).deleted_at).not.toBeNull();
    expect(await row(b.taskId)).toMatchObject({
      status: 'cancelled',
      mergeInto: kept.id,
      mergeLeft: null,
    });
    expect((await row(a.taskId)).status).toBe('active');
    const { rows } = await su.query(
      'select status, joined_to, same from ticket_requests where id = $1',
      [gone.requestId],
    );
    expect(rows[0]).toMatchObject({
      status: 'joined',
      joined_to: kept.requestId,
      same: { together: true, by: 'person' },
    });
    // 正在修的那一轮当场听到
    const [r] = (await su.query('select supplements from rounds where id = $1', [kept.roundId]))
      .rows;
    const [note] = r.supplements;
    expect(note.together).toBe(`${gone.no} 并进来，一起做`);
    for (const x of [
      '按钮点不动 的说明',
      '只在手机上点不动',
      'g/web',
      `fix/main/${gone.no}`,
      'c'.repeat(40),
      'yours to decide',
      '按钮.png',
    ])
      expect(note.text).toContain(x);
    expect(note.text).not.toContain('a1B2a1B2');
    // 任务页写「并到了 M-…」
    expect((await readAiTask(db, S, b.sessionId)).task).toMatchObject({
      state: 'cancelled',
      merged: { no: kept.no, ticket_id: kept.id },
      merge_left: null,
    });
    // 那段对话：停掉的说并到了哪，接着看留下的那件
    await runReports(db, { keepDays: 30 }, undefined, (e) => errors.push(e));
    const report = (await given(m)).at(-1)!.report!.items;
    expect(report).toEqual([
      expect.objectContaining({
        no: gone.no,
        state: 'dropped',
        merged: expect.objectContaining({ no: kept.no, ticket_id: kept.id }),
      }),
    ]);
    const open = await su.query(
      'select ref_id from ai_opened_items where session_id = $1 and closed_at is null',
      [m],
    );
    expect(open.rows).toEqual([{ ref_id: kept.requestId }]);
  });

  it('留下的还没在修：记在单子上，开修时带上；那个问题又分开了就不再带', async () => {
    const [kept, gone] = [
      await ticket('甲', { status: 'pending' }),
      await ticket('乙', { status: 'pending' }),
    ];
    // 没有在做的任务，没有代码要保：当场合完
    expect(await together(gone, kept)).toMatchObject({ state: 'merged' });
    const material = () =>
      inWs(async (tx) => {
        const [k] = await tx.select().from(tickets).where(eq(tickets.id, kept.id));
        return takenOver(tx, k!);
      });
    expect((await material())[0]).toContain('乙 的说明');
    await su.query(
      `update ticket_requests set status = 'finding', joined_to = null where id = $1`,
      [gone.requestId],
    );
    expect(await material()).toEqual([]);
  });

  it('没说留哪张：留先开的；先开的已经做完等人看，留另一张', async () => {
    const first = await ticket('先', { status: 'pending' });
    const later = await ticket('后', { status: 'pending' });
    expect(await together(first, later, { either: true })).toMatchObject({ into: first.no });
    const done = await ticket('做完的', { status: 'in_review' });
    const doing = await ticket('在做的');
    expect(await together(doing, done, { either: true })).toMatchObject({ into: doing.no });
  });

  it('不能合的：不在同一个项目、通过了、结束了、两张都在等审核', async () => {
    const other = await inWs(async (tx, ctx) => {
      const { projects } = await import('../../src/db/schema/index.ts');
      return (await insertRow(tx, ctx, projects, { name: '别的', slug: 'other' })).id as string;
    });
    const a = await ticket('a');
    const code = async (b: Made, x = a) => failing(together(x, b));
    expect(await code(await ticket('b', { project: other }))).toBe('ticket.merge_other_project');
    const approved = await ticket('c', { status: 'approved' });
    expect(await code(approved)).toBe('ticket.merge_approved');
    expect(await code(a, approved)).toBe('ticket.merge_approved');
    expect(await code(await ticket('d', { status: 'done' }))).toBe('ticket.merge_closed');
    expect(
      await code(
        await ticket('e', { status: 'in_review' }),
        await ticket('f', { status: 'in_review' }),
      ),
    ).toBe('ticket.merge_in_review');
  });
});

describe('在等的那几件里有并走了的', () => {
  const waiting = async (items: string[], sessionId: string, until: 'ready' | 'usable' = 'ready') =>
    inWs(async (tx) => {
      const w = { sessionId, items, until, next: '叫我' };
      const plan = await plannedWait(tx, w, DEFAULT_WAIT_SETTINGS);
      return createWait(tx, S.workspaceId, { ...w, entryId: null }, plan);
    });
  const look = async (id: string) =>
    (await su.query('select status, target from commitments where id = $1', [id])).rows[0];
  const scan = () =>
    runReports(db, { keepDays: 30 }, undefined, (e) => errors.push(e)).then(() => {
      if (errors.length) throw errors.splice(0)[0];
    });

  it('两张都在等：换成留下的那张，只算一件，不算等不到；它好了才说', async () => {
    const [kept, gone] = [
      await ticket('留', { status: 'pending' }),
      await ticket('停', { status: 'pending' }),
    ];
    const m = await talk();
    const both = await waiting([gone.no, kept.no], m);
    const one = await waiting([gone.no], m, 'usable');
    await together(gone, kept);
    await scan();
    const now = { status: 'waiting', target: { refs: [{ type: 'ticket', id: kept.id }] } };
    expect(await look(both)).toMatchObject(now);
    expect(await look(one)).toMatchObject(now);
    expect(await given(m)).toEqual([]);
    await su.query(`update tickets set status = 'in_review' where id = $1`, [kept.id]);
    await scan();
    expect((await look(both)).status).toBe('met');
    expect((await look(one)).status).toBe('waiting');
    expect((await given(m)).at(-1)!.report).toMatchObject({
      items: [{ no: kept.no, state: 'ready' }],
      wait: { result: 'met' },
    });
  });

  it('任务并进任务、并进单子也一样', async () => {
    const [a, b] = [await task('等着甲'), await task('等着乙')];
    const k = await ticket('等着丙', { status: 'pending' });
    for (const x of [a, b]) await quietInbox(x.sessionId);
    const m = await talk();
    const id = await waiting([a.taskId, b.taskId], m);
    await ask(mergeTask, { task: '等着乙', into: '等着甲' });
    await settle();
    await scan();
    expect(await look(id)).toMatchObject({
      status: 'waiting',
      target: { refs: [{ type: 'task', id: a.taskId }] },
    });
    await quietInbox(a.sessionId);
    await ask(mergeTask, { task: '等着甲', into: k.no });
    await settle();
    await scan();
    expect(await look(id)).toMatchObject({
      status: 'waiting',
      target: { refs: [{ type: 'ticket', id: k.id }] },
    });
  });
});

describe('没有单号的任务', () => {
  it('两个任务：留下的收到材料，仓库加上停掉那件的，停掉的能点过去', async () => {
    const [r1, r2] = [await repo('g/one'), await repo('g/two')];
    const a = await task('导出报表', { repos: ['g/one'] });
    const b = await task('导出明细', { repos: ['g/two'] });
    await quietInbox(b.sessionId);
    await say(b.taskId, '明细要带部门', [
      { kind: 'file', file_id: crypto.randomUUID(), title: '样表.png' },
    ]);
    const m = await talk();
    expect(await ask(mergeTask, { task: '导出明细', into: '导出报表' }, m)).toMatchObject({
      state: 'saving_code',
    });
    await settle();
    expect(await row(b.taskId)).toMatchObject({
      status: 'cancelled',
      mergeInto: a.taskId,
      mergeIntoType: 'task',
    });
    expect((await row(a.taskId)).repos).toEqual([r1, r2]);
    const [got] = await given(a.sessionId);
    expect(got).toMatchObject({ merged: true });
    for (const x of ['导出明细 的目标', '明细要带部门', '样表.png', 'No code was pushed'])
      expect(got!.text).toContain(x);
    expect((await readAiTask(db, S, b.sessionId)).task.merged).toMatchObject({
      no: null,
      title: '导出报表',
      session_id: a.sessionId,
    });
    const now = await inWs((tx) => itemStates(tx, [{ type: 'task', id: b.taskId }]));
    expect([...now.values()][0]).toMatchObject({
      state: 'dropped',
      merged: { title: '导出报表' },
      into: { type: 'task', id: a.taskId },
    });
  });

  it('并进单子：单子留下，反过来说也一样；并不进没有它仓库的项目', async () => {
    const k = await ticket('登录页报错', { round: true });
    const on = await task('登录页报错', { on: k });
    await quietInbox(on.sessionId);
    const a = await task('改按钮颜色');
    expect(await ask(mergeTask, { task: a.taskId, into: k.no })).toMatchObject({ into: k.no });
    await settle();
    expect(await row(a.taskId)).toMatchObject({ status: 'cancelled', mergeInto: k.id });
    const [r] = (await su.query('select supplements from rounds where id = $1', [k.roundId])).rows;
    expect(r.supplements[0]).toMatchObject({ together: '「改按钮颜色」 并进来，一起做' });
    expect(r.supplements[0].text).toContain('改按钮颜色 的目标');
    expect((await row(on.taskId)).status).toBe('active');

    const elsewhere = await inWs(async (tx, ctx) => {
      const { projects } = await import('../../src/db/schema/index.ts');
      return (await insertRow(tx, ctx, projects, { name: '远的', slug: 'far' })).id as string;
    });
    await repo('g/far', { project: elsewhere });
    const far = await task('远的任务', { repos: ['g/far'] });
    expect(await failing(ask(mergeTask, { task: far.taskId, into: k.no }))).toBe(
      'task.merge_other_project',
    );
  });

  it('两个子任务：能改的目录交过去，告诉拆它们的任务；不是一个任务拆的合不了', async () => {
    const parent = await task('大活');
    const a = await task('前端', { parent: parent.taskId, paths: ['web/src'] });
    const b = await task('后端', { parent: parent.taskId, paths: ['api/src'] });
    const alone = await task('不相干');
    for (const x of [a, b, alone]) await quietInbox(x.sessionId);
    const k = await ticket('一张单');
    expect(await failing(ask(mergeTask, { task: b.taskId, into: alone.taskId }))).toBe(
      'task.merge_other_parent',
    );
    expect(await failing(ask(mergeTask, { task: b.taskId, into: k.no }))).toBe(
      'task.merge_other_parent',
    );
    await ask(mergeTask, { task: b.taskId, into: a.taskId });
    await settle();
    expect((await given(a.sessionId))[0]!.text).toContain('api/src');
    const [told] = await given(parent.sessionId);
    expect(told).toMatchObject({ hidden: true });
    expect(told!.text).toContain('"后端" stopped');
    expect((await row(parent.taskId)).status).toBe('active');
    // 停掉的再合一次：已经结束了
    expect(await failing(ask(mergeTask, { task: b.taskId, into: a.taskId }))).toBe(
      'task.merge_closed',
    );
  });

  it('两件都做完了等人看，合不了', async () => {
    const [a, b] = [await task('做完甲'), await task('做完乙')];
    for (const x of [a, b]) {
      await quietInbox(x.sessionId);
      await su.query(`update ai_tasks set head_sha = 'abc' where id = $1`, [x.taskId]);
      await su.query(
        `insert into gate_verdicts (workspace_id, task_id, commit_sha, policy_version, level, result)
         values ($1, $2, 'abc', 'v1', 'L0', 'pass')`,
        [S.workspaceId, x.taskId],
      );
    }
    expect(await failing(ask(mergeTask, { task: a.taskId, into: b.taskId }))).toBe(
      'task.merge_in_review',
    );
  });
});

describe('先保住代码', () => {
  it('没提交的提交一次、没推的推上去；干净的不多推；推不上去的答没成', () => {
    const at = path.join(tmp, 'script');
    fs.mkdirSync(at);
    g(at, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
    g(at, 'clone', '-q', 'origin.git', 'web');
    const web = path.join(at, 'web');
    g(web, 'checkout', '-q', '-b', 'main');
    fs.writeFileSync(path.join(web, 'a.txt'), 'one');
    g(web, 'add', '.');
    g(web, 'commit', '-qm', 'init');
    g(web, 'push', '-q', 'origin', 'main');
    g(web, 'config', 'user.name', 't');
    g(web, 'config', 'user.email', 't@t');
    g(web, 'checkout', '-q', '-b', 'fix/ai-1');
    const script = saveScript(
      {
        branch: 'fix/ai-1',
        author: { name: 't', email: 't@t' },
        repos: [
          {
            repo_id: 'r',
            dir: 'web',
            path: 'g/web',
            default_branch: 'main',
            url_path: '/x',
            header: 'X: 1',
          },
          {
            repo_id: 'q',
            dir: 'never',
            path: 'g/never',
            default_branch: 'main',
            url_path: '/y',
            header: 'X: 1',
          },
        ],
      } as never,
      '合并前保存',
    );
    const run = () => execFileSync('sh', ['-c', script], { cwd: at, stdio: 'pipe' });
    const heads = () =>
      g(path.join(at, 'origin.git'), 'branch', '--list', '--format=%(refname:short)');
    run();
    // 一点没改过的，不在代码平台上多出一条分支
    expect(heads()).toBe('main');
    fs.writeFileSync(path.join(web, 'a.txt'), 'two');
    fs.writeFileSync(path.join(web, 'new.txt'), 'new');
    run();
    expect(heads().split('\n')).toEqual(['fix/ai-1', 'main']);
    const origin = path.join(at, 'origin.git');
    expect(g(origin, 'log', '-1', '--format=%s', 'fix/ai-1')).toBe('合并前保存');
    expect(g(origin, 'show', 'fix/ai-1:new.txt')).toBe('new');
    fs.writeFileSync(path.join(origin, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    });
    fs.writeFileSync(path.join(web, 'a.txt'), 'three');
    expect(run).toThrow();
    // 没推上去的还在，下次再推
    expect(g(web, 'log', '-1', '--format=%s')).toBe('合并前保存');
  });

  describe('在成员自己的电脑上', () => {
    let server: ReturnType<typeof buildApp>;
    let base = '';
    let c: Computer;
    const { settings } = testAccounts();
    const api = async (method: 'GET' | 'POST', url: string) =>
      (
        await server.inject({
          method,
          url: `/v1/workspaces/${S.workspaceId}/ai/computers${url}`,
          headers: { authorization: `Bearer ${signAccessToken(settings, S.userId)}` },
        })
      ).json();
    const online = async () => (await api('GET', '')).items[0]?.state;

    beforeAll(async () => {
      server = buildApp({
        db,
        runner: { leaseSeconds: 60, pollMs: 100 },
        accounts: settings,
        sources: testSources(),
      });
      base = await server.listen({ port: 0, host: '127.0.0.1' });
      const at = { dir: path.join(tmp, 'pc', 'identity'), root: path.join(tmp, 'pc', 'root') };
      fs.mkdirSync(at.root, { recursive: true });
      const { code } = await api('POST', '/device-code');
      c = startExecutor(at, { server: base, dataDir: tmp, code });
      await until('online', async () => (await online()) === 'online', 30_000);
    }, 60_000);
    afterAll(async () => {
      c?.proc.kill('SIGKILL');
      await server?.close();
    });

    /** 代码目录里的一个仓库，和一个已经在电脑上检出、改了没推的任务 */
    async function working(name: string) {
      const folder = path.join(tmp, 'code', name);
      fs.mkdirSync(folder, { recursive: true });
      g(folder, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(folder, 'a.txt'), 'one');
      g(folder, 'add', '.');
      g(folder, 'commit', '-qm', 'init');
      await repo(folder, { local: folder });
      const x = await task(name, { repos: [folder] });
      await quietInbox(x.sessionId);
      const [env] = (await su.query(`select id from ai_environments where kind = 'device'`)).rows;
      await su.query('update ai_tasks set env_id = $1 where id = $2', [env.id, x.taskId]);
      const git = (await vault().taskGit(S.workspaceId, S.userId, x.taskId))!;
      const at = path.join(c.root, 'tasks', x.taskId);
      fs.mkdirSync(at, { recursive: true });
      execFileSync('sh', ['-c', checkoutScript(git, base)], { cwd: at, stdio: 'pipe' });
      fs.writeFileSync(path.join(at, name, 'a.txt'), 'changed');
      return { ...x, folder, branch: git.branch };
    }

    it('没推的改动先推到它自己的分支，再停；交接里写着哪条分支、哪次提交', async () => {
      const x = await working('app');
      const k = await ticket('留下的单', { round: true });
      // 单子的项目里有它的仓库
      await ask(mergeTask, { task: x.taskId, into: k.no });
      await settle();
      expect(await row(x.taskId)).toMatchObject({ status: 'cancelled', mergeLeft: null });
      expect(g(x.folder, 'show', `${x.branch}:a.txt`)).toBe('changed');
      const sha = g(x.folder, 'rev-parse', x.branch);
      const [r] = (await su.query('select supplements from rounds where id = $1', [k.roundId]))
        .rows;
      expect(r.supplements[0].text).toContain(`branch ${x.branch}, last commit ${sha}`);
      // 停掉以后，那份活的身份再也用不了
      const ok = await su.query(
        `select sys_computer_merge_ok(w.workspace_id, t.env_id, w.id, gen_random_uuid()) as ok
         from work_items w, ai_tasks t where w.kind = 'ai_merge' and t.id = $1`,
        [x.taskId],
      );
      expect(ok.rows.every((y) => y.ok === false)).toBe(true);
    }, 60_000);

    it('电脑不在线就等，等够时间照样合，说明改动留在哪', async () => {
      const x = await working('lib');
      c.proc.kill('SIGKILL');
      await c.exited;
      await until('offline', async () => (await online()) === 'offline');
      const a = await task('留下的任务');
      await quietInbox(a.sessionId);
      const m = await talk();
      await ask(mergeTask, { task: x.taskId, into: a.taskId }, m);
      await sweep();
      expect(await row(x.taskId)).toMatchObject({ status: 'active', mergeInto: a.taskId });
      await settle(1);
      expect(await row(x.taskId)).toMatchObject({ status: 'cancelled', mergeLeft: 'own' });
      expect((await given(a.sessionId))[0]!.text).toContain("still on the person's own computer");
      await runReports(db, { keepDays: 30 }, undefined, (e) => errors.push(e));
      expect((await given(m)).at(-1)!.report!.items[0]).toMatchObject({
        state: 'dropped',
        left: 'own',
        merged: { title: '留下的任务' },
      });
    }, 60_000);
  });
});

describe('和 AI 工作进程同时动一个任务', () => {
  /** 工作进程拿着会话，正要记任务的「最后活动」时，合并也在动它 */
  async function whileWorking(taskId: string, merging: () => Promise<unknown>) {
    const c = await su.connect();
    try {
      await c.query('begin');
      const { sessionId } = await row(taskId);
      await c.query(
        `select 1 from ai_durable_sessions d join ai_sessions s on s.durable_session_id = d.id
         where s.id = $1 for update of d`,
        [sessionId],
      );
      const merged = merging();
      await until('the merge to wait', async () => {
        const { rows } = await su.query(
          `select 1 from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'`,
        );
        return rows.length;
      });
      await c.query('update ai_tasks set last_activity_at = now() where id = $1', [taskId]);
      await c.query('commit');
      await merged;
    } finally {
      await c.query('rollback');
      c.release();
    }
    expect(errors.splice(0)).toEqual([]);
  }

  it('留下的任务正在跑：不互相等死', async () => {
    const [a, b] = [await task('正在跑的'), await task('并过来的')];
    for (const x of [a, b]) await quietInbox(x.sessionId);
    await ask(mergeTask, { task: '并过来的', into: '正在跑的' });
    await whileWorking(a.taskId, sweep);
    expect((await row(b.taskId)).status).toBe('cancelled');
  });

  it('没合成、停住的那件又动起来了：不互相等死', async () => {
    const k = await ticket('马上通过', { status: 'pending' });
    // 开工那句还排着：停之前它要做事，合不成就叫它接着做
    const x = await task('停住的');
    await ask(mergeTask, { task: '停住的', into: k.no });
    await su.query(`update tickets set status = 'approved' where id = $1`, [k.id]);
    await whileWorking(x.taskId, sweep);
    expect(await row(x.taskId)).toMatchObject({ status: 'active', mergeInto: null });
  });
});

describe('合不成', () => {
  it('保存代码期间留下的那张通过了：不合，正在做的那件停过以后接着做，两边都说为什么', async () => {
    const workerDb = createDb(t.appUrl, { max: 20 });
    const notes = notifications(workerDb);
    const waker = aiWaker(db);
    const worker = await startAiWorker({
      db: workerDb,
      settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
      name: 'merge',
      notifications: notes,
      tools: testTools(workerDb, 'merge', { hold: new Promise<void>(() => {}) }),
      reviewer: async () => ({ allow: true, reason: 'fine' }),
      streams: () => scriptedModel,
      onError: (e) => errors.push(e),
    });
    try {
      const kept = await ticket('快通过的', { status: 'in_review' });
      const gone = await ticket('还在修的', { round: true });
      const x = await task('还在修的', { on: gone });
      await quietInbox(x.sessionId);
      const script: Script = { calls: [['slow']], say: 'done' };
      await aiCommand(
        db,
        S,
        {
          type: 'send',
          session_id: x.sessionId,
          mode: 'auto',
          text: JSON.stringify(script),
          client_msg_id: 'go',
        } as AiCommand,
        waker,
      );
      const turn = async () => (await readAiSession(db, S, x.sessionId, {})).turn;
      await until('running', async () => (await turn())?.state === 'running');
      const m = await talk();
      await together(gone, kept, {}, m);
      await su.query(`update tickets set status = 'approved' where id = $1`, [kept.id]);
      await until('the turn to stop', async () => !(await turn()));
      await settle();
      expect(await row(x.taskId)).toMatchObject({ status: 'active', mergeInto: null });
      expect((await ticketRow(gone.id)).deleted_at).toBeNull();
      const say = (await given(x.sessionId)).at(-1)!.text;
      expect(say).toContain('That did not happen');
      expect((await given(m))[0]!.report!.items).toEqual([
        expect.objectContaining({
          no: gone.no,
          state: 'working',
          not_merged: 'ticket.merge_approved',
        }),
      ]);
      // 两边都真的读到了
      await until('told', async () =>
        asked.some((a) => a.text.includes('was NOT put together with the other one')),
      );
      expect(errors.splice(0)).toEqual([]);
    } finally {
      await worker.stop(1000);
      await notes.close();
      await workerDb.close();
    }
  }, 60_000);
});
