// 登录钥匙（docs/10 §9.3、§6.7）：一把钥匙是谁的、在哪个空间、给谁用、能做哪些事。
import { ACCESS_KEY_USES, type AccessKeyUse } from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { enumCheck, users, workspaceTable } from './tenant.ts';

const ts = () => timestamp({ withTimezone: true });

/**
 * 原文只在新建时给一次，这里只有摘要。只有本人看得到自己的；作废就是软删，行留着，它的对话里能做什么照旧按它定。
 * 不能改：要换规则就作废重建，免得拿着它的程序忽然能做更多的事。
 */
export const accessKeys = workspaceTable(
  'access_keys',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    name: text().notNull(),
    use: text().$type<AccessKeyUse>().notNull(),
    tokenHash: text().notNull().unique(),
    /** 原文最后几位，认得出是哪把 */
    tail: text().notNull(),
    /** 能做的事；空是本人能做的都行 */
    allowed: text().array(),
    /** my_ai：不用问本人就做的几件 */
    noAsk: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** my_ai：能用本人的记忆 */
    useMemory: boolean().notNull().default(false),
    /** me：能用它点「确认」 */
    canConfirm: boolean().notNull().default(false),
    expiresAt: ts().notNull(),
    lastUsedAt: ts(),
    perMinute: integer().notNull(),
    perDay: integer().notNull(),
  },
  (t) => [
    enumCheck('access_keys_use_check', 'use', ACCESS_KEY_USES),
    check('access_keys_others_check', sql`use <> 'others' or allowed is not null`),
    check('access_keys_my_ai_check', sql`use = 'my_ai' or (no_ask = '{}' and not use_memory)`),
    check('access_keys_confirm_check', sql`use = 'me' or not can_confirm`),
    index('access_keys_user_idx').on(t.workspaceId, t.userId),
  ],
  { audit: false, ownerColumn: 'user_id', definerAccess: true },
);
