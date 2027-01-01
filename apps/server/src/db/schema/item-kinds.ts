// 事项的种类（docs/10 §8.7、§8.9）。没改过的自带种类没有行，用代码里的默认值（service/item-kind-service.ts）。
import type { ItemKindSpec } from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { deletion, enumCheck, users, workspaceTable } from './tenant.ts';

export const itemKinds = workspaceTable(
  'item_kinds',
  {
    ...deletion(),
    /** 事项上写的就是它：自带的是 bug、requirement，团队加的是这一行的编号 */
    kind: text().notNull(),
    /** 现在用的开头字母，和现在这一版写的一样：不重复要靠库里的唯一索引 */
    prefix: text().notNull(),
    /** 0：只停用过，内容没改过 */
    currentVersionNo: integer().notNull().default(0),
    off: boolean().notNull().default(false),
  },
  (t) => [
    uniqueIndex('item_kinds_kind_key')
      .on(t.workspaceId, t.kind)
      .where(sql`deleted_at is null`),
    // 自带的两种共用一个
    uniqueIndex('item_kinds_prefix_key')
      .on(t.workspaceId, t.prefix)
      .where(sql`deleted_at is null and kind not in ('bug', 'requirement')`),
    check('item_kinds_prefix_check', sql`prefix ~ '^[A-Z]{1,4}$'`),
  ],
);

/** 每次改存一整份，不改以前的 */
export const itemKindVersions = workspaceTable(
  'item_kind_versions',
  {
    itemKindId: uuid().notNull(),
    versionNo: integer().notNull(),
    spec: jsonb().$type<ItemKindSpec>().notNull(),
    origin: text().$type<'edit' | 'default' | 'revert'>().notNull(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    foreignKey({
      name: 'item_kind_versions_kind_fk',
      columns: [t.workspaceId, t.itemKindId],
      foreignColumns: [itemKinds.workspaceId, itemKinds.id],
    }),
    unique('item_kind_versions_no_key').on(t.itemKindId, t.versionNo),
    enumCheck('item_kind_versions_origin_check', 'origin', ['edit', 'default', 'revert']),
  ],
  { appendOnly: true, audit: false },
);
