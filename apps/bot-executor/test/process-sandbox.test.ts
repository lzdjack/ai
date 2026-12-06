// The executor without Docker (docs/06 §5.3 「个人本机 Runner」): the same steps' runs go to host
// processes — container paths mapped, a clean environment with its own HOME and git / npm config,
// timeouts and leftovers killed with their whole tree, the round relay on the host; on macOS
// sandbox-exec keeps the user's keys unread, writes in the run's own directories and the network shut.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  killLabeled,
  runContainer,
  startContainer,
  useSandboxBackend,
} from '../src/sandbox/docker.ts';
import { processSandbox } from '../src/sandbox/process.ts';
import { openRoundNetwork } from '../src/sandbox/relay.ts';

const RELAY_DIR = path.resolve(import.meta.dirname, '../../../infra/sandbox');
const mac = process.platform === 'darwin';

let dir = '';
let work = '';
let secret = '';
let server: http.Server;
let port = 0;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-proc-'));
  work = path.join(dir, 'work');
  fs.mkdirSync(path.join(work, 'repo'), { recursive: true });
  secret = path.join(dir, 'secret.env');
  fs.writeFileSync(secret, 'CC_LLM_KEY=sk-should-not-leak\n');
  server = http.createServer((_q, s) => s.end('upstream')).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  port = (server.address() as { port: number }).port;
  process.env.CC_TEST_HOST_TOKEN = 'host-token-should-not-leak';
});

afterAll(() => {
  useSandboxBackend(null);
  server.close();
  delete process.env.CC_TEST_HOST_TOKEN;
  fs.rmSync(dir, { recursive: true, force: true });
});

const backend = (seatbelt: boolean) =>
  processSandbox({ root: path.join(dir, seatbelt ? 'sb' : 'plain'), seatbelt, secrets: [secret] });

describe('process sandbox', () => {
  it('maps container paths, cleans the environment and gives each run its own HOME', async () => {
    useSandboxBackend(backend(false));
    const ratchet = path.join(dir, 'ratchet.test.ts');
    fs.writeFileSync(ratchet, 'ratchet');
    const r = await runContainer({
      image: 'ignored',
      network: 'none',
      mounts: [
        { host: work, container: '/work' },
        // a file mounted inside another mount lands in its place
        { host: ratchet, container: '/work/repo/ratchet.test.ts', readonly: true },
      ],
      env: { OUT: '/work/out.txt' },
      script: [
        'pwd',
        'echo made > /work/repo/made.txt',
        'cat /work/repo/ratchet.test.ts; echo',
        'echo "token=${CC_TEST_HOST_TOKEN:-none}"',
        'echo "home=$HOME"',
        'echo "git=$(git config --global --list 2>/dev/null | wc -l | tr -d " ")"',
        'echo "out=$OUT"',
        'echo /workspace/x',
      ].join('\n'),
    });
    expect(r.ok, r.output).toBe(true);
    const lines = r.output.trim().split('\n');
    expect(fs.realpathSync(lines[0]!)).toBe(fs.realpathSync(work));
    expect(fs.readFileSync(path.join(work, 'repo/made.txt'), 'utf8')).toBe('made\n');
    expect(r.output).toContain('ratchet');
    expect(r.output).toContain('token=none');
    expect(r.output).not.toContain(`home=${os.homedir()}\n`);
    expect(r.output).toContain('git=0');
    expect(r.output).toContain(`out=${work}/out.txt`);
    // only whole path segments are mapped
    expect(r.output).toContain('/workspace/x');
    // the run's own directories are gone afterwards
    expect(fs.readdirSync(path.join(dir, 'plain'))).toEqual([]);
  });

  it('kills the whole tree on timeout and what a crashed executor left behind', async () => {
    useSandboxBackend(backend(false));
    const r = await runContainer({
      image: 'ignored',
      network: 'none',
      mounts: [{ host: work, container: '/work' }],
      script: '(sleep 30; echo late > /work/late.txt) & sleep 30',
      limits: { timeoutMs: 500 },
    });
    expect(r.timedOut).toBe(true);
    expect(r.ok).toBe(false);

    const c = startContainer({
      image: 'ignored',
      network: 'none',
      mounts: [{ host: work, container: '/work' }],
      script: 'cat',
      labels: { 'cc.runner': 'r-1' },
    });
    expect(killLabeled('cc.runner', 'other')).toBe(0);
    expect(killLabeled('cc.runner', 'r-1')).toBe(1);
    const done = await c.done;
    expect(done.ok).toBe(false);
    expect(fs.existsSync(path.join(work, 'late.txt'))).toBe(false);
  });

  it('serves the round relay on the host: token checked, routes forwarded', async () => {
    useSandboxBackend(backend(false));
    const net = await openRoundNetwork({
      image: 'ignored',
      contextDir: RELAY_DIR,
      routes: { '/llm': port },
    });
    try {
      expect(net.network).toMatch(/^localhost:\d+$/);
      const ok = await fetch(`${net.relayUrl}/llm/x`, {
        headers: { authorization: `Bearer ${net.token}` },
      });
      expect(await ok.text()).toBe('upstream');
      expect((await fetch(`${net.relayUrl}/llm/x`)).status).toBe(401);
    } finally {
      net.close();
    }
  });

  it.runIf(mac)(
    'sandbox-exec: no secrets, no writes outside, network only to the relay',
    async () => {
      useSandboxBackend(backend(true));
      const outside = path.join(os.homedir(), `.cc-proc-test-${process.pid}`);
      const net = await openRoundNetwork({
        image: 'ignored',
        contextDir: RELAY_DIR,
        routes: { '/llm': port },
      });
      try {
        const r = await runContainer({
          image: 'ignored',
          network: net.network,
          mounts: [{ host: work, container: '/work' }],
          env: { RELAY: net.relayUrl, TOKEN: net.token },
          script: [
            `cat ${secret} >/dev/null 2>&1 && echo secret=read || echo secret=denied`,
            `echo x > ${outside} 2>/dev/null && echo outside=written || echo outside=denied`,
            'echo y > /work/inside.txt && echo inside=written',
            'echo z > /tmp/t.txt && echo tmp=written',
            `node -e "fetch(process.env.RELAY+'/llm/a',{headers:{authorization:'Bearer '+process.env.TOKEN}}).then(r=>r.text()).then(t=>console.log('relay='+t),()=>console.log('relay=denied'))"`,
            `node -e "fetch('http://127.0.0.1:${port}/').then(()=>console.log('direct=reached'),()=>console.log('direct=denied'))"`,
          ].join('\n'),
        });
        expect(r.output).toContain('secret=denied');
        expect(r.output).toContain('outside=denied');
        expect(r.output).toContain('inside=written');
        expect(r.output).toContain('tmp=written');
        expect(r.output).toContain('relay=upstream');
        expect(r.output).toContain('direct=denied');
        expect(fs.existsSync(outside)).toBe(false);
      } finally {
        net.close();
        fs.rmSync(outside, { force: true });
      }
    },
  );
});
