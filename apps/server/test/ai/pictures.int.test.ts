// 让 Bot 看到图（docs/06 §17.1 第 17 条）：模型能看图时，view_attachment 把人给的图缩小后发过去，建单的、打回的都能看；
// 录屏只有名字，别的单的图看不到；换成看不了图的模型，前面看过的图换成一句话，再要看也打不开。模型代理是真的进程，
// 上游是假的，照剧本要求调工具；这里看的是上游到底收到了什么。
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AiCommand } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sessionStreams } from '../../src/ai/models.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  createAiTopic,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import { setAiVision } from '../../src/service/ai-settings-service.ts';
import { modelProxy, type ModelProxy } from '../../src/service/model-proxy.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, testSources, type Space } from '../fixtures.ts';

const [W, H] = [3000, 1200];
/** 一张大图：每个像素不同深浅，压不小 */
function bigPng(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(W, 0);
  head.writeUInt32BE(H, 4);
  head[8] = 8;
  const raw = crypto.randomBytes((W + 1) * H);
  for (let y = 0; y < H; y++) raw[y * (W + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(raw, { level: 1 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 上游收到的每次请求；剧本：先逐个调工具，最后说一句 */
const bodies: string[] = [];
let calls: { ticket: string; file: string }[] = [];
let k = 0;
const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d: Buffer) => (body += d.toString()));
  req.on('end', () => {
    bodies.push(body);
    const next = calls.shift();
    const delta = next
      ? {
          tool_calls: [
            {
              index: 0,
              id: `call_${++k}`,
              type: 'function',
              function: { name: 'view_attachment', arguments: JSON.stringify(next) },
            },
          ],
        }
      : { role: 'assistant', content: 'ok' };
    const chunk = (d: object, finish: string | null) =>
      `data: ${JSON.stringify({
        id: 'r',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: d, finish_reason: finish }],
      })}\n\n`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`${chunk(delta, null)}${chunk({}, next ? 'tool_calls' : 'stop')}data: [DONE]\n\n`);
  });
});

let t: TestDb;
let db: Db;
let su: pg.Pool;
let S: Space;
let A: Who;
let proxy: ModelProxy;
let proc: ChildProcess;
let worker: AiWorker;
let notes: Notifications;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-pics-'));
const evidenceDir = path.join(dir, 'evidence');
const errors: unknown[] = [];

/** 存一个人传的文件，返回工单和评审上记的样子 */
async function file(name: string, type: string, data: Buffer) {
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  const ext = { 'image/png': 'png', 'video/quicktime': 'mov' }[type]!;
  fs.mkdirSync(path.join(evidenceDir, S.workspaceId), { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, S.workspaceId, `${sha}.${ext}`), data);
  const r = await su.query<{ id: string }>(
    `insert into evidences (workspace_id, project_id, kind, name, sha256, content_type, size_bytes, uploaded_by)
     values ($1, $2, 'attachment', $3, $4, $5, $6, $7) returning id`,
    [S.workspaceId, S.projectId, name, sha, type, data.length, S.userId],
  );
  return { id: r.rows[0]!.id, name, content_type: type, size_bytes: data.length };
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 20 });
  su = new pg.Pool({ connectionString: t.superUrl, max: 2 });
  S = await seedSpace(db, 'pics');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  const png = bigPng();
  const ticket = async (seq: number, files: object[]) =>
    (
      await su.query<{ id: string }>(
        `insert into tickets (workspace_id, project_id, title, status, seq_no, current_round, attachments)
         values ($1, $2, 'Export cuts the name', 'fixing', $3, 1, $4) returning id`,
        [S.workspaceId, S.projectId, seq, JSON.stringify(files)],
      )
    ).rows[0]!.id;
  const shot = await file('截图.png', 'image/png', png);
  const id = await ticket(7, [
    shot,
    await file('录屏.mov', 'video/quicktime', Buffer.alloc(64, 2)),
  ]);
  await ticket(8, [await file('别的单.png', 'image/png', png)]);
  const round = await su.query<{ id: string }>(
    `insert into rounds (workspace_id, project_id, ticket_id, round_no, status)
     values ($1, $2, $3, 1, 'fixing') returning id`,
    [S.workspaceId, S.projectId, id],
  );
  const back = await file('截图.png', 'image/png', png);
  await su.query(
    `insert into reviews (workspace_id, project_id, round_id, result, comment, attachments, reviewer_id, delivery_digest, review_rev)
     values ($1, $2, $3, 'rejected', 'still cut', $4, $5, 'd', 0)`,
    [
      S.workspaceId,
      S.projectId,
      round.rows[0]!.id,
      JSON.stringify([{ id: back.id, name: back.name }]),
      S.userId,
    ],
  );

  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  const port = await new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const at = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(at));
    });
  });
  const secrets = [
    'PG_SUPERUSER_PASSWORD',
    'PG_MIGRATOR_PASSWORD',
    'PG_APP_PASSWORD',
    'PG_CHECKER_PASSWORD',
    'AUTH_SECRET',
    'OTP_PEPPER',
  ].map((x) => [`CC_${x}`, crypto.randomBytes(32).toString('hex')]);
  proc = spawn(process.execPath, ['--import', 'tsx', path.resolve('apps/llm-proxy/src/main.ts')], {
    env: {
      PATH: process.env.PATH,
      CC_DATA_DIR: dir,
      CC_LLM_PROXY_PORT: String(port),
      ...Object.fromEntries(secrets),
      CC_LLM_API: 'openai-completions',
      CC_LLM_BASE_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`,
      CC_LLM_API_KEY: 'real-key',
      CC_LLM_MODEL: 'real-model',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((ready, fail) => {
    proc.stdout!.on('data', (d: Buffer) => d.toString().includes('control on') && ready());
    proc.once('exit', (code) => fail(new Error(`the model proxy exited with ${code}`)));
  });
  proxy = modelProxy(path.join(dir, 'run', 'llm-proxy.sock'));
  const settings = { ...AI_WORKER_DEFAULTS, modelRetries: 1, modelRetryMs: 50 };
  notes = notifications(db);
  worker = await startAiWorker({
    db,
    settings,
    notifications: notes,
    tools: workTools({
      db,
      vault: localVault(db, testSources(), undefined),
      plugins: undefined,
      evidenceDir,
      proxy,
    }),
    reviewer: null,
    streams: (lease) => sessionStreams(db, lease, proxy, settings),
    onError: (e) => errors.push(e),
  });
}, 30_000);
afterAll(async () => {
  await worker?.stop(1000);
  await notes?.close();
  proc?.kill('SIGKILL');
  upstream.close();
  await db.close();
  await su.end();
  await t.drop();
  fs.rmSync(dir, { recursive: true, force: true });
});

let n = 0;
/** 让模型依次看这几个文件，等它答完；返回最后一次请求里的图和整段文字 */
async function look(sessionId: string, ...files: [ticket: string, file: string][]) {
  calls = files.map(([ticket, f]) => ({ ticket, file: f }));
  const before = bodies.length;
  await aiCommand(
    db,
    A,
    {
      type: 'send',
      session_id: sessionId,
      mode: 'auto',
      text: 'look',
      client_msg_id: `p${++n}`,
    } as AiCommand,
    aiWaker(db),
  );
  for (const end = Date.now() + 15_000; ; await new Promise((r) => setTimeout(r, 30))) {
    const d = await readAiSession(db, A, sessionId, {});
    if (!d.turn && !d.queued.length && bodies.length >= before + files.length + 1) {
      const body = bodies.at(-1)!;
      return {
        items: d.items,
        body,
        images: [...body.matchAll(/data:(image\/\w+);base64,([\w+/=]+)/g)].map((m) => ({
          type: m[1]!,
          data: Buffer.from(m[2]!, 'base64'),
          size: m[2]!.length,
        })),
      };
    }
    if (Date.now() > end) throw new Error(`no answer; errors: ${errors.map(String).join()}`);
  }
}
const vision = (on: boolean) => {
  // 小图测试本身在 apps/llm-proxy 里测
  const passes = { ...proxy, try: async () => ({ ok: true, ms: 1, error: null }) };
  return setAiVision(db, passes, A.userId, A.workspaceId, { model: 'real-model', on });
};

it('能看图时看得到这张单的图；关掉后前面看过的也不再发，再要看也打不开', async () => {
  const { rows } = await su.query<{ id: string }>('select id from tickets where seq_no = 7');
  const topic = (await createAiTopic(db, A, { work_item_id: rows[0]!.id })).id;

  // 关着：说清楚看不了、别猜
  let r = await look(topic, ['M-7', '截图.png']);
  expect(r.images).toEqual([]);
  expect(r.body).toContain('cannot see pictures');
  expect(r.items.findLast((x) => x.kind === 'tool')!.tool).toEqual({
    name: 'view_attachment',
    failed: false,
  });

  await vision(true);
  // 建单的一张、打回时同名的另一张、录屏、别的单的图
  r = await look(
    topic,
    ['M-7', '截图.png'],
    ['M-7', '截图.png (2)'],
    ['M-7', '录屏.mov'],
    ['M-7', '别的单.png'],
  );
  expect(r.images).toHaveLength(2);
  for (const x of r.images) expect(x.size).toBeLessThanOrEqual(1024 * 1024);
  expect(r.body).toContain('This is a screen recording');
  expect(r.body).toContain('It has: 截图.png, 录屏.mov, 截图.png (2)');
  expect(
    r.items.filter((x) => x.kind === 'tool' && x.tool?.about).map((x) => x.tool!.about),
  ).toEqual(['截图.png', '截图.png (2)']);
  expect(errors).toEqual([]);

  // 中途换成看不了图的模型
  await vision(false);
  r = await look(topic, ['M-7', '截图.png']);
  expect(r.images).toEqual([]);
  expect(r.body).toContain('image omitted');
  expect(r.body).toContain('cannot see pictures');
  expect(errors).toEqual([]);
}, 40_000);
