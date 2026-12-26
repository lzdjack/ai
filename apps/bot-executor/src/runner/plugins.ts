// Plugin services the executor runs for its workspace (docs/06 §12.6 第 4 条, M3t). The server lists them
// with every heartbeat; one it lists anew comes with the author's deployment notes and the workspace's
// values for its environment, sealed to this executor's bot_exec key. The executor starts it on its own
// loopback — an npm package with npx, an executable it downloads, or a container image — keeps it up,
// reports how it is doing with the next heartbeat, and passes the server's calls to it (tunnel.ts).
// Under 数据加密 the values and a call's credentials come sealed to the workspace key: opened here
// (sealed.ts), and an answer that carries a credential goes back sealed to it.
// Nothing listens anywhere but 127.0.0.1: the platform reaches the service only through the tunnel.
//
// Each service is kept apart from the executor and from the other services (06 §16.13, AC4d-3b): it
// cannot read the executor's keys, and reaches only the hosts its notes declare, through its own
// egress (plugin-egress.ts).
// - In a container — always for an image, and for an npm package or executable where the executor's
//   steps run in containers (npx and the executable in the code image): on its own --internal
//   network, whose only other member is a relay (infra/sandbox/egress-relay.mjs) that forwards its
//   proxy port to its egress and publishes its service port on this machine's loopback. On Linux's own
//   Docker a container cannot reach the host's loopback, so the egress is also put on a Unix socket in
//   a directory of its own, mounted into the relay alone; containers run as the executor's user there,
//   which can reach that socket (@cloudcraft/egress-net, as the server computers' relays do).
// - Under macOS sandbox-exec where the executor's steps do (process_sandboxed): the user's keys, the
//   executor's identity and the other services' homes unreadable, writes only in its own home, and
//   network out to its egress's port only.
// - On Windows in an AppContainer, where the steps run in one: only its own home and the tools, no
//   network at all; its proxy and its port are brought to it over pipes (sandbox/windows-channel.ts).
// - An executor that isolates nothing (process without the system's sandbox) starts no npm package or
//   executable: it fails, saying so.
// Its environment is clean: the variables of its notes, PORT among them, and the proxy variables. A
// service that exits or never answers on its port is failed, and started again later.
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  PLUGIN_BODY_LIMIT,
  PLUGIN_HEADERS,
  SEAL_ANSWER,
  deployRunOf,
  hasSealed,
  type IsolationTier,
  type RunnerPluginSpec,
  type RunnerPluginState,
} from '@cloudcraft/core-protocol';
import {
  containerUser,
  docker,
  egressRelayArgs,
  ensureSandboxImage,
  nativeLinuxDocker,
} from '@cloudcraft/docker-sandbox';
import { hostSockets, type HostSockets } from '@cloudcraft/egress-net';
import { HOME_SECRETS, seatbeltProfile, windowsRun } from '../sandbox/process.ts';
import { sh } from '../sandbox/sandbox.ts';
import { deleteContainer } from '../sandbox/windows-api.ts';
import { wayIn, wayOut, type Channel } from '../sandbox/windows-channel.ts';
import { RELAY_PORT } from '../sandbox/windows.ts';
import { pluginEgress, type PluginEgress } from './plugin-egress.ts';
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
/** why a service failed is at most this long (RunnerPluginState.error) */
const ERROR_LIMIT = 300;
/** what a service wrote just before it exited may take this long to arrive */
const LAST_WORDS_MS = 1000;
/** the relay's port for the service's proxy, on its internal network (another when the service has it) */
const PROXY_PORT = 3128;
/** where the relay sees the directory holding the socket to its egress, and the socket's name */
const EGRESS_DIR = '/run/cc-egress';
const EGRESS_SOCKET = 'egress.sock';
/** the relay's name on a service's internal network */
const RELAY = 'cc-relay';
/** the service's name on its internal network */
const SERVICE = 'cc-plugin';
/** npm's own registry, which npx downloads from unless the executor names another */
const NPM_REGISTRY = 'https://registry.npmjs.org/';

const WINDOWS = process.platform === 'win32';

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
  /** its container, the relay's and their network; on Linux's own Docker, the socket to its egress */
  docker: {
    container: string;
    relay: string;
    network: string;
    socket?: HostSockets;
  } | null;
  egress: PluginEgress | null;
  /** in an AppContainer: its name, and the pipes to it */
  container: { name: string; channels: Channel[] } | null;
  /** the loopback port it answers on here: its own, or the one that leads into its AppContainer */
  port: number;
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
  /** how the executor's steps are isolated: a service is kept apart at least as well */
  isolation: IsolationTier;
  /** infra/sandbox: the code image's Dockerfile and egress-relay.mjs */
  contextDir: string;
  /** under sandbox-exec: what a service must not read besides the user's keys (the executor's identity, …) */
  denyRead: string[];
  /** under sandbox-exec: directories shared on this machine, read by a service only where they are its own */
  shared: string[];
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
    const said = lastLines(r.tail, ERROR_LIMIT - why.length - 2);
    r.error = `${why}${said ? `: ${said}` : ''}`.slice(0, ERROR_LIMIT);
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
      const d = r.docker;
      r.docker = null;
      if (d) {
        await docker(['rm', '-f', d.container, d.relay]).catch(() => {});
        await docker(['network', 'rm', d.network]).catch(() => {});
        await d.socket?.close();
      }
      const egress = r.egress;
      r.egress = null;
      await egress?.close();
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((done) => child.once('exit', done));
        child.kill('SIGTERM');
        const t = setTimeout(() => child.kill('SIGKILL'), 5000);
        await exited;
        clearTimeout(t);
      }
      const c = r.container;
      r.container = null;
      if (c) {
        for (const x of c.channels) x.close();
        deleteContainer(c.name);
      }
    })();
    halting.add(p);
    return p.finally(() => halting.delete(p));
  }

  async function start(r: Running) {
    const home = path.join(o.dir, tagOf(r.moduleId));
    fs.mkdirSync(path.join(home, 'home'), { recursive: true });
    const kind = deployRunOf(r.deploy.run);
    const contained = kind === 'image' || o.isolation === 'container';
    if (!contained && o.isolation !== 'process_sandboxed')
      throw new Error(
        "this executor isolates nothing (no containers, no sandbox of the system's): it starts no plugin service but an image",
      );
    if (!(await portFree(r.deploy.port))) throw new Error(`port ${r.deploy.port} is in use`);
    const registry = o.registry ?? NPM_REGISTRY;
    r.egress = await pluginEgress({
      name: r.moduleId,
      hosts: r.deploy.hosts,
      whileStarting: kind === 'npm' ? [hostOf(registry)] : [],
      log: o.log,
    });
    // Windows starts a program by its name's ending; a script goes through sh, which reads its first line
    const file = path.join(home, `service-${r.revision}${WINDOWS ? '.exe' : ''}`);
    if (kind === 'file' && !fs.existsSync(file)) await download(r.deploy.run, file);
    const child = contained
      ? await inContainer(r, kind, file, registry, r.egress.port)
      : WINDOWS
        ? await inAppContainer(r, kind, home, file, registry, r.egress.port)
        : sandboxed(r, kind, home, file, registry, r.egress.port);
    r.child = child;
    const keep = (b: Buffer) => (r.tail = (r.tail + b.toString()).slice(-2000));
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.once('error', (e) => fail(r, e.message));
    child.once('exit', (code, signal) => {
      const gone = () => {
        clearTimeout(t);
        if (r.child === child) fail(r, `exited (${code ?? signal})`);
      };
      // closed once all it wrote is read; a process it left behind may keep that from happening
      const t = setTimeout(gone, LAST_WORDS_MS);
      child.once('close', gone);
    });
    const end = Date.now() + READY_MS;
    while (r.child === child && !r.stopping) {
      if (await answers(r.port)) {
        r.state = 'running';
        r.egress?.started();
        r.failures = 0;
        delete r.error;
        o.log(`plugin ${r.moduleId}: running on 127.0.0.1:${r.port}`);
        return;
      }
      if (Date.now() > end) return fail(r, 'never answered on its port');
      await new Promise((done) => setTimeout(done, 500));
    }
  }

  /** the variables that send a service's traffic to its proxy */
  const proxied = (proxy: string): Record<string, string> => ({
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    npm_config_proxy: proxy,
    npm_config_https_proxy: proxy,
    NODE_USE_ENV_PROXY: '1',
  });

  /** On its own --internal network; the relay publishes its port on loopback and forwards its proxy. */
  async function inContainer(
    r: Running,
    kind: 'npm' | 'file' | 'image',
    file: string,
    registry: string,
    egressPort: number,
  ): Promise<ChildProcess> {
    const tag = tagOf(r.moduleId);
    const d: NonNullable<Running['docker']> = {
      container: tag,
      relay: `${tag.slice(0, 57)}-relay`,
      network: `${tag.slice(0, 59)}-net`,
    };
    const label = `cloudcraft.runner=${o.runnerId}`;
    const port = r.deploy.port;
    const proxyPort = port === PROXY_PORT ? PROXY_PORT + 1 : PROXY_PORT;
    await docker(['rm', '-f', d.container, d.relay]).catch(() => {});
    await docker(['network', 'rm', d.network]).catch(() => {});
    r.docker = d;
    const native = nativeLinuxDocker();
    const user = containerUser(native);
    const [uid, gid] = user.split(':');
    if (native)
      d.socket = await hostSockets('cc-egress-', {
        [EGRESS_SOCKET]: { host: '127.0.0.1', port: egressPort },
      });
    const toEgress = d.socket
      ? `unix:${EGRESS_DIR}/${EGRESS_SOCKET}`
      : `host.docker.internal:${egressPort}`;
    const code = (await ensureSandboxImage(o.contextDir)).tag;
    // fetched before the wait for its port starts: a large image may take longer than that
    if (kind === 'image')
      await docker(['image', 'inspect', r.deploy.run]).catch(() => docker(['pull', r.deploy.run]));
    await docker(['network', 'create', '--internal', '--label', label, d.network]);
    await docker(
      egressRelayArgs({
        name: d.relay,
        contextDir: o.contextDir,
        image: code,
        user,
        forwards: `${proxyPort}=${toEgress},${port}=${SERVICE}:${port}`,
        place: [
          '--network=bridge',
          ...(d.socket
            ? [`--volume=${d.socket.dir}:${EGRESS_DIR}:ro`]
            : ['--add-host=host.docker.internal:host-gateway']),
          '-p',
          `127.0.0.1:${port}:${port}`,
          '--label',
          label,
        ],
      }),
    );
    await docker(['network', 'connect', '--alias', RELAY, d.network, d.relay]);
    const env: Record<string, string> = {
      PORT: String(port),
      ...r.values,
      ...proxied(`http://${RELAY}:${proxyPort}`),
      ...(kind === 'npm' ? { npm_config_registry: registry } : {}),
    };
    const own =
      kind === 'image'
        ? // the author's image, as it is built to run; only raw sockets are taken away
          ['--cap-drop=NET_RAW']
        : [
            `--user=${user}`,
            '--cap-drop=ALL',
            '--read-only',
            '--tmpfs=/tmp',
            `--tmpfs=/home/node:uid=${uid},gid=${gid}`,
            '--workdir=/home/node',
            '--env',
            'HOME=/home/node',
            ...(kind === 'file' ? [`--volume=${file}:/plugin/service:ro`] : []),
          ];
    const command =
      kind === 'image'
        ? [r.deploy.run]
        : kind === 'npm'
          ? [code, 'npx', '--yes', r.deploy.run.replace(/^npm:/, '')]
          : [code, '/plugin/service'];
    // values by name only: the docker client hands them over from its own environment, never in argv
    return spawn(
      'docker',
      [
        'run',
        '--rm',
        '--init',
        '--name',
        d.container,
        `--network=${d.network}`,
        '--network-alias',
        SERVICE,
        '--label',
        label,
        '--security-opt=no-new-privileges',
        ...own,
        ...Object.keys(env).flatMap((k) => ['-e', k]),
        ...command,
      ],
      { env: { ...process.env, ...env } },
    );
  }

  /** A process under sandbox-exec (macOS): its own home only, and out to its proxy only. */
  function sandboxed(
    r: Running,
    kind: 'npm' | 'file' | 'image',
    home: string,
    file: string,
    registry: string,
    egressPort: number,
  ): ChildProcess {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: path.join(home, 'home'),
      TMPDIR: path.join(home, 'home'),
      LANG: 'C.UTF-8',
      PORT: String(r.deploy.port),
      ...r.values,
      ...proxied(`http://127.0.0.1:${egressPort}`),
      ...(kind === 'npm' ? { npm_config_registry: registry } : {}),
    };
    const profile = seatbeltProfile({
      denyRead: [...HOME_SECRETS.map((x) => path.join(os.homedir(), x)), ...o.denyRead],
      // the other services' homes too
      shared: [...o.shared, o.dir],
      own: [home],
      writable: [home],
      readonly: [],
      network: `localhost:${egressPort}`,
    });
    const argv = kind === 'npm' ? ['npx', '--yes', r.deploy.run.replace(/^npm:/, '')] : [file];
    return spawn('sandbox-exec', ['-p', profile, ...argv], { cwd: home, env });
  }

  /** In an AppContainer of its own (Windows): its home on a drive of its own, joined to it by pipes only. */
  async function inAppContainer(
    r: Running,
    kind: 'npm' | 'file' | 'image',
    home: string,
    file: string,
    registry: string,
    egressPort: number,
  ): Promise<ChildProcess> {
    const name = tagOf(r.moduleId);
    // one an executor that was killed left
    deleteContainer(name);
    r.container = { name, channels: [] };
    const tag = `${name}-${crypto.randomBytes(6).toString('hex')}`;
    const out = await wayOut(`${tag}-out`, egressPort);
    r.container.channels.push(out);
    const serve = await wayIn(`${tag}-in`);
    r.container.channels.push(serve);
    r.port = serve.port;
    // told to stop meanwhile: its stop did not see these yet
    if (r.stopping) {
      await halt(r);
      throw new Error('stopped while starting');
    }
    const launchFile = path.join(o.dir, `${name}.launch`);
    const { argv, env } = windowsRun({
      name,
      runDir: home,
      launchFile,
      mounts: [],
      contained: true,
      script:
        kind === 'npm'
          ? `exec npx --yes ${sh(r.deploy.run.replace(/^npm:/, ''))}`
          : `exec ./${path.basename(file)}`,
      cwd: home,
      env: () => ({
        PORT: String(r.deploy.port),
        ...r.values,
        ...proxied(`http://127.0.0.1:${RELAY_PORT}`),
        ...(kind === 'npm' ? { npm_config_registry: registry } : {}),
      }),
      limits: null,
      channel: { out: out.end, serve: { ...serve.end, port: r.deploy.port } },
    });
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: o.dir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // the service's values are in it
    child.once('exit', () => fs.rmSync(launchFile, { force: true }));
    return child;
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
      docker: null,
      egress: null,
      container: null,
      port: deploy.port,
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
    const res = await fetch(`http://127.0.0.1:${r.port}${c.path}`, {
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

const hostOf = (url: string) => {
  const u = new URL(url);
  return u.port ? `${u.hostname}:${u.port}` : u.hostname;
};

const portFree = (port: number) =>
  new Promise<boolean>((done) => {
    const s = net.createServer();
    s.once('error', () => done(false));
    s.listen(port, '127.0.0.1', () => s.close(() => done(true)));
  });

/** One docker command; failing, with the last thing it said. */
/**
 * Lines that end what a failed process said and never say why: docker's pointer to its help, npm's
 * notices, its bare codes and its pointer to its log, node's stack and version.
 */
const NOT_WHY =
  /--help|^npm (notice|error|ERR!)( \S+)?$|^npm notice |A complete log of this run|^at .+:\d+\)?$|^Node\.js v|^\^+$/;

/** the last lines worth showing of what a process said, as many as fit */
const lastLines = (text: string, limit: number) => {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const why = lines.filter((l) => !NOT_WHY.test(l));
  let said = '';
  // nothing but such lines: better than nothing
  for (const l of (why.length ? why : lines).reverse()) {
    if (said && l.length + 3 + said.length > limit) break;
    said = said ? `${l} | ${said}` : l;
  }
  return said;
};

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
  // readable by a container's user too; the other services cannot read it (their sandboxes deny o.dir)
  await pipeline(body, fs.createWriteStream(part, { mode: 0o755 }));
  fs.renameSync(part, file);
}
