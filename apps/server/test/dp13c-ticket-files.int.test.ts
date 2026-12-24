// DP13c1（06 §17.1 第 17 条）：
// - 传截图、录屏再建单：附件按给的顺序挂在工单上、能读回；别人的、用过的、类型不对的、太大的不收
// - 复现环境：选了的按它（正式环境只看不改），不选的不开浏览器，选的后来删了改用测试环境并写明
// - 手机没等到答复会原样再发：同一个编号的文件和工单只留一份，别人用不了这个编号
// - 正文和附件至少一样；没建成单的文件一天后清掉，用上的留着
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import type { CodeSourceConnector, TicketDetail } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { purgeExpiredEvidence } from '../src/service/evidence-service.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

const fake: CodeSourceConnector = {
  manifest: {
    id: 'connector-fake',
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
    path: 'demo/demo-web',
    name: 'demo-web',
    description: null,
    default_branch: 'main',
    clone_url: 'http://git.test/demo/demo-web.git',
    web_url: null,
  }),
  readFile: async (_c, _k, _id, p) =>
    ({
      'package.json': JSON.stringify({
        scripts: { build: 'vite build' },
        dependencies: { react: '19' },
        devDependencies: { vite: '8', vitest: '5', typescript: '6' },
      }),
      'pnpm-lock.yaml': 'x',
      'tsconfig.json': '{}',
    })[p] ?? null,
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

let t: TestDb;
let db: Db;
let A: Space;
let server: ReturnType<typeof buildApp>;
let ownerAuth = '';
let evidenceDir = '';
let sudo: pg.Client;
const { settings } = testAccounts();
const sources = testSources(new Map([['connector-fake', fake]]));

async function call(method: string, url: string, payload?: unknown, auth = ownerAuth) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: { authorization: auth },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;

async function invite(slug: string, roleKey: string, projectIds: string[] = []) {
  const person = await seedSpace(db, slug);
  const auth = `Bearer ${signAccessToken(settings, person.userId)}`;
  const inv = await call('POST', `${ws()}/invitations`, {
    role_key: roleKey,
    project_ids: projectIds,
  });
  expect(inv.status).toBe(201);
  const ok = await call('POST', '/v1/invitations/accept', { invitation: inv.body.token }, auth);
  expect(ok.status).toBe(200);
  return { userId: person.userId, auth };
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  sudo = new pg.Client({ connectionString: t.superUrl });
  await sudo.connect();
  A = await seedSpace(db, 'dp13c-files');
  ownerAuth = `Bearer ${signAccessToken(settings, A.userId)}`;
  evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-dp13c-'));
  server = buildApp({
    db,
    evidenceDir,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
  });
  await server.ready();

  // 挂一个可写仓库以便手动建单
  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake',
    name: 'Fake',
    config: {},
    credential: { token: 'tok-1' },
  });
  expect(conn.status).toBe(201);
  const att = await call('POST', `${ws()}/repos/batch-attach`, {
    connector_id: conn.body.id,
    remote_ids: ['101'],
  });
  expect(att.status).toBe(201);
  const repoId = (att.body.items as { id: string }[])[0]!.id;
  const upd = await call('PATCH', `${ws()}/repos/${repoId}`, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });
  expect(upd.status).toBe(200);
  for (const [env_code, name, env_tier] of [
    ['test', '测试环境', 'test_gate'],
    ['pre', '预发', 'dev'],
    ['prod', '正式环境', 'production'],
  ]) {
    const e = await call('POST', `${ws()}/projects/${A.projectId}/environments`, {
      env_code,
      name,
      env_tier,
      entry_url: `https://${env_code}.example.test/app`,
    });
    expect(e.status).toBe(201);
  }
}, 30_000);

afterAll(async () => {
  await server?.close();
  await sudo?.end();
  await db?.close();
  await t?.drop();
  fs.rmSync(evidenceDir, { recursive: true, force: true });
});

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
]);
const MOV = Buffer.concat([
  Buffer.from([0, 0, 0, 20]),
  Buffer.from('ftypqt  '),
  Buffer.alloc(64, 2),
]);

async function upload(name: string, type: string, data: Buffer, auth = ownerAuth, id?: string) {
  const res = await server.inject({
    method: 'POST',
    url: `${ws()}/request-files?name=${encodeURIComponent(name)}${id ? `&file_id=${id}` : ''}`,
    payload: data,
    headers: { authorization: auth, 'content-type': type },
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}
/** 交给 AI, the place named; `id`: the ticket it became */
async function create(
  o: { id?: unknown; text?: string; file_ids?: unknown[]; fields?: object },
  auth = ownerAuth,
) {
  const fields = { project_id: A.projectId, title: '导出文件名被截断', ...o.fields };
  const res = await call('POST', `${ws()}/requests`, { ...o, fields }, auth);
  return { ...res, id: (res.body.ticket as { id: string } | null | undefined)?.id };
}
const detail = async (id: unknown) =>
  (await call('GET', `${ws()}/tickets/${id as string}`)).body as unknown as TicketDetail;
/** the steps of the ticket's latest round, as they were frozen */
const plan = async (id: unknown) =>
  JSON.stringify(
    (
      await sudo.query<{ plan: unknown }>(
        `select f.plan from flow_instances f join rounds r on r.flow_instance_id = f.id
         where r.ticket_id = $1 order by r.round_no desc limit 1`,
        [id],
      )
    ).rows[0]!.plan,
  );
const files = () => fs.readdirSync(path.join(evidenceDir, A.workspaceId)).sort();

describe('DP13c1 建单带附件、选复现环境（06 §17.1 第 17 条）', () => {
  it('截图和录屏随单建好，按顺序显示、能读回；别人的、用过的、不合规的不收', async () => {
    const png = await upload('导出 bug.png', 'image/png', PNG);
    const mov = await upload('操作过程.mov', 'video/quicktime', MOV);
    expect([png.status, mov.status]).toEqual([200, 200]);
    expect(png.body).toEqual({ id: png.body.id, name: '导出 bug.png' });

    // 只有附件、没写正文也能建
    const ids = [mov.body.id, png.body.id];
    const made = await create({ file_ids: ids });
    expect(made.status).toBe(201);
    const d = await detail(made.id);
    expect(d.attachments).toEqual([
      { id: ids[0], name: '操作过程.mov', content_type: 'video/quicktime', size_bytes: MOV.length },
      { id: ids[1], name: '导出 bug.png', content_type: 'image/png', size_bytes: PNG.length },
    ]);
    expect(d.created_by_name).toBeTruthy();
    const got = await server.inject({
      method: 'GET',
      url: `${ws()}/evidence/${ids[0] as string}`,
      headers: { authorization: ownerAuth },
    });
    expect([got.statusCode, got.headers['content-type']]).toEqual([200, 'video/quicktime']);
    expect(got.rawPayload.equals(MOV)).toBe(true);
    expect(await plan(made.id)).toContain('操作过程.mov');

    const mate = await invite('dp13c-mate', 'member', [A.projectId]);
    const theirs = await upload('a.png', 'image/png', PNG, mate.auth);
    expect(theirs.status).toBe(200);
    for (const id of [theirs.body.id, ids[0]])
      expect((await create({ file_ids: [id] })).body.code).toBe('attachment.not_found');
    const outsider = await invite('dp13c-out', 'member', []);
    // a place they do not see reads as one that is not there
    expect((await create({ text: 'x' }, outsider.auth)).body.code).toBe(
      'request.place_unavailable',
    );

    expect((await upload('a.png', 'image/png', MOV)).body.code).toBe('attachment.bad_file');
    expect((await upload('a.gif', 'image/gif', PNG)).body.code).toBe('attachment.bad_file');
    const big = await upload('a.png', 'image/png', Buffer.concat([PNG, Buffer.alloc(10 << 20)]));
    expect([big.status, big.body.code]).toEqual([413, 'attachment.too_large']);
    expect((await create({ text: '  ' })).body.code).toBe('request.empty');
    // nothing half-read stays on the disk
    expect(files().filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('按选的环境复现；不选就不开浏览器；选的环境删了改用测试环境并写明', async () => {
    const text = '导出后文件名只剩后半截';
    const usual = await create({ text });
    expect((await detail(usual.id)).rounds[0]!.repro_env).toEqual({
      name: '测试环境',
      url: 'https://test.example.test/app',
      tier: 'test_gate',
      missing: null,
    });
    const prod = await create({ text, fields: { repro_env_code: 'prod' } });
    expect((await detail(prod.id)).rounds[0]!.repro_env!.name).toBe('正式环境');
    expect(await plan(prod.id)).toContain(
      '"browser":{"env_url":"https://prod.example.test/app","read_only":true}',
    );
    const none = await create({ text, fields: { repro_env_code: null } });
    expect((await detail(none.id)).rounds[0]!.repro_env).toEqual({
      name: null,
      url: null,
      tier: null,
      missing: null,
    });
    expect(await plan(none.id)).not.toContain('env_url');
    expect((await create({ text, fields: { repro_env_code: 'nope' } })).body.code).toBe(
      'ticket.env_not_found',
    );

    const pre = await create({ text, fields: { repro_env_code: 'pre' } });
    expect(await plan(pre.id)).toContain('https://pre.example.test/app');
    await sudo.query(`update environments set deleted_at = now() where env_code = 'pre'`);
    expect((await call('POST', `${ws()}/tickets/${pre.id!}/stop`)).status).toBe(200);
    const again = await call('POST', `${ws()}/tickets/${pre.id!}/restart`);
    expect(again.status).toBe(200);
    const d = await detail(pre.id);
    // the round before keeps what it used
    expect(d.rounds.map((r) => [r.repro_env!.name, r.repro_env!.missing])).toEqual([
      ['预发', null],
      ['测试环境', '预发'],
    ]);
  });

  it('同一个编号再发（手机没等到答复）只留一份：文件、工单都不重复', async () => {
    const [fileId, id] = [randomUUID(), randomUUID()];
    const data = Buffer.concat([PNG, Buffer.from('again')]);
    const send = (auth = ownerAuth) => upload('拍照-1.png', 'image/png', data, auth, fileId);
    // 前一次还没处理完就再发
    const sent = await Promise.all([send(), send()]);
    expect(sent.map((x) => [x.status, x.body.id])).toEqual([
      [200, fileId],
      [200, fileId],
    ]);
    expect(files().filter((f) => f.endsWith('.tmp'))).toEqual([]);

    const req = { id, file_ids: [fileId], fields: { title: '手机排队的单' } };
    const made = await Promise.all([create(req), create(req)]);
    // 单子已经建好了，附件和工单又各来一次
    expect((await send()).body.id).toBe(fileId);
    made.push(await create(req));
    expect(made.map((x) => [x.status, x.body.id])).toEqual(made.map(() => [201, id]));
    expect(new Set(made.map((x) => x.id)).size).toBe(1);
    const n = await sudo.query<{ t: number; r: number; e: number }>(
      `select (select count(*)::int from tickets where title = $1) as t,
              (select count(*)::int from rounds where ticket_id = $2) as r,
              (select count(*)::int from evidences where id = $3) as e`,
      [req.fields.title, made[0]!.id, fileId],
    );
    expect(n.rows[0]).toEqual({ t: 1, r: 1, e: 1 });

    // 别人拿同一个编号来，得不到这张单
    const mate = await invite('dp13c-mate2', 'member', [A.projectId]);
    const theirs = await create({ id, text: 'x' }, mate.auth);
    expect(theirs.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(theirs.body)).not.toContain(req.fields.title);
  });

  it('没建成单的文件一天后清掉，工单上的留着', async () => {
    const kept = await upload('留.png', 'image/png', Buffer.concat([PNG, Buffer.from('kept')]));
    expect((await create({ file_ids: [kept.body.id] })).status).toBe(201);
    const fresh = await upload('新.png', 'image/png', Buffer.concat([PNG, Buffer.from('fresh')]));
    const oldFile = Buffer.concat([PNG, Buffer.from('old')]);
    const old = await upload('旧.png', 'image/png', oldFile, ownerAuth, randomUUID());
    await sudo.query(
      `update request_files set created_at = now() - interval '25 hours' where id = any($1)`,
      [[kept.body.id, old.body.id]],
    );
    const before = files().length;
    await purgeExpiredEvidence(db, evidenceDir, { traceDays: 7 });
    expect(files()).toHaveLength(before - 1);
    const state = await sudo.query<{ id: string }>(
      `select id from request_files where deleted_at is not null`,
    );
    expect(state.rows.map((r) => r.id)).toEqual([old.body.id]);
    expect((await create({ file_ids: [old.body.id] })).body.code).toBe('attachment.not_found');
    // 清掉的编号不能再用，要换一个重传
    const gone = await upload('旧.png', 'image/png', oldFile, ownerAuth, old.body.id as string);
    expect(gone.body.code).toBe('attachment.not_found');
    expect((await create({ file_ids: [fresh.body.id] })).status).toBe(201);
  });
});
