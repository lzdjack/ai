// pnpm gen 的一步：按路由声明的 TypeBox 重新生成仓库根目录的 openapi.json（OpenAPI 3.0.3，docs/07 §3.2）。
// 只登记路由、不连库：数据库给一个什么都查不到的空壳（实时推送启动时要监听、读一次近期退出），
// 其余设置给空壳，路由注册时不会用到它们。
import fs from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { RouteOptions } from 'fastify';
import type pg from 'pg';
import { buildApp } from './app.ts';
import type { Db } from './db/client.ts';
import * as schema from './db/schema/index.ts';
import { openApiOf } from './openapi.ts';

const OUT = path.resolve(import.meta.dirname, '../../../openapi.json');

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
fs.writeFileSync(OUT, `${JSON.stringify(openApiOf(routes), null, 2)}\n`);
await app.close();
