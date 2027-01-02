// The client WebSocket (docs/06 §3.7): opened with a 15-second one-time ticket, bound to (user,
// workspace). The relay NOTIFYs `cc_change` with a workspace id after it numbered new changes; each
// connection of that workspace then reads the changes after its last sequence number inside the
// user's own RLS context, so a client only ever receives rows it could have queried. Reconnecting
// with `since` replays the gap; a gap beyond the window asks the client to reload (resync_required).
// A page that has just read its screens knows no number yet: it asks for the `recent` changes instead.
// A password reset or change NOTIFYs `cc_signed_out`: the user's connections are cut and access tokens issued
// before it stop being accepted (06 §10.1), without asking the database on each request.
// A NOTIFY may also arrive while a connection is being opened, between its two round trips to the
// database: a sign-out is remembered for it until its ticket says whose it is, and it is registered
// before its position is read, its changes waiting for the hello.
// A connection a program opened with an access key (docs/10 §9.3) receives no workspace changes, only the
// conversations of that key it watches; ending the key NOTIFYs `cc_key_ended` and cuts it at once.
import type { AiWatch, WsEnvelope } from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { withWorkspaceTx, type Db } from '../db/client.ts';
import { changeStream, wsTickets } from '../db/schema/index.ts';
import { keyIn } from '../service/access-key-service.ts';
import { consumeWsTicket, recentSignOuts, type TicketChannel } from '../repo/account-repo.ts';
import { ACCESS_TTL_SECONDS, randomToken, sha256 } from '../service/auth-crypto.ts';
import { pgCode } from '../service/errors.ts';
import type { Notifications } from './notifications.ts';
import { startAiStream, type AiConn } from './ai-stream.ts';
import { ofChanges, workUpdated } from './work-updated.ts';

export const RESYNC_WINDOW = 1000;
export const TICKET_SECONDS = 15;
export const RECENT_MAX_MS = 60_000;
/** the longest a timer can wait; a key that lives longer reconnects */
const TIMER_MAX = 2 ** 31 - 1;

/** Where a connection goes on from: after a change number, or the last so many ms; null: from now. */
export type From = { since: number } | { recent: number } | null;

export type WsChannel = Exclude<TicketChannel, 'admin_handoff' | 'cli_login'>;

interface Socket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'close', fn: () => void): unknown;
  on(event: 'message', fn: (data: unknown) => void): unknown;
}

interface Conn extends AiConn {
  userId: string;
  workspaceId: string;
  last: number;
  socket: Socket;
  pumping: Promise<void>;
  /** 登录钥匙到期时断开 */
  until?: NodeJS.Timeout;
}

export interface Hub {
  /** `client` for the workbench, `admin` for /admin: each socket takes only its own channel's tickets */
  issueTicket(
    userId: string,
    workspaceId: string,
    channel?: WsChannel,
    accessKeyId?: string,
  ): Promise<{ ticket: string; expires_in: number }>;
  /** returns false when the ticket is not valid (the caller closes the socket) */
  attach(socket: Socket, ticket: string, from: From, channel?: WsChannel): Promise<boolean>;
  /** whether the user's sessions were ended after this access token was issued */
  signedOut(userId: string, issuedAt: number): boolean;
  close(): Promise<void>;
}

const env = (op: WsEnvelope['op'], data: unknown) =>
  JSON.stringify({ v: 1, op, ts: new Date().toISOString(), data });

export async function startHub(db: Db, notes: Notifications): Promise<Hub> {
  const conns = new Map<string, Set<Conn>>();
  const ai = await startAiStream(db, notes, function* () {
    for (const set of conns.values()) yield* set;
  });
  // when each user's sessions ended, kept as long as an access token issued before could still live
  const signedOutAt = new Map<string, number>();
  // for each ticket being taken, the users signed out and the keys ended meanwhile
  const taking = new Set<Set<string>>();
  const signOut = (userId: string, at: number) => {
    const oldest = Date.now() - ACCESS_TTL_SECONDS * 1000;
    for (const [u, a] of signedOutAt) if (a < oldest) signedOutAt.delete(u);
    signedOutAt.set(userId, at);
  };
  // listened to before the recent ones are read, so none falls in between
  await notes.on('cc_signed_out', (payload) => {
    const { user_id, at } = JSON.parse(payload) as { user_id: string; at: number };
    signOut(user_id, at);
    for (const ended of taking) ended.add(user_id);
    for (const set of conns.values())
      for (const c of set) if (c.userId === user_id) c.socket.close(4001, 'signed out');
  });
  await notes.on('cc_key_ended', (key) => {
    for (const ended of taking) ended.add(key);
    for (const set of conns.values())
      for (const c of set) if (c.key === key) c.socket.close(4001, 'key ended');
  });
  for (const r of await recentSignOuts(db.orm, ACCESS_TTL_SECONDS)) signOut(r.user_id, r.at);

  // no longer a member: cut the connection (06 §3.7 close 4003)
  const cutIfLeft = (c: Conn, e: unknown) => {
    const left = pgCode(e) === '42501';
    if (left) c.socket.close(4003, 'membership ended');
    return left;
  };

  const pump = (c: Conn) => {
    c.pumping = c.pumping.then(async () => {
      if (!conns.get(c.workspaceId)?.has(c)) return;
      try {
        const rows = await withWorkspaceTx(
          db,
          { userId: c.userId, workspaceId: c.workspaceId },
          (tx) =>
            tx
              .select()
              .from(changeStream)
              .where(gt(changeStream.streamSeq, c.last))
              .orderBy(asc(changeStream.streamSeq))
              .limit(500),
        );
        for (const r of rows) {
          c.last = r.streamSeq!;
          c.socket.send(
            env('change', {
              seq: r.streamSeq,
              entity: r.entity,
              entity_id: r.entityId,
              op: r.op,
              rev: r.entityRev,
              row: r.row,
              by_ai: r.byAi,
            }),
          );
        }
        for (const m of workUpdated(ofChanges(rows))) c.socket.send(m);
        if (rows.length === 500) pump(c);
      } catch (e) {
        cutIfLeft(c, e);
      }
    });
  };

  await notes.on('cc_change', (ws) => {
    for (const c of conns.get(ws) ?? []) if (!c.key) pump(c);
  });

  return {
    async issueTicket(userId, workspaceId, channel = 'client', accessKeyId) {
      // membership is checked here too, so a ticket is never issued for a foreign workspace
      await withWorkspaceTx(db, { userId, workspaceId }, async () => {});
      const ticket = randomToken(24);
      await db.orm.insert(wsTickets).values({
        userId,
        workspaceId,
        channel,
        accessKeyId,
        tokenHash: sha256(ticket),
        expiresAt: new Date(Date.now() + TICKET_SECONDS * 1000),
      });
      return { ticket, expires_in: TICKET_SECONDS };
    },

    async attach(socket, ticket, from, channel = 'client') {
      let closed = false;
      let c: Conn | null = null;
      const forget = () => {
        if (!c) return;
        clearTimeout(c.until);
        conns.get(c.workspaceId)?.delete(c);
      };
      socket.on('close', () => {
        closed = true;
        forget();
      });

      const ended = new Set<string>();
      taking.add(ended);
      let t: Awaited<ReturnType<typeof consumeWsTicket>>;
      try {
        t = await consumeWsTicket(db.orm, sha256(ticket), channel);
      } finally {
        taking.delete(ended);
      }
      if (!t || ended.has(t.user_id) || (t.access_key_id && ended.has(t.access_key_id)))
        return false;
      if (closed) return true;

      // registered from here on: a sign-out closes it, a change waits in `pumping` for the hello
      let opened!: () => void;
      const conn: Conn = {
        userId: t.user_id,
        workspaceId: t.workspace_id,
        last: 0,
        socket,
        pumping: new Promise((r) => (opened = r)),
        ...(t.access_key_id ? { key: t.access_key_id } : {}),
      };
      c = conn;
      const set = conns.get(conn.workspaceId) ?? new Set();
      set.add(conn);
      conns.set(conn.workspaceId, set);
      try {
        if (conn.key) {
          const k = await withWorkspaceTx(db, conn, (tx) => keyIn(tx, conn.key!));
          if (!k) {
            forget();
            return false;
          }
          conn.until = setTimeout(
            () => socket.close(4001, 'key ended'),
            Math.min(Math.max(k.expiresAt.getTime() - Date.now(), 0), TIMER_MAX),
          );
          conn.until.unref();
        }
        const recent = from && 'recent' in from ? from.recent : 0;
        const [at] = await withWorkspaceTx(db, conn, (tx) => {
          // the time a change was written, not its number: numbers are given after the commit
          const latest = tx
            .select({ seq: changeStream.streamSeq, createdAt: changeStream.createdAt })
            .from(changeStream)
            .where(
              and(
                eq(changeStream.workspaceId, conn.workspaceId),
                isNotNull(changeStream.streamSeq),
              ),
            )
            .orderBy(desc(changeStream.streamSeq))
            .limit(recent ? RESYNC_WINDOW + 1 : 1)
            .as('latest');
          return tx
            .select({
              top: sql<number>`coalesce(max(${latest.seq}), 0)`.mapWith(Number),
              before: sql<number | null>`min(${latest.seq}) filter (
                where ${latest.createdAt} >= now() - ${recent} * interval '1 millisecond') - 1`.mapWith(
                Number,
              ),
            })
            .from(latest);
        });
        const top = at!.top;
        const since = !from || conn.key ? null : 'since' in from ? from.since : (at!.before ?? top);
        conn.last = top;
        if (since !== null && top - since <= RESYNC_WINDOW) conn.last = since;
        else if (since !== null) socket.send(env('resync_required', { from: since }));
        socket.send(env('hello', { workspace_id: conn.workspaceId, seq: conn.last, head: top }));
        if (conn.last < top) pump(conn);
        // 工作台的连接上行只有一种：在看哪些 AI 会话（06 §16.9）
        if (channel === 'client') {
          // 一条一条来：每条都整个替换在看的会话，后说的不能先办完
          let watched = Promise.resolve();
          socket.on('message', (raw) => {
            let m: AiWatch;
            try {
              m = JSON.parse(String(raw)) as AiWatch;
            } catch {
              return;
            }
            if (m?.op !== 'ai.watch' || !Array.isArray(m.sessions)) return;
            watched = watched
              .then(() => ai.watch(conn, m))
              .catch((e: unknown) => {
                if (!cutIfLeft(conn, e)) socket.close(1011, 'error');
              });
          });
        }
      } catch (e) {
        forget();
        if (!cutIfLeft(conn, e)) throw e;
      } finally {
        opened();
      }
      return true;
    },

    signedOut: (userId, issuedAt) => issuedAt < (signedOutAt.get(userId) ?? 0),

    async close() {
      for (const set of conns.values())
        for (const c of set) c.socket.close(1001, 'server shutting down');
      conns.clear();
    },
  };
}
