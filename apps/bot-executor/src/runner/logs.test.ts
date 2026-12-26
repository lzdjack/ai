// 06 §16.23.1 第 30 条：执行器读日志。用真的临时文件夹；读到的路径都是真的 realpath。
import child_process from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { RunnerLogCheck, RunnerLogSearch } from '@cloudcraft/core-protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logRoots, ownFolders, refusal, saveLogRoots } from './log-roots.ts';
import { logReader } from './logs.ts';

const MB = 1024 * 1024;
let base: string;
let logs: string;
let own: string;
beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-logs-')));
  logs = path.join(base, 'logs');
  own = path.join(base, 'runner');
  fs.mkdirSync(logs);
  fs.mkdirSync(own);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
});

const reader = (o: { maxBytes?: number; waitMs?: number } = {}) =>
  logReader({
    roots: () => logRoots(own),
    never: [own],
    maxBytes: o.maxBytes ?? 512 * MB,
    waitMs: o.waitMs ?? 20_000,
  });
type Answer = { items?: { at: string | null; text: string }[]; truncated?: boolean } & {
  problem?: string;
};
const find = async (
  paths: string | string[],
  query: string,
  more: Partial<RunnerLogSearch> = {},
  o?: Parameters<typeof reader>[0],
) => {
  const a = await reader(o)(
    '/search',
    Buffer.from(
      JSON.stringify({
        paths: [paths].flat(),
        timezone: 'Asia/Shanghai',
        mask_fields: [],
        query,
        from: null,
        to: null,
        limit: 100,
        ...more,
      }),
    ),
  );
  expect(a.status).toBe(200);
  return a.body as Answer;
};
const look = async (paths: string[], timezone: string | null = 'Asia/Shanghai') => {
  const a = await reader()(
    '/check',
    Buffer.from(JSON.stringify({ paths, timezone, mask_fields: [] })),
  );
  expect(a.status).toBe(200);
  return a.body as RunnerLogCheck;
};
const put = (name: string, text: string | Buffer, mtime?: string) => {
  const f = path.join(logs, name);
  fs.writeFileSync(f, text);
  if (mtime) fs.utimesSync(f, new Date(mtime), new Date(mtime));
  return f;
};

describe('① 只读允许过的文件夹', () => {
  it('没允许过时什么都读不到；允许以后不用重启', async () => {
    const f = put('app.log', '2026-10-10 13:55:36 ERROR 补卡失败\n');
    expect(await find(f, '补卡失败')).toEqual({ problem: 'path_not_allowed' });
    expect((await look([f])).paths[0]).toMatchObject({ files: 0, problem: 'path_not_allowed' });
    const answer = reader();
    const ask = Buffer.from(JSON.stringify({ paths: [f], timezone: null, mask_fields: [] }));
    expect(((await answer('/check', ask)).body as RunnerLogCheck).last).toBeNull();
    saveLogRoots(own, [logs]);
    expect(((await answer('/check', ask)).body as RunnerLogCheck).last?.text).toContain('补卡失败');
  });

  it('允许外的、带 .. 的、链接指到外面的、执行器自己的，都读不到', async () => {
    saveLogRoots(own, [logs, base]);
    put('app.log', 'secret here\n');
    fs.writeFileSync(path.join(own, 'bot_exec.key'), 'secret here\n');
    // 就算上一级文件夹被允许了，执行器自己的目录也不读
    expect(await find(path.join(own, '*'), 'secret')).toEqual({ problem: 'path_not_allowed' });
    saveLogRoots(own, [logs]);
    const outside = path.join(base, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'x.log'), 'secret here\n');
    expect(await find(path.join(outside, 'x.log'), 'secret')).toEqual({
      problem: 'path_not_allowed',
    });
    // 不存在的也说没允许，不告诉有没有
    expect(await find(path.join(base, 'nothing', 'x.log'), 'secret')).toEqual({
      problem: 'path_not_allowed',
    });
    for (const p of [
      `${logs}/../outside/x.log`,
      `${logs}/*/x.log`,
      'logs/app.log',
      `${logs}/`,
      `${logs}/a\0b`,
    ])
      expect(await find(p, 'secret')).toEqual({ problem: 'path_invalid' });
    fs.symlinkSync(path.join(outside, 'x.log'), path.join(logs, 'link.log'));
    fs.symlinkSync(outside, path.join(logs, 'dir'));
    expect(await find(path.join(logs, 'link.log'), 'secret')).toEqual({
      problem: 'path_not_allowed',
    });
    expect(await find(path.join(logs, 'dir', 'x.log'), 'secret')).toEqual({
      problem: 'path_not_allowed',
    });
    // 同名开头的旁边那个文件夹不算在里面
    fs.mkdirSync(`${logs}-old`);
    fs.writeFileSync(`${logs}-old/x.log`, 'secret here\n');
    expect(await find(`${logs}-old/x.log`, 'secret')).toEqual({ problem: 'path_not_allowed' });
    // 带星号的只拿允许的那几个
    expect((await find(path.join(logs, '*.log'), 'secret')).items).toHaveLength(1);
  });

  it('打开之前被换成链接的读不到', async () => {
    saveLogRoots(own, [logs]);
    const f = put('app.log', 'fine\n');
    const outside = path.join(base, 'x.log');
    fs.writeFileSync(outside, 'secret here\n');
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation(async (...a) => {
      fs.rmSync(f, { force: true });
      fs.symlinkSync(outside, f);
      return open(...a);
    });
    expect(await find(f, 'secret')).toEqual({ problem: 'not_readable' });
  });

  it('上一级文件夹在打开之前被换成链接的读不到', async () => {
    saveLogRoots(own, [logs]);
    fs.mkdirSync(path.join(logs, 'day'));
    const f = path.join(logs, 'day', 'x.log');
    fs.writeFileSync(f, 'fine\n');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'x.log'), 'secret here\n');
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation(async (...a) => {
      if (!fs.lstatSync(path.join(logs, 'day')).isSymbolicLink()) {
        fs.rmSync(path.join(logs, 'day'), { recursive: true });
        fs.symlinkSync(outside, path.join(logs, 'day'));
      }
      return open(...a);
    });
    expect(await find(f, 'secret')).toEqual({ problem: 'not_readable' });
  });

  it('整块硬盘、用户主目录、执行器自己的目录不能允许', () => {
    expect(refusal('/', [own])).toBe('root');
    expect(refusal(fs.realpathSync(os.homedir()), [own])).toBe('home');
    expect(refusal(own, [own])).toBe('own');
    expect(refusal(base, [own])).toBe('own');
    expect(refusal(path.join(own, 'x'), [own])).toBe('own');
    // Linux 装成服务时，令牌在 /etc/cloudcraft-runner 的配置文件里
    for (const f of ['/etc', '/etc/cloudcraft-runner'])
      expect(refusal(f, ownFolders(own, own))).toBe('own');
    expect(refusal(logs, ownFolders(own, own))).toBeNull();
  });

  it('没有文件和读不了分开说', async () => {
    saveLogRoots(own, [logs]);
    const f = put('shut.log', 'x\n');
    fs.chmodSync(f, 0);
    const a = await look([path.join(logs, 'none-*.log'), f, path.join(logs, 'gone', 'x.log')]);
    expect(a.paths.map((p) => p.problem)).toEqual(['no_files', 'not_readable', 'no_files']);
    expect(await find(f, 'x')).toEqual({ problem: 'not_readable' });
  });
});

describe('② 搜的字照原样找，不起别的程序', () => {
  it('看着像命令、像正则的都当普通字', async () => {
    const started = (['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync'] as const).map(
      (k) => vi.spyOn(child_process, k),
    );
    saveLogRoots(own, [logs]);
    const odd = ['$(id)', '; rm -rf /', '.*', '-e', '`whoami`', '[a-z]+', '\\d'];
    const f = put(
      'app.log',
      odd.map((w, i) => `2026-10-10 13:55:0${i} got <${w}> ok`).join('\n') + '\nplain line\n',
    );
    for (const w of odd) {
      const r = await find(f, w);
      expect(r.items).toHaveLength(1);
      expect(r.items![0]!.text).toContain(`<${w}>`);
    }
    expect((await find(f, 'GOT')).items).toEqual([]);
    for (const s of started) expect(s).not.toHaveBeenCalled();
  });
});

describe('③ 认时间、整段给', () => {
  beforeEach(() => saveLogRoots(own, [logs]));

  it.each([
    ['ISO 带时区', '2026-10-10T13:55:36.123+08:00 boom', '2026-10-10T05:55:36.123Z'],
    ['ISO 的 Z', '2026-10-10T05:55:36Z boom', '2026-10-10T05:55:36.000Z'],
    ['不带时区的按这份日志的', '2026-10-10 13:55:36,123 ERROR boom', '2026-10-10T05:55:36.123Z'],
    ['方括号', '[2026-10-10 13:55:36] boom', '2026-10-10T05:55:36.000Z'],
    ['级别在前面', 'ERROR 2026-10-10 13:55:36.5 boom', '2026-10-10T05:55:36.500Z'],
    ['斜杠', '2026/10/10 13:55:36 [error] boom', '2026-10-10T05:55:36.000Z'],
    [
      'Nginx 访问日志',
      '10.0.0.1 - - [10/Oct/2026:13:55:36 +0800] "GET /boom HTTP/1.1" 500 12',
      '2026-10-10T05:55:36.000Z',
    ],
    [
      'JSON 文字',
      '{"level":"error","time":"2026-10-10T05:55:36Z","msg":"boom"}',
      '2026-10-10T05:55:36.000Z',
    ],
    ['JSON 毫秒', '{"@timestamp":1791611736123,"msg":"boom"}', '2026-10-10T05:55:36.123Z'],
    ['JSON 秒', '{"ts":1791611736.5,"msg":"boom"}', '2026-10-10T05:55:36.500Z'],
  ])('%s', async (_n, line, at) => {
    const f = put('a.log', `${line}\n`);
    expect((await find(f, 'boom')).items).toEqual([{ at, text: line }]);
    // 时间段按它算
    const t = Date.parse(at);
    const iso = (ms: number) => new Date(ms).toISOString();
    expect((await find(f, 'boom', { from: iso(t - 1), to: iso(t + 1) })).items).toHaveLength(1);
    expect((await find(f, 'boom', { from: iso(t - 9999), to: iso(t - 1) })).items).toEqual([]);
  });

  it('堆栈归它上面那一条：搜到堆栈里的字，整段都给；新的在前', async () => {
    const f = put(
      'app.log',
      [
        '2026-10-10 13:00:00 INFO start',
        '2026-10-10 13:55:36 ERROR 补卡失败 NullPointerException',
        '\tat com.x.CardService.submit(CardService.java:42)',
        'Caused by: java.lang.IllegalStateException',
        '\tat com.x.Dao.find(Dao.java:7)',
        '2026-10-10 13:56:00 ERROR 又一次 at com.x.Dao.find(Dao.java:7)',
        '',
      ].join('\n'),
    );
    const r = await find(f, 'Dao.java:7');
    expect(r.truncated).toBe(false);
    expect(r.items!.map((x) => x.at)).toEqual([
      '2026-10-10T05:56:00.000Z',
      '2026-10-10T05:55:36.000Z',
    ]);
    expect(r.items![1]!.text.split('\n')).toHaveLength(4);
    expect(r.items![1]!.text).toMatch(/^2026-10-10 13:55:36 ERROR/);
  });

  it('一条最多 60 行、4000 字', async () => {
    const f = put(
      'app.log',
      `2026-10-10 13:55:36 ERROR top\n${'\tat a.b.C\n'.repeat(80)}\tat last.One\n2026-10-10 13:56:00 long ${'y'.repeat(9000)}\n`,
    );
    expect((await find(f, 'ERROR top')).items![0]!.text.split('\n')).toHaveLength(60);
    const far = (await find(f, 'last.One')).items![0]!;
    expect(far).toEqual({ at: '2026-10-10T05:55:36.000Z', text: '\tat last.One' });
    const long = (await find(f, 'long')).items![0]!.text;
    expect(long).toHaveLength(4000);
    expect(long.endsWith('…')).toBe(true);
  });

  it('.gz 解开读；认不出时间的按文件的时间粗筛，at 是空的', async () => {
    const old = '2026-10-09T10:00:00Z';
    put('app.log', '2026-10-10 13:55:36 boom now\n', '2026-10-10T06:00:00Z');
    put('app-1.log.gz', zlib.gzipSync('2026-10-09 13:55:36 boom before\n  at x\n'), old);
    const r = await find(path.join(logs, 'app*'), 'boom');
    expect(r.items!.map((x) => x.text)).toEqual([
      '2026-10-10 13:55:36 boom now',
      '2026-10-09 13:55:36 boom before\n  at x',
    ]);
    const f = put('plain.log', 'boom one\nother\nboom two\n', '2026-10-10T06:00:00Z');
    expect((await find(f, 'boom')).items).toEqual([
      { at: null, text: 'boom two' },
      { at: null, text: 'boom one' },
    ]);
    expect((await find(f, 'boom', { from: '2026-10-11T00:00:00Z' })).items).toEqual([]);
    const c = await look([f, path.join(logs, 'app*')]);
    expect(c).toMatchObject({ timed: false, last: { at: null, text: 'boom two' } });
    expect(c.paths[1]).toMatchObject({ files: 2, latest_at: '2026-10-10T06:00:00.000Z' });
  });

  it('先打码；搜的字只命中被盖住的部分时这条不给', async () => {
    const f = put('app.log', '2026-10-10 13:55:36 login password=hunter22 user=13812342210\n');
    expect((await find(f, 'login')).items![0]!.text).toBe(
      '2026-10-10 13:55:36 login password=******** user=138****2210',
    );
    expect(await find(f, 'hunter22')).toEqual({ items: [], truncated: false });
  });
});

describe('④ 上限', () => {
  beforeEach(() => saveLogRoots(own, [logs]));
  const line = (i: number, w = 'boom') =>
    `${new Date(Date.UTC(2026, 9, 10) + i * 1000).toISOString()} ${w} ${i}`;
  const opened = (readMs = 0) => {
    const open = fsp.open.bind(fsp);
    const handles: fsp.FileHandle[] = [];
    vi.spyOn(fsp, 'open').mockImplementation(async (...a) => {
      const h = await open(...a);
      if (readMs) {
        const read = h.read.bind(h) as (...r: unknown[]) => Promise<unknown>;
        h.read = (async (...r: unknown[]) => {
          await new Promise((done) => setTimeout(done, readMs));
          return read(...r);
        }) as unknown as typeof h.read;
      }
      handles.push(h);
      return h;
    });
    return handles;
  };
  const closed = (hs: fsp.FileHandle[]) => {
    expect(hs.length).toBeGreaterThan(0);
    expect(hs.map((h) => h.fd)).toEqual(hs.map(() => -1));
  };

  it('到条数：给最新的那几条，说只给了一部分', async () => {
    const hs = opened();
    put('a.log', Array.from({ length: 50 }, (_, i) => line(i * 2)).join('\n'));
    put('b.log', Array.from({ length: 50 }, (_, i) => line(i * 2 + 1)).join('\n'));
    const r = await find(path.join(logs, '*.log'), 'boom', { limit: 10 });
    expect(r.truncated).toBe(true);
    expect(r.items!.map((x) => Number(x.text.split(' ')[2]))).toEqual([
      99, 98, 97, 96, 95, 94, 93, 92, 91, 90,
    ]);
    closed(hs);
    expect((await find(path.join(logs, '*.log'), 'boom', { limit: 100 })).truncated).toBe(false);
  });

  it('到读的字节数：从最新的读起', async () => {
    const hs = opened();
    const n = 60_000;
    put(
      'a.log',
      Array.from({ length: n }, (_, i) =>
        line(i, i === 0 ? 'first' : i === n - 1 ? 'end' : 'x'.repeat(40)),
      ).join('\n'),
    );
    expect((await find(path.join(logs, 'a.log'), 'end', {}, { maxBytes: MB })).items).toHaveLength(
      1,
    );
    const r = await find(path.join(logs, 'a.log'), 'first', {}, { maxBytes: MB });
    expect(r).toEqual({ items: [], truncated: true });
    expect((await find(path.join(logs, 'a.log'), 'first')).items).toHaveLength(1);
    fs.writeFileSync(
      path.join(logs, 'b.log.gz'),
      zlib.gzipSync(fs.readFileSync(path.join(logs, 'a.log'))),
    );
    expect((await find(path.join(logs, 'b.log.gz'), 'end')).items).toHaveLength(1);
    expect((await find(path.join(logs, 'b.log.gz'), 'end', {}, { maxBytes: MB })).truncated).toBe(
      true,
    );
    closed(hs);
  });

  it('.gz 里当天命中很多条，要的是中间一段', async () => {
    const at = (i: number) => new Date(Date.UTC(2026, 9, 10) + i * 1000).toISOString();
    const text = Array.from({ length: 5000 }, (_, i) => `${at(i)} ERROR boom ${i}`).join('\n');
    const f = put('b.log.gz', zlib.gzipSync(text));
    const r = await find(f, 'boom', { from: at(1000), to: at(1004) });
    expect(r.items!.map((x) => Number(x.text.split(' ')[3]))).toEqual([
      1004, 1003, 1002, 1001, 1000,
    ]);
    expect(r.truncated).toBe(false);
  });

  it('一行里有很长的 base64，不会卡住', async () => {
    const f = put('a.log', `2026-10-10 13:55:36 ERROR boom {"img":"${'aB3d'.repeat(8192)}"}\n`);
    const t = performance.now();
    expect((await find(f, 'boom')).items).toHaveLength(1);
    expect(performance.now() - t).toBeLessThan(500);
  });

  it('文件夹里文件特别多：看有哪些文件时到时间也停，说没查成，不说没找到', async () => {
    for (let i = 0; i < 300; i++) put(`n${i}.log`, `${line(i)}\n`);
    const realpath = fsp.realpath.bind(fsp) as (p: string) => Promise<string>;
    const slow = vi.spyOn(fsp, 'realpath').mockImplementation((async (p: string) => {
      await new Promise((r) => setTimeout(r, 5));
      return realpath(p);
    }) as unknown as typeof fsp.realpath);
    const place = { paths: [path.join(logs, '*.log')], timezone: null, mask_fields: [] };
    const words = { query: 'boom', from: null, to: null, limit: 100 };
    for (const [method, ask] of [
      ['/search', { ...place, ...words }],
      ['/check', place],
    ] as const) {
      const a = await reader({ waitMs: 50 })(method, Buffer.from(JSON.stringify(ask)));
      expect(a.status).toBe(504);
    }
    expect(slow.mock.calls.length).toBeLessThan(100);
  });

  it('到时间：停下、说只查了一部分，打开的文件都关掉', async () => {
    // 读得慢：找到文件用不了这么久，近 30 段每段等 100 毫秒，怎么也读不完
    const hs = opened(100);
    put('a.log', `${line(1)}\n${`${'z'.repeat(99)}\n`.repeat(300_000)}`);
    const r = await find(path.join(logs, 'a.log'), 'boom', {}, { waitMs: 1_000 });
    expect(r).toEqual({ items: [], truncated: true });
    closed(hs);
  });

  it('很大的文件先找到那一段再读', async () => {
    const f = path.join(logs, 'big.log');
    const out = fs.openSync(f, 'w');
    const pad = 'p'.repeat(200);
    for (let i = 0; i < 200_000; i += 5000)
      fs.writeSync(out, Array.from({ length: 5000 }, (_, k) => `${line(i + k)} ${pad}\n`).join(''));
    fs.closeSync(out);
    expect(fs.statSync(f).size).toBeGreaterThan(40 * MB);
    const at = (i: number) => new Date(Date.UTC(2026, 9, 10) + i * 1000).toISOString();
    // 只许读 6 MB：从尾巴读起到不了第 20000 秒
    const r = await find(f, 'boom', { from: at(20_000), to: at(20_004) }, { maxBytes: 6 * MB });
    expect(r.items!.map((x) => Number(x.text.split(' ')[2]))).toEqual([
      20_004, 20_003, 20_002, 20_001, 20_000,
    ]);
    expect(r.truncated).toBe(false);
  });

  it('同时最多两次，多的排队；排不到就说没轮到', async () => {
    put('a.log', `${'z'.repeat(99)}\n`.repeat(300_000));
    const answer = reader({ waitMs: 20 });
    const ask = Buffer.from(
      JSON.stringify({
        paths: [path.join(logs, 'a.log')],
        timezone: null,
        mask_fields: [],
        query: 'none',
        from: null,
        to: null,
        limit: 1,
      }),
    );
    let now = 0;
    let most = 0;
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation(async (...a) => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 60));
      now--;
      return open(...a);
    });
    const all = await Promise.all([1, 2, 3].map(() => answer('/search', ask)));
    expect(most).toBe(2);
    expect(all.map((x) => x.status).sort()).toEqual([200, 200, 504]);
  });

  it('不认识的请求不做', async () => {
    const answer = reader();
    for (const [m, b] of [
      ['/run', '{}'],
      ['/search', '{"paths":["/x"]}'],
      ['/check', 'x'],
    ] as const)
      expect((await answer(m, Buffer.from(b))).status).toBe(400);
  });
});
