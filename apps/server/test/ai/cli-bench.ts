// 一台电脑上的命令行（apps/cli）：自己的目录，自己的终端。终端里等看到某一句再按键；浏览器那一步由本人点同意。
// cli.int.test.ts 和 pnpm ai:try 共用。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { run } from '@cloudcraft/cli';
import type { CliLoginCode } from '@cloudcraft/core-protocol';
import type { ActionBench, DemoSpace } from './action-bench.ts';

/** 看到这一句，就按这几个键，或者去做别的 */
export type Keys = [seen: string | RegExp, press: string | (() => Promise<unknown>)][];
export interface CliOptions {
  /** 有人看着：是终端。不写就是脚本里跑 */
  keys?: Keys;
  /** 浏览器打开同意页以后做什么；不写就是本人点同意 */
  browse?: (url: string) => Promise<unknown> | void;
  env?: NodeJS.ProcessEnv;
}
export const ENTER = '\r';
export const CTRL_C = '\u0003';

/** 同意页地址里带的 */
export const asksIn = (url: string) =>
  Object.fromEntries(new URLSearchParams(new URL(url).hash.slice(1))) as Record<
    'challenge' | 'state' | 'port' | 'device',
    string
  >;
/** 浏览器带着短码回到命令行 */
export const comeBack = (port: string, q: string | Record<string, string>) =>
  fetch(`http://127.0.0.1:${port}/?${new URLSearchParams(q)}`, { redirect: 'manual' });

export function computer(b: ActionBench, s: DemoSpace) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cli-'));
  /** 本人在页面上点了同意，拿到的短码 */
  const agree = async (url: string, userId = s.userId) => {
    const { challenge, device } = asksIn(url);
    const r = await b.call(s, userId, 'POST', '/access-keys/cli-login', {
      body: { challenge, device },
    });
    if (r.status >= 300) throw new Error(`not agreed: ${JSON.stringify(r.body)}`);
    return (r.body as CliLoginCode).code;
  };
  const agreeAndReturn = async (url: string) => {
    const { port, state } = asksIn(url);
    return comeBack(port, { code: await agree(url), state });
  };

  async function cli(argv: string[], o: CliOptions = {}) {
    const [input, out, err] = [new PassThrough(), new PassThrough(), new PassThrough()];
    const seen = { out: '', err: '' };
    const keys = [...(o.keys ?? [])];
    const failed: unknown[] = [];
    let unread = '';
    const heard = (which: 'out' | 'err') => (x: Buffer) => {
      seen[which] += String(x);
      unread += String(x);
      const at = keys[0] && unread.search(keys[0][0]);
      if (at === undefined || at < 0) return;
      const [, press] = keys.shift()!;
      unread = '';
      setTimeout(() => {
        if (typeof press === 'string') input.write(press);
        else press().catch((e: unknown) => failed.push(e));
      }, 30);
    };
    out.on('data', heard('out'));
    err.on('data', heard('err'));
    const isTTY = !!o.keys;
    const exit = await run(argv, {
      input: Object.assign(input, { isTTY }),
      out,
      err: Object.assign(err, { isTTY }),
      env: { CLOUDCRAFT_HOME: home, ...o.env },
      browse: (url) => {
        Promise.resolve((o.browse ?? agreeAndReturn)(url)).catch((e) => failed.push(e));
      },
    });
    if (failed.length) throw failed[0];
    return { exit, ...seen, unpressed: keys.length };
  }

  return {
    home,
    cli,
    agree,
    login: () => cli(['login', '--url', b.url]),
    /** 存着的登录信息 */
    saved: () =>
      JSON.parse(fs.readFileSync(path.join(home, 'login.json'), 'utf8')) as {
        url: string;
        key: string;
      },
    done: () => fs.rmSync(home, { recursive: true, force: true }),
  };
}
