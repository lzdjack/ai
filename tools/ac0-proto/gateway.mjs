// AC0 测量用原型，不是 AC1 的正式实现（docs/06 §16.8、§16.17 第 3 条）。
// 执行器网关 + 测量驱动：等执行器连上来（env.hello），按「回合 worker 发一个工具调用 → 等结果」
// 的方式依次量 read / search / exec / write 和批量调用的往返，结果按 JSON 打到标准输出。
//   AC0_PORT=47311 AC0_N=300 node gateway.mjs
// 设 AC0_PG_URL 时每个调用前后各写一次库（出口认领 + 结果事件，06 §16.5「每一步先落库再执行」），
// 量带持久化的往返；pg 模块从 AC0_PG_MODULE（目录）加载。
import { createRequire } from 'node:module';
import { listen } from './ws-lite.mjs';

const PORT = Number(process.env.AC0_PORT || 47311);
const HOST = process.env.AC0_HOST || '0.0.0.0';
const N = Number(process.env.AC0_N || 300);
const WARMUP = 20;
const READ_PATH = process.env.AC0_READ_PATH || 'demo-web/src/pages/approvals/ListPage.tsx';

let db = null;
if (process.env.AC0_PG_URL) {
  const pg = createRequire(import.meta.url)(process.env.AC0_PG_MODULE);
  db = new pg.Client({ connectionString: process.env.AC0_PG_URL });
  await db.connect();
  await db.query(`
    CREATE TABLE IF NOT EXISTS ac0_turns (turn_id text PRIMARY KEY, fencing_token int NOT NULL);
    CREATE TABLE IF NOT EXISTS ac0_events (seq bigserial PRIMARY KEY, turn_id text, call_id text, kind text, body jsonb, at timestamptz DEFAULT now());
    INSERT INTO ac0_turns VALUES ('t1', 1) ON CONFLICT DO NOTHING;`);
}

// 出口认领：一个事务里核对令牌、写「已派发」；批量调用的几条一起认领
async function claim(callId, method) {
  if (!db) return;
  const ids = [callId].flat();
  await db.query('BEGIN');
  const r = await db.query('SELECT fencing_token FROM ac0_turns WHERE turn_id = $1 FOR UPDATE', [
    't1',
  ]);
  if (r.rows[0].fencing_token !== 1) throw new Error('fenced');
  await db.query(
    "INSERT INTO ac0_events (turn_id, call_id, kind, body) SELECT 't1', unnest($1::text[]), 'tool_dispatched', $2",
    [ids, { method }],
  );
  await db.query('COMMIT');
}
async function record(callId, result) {
  if (!db) return;
  const ids = [callId].flat();
  await db.query(
    "INSERT INTO ac0_events (turn_id, call_id, kind, body) SELECT 't1', unnest($1::text[]), 'tool_result', $2",
    [ids, { size: JSON.stringify(result).length }],
  );
}

let conn;
let nextId = 1;
const pending = new Map(); // rpc id → resolve
const exits = new Map(); // call_id → resolve

function call(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
    conn.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
}
function batch(reqs) {
  const ids = reqs.map(() => nextId++);
  const all = ids.map((id) => new Promise((resolve) => pending.set(id, resolve)));
  conn.send(JSON.stringify(reqs.map((r, i) => ({ jsonrpc: '2.0', id: ids[i], ...r }))));
  return Promise.all(all);
}

let seq = 0;
const base = () => ({ call_id: `c${++seq}`, turn_id: 't1', fencing_token: 1 });

const ops = {
  read: async () => {
    const p = { ...base(), path: READ_PATH };
    await claim(p.call_id, 'fs.read');
    await record(p.call_id, await call('fs.read', p));
  },
  search: async () => {
    const p = { ...base(), pattern: 'sort', path: 'demo-web/src' };
    await claim(p.call_id, 'fs.search');
    await record(p.call_id, await call('fs.search', p));
  },
  exec: async () => {
    const p = { ...base(), argv: ['sh', '-c', 'ls demo-web/src | wc -l'], cwd: '.' };
    await claim(p.call_id, 'process.start');
    const exited = new Promise((resolve) => exits.set(p.call_id, resolve));
    await call('process.start', p);
    await record(p.call_id, await exited);
  },
  write: async () => {
    const p = { ...base(), path: 'scratch.txt', content: `x${seq}\n`.repeat(200) };
    await claim(p.call_id, 'fs.write');
    await record(p.call_id, await call('fs.write', p));
  },
  // 10 个读：一帧发出、执行器并行做、一帧回（06 §16.17「先做批量调用」）
  batch10: async () => {
    const reqs = Array.from({ length: 10 }, () => ({
      method: 'fs.read',
      params: { ...base(), path: READ_PATH },
    }));
    const ids = reqs.map((r) => r.params.call_id);
    await claim(ids, 'fs.read');
    await record(ids, await batch(reqs));
  },
  seq10: async () => {
    for (let i = 0; i < 10; i++) await ops.read();
  },
};

const pct = (xs, q) => xs[Math.min(xs.length - 1, Math.floor(q * xs.length))];

async function measure() {
  const out = { mode: db ? 'gateway+pg' : 'gateway', n: N, results: {} };
  for (const [name, fn] of Object.entries(ops)) {
    const n = name.endsWith('10') ? Math.max(50, N / 5) : N;
    for (let i = 0; i < WARMUP; i++) await fn();
    const xs = [];
    for (let i = 0; i < n; i++) {
      const t = process.hrtime.bigint();
      await fn();
      xs.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
    xs.sort((a, b) => a - b);
    out.results[name] = {
      n,
      p50: +pct(xs, 0.5).toFixed(2),
      p95: +pct(xs, 0.95).toFixed(2),
      max: +xs.at(-1).toFixed(2),
    };
  }
  console.log(JSON.stringify(out));
  conn.send(JSON.stringify({ jsonrpc: '2.0', method: 'env.bye' }));
  if (db) await db.end();
  setTimeout(() => process.exit(0), 200);
}

const server = await listen(PORT, HOST, (c) => {
  c.onmessage = (text) => {
    const msg = JSON.parse(text);
    if (Array.isArray(msg)) return msg.forEach((m) => pending.get(m.id)?.(m));
    if (msg.method === 'env.hello') {
      conn = c;
      measure().catch((e) => {
        console.error(e);
        process.exit(1);
      });
    } else if (msg.method === 'process.exited') exits.get(msg.params.call_id)?.(msg.params);
    else if (msg.method === 'process.output') return;
    else if (msg.id != null) {
      const r = pending.get(msg.id);
      pending.delete(msg.id);
      r?.(msg);
    }
  };
});
console.error(`ac0 gateway listening on ${HOST}:${PORT}`);
process.on('exit', () => server.close());
