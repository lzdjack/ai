// 常驻的 AI 工作进程池（`main.ts ai`）：按核数起固定几个子进程，坏一个补一个。它自己不连数据库、不碰会话；
// 子进程之间没有分工，会话归谁由数据库里的租约说了算。
import { fork, type ChildProcess } from 'node:child_process';
import os from 'node:os';

const FIRST_RESTART_MS = 500;
const MAX_RESTART_MS = 30_000;
/** 活过这么久就当它正常，再坏从头计时 */
const STEADY_MS = 60_000;

/** 一直跑到收到停止信号，等子进程都排空退出后结束本进程 */
export async function runAiPool(workers: number): Promise<never> {
  const n = workers || os.availableParallelism();
  const children = new Map<number, ChildProcess>();
  let stopping = false;
  const start = (i: number, delay: number) => {
    const child = fork(process.argv[1]!, ['ai-worker']);
    children.set(i, child);
    const since = Date.now();
    child.once('exit', (code, signal) => {
      children.delete(i);
      if (stopping) return;
      const wait = Date.now() - since > STEADY_MS ? FIRST_RESTART_MS : delay;
      console.error(`cc-ai worker ${i} exited (${signal ?? code}), restarting in ${wait} ms`);
      setTimeout(() => stopping || start(i, Math.min(wait * 2, MAX_RESTART_MS)), wait);
    });
  };
  for (let i = 0; i < n; i++) start(i, FIRST_RESTART_MS);
  await new Promise<void>((resolve) => {
    for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, () => resolve());
  });
  stopping = true;
  await Promise.all(
    [...children.values()].map(
      (child) =>
        new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
          child.kill('SIGTERM');
        }),
    ),
  );
  process.exit(0);
}
