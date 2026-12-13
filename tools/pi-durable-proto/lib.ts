/* eslint-disable @typescript-eslint/no-explicit-any -- 原型：pi-durable 的记录类型没有逐个写出，正式实现不沿用 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import type pg from 'pg';
import { newSession } from './db.ts';

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const quiet = !process.argv.includes('-v');
const script = new URL('./worker.ts', import.meta.url).pathname;
const started = new Set<ChildProcess>();
/** 有别人留下的工作进程就不开始：它们会抢会话，让「杀光进程」这类测试变成假的 */
export function assertNoStrays() {
  const pids = spawnSync('pgrep', ['-f', script]).stdout.toString().trim();
  if (pids) throw new Error(`还有残留的工作进程，先停掉：${pids.replaceAll('\n', ' ')}`);
}
/** 杀掉本脚本启动过的全部工作进程，包括被冻结的，等它们真的退出 */
export async function killAll() {
  await Promise.all(
    [...started].map(
      (p) =>
        new Promise<void>((r) => {
          p.once('exit', () => r());
          p.kill('SIGKILL');
        }),
    ),
  );
}
let serial = 0;
export const reports: string[] = [];
export function startWorker(env: Record<string, string> = {}): ChildProcess {
  const p = spawn(process.execPath, [script], {
    env: { ...process.env, WORKER: `w${++serial}`, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  started.add(p);
  p.once('exit', () => started.delete(p));
  const on = (b: Buffer) => {
    for (const l of b.toString().split('\n').filter(Boolean)) {
      reports.push(l);
      if (!quiet) console.log('   ', l);
    }
  };
  p.stdout!.on('data', on);
  p.stderr!.on('data', on);
  return p;
}
export async function post(
  root: pg.Pool,
  s: { sessionId: string; workspaceId: string },
  payload: unknown,
) {
  await root.query(
    `with i as (insert into pd.inbox (workspace_id, session_id, payload) values ($1, $2, $3))
     update pd.sessions set wake_at = clock_timestamp() where session_id = $2`,
    [s.workspaceId, s.sessionId, JSON.stringify(payload)],
  );
}
export async function ask(root: pg.Pool, script: unknown) {
  const s = await newSession(root);
  await post(root, s, { type: 'input', text: JSON.stringify(script) });
  return s;
}
export async function until(what: string, fn: () => Promise<unknown>, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as any;
    if (Date.now() > end) throw new Error(`等不到：${what}`);
    await wait(50);
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any -- 与文件开头成对 */
