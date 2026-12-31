// Plugins working together (docs/10 §7.4, §7.5): 「客户反馈」 asks for a visit and shows its date,
// 「客户回访」 arranges it; neither knows the other. The person's own keys count, a request is done once,
// what must be asked about is asked, data changes are told, a chain does not go round, and turning the
// other off, upgrading it or removing it says so instead of breaking anything.
import type {
  HostEvent,
  ModuleRow,
  NeedAnswer,
  NotificationList,
  PluginLinks,
  TicketDetail,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { TestPlugin } from '../../../fixtures/plugin-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  projects,
  roleBindings,
  roles,
  tickets,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { events } from '../src/db/events.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, serveTestPlugins, testAccounts, testSources, type Space } from './fixtures.ts';

type Obj = Record<string, unknown>;
interface Host {
  url: string;
  token: string;
}
const A = 'feedback';
const B = 'visit';
const text = (t: string) => [{ type: 'text', text: t }];
const about = { does: '测试用的插件。', not_for: '不做别的。' };
const said = {
  description: '做完回一句话。',
  use_when: '测试里要用到它。',
  not_for: '别的都不管。',
  examples: [{ say: '用一下', args: {} }],
};

async function api(host: Host, method: string, path: string, body?: unknown) {
  const r = await fetch(`${host.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${host.token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: (await r.json()) as Obj };
}

/** what 「客户反馈」 was told, and what asking from inside an event answered */
const heard: HostEvent[] = [];
let fromEvent: Obj | null = null;
let askInEvent = false;
/** writes its own data back when told, as two plugins that react to each other would */
let echo = false;
let visits = 0;
/** 「客户回访」 takes the call and never answers */
let silent = false;

const feedback = (): TestPlugin =>
  ({
    manifest: {
      id: A,
      name: '客户反馈',
      version: '1.0.0',
      about,
      permissions: [{ action: 'use', name: '用客户反馈' }],
      item_data: [{ key: 'mood', title: '客户心情', type: 'text', means: '客户现在怎么样' }],
      needs: [
        {
          key: 'arrange_visit',
          what: '给客户安排一次回访',
          gives: { who: '客户姓名', day: '哪天回访' },
        },
        { key: 'visit_date', kind: 'data', what: '约好的日期', type: 'date', on_change: true },
      ],
      contributes: {
        capabilities: [
          {
            ...said,
            name: 'ask',
            kind: 'command',
            title: '安排回访',
            required_permission: 'use',
            input_schema: { type: 'object', properties: { id: {}, who: {}, day: {} } },
          },
          { ...said, name: 'look', kind: 'tool', read_only: true, title: '看一眼' },
          { ...said, name: 'peek', kind: 'tool', read_only: true, title: '只看却去请人' },
        ],
      },
    },
    async onCall(c: Obj, host: Host) {
      const args = c.arguments as Obj;
      const ticket = c.ticket as { id: string };
      const { id = 'r', ...given } = args;
      const data =
        c.tool === 'look'
          ? {
              state: (await api(host, 'GET', '/needs/arrange_visit')).body,
              date: (await api(host, 'GET', '/needs/visit_date/data')).body,
            }
          : (
              await api(host, 'POST', '/needs/arrange_visit/run', {
                id,
                ticket_id: ticket.id,
                arguments: given,
              })
            ).body;
      return { content: text('好'), structuredContent: data };
    },
    async onEvent(e: HostEvent, host: Host) {
      heard.push(e);
      if (askInEvent)
        fromEvent = (await api(host, 'POST', '/needs/arrange_visit/run', {
          id: 'in-event',
          arguments: { who: '张工' },
        })) as unknown as Obj;
      if (echo)
        await api(host, 'PUT', `/tickets/${e.ticket_id}/data/mood`, {
          value: `变了 ${heard.length}`,
        });
    },
  }) as unknown as TestPlugin;

const visit = (over: { version?: string; required?: string[]; destructive?: boolean } = {}) =>
  ({
    manifest: {
      id: B,
      name: '客户回访',
      version: over.version ?? '1.0.0',
      about,
      permissions: [{ action: 'arrange', name: '安排回访' }],
      item_data: [
        { key: 'date', title: '回访日期', type: 'date', means: '和客户约好哪天回访' },
        { key: 'times', title: '第几次', type: 'number', means: '第几次回访' },
      ],
      needs: [{ key: 'mood', kind: 'data', what: '客户心情', type: 'text', on_change: true }],
      contributes: {
        capabilities: [
          {
            ...said,
            name: 'create-visit',
            kind: 'command',
            title: '安排回访',
            required_permission: 'arrange',
            ...(over.destructive ? { destructive: true } : {}),
            input_schema: {
              type: 'object',
              properties: {
                who: { type: 'string', title: '客户' },
                day: { type: 'string', title: '日期' },
                phone: { type: 'string', title: '电话' },
                times: { type: 'number', title: '第几次' },
                urgent: { type: 'boolean', title: '急不急' },
              },
              required: over.required ?? ['who'],
            },
          },
        ],
      },
    },
    async onCall(c: Obj, host: Host) {
      visits += 1;
      const { who, day, times } = c.arguments as { who: string; day?: string; times?: number };
      const { id: on } = c.ticket as { id: string };
      if (who === '不回话的人' && silent) return new Promise<never>(() => {});
      if (who === '没这个人') return { content: text('visit.nobody: 没有这位客户'), isError: true };
      const r = await api(host, 'PUT', `/tickets/${on}/data/date`, {
        value: day ?? null,
      });
      if (r.status >= 300) throw new Error(JSON.stringify(r.body));
      await api(host, 'PUT', `/tickets/${on}/data/times`, { value: times ?? null });
      return {
        content: text(`约好了 ${r.status}`),
        structuredContent: { actor: c.actor, given: c.arguments },
      };
    },
    async onEvent(e: HostEvent, host: Host) {
      if (echo)
        await api(host, 'PUT', `/tickets/${e.ticket_id}/data/date`, {
          value: `2027-02-${String(10 + heard.length)}`,
        });
    },
  }) as unknown as TestPlugin;

let t: TestDb;
let db: Db;
let S: Space;
let server: ReturnType<typeof buildApp>;
let sys: SysLoop | null = null;
let stop: (() => Promise<void>) | undefined;
let ticketId = '';
let p2 = '';
const token = { owner: '', member: '', lead: '' };
let leadId = '';
let leadRole = '';
const sources = testSources();
const { settings } = testAccounts();
const errors: unknown[] = [];
const plugins: PluginSettings = {
  hostUrl: '',
  timeoutMs: 4000,
  attempts: 2,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 8000,
  stepAttempts: 2,
};

async function call(who: keyof typeof token, method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${S.workspaceId}${url}`,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { authorization: `Bearer ${token[who]}` },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Obj };
}
async function ok<T = Obj>(method: string, url: string, payload?: unknown): Promise<T> {
  const r = await call('owner', method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const press = async (who: keyof typeof token, tool: string, args: Obj = {}) => {
  const r = await call(who, 'POST', `/modules/${A}/tools/${tool}/call`, {
    ticket_id: ticketId,
    arguments: args,
  });
  if (r.status >= 300) throw new Error(JSON.stringify(r.body));
  return r.body.structuredContent as Obj;
};
const ask = (args: Obj, who: keyof typeof token = 'owner') =>
  press(who, 'ask', args) as unknown as Promise<NeedAnswer>;
async function until<T>(what: string, look: () => Promise<T | undefined | false>): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const v = await look();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`never: ${what}; ${errors.map(String).join('; ')}`);
}
const choose = (need: string, to: Obj | null, project_id: string | null = null, id = A) =>
  ok<PluginLinks>('PUT', `/modules/${id}/links/${need}`, { project_id, to });
const linksNow = () => ok<PluginLinks>('GET', `/modules/${A}/links`);
const dataOnTicket = async () =>
  (await ok<TicketDetail>('GET', `/tickets/${ticketId}`)).plugin_data;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  S = await seedSpace(db, 'pair');
  stop = await serveTestPlugins(db, sources, [feedback(), visit()]);
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  await server.listen({ host: '127.0.0.1', port: 0 });
  plugins.hostUrl = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}/v1/host`;
  token.owner = signAccessToken(settings, S.userId);
  // a plugin's keys exist once it is installed
  for (const id of [A, B]) await ok('POST', `/modules/${id}/install`);
  await withWorkspaceTx(db, { userId: S.userId, workspaceId: S.workspaceId }, async (tx, ctx) => {
    // may press the button of the one asking, and holds nothing of the one doing it
    const asks = await insertRow(tx, ctx, roles, {
      key: 'asks',
      name: '客服',
      permissions: ['core:tickets:view', `ext:${A}:use`],
    });
    const all = await insertRow(tx, ctx, roles, {
      key: 'visits',
      name: '客服主管',
      permissions: [`ext:${A}:use`, `ext:${B}:arrange`],
    });
    await insertRow(tx, ctx, roleBindings, {
      userId: S.userId,
      roleId: all.id,
      scopeType: 'project',
      scopeId: S.projectId,
    });
    const [u] = await db.orm
      .insert(users)
      .values({ email: 'm@pair.test', displayName: 'member' })
      .returning();
    await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
    for (const scope of [
      { scopeType: 'workspace' as const },
      { scopeType: 'project' as const, scopeId: S.projectId },
    ])
      await insertRow(tx, ctx, roleBindings, { userId: u!.id, roleId: asks.id, ...scope });
    token.member = signAccessToken(settings, u!.id);
    // manages one project, and no plugins
    const leads = await insertRow(tx, ctx, roles, {
      key: 'leads',
      name: '项目负责人',
      permissions: ['core:projects:manage'],
    });
    const [lead] = await db.orm
      .insert(users)
      .values({ email: 'lead@pair.test', displayName: 'lead' })
      .returning();
    await insertRow(tx, ctx, workspaceMembers, { userId: lead!.id });
    leadId = lead!.id;
    leadRole = leads.id;
    token.lead = signAccessToken(settings, lead!.id);
    p2 = (await insertRow(tx, ctx, projects, { name: 'P2', slug: 'p2' })).id;
    await insertRow(tx, ctx, roleBindings, {
      userId: leadId,
      roleId: leadRole,
      scopeType: 'project',
      scopeId: p2,
    });
    ticketId = (await insertRow(tx, ctx, tickets, { projectId: S.projectId, title: 'x', seqNo: 7 }))
      .id;
  });
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
    plugins,
    onError: (e) => errors.push(e),
  });
});
afterAll(async () => {
  await sys?.stop();
  await server?.close();
  await stop?.();
  await db?.close();
  await t?.drop();
});

it('没选谁来做就不能做，说原因；选的时候少了必填的不让选；普通成员不能选', async () => {
  expect((await press('owner', 'look')).state).toMatchObject({
    can: false,
    reason: expect.any(String),
  });
  expect(await ask({ who: '张工' })).toMatchObject({ state: 'failed' });
  expect(visits).toBe(0);
  const to = { module_id: B, target: 'create-visit' };
  const missing = await call('owner', 'PUT', `/modules/${A}/links/arrange_visit`, {
    project_id: null,
    to: { ...to, args: { day: { from: 'day' } } },
  });
  expect(missing).toMatchObject({ status: 400, body: { code: 'need.not_fitting' } });
  expect(
    (await call('member', 'PUT', `/modules/${A}/links/arrange_visit`, { project_id: null, to }))
      .status,
  ).toBe(403);
  // left out, what goes by the same name on both sides is handed over
  const links = await choose('arrange_visit', to);
  expect(links.needs[0]!.links).toMatchObject([
    { module_name: '客户回访', state: 'ok', args: { who: { from: 'who' }, day: { from: 'day' } } },
  ]);
  await choose('visit_date', { module_id: B, target: 'date' });
});

it('数字、是 / 否、清空都按原来的样子收，不变成文字', async () => {
  const args = { who: { from: 'who' }, times: { value: 2.5 }, urgent: { value: true } };
  const to = { module_id: B, target: 'create-visit' };
  const links = await choose('arrange_visit', { ...to, args });
  expect(links.needs[0]!.links[0]!.args).toEqual(args);
  expect(await ask({ id: 'numbers', who: '张工' })).toMatchObject({
    state: 'done',
    result: { data: { given: { who: '张工', times: 2.5, urgent: true } } },
  });
  expect((await dataOnTicket()).map((d) => [d.key, d.value])).toEqual([['times', 2.5]]);
  await choose('arrange_visit', { ...to, args: { who: { from: 'who' }, day: { from: 'day' } } });
  // null takes it off again
  expect(await ask({ id: 'cleared', who: '张工' })).toMatchObject({ state: 'done' });
  expect(await dataOnTicket()).toEqual([]);
  visits = 0;
});

it('点一下就做好：放到单上、告诉对方变了、操作记录写清一整条；同一个编号只做一次', async () => {
  expect(await ask({ id: 'one', who: '张工', day: '2027-01-06' })).toMatchObject({
    state: 'done',
    result: { data: { actor: { user_id: S.userId } } },
  });
  expect(visits).toBe(1);
  expect(await dataOnTicket()).toMatchObject([
    { module_name: '客户回访', title: '回访日期', value: '2027-01-06', live: true },
  ]);
  const e = await until('told', async () => heard[0]);
  expect(e).toMatchObject({ topic: 'need.changed', need: 'visit_date', ticket_id: ticketId });
  // it says that it changed, not what it is now
  expect(JSON.stringify(e)).not.toContain('2027-01-06');
  expect((await press('owner', 'look')).date).toMatchObject({ value: '2027-01-06', live: true });
  const [log] = await withWorkspaceTx(db, { userId: S.userId, workspaceId: S.workspaceId }, (tx) =>
    tx.select().from(events).where(eq(events.entityType, 'plugin_calls')),
  );
  expect(log).toMatchObject({ actorUserId: S.userId });
  expect(JSON.stringify(log)).toMatch(/客户回访 · 安排回访.*客户反馈/);

  expect(await ask({ id: 'one', who: '张工', day: '2027-01-09' })).toMatchObject({ state: 'done' });
  expect(visits).toBe(1);
  // the same value again: nobody is told
  await ask({ id: 'two', who: '张工', day: '2027-01-06' });
  await new Promise((r) => setTimeout(r, 600));
  expect(heard).toHaveLength(1);
});

it('没权限、内容不对、对方说没做成，都有一句原因；只读的功能不能请别人改东西', async () => {
  const before = visits;
  expect((await press('member', 'look')).state).toMatchObject({ can: false });
  expect(await ask({ id: 'm', who: '张工' }, 'member')).toMatchObject({ state: 'failed' });
  expect(await ask({ id: 'n', day: '2027-01-07' })).toMatchObject({
    state: 'failed',
    reason: expect.stringContaining('客户'),
  });
  expect(await press('owner', 'peek', { who: '张工' })).toMatchObject({ state: 'failed' });
  expect(visits).toBe(before);
  // surely not done: the same number may be tried again
  const no = { state: 'failed', reason: '没有这位客户' };
  expect(await ask({ id: 'again', who: '没这个人' })).toMatchObject(no);
  expect(await ask({ id: 'again', who: '张工', day: '2027-01-06' })).toMatchObject({
    state: 'done',
  });
});

it('收到通知时不能再请别的插件做事；两个插件互相改也会停', async () => {
  askInEvent = true;
  const [before, told] = [visits, heard.length];
  await ask({ id: 'e', who: '张工', day: '2027-01-10' });
  await until('told', async () => heard.length > told && fromEvent !== null);
  askInEvent = false;
  expect(fromEvent).toMatchObject({ body: { state: 'failed' } });
  expect(visits).toBe(before + 1);

  await choose('mood', { module_id: A, target: 'mood' }, null, B);
  echo = true;
  const n = heard.length;
  await ask({ id: 'loop', who: '张工', day: '2027-01-11' });
  const stopped = await until('stopped', async () =>
    (await ok<NotificationList>('GET', '/notifications')).items.find((x) =>
      JSON.stringify(x).includes('core:stopped'),
    ),
  );
  expect(stopped).toBeTruthy();
  await new Promise((r) => setTimeout(r, 800));
  echo = false;
  expect(heard.length - n).toBeLessThanOrEqual(2);
  await choose('mood', null, null, B);
});

it('不同项目可以选不同的；停用对方只是不能用，数据留着写不再更新', async () => {
  // this project's own choice counts before the workspace's
  await choose('arrange_visit', { module_id: B, target: 'create-visit' }, p2);
  expect((await linksNow()).needs[0]!.links).toHaveLength(2);
  await choose('arrange_visit', null, p2);

  const turn = async (enabled: boolean) =>
    ok('PUT', `/modules/${B}/state`, { state: enabled ? 'enabled' : 'disabled' });
  await turn(false);
  expect(await press('owner', 'look')).toMatchObject({
    state: { can: false, reason: expect.any(String) },
    date: { value: expect.any(String), live: false },
  });
  expect(await dataOnTicket()).toMatchObject([
    { key: 'date', live: false },
    { key: 'mood', live: true },
  ]);
  expect((await linksNow()).needs[0]!.links).toMatchObject([{ state: 'off' }]);
  await turn(true);
  expect((await press('owner', 'look')).state).toMatchObject({ can: true });
});

it('只管一个项目的人：能打开「选谁来做」，只能给自己的项目选，看不到别的项目选了谁', async () => {
  const at = `/modules/${A}/links`;
  const to = { module_id: B, target: 'create-visit' };
  const put = (project_id: string | null, x: typeof to | null) =>
    call('lead', 'PUT', `${at}/arrange_visit`, { project_id, to: x });
  await choose('arrange_visit', to, S.projectId);

  const seen = await call('lead', 'GET', at);
  expect(seen).toMatchObject({
    status: 200,
    body: { places: { everywhere: false, projects: [{ id: p2, name: 'P2' }] } },
  });
  expect((seen.body as unknown as PluginLinks).needs[0]!.links.map((l) => l.project_id)).toEqual([
    null,
  ]);
  const options = await call('lead', 'GET', `${at}/arrange_visit/options`);
  expect(options).toMatchObject({ status: 200, body: { items: [{ target: 'create-visit' }] } });

  expect(await put(p2, to)).toMatchObject({ status: 200 });
  expect((await put(null, to)).status).toBe(403);
  expect((await put(S.projectId, null)).status).toBeGreaterThanOrEqual(403);
  expect((await linksNow()).needs[0]!.links).toHaveLength(3);
  // who may choose nowhere reads neither
  for (const path of [at, `${at}/arrange_visit/options`])
    expect((await call('member', 'GET', path)).status).toBe(403);

  expect(await put(p2, null)).toMatchObject({ status: 200 });
  await choose('arrange_visit', null, S.projectId);
});

it('要先问人的出确认卡，点了才做，做完再告诉请的那个', async () => {
  await serveTestPlugins(db, sources, [feedback(), visit({ version: '1.1.0', destructive: true })]);
  await upgrade();
  const [before, told] = [visits, heard.length];
  expect(await ask({ id: 'card', who: '张工', day: '2027-01-12' })).toMatchObject({
    state: 'waiting',
  });
  expect(visits).toBe(before);
  const card = await until('card', async () =>
    (await ok<NotificationList>('GET', '/notifications')).items.find(
      (n) => n.confirm?.state === 'pending',
    ),
  );
  expect(card.title).toContain('客户反馈');
  await ok('POST', `/confirmations/${card.confirm!.id}/decide`, { approve: true });
  const e = await until('settled', async () =>
    heard.slice(told).find((x) => x.topic === 'need.settled'),
  );
  expect(e).toMatchObject({ need: 'arrange_visit', request: { id: 'card', state: 'done' } });
  expect(visits).toBe(before + 1);
});

it('点了确认、对方没回话：请的那个先知道「不确定」；人看过再做一次，做成了再告诉它一次', async () => {
  const [before, told] = [visits, heard.length];
  silent = true;
  await ask({ id: 'lost', who: '不回话的人', day: '2027-01-13' });
  const card = await until('card', async () =>
    (await ok<NotificationList>('GET', '/notifications')).items.find(
      (n) => n.confirm?.state === 'pending',
    ),
  );
  const decide = (body: Obj) =>
    call('owner', 'POST', `/confirmations/${card.confirm!.id}/decide`, body);
  const settled = (state: string) =>
    until(state, async () =>
      heard
        .slice(told)
        .find(
          (x) =>
            x.topic === 'need.settled' &&
            (x as unknown as Obj & { request: Obj }).request.state === state,
        ),
    );
  expect((await decide({ approve: true })).body).toMatchObject({ state: 'unsure' });
  await settled('unsure');
  expect((await decide({ approve: true })).body.code).toBe('confirm.unsure');
  // asked again under the same number: nothing is sent either
  expect(await ask({ id: 'lost', who: '不回话的人', day: '2027-01-13' })).toMatchObject({
    state: 'unsure',
  });
  expect(visits).toBe(before + 1);

  silent = false;
  expect((await decide({ approve: true, looked: 'again' })).body).toMatchObject({
    state: 'approved',
  });
  expect(visits).toBe(before + 2);
  await settled('done');
}, 40_000);

it('升级会断开的先说哪一条，不同意就留在旧版本；卸载以后对应还在，写不能用', async () => {
  await serveTestPlugins(db, sources, [
    feedback(),
    visit({ version: '2.0.0', required: ['who', 'phone'] }),
  ]);
  const links = await ok<PluginLinks>('GET', `/modules/${B}/links`);
  expect(links.breaks).toMatchObject([{ module_name: '客户反馈', names: ['电话'] }]);
  expect(links.used_by).toHaveLength(2);
  const row = (await ok<{ items: ModuleRow[] }>('GET', '/modules')).items.find((m) => m.id === B)!;
  const no = await call('owner', 'POST', `/modules/${B}/upgrade`, { rev: row.rev });
  expect(no).toMatchObject({ status: 409, body: { code: 'module.review_required' } });
  expect((await linksNow()).needs[0]!.links).toMatchObject([{ state: 'ok' }]);
  await upgrade();
  expect((await linksNow()).needs[0]!.links).toMatchObject([{ state: 'broken', names: ['电话'] }]);
  expect(await ask({ id: 'broken', who: '张工' })).toMatchObject({ state: 'failed' });

  const now = (await ok<{ items: ModuleRow[] }>('GET', '/modules')).items.find((m) => m.id === B)!;
  await ok('DELETE', `/modules/${B}?rev=${now.rev}`);
  expect((await linksNow()).needs[0]!.links).toMatchObject([{ state: 'gone' }]);
  expect((await dataOnTicket()).map((d) => d.module_id)).toEqual([A]);
  expect((await press('owner', 'look')).state).toMatchObject({ can: false });
});

async function upgrade() {
  const row = (await ok<{ items: ModuleRow[] }>('GET', '/modules')).items.find((m) => m.id === B)!;
  await ok('POST', `/modules/${B}/upgrade`, { rev: row.rev, approve: true });
}
