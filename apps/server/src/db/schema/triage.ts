// 团队同事收单分诊的四张新表（docs/06 §16.18.1、§16.18.2）：
// triage_results、triage_decisions、info_requests、triage_rules，全部 workspaceTable（带 workspace_id、
// 行级隔离、软删、操作记录）。
import {
  INFO_REQUEST_CHANNELS,
  INFO_REQUEST_STATUSES,
  TRIAGE_DECISION_ACTIONS,
  TRIAGE_ERROR_CODES,
  TRIAGE_FIELD_KEYS,
  TRIAGE_RULE_STATUSES,
  TRIAGE_STATUSES,
  TRIAGE_TRIGGERS,
  type TriageConfidence,
  type TriageFieldKey,
} from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { aiSessions } from './ai-colleague.ts';
import { skills } from './skills.ts';
import { enumCheck, users, workspaceTable } from './tenant.ts';
import { tickets } from './tickets.ts';

const ts = () => timestamp({ withTimezone: true });
const big = () => bigint({ mode: 'number' });

/** triage_results.suggestions 的一项（06 §16.18.2）：采纳接口只认存档里的这一份 */
export interface StoredTriageSuggestion {
  key: TriageFieldKey;
  value: string | string[];
  reason: string;
  quote?: string;
  confidence: TriageConfidence;
  rule_id?: string;
  /** 分诊那一刻工单上的原值（机读值，用于 adopt / change 写前比对冲突） */
  previous?: string | string[] | null;
  /** 和分诊时的现值相同，卡上记为「不用改」、不出采纳按钮 */
  same_as_current?: boolean;
}

/** 一次分诊一行（06 §16.18.1、§16.18.2）；同一张单同一时间只跑一个 queued / running */
export const triageResults = workspaceTable(
  'triage_results',
  {
    ticketId: uuid().notNull(),
    runNo: integer().notNull(),
    trigger: text().notNull(),
    requestedBy: uuid().references(() => users.id),
    note: text(),
    status: text().notNull().default('queued'),
    sessionId: uuid(),
    turnId: big(),
    /** 校验通过的分诊卡（suggestion 场合的界面 JSON，失败时为空） */
    card: jsonb(),
    suggestions: jsonb().$type<StoredTriageSuggestion[]>().notNull().default([]),
    missingKeys: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    skillId: uuid(),
    skillVersion: integer(),
    model: text(),
    errorCode: text(),
    errorDetail: text(),
    queuedAt: ts().notNull().defaultNow(),
    startedAt: ts(),
    finishedAt: ts(),
    usage: jsonb(),
  },
  (t) => [
    foreignKey({
      name: 'triage_results_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    foreignKey({
      name: 'triage_results_session_fk',
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [aiSessions.workspaceId, aiSessions.id],
    }),
    foreignKey({
      name: 'triage_results_skill_fk',
      columns: [t.workspaceId, t.skillId],
      foreignColumns: [skills.workspaceId, skills.id],
    }),
    unique('triage_results_ticket_run_key').on(t.ticketId, t.runNo),
    uniqueIndex('triage_results_active_key')
      .on(t.ticketId)
      .where(sql`status in ('queued', 'running') and deleted_at is null`),
    index('triage_results_ws_started_idx').on(t.workspaceId, t.startedAt),
    index('triage_results_ws_created_idx').on(t.workspaceId, t.createdAt),
    enumCheck('triage_results_trigger_check', 'trigger', TRIAGE_TRIGGERS),
    enumCheck('triage_results_status_check', 'status', TRIAGE_STATUSES),
    enumCheck('triage_results_error_check', 'error_code', TRIAGE_ERROR_CODES),
    check('triage_results_run_no_check', sql`run_no >= 1`),
  ],
);

/** 每个字段每次被处理一行（追加，不改；撤销也追加一行；06 §16.18.2） */
export const triageDecisions = workspaceTable(
  'triage_decisions',
  {
    triageResultId: uuid().notNull(),
    ticketId: uuid().notNull(),
    key: text().notNull(),
    action: text().notNull(),
    value: jsonb(),
    previous: jsonb(),
    /** 人点的记人；applied_auto 为空 */
    byUser: uuid().references(() => users.id),
  },
  (t) => [
    foreignKey({
      name: 'triage_decisions_result_fk',
      columns: [t.workspaceId, t.triageResultId],
      foreignColumns: [triageResults.workspaceId, triageResults.id],
    }),
    foreignKey({
      name: 'triage_decisions_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    index('triage_decisions_result_idx').on(t.triageResultId, t.createdAt),
    index('triage_decisions_ticket_key_idx').on(t.ticketId, t.key, t.createdAt),
    enumCheck('triage_decisions_key_check', 'key', TRIAGE_FIELD_KEYS),
    enumCheck('triage_decisions_action_check', 'action', TRIAGE_DECISION_ACTIONS),
  ],
  { appendOnly: true },
);

/** 问提单人补充信息（06 §16.18.2、§16.18.8） */
export const infoRequests = workspaceTable(
  'info_requests',
  {
    ticketId: uuid().notNull(),
    triageResultId: uuid().notNull(),
    keys: text().array().notNull(),
    channel: text().notNull(),
    status: text().notNull(),
    body: text().notNull().default(''),
    confirmedBy: uuid().references(() => users.id),
    sentAt: ts(),
    externalCommentId: text(),
    answer: jsonb(),
    answeredAt: ts(),
  },
  (t) => [
    foreignKey({
      name: 'info_requests_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    foreignKey({
      name: 'info_requests_result_fk',
      columns: [t.workspaceId, t.triageResultId],
      foreignColumns: [triageResults.workspaceId, triageResults.id],
    }),
    index('info_requests_ticket_idx').on(t.ticketId, t.createdAt),
    index('info_requests_ws_created_idx').on(t.workspaceId, t.createdAt),
    enumCheck('info_requests_channel_check', 'channel', INFO_REQUEST_CHANNELS),
    enumCheck('info_requests_status_check', 'status', INFO_REQUEST_STATUSES),
    check('info_requests_keys_check', sql`cardinality(keys) >= 1`),
  ],
);

/** 分诊规则（06 §16.18.2、§16.18.11）：只给团队同事分诊用，不进任何人的记忆 */
export const triageRules = workspaceTable(
  'triage_rules',
  {
    text: text().notNull(),
    status: text().notNull().default('pending'),
    proposedBy: uuid()
      .notNull()
      .references(() => users.id),
    fromTicketId: uuid(),
    decidedBy: uuid().references(() => users.id),
    decidedAt: ts(),
    rejectReason: text(),
    usedCount: integer().notNull().default(0),
  },
  (t) => [
    foreignKey({
      name: 'triage_rules_ticket_fk',
      columns: [t.workspaceId, t.fromTicketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    index('triage_rules_ws_status_idx').on(t.workspaceId, t.status, t.createdAt),
    index('triage_rules_proposer_pending_idx')
      .on(t.workspaceId, t.proposedBy)
      .where(sql`status = 'pending' and deleted_at is null`),
    enumCheck('triage_rules_status_check', 'status', TRIAGE_RULE_STATUSES),
    check('triage_rules_used_count_check', sql`used_count >= 0`),
  ],
);
