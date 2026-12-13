// AC0 测量用原型，不是 AC1 的正式实现（docs/06 §16.8、§16.17）。
// 执行器：跑在电脑（容器）里，主动出站连执行器网关（WebSocket + JSON-RPC），只会读文件、搜索、
// 起进程、写文件。带副作用的命令先按 call_id 记本地账本并落盘（fsync），再执行。
// 只用 Node 24 自带的 WebSocket 客户端，不装依赖，直接挂进沙箱镜像就能跑。
//   AC0_GATEWAY=ws://host:port  AC0_ROOT=/work  node executor.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const GATEWAY = process.env.AC0_GATEWAY;
const ROOT = process.env.AC0_ROOT || '/work';
const LEDGER = process.env.AC0_LEDGER || '/tmp/ac0-ledger.jsonl';
const ledgerFd = fs.openSync(LEDGER, 'a');
const done = new Map(); // call_id → 已有结果（重发去重）

const inRoot = (p) => {
  const abs = path.resolve(ROOT, p);
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) throw new Error('path outside workspace');
  return abs;
};

function ledger(entry) {
  fs.writeSync(ledgerFd, JSON.stringify({ at: Date.now(), ...entry }) + '\n');
  fs.fsyncSync(ledgerFd);
}

function collect(cmd, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd });
    const out = [];
    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => out.push(b));
    child.on('close', (code) => resolve({ code, output: Buffer.concat(out).toString('utf8') }));
  });
}

let ws;
const send = (msg) => ws.send(JSON.stringify(msg));

async function handle(req) {
  const p = req.params ?? {};
  if (p.call_id && done.has(p.call_id)) return done.get(p.call_id);
  switch (req.method) {
    case 'fs.read': {
      const content = await fsp.readFile(inRoot(p.path), 'utf8');
      return { content: content.slice(0, p.limit ?? 256 * 1024) };
    }
    case 'fs.search': {
      const r = await collect(
        'rg',
        ['-n', '--no-heading', '--max-count', '200', p.pattern, inRoot(p.path ?? '.')],
        ROOT,
      );
      return { code: r.code, matches: r.output.slice(0, 64 * 1024) };
    }
    case 'fs.write': {
      ledger({
        call_id: p.call_id,
        turn_id: p.turn_id,
        fencing_token: p.fencing_token,
        method: req.method,
        path: p.path,
      });
      await fsp.writeFile(inRoot(p.path), p.content);
      const res = { ok: true };
      done.set(p.call_id, res);
      return res;
    }
    case 'process.start': {
      // 脱离启动、输出按通知回传，退出时发 process.exited；请求本身立刻回句柄
      ledger({
        call_id: p.call_id,
        turn_id: p.turn_id,
        fencing_token: p.fencing_token,
        method: req.method,
        argv: p.argv,
      });
      const child = spawn(p.argv[0], p.argv.slice(1), {
        cwd: inRoot(p.cwd ?? '.'),
        detached: true,
      });
      let offset = 0;
      const out = (b) => {
        send({
          jsonrpc: '2.0',
          method: 'process.output',
          params: { call_id: p.call_id, offset, data: b.toString('utf8') },
        });
        offset += b.length;
      };
      child.stdout.on('data', out);
      child.stderr.on('data', out);
      child.on('close', (code) =>
        send({ jsonrpc: '2.0', method: 'process.exited', params: { call_id: p.call_id, code } }),
      );
      const res = { handle: p.call_id };
      done.set(p.call_id, res);
      return res;
    }
    default:
      throw new Error(`unknown method ${req.method}`);
  }
}

async function reply(req) {
  try {
    return { jsonrpc: '2.0', id: req.id, result: await handle(req) };
  } catch (e) {
    return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: String(e.message ?? e) } };
  }
}

ws = new WebSocket(GATEWAY);
ws.addEventListener('open', () =>
  send({
    jsonrpc: '2.0',
    method: 'env.hello',
    params: {
      env_id: process.env.AC0_ENV_ID ?? 'ac0',
      protocol: [1, 1],
      running_calls: [],
      ledger_head: 0,
    },
  }),
);
ws.addEventListener('message', async (ev) => {
  const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
  if (Array.isArray(msg))
    send(await Promise.all(msg.map(reply))); // JSON-RPC 批量：并行执行、一帧回
  else if (msg.method === 'env.bye') process.exit(0);
  else send(await reply(msg));
});
ws.addEventListener('close', () => process.exit(0));
ws.addEventListener('error', (e) => {
  console.error('executor ws error', e.message ?? e);
  process.exit(1);
});
