// 「AI 记住的」（docs/06 §16.20.1 第 9～16a、48 条；必写测试第 3、4、5、6、27 项）：全队教过的只看项目和单子，
// 谁来修都一样；个人的一条都不进修单；看不到某个项目的人哪里都见不到它的条目。
import crypto from 'node:crypto';
import os from 'node:os';
import {
  RUNNER_PATHS,
  type AiCommand,
  type CodeSourceConnector,
  type CreatedLesson,
  type HeartbeatResponse,
  type RememberedList,
  type RoundLesson,
  type StepAssignment,
} from '@cloudcraft/core-protocol';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@cloudcraft/durable-session/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findCodeTools } from '../src/ai/find-code-tools.ts';
import { recallTools } from '../src/ai/recall-tools.ts';
import { AI_WORKER_DEFAULTS } from '../src/ai/settings.ts';
import { aiWaker } from '../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../src/ai/worker.ts';
import { workTools } from '../src/ai/work-tools.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { projects } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { notifications, type Notifications } from '../src/realtime/notifications.ts';
import {
  aiCommand,
  openProjectSession,
  readAiSession,
} from '../src/service/ai-colleague-service.ts';
import { DEFAULT_FIND_SETTINGS, runFindCode } from '../src/service/find-code-service.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { configureRoundLessons, moreLessons } from '../src/service/lesson-service.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { localVault } from '../src/service/vault.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import * as aiStep from './ai-step.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { newTicket } from './new-ticket.ts';
import { runnerKeys, viaGitProxy } from './runner-rpc.ts';

const code: CodeSourceConnector = {
  manifest: {
    id: 'code-fake-lessons',
    name: 'Fake',
    category: 'code_source',
    configSchema: {} as never,
    authSchema: {} as never,
  },
  verify: async () => ({
    ok: true,
    latency_ms: 1,
    identity: '@bot',
    scopes: [],
    has_merge_perm: false,
    visible_repo_count: 1,
  }),
  listRepos: async () => ({ items: [], has_more: false }),
  getRepo: async (_c, _k, id) => ({
    remote_id: id,
    path: id === '21' ? 'demo/demo-web' : `demo/web-${id}`,
    name: 'demo-web',
    description: null,
    default_branch: 'main',
    clone_url: `http://git.test/demo/${id}.git`,
    web_url: null,
  }),
  readFile: async (_c, _k, _id, p) =>
    p === 'package.json' ? JSON.stringify({ scripts: { build: 'vite build' } }) : null,
  listBranches: async () => [],
  branchHead: async () => null,
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer x' }),
  openMergeRequest: () => Promise.reject(new Error('not used')),
  getMergeRequest: () => Promise.reject(new Error('not used')),
  mergeMergeRequest: () => Promise.reject(new Error('not used')),
  closeMergeRequest: () => Promise.resolve(),
  deleteBranch: () => Promise.resolve(),
  isAncestor: () => Promise.resolve(false),
};

const faux = fauxProvider({ tokensPerSecond: 2000 });
type Step = Extract<Parameters<typeof faux.setResponses>[0][number], (...a: never[]) => unknown>;
type Message = Parameters<Step>[0]['messages'][number];
const textOf = (m: Message) =>
  typeof m.content === 'string'
    ? m.content
    : m.content.map((b) => ('text' in b ? b.text : '')).join('\n');

/** 修单任务要依次搜的话，按单子标题放 */
const searches = new Map<string, string[]>();
/** 最近一次请求模型时的整段对话，按最后那句人说的话放 */
const heard = new Map<string, string[]>();
/** 修单任务读到的整段话，连系统提示 */
const fixHeard: string[] = [];
/** 修单任务每次搜到的 */
const answers: string[] = [];
const asks = (tool: string, query: string) =>
  fauxAssistantMessage([fauxToolCall(tool, { query })], { stopReason: 'toolUse' });
const model: Step = (context) => {
  faux.appendResponses([model]);
  const all = context.messages.map(textOf);
  const calls = context.messages.filter(
    (m) => m.role === 'assistant' && m.content.some((b) => b.type === 'toolCall'),
  ).length;
  const [, queries] =
    [...searches].find(
      ([title]) =>
        all.some((x) => x.includes(title)) && all.some((x) => x.includes('does the AI step of')),
    ) ?? [];
  if (queries) {
    fixHeard.push(all.join('\n'));
    answers.splice(
      0,
      answers.length,
      ...context.messages.filter((m) => m.role === 'toolResult').map(textOf),
    );
    if (calls < queries.length) return asks('recall_lessons', queries[calls]!);
  }
  const said = context.messages.findLast(
    (m) => m.role === 'user' && !textOf(m).startsWith('<background>'),
  );
  if (said) heard.set(textOf(said), all);
  const query = said && /^找一下：(.*)$/.exec(textOf(said))?.[1];
  if (query && context.messages.at(-1)!.role === 'user') return asks('recall', query);
  return fauxAssistantMessage([fauxText('ok')]);
};
// 几个会话同时问模型时都要有一条可取
faux.setResponses(Array.from({ length: 16 }, () => model));

let t: TestDb;
let db: Db;
let su: pg.Client;
let sys: SysLoop;
let server: ReturnType<typeof buildApp>;
let A: Space;
/** 另一个空间，测三个上限 */
let B: Space;
let secretId = '';
let runnerAuth = '';
/** 能管主项目的人、老员工、只在另一个项目里的人 */
let lead = '';
let veteran = '';
let outsider = '';
const { settings, mails } = testAccounts();
const sources = testSources(new Map([['code-fake-lessons', code]]));
const rpc = viaGitProxy({ query: (q, v) => su.query(q, v) });

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
async function call(
  method: Method,
  url: string,
  userId: string | null,
  payload?: unknown,
  key?: string,
) {
  const res = await server.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: {
      ...(userId ? { authorization: `Bearer ${signAccessToken(settings, userId)}` } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
    },
  });
  return {
    status: res.statusCode,
    body: (res.body ? res.json() : {}) as Record<string, unknown>,
  };
}
const at = (s: Space) => `/v1/workspaces/${s.workspaceId}`;

/** 新来的人：真的收邀请、真的注册 */
async function join(name: string, role: string, projectIds: string[]) {
  const email = `${crypto.randomUUID().slice(0, 8)}@lessons.test`;
  const inv = await call('POST', `${at(A)}/invitations`, A.userId, {
    role_key: role,
    email,
    project_ids: projectIds,
  });
  expect(inv.status).toBe(201);
  expect((await call('POST', '/v1/auth/otp', null, { email, purpose: 'register' })).status).toBe(
    202,
  );
  const r = await call('POST', '/v1/auth/register', null, {
    email,
    code: /\b(\d{6})\b/.exec(mails.findLast((m) => m.to === email)!.text)![1],
    password: 'correct horse battery 9',
    display_name: name,
    invitation: inv.body.token,
  });
  expect(r.status).toBe(201);
  return r.body.user_id as string;
}

const teach = (userId: string, body: Record<string, unknown>, s = A) =>
  call('POST', `${at(s)}/lessons`, userId, body);
/** 教一句，要成功 */
async function taught(userId: string, body: Record<string, unknown>, s = A) {
  const r = await teach(userId, body, s);
  expect([r.status, r.body.code]).toEqual([201, undefined]);
  return r.body as unknown as CreatedLesson;
}
const remembered = async (userId: string, query = '', s = A) =>
  (await call('GET', `${at(s)}/remembered${query}`, userId)).body as unknown as RememberedList;
const texts = (l: RememberedList) => l.items.map((x) => x.text);
const act = (userId: string, id: string, what: 'approve' | 'reject', body: object, s = A) =>
  call('POST', `${at(s)}/lessons/${id}/${what}`, userId, body);
const drop = (userId: string, id: string, rev: number, s = A) =>
  call('DELETE', `${at(s)}/lessons/${id}?rev=${rev}`, userId);

/** 建一张单，看开轮时冻结的 */
async function opened(userId: string, title: string, projectId = A.projectId) {
  const ticket = await newTicket(
    db,
    { workspaceId: A.workspaceId, projectId, userId },
    { title, body: '点导出以后没有反应' },
  );
  return { ...ticket, snapshot: () => snapshotOf(ticket.flow_id) };
}
const snapshotOf = async (flowId: string) =>
  (
    await su.query<{ s: RoundLesson[] }>(
      'select lessons_snapshot as s from rounds where flow_instance_id = $1',
      [flowId],
    )
  ).rows[0]!.s;
const noticesOf = async (id: string) =>
  (
    await su.query<{ user_id: string }>(
      `select user_id from notifications where event_type = 'lesson_pending' and ref_id = $1`,
      [id],
    )
  ).rows.map((r) => r.user_id);

async function takeStep(flowId: string): Promise<StepAssignment> {
  for (let i = 0; i < 100; i++) {
    const hb = (await rpc(server, runnerAuth, 'heartbeatAndPoll', { free_slots: 8, leases: [] }))
      .body as unknown as HeartbeatResponse;
    const mine = hb.assigned.find((s) => s.flow_instance_id === flowId);
    if (mine) return mine;
    await new Promise((res) => setTimeout(res, 40));
  }
  throw new Error(`no assignment for flow ${flowId}`);
}
const finish = (s: StepAssignment, o: { error?: string; output?: object } = {}) =>
  rpc(server, runnerAuth, 'completeRoundStep', {
    work_item_id: s.work_item_id,
    lease_token: s.lease_token,
    fence: s.fence,
    outcome: o.error ? 'failed' : 'done',
    output: o.output ?? {},
    ...(o.error ? { error: o.error } : {}),
  });
/** 准备好分支，改代码的任务开出来 */
async function toFix(flowId: string) {
  const prep = await takeStep(flowId);
  expect((await finish(prep, { output: { branch: prep.config.branch } })).status).toBe(200);
  await aiStep.playBlindTask(su, db, flowId);
  return aiStep.nodeTask(su, flowId);
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 10 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'lessons-a');
  B = await seedSpace(db, 'lessons-b');
  secretId = await withWorkspaceTx(
    db,
    A,
    async (tx, ctx) => (await insertRow(tx, ctx, projects, { name: '结算', slug: 'pay' })).id,
  );
  server = buildApp({ db, runner: { leaseSeconds: 30, pollMs: 100 }, accounts: settings, sources });
  await server.ready();
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
  });
  lead = await join('王敏', 'proj_lead', [A.projectId]);
  veteran = await join('李娜', 'member', [A.projectId]);
  outsider = await join('周齐', 'member', [secretId]);

  const conn = await call('POST', `${at(A)}/connectors`, A.userId, {
    plugin_id: 'code-fake-lessons',
    name: 'Fake',
    config: {},
    credential: { token: 'tok' },
  });
  const att = await call('POST', `${at(A)}/repos/batch-attach`, A.userId, {
    connector_id: conn.body.id,
    remote_ids: ['21'],
  });
  await call('PATCH', `${at(A)}/repos/${(att.body.items as { id: string }[])[0]!.id}`, A.userId, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });
  const { token } = await withWorkspaceTx(db, A, (tx, ctx) =>
    issueEnrollToken(tx, ctx, { name: 'bot', roles: ['bot'] }),
  );
  const keys = runnerKeys('bot_exec');
  const reg = await call('POST', RUNNER_PATHS.registerRunner, null, {
    enroll_token: token,
    ...keys.fields,
  });
  expect(reg.status).toBe(200);
  runnerAuth = `Runner ${reg.body.runner_id as string}:${keys.secret}`;
}, 60_000);

afterAll(async () => {
  await sys?.stop();
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

describe('教、点头、改、删（第 6 项）', () => {
  it('自己能点头的直接生效；别的等能点头的人，改字点头、不同意、撤回；点过的不能再点', async () => {
    const own = await taught(lead, { text: '前端用 pnpm，不用 npm', project_id: A.projectId });
    expect(own).toMatchObject({ status: 'active', deciders: [], similar: [], replaces: null });

    const asked = await taught(veteran, {
      text: '  **退款** 金额按 <b>分</b> 存 ',
      project_id: A.projectId,
    });
    expect(asked).toMatchObject({ text: '退款 金额按 分 存', status: 'pending' });
    expect(asked.deciders).toContain('王敏');
    expect(await noticesOf(asked.id)).toEqual(expect.arrayContaining([lead, A.userId]));
    expect(await noticesOf(asked.id)).not.toContain(veteran);
    // 提的人点不了头，点头之前能改自己的
    expect((await act(veteran, asked.id, 'approve', { rev: asked.rev })).status).toBe(403);
    const mine = await call('PATCH', `${at(A)}/lessons/${asked.id}`, veteran, {
      text: '退款金额按分存',
      rev: asked.rev,
    });
    expect(mine.status).toBe(200);
    const yes = await act(lead, asked.id, 'approve', {
      rev: mine.body.rev,
      text: '退款金额按分存，不用小数',
    });
    expect(yes.body).toMatchObject({ status: 'active', text: '退款金额按分存，不用小数' });
    const again = await act(lead, asked.id, 'approve', { rev: yes.body.rev });
    expect([again.status, again.body.code]).toEqual([409, 'lesson.not_pending']);
    // 生效以后提的人也改不了
    const late = await call('PATCH', `${at(A)}/lessons/${asked.id}`, veteran, {
      text: 'x',
      rev: yes.body.rev,
    });
    expect(late.status).toBe(403);

    const no = await taught(veteran, { text: '样式都写行内', project_id: A.projectId });
    expect((await act(lead, no.id, 'reject', { rev: no.rev, reason: '不用' })).body.status).toBe(
      'rejected',
    );
    const back = await taught(veteran, { text: '接口都用 GET', project_id: A.projectId });
    expect((await drop(veteran, back.id, back.rev)).status).toBe(204);
    const left = texts(await remembered(lead));
    expect(left).toContain('退款金额按分存，不用小数');
    expect(left).not.toContain('样式都写行内');
    expect(left).not.toContain('接口都用 GET');

    // 全队都用的，要能管这个空间的人点头
    const team = await taught(lead, { text: '提交信息写中文' });
    expect(team).toMatchObject({ status: 'pending' });
    expect((await act(lead, team.id, 'approve', { rev: team.rev })).status).toBe(403);
    expect((await act(A.userId, team.id, 'approve', { rev: team.rev })).status).toBe(200);
  });

  it('空的、太长的、像密码的不收', async () => {
    const dsn = new URL('postgres://db.internal/app');
    dsn.username = 'root';
    dsn.password = crypto.randomUUID();
    for (const [text, reason] of [
      ['   ', 'empty'],
      ['长'.repeat(301), 'too_long'],
      [`连库用 ${dsn.href}`, 'secret'],
    ] as const) {
      const r = await teach(lead, { text, project_id: A.projectId });
      expect([r.status, reason]).toEqual([reason === 'too_long' ? r.status : 422, reason]);
      expect(r.status).toBeGreaterThanOrEqual(400);
      if (r.body.code === 'lesson.text_invalid') expect(r.body.data).toMatchObject({ reason });
    }
  });

  it('很像的换掉旧的：等点头时旧的照用，生效才停用；说两条都留就都在；恢复删掉的', async () => {
    const old = await taught(lead, {
      text: '导出表格走 @acme/print 的 v1 接口',
      project_id: A.projectId,
    });
    const next = await taught(veteran, {
      text: '导出表格走 @acme/print 的 v2 接口',
      project_id: A.projectId,
    });
    expect(next).toMatchObject({
      status: 'pending',
      replaces: { id: old.id },
      similar: [{ id: old.id }],
    });
    expect(texts(await remembered(lead))).toContain(old.text);
    expect((await act(lead, next.id, 'approve', { rev: next.rev })).status).toBe(200);
    expect(texts(await remembered(lead))).not.toContain(old.text);
    const both = await taught(lead, {
      text: old.text,
      project_id: A.projectId,
      replaces_id: null,
    });
    expect(both.replaces).toBeNull();
    expect(texts(await remembered(lead))).toEqual(expect.arrayContaining([old.text, next.text]));

    expect((await drop(lead, both.id, both.rev)).status).toBe(204);
    expect(texts(await remembered(lead))).not.toContain(old.text);
    await restore(A, both.id);
    expect(texts(await remembered(lead))).toContain(old.text);
  });

  it('换掉别人教的那句以后告诉他：只告诉还看得到的人，换自己的不发；撤销以后不用看了', async () => {
    const told = async (userId: string) =>
      (
        await su.query<{ title: string; body: string; ref_id: string; read: boolean }>(
          `select title, body, ref_id, read_at is not null as read from notifications
            where user_id = $1 and event_type = 'lesson_replaced' order by created_at`,
          [userId],
        )
      ).rows;
    const nameOf = async (userId: string) =>
      (await su.query<{ n: string }>('select display_name as n from users where id = $1', [userId]))
        .rows[0]!.n;
    const base = { project_id: A.projectId };
    const old = await taught(veteran, { ...base, text: '日志字段名一律用下划线分词' });
    expect((await act(lead, old.id, 'approve', { rev: old.rev })).status).toBe(200);
    expect(await told(veteran)).toEqual([]);

    // 能点头的人直接换：教旧的那个人收到一条，写着以前和现在
    const next = await taught(lead, {
      ...base,
      text: '日志字段名一律用驼峰分词',
      replaces_id: old.id,
    });
    expect(await told(veteran)).toEqual([
      {
        title: `${await nameOf(lead)}换掉了你教 AI 的一句`,
        body: `以前是「${old.text}」，现在是「${next.text}」`,
        ref_id: next.id,
        read: false,
      },
    ]);
    // 撤销：旧的接着用，那条通知不用看了
    expect(
      (await call('DELETE', `${at(A)}/lessons/${next.id}?rev=${next.rev}&undo=true`, lead)).status,
    ).toBe(204);
    expect(texts(await remembered(lead))).toContain(old.text);
    expect((await told(veteran)).map((x) => x.read)).toEqual([true]);

    // 自己换自己的，点头的是别人：不用告诉自己
    const own = await taught(veteran, {
      ...base,
      text: '日志字段名一律用短横线分词',
      replaces_id: old.id,
    });
    expect((await act(lead, own.id, 'approve', { rev: own.rev })).status).toBe(200);
    // 等点头的换掉别人的：点头时才告诉
    const mine = await taught(lead, { ...base, text: '接口超时一律写三十秒' });
    const his = await taught(veteran, {
      ...base,
      text: '接口超时一律写六十秒',
      replaces_id: mine.id,
    });
    expect(await told(lead)).toEqual([]);
    expect((await act(A.userId, his.id, 'approve', { rev: his.rev })).status).toBe(200);
    expect((await told(lead)).map((x) => x.ref_id)).toEqual([his.id]);
    expect(await told(veteran)).toHaveLength(1);
  });

  it('两个人同时改：晚的那个 409，带上刚改的人；同时点头只成一个', async () => {
    const l = await taught(lead, { text: '时间都存 UTC', project_id: A.projectId });
    const edit = (u: string, text: string) =>
      call('PATCH', `${at(A)}/lessons/${l.id}`, u, { text, rev: l.rev });
    const both = await Promise.all([edit(lead, '时间存 UTC'), edit(A.userId, '时间按本地存')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const lost = both.find((r) => r.status === 409)!;
    expect(lost.body.code).toBe('common.rev_conflict');
    const after = await edit(lead, '再改一次');
    expect(after.body).toMatchObject({
      code: 'common.rev_conflict',
      data: { rev: 1, by: both[0].status === 200 ? '王敏' : 'lessons-a' },
    });

    const w = await taught(veteran, { text: '列表默认每页 20 条', project_id: A.projectId });
    const clicks = await Promise.all([
      act(lead, w.id, 'approve', { rev: w.rev }),
      act(A.userId, w.id, 'approve', { rev: w.rev }),
    ]);
    expect(clicks.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('说代码在哪：那段话要逐字出自看得到的那张单，句子由系统拼，不能改字', async () => {
    const tk = await opened(veteran, '工资条导出的 PDF 是空白');
    const place = { used_for: 'triage', project_id: A.projectId, source_ticket_id: tk.id };
    const wrong = await teach(lead, { ...place, match: '报销单' });
    expect([wrong.status, wrong.body.code]).toEqual([422, 'lesson.text_invalid']);
    const l = await taught(lead, { ...place, match: '工资条导出' });
    expect(l).toMatchObject({ status: 'active', used_for: 'triage', project_id: A.projectId });
    expect(l.text).toContain('工资条导出');
    const row = (await remembered(lead)).items.find((x) => x.ref.id === l.id)!;
    expect(row).toMatchObject({
      can: { edit: false, delete: true },
      from: { kind: 'place', ticket_refs: [expect.stringMatching(/^M-\d+$/)] },
    });
    const edit = await call('PATCH', `${at(A)}/lessons/${l.id}`, lead, { text: 'x', rev: l.rev });
    expect(edit.status).toBe(422);
  });
});

describe('一个列表（第 5 项）', () => {
  it('三处来源排在一起、等我点头的最前；「只有你」的别人看不到；看不到项目的人和另一个空间都没有', async () => {
    const waiting = await taught(veteran, {
      text: '金额展示保留两位',
      project_id: A.projectId,
    });
    const secret = await taught(outsider, { text: '结算单号以 JS 开头', project_id: secretId });
    // 看不到那个项目的人收不到通知
    expect(await noticesOf(secret.id)).toEqual([A.userId]);
    const own = await call('POST', `${at(A)}/ai/memories`, veteran, { text: '我习惯先看日志' });
    expect(own.status).toBe(201);

    const forLead = await remembered(lead);
    expect(forLead.items[0]).toMatchObject({
      ref: { kind: 'shared', id: waiting.id },
      status: 'pending',
      by: { name: '李娜', left: false },
      can: { edit: true, delete: true, decide: true },
      deciders: [],
      used_60d: null,
    });
    expect(forLead.to_decide).toBe(1);
    expect(texts(forLead)).not.toContain('我习惯先看日志');
    expect(texts(forLead)).not.toContain(secret.text);
    expect((await remembered(lead, '?q=JS')).items).toEqual([]);

    const forVeteran = await remembered(veteran);
    expect(forVeteran.to_decide).toBe(0);
    expect(forVeteran.items.every((x) => !x.can.decide)).toBe(true);
    expect(forVeteran.items.find((x) => x.ref.id === waiting.id)!.deciders).toContain('王敏');
    expect(forVeteran.items.find((x) => x.text === '我习惯先看日志')).toMatchObject({
      ref: { kind: 'mine' },
      can: { edit: true, delete: true },
      by: null,
    });
    const team = forVeteran.items.find((x) => x.text === '提交信息写中文')!;
    expect(team.can).toEqual({ edit: false, delete: false, decide: false });
    expect(texts(await remembered(veteran, '?filter=mine'))).toEqual(
      expect.arrayContaining(['我习惯先看日志', waiting.text]),
    );
    expect(texts(await remembered(veteran, '?filter=pending'))).toEqual([waiting.text]);

    // 只在另一个项目里的人：全队的看得到，主项目的一条都没有，点名去动也当它不存在
    const forOutsider = texts(await remembered(outsider));
    expect(forOutsider).toEqual(expect.arrayContaining([secret.text, '提交信息写中文']));
    expect(forOutsider).not.toContain(waiting.text);
    expect((await act(outsider, waiting.id, 'approve', { rev: 0 })).body.code).toBe(
      'lesson.not_found',
    );
    expect((await teach(outsider, { text: 'x', project_id: A.projectId })).status).toBe(404);

    // 只看一个项目的：别的项目的、全空间的、个人的都不在里面；看不到的项目读出来是空的
    const ofProject = texts(await remembered(veteran, `?project=${A.projectId}`));
    expect(ofProject).toContain(waiting.text);
    for (const x of ['提交信息写中文', '我习惯先看日志', secret.text])
      expect(ofProject).not.toContain(x);
    expect((await remembered(veteran, `?project=${secretId}`)).items).toEqual([]);
    expect(texts(await remembered(outsider, `?project=${secretId}`))).toContain(secret.text);

    expect((await remembered(B.userId, '', B)).items).toEqual([]);
    expect((await call('GET', `${at(A)}/remembered`, B.userId)).status).toBe(404);
    expect((await act(A.userId, secret.id, 'approve', { rev: secret.rev })).status).toBe(200);
  });
});

describe('修单带上它', () => {
  it('A 修 B 的项目（第 3 项）：快照里有 B 教的，没有谁的个人记忆，换个人修一条不差', async () => {
    const byLead = await taught(lead, { text: '导出走后台任务', project_id: A.projectId });
    const pending = await taught(veteran, { text: '按钮放右下角', project_id: A.projectId });
    const one = await (await opened(veteran, '报表导出没有反应')).snapshot();
    expect(one).toContainEqual({
      id: byLead.id,
      text: byLead.text,
      scope: 'project',
      via: 'start',
    });
    expect(one).toContainEqual(expect.objectContaining({ text: '提交信息写中文', scope: 'team' }));
    const all = JSON.stringify(one);
    // 个人的、还没点头的、别的项目的、分单用的都不在
    for (const no of ['我习惯先看日志', pending.text, '结算单号', '工资条导出'])
      expect(all).not.toContain(no);
    expect(await (await opened(lead, '报表导出没有反应')).snapshot()).toEqual(one);
  });

  it('不带的时候（第 28 项）：开轮预算是 0，快照为空；能查的次数是 0，没有这个工具；回放空间里没抄进来的，卡住也没有可附的', async () => {
    configureRoundLessons(0);
    try {
      const tk = await opened(lead, '不带记住的那一轮');
      expect(await tk.snapshot()).toEqual([]);
    } finally {
      configureRoundLessons(800);
    }
    expect(recallTools({} as never, 0).map((x) => x.name)).not.toContain('recall_lessons');
    expect(recallTools({} as never, 3).map((x) => x.name)).toContain('recall_lessons');
    const attached = await withWorkspaceTx(db, B, (tx) =>
      moreLessons(
        tx,
        { id: crypto.randomUUID(), projectId: B.projectId, lessonsSnapshot: [] },
        '点导出以后没有反应',
        3,
        'stuck',
      ),
    );
    expect(attached).toEqual([]);
  });

  it('检查第 2 次没过时自动附上几条（第 27 项）：没带过的、最像的；第 1 次和第 3 次都不附', async () => {
    const tk = await opened(lead, '打印预览是空的');
    await toFix(tk.flow_id);
    const shared = await taught(lead, {
      text: 'print-kit 要等字体加载完再渲染',
      project_id: A.projectId,
    });
    await taught(outsider, { text: 'print-kit 渲染前要登录', project_id: secretId });
    await call('POST', `${at(A)}/ai/memories`, lead, { text: 'print-kit 渲染我来看' });
    const refuse = async () => {
      await aiStep.playTask(su, db, tk.flow_id, {
        delivery: { root_cause: 'a', summary: 'b', verification: 'c' },
        changes: [
          {
            repo: 'demo-web',
            head_sha: crypto.randomBytes(20).toString('hex'),
            files: ['M src/a.ts'],
          },
        ],
      });
      await finish(await takeStep(tk.flow_id), {
        error: 'replay failed: head-tests-web',
        output: { logs: { 'head-tests-web': 'print-kit 渲染失败：字体没有加载' } },
      });
    };
    const related = async () => (await aiStep.nodeMaterial(su, tk.flow_id)).maybe_related;
    await refuse();
    await aiStep.nodeTask(su, tk.flow_id);
    expect(await related()).toBeUndefined();

    await refuse();
    await aiStep.nodeTask(su, tk.flow_id);
    const given = (await related()) as { items: string[] };
    expect(given.items).toContain(shared.text);
    expect(given.items.length).toBeLessThanOrEqual(3);
    expect(JSON.stringify(given)).not.toMatch(/登录|我来看/);
    const stuck = (await tk.snapshot()).filter((l) => l.via === 'stuck');
    expect(stuck.map((l) => l.text)).toEqual(given.items);
    // 开轮时带过的不重复附
    const began = (await tk.snapshot()).filter((l) => l.via === 'start').map((l) => l.id);
    expect(stuck.some((l) => began.includes(l.id))).toBe(false);

    // 第 3 次没过，人点重试接着修：不再附
    await refuse();
    await expect
      .poll(async () => (await call('GET', `${at(A)}/tickets/${tk.id}`, lead)).body.status)
      .toBe('needs_help');
    expect((await call('POST', `${at(A)}/tickets/${tk.id}/retry`, lead, {})).status).toBe(200);
    await aiStep.nodeTask(su, tk.flow_id);
    expect(await related()).toBeUndefined();
    expect((await tk.snapshot()).filter((l) => l.via === 'stuck')).toEqual(stuck);
  });
});

describe('AI 同事用它', () => {
  let workerDb: Db;
  let notes: Notifications;
  let worker: AiWorker;
  const errors: unknown[] = [];
  beforeAll(async () => {
    workerDb = createDb(`${t.appUrl}?application_name=lessons-worker`, { max: 16 });
    notes = notifications(workerDb);
    const deps = {
      db: workerDb,
      vault: localVault(workerDb, sources, undefined),
      plugins: undefined,
      evidenceDir: os.tmpdir(),
    };
    worker = await startAiWorker({
      db: workerDb,
      settings: { ...AI_WORKER_DEFAULTS, pollMs: 60, modelRetryMs: 50, failureBackoffMs: 100 },
      name: 'lessons-worker',
      notifications: notes,
      tools: [...workTools(deps), ...recallTools(deps, 3), ...findCodeTools(deps)],
      reviewer: null,
      streams: () => faux.provider,
      onError: (e) => errors.push(e),
    });
  });
  afterAll(async () => {
    await worker?.stop(1000);
    await notes?.close();
    await workerDb?.close();
    expect(errors).toEqual([]);
  });

  /** 在一个项目的对话里说一句，等它答完，看模型读到了什么；全队的知识按项目带，全局 AI 里不带 */
  async function say(userId: string, text: string, projectId = A.projectId) {
    const who = { userId, workspaceId: A.workspaceId };
    const { id: here } = await openProjectSession(db, who, projectId);
    heard.delete(text);
    await aiCommand(
      db,
      who,
      {
        type: 'send',
        session_id: here,
        mode: 'auto',
        text,
        client_msg_id: crypto.randomUUID(),
      } as AiCommand,
      aiWaker(db),
    );
    await expect
      .poll(async () => heard.has(text) && (await readAiSession(db, who, here, {})).turn === null, {
        timeout: 20_000,
        interval: 50,
      })
      .toBe(true);
    return heard.get(text)!;
  }
  /** 背景里全队教过的那一段 */
  const teamPart = (all: string[]) =>
    /What this team has taught you\n((?:- .*\n?)+)/.exec(all.join('\n'))?.[1] ?? '';

  it('新员工和老员工一样（第 4 项）：修单快照、背景里全队的部分、查到的都逐条相同，老员工自己的一条都不在', async () => {
    const tell = await taught(veteran, {
      text: '导出的文件名带上日期',
      project_id: A.projectId,
    });
    expect((await act(lead, tell.id, 'approve', { rev: tell.rev })).status).toBe(200);
    for (const text of ['我只看导出相关的单', '导出的文件我习惯放桌面'])
      await call('POST', `${at(A)}/ai/memories`, veteran, { text });
    // 攒着等本人说要不要告诉全队的（SE9b 才有入口）
    await su.query(
      `update memory_items set share = 'suggested', project_id = $1 where text = '导出的文件我习惯放桌面'`,
      [A.projectId],
    );
    const newcomer = await join('新来的', 'member', [A.projectId]);

    const old = await (await opened(veteran, '导出文件打不开')).snapshot();
    expect(old.map((l) => l.text)).toContain(tell.text);
    expect(await (await opened(newcomer, '导出文件打不开')).snapshot()).toEqual(old);
    expect(JSON.stringify(old)).not.toMatch(/我只看|放桌面/);

    const seenByOld = await say(veteran, '导出这块要注意什么');
    const seenByNew = await say(newcomer, '导出这块要注意什么');
    expect(teamPart(seenByOld)).toContain(`${tell.text}`);
    expect(teamPart(seenByNew)).toBe(teamPart(seenByOld));
    for (const own of ['我只看导出相关的单', '导出的文件我习惯放桌面'])
      expect(seenByOld.join('\n')).toContain(own);
    expect(seenByNew.join('\n')).not.toMatch(/我只看|放桌面/);
  });

  it('找代码也一样（第 4 项）：新员工和老员工说同一句，带上的逐条相同；个人的、看不到的项目的都不在', async () => {
    // 有两处代码才要找
    const conn = (await su.query<{ id: string }>('select id from connectors limit 1')).rows;
    const att = await call('POST', `${at(A)}/repos/batch-attach`, A.userId, {
      connector_id: conn[0]!.id,
      remote_ids: ['22'],
    });
    await call('PATCH', `${at(A)}/repos/${(att.body.items as { id: string }[])[0]!.id}`, A.userId, {
      access_mode: 'read_write',
      project_id: secretId,
    });
    // 那段话要出自一张看得到的单
    const triage = async (userId: string, match: string, projectId: string) =>
      taught(userId, {
        used_for: 'triage',
        match,
        project_id: projectId,
        source_ticket_id: (await opened(A.userId, `${match}，点了没反应`, projectId)).id,
        replaces_id: null,
      });
    const shown = [
      await triage(lead, '月报', A.projectId),
      await triage(lead, '导出月报', A.projectId),
    ];
    const secret = await triage(A.userId, '月报空白', secretId);
    await call('POST', `${at(A)}/ai/memories`, veteran, { text: '月报的单我先看' });
    const newcomer = await join('又来一位', 'member', [A.projectId]);

    const find = async (userId: string) => {
      const r = await call('POST', `${at(A)}/requests`, userId, { text: '导出月报空白' });
      expect([r.status, r.body.status]).toEqual([201, 'finding']);
      const prompt = async () => {
        await runFindCode(db, DEFAULT_FIND_SETTINGS, 'test-sys', aiWaker(db));
        const { rows } = await su.query<{ text: string }>(
          `select payload ->> 'text' as text from ai_inbox where client_msg_id like $1`,
          [`find:${r.body.id as string}:%`],
        );
        return rows[0]?.text ?? '';
      };
      await expect.poll(prompt, { timeout: 15_000, interval: 50 }).not.toBe('');
      return prompt();
    };
    const linesOf = (prompt: string) =>
      [...prompt.matchAll(/- \[[0-9a-f-]{36}\] .*/g)].map((m) => m[0]);
    const byOld = await find(veteran);
    const byNew = await find(newcomer);
    expect(linesOf(byOld)).toHaveLength(shown.length);
    for (const l of shown) expect(linesOf(byOld).join()).toContain(l.id);
    expect(linesOf(byNew)).toEqual(linesOf(byOld));
    for (const p of [byOld, byNew]) {
      expect(p).not.toContain(secret.id);
      expect(p).not.toContain('我先看');
    }
  });

  it('recall：全队的和本人的一起找；看不到的项目、别人的都查不到，背景里也没有（第 5 项）', async () => {
    const forVeteran = (await say(veteran, '找一下：导出的文件')).at(-1)!;
    expect(forVeteran).toContain('- [team] 导出的文件名带上日期');
    expect(forVeteran).toContain('- [person] 导出的文件我习惯放桌面');
    const forOutsider = await say(outsider, '找一下：导出的文件，结算单号', secretId);
    expect(forOutsider.at(-1)).toContain('- [team] 结算单号以 JS 开头');
    expect(forOutsider.join('\n')).not.toMatch(/文件名带上日期|放桌面|导出走后台任务/);
    expect(teamPart(forOutsider)).toContain('[结算] 结算单号以 JS 开头');
  });

  it('recall_lessons（第 27 项）：换一种说法查得到，个人的和别的项目的没有，带过的不重复，第 4 次退回', async () => {
    const title = '合同盖章位置偏了';
    const queries = ['盖章的坐标怎么算', '盖章的坐标怎么算', '印章图片从哪取', '还有别的吗'];
    searches.set(title, queries);
    const started = await taught(lead, {
      text: '盖章前先把页面缩放还原成 1',
      project_id: A.projectId,
    });
    const tk = await opened(lead, title);
    expect((await tk.snapshot()).map((l) => l.id)).toContain(started.id);
    // 开修以后才教的，这一轮带不上，要查才有
    const later = await taught(lead, {
      text: '盖章坐标按 PDF 左下角算',
      project_id: A.projectId,
    });
    await taught(outsider, { text: '盖章坐标按结算页右上角算', project_id: secretId });
    for (const u of [lead, veteran])
      await call('POST', `${at(A)}/ai/memories`, u, { text: '盖章坐标的单子先给我看' });
    // 每个人都写了「个性化」，修单里一个字都不带（第 18 条、第 50 条第 7 项）
    await su.query(`update users set ai_instructions = '叫我老刘，先说结论'`);
    await toFix(tk.flow_id);
    await expect.poll(() => answers.length, { timeout: 20_000, interval: 50 }).toBe(4);

    expect(fixHeard.length).toBeGreaterThan(0);
    expect(fixHeard.join('\n')).not.toMatch(/老刘|How this person wants you to talk/);
    expect(answers[0]).toContain(later.text);
    expect(answers[1]).not.toContain(later.text);
    expect(answers[3]).toContain('already searched 3 times');
    expect(answers.join('\n')).not.toMatch(/右上角|先给我看|缩放还原/);
    const now = await tk.snapshot();
    expect(now.filter((l) => l.id === later.id)).toEqual([
      { id: later.id, text: later.text, scope: 'project', via: 'recall' },
    ]);
    expect(now.find((l) => l.id === started.id)!.via).toBe('start');
    expect(new Set(now.map((l) => l.id)).size).toBe(now.length);
  });
});

/** 从操作记录里恢复删掉的那条 */
async function restore(s: Space, id: string) {
  const log = await call(
    'GET',
    `${at(s)}/operation-logs?segment=deleted&entity_type=shared_lessons`,
    s.userId,
  );
  const op = (log.body.items as { id: string }[])[0]!;
  const path = `${at(s)}/operation-logs/${op.id}`;
  const { state_digest } = (await call('GET', `${path}/restore-preview`, s.userId)).body;
  const r = await call('POST', `${path}/restore`, s.userId, { state_digest }, id);
  expect([r.status, r.body.code]).toEqual([200, undefined]);
  return id;
}

describe('上限（第 6 项）', () => {
  it.each([
    ['每个项目 50 条', () => ({ project_id: B.projectId }), 50],
    ['全团队 30 条', () => ({}), 30],
    ['分单用的 100 条', () => ({ used_for: 'triage' }), 100],
  ])('%s：满了再教 409，换掉一条旧的不占位置', async (_name, where, max) => {
    const one = (n: number) =>
      taught(B.userId, { ...where(), text: `第 ${n} 条`, replaces_id: null }, B);
    const first = await one(0);
    for (let n = 1; n < max; n++) await one(n);
    const full = await teach(B.userId, { ...where(), text: '放不下的', replaces_id: null }, B);
    expect([full.status, full.body.code]).toEqual([409, 'lesson.active_limit']);
    expect(full.body.data).toMatchObject({ max });
    const swapped = await taught(
      B.userId,
      { ...where(), text: '换进来的', replaces_id: first.id },
      B,
    );
    expect(swapped).toMatchObject({ status: 'active', replaces: { id: first.id } });

    if (max !== 30) return;
    // 删一条又补满，再恢复删掉的那条：没有位置，回到等点头
    expect((await drop(B.userId, swapped.id, swapped.rev, B)).status).toBe(204);
    await one(max);
    await restore(B, swapped.id);
    const back = (await remembered(B.userId, '?filter=pending', B)).items;
    expect(back).toMatchObject([{ ref: { id: swapped.id }, can: { decide: true } }]);
  });

  it('每人同时等点头的 10 条；点完一条又能提', async () => {
    const before = (await remembered(outsider, '?filter=pending')).items.length;
    const ids: CreatedLesson[] = [];
    const one = (n: number) =>
      teach(outsider, { text: `等点头 ${n}`, project_id: secretId, replaces_id: null });
    for (let n = before; n < 10; n++) ids.push((await one(n)).body as unknown as CreatedLesson);
    const over = await one(10);
    expect([over.status, over.body.code]).toEqual([409, 'lesson.pending_limit']);
    expect((await act(A.userId, ids[0]!.id, 'reject', { rev: ids[0]!.rev })).status).toBe(200);
    expect((await one(11)).status).toBe(201);
  });
});
