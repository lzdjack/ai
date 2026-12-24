// 页面复现在真浏览器里（docs/06 §16.21 第 13～17 条）：断网的沙箱里打开页面、换上本地构建；页面晚 0.4 秒才画出来，
// 录屏的第一帧也不是白的；没有录屏工具只少录屏。容器隔离用代码沙箱镜像，进程隔离用本机装的浏览器。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { runBrowserLogin, runBrowserRepro } from '@cloudcraft/browser-sandbox';
import type { ReplayFile } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultSlots, SlotPool } from '../src/runner/slots.ts';
import { dockerSandbox } from '../src/sandbox/docker.ts';
import { videoEncoder } from '../src/sandbox/encode.ts';
import { processSandbox } from '../src/sandbox/process.ts';
import { agentSandbox, type Sandbox } from '../src/sandbox/sandbox.ts';

const CONTEXT = path.resolve(import.meta.dirname, '../../../infra/sandbox');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const has = (cmd: string, arg = '-version') => {
  try {
    execFileSync(cmd, [arg], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const slots = new SlotPool(defaultSlots(4, 8));
let dir = '';
let env = '';
let site: http.Server;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-rec-'));
  // the environment serves the old build; what the page shows can only come from the local one
  site = http
    .createServer((_q, a) =>
      a
        .setHeader('content-type', 'text/html; charset=utf-8')
        .end('<body><script src="/app/main.js"></script></body>'),
    )
    .listen(0, '127.0.0.1');
  await new Promise((done) => site.once('listening', done));
  env = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  const dist = path.join(dir, 'dist');
  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(dist, 'index.html'), '<script src="/app/main.js"></script>');
  fs.writeFileSync(
    path.join(dist, 'main.js'),
    `setTimeout(() => {
  document.body.innerHTML = '<h1 style="background:#123;color:#fff">审批</h1><button>排序</button>';
  document.querySelector('button').onclick = (e) => { e.target.textContent = '排好了'; };
}, 400);`,
  );
});
afterAll(() => {
  site.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const browserIn = (s: Sandbox) =>
  agentSandbox(s, { image: 'browser', network: 'none', mounts: [], workdir: '/tmp' });

const open = (s: Sandbox, prefix: string, ffmpeg = 'ffmpeg') =>
  runBrowserRepro({
    sandbox: browserIn(s),
    repro: {
      repo: 'demo',
      steps: [{ goto: '/' }, { click: { text: '排序' } }, { expect_text: '排好了' }],
    },
    distDir: path.join(dir, 'dist'),
    envUrl: env,
    assetUrlPatterns: ['/app/'],
    outDir: path.join(dir, prefix),
    prefix,
    record: videoEncoder({ sandbox: s, ffmpeg, slots }),
  });

/** The lightest and the darkest pixel of the video's first frame: a blank one has only one. */
async function firstFrame(s: Sandbox, file: string): Promise<{ min: number; max: number }> {
  const at = path.dirname(file);
  const args = `-loglevel error -y -i "$V"/${path.basename(file)} -frames:v 1 -f rawvideo -pix_fmt gray "$V"/first.gray`;
  const r = await s.run({
    image: 'code',
    network: 'none',
    mounts: [{ host: at, container: '/v', env: 'V' }],
    workdir: '/v',
    script: `ffmpeg ${args}`,
  });
  expect(r.ok, r.output).toBe(true);
  const px = fs.readFileSync(path.join(at, 'first.gray'));
  return {
    min: px.reduce((a, b) => Math.min(a, b), 255),
    max: px.reduce((a, b) => Math.max(a, b), 0),
  };
}

async function recordsThePage(s: Sandbox, prefix: string) {
  const r = await open(s, prefix);
  expect(r.passed, JSON.stringify(r)).toBe(true);
  expect(r.video, r.no_video).toBeTruthy();
  const { min, max } = await firstFrame(s, r.video!.file);
  expect(max - min).toBeGreaterThan(100);
  const replay = JSON.parse(fs.readFileSync(r.replay!.file, 'utf8')) as ReplayFile;
  expect(replay.steps.map((x) => [x.op, x.ok])).toEqual([
    ['goto', true],
    ['click', true],
    ['expect_text', true],
  ]);
  // done before the recording starts
  expect(replay.steps[0]).toMatchObject({ start_ms: 0, end_ms: 0 });
  expect(replay.steps[1]!.box).toBeTruthy();
}

// the first run on a machine builds the image
it.runIf(has('docker', 'info'))(
  '容器隔离：代码沙箱镜像里打开页面、录屏、试登录',
  async () => {
    const s = await dockerSandbox(CONTEXT);
    await recordsThePage(s, 'docker');
    expect(
      await runBrowserLogin({
        sandbox: browserIn(s),
        entryUrl: env,
        credentialType: 'password',
        secret: 'x',
      }),
    ).toMatchObject({ state: 'no_login', opened: true });
  },
  600_000,
);

it.runIf(fs.existsSync(CHROME) && has('ffmpeg'))(
  '进程隔离：本机的浏览器和 ffmpeg；找不到 ffmpeg 只少录屏，浏览器起不来说得出来',
  async () => {
    const make = (browserExecutable: string) =>
      processSandbox({
        root: path.join(dir, 'proc'),
        osSandbox: process.platform === 'darwin',
        denyRead: [],
        shared: [],
        browserExecutable,
      });
    const s = make(CHROME);
    await recordsThePage(s, 'process');
    const bare = await open(s, 'bare', path.join(dir, 'no-ffmpeg'));
    expect(bare).toMatchObject({ passed: true, no_video: 'no_encoder' });
    expect(bare.replay && fs.existsSync(bare.replay.file)).toBe(true);
    expect(bare.screenshots.map((x) => x.name)).toEqual(['final']);
    expect(await open(make(path.join(dir, 'no-chrome')), 'none')).toMatchObject({
      passed: false,
      stopped: 'start',
    });
  },
  120_000,
);
