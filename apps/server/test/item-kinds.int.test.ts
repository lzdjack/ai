// 事项的种类（docs/10 §8.5、§8.7、§8.9）整段流程：加、改、停用、删以后，编号、统计、列表、谁能建谁能改都对。
// 按钮、说话、SDK 改的一样，在 ai/kinds.int.test.ts、ai/kinds-2.int.test.ts。
import type {
  ItemKindList,
  ItemKindVersions,
  OpLogList,
  RequestView,
  RestorePreview,
  TicketDetail,
  TicketSummary,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type ActorCtx, type Db, type Tx } from '../src/db/client.ts';
import {
  itemKinds,
  itemKindVersions,
  projects,
  repos,
  repoTargets,
  roleBindings,
  roles,
  tickets,
  triageResults,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { pgCode, type ApiFailure } from '../src/service/errors.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { ticketNamed } from '../src/service/assistant-tools.ts';
import {
  configureItemKinds,
  deleteKind,
  holdKinds,
  kindToMake,
} from '../src/service/item-kind-service.ts';
import { taughtView, teachTx, untaughtTicket } from '../src/service/teach-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let server: ReturnType<typeof buildApp>;
let s: Space;
/** 能建、能改事项的人，各带一个角色；空间的主人是 `s.userId` */
let pm: { id: string; role: string };
let dev: { id: string; role: string };
let spaces = 0;
let sorted = 0;
const { settings } = testAccounts();

const FEEDBACK = {
  name: '客户反馈',
  prefix: 'F',
  hint: '客户提的意见，要改代码才能解决',
  create_roles: [] as string[],
  edit_roles: [] as string[],
  item_fields: [] as object[],
};

async function call<T = Record<string, unknown>>(
  who: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
  key?: string,
) {
  const res = await server.inject({
    method,
    url: `/v1/workspaces/${s.workspaceId}${url}`,
    payload,
    headers: {
      authorization: `Bearer ${signAccessToken(settings, who, Date.now())}`,
      ...(key && { 'idempotency-key': key }),
    },
  });
  return { status: res.statusCode, body: res.json() as T & { code?: string; data?: unknown } };
}
const no = (status: number, code: string) => ({ status, body: { code } });
const inSpace = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) => withWorkspaceTx(db, s, fn);

const list = async (who = s.userId) => (await call<ItemKindList>(who, 'GET', '/item-kinds')).body;
const kind = async (said: string) =>
  (await list()).items.find((k) => k.name === said || k.kind === said)!;
const specOf = (k: ItemKindList['items'][number]) => ({
  name: k.name,
  prefix: k.prefix,
  hint: k.hint,
  create_roles: k.create_roles,
  edit_roles: k.edit_roles,
  item_fields: k.item_fields,
});
/** 改几样，照页面那样整份存 */
async function save(said: string, change: object, base?: number, who = s.userId) {
  const k = await kind(said);
  return call(who, 'PUT', `/item-kinds/${k.kind}`, {
    ...specOf(k),
    ...change,
    base_version_no: base ?? k.version_no,
  });
}
const add = async (over: object = {}) => {
  const r = await call<{ kind: string }>(s.userId, 'POST', '/item-kinds', { ...FEEDBACK, ...over });
  expect(r.status).toBe(200);
  return r.body.kind;
};
const undo = (run: unknown) =>
  call(s.userId, 'POST', '/action-runs/undo', { runs: [run] }, `undo-${String(run)}`);

/** 照人说一句的路建一张 */
const say = (kind: string | undefined, who = s.userId) =>
  call<RequestView>(who, 'POST', '/requests', {
    text: '导出太慢',
    fields: { project_id: s.projectId, ...(kind && { kind }) },
  });
async function made(kind: string | undefined, who = s.userId): Promise<TicketDetail> {
  const r = await say(kind, who);
  expect(r.body).toMatchObject({ status: 'ticketed' });
  return seen(r.body.ticket!.id);
}
const seen = async (id: string) =>
  (await call<TicketDetail>(s.userId, 'GET', `/tickets/${id}`)).body;
const listed = async (query: string) =>
  (await call<{ items: TicketSummary[] }>(s.userId, 'GET', `/tickets?${query}`)).body.items.map(
    (x) => x.no,
  );
const finish = (id: string) =>
  su.query("update tickets set status = 'done', close_reason = 'completed' where id = $1", [id]);

/** 项目里有一个能改的仓库 */
async function withRepo(tx: Tx, ctx: ActorCtx, projectId: string, path: string) {
  const r = await insertRow(tx, ctx, repos, {
    sourceType: 'local',
    path,
    cloneUrl: `file:///nowhere/${path}.git`,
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

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  server = buildApp({
    db,
    evidenceDir: `/tmp/${t.name}`,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
});
beforeEach(async () => {
  s = await seedSpace(db, `kinds-${++spaces}`);
  await inSpace(async (tx, ctx) => {
    await withRepo(tx, ctx, s.projectId, 'demo/web');
    const person = async (name: string) => {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}-${spaces}@kinds.test`, displayName: name })
        .returning();
      const role = await insertRow(tx, ctx, roles, {
        key: `r-${name}`,
        name,
        permissions: ['view', 'create', 'triage', 'assign', 'review'].map(
          (x) => `core:tickets:${x}`,
        ),
      });
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: role.id,
        scopeType: 'project',
        scopeId: s.projectId,
      });
      return { id: u!.id, role: role.id };
    };
    pm = await person('产品');
    dev = await person('开发');
  });
});
afterEach(() => configureItemKinds({ max: 20, recycleDays: 30 }));
afterAll(async () => {
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

it('加一种就能用：编号用它的字母、数字接着排，列表、统计都认；改字母、改名字不动以前的编号', async () => {
  const bug = await made('bug');
  const f = await add();
  const first = await made(f);
  expect([bug.no, first.no]).toEqual(['M-1', 'F-2']);
  expect((await made('requirement')).no).toBe('M-3');

  expect(await listed(`kind=${f}`)).toEqual(['F-2']);
  expect(await listed('kind=bug')).toEqual(['M-1']);
  await su.query("update tickets set status = 'in_review' where id = $1", [first.id]);
  expect(await listed('phase=waiting')).toEqual(['F-2']);
  expect(await listed(`kind=${f}&phase=doing`)).toEqual([]);

  const stats = async (group_by: string) => {
    const bind = { query: 'ticket_stats', args: { group_by, within_days: 7 } };
    const columns = ['label', 'created'].map((field) => ({ field, label: field }));
    const r = await call<{ spec: { elements: { l: { props: { rows: string[][] } } } } }>(
      s.userId,
      'POST',
      '/layouts/board/preview',
      {
        spec: {
          root: 'p',
          elements: {
            p: { type: 'page', props: {}, children: ['c'] },
            c: { type: 'card', props: {}, children: ['l'] },
            l: { type: 'table', props: { columns, limit: 8, bind } },
          },
        },
      },
    );
    if (!r.body.spec) throw new Error(JSON.stringify(r.body));
    return Object.fromEntries(r.body.spec.elements.l.props.rows) as Record<string, string>;
  };
  expect(await stats('kind')).toEqual({ Bug: '1', 需求: '1', 客户反馈: '1' });
  expect(await stats('phase')).toMatchObject({ 等人: '1' });

  expect((await save('客户反馈', { name: '反馈', prefix: 'FB' })).status).toBe(200);
  expect(await stats('kind')).toEqual({ Bug: '1', 需求: '1', 反馈: '1' });
  expect((await seen(first.id)).no).toBe('F-2');
  expect((await made(f)).no).toBe('FB-4');
  expect(await list()).toMatchObject({ next_no: 5, can_manage: true });
  expect(await kind('反馈')).toMatchObject({
    version_no: 2,
    used: 2,
    open: 2,
    changed: { fields: ['name', 'prefix'] },
  });
}, 60_000);

it('名字、字母不能和别的重，M 和 R 不给用；满了不能再加；两个人同时加一样的，只成一个', async () => {
  const tryAdd = (over: object) => call(s.userId, 'POST', '/item-kinds', { ...FEEDBACK, ...over });
  const both = await Promise.all([tryAdd({}), tryAdd({ name: '别的名字' })]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(both.find((r) => r.status === 409)!.body.code).toBe('item_kind.prefix_taken');

  expect(await tryAdd({ name: 'bug', prefix: 'X' })).toMatchObject(no(409, 'item_kind.name_taken'));
  expect(await tryAdd({ name: '甲', prefix: 'f' })).toMatchObject(
    no(409, 'item_kind.prefix_taken'),
  );
  expect(await tryAdd({ name: '甲', prefix: 'M' })).toMatchObject(
    no(409, 'item_kind.prefix_taken'),
  );
  expect(await tryAdd({ name: '甲', prefix: 'r' })).toMatchObject(
    no(422, 'item_kind.prefix_reserved'),
  );
  expect(await tryAdd({ name: '甲', prefix: '9' })).toMatchObject({ status: 400 });
  expect(await save('Bug', { prefix: 'B' })).toMatchObject(no(422, 'item_kind.prefix_fixed'));

  configureItemKinds({ max: 4 });
  await add({ name: '甲', prefix: 'X' });
  expect(await tryAdd({ name: '乙', prefix: 'Y' })).toMatchObject(no(409, 'item_kind.full'));
}, 60_000);

it('停用：不能再新建，已经在走的照样改、照样查得到；自动收进来的换成第一种能建的；至少留一种', async () => {
  const f = await add();
  const going = await made(f);
  const turn = (kind: string, on: boolean) =>
    call(s.userId, 'PUT', `/item-kinds/${kind}/on`, { on });
  const off = await turn(f, false);
  expect(off.status).toBe(200);
  expect(await say(f)).toMatchObject(no(409, 'item_kind.off'));
  expect(await listed(`kind=${f}`)).toEqual(['F-1']);
  expect(await changeOf(going.id, 'severity', 'P1')).toMatchObject({ status: 200 });
  expect((await kind(f)).can_create).toBe(false);
  const taken = await inSpace((tx) => kindToMake(tx, f, null, s.projectId));
  expect(taken.kind).toBe('bug');

  expect((await turn('requirement', false)).status).toBe(200);
  expect(await turn('bug', false)).toMatchObject(no(409, 'item_kind.last_on'));
  expect((await undo(off.body.run_id)).status).toBe(200);
  expect((await made(f)).no).toBe('F-2');
}, 60_000);

/** 改一张单上写的 */
async function changeOf(ticket: string, field: string, value: unknown, who = s.userId) {
  const result = await inSpace(async (tx, ctx) => {
    const r = await insertRow(tx, ctx, triageResults, {
      ticketId: ticket,
      runNo: ++sorted,
      trigger: 'created',
      status: 'done',
      suggestions: [],
      finishedAt: new Date(),
    });
    return r.id;
  });
  return call(who, 'POST', `/tickets/${ticket}/triage/${result}/fields/${field}/change`, { value });
}

it('删：没做完的不能删，说出是哪几张；删了以前的照样打开、照样写着名字；从操作记录恢复，字母被占了就不恢复', async () => {
  const f = await add();
  const one = await made(f);
  const del = (kind: string) => call(s.userId, 'DELETE', `/item-kinds/${kind}`);
  expect(await del('bug')).toMatchObject(no(409, 'item_kind.builtin'));
  expect(await del(f)).toMatchObject({
    ...no(409, 'item_kind.has_open'),
    body: {
      data: { n: 1, binned: 0, text: '还有 1 张没做完：F-1', items: [{ id: one.id, no: 'F-1' }] },
    },
  });
  await finish(one.id);
  expect((await del(f)).status).toBe(200);
  expect(await say(f)).toMatchObject({ status: 404 });
  expect((await seen(one.id)).no).toBe('F-1');
  expect(await listed(`kind=${f}`)).toEqual(['F-1']);
  expect(await kind(f)).toMatchObject({ name: '客户反馈', deleted: true, can_create: false });

  // 字母空出来了，给别的用
  const other = await add({ name: '回访' });
  const { items } = (await call<OpLogList>(s.userId, 'GET', '/operation-logs')).body;
  const gone = items.find((x) => x.action === 'soft_delete' && x.entity_type === 'item_kinds')!;
  const at = `/operation-logs/${gone.id}`;
  const look = () => call<RestorePreview>(s.userId, 'GET', `${at}/restore-preview`);
  expect(await look()).toMatchObject(no(409, 'item_kind.prefix_taken'));
  expect((await save(other, { prefix: 'V' })).status).toBe(200);
  const { state_digest } = (await look()).body;
  const restore = (key: string) => call(s.userId, 'POST', `${at}/restore`, { state_digest }, key);
  // 看完以后又被占了
  expect((await save(other, { prefix: 'F' })).status).toBe(200);
  expect(await restore('a')).toMatchObject(no(409, 'item_kind.prefix_taken'));
  expect((await kind(f)).deleted).toBe(true);
  expect((await save(other, { prefix: 'V' })).status).toBe(200);
  expect((await restore('b')).status).toBe(200);
  expect(await kind(f)).toMatchObject({ deleted: false, can_create: true, used: 1, open: 0 });
  expect((await made(f)).no).toBe('F-2');
}, 60_000);

it('改自带的也存成一版；恢复默认是新的一版，以前的都留着；撤回也是；看着旧的存，说是谁改的，不盖掉', async () => {
  expect((await save('Bug', { name: '缺陷', hint: '坏了的' })).status).toBe(200);
  const stale = await save('缺陷', { hint: '我写的' }, 0);
  expect(stale).toMatchObject({
    ...no(409, 'item_kind.stale'),
    body: { data: { by: `kinds-${spaces}`, version_no: 1, now: { name: '缺陷', hint: '坏了的' } } },
  });
  const both = await Promise.all([
    save('缺陷', { hint: '甲写的' }, 1),
    save('缺陷', { hint: '乙写的' }, 1),
  ]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 409]);

  const reset = await call(s.userId, 'POST', '/item-kinds/bug/revert', { version_no: 0 });
  expect(reset.status).toBe(200);
  expect(await kind('bug')).toMatchObject({ name: 'Bug', version_no: 3 });
  expect((await undo(reset.body.run_id)).status).toBe(200);
  expect(await kind('bug')).toMatchObject({ name: '缺陷', version_no: 4 });
  const { items } = (await call<ItemKindVersions>(s.userId, 'GET', '/item-kinds/bug/versions'))
    .body;
  expect(items.map((v) => [v.version_no, v.origin, v.name])).toEqual([
    [4, 'revert', '缺陷'],
    [3, 'default', 'Bug'],
    [2, 'edit', '缺陷'],
    [1, 'edit', '缺陷'],
  ]);
}, 60_000);

it('谁能建、谁能改：不在里面的人建不了、改不了，改成这一种也不行；能管理空间的总能用；角色都删了只剩他们', async () => {
  const f = await add({ create_roles: [pm.role], edit_roles: [pm.role] });
  expect((await made(f, pm.id)).no).toBe('F-1');
  expect(await say(f, dev.id)).toMatchObject(no(403, 'item_kind.no_create'));
  const one = await made(f);
  expect(await changeOf(one.id, 'severity', 'P1', dev.id)).toMatchObject(
    no(403, 'item_kind.no_edit'),
  );
  expect((await changeOf(one.id, 'severity', 'P1', pm.id)).status).toBe(200);
  const bug = await made('bug', dev.id);
  expect(await changeOf(bug.id, 'kind', f, dev.id)).toMatchObject(no(403, 'item_kind.no_create'));
  expect((await changeOf(bug.id, 'kind', f, pm.id)).status).toBe(200);
  // 换了种类，编号不变
  expect(await seen(bug.id)).toMatchObject({ no: bug.no, kind: f });

  const can = async (who: string) => (await list(who)).items.find((k) => k.kind === f)!.can_create;
  expect(await Promise.all([pm.id, dev.id, s.userId].map(can))).toEqual([true, false, true]);
  // 只收紧，不多给：选中的角色本来没有建单权限的，还是不能建
  await su.query("update roles set permissions = '{core:tickets:view}' where id = $1", [pm.role]);
  expect((await say(f, pm.id)).status).toBe(403);
  await su.query('update roles set deleted_at = now() where id = $1', [pm.role]);
  await su.query(
    `update roles set permissions = permissions || '{core:tickets:create}' where id = $1`,
    [dev.role],
  );
  expect(await say(f, dev.id)).toMatchObject(no(403, 'item_kind.no_create'));
  expect((await made(f)).kind).toBe(f);
}, 60_000);

/** 「开发」不在里面：项目、状态、严重程度都不能变；加进去以后能做 */
const rowNow = async (id: string) =>
  (
    await su.query(
      'select project_id, status, priority, deleted_at is not null as gone from tickets where id = $1',
      [id],
    )
  ).rows[0] as { project_id: string; status: string; priority: string; gone: boolean };
/** 第二个项目，两个人在里面的角色和第一个一样 */
const elsewhere = () =>
  inSpace(async (tx, ctx) => {
    const p = await insertRow(tx, ctx, projects, { name: '会员中心', slug: 'member' });
    await withRepo(tx, ctx, p.id, 'demo/member');
    for (const x of [pm, dev])
      await insertRow(tx, ctx, roleBindings, {
        userId: x.id,
        roleId: x.role,
        scopeType: 'project',
        scopeId: p.id,
      });
    return p.id;
  });
/** 建好就开修了；`false` 摆成还在排队的样子 */
const setBegun = async (id: string, begun: boolean) => {
  const [round, ticket] = begun ? ['fixing', 'fixing'] : ['queued', 'pending'];
  await su.query('update rounds set status = $2 where ticket_id = $1', [id, round]);
  await su.query('update tickets set status = $2 where id = $1', [id, ticket]);
};

it.each([
  ['还没开工', false],
  ['已经开工', true],
])(
  '「不是这里」也看谁能改，%s：提的人自己也拦，按钮跟着没有；在里面的能换',
  async (_, begun) => {
    const to = await elsewhere();
    const f = await add({ edit_roles: [pm.role] });
    const r = (await say(f, dev.id)).body;
    const id = r.ticket!.id;
    await setBegun(id, begun);
    const was = await rowNow(id);
    const at = async () => (await call<RequestView>(dev.id, 'GET', `/requests/${r.id}`)).body;
    const notHere = async (more: object) =>
      call<RequestView>(dev.id, 'POST', `/requests/${r.id}/not-here`, {
        rev: (await at()).rev,
        ...more,
      });
    expect((await at()).can.move).toBe(false);
    for (const said of [{ place: to }, {}, { text: '是会员中心的' }])
      expect(await notHere(said)).toMatchObject(no(403, 'item_kind.no_edit'));
    expect(await rowNow(id)).toEqual(was);

    await save('客户反馈', { edit_roles: [pm.role, dev.role] });
    expect((await at()).can.move).toBe(true);
    const moved = await notHere({ place: to });
    expect(moved).toMatchObject({ status: 200, body: { place: { project_id: to } } });
    expect((await rowNow(moved.body.ticket!.id)).project_id).toBe(to);
    // 开过工的是一张新单，原来那张停了
    expect(moved.body.ticket!.id === id).toBe(!begun);
  },
  60_000,
);

it('教 AI「这张是某某项目的」也看谁能改，原因写在结果里；撤回一样', async () => {
  const to = await elsewhere();
  const f = await add({ edit_roles: [pm.role] });
  const one = await made(f, dev.id);
  await setBegun(one.id, false);
  const as = <T>(who: string, fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
    withWorkspaceTx(db, { userId: who, workspaceId: s.workspaceId }, fn);
  const teach = (who: string) =>
    as(who, (tx, ctx) =>
      teachTx(tx, ctx, who, {
        ticket: { id: one.id, project: '会员中心' },
        aboutTicketId: null,
        spoken: null,
      }),
    );
  const was = await rowNow(one.id);
  const refused = await teach(dev.id);
  expect(refused.record.ticket).toMatchObject({ no: one.no, refused: 'item_kind.no_edit' });
  expect(refused.failures).toMatchObject([{ status: 403, code: 'item_kind.no_edit' }]);
  expect(await rowNow(one.id)).toEqual(was);

  const { record } = await teach(pm.id);
  expect(await rowNow(one.id)).toEqual({ ...was, project_id: to });
  const canUndo = (who: string) =>
    as(who, async (tx) => (await taughtView(tx, who, record)).ticket!.can_undo);
  const back = (who: string) =>
    as(who, (tx, ctx) => untaughtTicket(tx, ctx, who, record.ticket as never));
  expect(await canUndo(dev.id)).toBe(false);
  await expect(back(dev.id)).rejects.toMatchObject({ status: 403, code: 'item_kind.no_edit' });
  expect((await rowNow(one.id)).project_id).toBe(to);

  await save('客户反馈', { edit_roles: [pm.role, dev.role] });
  expect(await canUndo(dev.id)).toBe(true);
  await back(dev.id);
  expect(await rowNow(one.id)).toEqual(was);
}, 60_000);

it('合到一起：留下的那张也要能改，不然别人的严重程度会跟着变；页面先说合不了', async () => {
  await su.query(
    `update roles set permissions = permissions || '{core:tickets:cancel}' where id = $1`,
    [dev.role],
  );
  const f = await add({ edit_roles: [pm.role] });
  const [mine, kept] = [await made('bug', dev.id), await made(f)];
  await su.query("update tickets set priority = 'P0' where id = $1", [mine.id]);
  await su.query("update tickets set priority = 'P2' where id = $1", [kept.id]);
  await su.query(
    `update ticket_requests set same = jsonb_build_object('maybe',
       jsonb_build_array(jsonb_build_object('ticket_id', $2::text, 'why', '都说导出'))) where ticket_id = $1`,
    [mine.id, kept.id],
  );
  const at = async (id: string) => (await call<TicketDetail>(dev.id, 'GET', `/tickets/${id}`)).body;
  const merge = async (from: string, into: string) =>
    call(dev.id, 'POST', `/tickets/${from}/merge`, { into, rev: (await at(from)).rev });
  const was = [await rowNow(mine.id), await rowNow(kept.id)];
  // 自己这张能改，只是合不到那张去；那张自己也合不走
  expect(await at(mine.id)).toMatchObject({
    can: { merge: true },
    maybe_same: [{ ticket_id: kept.id, can_merge: false }],
  });
  expect((await at(kept.id)).can.merge).toBe(false);
  expect(await merge(mine.id, kept.id)).toMatchObject(no(403, 'item_kind.no_edit'));
  expect(await merge(kept.id, mine.id)).toMatchObject(no(403, 'item_kind.no_edit'));
  expect([await rowNow(mine.id), await rowNow(kept.id)]).toEqual(was);

  await save('客户反馈', { edit_roles: [pm.role, dev.role] });
  expect((await at(mine.id)).maybe_same).toMatchObject([{ can_merge: true }]);
  expect((await merge(mine.id, kept.id)).status).toBe(200);
  expect(await rowNow(kept.id)).toEqual({ ...was[1], priority: 'P0' });
  expect((await rowNow(mine.id)).gone).toBe(true);
}, 60_000);

it('不能管理空间的人改不了，也看不到用量和角色；别的空间的种类看不到、用不了、改不了', async () => {
  const f = await add();
  await made(f);
  const seenBy = await list(dev.id);
  expect(seenBy).toMatchObject({ can_manage: false, roles: [] });
  expect(seenBy.items.map((k) => [k.name, k.used, k.open])).toEqual([
    ['Bug', null, null],
    ['需求', null, null],
    ['客户反馈', null, null],
  ]);
  const on = `/item-kinds/${f}`;
  const tries = (who: string) =>
    Promise.all([
      call(who, 'POST', '/item-kinds', { ...FEEDBACK, name: '甲', prefix: 'X' }),
      call(who, 'PUT', on, { ...FEEDBACK, hint: '改了', base_version_no: 1 }),
      call(who, 'PUT', `${on}/on`, { on: false }),
      call(who, 'DELETE', on),
      call(who, 'POST', `${on}/revert`, { version_no: 1 }),
      call(who, 'GET', `${on}/versions`),
      call(who, 'GET', `${on}/open`),
    ]);
  expect((await tries(dev.id)).map((r) => r.status)).toEqual(Array(7).fill(403));

  const here = s;
  const stranger = await seedSpace(db, `kinds-${spaces}-other`);
  expect((await tries(stranger.userId)).every((r) => r.status >= 403)).toBe(true);
  // 在自己的空间里，拿着别的空间的编号
  s = stranger;
  expect((await list()).items.map((k) => k.name)).toEqual(['Bug', '需求']);
  expect(await say(f)).toMatchObject({ status: 404 });
  expect((await tries(s.userId)).slice(1).map((r) => r.status)).toEqual(Array(6).fill(404));
  await add();
  s = here;
  expect(await kind(f)).toMatchObject({ name: '客户反馈', version_no: 1, off: false, open: 1 });
  expect(await db.orm.select({ id: tickets.id }).from(tickets)).toEqual([]);
}, 60_000);

/** 一边做到一半还没提交，另一边开始了：等前面的提交了才往下走 */
async function meanwhile<T>(
  first: Parameters<typeof inSpace<unknown>>[0],
  second: () => Promise<T>,
): Promise<T> {
  let other!: Promise<T>;
  let done = false;
  await inSpace(async (tx, ctx) => {
    await first(tx, ctx);
    other = second().finally(() => (done = true));
    await new Promise((r) => setTimeout(r, 400));
    expect(done).toBe(false);
  });
  return other;
}

it('一边建事项（或者换成这一种）一边删：后来的等前面的，不会留下没有种类的事项，也不会悄悄换成别的', async () => {
  const f = await add();
  const bug = await made('bug');
  const del = () => call(s.userId, 'DELETE', `/item-kinds/${f}`);
  // 先建，删的等着，然后看到还有没做完的
  const row = (n: number, kind: string) => ({
    projectId: s.projectId,
    title: '导出太慢',
    createdBy: s.userId,
    seqNo: n,
    kind,
    noPrefix: 'F',
  });
  const late = await meanwhile(async (tx, ctx) => {
    await holdKinds(tx, ctx.workspaceId);
    await insertRow(tx, ctx, tickets, row(90, f) as never);
  }, del);
  expect(late).toMatchObject({ ...no(409, 'item_kind.has_open'), body: { data: { n: 1 } } });
  await su.query(
    "update tickets set status = 'done', close_reason = 'completed' where seq_no = 90",
  );

  // 先删，建的、换的都等着，然后说没有这一种了
  const [made1, moved] = await meanwhile(
    (tx, ctx) => deleteKind(tx, ctx, f),
    () => Promise.all([say(f), changeOf(bug.id, 'kind', f)]),
  );
  expect([made1.status, moved.status]).toEqual([404, 404]);
  expect((await seen(bug.id)).kind).toBe('bug');
  const { rows } = await su.query(
    "select count(*)::int as n from tickets where workspace_id = $1 and kind = $2 and status <> 'done'",
    [s.workspaceId, f],
  );
  expect(rows).toEqual([{ n: 0 }]);
}, 60_000);

it('回收站里没做完的也算，分开说几张；恢复不了了的、合到别的里的不算', async () => {
  const f = await add();
  const [one, two] = [await made(f), await made(f)];
  const bin = (id: string, more = '') =>
    su.query(`update tickets set deleted_at = now() ${more} where id = $1`, [id]);
  const del = () => call(s.userId, 'DELETE', `/item-kinds/${f}`);
  const open = async () => (await call(s.userId, 'GET', `/item-kinds/${f}/open`)).body;
  await bin(one.id);
  expect(await open()).toMatchObject({
    n: 1,
    binned: 1,
    text: '还有 1 张没做完：F-2，回收站里另有 1 张没做完',
  });
  await bin(two.id, `, context_meta = '{"merged_into":"${one.id}"}'`);
  const no1 = await del();
  expect(no1).toMatchObject({
    ...no(409, 'item_kind.has_open'),
    body: { data: { n: 0, binned: 1, items: [] } },
  });
  // 只写张数，不写标题
  expect(JSON.stringify(no1.body)).not.toContain('导出太慢');
  await su.query("update tickets set deleted_at = now() - interval '31 days' where id = $1", [
    one.id,
  ]);
  expect((await del()).status).toBe(200);
}, 60_000);

it('字母不重复靠库里的唯一索引，不只靠先查；自带的两种共用 M；两张表都只看得见自己空间的', async () => {
  const f = await add();
  await save('Bug', { hint: '坏了的' });
  await save('需求', { hint: '想要的' });
  const put = (prefix: string, ws = s.workspaceId) =>
    inSpace((tx, ctx) =>
      insertRow(tx, { ...ctx, workspaceId: ws }, itemKinds, { kind: crypto.randomUUID(), prefix }),
    );
  const code = (p: Promise<unknown>) => p.then(() => null, pgCode);
  expect(await code(put('F'))).toBe('23505');
  expect(await code(put('f'))).toBe('23514');
  const here = s;
  s = await seedSpace(db, `kinds-${spaces}-rls`);
  const mine = (x: typeof itemKinds | typeof itemKindVersions) =>
    inSpace((tx) => tx.select({ ws: x.workspaceId }).from(x));
  expect([await mine(itemKinds), await mine(itemKindVersions)]).toEqual([[], []]);
  expect(await code(put('Z', here.workspaceId))).toBe('42501');
  // 别的空间用同一个字母不碍事
  expect(await code(put('F'))).toBeNull();
  s = here;
  expect((await kind(f)).prefix).toBe('F');
}, 60_000);

it('字母和外部编号的开头一样的不给用，看不见的项目里的也算；说编号时外部的整个对上先认，字母不对的说出其实是哪张', async () => {
  const f = await add();
  const [one, two] = [await made(f), await made('bug')];
  await su.query("update tickets set external_key = 'OKR-412' where id = $1", [two.id]);
  const tryAdd = (prefix: string) =>
    call(s.userId, 'POST', '/item-kinds', { ...FEEDBACK, name: '甲', prefix });
  expect(await tryAdd('okr')).toMatchObject(no(409, 'item_kind.prefix_outside'));
  expect(await save('客户反馈', { prefix: 'OKR' })).toMatchObject(
    no(409, 'item_kind.prefix_outside'),
  );
  expect((await tryAdd('OK')).status).toBe(200);
  // 原来就用着的，后来收进来一样开头的：别的照样能改
  await su.query("update tickets set external_key = 'F-1' where id = $1", [two.id]);
  expect((await save('客户反馈', { hint: '客户说的' })).status).toBe(200);

  const named = (said: string) =>
    inSpace((tx) => ticketNamed(tx, said)).then(
      (t) => t.id,
      (e: ApiFailure) => [e.code, e.data],
    );
  expect(await named('f-1')).toBe(two.id);
  expect(await named('M-2')).toBe(two.id);
  await su.query('update tickets set external_key = null where id = $1', [two.id]);
  expect(await named('F-1')).toBe(one.id);
  expect(await named('B-1')).toMatchObject(['ticket.other_letter', { n: 1, no: 'F-1' }]);
  expect(await named('R-1')).toMatchObject(['ticket.not_found', undefined]);
  expect(await named('B-9')).toMatchObject(['ticket.not_found', undefined]);
}, 60_000);

it('提的时候不知道放哪：自己选项目时，那个项目里一种都不能建的建不了', async () => {
  const only = { create_roles: [pm.role] };
  await save('Bug', only);
  await save('需求', only);
  expect(await call(dev.id, 'POST', '/requests', { text: '导出太慢', fields: {} })).toMatchObject(
    no(403, 'item_kind.none_to_create'),
  );
  const { rows } = await su.query<{ id: string }>(
    `insert into ticket_requests (workspace_id, origin, text, created_by, scope_user_id, asked_user_id, status)
     values ($1, 'manual', '导出太慢', $2, $2, $2, 'asking') returning id`,
    [s.workspaceId, dev.id],
  );
  expect(
    await call(dev.id, 'POST', `/requests/${rows[0]!.id}/answer`, { place: s.projectId, rev: 0 }),
  ).toMatchObject(no(403, 'item_kind.none_to_create'));
}, 60_000);
