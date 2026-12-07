// The server process's one LISTEN connection, shared by everything that waits for a NOTIFY (the
// change stream and sign-outs in hub.ts, executor revocations in runner-tunnel.ts): a held
// connection is one less in the pool, so each process holds exactly one.
import type pg from 'pg';
import type { Db } from '../db/client.ts';

export interface Notifications {
  /** calls `fn` with the payload of every NOTIFY on `channel` (a constant name, not user input) */
  on(channel: string, fn: (payload: string) => void): Promise<void>;
  close(): Promise<void>;
}

export function notifications(db: Db): Notifications {
  const handlers = new Map<string, ((payload: string) => void)[]>();
  let client: Promise<pg.PoolClient> | null = null;
  const connect = () =>
    (client ??= db.pool.connect().then((c) => {
      c.on('notification', (n) => {
        for (const fn of handlers.get(n.channel) ?? []) fn(n.payload ?? '');
      });
      return c;
    }));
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
      if (!client) return;
      const c = await client;
      client = null;
      handlers.clear();
      await c.query('unlisten *').catch(() => {});
      c.release();
    },
  };
}
