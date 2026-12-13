// Calls to plugin services the workspace's executors run (docs/06 §12.6 第 4 条, M3t). The core never
// connects to such a service: a call goes down the executor's control tunnel, the executor passes it to
// the service on its own loopback and sends the answer back the same way.
//
// A tunnel lives in one cc-app process, a call may start in any process (cc-sys runs plugin steps and
// events). A process holding the executor's tunnel puts the call down it itself; any other sends it as
// NOTIFYs on CALLS, the process holding the tunnel answers on ANSWERS, both in parts small enough for a
// NOTIFY. Nobody holding it: no answer, and the caller's own timeout ends the call.
import crypto from 'node:crypto';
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

/** A tunnel of this process to one executor: puts a call down it and resolves with the answer. */
export type RelayLink = (req: PluginRequest, signal: AbortSignal) => Promise<PluginAnswer>;

const links = new Map<string, Set<RelayLink>>();

/** A tunnel to `runnerId` opened in this process; the function returned forgets it again. */
export function linkRunner(runnerId: string, link: RelayLink): () => void {
  const set = links.get(runnerId) ?? new Set();
  links.set(runnerId, set.add(link));
  return () => {
    set.delete(link);
    if (!set.size && links.get(runnerId) === set) links.delete(runnerId);
  };
}

/** the newest tunnel to the executor in this process, if any */
const linkOf = (runnerId: string) => [...(links.get(runnerId) ?? [])].at(-1) ?? null;

// ---------- across processes ----------

const CALLS = 'runner_plugin_call';
const ANSWERS = 'runner_plugin_answer';
/** base64 characters of a body in one NOTIFY (its payload is at most 8000 bytes) */
const NOTIFY_CHARS = 6000;

interface Part {
  /** the call */
  c: string;
  /** the executor, on CALLS */
  r?: string;
  i: number;
  n: number;
  /** the head, in the first part */
  h?: Omit<PluginRequest, 'body'> | Omit<PluginAnswer, 'body'>;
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
      const runnerId = p.r;
      take = collector<Omit<PluginRequest, 'body'>>((head, body) => {
        calls.delete(p.c);
        void serveCall(db, runnerId, p.c, { ...head, body });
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

async function serveCall(db: Db, runnerId: string, callId: string, req: PluginRequest) {
  const link = linkOf(runnerId);
  const answer: PluginAnswer = link
    ? await link(req, AbortSignal.timeout(120_000)).catch(() => offline())
    : offline();
  const { body, ...head } = answer;
  await notify(db, ANSWERS, { c: callId, h: head }, body).catch(() => {});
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
 * One call to a plugin service on an executor; rejects when the executor is not connected to this
 * process and no other process can be asked, or when `signal` aborts first.
 */
export async function relayCall(
  runnerId: string,
  req: PluginRequest,
  signal: AbortSignal,
): Promise<PluginAnswer> {
  const link = linkOf(runnerId);
  if (link) return link(req, signal);
  const b = bus;
  if (!b) throw new Error('the executor is not connected');
  await listenAnswers(b);
  const callId = crypto.randomUUID();
  return new Promise<PluginAnswer>((resolve, reject) => {
    const stop = () => {
      waiting.delete(callId);
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    signal.addEventListener('abort', stop, { once: true });
    waiting.set(
      callId,
      collector<Omit<PluginAnswer, 'body'>>((head, body) => {
        waiting.delete(callId);
        signal.removeEventListener('abort', stop);
        resolve({ ...head, body });
      }),
    );
    const { body, ...head } = req;
    notify(b.db, CALLS, { c: callId, r: runnerId, h: head }, body).catch((e: unknown) => {
      waiting.delete(callId);
      signal.removeEventListener('abort', stop);
      reject(e instanceof Error ? e : new Error(String(e)));
    });
  });
}
