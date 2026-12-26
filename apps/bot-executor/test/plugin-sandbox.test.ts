// Plugin services on an executor are kept apart (docs/06 §16.13, AC4d-3b): a service reaches the hosts
// its deployment notes declare through its own egress and nothing else — not an undeclared host, not
// this machine's loopback or cloud metadata even when declared, not the network directly — and cannot
// read the executor's keys. In Docker (an image) and in the system's sandbox (an npm package; macOS,
// Windows, there a program as well); an executor that isolates nothing starts no npm package.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IsolationTier, RunnerPluginSpec } from '@cloudcraft/core-protocol';
import { pluginHost } from '../src/runner/plugins.ts';
import type { SealedOpener } from '../src/runner/sealed.ts';
import { ensureSandboxImage } from '@cloudcraft/docker-sandbox';

const CONTEXT = path.resolve(import.meta.dirname, '../../../infra/sandbox');
const windows = process.platform === 'win32';
const sandboxed = windows || process.platform === 'darwin';
const hasDocker = (() => {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
})();
/** an address of this machine other than loopback: the declared host the egress lets through */
const lan = Object.values(os.networkInterfaces())
  .flat()
  .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

/** the plugin service: tries what it is asked to and says how it went */
const SERVICE = `#!/usr/bin/env node
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const proxy = new URL(process.env.HTTP_PROXY);
const say = (res, v) => res.end(JSON.stringify(v));
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const to = u.searchParams.get('to');
  if (u.pathname === '/via') {
    // straight at the host: NODE_USE_ENV_PROXY sends it through the proxy
    const r = http.get(to, (rr) => {
      let b = '';
      rr.on('data', (c) => (b += c));
      rr.on('end', () => say(res, { status: rr.statusCode, reason: rr.headers['x-cc-egress'] ?? null, body: b }));
    });
    r.on('error', (e) => say(res, { error: e.code }));
    return;
  }
  if (u.pathname === '/tunnel') {
    const s = net.connect(Number(proxy.port), proxy.hostname, () => s.write('CONNECT ' + to + ' HTTP/1.1\\r\\nhost: ' + to + '\\r\\n\\r\\n'));
    s.once('data', (c) => { s.destroy(); say(res, { status: Number(/^HTTP\\/1\\.1 (\\d+)/.exec(String(c))?.[1] ?? 0) }); });
    s.on('error', (e) => say(res, { error: e.code }));
    return;
  }
  if (u.pathname === '/direct') {
    const [h, p] = to.split(':');
    const s = net.connect(Number(p), h);
    const done = (connected) => { s.destroy(); if (!res.writableEnded) say(res, { connected }); };
    s.setTimeout(3000, () => done(false));
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
    return;
  }
  if (u.pathname === '/read') {
    try { fs.readFileSync(to); say(res, { read: true }); } catch { say(res, { read: false }); }
    return;
  }
  res.end('ok');
}).listen(Number(process.env.PORT), '0.0.0.0');
`;

let dir = '';
let upstream: http.Server;
let up = 0;
let other = 0;
let key = '';

const freePort = () =>
  new Promise<number>((done) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => done(p));
    });
  });

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-plugin-sb-'));
  key = path.join(dir, 'bot_exec.key');
  fs.writeFileSync(key, 'executor key');
  upstream = http.createServer((_q, s) => s.end('upstream')).listen(0, '0.0.0.0');
  await new Promise((r) => upstream.once('listening', r));
  up = (upstream.address() as net.AddressInfo).port;
  other = await freePort();
});

afterAll(() => {
  upstream?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function hostFor(isolation: IsolationTier) {
  const logs: string[] = [];
  const runnerId = crypto.randomUUID();
  const at = path.join(dir, `plugins-${isolation}`);
  const h = pluginHost({
    dir: at,
    // values as a test gives them stand for sealed ones
    sealed: { opened: async (env: unknown) => ({ env }) } as unknown as SealedOpener,
    runnerId,
    isolation,
    contextDir: CONTEXT,
    denyRead: [key],
    shared: [],
    log: (m) => logs.push(m),
  });
  // the service's own folder
  return { h, logs, home: path.join(at, `cc-plugin-${runnerId.slice(0, 8)}-m1`) };
}

async function until(
  h: ReturnType<typeof pluginHost>,
  state: string,
  { ms = 120_000, revision = 'r1' } = {},
) {
  const end = Date.now() + ms;
  for (;;) {
    const s = h.states().find((x) => x.revision === revision);
    if (s?.state === state) return s;
    if (Date.now() > end || (s?.state === 'failed' && state === 'running'))
      throw new Error(`still ${JSON.stringify(s)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

const ask = async (h: ReturnType<typeof pluginHost>, p: string) => {
  const r = await h.call({
    moduleId: 'm1',
    method: 'POST',
    path: p,
    headers: {},
    body: Buffer.alloc(0),
  });
  return JSON.parse(r.body.toString()) as Record<string, unknown>;
};

const spec = (run: string, port: number): RunnerPluginSpec => ({
  module_id: 'm1',
  revision: 'r1',
  deploy: {
    run,
    port,
    hosts: [`${lan}:${up}`, `localhost:${up}`, '169.254.169.254'],
    env: null,
  },
});

/** what every isolated service sees */
async function fenced(h: ReturnType<typeof pluginHost>) {
  expect(await ask(h, `/via?to=http://${lan}:${up}/`)).toMatchObject({
    status: 200,
    body: 'upstream',
  });
  expect(await ask(h, `/tunnel?to=${lan}:${up}`)).toMatchObject({ status: 200 });
  // a port the notes do not declare
  expect(await ask(h, `/via?to=http://${lan}:${other}/`)).toMatchObject({
    status: 403,
    reason: 'egress.not_allowed',
  });
  expect(await ask(h, `/tunnel?to=example.com:443`)).toMatchObject({ status: 403 });
  // declared, and still never: this machine and cloud metadata
  expect(await ask(h, `/via?to=http://localhost:${up}/`)).toMatchObject({
    status: 403,
    reason: 'egress.private_address',
  });
  expect(await ask(h, `/via?to=http://169.254.169.254/latest/`)).toMatchObject({
    status: 403,
    reason: 'egress.metadata_address',
  });
  // past its egress: nowhere
  expect(await ask(h, `/direct?to=${lan}:${up}`)).toEqual({ connected: false });
  expect(await ask(h, `/read?to=${encodeURIComponent(key)}`)).toEqual({ read: false });
}

describe.skipIf(!lan)('执行器上的插件服务隔开跑', () => {
  it.skipIf(!hasDocker)(
    '容器里：只经自己的出口连声明的主机，直连不通，停了以后容器、中继和网络都不留',
    async () => {
      const build = path.join(dir, 'image');
      fs.mkdirSync(build);
      fs.writeFileSync(path.join(build, 'svc.cjs'), SERVICE);
      fs.writeFileSync(
        path.join(build, 'Dockerfile'),
        `FROM ${(await ensureSandboxImage(CONTEXT)).tag}\nCOPY svc.cjs /svc.cjs\nCMD ["node", "/svc.cjs"]\n`,
      );
      const image = `cc-test-plugin-svc:${crypto.randomBytes(4).toString('hex')}`;
      execFileSync('docker', ['build', '-q', '-t', image, build], { encoding: 'utf8' });
      const { h } = hostFor('container');
      try {
        h.apply([spec(image, await freePort())]);
        await until(h, 'running');
        await fenced(h);
      } finally {
        await h.stop();
        execFileSync('docker', ['image', 'rm', '-f', image], { stdio: 'ignore' });
      }
      const left = execFileSync(
        'sh',
        [
          '-c',
          `docker ps -aq --filter name=cc-plugin-; docker network ls -q --filter name=cc-plugin-`,
        ],
        { encoding: 'utf8' },
      ).trim();
      expect(left).toBe('');
    },
    300_000,
  );

  it.runIf(sandboxed)(
    '系统沙箱里：npm 包读不到执行器的钥匙，网络只出得去自己的出口',
    async () => {
      const pkg = path.join(dir, 'pkg');
      fs.mkdirSync(pkg);
      fs.writeFileSync(path.join(pkg, 'svc.cjs'), SERVICE, { mode: 0o755 });
      fs.writeFileSync(
        path.join(pkg, 'package.json'),
        JSON.stringify({
          name: 'cc-test-svc',
          version: '1.0.0',
          bin: { 'cc-test-svc': 'svc.cjs' },
        }),
      );
      const { h, home } = hostFor('process_sandboxed');
      // packed as a registry has it, in the service's home: on Windows it reads nothing else
      fs.mkdirSync(home, { recursive: true });
      execFileSync('npm', ['pack', '--pack-destination', home], { cwd: pkg, shell: windows });
      try {
        h.apply([spec('npm:./cc-test-svc-1.0.0.tgz', await freePort())]);
        await until(h, 'running');
        await fenced(h);
      } finally {
        await h.stop();
      }
    },
    180_000,
  );

  it.runIf(sandboxed)(
    '起不来时报的是真正的原因，不是最后那行提示',
    async () => {
      const pkg = path.join(dir, 'broken');
      fs.mkdirSync(pkg);
      fs.writeFileSync(
        path.join(pkg, 'svc.cjs'),
        `#!/usr/bin/env node\nthrow new Error('TOKEN is not set');\n`,
        { mode: 0o755 },
      );
      fs.writeFileSync(
        path.join(pkg, 'package.json'),
        JSON.stringify({ name: 'cc-broken', version: '1.0.0', bin: { 'cc-broken': 'svc.cjs' } }),
      );
      const { h, home } = hostFor('process_sandboxed');
      fs.mkdirSync(home, { recursive: true });
      execFileSync('npm', ['pack', '--pack-destination', home], { cwd: pkg, shell: windows });
      try {
        h.apply([spec('npm:./cc-broken-1.0.0.tgz', await freePort())]);
        expect((await until(h, 'failed')).error).toMatch(/^exited \(1\): .*TOKEN is not set/);
        // npx itself fails
        h.apply([{ ...spec('npm:./missing-1.0.0.tgz', await freePort()), revision: 'r2' }]);
        expect((await until(h, 'failed', { revision: 'r2' })).error).toMatch(/ENOENT/);
      } finally {
        await h.stop();
      }
    },
    180_000,
  );

  it.runIf(windows)(
    'Windows：下载来的程序和脚本都能起，停了以后进程和 AppContainer 都不留',
    async () => {
      const { h, home } = hostFor('process_sandboxed');
      fs.mkdirSync(home, { recursive: true });
      // as downloaded; node itself stands in for a program, told what to run by its options
      fs.copyFileSync(process.execPath, path.join(home, 'service-r1.exe'));
      fs.writeFileSync(path.join(home, 'service-r2.exe'), SERVICE);
      fs.writeFileSync(path.join(home, 'svc.cjs'), SERVICE);
      const program = spec('https://files.test/program', await freePort());
      program.deploy!.env = { NODE_OPTIONS: '--require=./svc.cjs' } as never;
      try {
        h.apply([program]);
        await until(h, 'running');
        await fenced(h);
        h.apply([{ ...spec('https://files.test/script', await freePort()), revision: 'r2' }]);
        await until(h, 'running', { revision: 'r2' });
        await fenced(h);
      } finally {
        await h.stop();
      }
      // this executor's only: others on the computer have theirs
      const mine = path.basename(home).replace(/-m1$/, '');
      const left = fs.readdirSync(path.join(process.env.LOCALAPPDATA!, 'Packages'));
      expect(left.filter((x) => x.startsWith(mine))).toEqual([]);
    },
    180_000,
  );

  it('什么都隔离不了的执行器不起 npm 包', async () => {
    const { h } = hostFor('process');
    try {
      h.apply([spec('npm:cc-test-svc', await freePort())]);
      expect((await until(h, 'failed', { ms: 10_000 })).error).toMatch(/isolates nothing/);
    } finally {
      await h.stop();
    }
  });
});
