// The executor's end of the control tunnel (docs/06 §5.3a): one outbound WebSocket to cc-app, opened
// on the first call and again after it drops, with the hello as its first frame. Calls are answered by
// id. When the runner's secret changes (rotation) the next call opens a tunnel with the new one.
// The server also sends calls to the plugin services this executor runs (M3t) as plugin_call frames;
// each is answered with plugin_reply frames.
import {
  RUNNER_CLOSE,
  RUNNER_FRAME_LIMIT,
  RUNNER_TUNNEL_PATH,
  pluginParts,
  type RunnerRpc,
  type TunnelEnvCall,
  type TunnelEnvMethod,
  type TunnelEnvReply,
  type TunnelPluginCall,
  type TunnelPluginReply,
  type TunnelReply,
} from '@cloudcraft/core-protocol';
import { RunnerApiError, type RunnerCredentials } from './transport.ts';

/** How long a call may wait for its answer. */
const CALL_MS = 60_000;
const CONNECT_MS = 15_000;

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: NodeJS.Timeout;
}

interface Open {
  ws: WebSocket;
  secret: string;
  ready: Promise<void>;
  /** calls on this tunnel waiting for their answer */
  pending: Map<number, Pending>;
}

/** A call to a plugin service the executor runs, as the server sent it. */
export interface PluginCall {
  moduleId: string;
  method: 'POST' | 'DELETE';
  path: string;
  headers: Record<string, string>;
  body: Buffer;
}
export interface PluginReply {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** 控制面下发的电脑操作（env.ensure / suspend / destroy / status，AC8c） */
export interface EnvCall {
  method: TunnelEnvMethod;
  params: Record<string, unknown>;
}

/** The server refused the tunnel: the runner was unbound, or its secret is not valid any more. */
const refused = (code: number) =>
  code === RUNNER_CLOSE.revoked
    ? new RunnerApiError(403, 'runner.revoked', 'this executor was unbound')
    : new RunnerApiError(401, 'runner.unauthorized', 'runner not recognised');

export function tunnelClient(
  server: string,
  o: {
    /** the server closed the tunnel for good (unbound, or the secret stopped working) */
    onRefused?: (e: RunnerApiError) => void;
    /** a call to one of the plugin services this executor runs */
    onPluginCall?: (call: PluginCall) => Promise<PluginReply>;
    /** 控制面下发的电脑操作（开、休眠、回收、查状态，AC8c） */
    onEnvCall?: (call: EnvCall) => Promise<unknown>;
  } = {},
) {
  const url = new URL(RUNNER_TUNNEL_PATH, server);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  let current: Open | null = null;
  let seq = 0;

  /** report: tell onRefused when the server refuses it (not for a probe) */
  function connect(creds: RunnerCredentials, report = true): Open {
    const ws = new WebSocket(url);
    const pending = new Map<number, Pending>();
    /** plugin calls whose parts are still coming, by id */
    const incoming = new Map<
      string,
      { got: string[]; count: number; head?: TunnelPluginCall['head'] }
    >();
    const reply = (id: string, r: PluginReply) => {
      const parts = pluginParts(r.body);
      parts.forEach((data, part) => {
        const frame: TunnelPluginReply = {
          op: 'plugin_reply',
          id,
          part,
          parts: parts.length,
          ...(part === 0 ? { head: { status: r.status, headers: r.headers } } : {}),
          data,
        };
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
      });
    };
    const pluginFrame = (f: TunnelPluginCall) => {
      const c = incoming.get(f.id) ?? { got: [], count: 0 };
      incoming.set(f.id, c);
      if (c.got[f.part] !== undefined) return;
      c.got[f.part] = f.data;
      c.head ??= f.head;
      if (++c.count < f.parts || !c.head) return;
      incoming.delete(f.id);
      const call: PluginCall = {
        moduleId: c.head.module_id,
        method: c.head.method as PluginCall['method'],
        path: c.head.path,
        headers: c.head.headers,
        body: Buffer.from(c.got.join(''), 'base64'),
      };
      const answer = o.onPluginCall
        ? o.onPluginCall(call)
        : Promise.reject(new Error('this executor runs no plugin services'));
      void answer.then(
        (r) => reply(f.id, r),
        (e: unknown) =>
          reply(f.id, {
            status: 502,
            headers: { 'content-type': 'text/plain' },
            body: Buffer.from(e instanceof Error ? e.message : String(e)),
          }),
      );
    };
    let welcomed = false;
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('tunnel: no answer to hello'));
        ws.close();
      }, CONNECT_MS);
      ws.addEventListener('open', () =>
        ws.send(JSON.stringify({ op: 'hello', runner_id: creds.runnerId, secret: creds.secret })),
      );
      ws.addEventListener('message', (ev) => {
        const frame = JSON.parse(String(ev.data)) as
          TunnelReply | { op: 'welcome' } | TunnelPluginCall | TunnelEnvCall;
        if ('op' in frame && frame.op === 'plugin_call') return pluginFrame(frame);
        if ('op' in frame && frame.op === 'env_call') {
          const sendEnv = (r: TunnelEnvReply) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(r));
          };
          const answer = o.onEnvCall
            ? o.onEnvCall({ method: frame.method, params: frame.params })
            : Promise.reject(new Error('this executor does not host computers'));
          void answer.then(
            (result) => sendEnv({ op: 'env_reply', id: frame.id, result }),
            (e: unknown) =>
              sendEnv({
                op: 'env_reply',
                id: frame.id,
                error: (e instanceof Error ? e.message : String(e)).slice(0, 2000),
              }),
          );
          return;
        }
        if ('op' in frame) {
          welcomed = true;
          clearTimeout(timer);
          resolve();
          return;
        }
        const p = pending.get(frame.id);
        if (!p) return;
        pending.delete(frame.id);
        clearTimeout(p.timer);
        if ('error' in frame)
          p.reject(new RunnerApiError(frame.error.status, frame.error.code, frame.error.message));
        else p.resolve(frame.result);
      });
      ws.addEventListener('close', (ev) => {
        clearTimeout(timer);
        if (current?.ws === ws) current = null;
        const byServer = ev.code === RUNNER_CLOSE.revoked || ev.code === RUNNER_CLOSE.unauthorized;
        const err = byServer ? refused(ev.code) : new Error(`tunnel closed (${ev.code})`);
        if (!welcomed) reject(err);
        for (const [id, p] of pending) {
          clearTimeout(p.timer);
          p.reject(err);
          pending.delete(id);
        }
        if (byServer && report) o.onRefused?.(err as RunnerApiError);
      });
      // a failed dial ends in close as well
      ws.addEventListener('error', () => {});
    });
    // nobody may be waiting yet; the caller sees the failure through `ready`
    ready.catch(() => {});
    return { ws, secret: creds.secret, ready, pending };
  }

  async function call<T>(creds: RunnerCredentials, method: RunnerRpc, body: unknown): Promise<T> {
    const id = ++seq;
    const frame = JSON.stringify({ id, method, body });
    if (Buffer.byteLength(frame) > RUNNER_FRAME_LIMIT)
      throw new RunnerApiError(
        413,
        'common.payload_too_large',
        `${method} is over the frame limit`,
      );
    if (current && current.secret !== creds.secret) {
      current.ws.close(1000, 'new secret');
      current = null;
    }
    const t = (current ??= connect(creds));
    await t.ready;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        t.pending.delete(id);
        reject(new Error(`${method}: no answer`));
      }, CALL_MS);
      t.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      t.ws.send(frame);
    });
  }

  return {
    call,
    /** whether these credentials are accepted, on a tunnel of their own that is closed right after */
    async accepts(creds: RunnerCredentials): Promise<boolean> {
      const t = connect(creds, false);
      try {
        await t.ready;
        return true;
      } catch (e) {
        if (e instanceof RunnerApiError) return false;
        throw e;
      } finally {
        t.ws.close(1000, 'probe');
      }
    },
    close() {
      current?.ws.close(1000, 'stopping');
      current = null;
    },
  };
}
