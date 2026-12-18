// Calls down a connection one cc-app process holds, from whichever process makes them: plugin services
// the workspace's executors run (docs/06 §12.6 第 4 条, M3t: the core never connects to such a service,
// a call goes down the executor's control tunnel) and commands to computers (§16.8, AC5-1: the AI's turn
// runs in ai-worker, the computer's executor is connected to a cc-app).
//
// A process holding the connection to a target puts the call down it itself; any other sends it as
// NOTIFYs on CALLS, the process holding it answers on ANSWERS, both in parts small enough for a NOTIFY.
// Nobody holding it: no answer, and the caller's own timeout ends the call.
import crypto from 'node:crypto';
import type { TunnelEnvMethod } from '@cloudcraft/core-protocol';
import type { Db } from '../db/client.ts';
import { notifications, type Notifications } from '../realtime/notifications.ts';

export interface PluginRequest {
  moduleId: string;
  /** on the service's own address */
  path: string;
  method: 'POST' | 'DELETE';
  headers: Record<string, string>;
  body: Buffer;
}
export interface PluginAnswer {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** What goes either way: a head that is JSON and a body of bytes. */
export interface RelayFrame {
  head: Record<string, unknown>;
  body: Buffer;
}
/** A connection of this process to one target: puts a call down it and resolves with the answer. */
export type FrameLink = (f: RelayFrame, signal: AbortSignal) => Promise<RelayFrame>;
/** A tunnel of this process to one executor: puts a call down it and resolves with the answer. */
export type RelayLink = (req: PluginRequest, signal: AbortSignal) => Promise<PluginAnswer>;
/** 控制面经执行器隧道发给团队执行器的电脑指令（AC8c） */
export type EnvLink = (
  method: TunnelEnvMethod,
  params: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>;

const links = new Map<string, Set<FrameLink>>();

/** A connection to `target` opened in this process; the function returned forgets it again. */
export function linkTarget(target: string, link: FrameLink): () => void {
  const set = links.get(target) ?? new Set();
  links.set(target, set.add(link));
  return () => {
    set.delete(link);
    if (!set.size && links.get(target) === set) links.delete(target);
  };
}

/** the newest connection to the target in this process, if any */
const linkOf = (target: string) => [...(links.get(target) ?? [])].at(-1) ?? null;

const runnerTarget = (runnerId: string) => `runner:${runnerId}`;
const runnerEnvTarget = (runnerId: string) => `runner-env:${runnerId}`;
const frameOf = <T extends { body: Buffer }>({ body, ...head }: T): RelayFrame => ({ head, body });

/** A tunnel to `runnerId` opened in this process; the function returned forgets it again. */
export function linkRunner(runnerId: string, link: RelayLink): () => void {
  return linkTarget(runnerTarget(runnerId), (f, signal) =>
    link({ ...(f.head as Omit<PluginRequest, 'body'>), body: f.body }, signal)
      .catch(() => offline())
      .then(frameOf),
  );
}

/** 连接到 `runnerId` 的电脑控制通道（AC8c）；返回的函数用于断开时取消登记 */
export function linkRunnerEnv(runnerId: string, link: EnvLink): () => void {
  return linkTarget(runnerEnvTarget(runnerId), async (f, signal) => {
    const result = await link(
      f.head.method as TunnelEnvMethod,
      (f.head.params ?? {}) as Record<string, unknown>,
      signal,
    );
    return { head: { result }, body: Buffer.alloc(0) };
  });
}

// ---------- across processes ----------

const CALLS = 'runner_plugin_call';
const ANSWERS = 'runner_plugin_answer';
/** base64 characters of a body in one NOTIFY (its payload is at most 8000 bytes) */
const NOTIFY_CHARS = 6000;

interface Part {
  /** the call */
  c: string;
  /** the target, on CALLS */
  r?: string;
  i: number;
  n: number;
  /** the head, in the first part */
  h?: RelayFrame['head'];
  d: string;
}

let bus: { db: Db; notes: Notifications; listening: Promise<void> | null } | null = null;
/** answers being waited for in this process, by call */
const waiting = new Map<string, (p: Part) => void>();

/** Parts collected until the last, then `done` with the head and the whole body. */
function collector<H>(done: (head: H, body: Buffer) => void) {
  const got: string[] = [];
  let head: H | undefined;
  let count = 0;
  return (p: Part) => {
    if (got[p.i] !== undefined) return;
    got[p.i] = p.d;
    if (p.h) head = p.h as H;
    if (++count === p.n && head) done(head, Buffer.from(got.join(''), 'base64'));
  };
}

/** Sends the parts in one transaction, so they arrive in order and all or none. */
async function notify(db: Db, channel: string, base: Omit<Part, 'i' | 'n' | 'd'>, body: Buffer) {
  const b64 = body.toString('base64');
  const n = Math.max(1, Math.ceil(b64.length / NOTIFY_CHARS));
  const c = await db.pool.connect();
  try {
    await c.query('begin');
    const { h, ...rest } = base;
    for (let i = 0; i < n; i++) {
      const d = b64.slice(i * NOTIFY_CHARS, (i + 1) * NOTIFY_CHARS);
      // the head goes with the first part only
      const part: Part = { ...rest, ...(i === 0 ? { h } : {}), i, n, d };
      await c.query('select pg_notify($1, $2)', [channel, JSON.stringify(part)]);
    }
    await c.query('commit');
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Calls of other processes reach this one: cc-app, which holds tunnels, serves them (`serve`); every
 * process may send its own. Called once a process starts.
 */
export async function relayAcross(db: Db, notes: Notifications, o: { serve: boolean }) {
  bus = { db, notes, listening: null };
  if (!o.serve) return;
  const calls = new Map<string, (p: Part) => void>();
  await notes.on(CALLS, (payload) => {
    let p: Part;
    try {
      p = JSON.parse(payload) as Part;
    } catch {
      return;
    }
    // only the process holding the tunnel answers
    if (!p.r || !linkOf(p.r)) return;
    let take = calls.get(p.c);
    if (!take) {
      const target = p.r;
      take = collector<RelayFrame['head']>((head, body) => {
        calls.delete(p.c);
        void serveCall(db, target, p.c, { head, body });
      });
      calls.set(p.c, take);
      // parts that never all came are forgotten
      setTimeout(() => calls.delete(p.c), 120_000).unref();
    }
    take(p);
  });
}

/**
 * A process that holds no tunnel (cc-sys) sends its calls across, with a LISTEN connection of its own
 * opened on the first such call; where cc-app runs in the same process its connection is used.
 * Returns how to close it.
 */
export function relayFrom(db: Db): () => Promise<void> {
  if (bus) return async () => {};
  const notes = notifications(db);
  bus = { db, notes, listening: null };
  return () => notes.close();
}

/** What a link that failed answers across: the caller rejects with its message. */
const RELAY_ERROR = 'relay_error';

async function serveCall(db: Db, target: string, callId: string, f: RelayFrame) {
  const link = linkOf(target);
  const failed = (e: unknown): RelayFrame => ({
    head: { [RELAY_ERROR]: e instanceof Error ? e.message : String(e) },
    body: Buffer.alloc(0),
  });
  const answer = link
    ? await link(f, AbortSignal.timeout(120_000)).catch(failed)
    : failed(new Error('not connected'));
  await notify(db, ANSWERS, { c: callId, h: answer.head }, answer.body).catch(() => {});
}

const offline = (): PluginAnswer => ({
  status: 502,
  headers: { 'content-type': 'text/plain' },
  body: Buffer.from('the executor is not connected'),
});

async function listenAnswers(b: NonNullable<typeof bus>) {
  b.listening ??= b.notes.on(ANSWERS, (payload) => {
    try {
      const p = JSON.parse(payload) as Part;
      waiting.get(p.c)?.(p);
    } catch {
      // not ours
    }
  });
  await b.listening;
}

/**
 * One call down the connection to `target`; rejects when it is not connected to this process and no
 * other process can be asked, when the link fails, or when `signal` aborts first.
 */
export async function relayFrame(
  target: string,
  frame: RelayFrame,
  signal: AbortSignal,
): Promise<RelayFrame> {
  const link = linkOf(target);
  if (link) return link(frame, signal);
  const b = bus;
  if (!b) throw new Error('not connected');
  await listenAnswers(b);
  const callId = crypto.randomUUID();
  return new Promise<RelayFrame>((resolve, reject) => {
    const stop = () => {
      waiting.delete(callId);
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    signal.addEventListener('abort', stop, { once: true });
    waiting.set(
      callId,
      collector<RelayFrame['head']>((head, body) => {
        waiting.delete(callId);
        signal.removeEventListener('abort', stop);
        if (typeof head[RELAY_ERROR] === 'string') reject(new Error(head[RELAY_ERROR]));
        else resolve({ head, body });
      }),
    );
    notify(b.db, CALLS, { c: callId, r: target, h: frame.head }, frame.body).catch((e: unknown) => {
      waiting.delete(callId);
      signal.removeEventListener('abort', stop);
      reject(e instanceof Error ? e : new Error(String(e)));
    });
  });
}

/**
 * One call to a plugin service on an executor; rejects when the executor is not connected to this
 * process and no other process can be asked, or when `signal` aborts first.
 */
export async function relayCall(
  runnerId: string,
  req: PluginRequest,
  signal: AbortSignal,
): Promise<PluginAnswer> {
  const f = await relayFrame(runnerTarget(runnerId), frameOf(req), signal);
  return { ...(f.head as Omit<PluginAnswer, 'body'>), body: f.body };
}

/** 经执行器隧道给团队执行器发一条电脑控制指令（env.ensure / suspend / destroy / status，AC8c） */
export async function relayEnvCall<T>(
  runnerId: string,
  method: TunnelEnvMethod,
  params: Record<string, unknown>,
  signal: AbortSignal,
): Promise<T> {
  const f = await relayFrame(
    runnerEnvTarget(runnerId),
    { head: { method, params }, body: Buffer.alloc(0) },
    signal,
  );
  return f.head.result as T;
}
