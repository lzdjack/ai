// pnpm gen 的一步：按建表助手登记的租户表重新生成 src/db/sql/security.sql，
// 按内置角色定义重新生成 src/db/sql/builtin-roles.sql。
import fs from 'node:fs';
import { BUILTIN_ROLES_SQL, SECURITY_SQL } from './migrate.ts';
import { builtinRolesSql, securitySql } from './security.ts';

fs.writeFileSync(SECURITY_SQL, securitySql());
fs.writeFileSync(BUILTIN_ROLES_SQL, builtinRolesSql());
