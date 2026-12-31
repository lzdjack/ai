// 事项页（docs/10 §8.1～§8.3）：谁能看、谁能改，每次改存一版；自己搭的标签里三种新卡片现查；指着页面问 AI 只带编号。
import {
  DEFAULT_ITEM_PAGE,
  dropEntry,
  placeEntry,
  type ItemPage,
  type ItemPageView,
  type UiSpec,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { ensureMain, listAiSessions } from '../src/service/ai-colleague-service.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let test: TestDb, db: Db, su: pg.Pool, A: Space, member: string, app: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
const field = (text: string) =>
  JSON.stringify([{ key: 'cust', name: '客户', values: [{ id: '', text }] }]);
beforeAll(async () => {
  test = await createTestDb();
  db = createDb(test.appUrl);
  su = new pg.Pool({ connectionString: test.superUrl });
  A = await seedSpace(db, 'page');
  member = (await seedSpace(db, 'guest')).userId;
  const ws = A.workspaceId;
  await su.query('insert into workspace_members(workspace_id,user_id) values ($1,$2)', [
    ws,
    member,
  ]);
  await su.query(
    "insert into role_bindings(workspace_id,user_id,role_id,scope_type,scope_id) select $1,$2,id,'project',$3 from roles where workspace_id=$1 and key='member'",
    [ws, member, A.projectId],
  );
  const secret = (
    await su.query(
      "insert into projects(workspace_id,name,slug) values ($1,'机密','secret') returning id",
      [ws],
    )
  ).rows[0].id;
  const conn = (
    await su.query(
      `insert into connectors (workspace_id, plugin_id, name, category, ticket_fields)
       values ($1, 'tracker', '工单平台', 'issue_tracker', $2) returning id`,
      [ws, JSON.stringify([{ key: 'cust', name: '客户', type: 'option' }])],
    )
  ).rows[0].id;
  await su.query(
    `insert into tickets(workspace_id,project_id,seq_no,title,status,body,connector_id,source_fields,attachments) values
     ($1,$2,1,'导出慢','pending','点导出要等一分钟',$4,$5,$7),
     ($1,$2,2,'打不开','pending','',$4,$5,'[]'),
     ($1,$2,3,'别家的','pending','',$4,$6,'[]'),
     ($1,$2,4,'没填客户','pending','',$4,'[]','[]'),
     ($1,$3,5,'看不到的','pending','',$4,$5,'[]')`,
    [
      ws,
      A.projectId,
      secret,
      conn,
      field('远航'),
      field('蓝海'),
      JSON.stringify([
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: '截图.png',
          content_type: 'image/png',
          size: 3,
        },
        {
          id: '22222222-2222-4222-8222-222222222222',
          name: '日志.txt',
          content_type: 'text/plain',
          size: 3,
        },
      ]),
    ],
  );
  app = buildApp({ db, accounts: settings, sources: testSources(), runner: {} as never });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  await db?.close();
  await su?.end();
  await test?.drop();
});

async function call(method: 'GET' | 'POST' | 'PUT', path: string, body?: object, user = A.userId) {
  const r = await app.inject({
    method,
    url: `/v1/workspaces/${A.workspaceId}/${path}`,
    headers: {
      authorization: 'Bearer ' + signAccessToken(settings, user, Date.now(), 'mobile'),
      'idempotency-key': crypto.randomUUID(),
    },
    payload: body,
  });
  return { status: r.statusCode, body: r.body ? r.json() : null };
}
const SAME = 'my.same';
const cards = (elements: UiSpec['elements']): UiSpec => ({
  root: 'p',
  elements: {
    p: { type: 'page', props: {}, children: Object.keys(elements).map((k) => `card_${k}`) },
    ...Object.fromEntries(
      Object.keys(elements).map((k) => [
        `card_${k}`,
        { type: 'card', props: { title: k }, children: [k] },
      ]),
    ),
    ...elements,
  },
});
const list = (args: object) => ({
  type: 'list',
  props: {
    bind: { query: 'find_tickets', args },
    title_fields: ['no', 'title'],
    sub_fields: [],
    limit: 5,
  },
});
const same = cards({
  l: list({ field: '客户', value: '$ticket.value' }),
  f: {
    type: 'fields',
    props: { fields: [{ key: 'severity' }, { key: 'assignee', name: '谁来修' }] },
  },
  i: { type: 'image', props: { from: 'report' } },
  t: { type: 'longtext', props: { from: 'report' } },
});
const page: ItemPage = {
  ...DEFAULT_ITEM_PAGE,
  tabs: placeEntry(
    [...DEFAULT_ITEM_PAGE.tabs, { id: SAME, name: '同一个客户' }],
    'evidence',
    'chat',
  ),
  actions: dropEntry(DEFAULT_ITEM_PAGE.actions, 'open_source'),
  built: { [SAME]: same },
};

describe('事项页', () => {
  it('没改过的是默认的样子；大家都能看，有权限的人才能改', async () => {
    const seen = await call('GET', 'item-page', undefined, member);
    expect(seen).toMatchObject({ status: 200, body: { layout: null, can_edit: false } });
    expect((seen.body as ItemPageView).page).toEqual(DEFAULT_ITEM_PAGE);
    expect((await call('GET', 'item-page')).body.can_edit).toBe(true);
    const put = { spec: page, base_version_no: null };
    expect(await call('PUT', 'layouts/item_page', put, member)).toMatchObject({ status: 403 });
    expect(await call('GET', 'layouts/item_page/source', undefined, member)).toMatchObject({
      status: 403,
    });
  });

  it('里面有画不了的标签整份不存；存一版，别人马上看到；后存的被提醒；能回到以前', async () => {
    const wrong = {
      ...page,
      built: { [SAME]: cards({ f: { type: 'fields', props: { fields: [{ key: 'nope' }] } } }) },
    };
    expect(
      await call('PUT', 'layouts/item_page', { spec: wrong, base_version_no: null }),
    ).toMatchObject({
      status: 422,
      body: { data: { problems: [{ code: 'layout.item_field', params: { tab: SAME } }] } },
    });
    // 一份看板放不进来
    expect(
      (await call('PUT', 'layouts/item_page', { spec: same, base_version_no: null })).status,
    ).toBe(422);
    expect(await call('PUT', 'layouts/item_page', { spec: page, base_version_no: null })).toEqual({
      status: 200,
      body: { version_no: 1 },
    });
    const seen = (await call('GET', 'item-page', undefined, member)).body as ItemPageView;
    expect(seen.page.tabs.slice(0, 2).map((x) => x.id)).toEqual(['evidence', 'chat']);
    // 里面放什么不给没有权限的人
    expect(seen.page.built).toEqual({});
    expect(
      await call('PUT', 'layouts/item_page', { spec: DEFAULT_ITEM_PAGE, base_version_no: null }),
    ).toMatchObject({
      status: 409,
    });
    expect(
      await call('PUT', 'layouts/item_page', { spec: DEFAULT_ITEM_PAGE, base_version_no: 1 }),
    ).toMatchObject({
      status: 200,
    });
    expect(
      await call('POST', 'layouts/item_page/revert', { version_no: 1, base_version_no: 2 }),
    ).toMatchObject({ body: { version_no: 3 } });
    expect((await call('GET', 'layouts/item_page/source')).body.layout.spec.built[SAME]).toEqual(
      same,
    );
  });

  it('自己搭的标签按看的人现查：同一个客户的、填字段、图片、长文字', async () => {
    const at = (ticket: string, user = member) =>
      call('GET', `layouts/item_page/view?tab=${SAME}&ticket=${ticket}`, undefined, user);
    const el = (await at('M-1')).body.spec.elements;
    const names = (x: typeof el) => JSON.stringify(x.l.props.items);
    expect(el.l.props.items).toHaveLength(2);
    expect(names(el)).not.toMatch(/别家的|看不到的/);
    expect((await at('M-1', A.userId)).body.spec.elements.l.props.items).toHaveLength(3);
    // 没分诊好：只能看，说清原因
    expect(el.f.props).toMatchObject({
      result_id: null,
      items: [
        { key: 'severity', can_change: false },
        { key: 'assignee', name: '谁来修', can_change: false },
      ],
    });
    expect(el.f.props.items[0].why).toBeTruthy();
    expect(el.i.props.items).toEqual([
      { id: '11111111-1111-4111-8111-111111111111', name: '截图.png' },
    ]);
    expect(el.t.props.text).toBe('点导出要等一分钟');
    const none = (await at('M-4')).body.spec.elements;
    expect(none.card_l.props).toMatchObject({
      state: 'empty',
      empty: expect.stringContaining('客户'),
    });
    expect((await at('M-5')).status).toBe(404);
    expect((await call('GET', 'layouts/item_page/view?tab=my.gone&ticket=M-1')).status).toBe(404);
  });

  it('指着页面、标签、选中的几条问 AI：只带编号，名字按这个人的权限现查', async () => {
    const ask = async (user: string, ref: object) => {
      const who = { userId: user, workspaceId: A.workspaceId };
      await ensureMain(db, who);
      const session = (await listAiSessions(db, who)).items.find((x) => x.kind === 'main')!;
      const id = crypto.randomUUID();
      const r = await call(
        'POST',
        'ai/commands',
        {
          type: 'send',
          mode: 'auto',
          session_id: session.id,
          text: '这是什么',
          refs: [{ kind: 'page', ...ref }],
          client_msg_id: id,
        },
        user,
      );
      const rows = await su.query('select payload from ai_inbox where client_msg_id=$1', [id]);
      return { status: r.status, refs: rows.rows[0]?.payload.refs };
    };
    // 递上来的标题不算数
    expect(await ask(member, { ticket_no: 'M-1', tab: SAME, title: '假的' })).toEqual({
      status: 200,
      refs: [expect.objectContaining({ ticket_no: 'M-1', tab: SAME, title: 'M-1 · 同一个客户' })],
    });
    const picked = await ask(member, { items: ['M-1', 'M-2'] });
    expect(picked.refs[0]).toMatchObject({ items: ['M-1', 'M-2'] });
    expect(JSON.stringify(picked)).not.toContain('导出慢');
    expect((await ask(member, { items: ['M-1', 'M-5'] })).refs).toBeUndefined();
    // 指到看不见的整条退回，和别的引用一样
    expect(await ask(member, { ticket_no: 'M-5' })).toEqual({ status: 422, refs: undefined });
  });
});
