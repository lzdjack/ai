// The executor without Docker (docs/06 §5.3 「个人本机 Runner」): steps' runs are host processes. A run
// finds its mounts through their variables, gets a clean environment with its own HOME, temp dir and
// git / npm config; a file mounted inside another mount is laid over for the run and put back after,
// also when the executor died meanwhile; timeouts and leftovers end with their whole tree; the round
// relay runs on the host. On macOS sandbox-exec keeps the user's keys unread, writes in the run's own
// directories and the mounts, read-only mounts unwritten and the network shut but for the relay.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_LABEL } from '../src/sandbox/orphans.ts';
import { cachesDir, workspaceCaches } from '../src/sandbox/caches.ts';
import { processSandbox } from '../src/sandbox/process.ts';
import { OUT, WORK, type Mount } from '../src/sandbox/sandbox.ts';

const RELAY_DIR = path.resolve(import.meta.dirname, '../../../infra/sandbox');
const mac = process.platform === 'darwin';

let dir = '';
let work = '';
let out = '';
let secret = '';
let server: http.Server;
let port = 0;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-proc-'));
  work = path.join(dir, 'work');
  out = path.join(dir, 'out');
  fs.mkdirSync(path.join(work, 'repo'), { recursive: true });
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(work, 'repo', 'frozen.test.ts'), 'on the branch');
  secret = path.join(dir, 'secret.env');
  fs.writeFileSync(secret, 'CC_LLM_KEY=sk-should-not-leak\n');
  server = http.createServer((_q, s) => s.end('upstream')).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  port = (server.address() as { port: number }).port;
  process.env.CC_TEST_HOST_TOKEN = 'host-token-should-not-leak';
});

afterAll(() => {
  server.close();
  delete process.env.CC_TEST_HOST_TOKEN;
  fs.rmSync(dir, { recursive: true, force: true });
});

const root = (seatbelt: boolean) => path.join(dir, seatbelt ? 'sb' : 'plain');
const sandboxOf = (seatbelt: boolean, shared: string[] = []) =>
  processSandbox({
    root: root(seatbelt),
    contextDir: RELAY_DIR,
    seatbelt,
    denyRead: [secret],
    shared,
  });

const frozenAt = () => path.join(work, 'repo', 'frozen.test.ts');
const frozen = (): Mount => {
  const f = path.join(dir, 'frozen-src.ts');
  fs.writeFileSync(f, 'frozen');
  return { host: f, container: `${WORK.container}/repo/frozen.test.ts`, readonly: true };
};
const workMount = (): Mount => ({ host: work, container: WORK.container, env: WORK.env });
const outMount = (): Mount => ({ host: out, container: OUT.container, env: OUT.env });

describe('process sandbox', () => {
  it('mounts by variable, a clean environment and HOME, a frozen file laid over and put back', async () => {
    const sandbox = sandboxOf(false);
    expect(sandbox.isolation).toBe('process');
    expect(sandbox.cacheTag).toContain(process.arch);
    const mounts = [workMount(), outMount(), frozen()];
    // what the prompt and the tools are told: the host directory itself
    expect(sandbox.at(mounts, '/work/repo')).toBe(path.join(work, 'repo'));
    expect(() => sandbox.at(mounts, '/elsewhere')).toThrow();

    const r = await sandbox.run({
      image: 'code',
      network: 'none',
      mounts,
      script: [
        'pwd',
        'echo made > "$CC_WORK/repo/made.txt"',
        'cat "$CC_WORK/repo/frozen.test.ts"; echo',
        'echo log > "${TMPDIR:-/tmp}/r.log" && cp "${TMPDIR:-/tmp}/r.log" "$CC_OUT/r.log"',
        'echo "token=${CC_TEST_HOST_TOKEN:-none}"',
        'echo "home=$HOME"',
        'echo "git=$(git config --global --list 2>/dev/null | wc -l | tr -d " ")"',
      ].join('\n'),
    });
    expect(r.ok, r.output).toBe(true);
    const lines = r.output.trim().split('\n');
    expect(fs.realpathSync(lines[0]!)).toBe(fs.realpathSync(work));
    expect(fs.readFileSync(path.join(work, 'repo/made.txt'), 'utf8')).toBe('made\n');
    expect(lines[1]).toBe('frozen');
    expect(fs.readFileSync(path.join(out, 'r.log'), 'utf8')).toBe('log\n');
    expect(r.output).toContain('token=none');
    expect(r.output).not.toContain(`home=${os.homedir()}\n`);
    expect(r.output).toContain('git=0');
    // what the branch has is back; the run's own directories are gone
    expect(fs.readFileSync(frozenAt(), 'utf8')).toBe('on the branch');
    expect(fs.readdirSync(root(false))).toEqual([]);
  });

  it('two runs at once keep their temp files apart', async () => {
    const sandbox = sandboxOf(false);
    const run = (n: number) =>
      sandbox.run({
        image: 'code',
        network: 'none',
        mounts: [workMount()],
        script: `echo ${n} > "\${TMPDIR:-/tmp}/r0.log"; sleep 0.3; cat "\${TMPDIR:-/tmp}/r0.log"`,
      });
    const [a, b] = await Promise.all([run(1), run(2)]);
    expect(a.output.trim()).toBe('1');
    expect(b.output.trim()).toBe('2');
  });

  it('ends the whole tree on timeout, and what a previous life of the executor left', async () => {
    const sandbox = sandboxOf(false);
    const r = await sandbox.run({
      image: 'code',
      network: 'none',
      mounts: [workMount()],
      script: '(sleep 30; echo late > "$CC_WORK/late.txt") & sleep 30',
      limits: { timeoutMs: 500 },
    });
    expect(r.timedOut).toBe(true);
    expect(r.ok).toBe(false);

    const c = sandbox.start({
      image: 'code',
      network: 'none',
      mounts: [workMount(), frozen()],
      script: 'cat',
      labels: { 'cc.runner': 'r-1' },
    });
    expect(fs.readFileSync(frozenAt(), 'utf8')).toBe('frozen');
    // the executor came back: a new sandbox on the same records
    const again = sandboxOf(false);
    expect(again.killLabeled('cc.runner', 'other')).toBe(0);
    expect(again.killLabeled('cc.runner', 'r-1')).toBe(1);
    expect((await c.done).ok).toBe(false);
    expect(fs.readFileSync(frozenAt(), 'utf8')).toBe('on the branch');
    expect(fs.existsSync(path.join(work, 'late.txt'))).toBe(false);
  });

  it('puts back what a dead executor laid over', async () => {
    const sandbox = sandboxOf(false);
    const c = sandbox.start({
      image: 'code',
      network: 'none',
      mounts: [workMount(), frozen()],
      script: 'cat',
      // an owner that is gone: a pid no process has, on this machine
      labels: { [OWNER_LABEL]: `999999@1@${os.hostname()}` },
    });
    expect(fs.readFileSync(frozenAt(), 'utf8')).toBe('frozen');
    expect(sandboxOf(false).sweepOrphans()).toBe(1);
    await c.done;
    expect(fs.readFileSync(frozenAt(), 'utf8')).toBe('on the branch');
  });

  it('serves the round relay on the host: token checked, routes forwarded', async () => {
    const net = await sandboxOf(false).openRoundNetwork({ routes: { '/llm': port } });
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
    'sandbox-exec: no secrets, no writes outside or to read-only mounts, network only to the relay',
    async () => {
      const sandbox = sandboxOf(true);
      expect(sandbox.isolation).toBe('process_sandboxed');
      const outside = path.join(os.homedir(), `.cc-proc-test-${process.pid}`);
      const net = await sandbox.openRoundNetwork({ routes: { '/llm': port } });
      try {
        const r = await sandbox.run({
          image: 'code',
          network: net.network,
          mounts: [workMount(), frozen()],
          env: { RELAY: net.relayUrl, TOKEN: net.token },
          script: [
            `cat ${secret} >/dev/null 2>&1 && echo secret=read || echo secret=denied`,
            'cat ~/.ssh/known_hosts >/dev/null 2>&1; ls "$HOME" >/dev/null && echo home=own',
            `echo x > ${outside} 2>/dev/null && echo outside=written || echo outside=denied`,
            'echo y > "$CC_WORK/inside.txt" && echo inside=written',
            'chmod 644 "$CC_WORK/repo/frozen.test.ts" 2>/dev/null; echo z > "$CC_WORK/repo/frozen.test.ts" 2>/dev/null && echo frozen=written || echo frozen=denied',
            'echo t > "${TMPDIR:-/tmp}/t.txt" && echo tmp=written',
            `node -e "fetch(process.env.RELAY+'/llm/a',{headers:{authorization:'Bearer '+process.env.TOKEN}}).then(r=>r.text()).then(t=>console.log('relay='+t),()=>console.log('relay=denied'))"`,
            `node -e "fetch('http://127.0.0.1:${port}/').then(()=>console.log('direct=reached'),()=>console.log('direct=denied'))"`,
          ].join('\n'),
        });
        expect(r.output).toContain('secret=denied');
        expect(r.output).toContain('home=own');
        expect(r.output).toContain('outside=denied');
        expect(r.output).toContain('inside=written');
        expect(r.output).toContain('frozen=denied');
        expect(r.output).toContain('tmp=written');
        expect(r.output).toContain('relay=upstream');
        expect(r.output).toContain('direct=denied');
        expect(fs.existsSync(outside)).toBe(false);
        expect(fs.readFileSync(frozenAt(), 'utf8')).toBe('on the branch');
      } finally {
        net.close();
        fs.rmSync(outside, { force: true });
      }
    },
  );

  it.runIf(mac)(
    "sandbox-exec: two workspaces' runs at once, each reads its own cache clone and never the other's",
    async () => {
      // what main.ts sets up: every workspace's caches and the work dirs are shared, a run reads in them
      // only its own run directory and what it mounts
      const data = path.join(dir, 'data');
      const caches = workspaceCaches(data, 'ws-a');
      const other = workspaceCaches(data, 'ws-b');
      const sandbox = sandboxOf(true, [cachesDir(data), path.join(dir, 'sb')]);
      const roundOf = (c: typeof caches, ws: string) => {
        fs.mkdirSync(path.join(c.deps, 'k1'), { recursive: true });
        fs.writeFileSync(path.join(c.deps, 'k1', 'pkg.txt'), ws);
        return {
          host: path.join(c.deps, 'k1'),
          container: '/deps',
          env: 'CC_DEPS',
          readonly: true,
        };
      };
      const a = roundOf(caches, 'ws-a');
      roundOf(other, 'ws-b');
      const probe = (theirs: string) =>
        [
          'cat "$CC_DEPS/pkg.txt" | sed "s/^/own=/"',
          `cat ${path.join(theirs, 'k1', 'pkg.txt')} 2>/dev/null && echo other=read || echo other=denied`,
          `ls ${theirs} >/dev/null 2>&1 && echo list=read || echo list=denied`,
          `ls ${path.join(dir, 'sb')} >/dev/null 2>&1 && echo runs=read || echo runs=denied`,
        ].join('\n');
      const [ra, rb] = await Promise.all([
        sandbox.run({ image: 'code', network: 'none', mounts: [a], script: probe(other.deps) }),
        sandbox.run({
          image: 'code',
          network: 'none',
          mounts: [{ ...a, host: path.join(other.deps, 'k1') }],
          script: probe(caches.deps),
        }),
      ]);
      expect(ra.output).toContain('own=ws-a');
      expect(rb.output).toContain('own=ws-b');
      for (const r of [ra, rb]) {
        expect(r.output).toContain('other=denied');
        expect(r.output).toContain('list=denied');
        expect(r.output).toContain('runs=denied');
      }
    },
  );
});
