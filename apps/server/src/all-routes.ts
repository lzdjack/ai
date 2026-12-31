// 服务端登记的全部接口：生成 openapi.json、检查有没有漏掉的操作（docs/10 §3.3）都从这里读。
// 只登记路由、不连库：数据库给一个什么都查不到的空壳（实时推送启动时要监听、读一次近期退出），
// 其余设置给空壳，路由注册时不会用到它们。
import { drizzle } from 'drizzle-orm/node-postgres';
import type { RouteOptions } from 'fastify';
import type pg from 'pg';
import { buildApp } from './app.ts';
import type { Db } from './db/client.ts';
import * as schema from './db/schema/index.ts';

export async function allRoutes(): Promise<RouteOptions[]> {
  const routes: RouteOptions[] = [];
  // 每条查询都答「没有行」
  const none = async () => ({ rows: [], fields: [], rowCount: 0 });
  const pool = {
    query: none,
    connect: async () => ({ query: none, release() {}, on() {} }),
    on() {},
  };
  const db = {
    pool,
    orm: drizzle({ client: pool as unknown as pg.Pool, schema, casing: 'snake_case' }),
    close: async () => {},
  } as unknown as Db;
  const app = buildApp({
    db,
    runner: {} as never,
    accounts: {} as never,
    sources: {} as never,
    onRoute: (r) => void routes.push(r),
  });
  await app.ready();
  await app.close();
  return routes;
}
