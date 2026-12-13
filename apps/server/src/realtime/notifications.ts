// The server process's one LISTEN connection, shared by everything that waits for a NOTIFY (the
// change stream and sign-outs in hub.ts, executor revocations in runner-tunnel.ts): a held
// connection is one less in the pool, so each process holds exactly one. When the database drops it, it is
// opened again; what was sent in between is lost, so whoever waits for a NOTIFY also looks by itself.
import type pg from 'pg';
import type { Db } from '../db/client.ts';

export interface Notifications {
  /** calls `fn` with the payload of every NOTIFY on `channel` (a constant name, not user input) */
  on(channel: string, fn: (payload: string) => void): Promise<void>;
  close(): Promise<void>;
}

const RECONNECT_MS = 1_000;

export function notifications(db: Db): Notifications {
  const handlers = new Map<string, ((payload: string) => void)[]>();
  let client: Promise<pg.PoolClient> | null = null;
  let closed = false;
  let retry: NodeJS.Timeout | undefined;

  const connect = () => {
    if (client) return client;
    const mine: Promise<pg.PoolClient> = db.pool.connect().then((c) => {
      c.on('notification', (n) => {
        for (const fn of handlers.get(n.channel) ?? []) fn(n.payload ?? '');
      });
      c.once('end', () => {
        if (client !== mine) return;
        c.release(true);
        lost();
      });
      return c;
    });
    client = mine;
    mine.catch(() => {
      if (client === mine) client = null;
    });
    return mine;
  };
  const lost = () => {
    client = null;
    if (!closed) retry = setTimeout(() => void again(), RECONNECT_MS);
  };
  const again = async () => {
    try {
      const c = await connect();
      for (const channel of handlers.keys()) await c.query(`listen ${channel}`);
    } catch {
      // not even connected; a connection lost again says so itself (`end`)
      if (!client) lost();
    }
  };
  return {
    async on(channel, fn) {
      const c = await connect();
      const list = handlers.get(channel);
      if (list) {
        list.push(fn);
        return;
      }
      handlers.set(channel, [fn]);
      await c.query(`listen ${channel}`);
    },
    async close() {
      closed = true;
      clearTimeout(retry);
      if (!client) return;
      const held = client;
      client = null;
      handlers.clear();
      const c = await held;
      await c.query('unlisten *').catch(() => {});
      c.release();
    },
  };
}
