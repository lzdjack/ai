// The executor without Docker on Windows (docs/06 §5.3 「个人本机 Runner」), against the system itself:
// a run in an AppContainer reads nothing it was not given, writes only where it may, has no way out to
// the network, keeps to its memory and process limits, and ends with the executor. Skipped elsewhere:
// what is worked out beforehand is in windows.test.ts, runs without a container in
// process-sandbox.test.ts, which passes on Windows too.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBrowserRepro } from '@cloudcraft/browser-sandbox';
import { remove } from '@cloudcraft/kernel-git/files';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cachesDir, workspaceCaches } from '../src/sandbox/caches.ts';
import { processSandbox } from '../src/sandbox/process.ts';
import { agentSandbox, OUT, WORK, type Mount } from '../src/sandbox/sandbox.ts';

const windows = process.platform === 'win32';
const MINUTE = 60_000;

let dir = '';
let work = '';
let outside = '';
let server: http.Server;
let port = 0;

const root = () => path.join(dir, 'proc');
const sandbox = () =>
  processSandbox({ root: root(), osSandbox: true, denyRead: [], shared: [cachesDir(dir)] });
const workMount = (): Mount => ({ host: work, container: WORK.container, env: WORK.env });
const code = (mounts: Mount[], lines: string[]) => ({
  image: 'code' as const,
  network: 'none' as const,
  mounts,
  script: lines.join('\n'),
});
const slash = (p: string) => p.replaceAll('\\', '/');
/** `name=yes` when the command works, `name=no` when it does not */
const probe = (name: string, command: string) =>
  `if ( ${command} ) >/dev/null 2>&1; then echo ${name}=yes; else echo ${name}=no; fi`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // it is there, but in a container of its own: not ours to open
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};
async function until(what: string, ok: () => boolean, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`still waiting: ${what}`);
}
/** another executor's on this computer, from before the tests */
let others: string[] = [];
/** the containers registered for this user under our names since the tests began */
const registered = () => {
  const at = path.join(process.env.LOCALAPPDATA!, 'Packages');
  return (fs.existsSync(at) ? fs.readdirSync(at) : []).filter(
    (x) => x.startsWith('cc-proc-') && !others.includes(x),
  );
};

describe.runIf(windows)('AppContainer runs', { timeout: MINUTE }, () => {
  beforeAll(async () => {
    others = registered();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-win-'));
    work = path.join(dir, 'round', 'work');
    fs.mkdirSync(path.join(work, 'repo'), { recursive: true });
    fs.writeFileSync(path.join(work, 'repo', 'frozen.test.ts'), 'on the branch');
    // stands in for a key of the user's: a file of ours in the home directory
    outside = path.join(os.homedir(), `.cc-win-test-${process.pid}`);
    fs.writeFileSync(outside, 'not for a run');
    server = http.createServer((_q, s) => s.end('upstream')).listen(0, '0.0.0.0');
    await new Promise((r) => server.once('listening', r));
    port = (server.address() as net.AddressInfo).port;
  });
  afterAll(() => {
    server?.close();
    fs.rmSync(outside, { force: true });
    remove(dir);
  });

  it('reads only what it is given, writes only where it may, keeps a frozen file', async () => {
    const s = sandbox();
    expect(s.isolation).toBe('process_sandboxed');
    const src = path.join(dir, 'src');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'package.json'), '{}');
    const frozenSrc = path.join(dir, 'frozen-src.ts');
    fs.writeFileSync(frozenSrc, 'frozen');
    const mounts: Mount[] = [
      workMount(),
      { host: src, container: '/src', readonly: true, env: 'CC_SRC' },
      { host: frozenSrc, container: `${WORK.container}/repo/frozen.test.ts`, readonly: true },
    ];
    const frozen = '"$CC_WORK/repo/frozen.test.ts"';
    const r = await s.run(
      code(mounts, [
        probe('home', `cat ${slash(outside)}`),
        probe('list', `ls ${slash(os.homedir())}`),
        probe('others', `ls ${slash(root())}`),
        probe('elsewhere', `echo x > ${slash(outside)}`),
        probe('work', 'echo made > "$CC_WORK/repo/made.txt"'),
        probe('src', 'cat "$CC_SRC/package.json"'),
        probe('srcwrite', 'echo x > "$CC_SRC/new.txt"'),
        probe('tmp', 'echo t > "${TMPDIR:-/tmp}/t.txt"'),
        `chmod 644 ${frozen} 2>/dev/null`,
        probe('frozen', `echo z > ${frozen}`),
        `rm -f ${frozen} 2>/dev/null`,
        `cat ${frozen}; echo`,
      ]),
    );
    expect(r.ok, r.output).toBe(true);
    expect(r.output.trim().split(/\r?\n/)).toEqual([
      'home=no',
      'list=no',
      'others=no',
      'elsewhere=no',
      'work=yes',
      'src=yes',
      'srcwrite=no',
      'tmp=yes',
      'frozen=no',
      'frozen',
    ]);
    expect(fs.readFileSync(outside, 'utf8')).toBe('not for a run');
    expect(fs.readFileSync(path.join(work, 'repo/made.txt'), 'utf8')).toBe('made\n');
    expect(fs.readFileSync(path.join(work, 'repo/frozen.test.ts'), 'utf8')).toBe('on the branch');
    // nothing of the run is left: its directory, its container, its drives
    expect(fs.readdirSync(root())).toEqual([]);
    expect(registered()).toEqual([]);
    expect(fs.existsSync('W:\\repo')).toBe(false);
  });

  it('no way out without the network: internet, this computer, its local address', async () => {
    const lan = Object.values(os.networkInterfaces())
      .flat()
      .find((a) => a?.family === 'IPv4' && !a.internal)?.address;
    const urls = ['https://registry.npmjs.org/', `http://127.0.0.1:${port}/`];
    if (lan) urls.push(`http://${lan}:${port}/`);
    // the server answers this process, so a refusal is the sandbox's
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('upstream');
    const r = await sandbox().run(
      code(
        [workMount()],
        [
          `node -e "Promise.all(${JSON.stringify(urls).replaceAll('"', "'")}.map((u) => fetch(u, { signal: AbortSignal.timeout(5000) }).then(() => 'reached', () => 'refused'))).then((x) => console.log(x.join()))"`,
        ],
      ),
    );
    expect(r.output.trim()).toBe(urls.map(() => 'refused').join());
  });

  it('Node, its child processes, links and Git work there', async () => {
    fs.writeFileSync(
      path.join(work, 'tools.mjs'),
      `import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
crypto.randomBytes(16);
fs.mkdirSync('real/pkg', { recursive: true });
fs.writeFileSync('real/pkg/index.mjs', 'export default "linked"');
fs.symlinkSync(path.resolve('real'), 'linked', 'junction');
const { default: v } = await import('./linked/pkg/index.mjs');
console.log(v);
console.log(fs.realpathSync.native('real/pkg') === path.resolve('real/pkg'));
fs.mkdtempSync(path.join(os.tmpdir(), 'x-'));
console.log(spawnSync(process.execPath, ['-p', '1+1'], { encoding: 'utf8' }).stdout.trim());
fs.linkSync('real/pkg/index.mjs', 'hard.mjs');
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
fs.writeFileSync('g/a.txt', 'a');
git('-C', 'g', 'add', '.');
git('-C', 'g', '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-qm', 'one');
console.log(git('-C', 'g', 'log', '--format=%s'));
`,
    );
    execFileSync('git', ['init', '-q', path.join(work, 'g')]);
    // a pipe of this computer's from before the run: its name must still lead there during and after
    const name = `\\\\.\\pipe\\cc-win-test-${process.pid}`;
    const host = net.createServer((c) => c.end('host')).listen(name);
    await new Promise((done) => host.once('listening', done));
    const reach = () =>
      new Promise<string>((done) => {
        const c = net.connect(name, () => c.resume());
        c.once('error', (e) => done(e.message)).once('data', (d) => done(d.toString()));
      });
    // a variable reaches the program as it was given, whatever is in it
    const given = 'a\\nb "c\\d" /e';
    const running = sandbox().run({
      ...code(
        [workMount()],
        [
          'node "$CC_WORK/tools.mjs"',
          'echo a | sed s/a/b/',
          'node -p "JSON.stringify(process.env.CC_GIVEN)"',
          'pnpm --version',
          'sleep 1',
        ],
      ),
      env: { CC_GIVEN: given },
    });
    const during: string[] = [];
    const watch = setInterval(() => void reach().then((x) => during.push(x)), 200);
    const r = await running;
    clearInterval(watch);
    expect(new Set([...during, await reach()])).toEqual(new Set(['host']));
    expect(during.length).toBeGreaterThan(3);
    host.close();
    expect(r.ok, r.output).toBe(true);
    expect(r.output.trim().split(/\r?\n/).slice(0, 6)).toEqual([
      'linked',
      'true',
      '2',
      'one',
      'b',
      JSON.stringify(given),
    ]);
  });

  it('a repository made there, and the commands packages bring', async () => {
    const bin = path.join(work, 'tool', 'node_modules', '.bin');
    fs.mkdirSync(path.join(work, 'tool', 'node_modules', 'hi'), { recursive: true });
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, '../hi/cli.js'), 'console.log("hi", process.argv[2]);');
    // the three files npm and pnpm put there on Windows
    fs.writeFileSync(
      path.join(bin, 'hi'),
      `#!/bin/sh
basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")

case \`uname\` in
    *CYGWIN*|*MINGW*|*MSYS*)
        if command -v cygpath > /dev/null 2>&1; then
            basedir=\`cygpath -w "$basedir"\`
        fi
    ;;
esac

if [ -x "$basedir/node" ]; then
  exec "$basedir/node"  "$basedir/../hi/cli.js" "$@"
else
  exec node  "$basedir/../hi/cli.js" "$@"
fi
`,
    );
    fs.writeFileSync(path.join(bin, 'hi.cmd'), '@ECHO off\r\nnode "%~dp0\\..\\hi\\cli.js" %*\r\n');
    const r = await sandbox().run(
      code(
        [workMount()],
        [
          'set -e',
          'cd "$CC_WORK"',
          'git init -q -b main made',
          'echo a > made/a.txt',
          'git -C made add .',
          'git -C made -c user.name=x -c user.email=x@x commit -qm one',
          'git -C made log --format=%s',
          'git init -q --bare -b main made.git',
          'git -C made push -q ../made.git main',
          'git clone -q made.git again && cat again/a.txt',
          'cd tool',
          'node_modules/.bin/hi one',
          './node_modules/.bin/hi two',
          'PATH="$PWD/node_modules/.bin;$PATH" hi three',
        ],
      ),
    );
    expect(r.output.trim().split(/\r?\n/)).toEqual(['one', 'a', 'hi one', 'hi two', 'hi three']);
    expect(r.ok, r.output).toBe(true);
  });

  it('Node started where the files really are, as pnpm does, finds its modules', async () => {
    const lib = path.join(work, 'app', 'lib');
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(path.join(lib, 'esm.mjs'), 'export default process.cwd();');
    fs.writeFileSync(path.join(lib, 'cjs.cjs'), "module.exports = 'cjs';");
    fs.writeFileSync(
      path.join(work, 'app', 'main.mjs'),
      `import at from './lib/esm.mjs';
import cjs from './lib/cjs.cjs';
console.log(cjs, at === process.cwd(), /^[A-Z]:.app$/.test(at));
`,
    );
    const app = path.join(work, 'app');
    const start = `require('node:child_process').execFileSync(process.execPath,[process.argv[1]+'/main.mjs'],{cwd:process.argv[1],stdio:'inherit'})`;
    const r = await sandbox().run(code([workMount()], [`node -e "${start}" '${slash(app)}'`]));
    expect(r.output.trim()).toBe('cjs true true');
  });

  const edge = path.join(
    process.env['PROGRAMFILES(X86)'] ?? '',
    'Microsoft/Edge/Application/msedge.exe',
  );
  it.runIf(fs.existsSync(edge))('a browser there shows what the host answers', async () => {
    const s = processSandbox({
      root: root(),
      osSandbox: true,
      denyRead: [],
      shared: [],
      browserExecutable: path.normalize(edge),
    });
    const site = http
      .createServer((_q, a) =>
        a
          .setHeader('content-type', 'text/html; charset=utf-8')
          .end('<body><script src="/app/main.js"></script></body>'),
      )
      .listen(0, '127.0.0.1');
    await new Promise((done) => site.once('listening', done));
    const dist = path.join(dir, 'dist');
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, 'index.html'), '<script src="/app/main.js"></script>');
    fs.writeFileSync(
      path.join(dist, 'main.js'),
      `document.body.innerHTML = '<button>按钮</button>';
document.querySelector('button').onclick = (e) => { e.target.textContent = '点到了'; };`,
    );
    try {
      const r = await runBrowserRepro({
        // the page is reached through the host: the run itself has no network
        sandbox: agentSandbox(s, { image: 'browser', network: 'none', mounts: [] }),
        repro: {
          repo: 'demo',
          steps: [{ goto: '/' }, { click: { text: '按钮' } }, { expect_text: '点到了' }],
        },
        distDir: dist,
        envUrl: `http://127.0.0.1:${(site.address() as net.AddressInfo).port}/`,
        assetUrlPatterns: ['/app/'],
        outDir: path.join(dir, 'shots'),
        prefix: 'head',
      });
      expect(r.passed, JSON.stringify(r)).toBe(true);
    } finally {
      site.close();
    }
  });

  it('two workspaces at once: each its own cache and temp files, never the other’s', async () => {
    const of = (ws: string): Mount => {
      const host = path.join(workspaceCaches(dir, ws).deps, 'k1');
      fs.mkdirSync(host, { recursive: true });
      fs.writeFileSync(path.join(host, 'pkg.txt'), ws);
      return { host, container: '/deps/k1', env: 'CC_DEPS', readonly: true };
    };
    const [a, b] = [of('ws-a'), of('ws-b')];
    const run = (own: Mount, theirs: Mount, n: number) =>
      sandbox().run(
        code(
          [own],
          [
            `echo ${n} > "$TMPDIR/r.log"; sleep 1; cat "$TMPDIR/r.log"`,
            'cat "$CC_DEPS/pkg.txt"; echo',
            probe('other', `cat ${slash(theirs.host)}/pkg.txt`),
          ],
        ),
      );
    const [ra, rb] = await Promise.all([run(a, b, 1), run(b, a, 2)]);
    expect([ra.ok, rb.ok], JSON.stringify([ra, rb])).toEqual([true, true]);
    expect(ra.output.trim().split(/\r?\n/)).toEqual(['1', 'ws-a', 'other=no']);
    expect(rb.output.trim().split(/\r?\n/)).toEqual(['2', 'ws-b', 'other=no']);
  });

  it('memory and processes stop at the limits', async () => {
    const big =
      'node -e "const a=[];for(let i=0;i<12;i++)a.push(Buffer.alloc(50*1024*1024,1));console.log(\'took all\')"';
    const small = await sandbox().run({ ...code([], [big]), limits: { memory: '400m' } });
    expect(small.ok).toBe(false);
    expect(small.output).not.toContain('took all');
    const enough = await sandbox().run(code([], [big]));
    expect(enough.output).toContain('took all');

    // Node throws when Windows refuses a process for the limit
    const many = `node -e "const {spawn}=require('node:child_process');let ok=0;for(let i=0;i<12;i++)try{spawn(process.execPath,['-e','setTimeout(()=>{},9000)'],{stdio:'ignore'}).on('error',()=>{});ok++}catch{}console.log('started '+ok);process.exit()"`;
    const few = await sandbox().run({ ...code([], [many]), limits: { pids: 6 } });
    const started = Number(/started (\d+)/.exec(few.output)?.[1]);
    expect(started, few.output).toBeGreaterThan(0);
    expect(started).toBeLessThan(6);
  });

  it('ends whole: on timeout, and with an executor that is killed', async () => {
    const pids = path.join(work, 'pids');
    fs.mkdirSync(pids);
    const stay = `node -e "require('node:fs').writeFileSync(process.argv[1]+'/'+process.pid,'');setTimeout(()=>{},600000)" "$CC_WORK/pids"`;
    const script = [`${stay} &`, stay];
    const ours = () => fs.readdirSync(pids).map(Number);

    const r = await sandbox().run({
      ...code([workMount()], script),
      limits: { timeoutMs: 5000 },
    });
    expect(r.timedOut).toBe(true);
    expect(ours()).toHaveLength(2);
    await until('the timed-out run to end', () => !ours().some(alive));
    expect(registered()).toEqual([]);

    for (const f of fs.readdirSync(pids)) fs.rmSync(path.join(pids, f));
    // an executor of its own that is killed in the middle of a run
    const at = (f: string) => pathToFileURL(path.join(import.meta.dirname, '../src/sandbox', f));
    const executor = path.join(dir, 'executor.mjs');
    fs.writeFileSync(
      executor,
      `import { processSandbox } from ${JSON.stringify(at('process.ts'))};
import { OWNER_LABEL, ownOwner, ownerText } from ${JSON.stringify(at('orphans.ts'))};
const o = JSON.parse(process.argv[2]);
processSandbox(o.sandbox).start({ ...o.run, labels: { [OWNER_LABEL]: ownerText(ownOwner()) } });
setInterval(() => {}, 1000);
`,
    );
    const tsx = pathToFileURL(
      execFileSync(process.execPath, ['-p', "require.resolve('tsx')"], {
        cwd: path.join(import.meta.dirname, '..'),
        encoding: 'utf8',
      }).trim(),
    ).href;
    const child = spawn(
      process.execPath,
      [
        '--import',
        tsx,
        executor,
        JSON.stringify({
          sandbox: { root: root(), osSandbox: true, denyRead: [], shared: [] },
          run: code([workMount()], script),
        }),
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
    await until('its run to start', () => ours().length === 2, 40_000);
    expect(ours().every(alive)).toBe(true);
    const ended = new Promise((done) => child.once('exit', done));
    process.kill(child.pid!, 'SIGKILL');
    await ended;
    await until('its run to end with it', () => !ours().some(alive), 5000);
    // what it could not clear itself, the next executor does
    expect(registered()).toHaveLength(1);
    expect(sandbox().sweepOrphans()).toBe(1);
    expect(fs.readdirSync(root())).toEqual([]);
    expect(registered()).toEqual([]);
  });

  it('a file somebody else holds: waited for, and a run ends all the same', async () => {
    /** opens `f` for `ms`, letting nobody else at it; resolves once it is open */
    const hold = async (f: string, ms: number) => {
      const p = spawn('powershell.exe', [
        '-NoProfile',
        '-Command',
        `$s=[IO.File]::Open('${f}','Open','Read','None'); 'held'; Start-Sleep -Milliseconds ${ms}; $s.Close()`,
      ]);
      const ended = new Promise((done) => p.once('exit', done));
      await new Promise((held) => p.stdout.once('data', held));
      return { ended };
    };
    const held = path.join(dir, 'held');
    fs.mkdirSync(held);
    fs.writeFileSync(path.join(held, 'a.txt'), '');
    await hold(path.join(held, 'a.txt'), 700);
    remove(held);
    expect(fs.existsSync(held)).toBe(false);

    const s = sandbox();
    const c = s.start({
      ...code([workMount()], ['read line; echo "$line"']),
      labels: { t: 'held' },
    });
    const at = path.join(root(), c.name, 'drives.json');
    await until('the run to start', () => fs.existsSync(at));
    const { ended } = await hold(at, 5000);
    c.child.stdin.write('hello\n');
    expect((await c.done).ok).toBe(true);
    // its directory is still there, and so is what tells a later sweep of it
    expect(fs.existsSync(path.join(root(), `${c.name}.json`))).toBe(true);
    expect(fs.existsSync(path.join(root(), `${c.name}.launch`))).toBe(false);
    await ended;
    await until('the holder to let go', () => s.killLabeled('t', 'held') === 1, 10_000);
    expect(fs.readdirSync(root())).toEqual([]);
  });

  it('a long-running run talks over stdin, and leaves files where the host finds them', async () => {
    const out = path.join(dir, 'round', 'out');
    fs.mkdirSync(out);
    const s = sandbox();
    const c = s.start(
      code(
        [{ host: out, container: OUT.container, env: OUT.env }],
        ['read line; echo "got $line"; echo "$line" > "$CC_OUT/line.txt"'],
      ),
    );
    let said = '';
    c.child.stdout.on('data', (d: Buffer) => (said += d.toString()));
    c.child.stdin.write('hello\n');
    expect((await c.done).ok).toBe(true);
    expect(said.trim()).toBe('got hello');
    expect(fs.readFileSync(path.join(out, 'line.txt'), 'utf8').trim()).toBe('hello');
    expect(c.name).toMatch(/^cc-proc-/);
  });
});
