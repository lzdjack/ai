// Plugin services the executor runs for its workspace (docs/06 §12.6 第 4 条, M3t). The server lists them
// with every heartbeat; one it lists anew comes with the author's deployment notes and the workspace's
// values for its environment, sealed to this executor's bot_exec key. The executor starts it on its own
// loopback — an npm package with npx, an executable it downloads, or a container image — keeps it up,
// reports how it is doing with the next heartbeat, and passes the server's calls to it (tunnel.ts).
// Under 数据加密 the values and a call's credentials come sealed to the workspace key: opened here
// (sealed.ts), and an answer that carries a credential goes back sealed to it.
// Nothing listens anywhere but 127.0.0.1: the platform reaches the service only through the tunnel.
//
// A service runs as a process of the executor's user with a clean environment: PATH, its own HOME and
// the variables of its notes, PORT among them; an image runs in Docker with its port published on
// loopback only. A service that exits or never answers on its port is failed, and started again later.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  PLUGIN_BODY_LIMIT,
  PLUGIN_HEADERS,
  SEAL_ANSWER,
  deployRunOf,
  hasSealed,
  type RunnerPluginSpec,
  type RunnerPluginState,
} from '@cloudcraft/core-protocol';
import type { SealedOpener } from './sealed.ts';
import type { PluginCall, PluginReply } from './tunnel.ts';

/** how long a service may take to answer on its port (npx may download it first) */
const READY_MS = 180_000;
/** how long one call may take */
const CALL_MS = 120_000;
/** an executable downloaded at most this large */
const FILE_LIMIT = 512 * 1024 * 1024;
/** a failed service is started again after this, doubling up to RETRY_MAX_MS */
const RETRY_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;

type Deploy = NonNullable<RunnerPluginSpec['deploy']>;

interface Running {
  moduleId: string;
  revision: string;
  deploy: Deploy;
  /** its environment, opened once it came: a restart needs no key that may have been replaced since */
  values: Record<string, string>;
  state: RunnerPluginState['state'];
  error?: string;
  child: ChildProcess | null;
  /** the container of an image */
  container: string | null;
  /** set once it is to stop: an exit after that is not a failure */
  stopping: boolean;
  retryAt: number;
  failures: number;
  /** the last lines it wrote, for why it failed */
  tail: string;
}

export interface PluginHostOptions {
  /** where services keep their homes and downloads */
  dir: string;
  /** opens the environment and sealed credentials in calls, with this executor's keys */
  sealed: SealedOpener;
  runnerId: string;
  /** npm registry for npx; default npm's own */
  registry?: string;
  log: (m: string) => void;
}

export function pluginHost(o: PluginHostOptions) {
  const running = new Map<string, Running>();
  /** environments being opened, by module and revision */
  const opening = new Set<string>();
  /** the revision of each service the server listed last */
  const listed = new Map<string, string>();
  const tagOf = (moduleId: string) =>
    `cc-plugin-${o.runnerId.slice(0, 8)}-${moduleId.replace(/[^a-zA-Z0-9_.-]/g, '-')}`.slice(0, 63);

  const fail = (r: Running, why: string) => {
    if (r.stopping || r.state === 'failed') return;
    r.state = 'failed';
    r.failures += 1;
    const said = lastLine(r.tail);
    r.error = `${why}${said ? `: ${said}` : ''}`.slice(0, 300);
    r.retryAt = Date.now() + Math.min(RETRY_MS * 2 ** (r.failures - 1), RETRY_MAX_MS);
    o.log(`plugin ${r.moduleId}: ${r.error}`);
    void halt(r);
  };

  /** stops under way, so that the host's own stop waits for them too */
  const halting = new Set<Promise<void>>();
  function halt(r: Running) {
    const p = (async () => {
      const child = r.child;
      r.child = null;
      // the container first: its process may not heed a signal passed on by the docker client
      if (r.container) await docker(['rm', '-f', r.container]).catch(() => {});
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((done) => child.once('exit', done));
        child.kill('SIGTERM');
        const t = setTimeout(() => child.kill('SIGKILL'), 5000);
        await exited;
        clearTimeout(t);
      }
    })();
    halting.add(p);
    return p.finally(() => halting.delete(p));
  }

  async function start(r: Running) {
    const home = path.join(o.dir, tagOf(r.moduleId));
    fs.mkdirSync(path.join(home, 'home'), { recursive: true });
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: path.join(home, 'home'),
      LANG: 'C.UTF-8',
      PORT: String(r.deploy.port),
      ...r.values,
    };
    if (!(await portFree(r.deploy.port))) throw new Error(`port ${r.deploy.port} is in use`);
    const kind = deployRunOf(r.deploy.run);
    let child: ChildProcess;
    if (kind === 'image') {
      r.container = tagOf(r.moduleId);
      await docker(['rm', '-f', r.container]).catch(() => {});
      // fetched before the wait for its port starts: a large image may take longer than that
      await docker(['image', 'inspect', r.deploy.run]).catch(() => docker(['pull', r.deploy.run]));
      // values by name only: the docker client hands them over from its own environment, never in argv
      child = spawn(
        'docker',
        [
          'run',
          '--rm',
          '--init',
          '--name',
          r.container,
          '--label',
          `cloudcraft.runner=${o.runnerId}`,
          '-p',
          `127.0.0.1:${r.deploy.port}:${r.deploy.port}`,
          ...Object.keys(env)
            .filter((k) => k !== 'PATH' && k !== 'HOME')
            .flatMap((k) => ['-e', k]),
          r.deploy.run,
        ],
        { env: { ...process.env, ...env, PATH: process.env.PATH, HOME: process.env.HOME } },
      );
    } else if (kind === 'npm') {
      const pkg = r.deploy.run.replace(/^npm:/, '');
      child = spawn('npx', ['--yes', pkg], {
        cwd: home,
        env: { ...env, ...(o.registry ? { npm_config_registry: o.registry } : {}) },
      });
    } else {
      const file = path.join(home, `service-${r.revision}`);
      if (!fs.existsSync(file)) await download(r.deploy.run, file);
      child = spawn(file, [], { cwd: home, env });
    }
    r.child = child;
    const keep = (b: Buffer) => (r.tail = (r.tail + b.toString()).slice(-2000));
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.once('error', (e) => fail(r, e.message));
    child.once('exit', (code, signal) => fail(r, `exited (${code ?? signal})`));
    const end = Date.now() + READY_MS;
    while (r.child === child && !r.stopping) {
      if (await answers(r.deploy.port)) {
        r.state = 'running';
        r.failures = 0;
        delete r.error;
        o.log(`plugin ${r.moduleId}: running on 127.0.0.1:${r.deploy.port}`);
        return;
      }
      if (Date.now() > end) return fail(r, 'never answered on its port');
      await new Promise((done) => setTimeout(done, 500));
    }
  }

  /** Starts it in place of `before`, which lets go of its port first; listed as starting at once. */
  function launch(
    moduleId: string,
    revision: string,
    deploy: Deploy,
    values: Running['values'],
    before?: Running,
  ) {
    const r: Running = {
      moduleId,
      revision,
      deploy,
      values,
      state: 'starting',
      child: null,
      container: null,
      stopping: false,
      retryAt: 0,
      failures: running.get(moduleId)?.failures ?? 0,
      tail: '',
    };
    running.set(moduleId, r);
    void (before ? stop(before) : Promise.resolve())
      .then(() => (r.stopping ? undefined : start(r)))
      .catch((e: unknown) => fail(r, e instanceof Error ? e.message : String(e)));
  }

  async function stop(r: Running) {
    r.stopping = true;
    if (running.get(r.moduleId) === r) running.delete(r.moduleId);
    await halt(r);
  }

  return {
    /** The services the server listed with a heartbeat: new ones start, gone ones stop. */
    apply(specs: RunnerPluginSpec[]) {
      const wanted = new Map(specs.map((s) => [s.module_id, s]));
      listed.clear();
      for (const s of specs) listed.set(s.module_id, s.revision);
      for (const r of [...running.values()]) if (!wanted.has(r.moduleId)) void stop(r);
      for (const s of specs) {
        const r = running.get(s.module_id);
        if (s.deploy && (!r || r.revision !== s.revision)) {
          const tag = `${s.module_id}@${s.revision}`;
          if (opening.has(tag)) continue;
          opening.add(tag);
          const deploy = s.deploy;
          void (deploy.env ? o.sealed.opened(deploy.env) : Promise.resolve({ env: {} }))
            .then((p) => {
              // listed again with another revision, or no longer, while it was being opened
              if (listed.get(s.module_id) === s.revision)
                launch(
                  s.module_id,
                  s.revision,
                  deploy,
                  (p.env ?? {}) as Running['values'],
                  running.get(s.module_id),
                );
            })
            .catch(() => o.log(`plugin ${s.module_id}: its environment could not be opened`))
            .finally(() => opening.delete(tag));
        } else if (r?.state === 'failed' && Date.now() >= r.retryAt)
          launch(r.moduleId, r.revision, r.deploy, r.values, r);
      }
    },
    /** how each is doing, for the heartbeat */
    states(): RunnerPluginState[] {
      return [...running.values()].map((r) => ({
        module_id: r.moduleId,
        revision: r.revision,
        state: r.state,
        ...(r.error ? { error: r.error } : {}),
      }));
    },
    /** A call from the server, passed to the service on loopback. */
    async call(c: PluginCall): Promise<PluginReply> {
      const rpc = c.method === 'POST' ? rpcOf(c.body) : null;
      const sealAnswer = rpc?.params?._meta?.[SEAL_ANSWER] === true;
      if (rpc && hasSealed(rpc.params)) {
        try {
          rpc.params = (await o.sealed.unseal(rpc.params)) as typeof rpc.params;
        } catch (e) {
          return refused(rpc.id, (e as Error).message);
        }
        c = { ...c, body: Buffer.from(JSON.stringify(rpc)) };
      }
      const reply = await passOn(c);
      return sealAnswer && rpc ? sealed(reply, rpc.id) : reply;
    },
    async stop() {
      await Promise.all([...[...running.values()].map(stop), ...halting]);
    },
  };

  async function passOn(c: PluginCall): Promise<PluginReply> {
    const r = running.get(c.moduleId);
    if (r?.state !== 'running')
      return {
        status: 503,
        headers: { 'content-type': 'text/plain' },
        body: Buffer.from('this plugin service is not running here'),
      };
    const headers = Object.fromEntries(
      Object.entries(c.headers).filter(([k]) =>
        (PLUGIN_HEADERS as readonly string[]).includes(k.toLowerCase()),
      ),
    );
    const res = await fetch(`http://127.0.0.1:${r.deploy.port}${c.path}`, {
      method: c.method,
      headers,
      ...(c.method === 'POST' ? { body: new Uint8Array(c.body) } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(CALL_MS),
    });
    const back: Record<string, string> = {};
    for (const k of ['content-type', 'mcp-session-id']) {
      const v = res.headers.get(k);
      if (v) back[k] = v;
    }
    return { status: res.status, headers: back, body: await bodyOf(res) };
  }

  /**
   * The answer with its structured content sealed to the workspace key and its text dropped: it
   * carries a credential (a connector service's code.git_auth), which the platform must not read.
   */
  async function sealed(reply: PluginReply, id: unknown): Promise<PluginReply> {
    const v = rpcAnswer(reply.body.toString('utf8'), id) as {
      result?: { structuredContent?: unknown; isError?: unknown };
    } | null;
    const data = v?.result?.structuredContent;
    if (!v?.result || v.result.isError === true || !data || typeof data !== 'object') return reply;
    let answer;
    try {
      answer = await o.sealed.sealToWorkspace(data as Record<string, unknown>);
    } catch (e) {
      return refused(id, (e as Error).message);
    }
    return json({ ...v, result: { content: [], structuredContent: answer } });
  }
}

type Rpc = { id?: unknown; params?: { _meta?: Record<string, unknown> } };
function rpcOf(body: Buffer): Rpc | null {
  try {
    const v = JSON.parse(body.toString('utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rpc) : null;
  } catch {
    return null; // not JSON: passed on as it is
  }
}

const json = (v: unknown): PluginReply => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: Buffer.from(JSON.stringify(v)),
});

/** A tool error the core reads as the service's own words. */
const refused = (id: unknown, why: string) =>
  json({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: why }] } });

/** The JSON-RPC answer to `id` in a JSON body or in an event of a stream. */
function rpcAnswer(text: string, id: unknown): Record<string, unknown> | null {
  const mine = (s: string) => {
    try {
      const v = JSON.parse(s) as Record<string, unknown> | Record<string, unknown>[];
      return (Array.isArray(v) ? v : [v]).find((x) => x?.id === id) ?? null;
    } catch {
      return null;
    }
  };
  const whole = mine(text);
  if (whole) return whole;
  for (const e of text.split(/\r?\n\r?\n/)) {
    const data = e
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trimStart())
      .join('\n');
    const hit = data && mine(data);
    if (hit) return hit;
  }
  return null;
}

/**
 * The answer's body. A stream (text/event-stream) may stay open after the reply, so it is read only
 * until an event carries a JSON-RPC answer, as the core's MCP client reads it.
 */
async function bodyOf(res: Response): Promise<Buffer> {
  const stream = (res.headers.get('content-type') ?? '').includes('text/event-stream');
  const chunks: Buffer[] = [];
  let size = 0;
  let text = '';
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > PLUGIN_BODY_LIMIT) throw new Error('the answer is too large');
      chunks.push(Buffer.from(value));
      if (!stream) continue;
      text += Buffer.from(value).toString('utf8');
      if (answered(text)) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

/** whether the events so far hold a JSON-RPC answer (one with an id and a result or an error) */
function answered(text: string) {
  for (const e of text.split(/\r?\n\r?\n/).slice(0, -1)) {
    const data = e
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trimStart())
      .join('\n');
    try {
      const v = JSON.parse(data) as { id?: unknown; result?: unknown; error?: unknown };
      if (v && v.id !== undefined && ('result' in v || 'error' in v)) return true;
    } catch {
      // not JSON: keep reading
    }
  }
  return false;
}

/**
 * Whether the service answers HTTP on its port, whatever the status. A TCP connection alone does not
 * tell: docker's port forwarding takes it before the service in the container listens.
 */
const answers = async (port: number) => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
};

const portFree = (port: number) =>
  new Promise<boolean>((done) => {
    const s = net.createServer();
    s.once('error', () => done(false));
    s.listen(port, '127.0.0.1', () => s.close(() => done(true)));
  });

/** One docker command; failing, with the last thing it said. */
function docker(args: string[]) {
  return new Promise<void>((done, fail) => {
    const p = spawn('docker', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    p.stderr.on('data', (b: Buffer) => (said = (said + b.toString()).slice(-2000)));
    p.once('error', fail);
    p.once('exit', (code) =>
      code === 0 ? done() : fail(new Error(`docker ${args[0]}: ${lastLine(said) || code}`)),
    );
  });
}

/** the last line worth showing of what a process said (docker ends with a pointer to its help) */
const lastLine = (text: string) =>
  text
    .trim()
    .split('\n')
    .filter((l) => l.trim() && !/--help/.test(l))
    .at(-1)
    ?.trim() ?? '';

async function download(url: string, file: string) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(READY_MS) });
  if (!res.ok || !res.body) throw new Error(`download: HTTP ${res.status}`);
  if (Number(res.headers.get('content-length') ?? 0) > FILE_LIMIT)
    throw new Error('download: too large');
  const part = `${file}.part`;
  let size = 0;
  const body = Readable.fromWeb(res.body as never).on('data', (c: Buffer) => {
    size += c.length;
    if (size > FILE_LIMIT) body.destroy(new Error('download: too large'));
  });
  await pipeline(body, fs.createWriteStream(part, { mode: 0o700 }));
  fs.renameSync(part, file);
}
