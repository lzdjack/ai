// 会话的模型请求真的经过模型代理（docs/06 §16.2 D14）：三种协议各走一遍「要求调工具 → 读到结果 → 回答」，上游
// 是假的；没有可用模型、代理没起来时回合各以什么原因结束。
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AiSessionView } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { postAiInbox } from '../../src/ai/inbox.ts';
import { sessionStreams } from '../../src/ai/models.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { effectPolicy } from '../../src/ai/tools.ts';
import { startAiWorker } from '../../src/ai/worker.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { assistantUsageSince } from '../../src/repo/ai-repo.ts';
import { notifications } from '../../src/realtime/notifications.ts';
import { modelProxy } from '../../src/service/model-proxy.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, type Space } from '../fixtures.ts';
import { testTools } from './model.ts';
import { newAiSession, outsideWorld } from './seed.ts';

const CALL = { id: 'call_1', name: 'lookup', args: '{"step":1}' };
const SAY = '查到了';
type Events = (string | [string, object])[];

/** 各协议的流式回答：先要求调工具，读到工具结果后回答 */
const PROTOCOLS = {
  'openai-completions': {
    path: '/v1/chat/completions',
    events(answer: boolean): Events {
      const chunk = (delta: object, finish: string | null = null) =>
        JSON.stringify({
          id: 'r',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason: finish }],
        });
      const call = { name: CALL.name, arguments: CALL.args };
      return answer
        ? [chunk({ role: 'assistant', content: SAY }), chunk({}, 'stop'), '[DONE]']
        : [
            chunk({ tool_calls: [{ index: 0, id: CALL.id, type: 'function', function: call }] }),
            chunk({}, 'tool_calls'),
            '[DONE]',
          ];
    },
  },
  'openai-responses': {
    path: '/v1/responses',
    events(answer: boolean): Events {
      const usage = { input_tokens: 5, output_tokens: 2, total_tokens: 7 };
      const done = {
        type: 'response.completed',
        response: { id: 'r', status: 'completed', usage },
      };
      const at = { output_index: 0 };
      if (!answer) {
        const item = { type: 'function_call', id: 'fc_1', call_id: CALL.id, name: CALL.name };
        return [
          { type: 'response.output_item.added', ...at, item: { ...item, arguments: '' } },
          {
            type: 'response.function_call_arguments.delta',
            ...at,
            item_id: 'fc_1',
            delta: CALL.args,
          },
          { type: 'response.output_item.done', ...at, item: { ...item, arguments: CALL.args } },
          done,
        ].map((e) => JSON.stringify(e));
      }
      const item = { type: 'message', id: 'm_1', role: 'assistant' };
      const part = { type: 'output_text', text: SAY, annotations: [] };
      return [
        { type: 'response.output_item.added', ...at, item: { ...item, content: [] } },
        {
          type: 'response.content_part.added',
          ...at,
          content_index: 0,
          item_id: 'm_1',
          part: { ...part, text: '' },
        },
        { type: 'response.output_text.delta', ...at, content_index: 0, item_id: 'm_1', delta: SAY },
        {
          type: 'response.output_item.done',
          ...at,
          item: { ...item, status: 'completed', content: [part] },
        },
        done,
      ].map((e) => JSON.stringify(e));
    },
  },
  'anthropic-messages': {
    path: '/v1/messages',
    events(answer: boolean): Events {
      const ev = (type: string, o: object = {}): [string, object] => [type, { type, ...o }];
      const at = { index: 0 };
      return [
        ev('message_start', {
          message: {
            id: 'r',
            type: 'message',
            role: 'assistant',
            content: [],
            model: 'm',
            usage: { input_tokens: 5, output_tokens: 0 },
          },
        }),
        ...(answer
          ? [
              ev('content_block_start', { ...at, content_block: { type: 'text', text: '' } }),
              ev('content_block_delta', { ...at, delta: { type: 'text_delta', text: SAY } }),
            ]
          : [
              ev('content_block_start', {
                ...at,
                content_block: { type: 'tool_use', id: CALL.id, name: CALL.name, input: {} },
              }),
              ev('content_block_delta', {
                ...at,
                delta: { type: 'input_json_delta', partial_json: CALL.args },
              }),
            ]),
        ev('content_block_stop', at),
        ev('message_delta', {
          delta: { stop_reason: answer ? 'end_turn' : 'tool_use' },
          usage: { output_tokens: 2 },
        }),
        ev('message_stop'),
      ];
    },
  },
};
type Api = keyof typeof PROTOCOLS;

/** 代理用不到、但整份配置校验时必须有的几项 */
const REQUIRED = Object.fromEntries(
  [
    'PG_SUPERUSER_PASSWORD',
    'PG_MIGRATOR_PASSWORD',
    'PG_APP_PASSWORD',
    'AUTH_SECRET',
    'OTP_PEPPER',
  ].map((k) => [`CC_${k}`, crypto.randomBytes(32).toString('hex')]),
);

const seen: { url: string; key: string; model: string; body: string }[] = [];
const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d: Buffer) => (body += d.toString()));
  req.on('end', () => {
    const key = req.headers['x-api-key'] ?? req.headers.authorization?.replace('Bearer ', '');
    seen.push({
      url: req.url!.split('?')[0]!,
      key: String(key),
      model: (JSON.parse(body) as { model: string }).model,
      body,
    });
    const protocol = Object.values(PROTOCOLS).find((p) => req.url!.startsWith(p.path))!;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const e of protocol.events(body.includes('lookup 1 done')))
      res.write(
        typeof e === 'string'
          ? `data: ${e}\n\n`
          : `event: ${e[0]}\ndata: ${JSON.stringify(e[1])}\n\n`,
      );
    res.end();
  });
});

let t: TestDb;
let db: Db;
let su: pg.Pool;
let S: Space;
let base: string;
const proxies: ChildProcess[] = [];
const dirs: string[] = [];
beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 20 });
  su = new pg.Pool({ connectionString: t.superUrl, max: 2 });
  await outsideWorld(su);
  S = await seedSpace(db, 'a');
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});
afterAll(async () => {
  for (const p of proxies) p.kill('SIGKILL');
  upstream.close();
  await db.close();
  await su.end();
  await t.drop();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** 和正式部署一样，代理是单独的进程；数据目录是临时的，读不到本机的配置和密钥 */
async function proxyProcess(settings: Record<string, string>): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ai-'));
  dirs.push(dir);
  const main = path.resolve('apps/llm-proxy/src/main.ts');
  const proc = spawn(process.execPath, ['--import', 'tsx', main], {
    env: {
      PATH: process.env.PATH,
      CC_DATA_DIR: dir,
      CC_LLM_PROXY_PORT: String(await freePort()),
      ...REQUIRED,
      ...settings,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  proxies.push(proc);
  await new Promise<void>((ready, fail) => {
    proc.stdout.on('data', (d: Buffer) => {
      if (d.toString().includes('control on')) ready();
    });
    proc.once('exit', (code) => fail(new Error(`the model proxy exited with ${code}`)));
  });
  return path.join(dir, 'run', 'llm-proxy.sock');
}

/** 用这个代理跑一个回合，跑完返回投影 */
async function turn(socket: string): Promise<AiSessionView> {
  const s = await newAiSession(db, S);
  await withWorkspaceTx(db, S, (tx) =>
    postAiInbox(tx, {
      sessionId: s.sessionId,
      clientMsgId: crypto.randomUUID(),
      kind: 'message',
      payload: { text: '帮我查一下' },
    }),
  );
  const settings = { ...AI_WORKER_DEFAULTS, modelRetries: 1, modelRetryMs: 50 };
  const n = notifications(db);
  const worker = await startAiWorker({
    db,
    settings,
    notifications: n,
    tools: testTools(db, 'w'),
    policy: effectPolicy,
    streams: (lease) => sessionStreams(db, lease, modelProxy(socket), settings),
    onError: (e) => console.error(e),
  });
  try {
    for (const end = Date.now() + 15_000; Date.now() < end; await wait(50)) {
      const r = await su.query<{ view: AiSessionView }>(
        `select v.view from ai_session_views v join ai_durable_sessions d on d.id = $2
         where v.session_id = $1 and d.lease_owner is null and d.wake_at is null`,
        [s.sessionId, s.durableSessionId],
      );
      if (r.rows[0]) return r.rows[0].view;
    }
    throw new Error('the turn did not end');
  } finally {
    await worker.stop(0);
    await n.close();
  }
}

it.each(Object.keys(PROTOCOLS) as Api[])(
  '%s：请求经代理发到上游，调工具、读结果、回答',
  async (api) => {
    const socket = await proxyProcess({
      CC_LLM_API: api,
      // anthropic 的地址不带 /v1
      CC_LLM_BASE_URL: api === 'anthropic-messages' ? base : `${base}/v1`,
      CC_LLM_API_KEY: 'real-key',
      CC_LLM_MODEL: 'real-model',
    });
    seen.length = 0;
    expect(await turn(socket)).toMatchObject({ turn: null, last_end: null });
    expect(seen.map(({ url, key, model }) => ({ url, key, model }))).toEqual(
      Array.from({ length: 2 }, () => ({
        url: PROTOCOLS[api].path,
        key: 'real-key',
        model: 'real-model',
      })),
    );
    // 固定的系统提示和工具都带上了
    expect(seen[0]!.body).toContain('AI colleague');
    expect(seen[0]!.body).toContain('"lookup"');
  },
);

it('用量按天按模型从会话记录里合计', async () => {
  const day = await withWorkspaceTx(db, S, (tx) =>
    assistantUsageSince(tx, new Date(Date.now() - 3_600_000).toISOString(), 'Asia/Shanghai'),
  );
  // 上面三种协议答过的：openai-responses 报的用量最好认
  expect(day.reduce((n, x) => n + x.input, 0)).toBeGreaterThanOrEqual(5);
});

it('没有可用模型：不重试，原因写成没有模型；代理没起来：重试后写成模型没答上来', async () => {
  expect((await turn(await proxyProcess({}))).last_end?.reason).toBe('no_model');
  expect((await turn(path.join(os.tmpdir(), 'cc-ai-missing.sock'))).last_end?.reason).toBe(
    'model_error',
  );
});
