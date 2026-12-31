import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { LayoutView, UiSpec } from '@cloudcraft/core-protocol';
import { localVault } from '../src/service/vault.ts';
import { inRead } from '../src/service/assistant-tools.ts';
import { resolveLayout } from '../src/service/layout-resolve.ts';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let test: TestDb, db: Db, su: pg.Pool, A: Space, member: string, app: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
beforeAll(async () => {
  test = await createTestDb();
  db = createDb(test.appUrl);
  su = new pg.Pool({ connectionString: test.superUrl });
  A = await seedSpace(db, 'layouts');
  member = (await seedSpace(db, 'other')).userId;
  const ws = A.workspaceId;
  await su.query('insert into workspace_members(workspace_id,user_id) values ($1,$2)', [
    ws,
    member,
  ]);
  await su.query(
    "insert into role_bindings(workspace_id,user_id,role_id,scope_type,scope_id) select $1,$2,id,'project',$3 from roles where workspace_id=$1 and key='member'",
    [ws, member, A.projectId],
  );
  await su.query(
    "insert into role_bindings(workspace_id,user_id,permission_key) values ($1,$2,'core:tickets:view')",
    [ws, member],
  );
  const hidden = (
    await su.query(
      "insert into projects(workspace_id,name,slug) values ($1,'机密','secret') returning id",
      [ws],
    )
  ).rows[0].id;
  await su.query(
    "insert into tickets(workspace_id,project_id,seq_no,title,status) values ($1,$2,1,'公开','pending'),($1,$3,2,'机密','pending')",
    [ws, A.projectId, hidden],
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

async function call(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: object,
  user = A.userId,
) {
  const r = await app.inject({
    method,
    url:
      '/v1/workspaces/' +
      A.workspaceId +
      '/' +
      (path.startsWith('operation-logs') || path.startsWith('ai/') ? '' : 'layouts/') +
      path,
    headers: {
      authorization: 'Bearer ' + signAccessToken(settings, user, Date.now(), 'mobile'),
      'idempotency-key': crypto.randomUUID(),
    },
    payload: body,
  });
  return { status: r.statusCode, body: r.body ? r.json() : null };
}
const bind = { query: 'find_tickets', args: {} };
const spec: UiSpec = {
  root: 'p',
  elements: {
    p: { type: 'page', props: {}, children: ['a', 'b'] },
    a: { type: 'card', props: {}, children: ['s'] },
    b: { type: 'card', props: {}, children: ['l'] },
    s: {
      type: 'stats',
      props: {
        items: [
          { bind, label: '全部' },
          { bind, label: '总数' },
        ],
      },
    },
    l: {
      type: 'list',
      props: {
        bind,
        title_fields: ['no', 'title'],
        sub_fields: [],
        limit: 5,
        button: { tool: 'read_ticket', label: '查看', args: { ticket: '$item.id' } },
      },
    },
  },
};
const put = { spec, base_version_no: null };
function expectView(v: LayoutView, n: number) {
  expect(v.spec?.elements.s?.props.items).toMatchObject([{ value: n }, { value: n }]);
  expect(v.spec?.elements.l?.props.items).toHaveLength(n);
  expect(JSON.stringify(v)).not.toContain('find_tickets');
  if (n === 1) expect(JSON.stringify(v)).not.toContain('机密');
}
import { ensureMain, listAiSessions } from '../src/service/ai-colleague-service.ts';
async function click(userId: string, ref: object) {
  const who = { userId, workspaceId: A.workspaceId };
  await ensureMain(db, who);
  const session = (await listAiSessions(db, who)).items.find((x) => x.kind === 'main')!;
  const id = crypto.randomUUID();
  const result = await call(
    'POST',
    'ai/commands',
    {
      type: 'send',
      mode: 'auto',
      session_id: session.id,
      text: '点按钮',
      refs: [{ kind: 'card_action', ...ref }],
      client_msg_id: id,
    },
    userId,
  );
  const rows = await su.query('select payload from ai_inbox where client_msg_id=$1', [id]);
  return { ...result, inputs: rows.rows.map((r) => r.payload) };
}
async function draftFor(user: string) {
  return (
    await su.query(
      "insert into ui_layout_drafts(workspace_id,user_id,slot,spec) values ($1,$2,'board',$3) returning id",
      [A.workspaceId, user, spec],
    )
  ).rows[0].id as string;
}
describe('可搭界面', () => {
  it('写、读源和预览都查权限，管理员能存，源里没有数', async () => {
    for (const r of [
      call('PUT', 'board', put, member),
      call('DELETE', 'board', undefined, member),
      call('POST', 'board/revert', { version_no: 1, base_version_no: 1 }, member),
    ]) {
      expect(await r).toMatchObject({ status: 403, body: { code: 'auth.forbidden' } });
    }
    for (const r of [
      call('GET', 'board/source', undefined, member),
      call('POST', 'board/preview', { spec, as_user: A.userId }, member),
    ]) {
      expect(await r).toMatchObject({ status: 403, body: { code: 'layout.forbidden' } });
    }
    expect(await call('PUT', 'board', { ...put, spec: {} })).toMatchObject({
      status: 422,
      body: { code: 'layout.check_failed' },
    });
    expect(await call('PUT', 'board', put)).toEqual({ status: 200, body: { version_no: 1 } });
    expect((await call('GET', 'board/source')).body.layout.spec).toEqual(spec);
    const catalog = (await call('GET', 'catalog?slot=board')).body;
    expect(catalog.queries[0].parameters.properties).toHaveProperty('created_within_days');
    expect(catalog.projects).toContain('layouts project');
  });
  it('同一份界面按本人现查，按他人预览记安全审计并取双方交集', async () => {
    expectView((await call('GET', 'board/view')).body, 2);
    expectView((await call('GET', 'board/view', undefined, member)).body, 1);
    expectView((await call('POST', 'board/preview', { spec, as_user: member })).body, 1);
    const recent = structuredClone(spec);
    recent.elements.l!.props.bind = { query: 'find_tickets', args: { created_within_days: 7 } };
    const count = async () =>
      (
        (await call('POST', 'board/preview', { spec: recent })).body.spec.elements.l.props
          .items as unknown[]
      ).length;
    expect(await count()).toBe(2);
    await su.query(
      "update tickets set created_at = now() - interval '30 days' where workspace_id=$1 and seq_no=2",
      [A.workspaceId],
    );
    try {
      expect(await count()).toBe(1);
    } finally {
      await su.query('update tickets set created_at = now() where workspace_id=$1 and seq_no=2', [
        A.workspaceId,
      ]);
    }
    await su.query(
      "insert into role_bindings(workspace_id,user_id,permission_key) values ($1,$2,'core:layouts:manage')",
      [A.workspaceId, member],
    );
    try {
      expectView(
        (await call('POST', 'board/preview', { spec, as_user: A.userId }, member)).body,
        1,
      );
    } finally {
      await su.query(
        "delete from role_bindings where user_id=$1 and permission_key='core:layouts:manage'",
        [member],
      );
    }
    expect(
      (
        await su.query(
          "select actor_user_id from events where event_category='security_audit' and entity_type='layout.preview_as' and entity_id=$1",
          [A.userId],
        )
      ).rows,
    ).toEqual([{ actor_user_id: member }]);
  });
  it('工单区块先查可见性，统计按分组现查', async () => {
    const side = structuredClone(spec);
    side.elements.l = {
      type: 'table',
      props: {
        columns: [
          { field: 'label', label: '项目' },
          { field: 'created', label: '进的' },
        ],
        limit: 4,
        bind: {
          query: 'ticket_stats',
          args: { group_by: 'project', within_days: 30, project: '$ticket.project' },
        },
      },
    };
    expect((await call('PUT', 'ticket_side', { ...put, spec: side })).status).toBe(200);
    expect((await call('GET', 'ticket_side/view?ticket=M-2', undefined, member)).status).toBe(404);
    const self = await call('GET', 'ticket_side/view?ticket=M-1', undefined, member);
    expect(self.body.spec.elements.l.props.rows).toEqual([['layouts project', '1']]);
  });
  it('并发保存仅一人成功，退回新建版本', async () => {
    const save = () => call('PUT', 'board', { spec, base_version_no: 1 });
    expect((await Promise.all([save(), save()])).map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await call('POST', 'board/revert', { version_no: 1, base_version_no: 2 })).toMatchObject(
      { body: { version_no: 3 } },
    );
    expect((await call('GET', 'board/versions')).body.items).toMatchObject([
      { version_no: 3, origin: 'revert', reverted_from: 1 },
      { version_no: 2 },
      { version_no: 1 },
    ]);
  });
  it('按点击者重新核对条目和当前版本', async () => {
    const layout = { slot: 'board', version_no: 3, element: 'l', item_ref: 'ticket:M-2' };
    expect(await click(member, { layout })).toMatchObject({ status: 409, inputs: [] });
    expect(await click(A.userId, { layout: { ...layout, version_no: 2 } })).toMatchObject({
      status: 409,
      inputs: [],
    });
    expect(await click(A.userId, { layout })).toMatchObject({
      status: 200,
      inputs: [{ refs: [{ tool: 'read_ticket', args: { ticket: 'M-2' } }] }],
    });
  });
  it('别人的草稿在点击者的权限下不存在', async () => {
    expect(await click(A.userId, { draft_id: await draftFor(member) })).toMatchObject({
      status: 404,
      body: { code: 'layout.draft_not_found' },
      inputs: [],
    });
  });
  it('本人没权限点击保存不会登记新的 AI 输入', async () => {
    expect(await click(member, { draft_id: await draftFor(member) })).toMatchObject({
      status: 403,
      body: { code: 'layout.forbidden' },
      inputs: [],
    });
  });
  it('拒绝多种来源，忽略伪造的工具和参数', async () => {
    const draft_id = await draftFor(A.userId);
    expect(await click(A.userId, { draft_id, result_id: crypto.randomUUID() })).toMatchObject({
      status: 422,
      inputs: [],
    });
    expect(
      await click(A.userId, { draft_id, tool: 'tell_bot', args: { ticket: 'M-1' } }),
    ).toMatchObject({
      status: 200,
      inputs: [{ refs: [{ tool: 'save_layout', args: { draft_id } }] }],
    });
  });
  it('一个查询失败、新零件都不影响别的卡', async () => {
    const broken = structuredClone(spec);
    broken.elements.l!.props.bind = { query: 'list_releases', args: { ticket: 'M-999' } };
    broken.elements.l!.props.title_fields = ['title'];
    expect((await call('PUT', 'ai_side', { ...put, spec: broken })).status).toBe(200);
    const v = (await call('GET', 'ai_side/view')).body;
    expect(v.spec.elements.a.props.state).toBe('ok');
    expect(v.spec.elements.b.props.state).toBe('failed');
    const future = structuredClone(spec);
    future.elements.l = { type: 'future', props: {} };
    await su.query(
      "insert into ui_layout_versions (workspace_id,layout_id,version_no,spec,spec_format,origin,created_by) select workspace_id,id,2,$1,2,'editor',$2 from ui_layouts where slot='ai_side'",
      [future, A.userId],
    );
    await su.query("update ui_layouts set current_version_no=2 where slot='ai_side'");
    const changed = (await call('GET', 'ai_side/view')).body;
    expect(changed.spec.elements.l.type).toBe('future');
    expect(changed.spec.elements.a.props.state).toBe('ok');
  });
  it('删后从操作记录恢复，同位置已新搭时拒绝恢复', async () => {
    const del = async () => {
      expect((await call('DELETE', 'board')).status).toBe(204);
      expect((await call('GET', 'board/view')).body.layout).toBeNull();
      const entry = (await call('GET', 'operation-logs?segment=deleted&entity_type=ui_layouts'))
        .body.items[0];
      return 'operation-logs/' + entry.id;
    };
    const restore = async (path: string) => {
      const { state_digest } = (await call('GET', path + '/restore-preview')).body;
      return call('POST', path + '/restore', { state_digest });
    };
    expect(await restore(await del())).toMatchObject({ status: 200 });
    expectView((await call('GET', 'board/view')).body, 2);
    const path = await del();
    await call('PUT', 'board', put);
    expect(await restore(path)).toMatchObject({
      status: 409,
      body: { code: 'oplog.key_conflict' },
    });
  });

  it('只授搭界面也能找回自己删的区块，不能读其他操作记录', async () => {
    const url = 'operation-logs?segment=deleted&entity_type=ui_layouts';
    await su.query(
      "insert into role_bindings(workspace_id,user_id,permission_key) values ($1,$2,'core:layouts:manage')",
      [A.workspaceId, member],
    );
    expect((await call('DELETE', 'board', undefined, member)).status).toBe(204);
    expect((await call('GET', 'operation-logs', undefined, member)).status).toBe(403);
    const list = await call('GET', url, undefined, member);
    expect(list.status).toBe(200);
    const path = 'operation-logs/' + list.body.items[0].id;
    const { state_digest } = (await call('GET', path + '/restore-preview', undefined, member)).body;
    expect((await call('POST', path + '/restore', { state_digest }, member)).status).toBe(200);
    expect((await call('GET', 'board/view', undefined, member)).body.layout.version_no).toBe(1);
  });
});

it('慢查询耗尽整页时限后，后续绑定不再查询，静态卡仍能显示', async () => {
  const source = structuredClone(spec);
  source.elements.l!.props.bind = { query: 'find_tickets', args: { limit: 1 } };
  source.elements.p!.children!.push('text');
  source.elements.text = { type: 'card', props: {}, children: [] };
  const ctx = {
    db,
    userId: A.userId,
    ws: A.workspaceId,
    vault: localVault(db, testSources(), undefined),
    plugins: undefined,
    evidenceDir: '.',
    viewTimeoutMs: 180,
    timeoutMs: 3000,
  };
  const locker = await su.connect();
  try {
    await locker.query('begin');
    await locker.query('lock table tickets in access exclusive mode');
    await inRead(ctx, async (tx) => {
      const start = performance.now();
      const view = await resolveLayout(tx, ctx, source);
      const elapsed = performance.now() - start;
      expect(elapsed).toBeGreaterThanOrEqual(150);
      expect(elapsed).toBeLessThan(1200);
      expect(view.elements.a!.props.state).toBe('failed');
      expect(view.elements.b!.props.state).toBe('failed');
      expect(view.elements.text!.props.state).toBe('ok');
    });
  } finally {
    await locker.query('rollback');
    locker.release();
  }
});
