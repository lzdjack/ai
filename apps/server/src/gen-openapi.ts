// pnpm gen 的一步：按路由声明的 TypeBox 重新生成仓库根目录的 openapi.json（OpenAPI 3.0.3，docs/07 §3.2）。
import fs from 'node:fs';
import path from 'node:path';
import { allRoutes } from './all-routes.ts';
import { openApiOf } from './openapi.ts';

const OUT = path.resolve(import.meta.dirname, '../../../openapi.json');
fs.writeFileSync(OUT, `${JSON.stringify(openApiOf(await allRoutes()), null, 2)}\n`);
