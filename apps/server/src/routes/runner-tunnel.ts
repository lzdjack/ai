// The executors' control tunnel (docs/06 §5.3a): an executor dials out to RUNNER_TUNNEL_PATH, so a
// team or cloud runner behind a firewall needs no inbound port. Its first frame is the hello with its
// long-term secret; then any number of calls, each answered by its id. Every call still enters the
// database as the runner (withRunnerTx), so a secret that stopped working stops working mid-tunnel too.
// 解绑 NOTIFYs RUNNER_REVOKED: the runner's tunnels are closed at once (RUNNER_CLOSE.revoked).
import {
  RUNNER_CLOSE,
  RUNNER_TUNNEL_PATH,
  TunnelHello,
  TunnelRequest,
  type RunnerRpc,
  type TunnelReply,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { Value } from 'typebox/value';
import type { TSchema } from 'typebox';
import { RunnerAuthError, withRunnerTx, type Db } from '../db/client.ts';
import { localeOf } from '../service/i18n.ts';
import { RUNNER_REVOKED } from '../service/runner-admin-service.ts';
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

export function runnerTunnel(app: FastifyInstance, db: Db, rpcs: Record<RunnerRpc, TunnelRpc>) {
  app.register(async (f) => {
    const open = new Map<string, Set<Socket>>();
    const listener: pg.PoolClient = await db.pool.connect();
    await listener.query(`listen ${RUNNER_REVOKED}`);
    listener.on('notification', (n) => {
      for (const s of open.get(n.payload ?? '') ?? []) s.close(RUNNER_CLOSE.revoked, 'revoked');
    });
    f.addHook('onClose', async () => {
      for (const set of open.values()) for (const s of set) s.close(1001, 'server stopping');
      await listener.query(`unlisten ${RUNNER_REVOKED}`).catch(() => {});
      listener.release();
    });

    f.get(RUNNER_TUNNEL_PATH, { websocket: true }, (socket: Socket, req) => {
      const locale = localeOf(req.headers['accept-language']);
      let auth: RunnerAuth | null = null;
      let entered: Promise<boolean> | null = null;
      const drop = () => {
        if (auth) open.get(auth.runnerId)?.delete(socket);
      };
      const late = setTimeout(() => socket.close(RUNNER_CLOSE.unauthorized, 'no hello'), HELLO_MS);
      socket.on('close', () => {
        clearTimeout(late);
        drop();
      });
      const send = (r: TunnelReply | { op: 'welcome' }) => {
        if (socket.readyState === 1) socket.send(JSON.stringify(r));
      };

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
        // calls sent right after the hello wait for it
        void entered.then(async (ok) => {
          if (ok) await call(frame);
        });
      });
    });
  });
}
