// 电脑（docs/06 §16.8，AC5-1）：成员拿登记码、看和移除自己的电脑；执行器拿码登记，再从电脑上连到执行器网关。
// 网关认设备钥匙签的证明，到点要再签一次；连上以后，这个进程持有到这台电脑的连接，别的进程（ai-worker）发来的
// 命令经 runner-relay 转到这里，下发前核对调用确实认领在这台电脑上、令牌还有效。电脑被移除或重新登记
// （COMPUTER_CHANGED）时连着的执行器立刻重新认一遍，认不出的断开。看画面和接手（AC5-4）：主人取画面帧、接手、
// 发操作、交还；人发来的命令下发前核对他是电脑主人、操作的是正接手着的人。
import {
  COMPUTER_CLOSE,
  COMPUTER_PATHS,
  COMPUTER_PROTOCOL,
  ComputerDeviceCode,
  ComputerEnrollAnswer,
  ComputerEnrollRequest,
  ComputerHello,
  ComputerList,
  ComputerRefresh,
  ComputerReplyPart,
  ComputerView,
  ComputerViewQuery,
  ViewInput,
  type ComputerCommand,
  type ComputerReply,
  type ComputerWelcome,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import type { Db } from '../db/client.ts';
import type { Notifications } from '../realtime/notifications.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import {
  COMPUTER_CHANGED,
  computerCallAllowed,
  computerTarget,
  type ComputerFrameHead,
  computerSeen,
  deviceCode,
  enrollComputer,
  keyFingerprint,
  listComputers,
  proofHolds,
  removeMyComputer,
} from '../service/computer-service.ts';
import {
  computerViewAllowed,
  handBackComputer,
  sendViewInput,
  takeOverComputer,
  viewComputer,
} from '../service/computer-view.ts';
import { ApiFailure } from '../service/errors.ts';
import { linkTarget, type RelayFrame } from '../service/runner-relay.ts';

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

export function computerRoutes(
  app: FastifyInstance,
  db: Db,
  a: AccountSettings,
  masterKey: Buffer,
  notes: Notifications,
) {
  const who = (req: FastifyRequest) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return { userId: id, workspaceId: (req.params as { ws: string }).ws };
  };
  const B = '/v1/workspaces/:ws/ai/computers';

  app.post(
    `${B}/device-code`,
    { schema: { params: Ws, response: { 200: ComputerDeviceCode } } },
    async (req) => deviceCode(db, masterKey, who(req)),
  );
  app.get(`${B}`, { schema: { params: Ws, response: { 200: ComputerList } } }, async (req) =>
    listComputers(db, who(req)),
  );
  app.delete(
    `${B}/:id`,
    { schema: { params: One, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await removeMyComputer(db, who(req), (req.params as Static<typeof One>).id);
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
        const refreshBefore = Date.now() + REFRESH_MS;
        due(REFRESH_MS, COMPUTER_CLOSE.stale, 'stale');
        send({
          type: 'welcome',
          protocol: Math.min(hi, COMPUTER_PROTOCOL.max),
          refresh_before: refreshBefore,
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
  });
}
