// The client WebSocket (docs/06 §3.7): opened with a 15-second one-time ticket, bound to (user,
// workspace). The relay NOTIFYs `cc_change` with a workspace id after it numbered new changes; each
// connection of that workspace then reads the changes after its last sequence number inside the
// user's own RLS context, so a client only ever receives rows it could have queried. Reconnecting
// with `since` replays the gap; a gap beyond the window asks the client to reload (resync_required).
// A password reset or change NOTIFYs `cc_signed_out`: the user's connections are cut and access tokens issued
// before it stop being accepted (06 §10.1), without asking the database on each request.
import type { WsEnvelope } from '@cloudcraft/core-protocol';
import { and, asc, eq, gt, max } from 'drizzle-orm';
import type pg from 'pg';
import { withWorkspaceTx, type Db } from '../db/client.ts';
import { changeStream, wsTickets } from '../db/schema/index.ts';
import { consumeWsTicket, recentSignOuts, type TicketChannel } from '../repo/account-repo.ts';
import { ACCESS_TTL_SECONDS, randomToken, sha256 } from '../service/auth-crypto.ts';
import { pgCode } from '../service/errors.ts';

export const RESYNC_WINDOW = 1000;
export const TICKET_SECONDS = 15;

export type WsChannel = Exclude<TicketChannel, 'admin_handoff'>;

interface Socket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'close', fn: () => void): unknown;
}

interface Conn {
  userId: string;
  workspaceId: string;
  last: number;
  socket: Socket;
  pumping: Promise<void>;
}

export interface Hub {
  /** `client` for the workbench, `admin` for /admin: each socket takes only its own channel's tickets */
  issueTicket(
    userId: string,
    workspaceId: string,
    channel?: WsChannel,
  ): Promise<{ ticket: string; expires_in: number }>;
  /** returns false when the ticket is not valid (the caller closes the socket) */
  attach(
    socket: Socket,
    ticket: string,
    since: number | null,
    channel?: WsChannel,
  ): Promise<boolean>;
  /** whether the user's sessions were ended after this access token was issued */
  signedOut(userId: string, issuedAt: number): boolean;
  close(): Promise<void>;
}

const env = (op: WsEnvelope['op'], data: unknown) =>
  JSON.stringify({ v: 1, op, ts: new Date().toISOString(), data });

export async function startHub(db: Db): Promise<Hub> {
  const conns = new Map<string, Set<Conn>>();
  const listener: pg.PoolClient = await db.pool.connect();
  await listener.query('listen cc_change');
  await listener.query('listen cc_signed_out');
  // when each user's sessions ended, kept as long as an access token issued before could still live
  const signedOutAt = new Map<string, number>();
  const signOut = (userId: string, at: number) => {
    const oldest = Date.now() - ACCESS_TTL_SECONDS * 1000;
    for (const [u, a] of signedOutAt) if (a < oldest) signedOutAt.delete(u);
    signedOutAt.set(userId, at);
  };
  for (const r of await recentSignOuts(db.orm, ACCESS_TTL_SECONDS)) signOut(r.user_id, r.at);

  const pump = (c: Conn) => {
    c.pumping = c.pumping.then(async () => {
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
            }),
          );
        }
        if (rows.length === 500) pump(c);
      } catch (e) {
        // no longer a member: cut the connection (06 §3.7 close 4003)
        if (pgCode(e) === '42501') c.socket.close(4003, 'membership ended');
      }
    });
  };

  listener.on('notification', (n) => {
    if (n.channel === 'cc_signed_out') {
      const { user_id, at } = JSON.parse(n.payload!) as { user_id: string; at: number };
      signOut(user_id, at);
      for (const set of conns.values())
        for (const c of set) if (c.userId === user_id) c.socket.close(4001, 'signed out');
      return;
    }
    for (const c of conns.get(n.payload ?? '') ?? []) pump(c);
  });

  return {
    async issueTicket(userId, workspaceId, channel = 'client') {
      // membership is checked here too, so a ticket is never issued for a foreign workspace
      await withWorkspaceTx(db, { userId, workspaceId }, async () => {});
      const ticket = randomToken(24);
      await db.orm.insert(wsTickets).values({
        userId,
        workspaceId,
        channel,
        tokenHash: sha256(ticket),
        expiresAt: new Date(Date.now() + TICKET_SECONDS * 1000),
      });
      return { ticket, expires_in: TICKET_SECONDS };
    },

    async attach(socket, ticket, since, channel = 'client') {
      const t = await consumeWsTicket(db.orm, sha256(ticket), channel);
      if (!t) return false;
      const head = await withWorkspaceTx(
        db,
        { userId: t.user_id, workspaceId: t.workspace_id },
        (tx) =>
          tx
            .select({ seq: max(changeStream.streamSeq) })
            .from(changeStream)
            .where(and(eq(changeStream.workspaceId, t.workspace_id))),
      );
      const top = head[0]?.seq ?? 0;
      const c: Conn = {
        userId: t.user_id,
        workspaceId: t.workspace_id,
        last: top,
        socket,
        pumping: Promise.resolve(),
      };
      if (since !== null && top - since <= RESYNC_WINDOW) c.last = since;
      else if (since !== null) socket.send(env('resync_required', { from: since }));
      socket.send(env('hello', { workspace_id: t.workspace_id, seq: c.last }));
      const set = conns.get(c.workspaceId) ?? new Set();
      set.add(c);
      conns.set(c.workspaceId, set);
      socket.on('close', () => set.delete(c));
      if (c.last < top) pump(c);
      return true;
    },

    signedOut: (userId, issuedAt) => issuedAt < (signedOutAt.get(userId) ?? 0),

    async close() {
      for (const set of conns.values())
        for (const c of set) c.socket.close(1001, 'server shutting down');
      conns.clear();
      await listener.query('unlisten *').catch(() => {});
      listener.release();
    },
  };
}
