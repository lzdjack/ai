#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { run } from './run.ts';

/** 地址当参数传，不经过 shell */
const BROWSER: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['open'],
  win32: ['rundll32', 'url.dll,FileProtocolHandler'],
};

const exit = await run(process.argv.slice(2), {
  input: process.stdin,
  out: process.stdout,
  err: process.stderr,
  env: process.env,
  browse: (url) => {
    const [command, ...args] = BROWSER[process.platform] ?? ['xdg-open'];
    spawn(command!, [...args, url], { stdio: 'ignore', detached: true })
      .on('error', () => {})
      .unref();
  },
});
// 等写完再走：接给别的程序时，直接退出会丢掉还没写出去的
process.exitCode = exit;
process.stdin.unref?.();
process.stdout.write('', () => process.stderr.write('', () => process.exit(exit)));
