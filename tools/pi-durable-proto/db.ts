import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';

// 临时容器只监听本机、免密登录，用完就删
const [host, port] = (process.env.PROTO_PG ?? '127.0.0.1:55439').split(':');
const connect = (user: string, max: number) =>
  new pg.Pool({ host, port: Number(port), database: 'proto', user, max });
export const admin = () => connect('postgres', 4);
export const app = (max = 20) => connect('pd_app', max);

export async function reset(pool: pg.Pool) {
  await pool.query(fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
}
export async function newSession(pool: pg.Pool, leaseToken = 0) {
  const s = { sessionId: randomUUID() as string, workspaceId: randomUUID() as string };
  await pool.query(
    'insert into pd.sessions (session_id, workspace_id, lease_token) values ($1, $2, $3)',
    [s.sessionId, s.workspaceId, leaseToken],
  );
  return s;
}
