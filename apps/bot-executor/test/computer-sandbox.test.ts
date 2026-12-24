// The AI's isolated workspace on a member's own computer (docs/06 §16.2 D4, §16.8 local-host), against the
// system's sandbox itself (macOS, Windows): a run works in its folder and reads neither the member's files
// nor this computer's identity, goes out only through the egress outlet, stops when told to or when its
// time is up with everything it started, and outlives the executor that started it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import type { ProcessReadResult } from '@cloudcraft/core-protocol/computer';
import { egressRunEnv } from '@cloudcraft/core-protocol/computer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computerWorkspace, type Workspace } from '../src/computer/workspace.ts';
import { wayOut, type Channel } from '../src/sandbox/windows-channel.ts';

const windows = process.platform === 'win32';
const slash = (p: string) => p.replaceAll('\\', '/');

let base = '';
let outside = '';
let proxy: http.Server;
let port = 0;
let channel: Channel | null = null;
let ws: Workspace;

const open = (denyRead = [outside]) =>
  computerWorkspace({
    root: path.join(base, 'root'),
    dir: path.join(base, 'me'),
    isolation: 'sandbox',
    denyRead,
    egress: {
      port,
      caFile: path.join(base, 'ca.pem'),
      ...(channel ? { channel: channel.end } : {}),
      runEnv: (at, ca) => ({ ...egressRunEnv(at, ca), NODE_USE_ENV_PROXY: '1' }),
    },
  });

beforeAll(async () => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-computer-sb-')));
  fs.mkdirSync(path.join(base, 'root'));
  outside = path.join(os.homedir(), `.cc-computer-test-${process.pid}`);
  fs.writeFileSync(outside, 'not for a run');
  fs.writeFileSync(path.join(base, 'ca.pem'), 'the CA');
  // stands in for the gateway's egress proxy
  proxy = http.createServer((q, s) => s.end(`by the proxy: ${q.headers.host}${q.url}`));
  proxy.on('connect', (_q, socket: net.Socket) => {
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    proxy.emit('connection', socket);
  });
  proxy.listen(0, '127.0.0.1');
  await new Promise((r) => proxy.once('listening', r));
  port = (proxy.address() as net.AddressInfo).port;
  if (windows) channel = await wayOut(`cc-computer-test-${crypto.randomUUID()}`, port);
  ws = open();
  fs.writeFileSync(path.join(base, 'me', 'identity.json'), 'the key');
});
afterAll(async () => {
  await ws?.close();
  channel?.close();
  proxy?.close();
  fs.rmSync(outside, { force: true });
  remove(base);
});

let n = 0;
async function start(command: string, timeout_ms = 30_000) {
  const call_id = `run-${++n}`;
  await ws.handle('process.start', { call_id, command, timeout_ms });
  return call_id;
}
async function end(call_id: string) {
  let out = '';
  let offset = 0;
  for (;;) {
    const r = (await ws.handle('process.read', {
      call_id,
      after_offset: offset,
      wait_ms: 5_000,
    })) as ProcessReadResult;
    out += r.data;
    offset = r.offset;
    if (r.exited) return { ...r.exited, out };
  }
}
const sh = async (command: string) => end(await start(command));
/** a program that writes the time into `file` ten times a second until it is ended */
const ticking = (file: string) =>
  `node -e "setInterval(()=>require('node:fs').writeFileSync('${file}',String(Date.now())),100)"`;
const ticks = (file: string) => {
  try {
    return Number(fs.readFileSync(path.join(base, 'root', file), 'utf8'));
  } catch {
    return 0;
  }
};
async function until(what: string, ok: () => boolean, ms = 30_000) {
  for (const by = Date.now() + ms; Date.now() < by;) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`still waiting: ${what}`);
}
/** both programs of a run have written, and a second later neither writes any more */
async function stopped() {
  await new Promise((r) => setTimeout(r, 700));
  const at = [ticks('a'), ticks('b')];
  await new Promise((r) => setTimeout(r, 700));
  expect([ticks('a'), ticks('b')]).toEqual(at);
  for (const f of ['a', 'b']) fs.rmSync(path.join(base, 'root', f));
}

describe.runIf(windows || process.platform === 'darwin')(
  '隔离的工作区',
  { timeout: 120_000 },
  () => {
    it('works in its folder, reads nothing else, goes out only through the outlet', async () => {
      const probe = (name: string, command: string) =>
        `if ( ${command} ) >/dev/null 2>&1; then echo ${name}=yes; else echo ${name}=no; fi`;
      const get = (what: string, env = '') =>
        `${env}node -e "fetch('${what}',{signal:AbortSignal.timeout(5000)}).then(r=>r.text()).then(console.log,()=>console.log('refused'))"`;
      const r = await sh(
        [
          'mkdir -p src && echo made > src/made.txt',
          probe('home', `cat '${slash(outside)}'`),
          probe('identity', `cat '${slash(path.join(base, 'me', 'identity.json'))}'`),
          probe('elsewhere', `echo x > '${slash(os.homedir())}/.cc-computer-test-new'`),
          probe('tmp', 'echo t > "$TMPDIR/t" && cat "$TMPDIR/t"'),
          probe('ca', 'grep "the CA" "$SSL_CERT_FILE"'),
          get('http://example.test/a'),
          get('http://example.test/b'),
          get(`http://127.0.0.1:${port}/`, 'NODE_USE_ENV_PROXY=0 HTTP_PROXY= http_proxy= '),
          'exit 3',
        ].join('\n'),
      );
      expect(r.out.trim().split(/\r?\n/).slice(0, 7)).toEqual([
        'home=no',
        'identity=no',
        'elsewhere=no',
        'tmp=yes',
        'ca=yes',
        'by the proxy: example.test/a',
        'by the proxy: example.test/b',
      ]);
      // macOS may reach the outlet's own port, which is no more than its way out
      if (windows) expect(r.out.trim().split(/\r?\n/)[7]).toBe('refused');
      expect(r).toMatchObject({ code: 3, signal: null, timed_out: false });
      // the file calls and the runs mean the same folder, also by the name a run knows it under
      const where = windows ? 'W:/src/made.txt' : 'src/made.txt';
      expect(await ws.handle('fs.read', { path: where })).toMatchObject({ content: 'made\n' });
      expect(await ws.handle('fs.search', { pattern: 'made' })).toMatchObject({
        hits: [{ path: 'src/made.txt', line: 1 }],
      });
    });

    it('ends whole: told to stop, and when its time is up', async () => {
      const both = `${ticking('a')} &\n${ticking('b')}`;
      const told = await start(both);
      await until('both to run', () => !!ticks('a') && !!ticks('b'));
      expect(await ws.handle('process.signal', { call_id: told, signal: 'KILL' })).toEqual({
        sent: true,
      });
      expect(await end(told)).toMatchObject({ code: null, signal: 'SIGKILL', timed_out: false });
      await stopped();

      const late = await start(both, 8_000);
      expect(await end(late)).toMatchObject({ code: null, signal: 'SIGKILL', timed_out: true });
      await stopped();
    });

    it('a run outlives the executor: the next one reads on, and the way out is there again', async () => {
      const script = `echo first; until [ -f go ]; do sleep 0.2; done; node -e "fetch('http://example.test/c').then(r=>r.text()).then(console.log)"`;
      const id = await start(script);
      const read = () =>
        ws.handle('process.read', { call_id: id, wait_ms: 20_000 }) as Promise<ProcessReadResult>;
      expect((await read()).data.trim()).toBe('first');
      await ws.close();
      if (channel) {
        const { pipe } = channel.end;
        channel.close();
        channel = await wayOut(pipe.split('\\').at(-1)!, port);
      }
      ws = open();
      // the same call again starts nothing
      expect(
        await ws.handle('process.start', { call_id: id, command: script, timeout_ms: 30_000 }),
      ).toEqual({ started: false });
      fs.writeFileSync(path.join(base, 'root', 'go'), '');
      expect(await end(id)).toMatchObject({
        code: 0,
        out: expect.stringContaining('by the proxy: example.test/c') as string,
      });
    });

    it.runIf(windows)(
      'leaves no container behind, and never opens a folder that holds keys',
      async () => {
        ws.prune();
        expect(fs.readdirSync(path.join(base, 'me', 'boxes'))).toEqual([]);
        const packages = fs.readdirSync(path.join(process.env.LOCALAPPDATA!, 'Packages'));
        expect(packages.filter((x) => x.startsWith('cc-comp-'))).toEqual([]);
        const other = open([path.join(base, 'root', 'keys')]);
        await expect(
          other.handle('process.start', { call_id: 'no', command: 'true', timeout_ms: 1_000 }),
        ).rejects.toThrow(/which no run may read/);
        await other.close();
      },
    );
  },
);
