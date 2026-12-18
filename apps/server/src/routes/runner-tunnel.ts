// The executors' control tunnel (docs/06 §5.3a): an executor dials out to RUNNER_TUNNEL_PATH, so a
// team or cloud runner behind a firewall needs no inbound port. Its first frame is the hello with its
// long-term secret; then any number of calls, each answered by its id. Every call still enters the
// database as the runner (withRunnerTx), so a secret that stopped working stops working mid-tunnel too.
// 解绑 NOTIFYs RUNNER_REVOKED: the runner's tunnels are closed at once (RUNNER_CLOSE.revoked).
// The other way round, calls to plugin services the executor runs (M3t) go down the tunnel as
// plugin_call frames and come back as plugin_reply frames (runner-relay.ts).
import crypto from 'node:crypto';
import {
  RUNNER_CLOSE,
  RUNNER_TUNNEL_PATH,
  TunnelEnvReply,
  TunnelHello,
  TunnelPluginReply,
  TunnelRequest,
  pluginParts,
  type RunnerRpc,
  type TunnelEnvCall,
  type TunnelEnvMethod,
  type TunnelPluginCall,
  type TunnelReply,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance } from 'fastify';
import { Value } from 'typebox/value';
import type { TSchema } from 'typebox';
import { RunnerAuthError, withRunnerTx, type Db } from '../db/client.ts';
import { localeOf } from '../service/i18n.ts';
import { RUNNER_REVOKED } from '../service/runner-admin-service.ts';
import {
  linkRunner,
  linkRunnerEnv,
  type PluginAnswer,
  type PluginRequest,
} from '../service/runner-relay.ts';
import type { Notifications } from '../realtime/notifications.ts';
import { apiErrorOf } from './api-error.ts';

export type RunnerAuth = { runnerId: string; secret: string };

/** One control call: what its body must be, what of its result is sent back, and what it does. */
export interface TunnelRpc {
  body: TSchema;
  /** only what this describes goes back, like an HTTP route's response schema */
  reply?: TSchema;
  run(auth: RunnerAuth, body: never): Promise<unknown>;
}

/** How long a fresh tunnel may stay silent before it says hello. */
const HELLO_MS = 10_000;

interface Socket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', fn: (data: Buffer) => void): unknown;
  on(event: 'close', fn: () => void): unknown;
  readyState: number;
}

export function runnerTunnel(
  app: FastifyInstance,
  db: Db,
  notes: Notifications,
  rpcs: Record<RunnerRpc, TunnelRpc>,
) {
  app.register(async (f) => {
    const open = new Map<string, Set<Socket>>();
    await notes.on(RUNNER_REVOKED, (runnerId) => {
      for (const s of open.get(runnerId) ?? []) s.close(RUNNER_CLOSE.revoked, 'revoked');
    });
    f.addHook('onClose', async () => {
      for (const set of open.values()) for (const s of set) s.close(1001, 'server stopping');
    });

    f.get(RUNNER_TUNNEL_PATH, { websocket: true }, (socket: Socket, req) => {
      const locale = localeOf(req.headers['accept-language']);
      let auth: RunnerAuth | null = null;
      let entered: Promise<boolean> | null = null;
      let unlink: (() => void) | null = null;
      let unlinkEnv: (() => void) | null = null;
      /** plugin calls down this tunnel waiting for their answer, by id */
      const calls = new Map<
        string,
        { take: (f: TunnelPluginReply) => void; fail: (e: Error) => void }
      >();
      /** 电脑控制调用（env.ensure / suspend / destroy / status，AC8c） */
      const envCalls = new Map<
        string,
        { take: (f: TunnelEnvReply) => void; fail: (e: Error) => void }
      >();
      const drop = () => {
        if (auth) open.get(auth.runnerId)?.delete(socket);
        unlink?.();
        unlink = null;
        unlinkEnv?.();
        unlinkEnv = null;
        for (const c of calls.values()) c.fail(new Error('the executor disconnected'));
        calls.clear();
        for (const c of envCalls.values()) c.fail(new Error('the executor disconnected'));
        envCalls.clear();
      };
      const late = setTimeout(() => socket.close(RUNNER_CLOSE.unauthorized, 'no hello'), HELLO_MS);
      socket.on('close', () => {
        clearTimeout(late);
        drop();
      });
      const send = (r: TunnelReply | TunnelPluginCall | TunnelEnvCall | { op: 'welcome' }) => {
        if (socket.readyState === 1) socket.send(JSON.stringify(r));
      };

      /** 控制面下发一条电脑操作指令，等执行器回 env_reply */
      const envCall = (
        method: TunnelEnvMethod,
        params: Record<string, unknown>,
        signal: AbortSignal,
      ) =>
        new Promise<unknown>((resolve, reject) => {
          const id = crypto.randomUUID();
          const done = () => {
            envCalls.delete(id);
            signal.removeEventListener('abort', stop);
          };
          const stop = () => {
            done();
            reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
          };
          signal.addEventListener('abort', stop, { once: true });
          envCalls.set(id, {
            take: (f) => {
              done();
              if (f.error !== undefined) reject(new Error(f.error));
              else resolve(f.result);
            },
            fail: (e) => {
              done();
              reject(e);
            },
          });
          send({ op: 'env_call', id, method, params });
        });

      /** One call to a plugin service on this executor, its body in parts each way. */
      const pluginCall = (req: PluginRequest, signal: AbortSignal) =>
        new Promise<PluginAnswer>((resolve, reject) => {
          const id = crypto.randomUUID();
          const got: string[] = [];
          let head: TunnelPluginReply['head'];
          let count = 0;
          const done = () => {
            calls.delete(id);
            signal.removeEventListener('abort', stop);
          };
          const stop = () => {
            done();
            reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
          };
          signal.addEventListener('abort', stop, { once: true });
          calls.set(id, {
            take: (f) => {
              if (got[f.part] !== undefined) return;
              got[f.part] = f.data;
              head ??= f.head;
              if (++count < f.parts || !head) return;
              done();
              resolve({ ...head, body: Buffer.from(got.join(''), 'base64') });
            },
            fail: (e) => {
              done();
              reject(e);
            },
          });
          const parts = pluginParts(req.body);
          parts.forEach((data, part) =>
            send({
              op: 'plugin_call',
              id,
              part,
              parts: parts.length,
              ...(part === 0
                ? {
                    head: {
                      module_id: req.moduleId,
                      method: req.method,
                      path: req.path,
                      headers: req.headers,
                    },
                  }
                : {}),
              data,
            }),
          );
        });

      async function hello(frame: unknown) {
        clearTimeout(late);
        if (!Value.Check(TunnelHello, frame)) {
          socket.close(RUNNER_CLOSE.unauthorized, 'hello expected');
          return false;
        }
        auth = { runnerId: frame.runner_id, secret: frame.secret };
        // listed before the check, so a revocation between the two still reaches this socket
        const set = open.get(auth.runnerId) ?? new Set();
        open.set(auth.runnerId, set.add(socket));
        try {
          await withRunnerTx(db, auth, async () => {});
        } catch (e) {
          drop();
          if (e instanceof RunnerAuthError) socket.close(RUNNER_CLOSE.unauthorized, 'unauthorized');
          else {
            req.log.error(e);
            socket.close(1011, 'error');
          }
          return false;
        }
        send({ op: 'welcome' });
        unlink = linkRunner(auth.runnerId, pluginCall);
        unlinkEnv = linkRunnerEnv(auth.runnerId, envCall);
        return true;
      }

      async function call(frame: unknown) {
        if (!Value.Check(TunnelRequest, frame)) {
          socket.close(1008, 'not a call');
          return;
        }
        const rpc = rpcs[frame.method as RunnerRpc];
        try {
          if (!Value.Check(rpc.body, frame.body))
            return send({
              id: frame.id,
              error: { status: 400, code: 'common.invalid_request', message: 'invalid body' },
            });
          const result = await rpc.run(auth!, frame.body as never);
          send({
            id: frame.id,
            result: rpc.reply ? Value.Clean(rpc.reply, structuredClone(result)) : result,
          });
        } catch (e) {
          const known = apiErrorOf(e, locale);
          if (!known) req.log.error(e);
          send({
            id: frame.id,
            error: known
              ? { status: known.status, ...known.body }
              : { status: 500, code: 'common.internal', message: 'internal error' },
          });
        }
      }

      socket.on('message', (data) => {
        let frame: unknown;
        try {
          frame = JSON.parse(data.toString('utf8'));
        } catch {
          socket.close(1007, 'not JSON');
          return;
        }
        if (!entered) {
          entered = hello(frame);
          return;
        }
        if ((frame as { op?: unknown }).op === 'plugin_reply') {
          if (!Value.Check(TunnelPluginReply, frame)) return socket.close(1008, 'not a reply');
          return calls.get(frame.id)?.take(frame);
        }
        if ((frame as { op?: unknown }).op === 'env_reply') {
          if (!Value.Check(TunnelEnvReply, frame)) return socket.close(1008, 'not a reply');
          return envCalls.get(frame.id)?.take(frame);
        }
        // calls sent right after the hello wait for it
        void entered.then(async (ok) => {
          if (ok) await call(frame);
        });
      });
    });
  });
}
