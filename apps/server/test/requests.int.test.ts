// 说一句就行 (docs/06 §16.20.1 第 50 条第 12 项, 第 18 项的开任务): words, a picture, or both; the only
// place, the place named, no place known yet; the same request sent twice; what comes along to the ticket;
// a place one may not use reads as one that is not there, also when a task names its repository.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RequestView, TicketDetail } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  projects,
  repos,
  repoTargets,
  roleBindings,
  roles,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { createTask } from '../src/service/ai-task-service.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
let evidenceDir = '';
let projectB = '';
let projectC = '';
const { settings } = testAccounts();
/** `ab` may make tickets in A and B and does not see C; `solo` only sees A; `reader` only looks at A */
const uid = {} as Record<'owner' | 'ab' | 'solo' | 'reader', string>;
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
const say = (who: Who, body: object) => call(who, 'POST', '/requests', body);
const answer = (who: Who, r: RequestView, place: string) =>
  call(who, 'POST', `/requests/${r.id}/answer`, { place, rev: r.rev });
const waiting = async (who: Who) =>
  ((await call(who, 'GET', '/requests?status=waiting')).body.items as RequestView[]).map(
    (r) => r.id,
  );
const ticketOf = async (r: RequestView) =>
  (await call('owner', 'GET', `/tickets/${r.ticket!.id}`)).body as TicketDetail;
const projectOf = async (r: RequestView) =>
  (await su.query('select project_id from tickets where id = $1', [r.ticket!.id])).rows[0]
    .project_id as string;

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
  expect(res.statusCode).toBe(200);
  return (res.json() as { id: string }).id;
}
const asOwner = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, fn);
/** a project's repository, demo/<name> */
const repoOf = (projectId: string, name: string) =>
  asOwner(async (tx, ctx) => {
    const r = await insertRow(tx, ctx, repos, {
      sourceType: 'local',
      path: `demo/${name}`,
      cloneUrl: `file:///nowhere/${name}.git`,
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
  });

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'requests-a');
  uid.owner = A.userId;
  evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-requests-'));
  server = buildApp({
    db,
    evidenceDir,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  await asOwner(async (tx, ctx) => {
    projectB = (await insertRow(tx, ctx, projects, { name: 'B 项目', slug: 'b' })).id;
    projectC = (await insertRow(tx, ctx, projects, { name: '机密项目', slug: 'c' })).id;
    const people: [Who, string[], string[]][] = [
      ['ab', ['core:tickets:view', 'core:tickets:create'], [A.projectId, projectB]],
      ['solo', ['core:tickets:view', 'core:tickets:create'], [A.projectId]],
      ['reader', ['core:tickets:view'], [A.projectId]],
    ];
    for (const [name, permissions, at] of people) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}@requests.test`, displayName: name })
        .returning();
      uid[name] = u!.id;
      const role = await insertRow(tx, ctx, roles, { key: `r-${name}`, permissions });
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      for (const scopeId of at)
        await insertRow(tx, ctx, roleBindings, {
          userId: u!.id,
          roleId: role.id,
          scopeType: 'project',
          scopeId,
        });
    }
  });
  await repoOf(A.projectId, 'a');
});
afterAll(async () => {
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
  fs.rmSync(evidenceDir, { recursive: true, force: true });
});

describe('说一句（06 §16.20.1 第 29～32 条）', () => {
  it('只有一个能去的地方：说一句、只给截图都直接建单，附件跟过去；两样都没有不收', async () => {
    const words = await say('ab', { text: '导出的表格少一列\n选了 5 列只出来 4 列' });
    expect(words.status).toBe(201);
    expect(words.body).toMatchObject({
      origin: 'manual',
      status: 'ticketed',
      place: { project_id: A.projectId, by: 'only' },
    });
    expect(await ticketOf(words.body)).toMatchObject({
      title: '导出的表格少一列',
      body: '导出的表格少一列\n选了 5 列只出来 4 列',
      kind: 'bug',
      created_by_name: 'ab',
    });

    const file = await upload('ab', '导出.png');
    const shot = await say('ab', { file_ids: [file] });
    const d = await ticketOf(shot.body);
    expect(d.title).toContain('导出.png');
    expect(d.attachments).toMatchObject([{ id: file, name: '导出.png' }]);
    const got = await server.inject({
      url: `/v1/workspaces/${A.workspaceId}/evidence/${file}`,
      headers: headers('ab'),
    });
    expect(got.rawPayload.equals(PNG)).toBe(true);
    // a file goes with one request only
    expect((await say('ab', { file_ids: [file] })).body.code).toBe('attachment.not_found');

    for (const body of [{}, { text: ' \n ' }, { file_ids: [] }])
      expect(await say('ab', body)).toMatchObject({ status: 422, body: { code: 'request.empty' } });
  });

  it('同一个编号发几次只建一张，别人拿它来什么也得不到', async () => {
    const id = crypto.randomUUID();
    const body = { id, text: '手机上点两次提交' };
    const made = await Promise.all([say('ab', body), say('ab', body)]);
    made.push(await say('ab', body));
    expect(made.map((r) => [r.status, r.body.id])).toEqual(made.map(() => [201, id]));
    expect(new Set(made.map((r) => r.body.ticket.id)).size).toBe(1);
    const n = await su.query('select count(*)::int as n from tickets where title = $1', [
      body.text,
    ]);
    expect(n.rows[0].n).toBe(1);
    const other = await say('owner', body);
    expect(other).toMatchObject({ status: 404, body: { code: 'request.not_found' } });
  });

  it('像密码的不留：原话和标题里都打码', async () => {
    const secret = 'ghp_' + 'a1B2'.repeat(9);
    const r = await say('ab', { text: `登录报错 token=${secret}` });
    expect(r.body.masked).toBe(true);
    const kept = await su.query(
      `select to_jsonb(r)::text || to_jsonb(k)::text || coalesce((select string_agg(to_jsonb(e)::text, '')
         from events e where e.entity_id in (r.id, k.id)), '') as all
         from ticket_requests r join tickets k on k.id = r.ticket_id where r.id = $1`,
      [r.body.id],
    );
    expect(kept.rows[0].all).not.toContain(secret);
  });

  it('有几个地方：写明的直接建；没写明的先等着，说了在哪就建，填过的照用；不修了可以撤回', async () => {
    await repoOf(projectB, 'b');
    await repoOf(projectC, 'c');
    const named = await say('ab', { text: '订单页白屏', fields: { project_id: projectB } });
    expect(named.body.place).toEqual({ project_id: projectB, by: 'person' });
    expect(await projectOf(named.body)).toBe(projectB);

    const file = await upload('ab', '白屏.png');
    const r = (
      await say('ab', {
        text: '首页打不开',
        file_ids: [file],
        fields: { title: '首页白屏', priority: 'P1', repro_env_code: null },
      })
    ).body as RequestView;
    expect(r).toMatchObject({
      status: 'waiting',
      reason: 'not_found',
      title: '首页白屏',
      ticket: null,
      place: null,
      files: [{ id: file, name: '白屏.png' }],
    });
    expect(await waiting('ab')).toEqual([r.id]);
    // who manages projects may help; to anyone else it does not exist
    expect(await waiting('owner')).toEqual([r.id]);
    expect(await waiting('reader')).toEqual([]);
    for (const res of [
      await call('reader', 'GET', `/requests/${r.id}`),
      await answer('reader', r, A.projectId),
      await call('reader', 'DELETE', `/requests/${r.id}?rev=${r.rev}`),
    ])
      expect(res).toMatchObject({ status: 404, body: { code: 'request.not_found' } });

    expect((await answer('ab', { ...r, rev: r.rev + 1 }, projectB)).status).toBe(409);
    // two answers at once: one ticket
    const both = await Promise.all([answer('ab', r, projectB), answer('owner', r, A.projectId)]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    const done = both.find((x) => x.status === 200)!.body as RequestView;
    expect(done.status).toBe('ticketed');
    const d = await ticketOf(done);
    expect(d).toMatchObject({ title: '首页白屏', priority: 'P1', created_by_name: 'ab' });
    expect(d.attachments).toMatchObject([{ id: file }]);
    expect(await waiting('ab')).toEqual([]);

    const drop = (await say('ab', { text: '算了' })).body as RequestView;
    const gone = await call('ab', 'DELETE', `/requests/${drop.id}?rev=${drop.rev}`);
    expect(gone.status).toBe(200);
    expect(await waiting('ab')).toEqual([]);
    expect((await answer('ab', drop, projectB)).body.code).toBe('request.not_found');
    const url = `/operation-logs/${gone.body.event_id as string}`;
    const pre = await call('owner', 'GET', `${url}/restore-preview`);
    const back = await call('owner', 'POST', `${url}/restore`, {
      state_digest: pre.body.state_digest,
    });
    expect(back.status).toBe(200);
    expect(await waiting('ab')).toEqual([drop.id]);
  });

  it('只看得到一个地方、空间里还有别处：不直接建到那里，先等着，也不透露别处；说了在哪才建', async () => {
    const res = await say('solo', { text: '工资条金额不对' });
    const r = res.body as RequestView;
    expect(r).toMatchObject({ status: 'waiting', reason: 'not_found', place: null, ticket: null });
    for (const hidden of [projectB, projectC, 'B 项目', '机密项目'])
      expect(JSON.stringify(r)).not.toContain(hidden);
    const done = (await answer('solo', r, A.projectId)).body as RequestView;
    expect(done.status).toBe('ticketed');
    expect(await projectOf(done)).toBe(A.projectId);
  });

  it('没权限的地方和不存在的说同一句话，请求和单子都不留；一处都不能建的不能提', async () => {
    const count = async () =>
      (
        await su.query(
          `select (select count(*)::int from ticket_requests) as r, (select count(*)::int from tickets) as t`,
        )
      ).rows[0];
    const r = (await say('ab', { text: '哪里来着' })).body as RequestView;
    const before = await count();
    const nowhere = crypto.randomUUID();
    const [hidden, none] = [projectC, nowhere].map((project_id) =>
      say('ab', { text: 'x', fields: { project_id } }),
    );
    expect(await hidden).toEqual(await none);
    expect(await hidden).toMatchObject({
      status: 404,
      body: { code: 'request.place_unavailable' },
    });
    expect(await answer('ab', r, projectC)).toEqual(await answer('ab', r, nowhere));
    expect(await count()).toEqual(before);

    expect(await say('reader', { text: 'x' })).toMatchObject({
      status: 403,
      body: { code: 'auth.forbidden' },
    });
    const noPerm = await say('reader', { text: 'x', fields: { project_id: A.projectId } });
    expect(noPerm.status).toBe(403);
    expect(await count()).toEqual(before);
  });
});

describe('点名仓库开任务（第 38 条）', () => {
  const open = (who: Who, repo: string) => {
    const as = { userId: uid[who], workspaceId: A.workspaceId };
    return withWorkspaceTx(db, as, (tx) =>
      createTask(tx, as, {
        title: '加导出',
        goal: '列表加导出按钮',
        ticket: null,
        acceptance: [],
        constraints: [],
        repoPaths: [repo],
        paths: [],
        aiNotes: null,
        parentTaskId: null,
      }),
    );
  };

  it('看不到的仓库被拒，和不存在的一样，不留记录；看得到的能开', async () => {
    const refusal = (repo: string) =>
      open('ab', repo).then(
        () => null,
        (e: { status: number; code: string; message: string; data: unknown }) =>
          JSON.stringify([e.status, e.code, e.message, e.data]).replaceAll(repo, '<repo>'),
      );
    const hidden = await refusal('demo/c');
    expect(hidden).toContain('task.repo_not_found');
    expect(hidden).toBe(await refusal('demo/nope'));
    expect((await su.query('select id from ai_tasks')).rows).toEqual([]);

    await open('ab', 'demo/b');
    await open('owner', 'demo/c');
    expect((await su.query('select id from ai_tasks')).rows).toHaveLength(2);
  });
});
