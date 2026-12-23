// Intake: triggers, collection runs, unmatched reports and finding people (docs/06 §2.9, §4).
import { sql } from 'drizzle-orm';
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  IDENTITY_ISSUE_STATUSES,
  TRIGGER_DEFAULTS,
  UNMATCHED_STATUSES,
  type FieldCondition,
} from '@cloudcraft/core-protocol';
import { connectors, secretItems } from './sources.ts';
import { enumCheck, projectTable, users, workspaceTable, deletion } from './tenant.ts';
import { tickets } from './tickets.ts';

const ts = () => timestamp({ withTimezone: true });

/**
 * One project's trigger on one ticket-source connector (06 §4.1). `condition` is the plugin's
 * triggerSchema; the mappings turn raw values into the core's (06 §4.3). Reports that entered the
 * target state before collect_since are never collected (no flood of old tickets).
 */
export const triggers = projectTable(
  'triggers',
  {
    ...deletion(),
    connectorId: uuid().notNull(),
    mode: text().notNull().default('poll'),
    webhookSecretId: uuid(),
    pollIntervalSec: integer().notNull().default(TRIGGER_DEFAULTS.poll_interval_sec),
    retryCount: integer().notNull().default(TRIGGER_DEFAULTS.retry_count),
    staleAfterSec: integer().notNull().default(TRIGGER_DEFAULTS.stale_after_sec),
    collectSince: ts().notNull().defaultNow(),
    condition: jsonb().notNull().default({}),
    envFieldMapping: jsonb().notNull().default({}),
    priorityMapping: jsonb().notNull().default({}),
    /** 「字段 · 是其中之一 · 选项」, all of them (06 §4.8) */
    fieldConditions: jsonb().$type<FieldCondition[]>().notNull().default([]),
  },
  (t) => [
    foreignKey({
      name: 'triggers_connector_fk',
      columns: [t.workspaceId, t.connectorId],
      foreignColumns: [connectors.workspaceId, connectors.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'triggers_webhook_secret_fk',
      columns: [t.workspaceId, t.webhookSecretId],
      foreignColumns: [secretItems.workspaceId, secretItems.id],
    }),
    uniqueIndex('triggers_project_connector_key')
      .on(t.projectId, t.connectorId)
      .where(sql`deleted_at is null`),
    index('triggers_connector_idx').on(t.connectorId),
    enumCheck('triggers_mode_check', 'mode', ['poll', 'webhook']),
  ],
);

/**
 * One collection of one connector (06 §4.1): every project's condition is pulled in one go, so a run
 * belongs to the connector. `items` is what happened to each report (01 §10.6 最近收单). The next
 * pull starts from the last successful run's started_at.
 */
export const collectRuns = workspaceTable(
  'collect_runs',
  {
    connectorId: uuid().notNull(),
    startedAt: ts().notNull().defaultNow(),
    finishedAt: ts(),
    ok: boolean(),
    attempts: integer().notNull().default(1),
    error: text(),
    fetched: integer().notNull().default(0),
    created: integer().notNull().default(0),
    items: jsonb().notNull().default([]),
  },
  (t) => [
    foreignKey({
      name: 'collect_runs_connector_fk',
      columns: [t.workspaceId, t.connectorId],
      foreignColumns: [connectors.workspaceId, connectors.id],
    }),
    index('collect_runs_connector_idx').on(t.connectorId, t.startedAt),
  ],
  { audit: false },
);

/**
 * A report no single project took (06 §4.1, §4.5): zero or several projects matched, or it entered
 * and left the target state while collection was down. Kept as the plugin normalised it, until
 * someone assigns a project (the ticket is created then) or archives it.
 */
export const collectUnmatchedItems = workspaceTable(
  'collect_unmatched_items',
  {
    connectorId: uuid().notNull(),
    externalId: text().notNull(),
    deliveryKey: text().notNull(),
    status: text().notNull(),
    candidateProjectIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    item: jsonb().notNull(),
    ticketId: uuid(),
    resolvedBy: uuid().references(() => users.id),
  },
  (t) => [
    foreignKey({
      name: 'collect_unmatched_items_connector_fk',
      columns: [t.workspaceId, t.connectorId],
      foreignColumns: [connectors.workspaceId, connectors.id],
    }),
    uniqueIndex('collect_unmatched_items_key').on(
      t.workspaceId,
      t.connectorId,
      t.externalId,
      t.deliveryKey,
    ),
    enumCheck('collect_unmatched_items_status_check', 'status', UNMATCHED_STATUSES),
  ],
);

/**
 * Who an external user is in the workspace (06 §2.9, §4.4): by connector + the platform's user id,
 * never by display name. Unbinding deletes the row (no deleted_at use: a stale binding must never
 * come back); the event keeps the before snapshot.
 */
export const identities = workspaceTable(
  'identities',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    connectorId: uuid().notNull(),
    externalId: text().notNull(),
    externalDisplay: text().notNull().default(''),
  },
  (t) => [
    foreignKey({
      name: 'identities_connector_fk',
      columns: [t.workspaceId, t.connectorId],
      foreignColumns: [connectors.workspaceId, connectors.id],
    }).onDelete('restrict'),
    uniqueIndex('identities_external_key').on(t.workspaceId, t.connectorId, t.externalId),
    index('identities_user_idx').on(t.userId),
  ],
);

/**
 * An external person a collected ticket names whom nobody in the workspace is bound to — or a
 * ticket with no fixer at all (external_id null). Three ways out (06 §4.4).
 */
export const identityIssues = projectTable(
  'identity_issues',
  {
    ticketId: uuid().notNull(),
    connectorId: uuid().notNull(),
    externalId: text(),
    externalDisplay: text(),
    status: text().notNull().default('open'),
    resolution: text(),
    resolvedBy: uuid().references(() => users.id),
  },
  (t) => [
    foreignKey({
      name: 'identity_issues_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    foreignKey({
      name: 'identity_issues_connector_fk',
      columns: [t.workspaceId, t.connectorId],
      foreignColumns: [connectors.workspaceId, connectors.id],
    }),
    uniqueIndex('identity_issues_open_key')
      .on(t.ticketId, t.connectorId, sql`coalesce(external_id, '')`)
      .where(sql`status = 'open'`),
    enumCheck('identity_issues_status_check', 'status', IDENTITY_ISSUE_STATUSES),
    enumCheck('identity_issues_resolution_check', 'resolution', [
      'identity',
      'temp_override',
      'triage',
      'cancelled',
    ]),
  ],
);
