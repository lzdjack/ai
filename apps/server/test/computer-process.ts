// 测试里的一台成员电脑：真的执行器进程，用一次性码登记，连到测试起的执行器网关。
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '../../..');
const MAIN = path.join(REPO, 'apps/bot-executor/src/computer/main.ts');
/** macOS 上命令跑在隔离工作区里；别的系统上测试直接跑 */
export const SANDBOX = process.platform === 'darwin';

/** 一台电脑：它自己的目录、工作目录，和正在跑的执行器进程 */
export interface Computer {
  dir: string;
  root: string;
  proc: ChildProcess;
  exited: Promise<number | null>;
  /** 登记时用的码 */
  code?: string;
  log: () => string;
}

export function startExecutor(
  c: { dir: string; root: string },
  o: { server: string; dataDir: string; code?: string },
): Computer {
  const proc = spawn(process.execPath, ['--import', 'tsx', MAIN], {
    cwd: REPO,
    env: {
      ...process.env,
      CC_COMPUTER_SERVER: o.server,
      CC_DATA_DIR: o.dataDir,
      CC_COMPUTER_DIR: c.dir,
      CC_COMPUTER_ROOT: c.root,
      CC_COMPUTER_ISOLATION: SANDBOX ? 'sandbox' : 'host',
      ...(o.code ? { CC_COMPUTER_CODE: o.code } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout!.on('data', (b: Buffer) => (log += b.toString()));
  proc.stderr!.on('data', (b: Buffer) => (log += b.toString()));
  const exited = new Promise<number | null>((r) =>
    proc.on('exit', (code) => {
      if (code && code !== 2) console.error(log);
      r(code);
    }),
  );
  return { ...c, ...(o.code ? { code: o.code } : {}), proc, exited, log: () => log };
}
