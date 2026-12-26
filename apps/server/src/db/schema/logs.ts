// Server logs the AI may look in while it fixes a ticket (docs/06 §16.23.1 第 1、22 条): which logs a
// project has, and what was looked for in them. What a log says is in neither.
import { LOG_LOOKUP_OUTCOMES, LOG_SOURCE_KINDS } from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { runners } from './runner.ts';
import { deletion, enumCheck, projectTable } from './tenant.ts';
import { environments, tickets } from './tickets.ts';

/** what 试一下 found last; `line` is the log's last record, masked */
export interface LastLogCheck {
  at: string;
  timed: boolean;
  line: string | null;
}

export const logSources = projectTable(
  'log_sources',
  {
    ...deletion(),
    name: text().notNull(),
    environmentId: uuid().notNull(),
    kind: text().notNull(),
    enabled: boolean().notNull().default(false),
    /** files on an executor's computer */
    runnerId: uuid(),
    paths: text().array(),
    /** a service that fills logs.search@1, and what the log is called there */
    moduleId: text(),
    remoteSource: text(),
    /** null: that computer's */
    timezone: text(),
    lastCheck: jsonb().$type<LastLogCheck>(),
  },
  (t) => [
    foreignKey({
      name: 'log_sources_env_fk',
      columns: [t.workspaceId, t.environmentId],
      foreignColumns: [environments.workspaceId, environments.id],
    }),
    foreignKey({
      name: 'log_sources_runner_fk',
      columns: [t.workspaceId, t.runnerId],
      foreignColumns: [runners.workspaceId, runners.id],
    }),
    enumCheck('log_sources_kind_check', 'kind', LOG_SOURCE_KINDS),
    check('log_sources_name_check', sql`char_length(name) between 1 and 40`),
    check(
      'log_sources_place_check',
      sql`(kind = 'files' and runner_id is not null and coalesce(cardinality(paths), 0) between 1 and 10
           and module_id is null and remote_source is null)
        or (kind = 'service' and module_id is not null and coalesce(char_length(remote_source), 0) between 1 and 200
           and runner_id is null and paths is null)`,
    ),
    uniqueIndex('log_sources_name_key')
      .on(t.projectId, t.environmentId, t.name)
      .where(sql`deleted_at is null`),
  ],
);

/** One row per time the AI looked: never changed, never what the log said. */
export const logLookups = projectTable(
  'log_lookups',
  {
    logSourceId: uuid().notNull(),
    ticketId: uuid().notNull(),
    sessionId: uuid().notNull(),
    toolCallId: text().notNull(),
    roundNo: integer(),
    /** masked */
    query: text().notNull(),
    timeFrom: timestamp({ withTimezone: true }),
    timeTo: timestamp({ withTimezone: true }),
    /** when the earliest record found was written */
    firstAt: timestamp({ withTimezone: true }),
    found: integer().notNull().default(0),
    truncated: boolean().notNull().default(false),
    outcome: text().notNull(),
    /** what they were called then */
    sourceName: text().notNull(),
    environmentName: text().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'log_lookups_source_fk',
      columns: [t.workspaceId, t.logSourceId],
      foreignColumns: [logSources.workspaceId, logSources.id],
    }),
    foreignKey({
      name: 'log_lookups_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    enumCheck('log_lookups_outcome_check', 'outcome', LOG_LOOKUP_OUTCOMES),
    index('log_lookups_project_idx').on(t.projectId, t.createdAt),
    index('log_lookups_ticket_idx').on(t.ticketId, t.createdAt),
    index('log_lookups_source_idx').on(t.logSourceId, t.createdAt),
  ],
  { audit: false, definerAccess: true, appendOnly: true },
);
