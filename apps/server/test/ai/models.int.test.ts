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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { postAiInbox } from '../../src/ai/inbox.ts';
import type { AiReviewer } from '../../src/ai/guard.ts';
import { sessionStreams } from '../../src/ai/models.ts';
import { aiReviewer } from '../../src/ai/reviewer.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { defineAiTool, type AiTool } from '../../src/ai/tools.ts';
import { startAiWorker } from '../../src/ai/worker.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { assistantUsageSince } from '../../src/repo/ai-repo.ts';
import { notifications } from '../../src/realtime/notifications.ts';
import { setAiBackup, setAiGateway } from '../../src/service/ai-settings-service.ts';
import { runModelChecks } from '../../src/service/model-health-service.ts';
import { readAiSession } from '../../src/service/ai-colleague-service.ts';
import { modelProxy } from '../../src/service/model-proxy.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, type Space } from '../fixtures.ts';
import { testTools } from './model.ts';
import { newAiSession, outsideWorld } from './seed.ts';

const CALL = { id: 'call_1', name: 'lookup', args: '{"step":1}' };
afterEach(() => void (CALL.name = 'lookup'));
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
    'PG_CHECKER_PASSWORD',
    'AUTH_SECRET',
    'OTP_PEPPER',
  ].map((k) => [`CC_${k}`, crypto.randomBytes(32).toString('hex')]),
);

/** 哪个模型现在怎么不行：报错、说半句就断；没写的都好好的 */
const broken = new Map<string, 'error' | 'cut'>();
/** 上游收到一次请求之后、回答之前做的事 */
let meanwhile: ((model: string) => Promise<void>) | null = null;
const seen: { url: string; key: string; model: string; body: string }[] = [];
const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d: Buffer) => (body += d.toString()));
  req.on('end', async () => {
    const key = req.headers['x-api-key'] ?? req.headers.authorization?.replace('Bearer ', '');
    seen.push({
      url: req.url!.split('?')[0]!,
      key: String(key),
      model: (JSON.parse(body) as { model: string }).model,
      body,
    });
    const { model } = seen.at(-1)!;
    await meanwhile?.(model);
    if (broken.get(model) === 'error') return void res.writeHead(503).end('{"error":"down"}');
    const protocol = Object.values(PROTOCOLS).find((p) => req.url!.startsWith(p.path))!;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (broken.get(model) === 'cut') {
      const half = PROTOCOLS['openai-completions'].events(true)[0] as string;
      res.write(`data: ${half}\n\n`, () => res.destroy());
      return;
    }
    for (const e of protocol.events(/(lookup|slow) 1 done/.test(body)))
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

/** 用这个代理跑一个回合，跑完返回投影；写了话题就接着说 */
async function turn(
  socket: string,
  s: { sessionId: string; durableSessionId: string } = { sessionId: '', durableSessionId: '' },
  o: { tools?: AiTool[]; reviewer?: AiReviewer } = {},
): Promise<AiSessionView> {
  if (!s.sessionId) Object.assign(s, await newAiSession(db, S));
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
    tools: [...testTools(db, 'w'), ...(o.tools ?? [])],
    reviewer: o.reviewer ?? null,
    streams: (lease, turnOf) => sessionStreams(db, lease, modelProxy(socket), settings, turnOf),
    onError: (e) => console.error(e),
  });
  try {
    for (const end = Date.now() + 15_000; Date.now() < end; await wait(50)) {
      const r = await su.query<{ view: AiSessionView }>(
        `select v.view from ai_session_views v join ai_durable_sessions d on d.id = $2
         where v.session_id = $1 and d.lease_owner is null
           and (d.wake_at is null or v.view->'turn'->>'state' = 'waiting')
           and not exists (select 1 from ai_inbox i where i.session_id = $1 and i.status = 'queued')`,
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

describe('备用模型（docs/10 §13.5）', () => {
  let socket: string;
  const API = 'openai-completions';
  const asked = () => seen.map((x) => x.model);
  const down = async () =>
    (
      await su.query<{ m: string | null }>(
        `select down_models->0->>'model' m from ai_settings where workspace_id = $1`,
        [S.workspaceId],
      )
    ).rows[0]?.m ?? null;
  /** 换主力模型；备用的地址和它一样 */
  const mainIs = async (model: string) => {
    const info = await modelProxy(socket).info();
    await withWorkspaceTx(db, S, (tx, ctx) =>
      setAiGateway(tx, ctx, info, { api: API, base_url: `${base}/v1`, model, api_key: 'own-key' }),
    );
  };
  const backupIs = async (model: string | null) => {
    const info = await modelProxy(socket).info();
    await withWorkspaceTx(db, S, (tx, ctx) => setAiBackup(tx, ctx, info, model ? { model } : null));
  };
  /** 回答是谁说的：备用模型说的写着 true */
  const answeredByBackup = async (durableSessionId: string) =>
    (
      await su.query<{ p: string }>(
        `select m->>'provider' p
         from ai_record_entries e, json_array_elements(e.record->'model') m
         where e.durable_session_id = $1 and m->>'role' = 'assistant'
           and m->>'stopReason' <> 'error' order by e.id`,
        [durableSessionId],
      )
    ).rows.map((r) => r.p === 'cloudcraft-backup');

  beforeAll(async () => {
    socket = await proxyProcess({
      CC_LLM_API: API,
      CC_LLM_BASE_URL: `${base}/v1`,
      CC_LLM_API_KEY: 'real-key',
      CC_LLM_MODEL: 'real-model',
    });
    await mainIs('main');
  });
  beforeEach(async () => {
    await su.query(`update ai_settings set down_models = null where workspace_id = $1`, [
      S.workspaceId,
    ]);
    seen.length = 0;
    broken.clear();
    meanwhile = null;
  });

  it('没有备用：试够次数就停，原因是模型用不了', async () => {
    broken.set('main', 'error');
    const v = await turn(socket);
    expect(v.last_end).toMatchObject({ reason: 'model_error', detail: 'cc.model_down' });
    expect(asked()).toEqual(['main', 'main']);
  });

  it('主力的一直不行：换备用答完；下一句直接用备用；试通了再下一句换回来', async () => {
    await backupIs('spare');
    broken.set('main', 'error');
    const s = { sessionId: '', durableSessionId: '' };
    expect((await turn(socket, s)).last_end).toBeNull();
    // 主力的试够次数才换，换了以后这一句都是它
    expect(asked()).toEqual(['main', 'main', 'spare', 'spare']);
    expect(await answeredByBackup(s.durableSessionId)).toEqual([true, true]);
    expect(await down()).toBe('main');

    seen.length = 0;
    await turn(socket, s);
    expect(new Set(asked())).toEqual(new Set(['spare']));

    // 马上到点：排的时候用本机的钟，领的时候看库的钟，两个会差几十毫秒，所以排早一点
    const o = { proxy: modelProxy(socket), everyMs: -1000 };
    await runModelChecks(db, o, 'w');
    expect(await down()).toBe('main');
    broken.clear();
    await runModelChecks(db, o, 'w');
    expect(await down()).toBeNull();
    seen.length = 0;
    await turn(socket, s);
    expect(new Set(asked())).toEqual(new Set(['main']));
  });

  it('说到一半断了：重新答；还是断就换备用，记录里只有答完的那句', async () => {
    await backupIs('spare');
    broken.set('main', 'cut');
    const s = { sessionId: '', durableSessionId: '' };
    expect((await turn(socket, s)).last_end).toBeNull();
    expect(asked()).toEqual(['main', 'main', 'spare', 'spare']);
    const seenBy = { userId: S.userId, workspaceId: S.workspaceId };
    const { items } = await readAiSession(db, seenBy, s.sessionId, {});
    expect(
      items.flatMap((x) => (x.kind === 'assistant' ? [[x.text, x.aborted, x.backup]] : [])),
    ).toEqual([[SAY, false, true]]);
    // 推给页面时断了的那半句可能早到一步：重新答的写明顶替哪几条。这里重新答的先用功能、没说话，由功能那条写明
    const { rows } = await su.query<{ id: string }>(
      `select e.id from ai_record_entries e, json_array_elements(e.record->'model') m
       where e.durable_session_id = $1 and m->>'stopReason' = 'error' order by e.id desc`,
      [s.durableSessionId],
    );
    expect(rows).toHaveLength(2);
    expect(items.flatMap((x) => (x.replaces ? [[x.kind, x.replaces]] : []))).toEqual([
      ['tool', rows.map((x) => Number(x.id))],
    ]);
  });

  it('两个都不行：停下，按钮照常用', async () => {
    await backupIs('spare');
    broken.set('main', 'error').set('spare', 'error');
    expect((await turn(socket)).last_end).toMatchObject({
      reason: 'model_error',
      detail: 'cc.model_down',
    });
    expect(asked()).toEqual(['main', 'main', 'spare', 'spare']);
  });

  it('备用的没考过：它要改东西先问人，卡上写明；主力的照常；只看的不问', async () => {
    CALL.name = 'slow';
    expect((await turn(socket)).approvals).toEqual([]);
    broken.set('main', 'error');
    const v = await turn(socket);
    expect(v.turn?.state).toBe('waiting');
    expect(v.approvals).toMatchObject([{ tool_name: 'slow', unexamined: true }]);
  });

  it('快的模型没考过：自动审查问主力的；在这一家考过才问它，它没结论再问主力的', async () => {
    const tidy = defineAiTool({
      name: 'tidy',
      version: '1',
      description: 'tidy something outside the workspace',
      parameters: { type: 'object' },
      effect: 'idempotent',
      classify: () => ({ tier: 'beyond' }),
      describe: () => 'tidy',
      run: async () => ({ text: 'tidied' }),
    });
    const examined = async (address: string | null) => {
      await su.query(
        `update ai_settings set fast_model = 'mini', examined_models = $2 where workspace_id = $1`,
        [S.workspaceId, address && JSON.stringify([{ api: API, address, model: 'mini' }])],
      );
      seen.length = 0;
      CALL.name = 'tidy';
      const o = { tools: [tidy], reviewer: aiReviewer(modelProxy(socket)) };
      // 假的上游答的不是审查的结论：没结论的转给人
      expect((await turn(socket, undefined, o)).turn?.state).toBe('waiting');
      return asked();
    };
    expect(await examined(null)).toEqual(['main', 'main']);
    // 同名的在别家考过不算
    expect(await examined('http://elsewhere.test/v1')).toEqual(['main', 'main']);
    expect(await examined(`${base}/v1`)).toEqual(['main', 'mini', 'main']);
    await su.query(
      `update ai_settings set fast_model = null, examined_models = null where workspace_id = $1`,
      [S.workspaceId],
    );
  });

  it('答到一半管理员换了主力模型：这一句用完原来的，下一句才用新的', async () => {
    meanwhile = async () => {
      meanwhile = null;
      await mainIs('newer');
    };
    const s = { sessionId: '', durableSessionId: '' };
    await turn(socket, s);
    expect(asked()).toEqual(['main', 'main']);
    seen.length = 0;
    await turn(socket, s);
    expect(new Set(asked())).toEqual(new Set(['newer']));
  });
});
