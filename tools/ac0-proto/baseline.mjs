// AC0 测量用：基线「Pi 在沙箱里直接调工具」——同样的 read / search / exec / write 在容器里
// 进程内直接做（不过网关、不记账本），和 gateway.mjs 的数字逐项对比。
//   docker run ... node baseline.mjs   （AC0_ROOT 默认 /work）
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';

const ROOT = process.env.AC0_ROOT || '/work';
const N = Number(process.env.AC0_N || 300);
const READ_PATH = process.env.AC0_READ_PATH || 'demo-web/src/pages/approvals/ListPage.tsx';

const run = (cmd, args) =>
  new Promise((resolve) => {
    const c = spawn(cmd, args, { cwd: ROOT });
    const out = [];
    c.stdout.on('data', (b) => out.push(b));
    c.stderr.on('data', (b) => out.push(b));
    c.on('close', (code) => resolve({ code, out: Buffer.concat(out).toString() }));
  });

let k = 0;
const ops = {
  read: () => fsp.readFile(path.join(ROOT, READ_PATH), 'utf8'),
  search: () => run('rg', ['-n', '--no-heading', '--max-count', '200', 'sort', 'demo-web/src']),
  exec: () => run('sh', ['-c', 'ls demo-web/src | wc -l']),
  write: () => fsp.writeFile(path.join(ROOT, 'scratch.txt'), `x${++k}\n`.repeat(200)),
  batch10: () => Promise.all(Array.from({ length: 10 }, () => ops.read())),
  seq10: async () => {
    for (let i = 0; i < 10; i++) await ops.read();
  },
};

const pct = (xs, q) => xs[Math.min(xs.length - 1, Math.floor(q * xs.length))];
const out = { mode: 'in-sandbox', n: N, results: {} };
for (const [name, fn] of Object.entries(ops)) {
  const n = name.endsWith('10') ? Math.max(50, N / 5) : N;
  for (let i = 0; i < 20; i++) await fn();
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
