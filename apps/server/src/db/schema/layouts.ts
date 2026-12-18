import { UI_SLOTS, type UiSpec } from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import {
  foreignKey,
  integer,
  jsonb,
  text,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { deletion, enumCheck, users, workspaceTable } from './tenant.ts';

export const uiLayouts = workspaceTable(
  'ui_layouts',
  {
    ...deletion(),
    slot: text().notNull(),
    currentVersionNo: integer().notNull(),
  },
  (t) => [
    uniqueIndex('ui_layouts_slot_key')
      .on(t.workspaceId, t.slot)
      .where(sql`deleted_at is null`),
    enumCheck('ui_layouts_slot_check', 'slot', UI_SLOTS),
  ],
);
const content = () => ({
  spec: jsonb().$type<UiSpec>().notNull(),
  note: varchar({ length: 80 }).notNull().default(''),
  skillId: uuid(),
  skillVersionNo: integer(),
});
export const uiLayoutVersions = workspaceTable(
  'ui_layout_versions',
  {
    ...content(),
    layoutId: uuid().notNull(),
    versionNo: integer().notNull(),
    specFormat: integer().notNull(),
    origin: text().$type<'editor' | 'ai_draft' | 'revert'>().notNull(),
    revertedFrom: integer(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    foreignKey({
      name: 'ui_layout_versions_layout_fk',
      columns: [t.workspaceId, t.layoutId],
      foreignColumns: [uiLayouts.workspaceId, uiLayouts.id],
    }),
    unique('ui_layout_versions_no_key').on(t.layoutId, t.versionNo),
    enumCheck('ui_layout_versions_origin_check', 'origin', ['editor', 'ai_draft', 'revert']),
  ],
  { appendOnly: true, audit: false },
);
export const uiLayoutDrafts = workspaceTable(
  'ui_layout_drafts',
  {
    ...content(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    slot: text().notNull(),
    baseVersionNo: integer(),
  },
  () => [],
  { ownerColumn: 'user_id', audit: false, definerAccess: true },
);
