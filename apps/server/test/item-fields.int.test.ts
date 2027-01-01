// 团队自己加的字段（docs/10 §8.5、§8.9）：加、填、筛、查、去掉再加回来；谁能改、别的空间、合并、换种类；每种事项一份页面。
// 按钮、说话、SDK 改的一样，在 ai/fields.int.test.ts。
import {
  DEFAULT_ITEM_PAGE,
  type ItemField,
  type ItemFieldFilters,
  type ItemFieldGiven,
  type ItemFieldPeople,
  type ItemFieldsUsed,
  type ItemKindList,
  type ItemPageView,
  type RequestView,
  type TicketDetail,
  type TicketSummary,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  repos,
  repoTargets,
  roleBindings,
  roles,
  triageResults,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { configureItemKinds } from '../src/service/item-kind-service.ts';
import { ticketMaterial } from '../src/service/ticket-material.ts';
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

async function call<T = Record<string, unknown>>(
  who: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
) {
  const res = await server.inject({
    method,
    url: `/v1/workspaces/${s.workspaceId}${url}`,
    payload,
    headers: {
      authorization: `Bearer ${signAccessToken(settings, who, Date.now())}`,
      'idempotency-key': crypto.randomUUID(),
    },
  });
  return { status: res.statusCode, body: res.json() as T & { code?: string; data?: unknown } };
}
const no = (status: number, code: string) => ({ status, body: { code } });
const inSpace = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) => withWorkspaceTx(db, s, fn);

const kind = async (said: string, who = s.userId) =>
  (await call<ItemKindList>(who, 'GET', '/item-kinds')).body.items.find(
    (k) => k.name === said || k.kind === said,
  )!;
const fieldsOf = async (said: string) => (await kind(said)).item_fields;
const keyOf = async (said: string, name: string) =>
  (await fieldsOf(said)).find((f) => f.name === name)!.key;
/** 照页面那样整份存 */
async function save(said: string, change: object, who = s.userId) {
  const k = await kind(said);
  const { name, prefix, hint, create_roles, edit_roles, item_fields } = k;
  return call<{ version_no: number; run_id: string }>(who, 'PUT', `/item-kinds/${k.kind}`, {
    ...{ name, prefix, hint, create_roles, edit_roles, item_fields },
    ...change,
    base_version_no: k.version_no,
  });
}
const revert = (k: string, version_no: number) =>
  call(s.userId, 'POST', `/item-kinds/${k}/revert`, { version_no });
const undo = async (run: string) =>
  (
    await call<{ items: { code?: string }[] }>(s.userId, 'POST', '/action-runs/undo', {
      runs: [run],
    })
  ).body;

const SECONDS = { name: '现在几秒', type: 'number', required: true };
const PAGES = {
  name: '影响的页面',
  type: 'many',
  required: false,
  options: [{ text: '首页' }, { text: '列表页' }, { text: '详情页' }],
};
const PERF = {
  name: '性能优化',
  prefix: 'P',
  hint: '页面或接口慢，要改代码才能变快',
  create_roles: [] as string[],
  edit_roles: [] as string[],
  item_fields: [SECONDS, PAGES] as object[],
};
const add = async (over: object = {}) => {
  const r = await call<{ kind: string }>(s.userId, 'POST', '/item-kinds', { ...PERF, ...over });
  expect(r).toMatchObject({ status: 200 });
  return r.body.kind;
};

async function made(kind: string, who = s.userId): Promise<TicketDetail> {
  const r = await call<RequestView>(who, 'POST', '/requests', {
    text: '导出太慢',
    fields: { project_id: s.projectId, kind },
  });
  expect(r.body).toMatchObject({ status: 'ticketed' });
  return seen(r.body.ticket!.id);
}
const seen = async (id: string, who = s.userId) =>
  (await call<TicketDetail>(who, 'GET', `/tickets/${id}`)).body;
const texts = async (id: string) =>
  Object.fromEntries((await seen(id)).item_fields.map((f) => [f.name, f.text]));
const set = (
  id: string,
  key: string,
  value: ItemFieldGiven,
  was: ItemFieldGiven = null,
  who = s.userId,
) => call<{ run_id: string }>(who, 'POST', `/tickets/${id}/item-fields/${key}`, { value, was });
const listed = async (query: string, who = s.userId) =>
  (await call<{ items: TicketSummary[] }>(who, 'GET', `/tickets?${query}`)).body.items;
const nos = async (...filters: string[]) =>
  (await listed(filters.map((f) => `item_field=${encodeURIComponent(f)}`).join('&')))
    .map((x) => x.no)
    .sort();
const stored = async (id: string) =>
  (await su.query('select item_fields from tickets where id = $1', [id])).rows[0].item_fields;

/** 搭一张卡查一次：AI 的「查工单」「数工单」是同一条 */
async function ask(query: string, args: object, columns: string[]): Promise<string[][]> {
  const r = await call<{
    spec: { elements: { c: { props: object }; l: { props: { rows: string[][] } } } };
  }>(s.userId, 'POST', '/layouts/board/preview', {
    spec: {
      root: 'p',
      elements: {
        p: { type: 'page', props: {}, children: ['c'] },
        c: { type: 'card', props: {}, children: ['l'] },
        l: {
          type: 'table',
          props: {
            columns: columns.map((field) => ({ field, label: field })),
            limit: 8,
            bind: { query, args },
          },
        },
      },
    },
  });
  if (!r.body.spec?.elements.l.props.rows) throw new Error(JSON.stringify(r.body));
  return r.body.spec.elements.l.props.rows;
}
const found = async (args: object) =>
  (await ask('find_tickets', args, ['no'])).map(([x]) => x).sort();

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
  s = await seedSpace(db, `fields-${++spaces}`);
  await inSpace(async (tx, ctx) => {
    const r = await insertRow(tx, ctx, repos, {
      sourceType: 'local',
      path: 'demo/web',
      cloneUrl: 'file:///nowhere/web.git',
      defaultBranch: 'main',
    });
    await insertRow(tx, ctx, repoTargets, {
      projectId: s.projectId,
      repoId: r.id,
      probeState: 'done',
      autoDetectedMeta: {
        default_branch: 'main',
        build_command: 'pnpm build',
        asset_url_patterns: [],
      },
    });
    const person = async (name: string) => {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}-${spaces}@fields.test`, displayName: name })
        .returning();
      const role = await insertRow(tx, ctx, roles, {
        key: `r-${name}`,
        name,
        permissions: ['view', 'create', 'triage', 'assign', 'cancel'].map(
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
afterEach(() => configureItemKinds({ max: 20, maxFields: 30, maxOptions: 50, recycleDays: 30 }));
afterAll(async () => {
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

it('加字段就能填、能筛、能查、能分组数；去掉就看不到，加回来是同一个，以前填的还在', async () => {
  const f = await add();
  const [one, two, three] = [await made(f), await made(f), await made(f)];
  await made('bug');
  const [sec, pages] = (await fieldsOf(f)).map((x) => x.key) as [string, string];
  const [home, rows] = (await fieldsOf(f))[1]!.options!.map((o) => o.id) as [string, string];
  expect(one.item_fields).toMatchObject([
    { name: '现在几秒', type: 'number', required: true, value: null, text: '' },
    { name: '影响的页面', type: 'many', required: false, value: null, text: '' },
  ]);
  expect(one.item_fields_why).toBeNull();

  expect((await set(one.id, sec, 5)).status).toBe(200);
  expect((await set(two.id, sec, 1.5)).status).toBe(200);
  // 选几个的按选项的先后存，写重了只算一个
  expect((await set(one.id, pages, [rows, home, rows])).status).toBe(200);
  expect((await set(three.id, pages, ['首页'])).status).toBe(200);
  expect(await stored(one.id)).toEqual({ [sec]: 5, [pages]: [home, rows] });
  expect(await texts(one.id)).toEqual({ 现在几秒: '5', 影响的页面: '首页、列表页' });

  expect(await nos(`${sec}:from:2`)).toEqual(['P-1']);
  expect(await nos(`${sec}:from:1`, `${sec}:to:2`)).toEqual(['P-2']);
  expect(await nos(`${sec}:is:5`, `${sec}:none:`)).toEqual(['P-1', 'P-3']);
  expect(await nos(`${pages}:is:${home}`)).toEqual(['P-1', 'P-3']);
  expect(await nos(`${pages}:is:${home}`, `${sec}:none:`)).toEqual(['P-3']);
  expect(await nos(`${pages}:is:${rows}`, `${pages}:none:`)).toEqual(['P-1', 'P-2']);
  const filters = (await call<ItemFieldFilters>(s.userId, 'GET', `/item-kinds/${f}/filters`)).body;
  expect(filters.items).toMatchObject([
    { name: '现在几秒', options: [], none: 1 },
    {
      name: '影响的页面',
      options: [
        { text: '首页', count: 2 },
        { text: '列表页', count: 1 },
        { text: '详情页', count: 0 },
      ],
      none: 1,
    },
  ]);

  expect(await found({ field: '现在几秒', from: '2' })).toEqual(['P-1']);
  expect(await found({ field: '影响的页面', value: '首页' })).toEqual(['P-1', 'P-3']);
  expect(await found({ field: '影响的页面' })).toEqual(['P-1', 'P-3']);
  const group = { group_by: 'field', group_field: '影响的页面', within_days: 7 };
  expect(Object.fromEntries(await ask('ticket_stats', group, ['label', 'created']))).toEqual({
    首页: '2',
    列表页: '1',
    没填: '1',
  });

  // 去掉：不显示、不能填、不能筛；填的还在库里
  const all = await fieldsOf(f);
  expect((await save(f, { item_fields: [all[1]] })).status).toBe(200);
  expect(await texts(one.id)).toEqual({ 影响的页面: '首页、列表页' });
  expect(await set(one.id, sec, 9, 5)).toMatchObject(no(409, 'item_field.off'));
  expect(await nos(`${sec}:is:5`)).toEqual([]);
  expect(await stored(one.id)).toMatchObject({ [sec]: 5 });
  const used = (await call<ItemFieldsUsed>(s.userId, 'GET', `/item-kinds/${f}/fields`)).body.items;
  expect(used).toEqual(
    expect.arrayContaining([
      { key: sec, used: 2 },
      { key: pages, used: 2 },
    ]),
  );
  // 新起一个同名的不当成同一个，要说清楚
  expect(await save(f, { item_fields: [all[1], { ...SECONDS, type: 'text' }] })).toMatchObject(
    no(409, 'item_kind.field_dropped'),
  );
  expect((await save(f, { item_fields: [all[1], { ...all[0], name: '现在要几秒' }] })).status).toBe(
    200,
  );
  expect(await texts(one.id)).toEqual({ 影响的页面: '首页、列表页', 现在要几秒: '5' });
  expect(await texts(three.id)).toEqual({ 影响的页面: '首页', 现在要几秒: '' });
}, 60_000);

it('字段是哪一种不能改，编号不能自己编；名字不重；满了不能再加；选项去掉以后以前选的还在', async () => {
  const f = await add();
  const all = await fieldsOf(f);
  const [sec, pages] = all as [ItemField, ItemField];
  const put = (...item_fields: object[]) => save(f, { item_fields });
  expect(await put({ ...sec, type: 'text' }, pages)).toMatchObject(
    no(409, 'item_kind.field_type_fixed'),
  );
  expect(await put(sec, pages, { ...SECONDS, name: '甲', key: 'f_00000000' })).toMatchObject(
    no(422, 'item_kind.field_odd'),
  );
  expect(await put(sec, pages, { ...SECONDS, name: '影响的页面' })).toMatchObject(
    no(409, 'item_kind.field_twice'),
  );
  expect(await put(sec, pages, { ...SECONDS, name: '标签' })).toMatchObject(
    no(409, 'item_kind.field_builtin'),
  );
  expect(await put(sec, { ...pages, options: [] })).toMatchObject(
    no(422, 'item_kind.field_no_options'),
  );
  configureItemKinds({ maxFields: 2, maxOptions: 3 });
  const more = { name: '客户', type: 'text', required: false };
  expect(await put(sec, pages, more)).toMatchObject(no(409, 'item_kind.fields_full'));
  expect(
    await put(sec, { ...pages, options: [...pages.options!, { text: '弹窗' }] }),
  ).toMatchObject(no(409, 'item_kind.field_options_full'));

  const one = await made(f);
  const [home, rows] = pages.options!;
  await set(one.id, pages.key, [home!.id, rows!.id]);
  expect((await put(sec, { ...pages, options: [home] })).status).toBe(200);
  expect(await texts(one.id)).toMatchObject({ 影响的页面: '首页、列表页' });
  const now = [home!.id, rows!.id];
  expect(await nos(`${pages.key}:is:${rows!.id}`)).toEqual(['P-1']);
  // 原来选着的能留着、能取消；取消了就和别的单一样，不能再选
  for (const [to, was] of [
    [['列表页'], now],
    [now, [rows!.id]],
    [[home!.id], now],
  ] as const)
    expect((await set(one.id, pages.key, [...to], [...was])).status).toBe(200);
  expect(await set(one.id, pages.key, now, [home!.id])).toMatchObject(
    no(404, 'item_field.option_not_found'),
  );
}, 60_000);

it('换回旧版：后来加的字段收起来，不丢填过的；再换回来就又有了；撤回也一样', async () => {
  const f = await add({ item_fields: [SECONDS] });
  const sec = (await fieldsOf(f))[0]!;
  const added = await save(f, {
    item_fields: [
      { ...sec, name: '几秒', required: false },
      { name: '客户', type: 'text', required: false },
    ],
  });
  const one = await made(f);
  const client = await keyOf(f, '客户');
  await set(one.id, sec.key, 5);
  await set(one.id, client, '远航');

  expect((await revert(f, 1)).status).toBe(200);
  expect(await texts(one.id)).toEqual({ 现在几秒: '5' });
  expect(await fieldsOf(f)).toMatchObject([
    { key: sec.key, name: '现在几秒', required: true },
    { key: client, name: '客户', off: true },
  ]);
  // 收起来以后，同名的换一种类型也加不上，所以以前填的不会被当成别的
  expect(
    await save(f, { item_fields: [sec, { name: '客户', type: 'number', required: false }] }),
  ).toMatchObject(no(409, 'item_kind.field_dropped'));
  expect((await revert(f, 2)).status).toBe(200);
  expect(await texts(one.id)).toEqual({ 几秒: '5', 客户: '远航' });

  const dropped = await save(f, { item_fields: [] });
  expect(await texts(one.id)).toEqual({});
  await undo(dropped.body.run_id);
  expect(await texts(one.id)).toEqual({ 几秒: '5', 客户: '远航' });
  // 中间又改过的撤回不了
  expect(JSON.stringify(await undo(added.body.run_id))).toContain('后来又改过');
}, 60_000);

it('填的按是哪一种查；人只能是看得见这个项目的成员；必填的不能清空；两个人同时填说出是谁改的', async () => {
  const types = ['text', 'number', 'date', 'person', 'link'] as const;
  const f = await add({
    item_fields: [
      ...types.map((type) => ({ name: type, type, required: type === 'text' })),
      { name: 'one', type: 'one', required: false, options: [{ text: '高' }, { text: '低' }] },
    ],
  });
  const one = await made(f);
  const key = Object.fromEntries((await fieldsOf(f)).map((x) => [x.name, x.key]));
  const bad: [string, ItemFieldGiven, string][] = [
    ['text', 'x'.repeat(501), 'too_long'],
    ['text', '', 'required'],
    ['text', ['甲'], 'one_only'],
    ['number', '五', 'not_number'],
    ['number', '1e9', 'not_number'],
    ['date', '2026-02-30', 'not_date'],
    ['date', '明天', 'not_date'],
    ['link', 'javascript:alert(1)', 'not_link'],
    ['link', 'https://me:pw@demo.test/', 'not_link'],
    ['one', '中', 'option_not_found'],
    ['person', '路人', 'person_not_found'],
  ];
  for (const [name, value, why] of bad)
    expect([name, value, (await set(one.id, key[name]!, value)).body.code]).toEqual([
      name,
      value,
      `item_field.${why}`,
    ]);
  const stranger = (await seedSpace(db, `fields-${spaces}-who`)).userId;
  expect(await set(one.id, key.person!, stranger)).toMatchObject({ status: 404 });

  const good: [string, ItemFieldGiven, string][] = [
    ['text', ' 远航 ', '远航'],
    ['number', 3.25, '3.25'],
    ['date', '2026-12-31', '2026-12-31'],
    ['link', 'https://demo.test/a?b=1', 'https://demo.test/a?b=1'],
    ['one', '高', '高'],
    ['person', dev.id, '开发'],
  ];
  for (const [name, value] of good)
    expect([name, (await set(one.id, key[name]!, value)).status]).toEqual([name, 200]);
  expect(await texts(one.id)).toEqual(
    Object.fromEntries(good.map(([name, , text]) => [name, text])),
  );
  const people = (
    await call<ItemFieldPeople>(s.userId, 'GET', `/tickets/${one.id}/item-fields/people`)
  ).body.items;
  expect(people.map((p) => p.name)).toEqual(expect.arrayContaining(['产品', '开发']));
  expect(people.map((p) => p.id)).not.toContain(stranger);
  expect(await nos(`${key.date!}:from:2026-12-01`)).toEqual(['P-1']);
  expect(await nos(`${key.date!}:from:2027-01-01`)).toEqual([]);
  expect(await nos(`${key.text!}:has:远`)).toEqual(['P-1']);
  expect(await nos(`${key.person!}:is:${dev.id}`)).toEqual(['P-1']);
  expect(await listed(`item_field=${key.text!}:from:1`)).toBeUndefined();

  // 两个人同时填
  const mine = await set(one.id, key.number!, 4, 3.25, dev.id);
  expect(mine.status).toBe(200);
  expect(await set(one.id, key.number!, 6, 3.25, pm.id)).toMatchObject({
    ...no(409, 'item_field.changed'),
    body: { data: { by: '开发', name: 'number', value: 4, text: '4' } },
  });
  expect(await set(one.id, key.number!, 4, 4)).toMatchObject(no(409, 'item_field.same'));
  // 撤回写回原来的；后来又改过就不动
  const again = await set(one.id, key.number!, 7, 4);
  await undo(again.body.run_id);
  expect((await texts(one.id)).number).toBe('4');
  await undo(mine.body.run_id);
  expect((await texts(one.id)).number).toBe('4');
}, 60_000);

it('谁能改：限定了角色的，不在里面的人看得到、填不了；没有分派权限的一样；别的空间看不到、填不了、筛不出', async () => {
  const f = await add({ edit_roles: [pm.role] });
  const one = await made(f);
  const sec = await keyOf(f, '现在几秒');
  await set(one.id, sec, 5);
  const was = await stored(one.id);
  const his = await seen(one.id, dev.id);
  expect(his.item_fields[0]).toMatchObject({ text: '5' });
  expect(his.item_fields_why).toContain('只有');
  expect(await set(one.id, sec, 6, 5, dev.id)).toMatchObject(no(403, 'item_kind.no_edit'));
  expect(
    (await call<ItemFieldPeople>(dev.id, 'GET', `/tickets/${one.id}/item-fields/people`)).body
      .items,
  ).toEqual([]);
  expect((await seen(one.id, pm.id)).item_fields_why).toBeNull();
  await su.query("update roles set permissions = '{core:tickets:view}' where id = $1", [pm.role]);
  expect((await seen(one.id, pm.id)).item_fields_why).toBe('你没有改这张单的权限');
  expect((await set(one.id, sec, 6, 5, pm.id)).status).toBe(403);
  // 加、改、去掉字段要能管理空间
  expect((await save(f, { item_fields: [] }, dev.id)).status).toBe(403);
  expect((await call(dev.id, 'GET', `/item-kinds/${f}/fields`)).status).toBe(403);
  // 去掉了的字段、选项只给能管理的人看
  await save(f, { item_fields: [(await fieldsOf(f))[1]] });
  expect((await kind(f, dev.id)).item_fields.map((x) => x.name)).toEqual(['影响的页面']);
  expect((await kind(f)).item_fields).toHaveLength(2);
  expect(await stored(one.id)).toEqual(was);

  const here = s;
  s = await seedSpace(db, `fields-${spaces}-other`);
  const mine = await add();
  await su.query(
    `insert into tickets(workspace_id,project_id,seq_no,title,status,kind,no_prefix)
     values ($1,$2,1,'这边的','pending',$3,'P')`,
    [s.workspaceId, s.projectId, mine],
  );
  expect(await set(one.id, sec, 6, 5)).toMatchObject({ status: 404 });
  expect((await call(s.userId, 'GET', `/tickets/${one.id}/item-fields/people`)).status).toBe(404);
  for (const at of ['fields', 'filters'])
    expect((await call(s.userId, 'GET', `/item-kinds/${f}/${at}`)).status).toBe(404);
  expect(await nos(`${sec}:is:5`)).toEqual([]);
  expect(await nos(`${sec}:none:`)).toEqual([]);
  s = here;
  expect(await stored(one.id)).toEqual(was);
}, 60_000);

it('看不见的项目里的单不算进筛选的张数，也筛不出来', async () => {
  const f = await add();
  const one = await made(f);
  const key = await keyOf(f, '影响的页面');
  await set(one.id, key, ['首页']);
  const { rows } = await su.query<{ id: string }>(
    "insert into projects(workspace_id,name,slug) values ($1,'机密','secret') returning id",
    [s.workspaceId],
  );
  await su.query(
    `insert into tickets(workspace_id,project_id,seq_no,title,status,kind,no_prefix,item_fields)
     select workspace_id,$2,90,'机密的','pending',kind,'P',item_fields from tickets where id = $1`,
    [one.id, rows[0]!.id],
  );
  const at = async (who: string) =>
    (await call<ItemFieldFilters>(who, 'GET', `/item-kinds/${f}/filters`)).body.items[1]!
      .options[0]!;
  const home = await at(dev.id);
  expect(home).toMatchObject({ text: '首页', count: 1 });
  expect((await listed(`item_field=${key}:is:${home.id}`, dev.id)).map((x) => x.no)).toEqual([
    'P-1',
  ]);
}, 60_000);

it('换成别的种类：原来填的不显示、还留着，换回来就又有了', async () => {
  const f = await add();
  const one = await made(f);
  const sec = await keyOf(f, '现在几秒');
  await set(one.id, sec, 5);
  const turn = async (value: string) => {
    const result = await inSpace(async (tx, ctx) => {
      const r = await insertRow(tx, ctx, triageResults, {
        ticketId: one.id,
        runNo: ++sorted,
        trigger: 'created',
        status: 'done',
        suggestions: [],
        finishedAt: new Date(),
      });
      return r.id;
    });
    const url = `/tickets/${one.id}/triage/${result}/fields/kind/change`;
    expect((await call(s.userId, 'POST', url, { value })).status).toBe(200);
  };
  await turn('bug');
  expect((await seen(one.id)).item_fields).toEqual([]);
  expect(await set(one.id, sec, 6, 5)).toMatchObject({ status: 404 });
  expect(await nos(`${sec}:is:5`)).toEqual([]);
  await turn(f);
  expect(await texts(one.id)).toMatchObject({ 现在几秒: '5' });
}, 60_000);

it('合到一起：留下的那张填的不动、不自动补，合过来的填过什么写在它那条里，AI 也看得到；拆开就带回去', async () => {
  const f = await add();
  const said = async () =>
    (
      await call<RequestView>(s.userId, 'POST', '/requests', {
        text: '导出太慢',
        fields: { project_id: s.projectId, kind: f },
      })
    ).body;
  const [a, b] = [await said(), await said()];
  const [mine, kept] = [a.ticket!.id, b.ticket!.id];
  const [sec, pages] = [await keyOf(f, '现在几秒'), await keyOf(f, '影响的页面')];
  await set(mine, sec, 5);
  await set(mine, pages, ['首页']);
  await set(kept, sec, 2);
  const was = [await stored(mine), await stored(kept)];
  const r = await call(s.userId, 'POST', `/tickets/${mine}/merge`, {
    into: kept,
    rev: (await seen(mine)).rev,
  });
  expect(r).toMatchObject({ status: 200 });
  expect([await stored(mine), await stored(kept)]).toEqual(was);
  const view = async () => (await call<RequestView>(s.userId, 'GET', `/requests/${a.id}`)).body;
  const filled = [
    { name: '现在几秒', text: '5' },
    { name: '影响的页面', text: '首页' },
  ];
  expect((await view()).joined).toMatchObject({ filled });
  const given = await inSpace(async (tx) => {
    const t = await tx.query.tickets.findFirst({ where: (x, { eq }) => eq(x.id, kept) });
    return JSON.stringify(
      await ticketMaterial(tx, '/nonexistent', s.workspaceId, t!, { chars: 20_000 }),
    );
  });
  expect(given).toContain('现在几秒: 2');
  expect(given).toContain('现在几秒: 5');

  const apart = await call<RequestView>(s.userId, 'POST', `/requests/${a.id}/split`, {
    rev: (await view()).rev,
  });
  expect(apart.status).toBe(200);
  const own = (await view()).ticket!.id;
  expect(await texts(own)).toEqual({ 现在几秒: '5', 影响的页面: '首页' });
  expect(await stored(kept)).toEqual(was[1]);
}, 60_000);

it('每种事项一份页面：从共用的改起，别的种类不变；分组和打开时怎么筛只看共用的；去掉就和别的一样', async () => {
  const f = await add();
  const one = await made(f);
  await made('bug');
  const sec = await keyOf(f, '现在几秒');
  await set(one.id, sec, 5);
  const page = async (who = s.userId) => (await call<ItemPageView>(who, 'GET', '/item-page')).body;
  const shared = {
    ...DEFAULT_ITEM_PAGE,
    list: {
      ...DEFAULT_ITEM_PAGE.list,
      filter: { ...DEFAULT_ITEM_PAGE.list.filter, phase: 'todo' },
    },
  };
  const put = (slot: string, spec: object, who = s.userId) =>
    call(who, 'PUT', `/layouts/${slot}`, { spec, note: '', base_version_no: null });
  expect((await put('item_page', shared)).status).toBe(200);
  const own = {
    ...shared,
    tabs: shared.tabs.slice(0, 2),
    list: { ...shared.list, fields: [{ id: sec }, { id: 'note' }] },
  };
  const slot = `item_page:${f}`;
  expect((await put(slot, own, dev.id)).status).toBe(403);
  expect((await put(slot, own)).status).toBe(200);
  expect((await put(`item_page:${crypto.randomUUID()}`, own)).status).toBe(404);
  expect(await page(dev.id)).toMatchObject({
    can_edit: false,
    page: { tabs: shared.tabs, list: { filter: { phase: 'todo' } } },
    kinds: [
      {
        kind: f,
        layout: { version_no: 1 },
        page: {
          tabs: own.tabs,
          list: { fields: own.list.fields, filter: DEFAULT_ITEM_PAGE.list.filter },
        },
      },
    ],
  });
  const row = async () => (await listed(`kind=${f}`))[0]!.item_fields;
  expect(await row()).toEqual([{ key: sec, name: '现在几秒', text: '5' }]);
  expect((await listed('kind=bug'))[0]!.item_fields).toEqual([]);
  // 字段去掉了，页面不用跟着改：加回来就又有了
  const all = await fieldsOf(f);
  await save(f, { item_fields: [all[1]] });
  expect(await row()).toEqual([]);
  await save(f, { item_fields: all });
  expect(await row()).toHaveLength(1);

  // 自己搭的标签里也能放团队的字段，不用等分诊
  const built = {
    root: 'p',
    elements: {
      p: { type: 'page', props: {}, children: ['c'] },
      c: { type: 'card', props: {}, children: ['l'] },
      l: { type: 'fields', props: { fields: [{ key: '现在几秒' }, { key: '影响的页面' }] } },
    },
  };
  const tab = {
    ...own,
    tabs: [...own.tabs, { id: 'my.perf', name: '性能' }],
    built: { 'my.perf': built },
  };
  const saved = await call(s.userId, 'PUT', `/layouts/${slot}`, {
    spec: tab,
    note: '',
    base_version_no: 1,
  });
  expect(saved).toMatchObject({ status: 200 });
  const shown = await call<{ spec: { elements: { l: { props: object } } } }>(
    s.userId,
    'GET',
    `/layouts/${slot}/view?ticket=P-1&tab=my.perf`,
  );
  expect(shown.body.spec.elements.l.props).toMatchObject({
    items: [
      { key: sec, name: '现在几秒', type: 'number', text: '5', can_change: true },
      { name: '影响的页面', type: 'many', many: true, options: [{ text: '首页' }, {}, {}] },
    ],
  });

  const gone = await server.inject({
    method: 'DELETE',
    url: `/v1/workspaces/${s.workspaceId}/layouts/${slot}`,
    headers: {
      authorization: `Bearer ${signAccessToken(settings, s.userId, Date.now())}`,
      'idempotency-key': crypto.randomUUID(),
    },
  });
  expect(gone.statusCode).toBe(204);
  expect((await page()).kinds).toEqual([]);
}, 60_000);
