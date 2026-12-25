// 同一个问题只修一遍 (docs/06 §16.22 第 44 条): reports are put together and taken apart, always one level deep;
// who may not see a ticket learns nothing of it; everyone who said it hears once when it can be used, or is
// not fixed after all; what a person may not put together. The AI's judgement: ai/same-check.int.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RequestStats, RequestView, TicketDetail } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  environments,
  projects,
  releaseTasks,
  repos,
  repoTargets,
  roleBindings,
  roles,
  rounds,
  ticketAssignees,
  ticketRequests,
  tickets,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow, updateRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { tellUsable } from '../src/service/round-notice.ts';
import { joinTo } from '../src/service/same-service.ts';
import { cancelTicket } from '../src/service/ticket-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
let evidenceDir = '';
let hiddenProject = '';
const { settings } = testAccounts();
/** `lin`, `wang`, `zhou`, `fixer` say things in A and never see the hidden project */
const uid = {} as Record<'owner' | 'lin' | 'wang' | 'zhou' | 'fixer', string>;
type Who = keyof typeof uid;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers of many routes, each checked by its test
type Res = { status: number; body: any };
const headers = (who: Who) => ({
  authorization: `Bearer ${signAccessToken(settings, uid[who])}`,
  'idempotency-key': crypto.randomUUID(),
});
async function call(who: Who, method: string, url: string, payload?: unknown): Promise<Res> {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    payload: payload as object,
    headers: headers(who),
  });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
const asOwner = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, fn);
/** said, and made at once: no AI here */
async function say(who: Who, text: string, more: object = {}): Promise<RequestView> {
  const r = await call(who, 'POST', '/requests', {
    text,
    fields: { project_id: A.projectId },
    ...more,
  });
  expect(r).toMatchObject({ status: 201, body: { status: 'ticketed' } });
  return r.body as RequestView;
}
const view = async (who: Who, id: string) =>
  (await call(who, 'GET', `/requests/${id}`)).body as RequestView;
const detail = async (who: Who, id: string) =>
  (await call(who, 'GET', `/tickets/${id}`)).body as TicketDetail;
const reports = async (who: Who, ticketId: string) =>
  ((await call(who, 'GET', `/requests?ticket_id=${ticketId}`)).body.items as RequestView[]).map(
    (r) => r.id,
  );
const split = async (who: Who, id: string) =>
  call(who, 'POST', `/requests/${id}/split`, { rev: (await view(who, id)).rev });
const merge = async (who: Who, from: string, into: string, rev?: number) =>
  call(who, 'POST', `/tickets/${from}/merge`, {
    into,
    rev: rev ?? (await detail('owner', from)).rev,
  });
const rowOf = async (id: string) =>
  (await su.query('select * from ticket_requests where id = $1', [id])).rows[0] as {
    status: string;
    joined_to: string | null;
    ticket_id: string | null;
    same: Record<string, unknown> | null;
  };
const openTickets = async (match: string) =>
  (
    await su.query<{ id: string }>(
      `select id from tickets where deleted_at is null and body like $1 order by created_at`,
      [`%${match}%`],
    )
  ).rows.map((r) => r.id);

/** one more says it, and it goes with a ticket, as the AI puts it there */
async function join(who: Who, text: string, into: RequestView): Promise<RequestView> {
  const id = await asOwner(async (tx, ctx) => {
    const [first] = await tx.select().from(ticketRequests).where(eq(ticketRequests.id, into.id));
    const r = await insertRow(tx, ctx, ticketRequests, {
      origin: 'manual',
      text,
      createdBy: uid[who],
      scopeUserId: uid[who],
      status: 'finding',
    });
    await joinTo(tx, ctx, r, first!, { by: 'ai', evidence: [{ kind: 'words', text: '补卡失败' }] });
    return r.id;
  });
  return view(who, id);
}

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
]);
async function upload(who: Who, name: string) {
  const res = await server.inject({
    method: 'POST',
    url: `/v1/workspaces/${A.workspaceId}/request-files?name=${encodeURIComponent(name)}`,
    payload: PNG,
    headers: { ...headers(who), 'content-type': 'image/png' },
  });
  return (res.json() as { id: string }).id;
}
const setStatus = (id: string, status: string, reason: string | null = null) =>
  su.query('update tickets set status = $2, close_reason = $3 where id = $1', [id, status, reason]);
const usable = (id: string) => asOwner((tx, ctx) => tellUsable(tx, ctx, id));
const told = async (requestId: string) =>
  (
    await su.query<{ user_id: string; event_type: string; title: string; body: string }>(
      `select user_id, event_type, title, body from notifications
        where ref_id = $1 and event_type in ('request_fixed', 'request_dropped')`,
      [requestId],
    )
  ).rows;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'same-a');
  uid.owner = A.userId;
  evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-same-'));
  server = buildApp({
    db,
    evidenceDir,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  await asOwner(async (tx, ctx) => {
    hiddenProject = (await insertRow(tx, ctx, projects, { name: '机密项目', slug: 'hid' })).id;
    for (const projectId of [A.projectId, hiddenProject]) {
      const r = await insertRow(tx, ctx, repos, {
        sourceType: 'local',
        path: `demo/${projectId}`,
        cloneUrl: `file:///nowhere/${projectId}.git`,
        defaultBranch: 'main',
      });
      await insertRow(tx, ctx, repoTargets, {
        projectId,
        repoId: r.id,
        probeState: 'done',
        autoDetectedMeta: {
          default_branch: 'main',
          build_command: 'pnpm build',
          asset_url_patterns: [],
        },
      });
    }
    for (const [name, display] of [
      ['lin', '林某'],
      ['wang', '王敏'],
      ['zhou', '周宁'],
      ['fixer', '修复人'],
    ] as const) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}@same.test`, displayName: display })
        .returning();
      uid[name] = u!.id;
      const role = await insertRow(tx, ctx, roles, {
        key: `r-${name}`,
        permissions: ['core:tickets:view', 'core:tickets:create'],
      });
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: role.id,
        scopeType: 'project',
        scopeId: A.projectId,
      });
    }
  });
}, 60_000);
afterAll(async () => {
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
  fs.rmSync(evidenceDir, { recursive: true, force: true });
});

describe('合到一起、分开', () => {
  it('自动合的只有一张单；分开后各一张，互相不再合回去', async () => {
    const first = await say('lin', '甲一 补卡点了提交没反应');
    const second = await join('wang', '甲一 补卡失败，一直转圈', first);
    expect(await openTickets('甲一')).toEqual([first.ticket!.id]);
    expect(second).toMatchObject({
      status: 'joined',
      ticket: { id: first.ticket!.id },
      said_by: '王敏',
      joined: { by: 'ai', first: { name: '林某', me: false }, evidence: [{ kind: 'words' }] },
      can: { split: true },
    });
    const d = await detail('wang', first.ticket!.id);
    expect(d.title).toBe(first.ticket!.title);
    expect(await reports('wang', first.ticket!.id)).toEqual([second.id, first.id]);
    const mine = (await call('wang', 'GET', '/tickets')).body.items as {
      id: string;
      people: number;
      said_by_me: boolean;
    }[];
    expect(mine.find((x) => x.id === first.ticket!.id)).toMatchObject({
      people: 2,
      said_by_me: true,
    });

    const apart = await split('wang', second.id);
    expect(apart).toMatchObject({ status: 200, body: { status: 'ticketed', joined: null } });
    expect(apart.body.ticket.id).not.toBe(first.ticket!.id);
    expect(await openTickets('甲一')).toHaveLength(2);
    expect((await rowOf(first.id)).same?.not_same).toEqual([second.id]);
    expect((await rowOf(second.id)).same).toMatchObject({
      not_same: [first.id],
      split_from: first.ticket!.id,
    });
    // 分开过的不再出现在对方可以合的里面
    expect(await reports('wang', first.ticket!.id)).toEqual([first.id]);
    // 没有挂着的再分一次：退回
    expect(await split('wang', second.id)).toMatchObject({ body: { code: 'request.not_joined' } });
  });

  it('手动合掉的那张从列表里去掉，旧链接说合到了哪张；分开以后编号不变', async () => {
    const a = await say('lin', '乙一 导出少一列');
    const b = await say('wang', '乙一 导出的表格不全');
    const no = b.ticket!.no;
    const out = await merge('owner', b.ticket!.id, a.ticket!.id);
    expect(out).toMatchObject({ status: 200, body: { id: a.ticket!.id } });
    expect(await openTickets('乙一')).toEqual([a.ticket!.id]);
    expect(await view('wang', b.id)).toMatchObject({
      status: 'joined',
      joined: { by: 'person', by_name: 'same-a' },
    });
    expect(await call('wang', 'GET', `/tickets/${b.ticket!.id}`)).toMatchObject({
      status: 409,
      body: { code: 'ticket.merged', data: { ticket_id: a.ticket!.id, no: a.ticket!.no, was: no } },
    });
    const back = await split('wang', b.id);
    expect(back.body.ticket.no).toBe(no);
    // 旧链接跟到分开后的那张
    expect((await detail('wang', back.body.ticket.id)).no).toBe(no);
  });

  it('只有一层：带着两条的主提单被合走，三条都挂在第三张上；换地方时跟着走', async () => {
    const a = await say('lin', '丙一 首页白屏');
    const b = await join('wang', '丙一 打开是白的', a);
    const c = await join('zhou', '丙一 首页什么都没有', a);
    const z = await say('fixer', '丙一 首页空白');
    expect((await merge('owner', a.ticket!.id, z.ticket!.id)).status).toBe(200);
    for (const r of [a, b, c])
      expect(await rowOf(r.id)).toMatchObject({
        status: 'joined',
        joined_to: z.id,
        ticket_id: null,
      });
    expect(await detail('owner', z.ticket!.id)).toMatchObject({ id: z.ticket!.id });
    expect(await reports('owner', z.ticket!.id)).toHaveLength(4);

    const moved = await call('owner', 'POST', `/requests/${z.id}/not-here`, {
      place: hiddenProject,
      rev: (await view('owner', z.id)).rev,
    });
    expect(moved).toMatchObject({ status: 200, body: { place: { project_id: hiddenProject } } });
    expect(await reports('owner', moved.body.ticket.id)).toHaveLength(4);
    // 看不到新地方的人：只剩进度
    const far = await view('lin', a.id);
    expect(far).toMatchObject({ ticket: null, joined: null, progress: 'fixing' });
    expect(far.can.split).toBe(false);
    expect(JSON.stringify(far)).not.toMatch(/机密项目|修复人/);
    expect(await call('lin', 'GET', `/tickets/${a.ticket!.id}`)).toMatchObject({
      status: 404,
      body: { code: 'ticket.not_found' },
    });
  });

  it('最早提的人：能用以后点「还没好」另开一张，图还在，点两次只有一张；还没能用时不行', async () => {
    const file = await upload('lin', '白屏.png');
    const a = await say('lin', '丁一 审批点不动', { file_ids: [file] });
    expect(a.can.split).toBe(false);
    expect(await split('lin', a.id)).toMatchObject({
      status: 409,
      body: { code: 'request.not_joined' },
    });
    await setStatus(a.ticket!.id, 'done', 'completed');
    const { rev, can } = await view('lin', a.id);
    expect(can.split).toBe(true);
    const both = await Promise.all(
      [0, 1].map(() => call('lin', 'POST', `/requests/${a.id}/split`, { rev })),
    );
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect(new Set(both.map((x) => x.body.id)).size).toBe(1);
    const again = both[0]!.body as RequestView;
    expect(again.id).not.toBe(a.id);
    expect(await openTickets('丁一')).toHaveLength(2);
    expect(await detail('lin', a.ticket!.id)).toMatchObject({ status: 'done' });
    const fresh = await detail('lin', again.ticket!.id);
    expect(fresh.attachments).toMatchObject([{ name: '白屏.png' }]);
    const picture = await server.inject({
      url: `/v1/workspaces/${A.workspaceId}/evidence/${fresh.attachments[0]!.id}`,
      headers: headers('lin'),
    });
    expect(picture.rawPayload.equals(PNG)).toBe(true);
    expect((await view('lin', a.id)).can.split).toBe(false);
  });

  it('主提单还没有单时被「不修了」：最早挂上的那条接着找，其余挂到它上面', async () => {
    const a = await say('lin', '戊一 上传失败');
    const b = await join('wang', '戊一 传不上去', a);
    const c = await join('zhou', '戊一 上传转圈', a);
    const r = await call('lin', 'POST', `/requests/${a.id}/not-here`, {
      rev: (await view('lin', a.id)).rev,
    });
    expect(r.body).toMatchObject({ status: 'finding', ticket: null });
    expect((await call('lin', 'DELETE', `/requests/${a.id}?rev=${r.body.rev}`)).status).toBe(200);
    expect(await rowOf(b.id)).toMatchObject({ status: 'finding', joined_to: null });
    expect(await rowOf(c.id)).toMatchObject({ status: 'joined', joined_to: b.id });
  });
});

describe('看不到的不露出来', () => {
  it('同一句话，看不到的项目里有没有人提过，回来的一模一样', async () => {
    const ask = async (text: string) => {
      const r = await say('zhou', text);
      const d = await detail('zhou', r.ticket!.id);
      // 每一条都不同的那些不比
      return JSON.stringify([r, d])
        .replaceAll(text, '<text>')
        .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')
        .replace(/M-\d+/g, '<no>')
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<at>');
    };
    const before = await ask('己一 工资条金额不对');
    const there = await call('owner', 'POST', '/requests', {
      text: '己二 工资条金额不对',
      fields: { project_id: hiddenProject },
    });
    expect(there.body.status).toBe('ticketed');
    expect(await ask('己二 工资条金额不对')).toBe(before);

    // 手动合过去：看不到那张，和没有它一样
    const mine = await say('zhou', '己三');
    const rev = (await detail('zhou', mine.ticket!.id)).rev;
    const hidden = await merge('zhou', mine.ticket!.id, there.body.ticket.id, rev);
    expect(hidden).toEqual(await merge('zhou', mine.ticket!.id, crypto.randomUUID(), rev));
    expect(hidden).toMatchObject({ status: 404, body: { code: 'ticket.not_found' } });
  });

  it('合完失去权限的只看得到进度，事件和通知里都没有那张单', async () => {
    const a = await say('lin', '庚一 打卡两次');
    const b = await join('wang', '庚一 重复打卡', a);
    const off = (on: boolean) =>
      su.query(
        `update role_bindings set deleted_at = ${on ? 'now()' : 'null'} where user_id = $1`,
        [uid.wang],
      );
    await off(true);
    const v = await view('wang', b.id);
    expect(v).toMatchObject({
      text: '庚一 重复打卡',
      ticket: null,
      joined: null,
      place: null,
      progress: 'fixing',
    });
    expect(JSON.stringify(v)).not.toContain(a.ticket!.id);
    expect(JSON.stringify(v)).not.toContain('林某');
    await setStatus(a.ticket!.id, 'done', 'completed');
    await usable(a.ticket!.id);
    const [note] = await told(b.id);
    expect(note).toMatchObject({ user_id: uid.wang });
    expect(`${note!.title}${note!.body}`).not.toMatch(/林某|M-\d|打卡两次/);
    await off(false);
  });
});

describe('告诉说过的每个人', () => {
  /** a release to production took effect */
  const live = (ticketId: string) =>
    asOwner(async (tx, ctx) => {
      const [round] = await tx.select().from(rounds).where(eq(rounds.ticketId, ticketId));
      const repo = await insertRow(tx, ctx, repos, {
        sourceType: 'local',
        path: `demo/${ticketId}`,
        cloneUrl: `file:///nowhere/${ticketId}.git`,
        defaultBranch: 'main',
      });
      const env = await insertRow(tx, ctx, environments, {
        projectId: A.projectId,
        envCode: `prod-${ticketId.slice(0, 6)}`,
        envTier: 'production',
        name: '正式环境',
        entryUrl: 'https://web.test',
      });
      await insertRow(tx, ctx, releaseTasks, {
        projectId: A.projectId,
        ticketId,
        roundId: round!.id,
        repoId: repo.id,
        environmentId: env.id,
        seqNo: 900,
        sourceBranch: 'fix/x',
        status: 'effective',
      });
    });

  it('审核通过还不说；发到正式了每人一条，重复触发、说过几遍都不多发，修复人不发', async () => {
    const a = await say('lin', '辛一 列表排序不对');
    const b = await join('wang', '辛一 顺序乱了', a);
    const twice = await join('wang', '辛一 又乱了', a);
    const c = await join('fixer', '辛一 排序', a);
    await asOwner((tx, ctx) =>
      insertRow(tx, ctx, ticketAssignees, {
        projectId: A.projectId,
        ticketId: a.ticket!.id,
        userId: uid.fixer,
        source: 'manual',
      }),
    );
    await setStatus(a.ticket!.id, 'approved');
    await usable(a.ticket!.id);
    for (const r of [a, b, twice, c]) expect(await told(r.id)).toEqual([]);
    await live(a.ticket!.id);
    await usable(a.ticket!.id);
    await usable(a.ticket!.id);
    const all = (await Promise.all([a, b, twice, c].map((r) => told(r.id)))).flat();
    expect(all.map((n) => [n.user_id, n.event_type]).sort()).toEqual(
      [
        [uid.lin, 'request_fixed'],
        [uid.wang, 'request_fixed'],
      ].sort(),
    );
    // 各写各说的那句
    expect((await told(a.id))[0]!.title).toContain('辛一 列表排序不对');
    expect((await told(b.id))[0]!.title).toContain('辛一 顺序乱了');
    // 挂着的人能用以后还能单独开
    expect((await view('wang', b.id)).can.split).toBe(true);
  });

  it('不修了：谁取消的、为什么，各一条，取消的人自己不发', async () => {
    const a = await say('lin', '壬一 按钮错位');
    const b = await join('wang', '壬一 按钮歪了', a);
    await asOwner(async (tx, ctx) => {
      const [k] = await tx.select().from(tickets).where(eq(tickets.id, a.ticket!.id));
      await cancelTicket(tx, ctx, k!, { said: { by: uid.lin, reason: '换新页面了' } });
    });
    expect(await told(a.id)).toEqual([]);
    expect(await told(b.id)).toMatchObject([
      {
        user_id: uid.wang,
        event_type: 'request_dropped',
        body: expect.stringContaining('换新页面了'),
      },
    ]);
    expect((await told(b.id))[0]!.body).toContain('林某');
    expect(await detail('wang', a.ticket!.id)).toMatchObject({
      cancelled: { by_name: '林某', reason: '换新页面了' },
    });
    // 单独修我这个：马上开一张
    expect(await split('wang', b.id)).toMatchObject({ body: { status: 'ticketed' } });
  });
});

describe('手动合并合不了的', () => {
  it('不在一个项目、已审核通过、对方已经结束、没有权限；版本旧了也不行', async () => {
    const a = await say('lin', '癸一 甲');
    const b = await say('lin', '癸一 乙');
    const far = await call('owner', 'POST', '/requests', {
      text: '癸一 丙',
      fields: { project_id: hiddenProject },
    });
    const code = async (r: Promise<Res>) => {
      const x = await r;
      return [x.status, x.body.code];
    };
    expect(await code(merge('owner', a.ticket!.id, far.body.ticket.id))).toEqual([
      409,
      'ticket.merge_other_project',
    ]);
    expect(await code(merge('lin', a.ticket!.id, b.ticket!.id))).toEqual([403, 'auth.forbidden']);
    expect((await detail('lin', a.ticket!.id)).can.merge).toBe(false);
    expect((await merge('owner', a.ticket!.id, b.ticket!.id, 99)).status).toBe(409);
    await setStatus(b.ticket!.id, 'done', 'completed');
    expect(await code(merge('owner', a.ticket!.id, b.ticket!.id))).toEqual([
      409,
      'ticket.merge_closed',
    ]);
    await setStatus(b.ticket!.id, 'fixing');
    await setStatus(a.ticket!.id, 'approved');
    expect(await code(merge('owner', a.ticket!.id, b.ticket!.id))).toEqual([
      409,
      'ticket.merge_approved',
    ]);
    expect(await openTickets('癸一')).toHaveLength(3);
  });

  it('「不是」以后两边都不再提；合掉的单不能从操作记录里单独恢复；近 30 天的数', async () => {
    const a = await say('lin', '子一 甲');
    const b = await say('wang', '子一 乙');
    await asOwner((tx, ctx) =>
      updateRow(tx, ctx, ticketRequests, b.id, {
        same: { maybe: [{ ticket_id: a.ticket!.id, why: '都说补卡' }] },
      } as never),
    );
    const d = await detail('owner', b.ticket!.id);
    expect(d.maybe_same).toMatchObject([{ ticket_id: a.ticket!.id, why: '都说补卡' }]);
    const no = await call('owner', 'POST', `/tickets/${b.ticket!.id}/not-same`, {
      ticket_id: a.ticket!.id,
      rev: d.rev,
    });
    expect(no).toMatchObject({ status: 200, body: { maybe_same: [] } });
    expect((await rowOf(a.id)).same?.not_same).toEqual([b.id]);
    expect((await rowOf(b.id)).same?.not_same).toEqual([a.id]);

    // 人自己又合到一起：之前说的「不是」就不算了
    expect((await merge('owner', b.ticket!.id, a.ticket!.id)).status).toBe(200);
    expect((await rowOf(a.id)).same?.not_same ?? []).toEqual([]);
    const { rows } = await su.query<{ id: string }>(
      `select id from events where entity_type = 'tickets' and entity_id = $1
          and action_kind = 'soft_delete'`,
      [b.ticket!.id],
    );
    const log = `/operation-logs/${rows[0]!.id}`;
    const { state_digest } = (await call('owner', 'GET', `${log}/restore-preview`)).body;
    const back = await call('owner', 'POST', `${log}/restore`, { state_digest });
    expect(back).toMatchObject({ status: 409, body: { code: 'ticket.merged' } });

    const stats = (await call('owner', 'GET', '/requests/stats?days=30')).body as RequestStats;
    expect(stats.joined).toBeGreaterThan(5);
    expect(stats.split).toBeGreaterThan(1);
  });
});
