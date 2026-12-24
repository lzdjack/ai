// 顶栏搜索 (docs/06 §18): what a person may not see is answered like what is not there; Chinese of two
// letters is found; a number typed whole comes first; what is typed is text, never a pattern.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SearchResult } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  environments,
  mergeRequests,
  projects,
  releaseTasks,
  repos,
  roleBindings,
  roles,
  rounds,
  tickets,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
let evidenceDir = '';
let secret = '';
const { settings } = testAccounts();
/** `one` only sees the first project; `outsider` is in another space */
const uid = {} as Record<'owner' | 'one' | 'outsider', string>;

const ask = (who: keyof typeof uid, q: string, ws = A.workspaceId) =>
  server.inject({
    method: 'GET',
    url: `/v1/workspaces/${ws}/search?q=${encodeURIComponent(q)}`,
    headers: { authorization: `Bearer ${signAccessToken(settings, uid[who])}` },
  });
const find = async (who: keyof typeof uid, q: string) => {
  const res = await ask(who, q);
  expect(res.statusCode).toBe(200);
  return res.json() as SearchResult;
};
const nos = (r: SearchResult) => ({
  tickets: r.tickets.items.map((x) => x.no),
  merges: r.merge_requests.items.map((x) => x.number),
  releases: r.releases.items.map((x) => x.no),
});
const NOTHING = { tickets: [], merges: [], releases: [] };

/** a ticket whose second round was merged as !<mr> and released as R-<release> */
async function delivered(
  projectId: string,
  seqNo: number,
  over: Partial<typeof tickets.$inferInsert> & { title: string },
  d?: { mr: string; release: number; version: string },
) {
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const ticket = await insertRow(tx, ctx, tickets, {
      projectId,
      seqNo,
      status: 'approved',
      currentRound: 2,
      ...over,
    });
    if (!d) return;
    const of = { projectId, ticketId: ticket.id };
    const round = await insertRow(tx, ctx, rounds, { ...of, roundNo: 2, status: 'delivered' });
    const repo = await insertRow(tx, ctx, repos, {
      sourceType: 'local',
      path: `fe/web-${seqNo}`,
      cloneUrl: `file:///nowhere/${seqNo}.git`,
      defaultBranch: 'main',
    });
    const env = await insertRow(tx, ctx, environments, {
      projectId,
      envCode: `prod-${seqNo}`,
      envTier: 'production',
      name: '正式环境',
      entryUrl: 'https://web.test',
    });
    const at = { ...of, roundId: round.id, repoId: repo.id, sourceBranch: `fix/M-${seqNo}` };
    await insertRow(tx, ctx, mergeRequests, {
      ...at,
      direction: 'to_main',
      externalIid: d.mr,
      webUrl: `https://git.test/fe/web-${seqNo}/-/merge_requests/${d.mr}`,
      targetBranch: 'main',
      state: 'merged',
    });
    await insertRow(tx, ctx, releaseTasks, {
      ...at,
      seqNo: d.release,
      environmentId: env.id,
      status: 'effective',
      version: d.version,
    });
  });
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  A = await seedSpace(db, 'search-a');
  B = await seedSpace(db, 'search-b');
  uid.owner = A.userId;
  uid.outsider = B.userId;
  evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-search-'));
  server = buildApp({
    db,
    evidenceDir,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    secret = (await insertRow(tx, ctx, projects, { name: '机密项目', slug: 'secret' })).id;
    const [u] = await db.orm
      .insert(users)
      .values({ email: 'one@search.test', displayName: 'one' })
      .returning();
    uid.one = u!.id;
    const role = await insertRow(tx, ctx, roles, {
      key: 'r-one',
      permissions: ['core:tickets:view'],
    });
    await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
    await insertRow(tx, ctx, roleBindings, {
      userId: u!.id,
      roleId: role.id,
      scopeType: 'project',
      scopeId: A.projectId,
    });
  });
  const mine = A.projectId;
  await delivered(
    mine,
    71,
    { title: '审批列表导出后少了两列', externalKey: 'OKR-412' },
    { mr: '42', release: 18, version: '2.18.0' },
  );
  await delivered(mine, 88, {
    title: '报表页加载很慢',
    body: '每天早上打开报表页都要等，点了导出以后要等半分钟，页面也不能动，同事也遇到了同样的情况，刷新没有用',
    reproSteps: ['切到折扣 100% 的分组'],
  });
  // 71 in a title is worth less than being ticket 71
  await delivered(mine, 90, { title: '第 71 行的合计不对' });
  await delivered(mine, 91, { title: '删掉的导出单', deletedAt: new Date() });
  await delivered(
    secret,
    300,
    { title: '薪资导出金额错位', body: '薪资明细', externalKey: 'PAY-9' },
    { mr: '777', release: 55, version: '9.9.1' },
  );
}, 60_000);
afterAll(async () => {
  await server?.close();
  await db?.close();
  await t?.drop();
  fs.rmSync(evidenceDir, { recursive: true, force: true });
});

describe('顶栏搜索（06 §18）', () => {
  it('没权限的项目：单、合并请求、发布记录都搜不到，答的和没有这个东西一字不差', async () => {
    expect(nos(await find('owner', '薪资'))).toEqual({
      tickets: ['M-300'],
      merges: ['777'],
      releases: ['R-55'],
    });
    const absent = (await ask('one', '根本没有的东西')).body;
    for (const q of [
      '薪资',
      '薪资明细',
      'M-300',
      '300',
      'PAY-9',
      '!777',
      'R-55',
      '9.9.1',
      'web-300',
    ])
      expect((await ask('one', q)).body, q).toBe(absent);
    // what they do see, with nothing said about the rest
    const seen = await find('one', '导出');
    expect(nos(seen)).toEqual({ tickets: ['M-71', 'M-88'], merges: ['42'], releases: ['R-18'] });
    expect(seen.tickets.has_more).toBe(false);
    expect(JSON.stringify(seen)).not.toContain('薪资');
  });

  it('别的空间的人进不来，没登录的也不行', async () => {
    expect((await ask('outsider', '导出')).statusCode).toBeGreaterThanOrEqual(400);
    expect(nos((await ask('outsider', '导出', B.workspaceId)).json())).toEqual(NOTHING);
    const anonymous = await server.inject({
      method: 'GET',
      url: `/v1/workspaces/${A.workspaceId}/search?q=1`,
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it('两个字的中文搜得到：标题在前，只写在原单里的在后，带一小段原文', async () => {
    const r = await find('one', '导出');
    expect(r.tickets.items.map((x) => [x.no, x.excerpt === null])).toEqual([
      ['M-71', true],
      ['M-88', false],
    ]);
    expect(r.tickets.items[1]!.excerpt).toMatch(/^….*点了导出以后.*…$/);
    // several words: every one of them, wherever it is
    expect(nos(await find('one', '报表 导出')).tickets).toEqual(['M-88']);
    expect(nos(await find('one', '报表 审批')).tickets).toEqual([]);
  });

  it('编号整个对上的排第一；合并请求和发布带上工单和轮次', async () => {
    for (const q of ['71', '#71']) expect(nos(await find('one', q)).tickets[0], q).toBe('M-71');
    for (const q of ['M-71', 'm71', 'okr-412'])
      expect(nos(await find('one', q)), q).toEqual({
        tickets: ['M-71'],
        merges: ['42'],
        releases: ['R-18'],
      });
    const link = 'https://git.test/fe/web-71/-/merge_requests/42';
    for (const q of ['!42', link, `${link}/diffs?tab=1#note_3`])
      expect((await find('one', q)).merge_requests.items, q).toMatchObject([
        { number: '42', ticket_no: 'M-71', round_no: 2, state: 'merged', stage: 'production' },
      ]);
    expect(nos(await find('one', link.slice(0, -1))).merges).toEqual([]);
    for (const q of ['R-18', '2.18.0', '正式环境'])
      expect((await find('one', q)).releases.items, q).toMatchObject([
        { no: 'R-18', ticket_no: 'M-71', round_no: 2, version: '2.18.0', stage: 'production' },
      ]);
  });

  it('输入的字照原样找：% 和 _ 不当通配符，空白什么都不搜，很长的数字不出错', async () => {
    expect(nos(await find('one', '100%')).tickets).toEqual(['M-88']);
    for (const q of ['%%', '__', '\\', ' ', '', '9999999999', '\0'])
      expect(nos(await find('one', q)), JSON.stringify(q)).toEqual(NOTHING);
  });

  it('删掉的单不出现；一类多于 6 条时只给 6 条，说明还有', async () => {
    expect(nos(await find('owner', '删掉的')).tickets).toEqual([]);
    for (let i = 0; i < 7; i++) await delivered(A.projectId, 400 + i, { title: `分页测试 ${i}` });
    const r = await find('one', '分页测试');
    expect(r.tickets.items).toHaveLength(6);
    expect(r.tickets.has_more).toBe(true);
    expect(nos(r).tickets[0]).toBe('M-406');
  });
});
