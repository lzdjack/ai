// What plugins bring to the global assistant (docs/06 §11.3, §12.3; M2d-3). The test plugin in
// fixtures/plugins has a reading tool and writing ones: the reading one runs at once only after it is
// let through, everything else stands on a confirm card; a card runs once, whoever presses twice.
// They are few, so the model is given each as a tool of its own (06 §12.6 item 5; the search past the
// threshold is in assistant-tool-search.int.test.ts).
import type { AssistantActionView, GlobalAiThread, ModuleRow } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  roleBindings,
  roles,
  tickets,
  users,
  workItems,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { ModelProxy } from '../src/service/model-proxy.ts';
import { toolName } from '../src/service/assistant-plugins.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space, servePlugins } from './fixtures.ts';

const ID = 'test-plugin';
const DIR = path.resolve(import.meta.dirname, '../../../fixtures/plugins/test-plugin');
const PERSON_ONLY = path.resolve(
  import.meta.dirname,
  '../../../fixtures/plugins/person-only/index.ts',
);
const STATUS = `${ID}.status`;
const ASK = `${ID}.ask`;

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
const sources = testSources();
const { settings } = testAccounts();
type Who = 'owner' | 'member';
const token = {} as Record<Who, string>;
const userId = {} as Record<Who, string>;
const plugins: PluginSettings = {
  hostUrl: 'http://127.0.0.1:9/v1/host',
  timeoutMs: 2000,
  attempts: 2,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 4000,
  stepAttempts: 2,
};

/** the model says `replies` in turn: an array of calls uses tools, an object answers */
type Reply = [name: string, args: object][] | { answer: string };
interface Sent {
  messages: { role: string; content: string }[];
  tools?: { function: { name: string; description: string } }[];
}
let replies: Reply[] = [];
let sent: Sent[] = [];
const model = http.createServer((req, res) => {
  let text = '';
  req.on('data', (d: Buffer) => (text += d.toString()));
  req.on('end', () => {
    sent.push(JSON.parse(text) as Sent);
    const said = replies[sent.length - 1] ?? { answer: '没有了' };
    const message = Array.isArray(said)
      ? {
          role: 'assistant',
          content: null,
          tool_calls: said.map(([name, args], i) => ({
            id: `call_${sent.length}_${i}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          })),
        }
      : { role: 'assistant', content: JSON.stringify({ sources: [], ...said }) };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message }] }));
  });
});
const proxy: ModelProxy = {
  info: () =>
    Promise.resolve({
      api: 'openai-completions',
      model: 'server-model',
      port: (model.address() as AddressInfo).port,
      key: { public_key: '', fingerprint: '' },
    }),
  try: () => Promise.reject(new Error('not used here')),
  openRound: () => Promise.resolve({ api: 'openai-completions', model: 'server-model' }),
  closeRound: () =>
    Promise.resolve({ requests: 1, failed: 0, ms: 5, input: 100, output: 20, cacheRead: 0 }),
};

let stopPlugins: (() => Promise<void>) | undefined;
const offer = async (file: 'index.ts' | 'next.ts') => {
  await stopPlugins?.();
  stopPlugins = await servePlugins(db, sources, [path.join(DIR, file), PERSON_ONLY]);
};

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'aip-a');
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  await offer('index.ts');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
    modelProxy: proxy,
  });
  await server.listen({ host: '127.0.0.1', port: 0 });
  plugins.hostUrl = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}/v1/host`;
  token.owner = signAccessToken(settings, A.userId);
  userId.owner = A.userId;
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const [member] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    const asker = await insertRow(tx, ctx, roles, {
      key: 'asker',
      name: '发起人',
      permissions: ['core:tickets:view'],
    });
    for (const at of [
      { scopeType: 'workspace' },
      { scopeType: 'project', scopeId: A.projectId },
    ] as const)
      await insertRow(tx, ctx, roleBindings, { userId: A.userId, roleId: asker.id, ...at });
    const [u] = await db.orm
      .insert(users)
      .values({ email: 'member@aip.test', displayName: 'member' })
      .returning();
    await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
    for (const at of [
      { scopeType: 'workspace' },
      { scopeType: 'project', scopeId: A.projectId },
    ] as const)
      await insertRow(tx, ctx, roleBindings, { userId: u!.id, roleId: member!.id, ...at });
    token.member = signAccessToken(settings, u!.id);
    userId.member = u!.id;
    for (const seqNo of [7, 8])
      await insertRow(tx, ctx, tickets, { projectId: A.projectId, title: `第 ${seqNo} 张`, seqNo });
  });
  await ok('owner', 'POST', `/modules/${ID}/install`, {
    host_scopes: ['tickets:read', 'storage.get', 'tickets.requestConfirm'],
  });
  // a plugin's own keys belong to nobody until a role is given them
  const asker = (
    (await ok('owner', 'GET', '/roles')).items as { id: string; key: string; rev: number }[]
  ).find((r) => r.key === 'asker')!;
  await ok('owner', 'PATCH', `/roles/${asker.id}`, {
    rev: asker.rev,
    permissions: ['core:tickets:view', `ext:${ID}:records:write`],
  });
});
afterAll(async () => {
  await stopPlugins?.();
  await server?.close();
  model.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

async function call(who: Who, method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${token[who]}` },
  });
  return {
    status: res.statusCode,
    body: (res.body ? res.json() : {}) as Record<string, unknown>,
  };
}
async function ok(who: Who, method: string, url: string, payload?: unknown) {
  const r = await call(who, method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

type Block = GlobalAiThread['items'][number]['blocks'][number];
const blockOf = <T extends Block['block_type']>(blocks: Block[], type: T) =>
  blocks.find((b) => b.block_type === type) as Extract<Block, { block_type: T }> | undefined;

/** Asks in a new conversation unless told otherwise; gives the answer's blocks and what was sent. */
async function ask(who: Who, says: Reply[], more: object = { new_session: true }) {
  replies = says;
  sent = [];
  await ok(who, 'POST', '/assistant', { text: '问一下', ...more });
  for (let i = 0; i < 200; i++) {
    const th = (await ok(who, 'GET', '/assistant')) as unknown as GlobalAiThread;
    const last = th.items.at(-1)!;
    if (!th.busy) return { blocks: last.blocks, status: last.status, sent };
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('the answer never came');
}
const offered = (s: Sent) => (s.tools ?? []).map((x) => x.function.name);
const toolText = (s: Sent | undefined) =>
  (s?.messages ?? [])
    .filter((m) => m.role === 'tool')
    .map((m) => m.content)
    .join('\n');
/** the plugin tools this person is given now */
const listed = async (who: Who) => {
  const r = await ask(who, [{ answer: '看过了' }]);
  return { tools: offered(r.sent[0]!), text: JSON.stringify(r.sent[0]!.tools ?? []) };
};
const use = (tool: string, more: object = { ticket: 'M-7' }): Reply => [[toolName(tool), more]];
const cardOf = (r: { blocks: Block[] }) => blockOf(r.blocks, 'confirm_card')!.action!;
const resolve = (who: Who, card: AssistantActionView, decision = 'confirm') =>
  call(who, 'POST', `/assistant/actions/${card.id}/resolve`, { decision, token: card.token ?? '' });
const row = async () =>
  ((await ok('owner', 'GET', '/modules')).items as ModuleRow[]).find((m) => m.id === ID)!;
const letThrough = async (who: Who, tools: string[]) =>
  call(who, 'PUT', `/modules/${ID}/assistant-reads`, { tools });
const callsMade = () =>
  withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx) =>
    (await tx.select().from(workItems)).filter((w) => w.kind === 'plugin_call'),
  );

describe('plugin tools of the global assistant', () => {
  it('a reading tool waits on a card until it is let through, then the answer uses it at once', async () => {
    const list = await listed('owner');
    expect(list.tools).toEqual(expect.arrayContaining([toolName(STATUS), toolName(ASK)]));
    // few tools: no search
    expect(list.tools).not.toContain('search_tools');
    expect(list.text).toContain('查看状态');
    // a tool in a craft slot runs from its own page only
    expect(list.tools).not.toContain(toolName(`${ID}.deploy`));

    const held = await ask('owner', [use(STATUS)]);
    expect(held.sent).toHaveLength(1);
    const card = cardOf(held);
    expect(card).toMatchObject({
      action_type: 'plugin_call',
      status: 'pending',
      plugin: { title: '查看状态', read_only: true, about: 'ticket', running: false },
    });
    expect(card.items[0]!.label).toContain('M-7');
    expect(await callsMade()).toHaveLength(0);
    expect((await resolve('owner', card, 'cancel')).body.status).toBe('cancelled');
    expect(await callsMade()).toHaveLength(0);

    // only who manages plugins lets a tool through, and only one that says it reads
    expect((await letThrough('member', ['status'])).status).toBe(403);
    expect((await letThrough('owner', ['ask'])).body.code).toBe('module.not_a_reading_tool');
    expect((await letThrough('owner', ['status'])).body.assistant_reads).toEqual(['status']);

    const direct = await ask('owner', [use(STATUS), { answer: '状态正常' }]);
    expect(blockOf(direct.blocks, 'confirm_card')).toBeUndefined();
    expect(toolText(direct.sent[1])).toContain('状态正常 M-7');
    // the model's own request, not a person's press
    expect(toolText(direct.sent[1])).toContain('"source":"assistant"');
    expect(toolText(direct.sent[1])).toContain('<material');
    expect(blockOf(direct.blocks, 'action_progress')!.steps).toEqual([
      expect.objectContaining({ status: 'done', label: '测试插件 · 查看状态' }),
    ]);
    // no ticket and no project named: the only project there is; a name nobody has is refused
    expect(toolText((await ask('owner', [use(STATUS, {}), { answer: '好' }])).sent[1])).toContain(
      '状态正常',
    );
    expect(
      toolText((await ask('owner', [use(STATUS, { ticket: 'M-99' }), { answer: '没有' }])).sent[1]),
    ).toContain('no such ticket');
  });

  it('a writing tool runs only after the card is confirmed, once, and the answer knows how it ended', async () => {
    const asked = await ask('owner', [use(ASK, { ticket: 'M-7', arguments: { key: 'k1' } })]);
    const card = cardOf(asked);
    expect(card.plugin).toMatchObject({
      read_only: false,
      arguments: [{ name: '确认编号', value: 'k1' }],
    });
    const before = (await callsMade()).length;
    // one card for one thing
    const again = await ask(
      'owner',
      [use(ASK, { ticket: 'M-7', arguments: { key: 'k1' } }), { answer: '已经有一张了' }],
      {},
    );
    expect(cardOf(again).id).toBe(card.id);
    expect(await callsMade()).toHaveLength(before);
    expect((await resolve('member', card)).status).toBe(404);

    const both = await Promise.all([resolve('owner', card), resolve('owner', card)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await callsMade()).toHaveLength(before + 1);
    const done = (await resolve('owner', card)).body as unknown as AssistantActionView;
    expect(done).toMatchObject({ status: 'executed', token: null });
    expect(done.items[0]).toMatchObject({ result: 'done', output: '已请人确认' });
    expect(await callsMade()).toHaveLength(before + 1);
    const { rows: log } = await su.query(
      `select actor_user_id, client_source from events where entity_type = 'assistant_actions'`,
    );
    expect(log).toEqual([{ actor_user_id: userId.owner, client_source: 'global_ai' }]);

    // what the plugin answered goes into the next question, as material
    const next = await ask('owner', [{ answer: '发出去了' }], {});
    expect(JSON.stringify(next.sent[0]!.messages)).toContain('已请人确认');

    // the plugin refuses (no Host API scope approved, so no address to call back): the card says so,
    // and is not pressed again
    await su.query(
      `update workspace_modules set approved_host_scopes = '{}' where module_id = $1`,
      [ID],
    );
    const bad = cardOf(await ask('owner', [use(ASK, { ticket: 'M-8', arguments: { key: 'k2' } })]));
    const failed = (await resolve('owner', bad)).body as unknown as AssistantActionView;
    expect(failed).toMatchObject({ status: 'partial_failed', token: null });
    expect(failed.items[0]!.output).toContain('没有发出确认：没有获准回调');
    const made = (await callsMade()).length;
    expect((await resolve('owner', { ...failed, token: bad.token! })).status).not.toBe(200);
    expect(await callsMade()).toHaveLength(made);
  });

  it('who lacks the key is not told of a tool, and a plugin only a person may press is never listed', async () => {
    const member = await listed('member');
    expect(member.tools).toContain(toolName(STATUS));
    expect(member.tools).not.toContain(toolName(ASK));
    const refused = await ask('member', [use(ASK), { answer: '不能用' }]);
    expect(blockOf(refused.blocks, 'confirm_card')).toBeUndefined();
    expect(toolText(refused.sent[1])).toContain('unknown tool');

    const rb = ((await ok('owner', 'GET', '/modules')).items as ModuleRow[]).find(
      (m) => m.id !== ID && m.host_scopes.some((x) => x.scope === 'releases.rollback'),
    )!;
    await ok('owner', 'POST', `/modules/${rb.id}/install`, {
      host_scopes: rb.host_scopes.map((x) => x.scope),
    });
    expect((await listed('owner')).tools.join(' ')).not.toContain(rb.id);
  });

  it('a card goes stale with the plugin, a disabled plugin offers nothing, an upgrade ends what was let through', async () => {
    const card = cardOf(
      await ask('owner', [use(ASK, { ticket: 'M-7', arguments: { key: 'k3' } })]),
    );
    const made = (await callsMade()).length;
    const { rev } = await row();
    await ok('owner', 'PUT', `/modules/${ID}/state`, { state: 'disabled', rev });
    expect((await resolve('owner', card)).body.code).toBe('assistant_action.changed');
    expect(await callsMade()).toHaveLength(made);
    const gone = await ask('owner', [use(STATUS), { answer: '没有这个插件' }]);
    expect(offered(gone.sent[0]!)).not.toContain(toolName(STATUS));
    expect(JSON.stringify(gone.sent)).not.toContain('状态正常');

    await ok('owner', 'PUT', `/modules/${ID}/state`, {
      state: 'enabled',
      rev: (await row()).rev,
    });
    expect((await row()).assistant_reads).toEqual(['status']);
    expect((await listed('owner')).tools).toContain(toolName(STATUS));

    await offer('next.ts');
    await ok('owner', 'POST', `/modules/${ID}/upgrade`);
    expect((await row()).assistant_reads).toEqual([]);
    expect((await listed('owner')).tools).not.toContain(toolName(STATUS));
    expect(await callsMade()).toHaveLength(made);
  });
});
