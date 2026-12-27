// 操作清单里的操作做过哪些（docs/10 §6.5、§13.2）。
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { CLIENT_SOURCES, LOGIN_CLIENTS, type LoginClient } from '../events.ts';
import { enumCheck, projects, users, workspaceTable } from './tenant.ts';

/**
 * 做成了的一次操作，和它改的数据在同一个事务里写，要么都有要么都没有。同一个人的同一个编号再来，就给 result，不再做
 * 一遍。它改出来的操作记录（events.request_id）记着这一行的编号，据此知道是怎么来的。
 */
export const actionRuns = workspaceTable(
  'action_runs',
  {
    /** 操作清单里的编号，例如 item.send_back */
    action: text().notNull(),
    /** 这次操作的编号：按钮每次点击一个，AI 每次调用一个 */
    runKey: text().notNull(),
    /** 编号相同、内容不同的不能当成同一次 */
    argsDigest: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    projectId: uuid(),
    targetType: text().notNull(),
    targetId: uuid().notNull(),
    clientSource: text().notNull(),
    /** AI 照人的话做的：那句话是在哪种客户端上说的 */
    saidVia: text().$type<LoginClient>(),
    /** 出了确认卡的：谁点的、在哪种客户端上点的 */
    confirmedBy: uuid().references(() => users.id),
    confirmedVia: text().$type<LoginClient>(),
    /** 哪个会话里的哪一句；原话只有会话的主人读得到 */
    sessionId: uuid(),
    entryId: bigint({ mode: 'number' }),
    result: jsonb().$type<Record<string, unknown>>().notNull(),
    tookMs: integer().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'action_runs_project_fk',
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    unique('action_runs_key').on(t.workspaceId, t.userId, t.runKey),
    index('action_runs_target_idx').on(t.workspaceId, t.targetType, t.targetId),
    enumCheck('action_runs_client_source_check', 'client_source', CLIENT_SOURCES),
    enumCheck('action_runs_said_via_check', 'said_via', LOGIN_CLIENTS),
    enumCheck('action_runs_confirmed_via_check', 'confirmed_via', LOGIN_CLIENTS),
    check('action_runs_confirmed_check', sql`(confirmed_by is null) = (confirmed_via is null)`),
    check('action_runs_said_check', sql`(session_id is null) = (entry_id is null)`),
  ],
  { audit: false, mixedProject: true, appendOnly: true },
);
