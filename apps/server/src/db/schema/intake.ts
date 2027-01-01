// Intake: triggers, collection runs, requests without a place yet (§16.20) and finding people
// (docs/06 §2.9, §4).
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
import {
  IDENTITY_ISSUE_STATUSES,
  REQUEST_ORIGINS,
  REQUEST_REASONS,
  REQUEST_STATUSES,
  TRIGGER_DEFAULTS,
  type FieldCondition,
  type RequestCandidate,
  type RequestEvidence,
  type RequestFields,
  type RequestPlace,
  type RequestQuestion,
  type SameEvidence,
} from '@cloudcraft/core-protocol';
import { connectors, secretItems } from './sources.ts';
import { deletion, enumCheck, projects, projectTable, users, workspaceTable } from './tenant.ts';
import { tickets } from './tickets.ts';

const ts = () => timestamp({ withTimezone: true });

/** Where a request's code is, and how it came to be there (§16.20.1 第 33～37 条). */
export interface StoredPlace {
  /** null: the last one was wrong and the right one is not known yet */
  project_id: string | null;
  by: RequestPlace['by'] | null;
  sure: boolean;
  /** 「不是这里」 was said of these: neither searched nor offered again */
  excluded?: string[];
  /** the AI looked for it: counted in 「第一次就找对」 (第 44 条) */
  searched?: true;
  /** how long the search took that found it */
  took_sec?: number;
  /** how often the AI that fixes it found it to be somewhere else */
  ai_moves?: number;
  moved?: { by: 'person' | 'ai'; at: string };
  /** looked for once more by itself, because some code could not be read the first time (第 34 条) */
  again?: true;
  /** handed over (第 38 条): how much of the words is its author's own */
  said?: number;
  /** its code is in a repository that is not connected yet, and how far connecting it is (第 40 条) */
  attach?: StoredAttach;
}

/**
 * Connecting the repository a request's code was found in. Each step may be done again: `repo` (it is in
 * the list), `write` (it has a project), `ticket`, `done`.
 */
export interface StoredAttach {
  step: 'repo' | 'write' | 'ticket' | 'done';
  connector_id: string;
  remote_id: string;
  /** as the platform had it last */
  path: string;
  repo_id?: string;
  project_id?: string;
  /** who said yes on the card; without one it goes by the grant */
  accepted_by?: string;
  /** whose grant it is connected under */
  granted_by?: string;
  /** failures in a row */
  tries?: number;
  /** it is connected, and nobody knows how to build it: stopped until a person fills that in */
  no_build?: boolean;
  /** what the search found, for the ticket to be made of */
  found: {
    sure: boolean;
    fields: Record<string, unknown>;
    session_id: string;
    turn: number | null;
    /** the calls the ticket's suggestions go back to */
    calls: [id: string, tool: string][];
    began_at: string;
    took_sec: number;
  };
}

/** What it was found by, and other places that fit (第 35 条). */
export interface StoredLeads {
  evidence: RequestEvidence[];
  others: RequestCandidate[];
  /** a few words of the report that name the place */
  phrase?: string;
  /** what the AI that fixed it saw before it said it is somewhere else (第 35 条「发现找错了自己换」) */
  clues?: string[];
}

/** Fixed with someone else's report, and what is known about being the same problem (06 §16.22 第 12 条). */
export interface StoredSame {
  /** who put it with the other one, and when; without `joined_to` as it was before it was taken apart */
  by?: 'ai' | 'person' | 'fix';
  at?: string;
  user_id?: string;
  evidence?: SameEvidence[];
  /** 合过来之前那张单上填的团队字段；留下的那张不自动补，写在对话里给人看 */
  filled?: { name: string; text: string }[];
  /** tickets that may be the same, at most two */
  maybe?: { ticket_id: string; why: string }[];
  /** the first request of tickets it is not the same as, said by a person */
  not_same?: string[];
  split_at?: string;
  /** the ticket it was taken apart from: a lead for the new one */
  split_from?: string;
  /** 「还没好」 of whoever said it first: the request made of the same words */
  again_id?: string;
  /** withdrawn on its platform */
  recalled_at?: string;
  /** when comparing it with what others said began, and the tickets that were there then */
  looked_at?: string;
  seen?: string[];
  /** those made meanwhile were looked at too; there is no third time */
  looked_again?: true;
  /** its author was told how it ended */
  told?: 'usable' | 'dropped';
}

/**
 * A trigger on one ticket-source connector (06 §4.1): one per project, and at most one that names no
 * project, whose reports the AI finds the code of (§16.20.1 第 46 条). `condition` is the plugin's
 * triggerSchema; the mappings turn raw values into the core's (06 §4.3). Reports that entered the
 * target state before collect_since are never collected (no flood of old tickets).
 */
export const triggers = workspaceTable(
  'triggers',
  {
    ...deletion(),
    projectId: uuid(),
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
      name: 'triggers_project_fk',
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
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
      .on(t.connectorId, sql`coalesce(project_id, workspace_id)`)
      .where(sql`deleted_at is null`),
    index('triggers_connector_idx').on(t.connectorId),
    enumCheck('triggers_mode_check', 'mode', ['poll', 'webhook']),
  ],
  { mixedProject: true },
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
 * A problem before anyone knows whose code it is (06 §16.20.1 第 30 条): written by a person, said to the AI
 * colleague, or collected (`item`: the report as the plugin normalised it; the same hand-over is one
 * row). The ticket is made once the place is known; the row stays as where it came from. Who may read
 * one is decided in request-service.ts, not by RLS: its author, whoever was asked, who manages projects.
 */
export const ticketRequests = workspaceTable(
  'ticket_requests',
  {
    ...deletion(),
    origin: text().notNull(),
    connectorId: uuid(),
    externalId: text(),
    deliveryKey: text(),
    item: jsonb(),
    text: text().notNull().default(''),
    createdBy: uuid().references(() => users.id),
    fields: jsonb().$type<RequestFields>().notNull().default({}),
    status: text().notNull(),
    reason: text(),
    place: jsonb().$type<StoredPlace>(),
    /** what was asked and the places offered (第 36 条) */
    question: jsonb().$type<RequestQuestion>(),
    askedUserId: uuid().references(() => users.id),
    /** whose permissions the search runs with (第 38 条); null: collected, the whole workspace */
    scopeUserId: uuid().references(() => users.id),
    /** files, lines and quotes found, handed to the AI that fixes it (第 35 条) */
    leads: jsonb().$type<StoredLeads>(),
    /** 「不是这里」: the ticket this one replaces (第 37 条) */
    movedFromTicketId: uuid(),
    askedCount: integer().notNull().default(0),
    ticketId: uuid(),
    /** the request it is fixed with: one of a ticket, never one that is itself joined (06 §16.22 第 13 条) */
    joinedTo: uuid(),
    same: jsonb().$type<StoredSame>(),
    decidedBy: uuid().references(() => users.id),
  },
  (t) => [
    foreignKey({
      name: 'ticket_requests_connector_fk',
      columns: [t.workspaceId, t.connectorId],
      foreignColumns: [connectors.workspaceId, connectors.id],
    }),
    foreignKey({
      name: 'ticket_requests_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    foreignKey({
      name: 'ticket_requests_moved_from_fk',
      columns: [t.workspaceId, t.movedFromTicketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    foreignKey({
      name: 'ticket_requests_joined_to_fk',
      columns: [t.workspaceId, t.joinedTo],
      foreignColumns: [t.workspaceId, t.id],
    }),
    index('ticket_requests_joined_to_idx')
      .on(t.workspaceId, t.joinedTo)
      .where(sql`joined_to is not null`),
    index('ticket_requests_ticket_idx')
      .on(t.workspaceId, t.ticketId)
      .where(sql`ticket_id is not null`),
    uniqueIndex('ticket_requests_delivery_key').on(
      t.workspaceId,
      t.connectorId,
      t.externalId,
      t.deliveryKey,
    ),
    index('ticket_requests_status_idx').on(t.workspaceId, t.status, t.createdAt),
    enumCheck('ticket_requests_origin_check', 'origin', REQUEST_ORIGINS),
    enumCheck('ticket_requests_status_check', 'status', REQUEST_STATUSES),
    enumCheck('ticket_requests_reason_check', 'reason', REQUEST_REASONS),
    check(
      'ticket_requests_collected_check',
      sql`(origin = 'collect') = (connector_id is not null and external_id is not null and delivery_key is not null and item is not null)`,
    ),
    check('ticket_requests_ticketed_check', sql`(status = 'ticketed') = (ticket_id is not null)`),
    check('ticket_requests_joined_check', sql`(status = 'joined') = (joined_to is not null)`),
    check('ticket_requests_waiting_check', sql`status <> 'waiting' or reason is not null`),
  ],
);

/**
 * A screenshot or recording given with a request (第 31 条). Making the ticket writes the evidence row
 * under the same id; both name the same file. One no request took is purged a day later.
 */
export const requestFiles = workspaceTable(
  'request_files',
  {
    requestId: uuid(),
    uploadedBy: uuid()
      .notNull()
      .references(() => users.id),
    name: text().notNull(),
    sha256: text().notNull(),
    contentType: text().notNull(),
    sizeBytes: integer().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'request_files_request_fk',
      columns: [t.workspaceId, t.requestId],
      foreignColumns: [ticketRequests.workspaceId, ticketRequests.id],
    }),
    index('request_files_request_idx').on(t.requestId),
    index('request_files_sha_idx').on(t.workspaceId, t.sha256),
  ],
  // definer: the purge of unused uploads and the check that a file is still used, across workspaces
  { unaudited: ['deleted_at'], definerAccess: true },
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
