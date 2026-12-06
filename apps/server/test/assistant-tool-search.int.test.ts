// AI 工具按需加载 (docs/06 §12.6 item 5, §11.3; 07 M2v-6). With 100 plugins installed the global
// assistant's first request has no plugin tool but the search; what the model finds is loaded, and it
// calls it. Past the threshold the workspace set, all of them are offered at once again.
import { AI_LIMIT_DEFAULTS, type GlobalAiThread } from '@cloudcraft/core-protocol';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPluginService, type TestPlugin } from '../../../fixtures/plugin-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { tickets } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { SEARCH_TOOLS, toolName } from '../src/service/assistant-plugins.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { ModelProxy } from '../src/service/model-proxy.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { loadModules, loadService } from '../src/service/plugins.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

const COUNT = 100;
/** the one plugin the question is about */
const ROOM = 'p-42';
const ROOM_TOOL = toolName(`${ROOM}.temperature`);

/** 100 plugins of one reading tool each; plugin 42 reads machine-room temperatures */
const PLUGINS: TestPlugin[] = Array.from({ length: COUNT }, (_, i) => {
  const id = `p-${i}`;
  const room = id === ROOM;
  const name = room ? 'temperature' : 'records';
  return {
    manifest: {
      id,
      name: `测试插件 ${i}`,
      version: '1.0.0',
      contributes: {
        capabilities: [
          {
            name,
            kind: 'tool',
            read_only: true,
            title: room ? '机房温度' : `第 ${i} 号系统的记录`,
            description: room ? '查机房的温度和告警' : `读第 ${i} 号测试系统里和工单有关的记录`,
          },
        ],
      },
    },
    onCall: (call) => ({
      content: [{ type: 'text', text: room ? `机房 23 度 ${String(call.tool)}` : '没有记录' }],
    }),
  };
});

let t: TestDb;
let db: Db;
let A: Space;
let server: ReturnType<typeof buildApp>;
let stopPlugins: () => Promise<void>;
const sources = testSources();
const { settings } = testAccounts();
let token = '';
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
  tools?: { function: { name: string } }[];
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

async function ok(method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.statusCode >= 300) throw new Error(`${method} ${url}: ${res.statusCode} ${res.body}`);
  return (res.body ? res.json() : {}) as Record<string, unknown>;
}

async function ask(says: Reply[]) {
  replies = says;
  sent = [];
  await ok('POST', '/assistant', { text: '机房现在多少度？', new_session: true });
  for (let i = 0; i < 200; i++) {
    const th = (await ok('GET', '/assistant')) as unknown as GlobalAiThread;
    if (!th.busy) return { blocks: th.items.at(-1)!.blocks, sent };
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('the answer never came');
}
const offered = (s: Sent | undefined) => (s?.tools ?? []).map((x) => x.function.name);
const pluginOffered = (s: Sent | undefined) =>
  offered(s).filter((n) => n === SEARCH_TOOLS || /^p-\d+__/.test(n));
const toolText = (s: Sent | undefined) =>
  (s?.messages ?? [])
    .filter((m) => m.role === 'tool')
    .map((m) => m.content)
    .join('\n');

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  A = await seedSpace(db, 'ats-a');
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const svc = await startPluginService(PLUGINS);
  stopPlugins = svc.close;
  const { service } = await loadService({ url: svc.url, token: svc.token }, 10_000);
  sources.integrations = service;
  sources.modules = await loadModules([], service);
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
  token = signAccessToken(settings, A.userId);
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx, ctx) =>
    insertRow(tx, ctx, tickets, { projectId: A.projectId, title: '机房告警', seqNo: 1 }),
  );
  for (const p of PLUGINS) await ok('POST', `/modules/${p.manifest.id}/install`, {});
  // the room's tool answers at once, as a reading tool let through
  await ok('PUT', `/modules/${ROOM}/assistant-reads`, { tools: ['temperature'] });
}, 120_000);
afterAll(async () => {
  await stopPlugins?.();
  await server?.close();
  model.close();
  await db?.close();
  await t?.drop();
});

describe('AI 工具按需加载', () => {
  it('100 plugins: the first request has only the search, what it finds is loaded and called', async () => {
    const r = await ask([
      [[SEARCH_TOOLS, { text: '机房温度' }]],
      [[ROOM_TOOL, { ticket: 'M-1' }]],
      { answer: '机房 23 度' },
    ]);
    expect(r.sent).toHaveLength(3);
    // no plugin tool at first, only the search; the workbench's own tools stay
    expect(pluginOffered(r.sent[0])).toEqual([SEARCH_TOOLS]);
    expect(offered(r.sent[0])).toContain('find_tickets');
    // the search names the room's tool, and only its plugin is loaded
    expect(toolText(r.sent[1])).toContain(ROOM_TOOL);
    expect(toolText(r.sent[1])).toContain('机房温度');
    expect(pluginOffered(r.sent[1])).toEqual([SEARCH_TOOLS, ROOM_TOOL]);
    // called, it ran: what the plugin answered went to the model
    expect(toolText(r.sent[2])).toContain('机房 23 度 temperature');
    const progress = r.blocks.find((b) => b.block_type === 'action_progress');
    expect(progress && 'steps' in progress ? progress.steps : []).toEqual([
      expect.objectContaining({ status: 'done', label: '看插件能做什么' }),
      expect.objectContaining({ status: 'done', label: '测试插件 42 · 机房温度' }),
    ]);

    // nothing matches: nothing is loaded
    const none = await ask([[[SEARCH_TOOLS, { text: '咖啡机' }]], { answer: '没有' }]);
    expect(toolText(none.sent[1])).toContain('nothing matches');
    expect(pluginOffered(none.sent[1])).toEqual([SEARCH_TOOLS]);
  });

  it('the threshold is the workspace’s: raised past 100, all tools are offered at once', async () => {
    const view = await ok('GET', '/ai-settings');
    expect((view.limits as { tool_search_after: number }).tool_search_after).toBe(40);
    await ok('PATCH', '/ai-settings', {
      rev: view.rev,
      limits: { ...AI_LIMIT_DEFAULTS, tool_search_after: 200 },
    });
    const r = await ask([[[ROOM_TOOL, { ticket: 'M-1' }]], { answer: '机房 23 度' }]);
    const tools = pluginOffered(r.sent[0]);
    expect(tools).toHaveLength(COUNT);
    expect(tools).not.toContain(SEARCH_TOOLS);
    expect(toolText(r.sent[1])).toContain('机房 23 度');
  });
});
