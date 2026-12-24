// 全队共用的记住的（docs/06 §16.20.1 第 9 条）：修单和分单时带上的一句话。只有本人的在 memory_items。
import {
  AI_TRUST,
  LESSON_MATCH_MAX,
  LESSON_SOURCES,
  LESSON_STATUSES,
  LESSON_TEXT_MAX,
  LESSON_USES,
} from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  text,
  timestamp,
  uuid,
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core';
import { deletion, enumCheck, projects, users, workspaceTable } from './tenant.ts';
import { tickets } from './tickets.ts';

export const sharedLessons = workspaceTable(
  'shared_lessons',
  {
    ...deletion(),
    /** 空 = 全团队；分单用、说的是代码在哪时是它指向的项目 */
    projectId: uuid(),
    usedFor: text().notNull().default('fix'),
    text: text().notNull(),
    status: text().notNull().default('pending'),
    proposedBy: uuid()
      .notNull()
      .references(() => users.id),
    decidedBy: uuid().references(() => users.id),
    decidedAt: timestamp({ withTimezone: true }),
    rejectReason: text(),
    source: text().notNull(),
    /** 代码在哪：原单里逐字的一小段，由系统拿去匹配，不进系统提示 */
    match: text(),
    /** 从打回里学用（第 26 条） */
    topic: text(),
    sourceTicketId: uuid(),
    sourceTrust: text().notNull(),
    /** 生效时换掉的那条 */
    replacesId: uuid(),
    /** 起草时依据的单 */
    ticketIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'shared_lessons_project_fk',
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    foreignKey({
      name: 'shared_lessons_ticket_fk',
      columns: [t.workspaceId, t.sourceTicketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    foreignKey({
      name: 'shared_lessons_replaces_fk',
      columns: [t.workspaceId, t.replacesId],
      foreignColumns: [t.workspaceId, t.id],
    }),
    index('shared_lessons_use_idx')
      .on(t.workspaceId, t.usedFor, t.status, t.projectId)
      .where(sql`deleted_at is null`),
    index('shared_lessons_proposer_pending_idx')
      .on(t.workspaceId, t.proposedBy)
      .where(sql`status = 'pending' and deleted_at is null`),
    enumCheck('shared_lessons_used_for_check', 'used_for', LESSON_USES),
    enumCheck('shared_lessons_status_check', 'status', LESSON_STATUSES),
    enumCheck('shared_lessons_source_check', 'source', LESSON_SOURCES),
    enumCheck('shared_lessons_source_trust_check', 'source_trust', AI_TRUST),
    check(
      'shared_lessons_text_check',
      sql.raw(`char_length(text) between 1 and ${LESSON_TEXT_MAX}`),
    ),
    // 只有分单用的才说代码在哪，说了就要有指向的项目
    check(
      'shared_lessons_match_check',
      sql.raw(
        `case when used_for = 'triage' then (match is null) = (project_id is null) and coalesce(char_length(match), 1) between 1 and ${LESSON_MATCH_MAX} else match is null end`,
      ),
    ),
  ],
  { mixedProject: true },
);
