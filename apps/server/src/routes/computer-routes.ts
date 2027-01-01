// 电脑（docs/06 §16.8，AC5-1）：成员拿登记码、看和移除自己的电脑；执行器拿码登记，再从电脑上连到执行器网关。
// 网关认设备钥匙签的证明，到点要再签一次；连上以后，这个进程持有到这台电脑的连接，别的进程（ai-worker）发来的
// 命令经 runner-relay 转到这里，下发前核对调用确实认领在这台电脑上、令牌还有效。电脑被移除或重新登记
// （COMPUTER_CHANGED）时连着的执行器立刻重新认一遍，认不出的断开。看画面和接手（AC5-4）：主人取画面帧、接手、
// 发操作、交还；人发来的命令下发前核对他是电脑主人、操作的是正接手着的人。成员登记的本机用隔离工作区时（AC5-4c）：
// 欢迎帧带上出口代理的 CA 和占位符，隔离区每条出网连接经 egress 通道拨上来，网关核对设备钥匙后带上令牌转给出口代理，
// 和服务端电脑的中继做的一样。
import net from 'node:net';
import {
  ActionHeaders,
  COMPUTER_CLOSE,
  COMPUTER_EGRESS_READY,
  COMPUTER_PATHS,
  COMPUTER_PROTOCOL,
  ComputerDeviceCode,
  ComputerEnrollAnswer,
  ComputerEgressHello,
  ComputerEnrollRequest,
  ComputerHello,
  ComputerList,
  ComputerRefresh,
  ComputerReplyPart,
  ComputerView,
  ComputerViewQuery,
  RunnerEgressHello,
  ViewInput,
  type ComputerCommand,
  type ComputerReply,
  type ComputerWelcome,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { connectComputer, removeComputer } from '../actions/colleague/computers.ts';
import type { Action, ActionHost } from '../actions/define.ts';
import { runAction } from '../actions/run.ts';
import { RunnerAuthError, withRunnerTx } from '../db/client.ts';
import type { Notifications } from '../realtime/notifications.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { verifyEgressRelayToken } from '../service/egress-proxy.ts';
import {
  COMPUTER_CHANGED,
  computerCallAllowed,
  computerMergeAllowed,
  computerTarget,
  type ComputerFrameHead,
  computerSeen,
  deviceEgress,
  enrollComputer,
  keyFingerprint,
  listComputers,
  proofHolds,
} from '../service/computer-service.ts';
import {
  computerViewAllowed,
  handBackComputer,
  sendViewInput,
  takeOverComputer,
  viewComputer,
} from '../service/computer-view.ts';
import { egressCa } from '../service/egress-tls.ts';
import { ApiFailure } from '../service/errors.ts';
import { linkTarget, type RelayFrame } from '../service/runner-relay.ts';
import { pressed } from './action-routes.ts';

/** 新连上的执行器这么久不打招呼就断开 */
const HELLO_MS = 10_000;
/** 证明多久要再签一次（§16.8 令牌 15 分钟换一次） */
const REFRESH_MS = 15 * 60_000;

const uuid = Type.String({ format: 'uuid' });
const Ws = Type.Object({ ws: uuid });
const One = Type.Object({ ws: uuid, id: uuid });

interface Socket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', fn: (data: Buffer) => void): unknown;
  on(event: 'close', fn: () => void): unknown;
  readyState: number;
}

/** 出网通道两头都传字节：要二进制帧和流控 */
interface ByteSocket extends Socket {
  send(data: Buffer | string, cb?: (err?: Error) => void): void;
  on(event: 'message', fn: (data: Buffer, isBinary: boolean) => void): unknown;
  on(event: 'close', fn: () => void): unknown;
  pause(): void;
  resume(): void;
  bufferedAmount: number;
}

/** 出口代理在哪（cc-sys 起的，AC4d-3）；本机隔离工作区出网经网关转到这里 */
export interface ComputerEgressSettings {
  host: string;
  port: number;
}

/** 出网通道里积压到这么多字节就先停一停读另一头 */
const EGRESS_HIGH_WATER = 1 << 20;
/** 单帧上限（小于网关 64KB 帧限制，避免大块数据触发 1009） */
const EGRESS_CHUNK = 32 * 1024;

export function computerRoutes(
  app: FastifyInstance,
  host: ActionHost,
  a: AccountSettings,
  masterKey: Buffer,
  notes: Notifications,
  egress?: ComputerEgressSettings,
) {
  const { db } = host;
  let ca: ReturnType<typeof egressCa> | null = null;
  const caPem = async () => (await (ca ??= egressCa(masterKey))).certPem;
  const who = (req: FastifyRequest) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return { userId: id, workspaceId: (req.params as { ws: string }).ws };
  };
  const act = (req: FastifyRequest, action: Action, args: object) => {
    const { userId, workspaceId: ws } = who(req);
    return runAction(host, { userId, ws }, action, { ...args }, pressed(req));
  };
  const B = '/v1/workspaces/:ws/ai/computers';

  app.post(
    `${B}/device-code`,
    { schema: { params: Ws, headers: ActionHeaders, response: { 200: ComputerDeviceCode } } },
    async (req) => (await act(req, connectComputer, {})).prepared as ComputerDeviceCode,
  );
  app.get(`${B}`, { schema: { params: Ws, response: { 200: ComputerList } } }, async (req) =>
    listComputers(db, who(req)),
  );
  app.delete(
    `${B}/:id`,
    { schema: { params: One, headers: ActionHeaders, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await act(req, removeComputer, { computer: (req.params as Static<typeof One>).id });
      return reply.code(204).send();
    },
  );
  app.get(
    `${B}/:id/view`,
    { schema: { params: One, querystring: ComputerViewQuery, response: { 200: ComputerView } } },
    async (req) =>
      viewComputer(
        db,
        who(req),
        (req.params as Static<typeof One>).id,
        (req.query as ComputerViewQuery).after,
      ),
  );
  app.post(
    `${B}/:id/takeover`,
    { schema: { params: One, response: { 200: ComputerView } } },
    async (req) => takeOverComputer(db, who(req), (req.params as Static<typeof One>).id),
  );
  app.post(
    `${B}/:id/input`,
    { schema: { params: One, body: ViewInput, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await sendViewInput(
        db,
        who(req),
        (req.params as Static<typeof One>).id,
        req.body as ViewInput,
      );
      return reply.code(204).send();
    },
  );
  app.post(
    `${B}/:id/handback`,
    { schema: { params: One, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await handBackComputer(db, who(req), (req.params as Static<typeof One>).id);
      return reply.code(204).send();
    },
  );
  app.post(
    COMPUTER_PATHS.enroll,
    { schema: { body: ComputerEnrollRequest, response: { 201: ComputerEnrollAnswer } } },
    async (req, reply) => {
      reply.code(201);
      return enrollComputer(db, masterKey, req.body as ComputerEnrollRequest);
    },
  );

  app.register(async (f) => {
    const open = new Map<string, Set<Socket>>();
    const recheck = new WeakMap<Socket, () => Promise<void>>();
    await notes.on(COMPUTER_CHANGED, (envId) => {
      for (const s of open.get(envId) ?? []) void recheck.get(s)?.();
    });
    f.addHook('onClose', async () => {
      for (const set of open.values()) for (const s of set) s.close(1001, 'server stopping');
    });

    f.get(COMPUTER_PATHS.connect, { websocket: true }, (socket: Socket, req) => {
      let env: { id: string; fpr: string; publicKey: string } | null = null;
      let unlink: (() => void) | null = null;
      let nextId = 0;
      let deadline: NodeJS.Timeout | null = null;
      /** 等回答的命令，按编号；回答分段到 */
      const waiting = new Map<
        number,
        { got: string[]; count: number; take: (r: ComputerReply) => void; fail: (e: Error) => void }
      >();
      const send = (frame: ComputerWelcome | ComputerCommand) => {
        if (socket.readyState === 1) socket.send(JSON.stringify(frame));
      };
      const due = (ms: number, code: number, why: string) => {
        if (deadline) clearTimeout(deadline);
        deadline = setTimeout(() => socket.close(code, why), ms);
      };
      due(HELLO_MS, COMPUTER_CLOSE.unauthorized, 'no hello');

      const drop = () => {
        if (deadline) clearTimeout(deadline);
        unlink?.();
        unlink = null;
        for (const w of waiting.values()) w.fail(new Error('the computer disconnected'));
        waiting.clear();
        if (!env) return;
        const set = open.get(env.id);
        set?.delete(socket);
        // 这个进程里没有别的连接了才算离线；被移除的认不出来，不用记
        if (!set?.size)
          void computerSeen(db, env.id, env.fpr, { state: 'offline' }).catch(() => {});
      };
      socket.on('close', drop);

      /** 一条命令：先核对出口认领，再下发、等它的回答 */
      const command = async (f: RelayFrame, signal: AbortSignal): Promise<RelayFrame> => {
        const head = f.head as unknown as ComputerFrameHead;
        const allowed =
          'viewer' in head
            ? await computerViewAllowed(db, env!.id, head.viewer, head.method)
            : 'merge' in head
              ? await computerMergeAllowed(db, env!.id, head.merge, head.method)
              : !head.method.startsWith('view.') &&
                (await computerCallAllowed(db, env!.id, head.claim));
        if (!allowed)
          return {
            head: { error: { code: 'denied', message: 'this call may not use the computer' } },
            body: Buffer.alloc(0),
          };
        const id = ++nextId;
        const reply = await new Promise<ComputerReply>((resolve, reject) => {
          const stop = () => {
            waiting.delete(id);
            reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
          };
          signal.addEventListener('abort', stop, { once: true });
          const settle = () => signal.removeEventListener('abort', stop);
          waiting.set(id, {
            got: [],
            count: 0,
            take: (r) => {
              settle();
              resolve(r);
            },
            fail: (e) => {
              settle();
              reject(e);
            },
          });
          send({ type: 'call', id, method: head.method, params: head.params });
        });
        return { head: { result: reply.result, error: reply.error }, body: Buffer.alloc(0) };
      };

      async function hello(frame: unknown) {
        if (
          !Value.Check(ComputerHello, frame) ||
          !proofHolds(frame.env_id, frame.public_key, frame.proof)
        ) {
          socket.close(COMPUTER_CLOSE.unauthorized, 'unauthorized');
          return;
        }
        const [lo, hi] = frame.protocol;
        if (lo > COMPUTER_PROTOCOL.max || hi < COMPUTER_PROTOCOL.min) {
          socket.close(COMPUTER_CLOSE.protocol, 'protocol');
          return;
        }
        const me = {
          id: frame.env_id,
          fpr: keyFingerprint(frame.public_key),
          publicKey: frame.public_key,
        };
        // 登记在核对之前：两者之间来的「移除」也能断开这个连接
        const set = open.get(me.id) ?? new Set();
        open.set(me.id, set.add(socket));
        env = me;
        try {
          await computerSeen(db, me.id, me.fpr, {
            state: 'online',
            executorVersion: frame.executor_version,
            isolation: frame.isolation,
          });
        } catch (e) {
          env = null;
          set.delete(socket);
          if (e instanceof ApiFailure) socket.close(COMPUTER_CLOSE.unauthorized, 'unauthorized');
          else {
            req.log.error(e);
            socket.close(1011, 'error');
          }
          return;
        }
        // 本机的隔离工作区：出网照「AI 同事出网」的规则走（AC5-4c）；没有出口代理时隔离区连不了外面
        let out: ComputerWelcome['egress'];
        if (frame.isolation === 'sandbox' && egress)
          try {
            const d = await deviceEgress(db, masterKey, me.id, me.fpr);
            if (d) out = { ca_pem: await caPem(), env: d.placeholders };
          } catch (e) {
            req.log.error(e);
          }
        const refreshBefore = Date.now() + REFRESH_MS;
        due(REFRESH_MS, COMPUTER_CLOSE.stale, 'stale');
        send({
          type: 'welcome',
          protocol: Math.min(hi, COMPUTER_PROTOCOL.max),
          refresh_before: refreshBefore,
          ...(out ? { egress: out } : {}),
        });
        unlink = linkTarget(computerTarget(me.id), command);
        recheck.set(socket, () =>
          computerSeen(db, me.id, me.fpr, { state: 'online' }).then(
            () => {},
            // 认不出才断；库一时连不上不算
            (e: unknown) => {
              if (e instanceof ApiFailure) socket.close(COMPUTER_CLOSE.removed, 'removed');
            },
          ),
        );
      }

      async function refresh(frame: unknown) {
        if (!Value.Check(ComputerRefresh, frame)) return socket.close(1008, 'bad frame');
        if (!proofHolds(env!.id, env!.publicKey, frame.proof))
          return socket.close(COMPUTER_CLOSE.unauthorized, 'unauthorized');
        try {
          // 还认得：没被移除、钥匙没换
          await computerSeen(db, env!.id, env!.fpr, { state: 'online' });
        } catch (e) {
          if (e instanceof ApiFailure)
            return socket.close(COMPUTER_CLOSE.unauthorized, 'unauthorized');
          req.log.error(e);
        }
        due(REFRESH_MS, COMPUTER_CLOSE.stale, 'stale');
      }

      function part(frame: unknown) {
        if (!Value.Check(ComputerReplyPart, frame)) return socket.close(1008, 'bad frame');
        const w = waiting.get(frame.id);
        if (!w || w.got[frame.part] !== undefined || frame.part >= frame.parts) return;
        w.got[frame.part] = frame.data;
        if (++w.count < frame.parts) return;
        waiting.delete(frame.id);
        try {
          w.take({ id: frame.id, ...(JSON.parse(w.got.join('')) as Omit<ComputerReply, 'id'>) });
        } catch {
          w.fail(new Error('the computer sent a broken answer'));
        }
      }

      let first = true;
      socket.on('message', (data) => {
        let frame: { type?: string };
        try {
          frame = JSON.parse(data.toString()) as { type?: string };
        } catch {
          return socket.close(1008, 'not json');
        }
        if (first) {
          first = false;
          void hello(frame);
          return;
        }
        if (!env) return;
        if (frame.type === 'reply') part(frame);
        else if (frame.type === 'refresh') void refresh(frame);
      });
    });

    // 本机隔离工作区的一条出网连接（AC5-4c）：核对设备钥匙，带上令牌接到出口代理，之后只搬字节
    f.get(COMPUTER_PATHS.egress, { websocket: true }, (raw, req) => {
      const socket = raw as unknown as ByteSocket;
      let up: net.Socket | null = null;
      const end = () => {
        up?.destroy();
        if (socket.readyState <= 1) socket.close(1000, 'closed');
      };
      const deadline = setTimeout(
        () => socket.close(COMPUTER_CLOSE.unauthorized, 'no hello'),
        HELLO_MS,
      );
      socket.on('close', () => {
        clearTimeout(deadline);
        up?.destroy();
      });

      async function open(frame: unknown) {
        if (!egress) return socket.close(COMPUTER_CLOSE.unauthorized, 'unauthorized');
        let token: string | null = null;
        if (Value.Check(ComputerEgressHello, frame)) {
          if (!proofHolds(frame.env_id, frame.public_key, frame.proof))
            return socket.close(COMPUTER_CLOSE.unauthorized, 'unauthorized');
          try {
            const d = await deviceEgress(
              db,
              masterKey,
              frame.env_id,
              keyFingerprint(frame.public_key),
            );
            token = d?.token ?? null;
          } catch (e) {
            req.log.error(e);
            return socket.close(1011, 'error');
          }
        } else if (Value.Check(RunnerEgressHello, frame)) {
          // 团队执行器上的电脑（AC8c）：核对执行器身份、中继令牌签名，以及这台电脑确实绑在该执行器上
          const claims = verifyEgressRelayToken(masterKey, frame.token);
          if (!claims) return socket.close(COMPUTER_CLOSE.unauthorized, 'unauthorized');
          try {
            const ok = await withRunnerTx(
              db,
              { runnerId: frame.runner_id, secret: frame.secret },
              async (_tx, ctx) => {
                if (ctx.workspaceId !== claims.ws) return false;
                const r = await db.pool.query<{ ok: boolean }>(
                  'select sys_runner_egress_ok($1, $2, $3) as ok',
                  [ctx.workspaceId, frame.runner_id, claims.env],
                );
                return r.rows[0]?.ok === true;
              },
            );
            if (ok) token = frame.token;
          } catch (e) {
            if (e instanceof RunnerAuthError)
              return socket.close(COMPUTER_CLOSE.unauthorized, 'unauthorized');
            req.log.error(e);
            return socket.close(1011, 'error');
          }
        } else return socket.close(COMPUTER_CLOSE.unauthorized, 'unauthorized');
        if (!token) return socket.close(COMPUTER_CLOSE.unauthorized, 'unauthorized');
        if (socket.readyState !== 1) return;
        const host = ['0.0.0.0', '::'].includes(egress.host) ? '127.0.0.1' : egress.host;
        const conn = net.connect(egress.port, host, () => {
          clearTimeout(deadline);
          conn.write(`CC-EGRESS ${token}\n`);
          socket.send(COMPUTER_EGRESS_READY);
        });
        up = conn;
        conn.on('data', (chunk) => {
          for (let i = 0; i < chunk.length; i += EGRESS_CHUNK) {
            const slice = chunk.subarray(i, Math.min(i + EGRESS_CHUNK, chunk.length));
            socket.send(slice, () => {
              if (socket.bufferedAmount < EGRESS_HIGH_WATER) conn.resume();
            });
          }
          if (socket.bufferedAmount >= EGRESS_HIGH_WATER) conn.pause();
        });
        conn.on('drain', () => socket.resume());
        conn.on('error', end);
        conn.on('close', end);
      }

      let first = true;
      socket.on('message', (data, isBinary) => {
        if (first) {
          first = false;
          let frame: unknown;
          try {
            frame = JSON.parse(data.toString());
          } catch {
            return socket.close(1008, 'not json');
          }
          void open(frame);
          return;
        }
        // 接通前不该有字节：执行器等到 ready 才开始传
        if (!isBinary || !up || up.connecting) return socket.close(1008, 'bad frame');
        if (!up.write(data)) socket.pause();
      });
    });
  });
}
