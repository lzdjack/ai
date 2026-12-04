// The Bot's questions and the conversations with the AI (docs/06 §2.5 bot_questions, §2.13
// assistant_sessions / assistant_messages, §5.6, §11.3).
// A session is one person's: the ticket's AI keeps one per person and ticket (scope 'ticket'); the
// global assistant keeps its own with no project (scope 'global'), which is why the tables take a
// project only when there is one. What it wants to change waits in assistant_actions (06 §2.8).
import { sql } from 'drizzle-orm';
import {
  foreignKey,
  index,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import {
  ASSISTANT_ACTION_STATUSES,
  ASSISTANT_ACTION_TYPES,
  ASSISTANT_MESSAGE_STATUSES,
  type AssistantActionItem,
  BOT_QUESTION_STATUSES,
  type MessageBlock,
} from '@cloudcraft/core-protocol';
import { enumCheck, projectTable, projects, users, workspaceTable } from './tenant.ts';
import { rounds, tickets } from './tickets.ts';

/**
 * A question an AI step asked people (06 §5.6): the step ended, the round waits, and the answer sends
 * the flow back to that step. One per node run that asked.
 */
export const botQuestions = projectTable(
  'bot_questions',
  {
    ticketId: uuid().notNull(),
    roundId: uuid().notNull(),
    nodeRunId: uuid().notNull(),
    nodeKey: text().notNull(),
    /** the model's words, kept as asked */
    title: text().notNull(),
    why: text().notNull(),
    tried: text(),
    options: jsonb().$type<string[]>().notNull().default([]),
    /** screenshots it refers to (evidences.id), checked by the host and again by the server */
    evidenceRefs: jsonb().$type<string[]>().notNull().default([]),
    status: text().notNull().default('open'),
    answer: text(),
    answeredBy: uuid().references(() => users.id),
    answeredAt: timestamp({ withTimezone: true }),
    /** stays with the project it was asked in if the ticket moves (06 §2.5, §14.6 item 4) */
    visibilityScope: text().notNull().default('project_only'),
  },
  (t) => [
    foreignKey({
      name: 'bot_questions_round_fk',
      columns: [t.workspaceId, t.roundId],
      foreignColumns: [rounds.workspaceId, rounds.id],
    }),
    foreignKey({
      name: 'bot_questions_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    uniqueIndex('bot_questions_run_key').on(t.nodeRunId),
    index('bot_questions_ticket_idx').on(t.ticketId),
    enumCheck('bot_questions_status_check', 'status', BOT_QUESTION_STATUSES),
  ],
);

export const assistantSessions = workspaceTable(
  'assistant_sessions',
  {
    /** the ticket's project; null for the global assistant */
    projectId: uuid(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    scope: text().notNull(),
    ticketId: uuid(),
  },
  (t) => [
    foreignKey({
      name: 'assistant_sessions_project_fk',
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    foreignKey({
      name: 'assistant_sessions_ticket_fk',
      columns: [t.workspaceId, t.ticketId],
      foreignColumns: [tickets.workspaceId, tickets.id],
    }),
    uniqueIndex('assistant_sessions_ticket_key')
      .on(t.ticketId, t.userId)
      .where(sql`scope = 'ticket'`),
    enumCheck('assistant_sessions_scope_check', 'scope', ['ticket', 'global']),
  ],
  // a conversation, not a setting: no events; only its person reads it
  { audit: false, ownerColumn: 'user_id', mixedProject: true },
);

export const assistantMessages = workspaceTable(
  'assistant_messages',
  {
    sessionId: uuid().notNull(),
    projectId: uuid(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    role: text().notNull(),
    /** tagged envelope (06 §11.3); the user's question is one text block */
    blocks: jsonb().$type<MessageBlock[]>().notNull().default([]),
    status: text().notNull().default('committed'),
    /** failed: an error code */
    error: text(),
    /** assistant: the question it answers */
    replyTo: uuid(),
    model: text(),
    /** what the model proxy counted for this answer (06 §11.1) */
    usage: jsonb(),
    /** stays with the project it was asked in if the ticket moves (06 §2.5, §14.6 item 4) */
    visibilityScope: text().notNull().default('project_only'),
  },
  (t) => [
    foreignKey({
      name: 'assistant_messages_session_fk',
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [assistantSessions.workspaceId, assistantSessions.id],
    }),
    index('assistant_messages_session_idx').on(t.sessionId, t.createdAt),
    enumCheck('assistant_messages_role_check', 'role', ['user', 'assistant']),
    enumCheck('assistant_messages_status_check', 'status', ASSISTANT_MESSAGE_STATUSES),
  ],
  // definer: app_assistant_usage sums what the answers counted for a plugin, never their text
  { audit: false, ownerColumn: 'user_id', mixedProject: true, definerAccess: true },
);

/** One card item as stored: the view's fields plus what the card was made against. */
export interface StoredActionItem extends AssistantActionItem {
  /** the ticket's state when the card was made (rev, status, round, delivery digest, review rev) */
  digest: string;
  /** review_reject: what the review request carries */
  round_no?: number;
  delivery_digest?: string;
  review_rev?: number;
  /** review_reject, bot_instruct: the words handed to the Bot (the same on every item) */
  comment?: string;
  /** plugin_call: what is run */
  plugin?: StoredPluginCall;
  /** plugin_call, confirmed: the work item it runs under, also the call's id */
  call_id?: string;
}

export interface StoredPluginCall {
  module_id: string;
  module_name: string;
  tool: string;
  title: string;
  read_only: boolean;
  ticket_id: string | null;
  project_id: string;
  /** JSON text: what the card shows is what runs, to the letter */
  arguments: string;
  /** what the plugin calls its arguments, by name */
  titles: Record<string, string>;
}

/**
 * A confirm card of the global assistant or a ticket's AI (06 §2.8 assistant_actions, §11.3): a write
 * the model asked for, held until its person confirms it with the card's one-time token. Only its
 * person reads it. The writes it runs leave their own events (client_source 'global_ai' or
 * 'ticket_ai'); the card itself, like the conversation, does not.
 */
export const assistantActions = workspaceTable(
  'assistant_actions',
  {
    /** the answer that carries the card, and the block in it */
    messageId: uuid().notNull(),
    blockId: varchar({ length: 64 }).notNull(),
    /** the model's request this card holds (one per answer: the turn stops at the first write) */
    toolCallId: text().notNull(),
    actorUserId: uuid()
      .notNull()
      .references(() => users.id),
    actionType: text().notNull(),
    /** one ticket: that ticket; several: null (they are in items) */
    targetId: uuid(),
    items: jsonb().$type<StoredActionItem[]>().notNull().default([]),
    /** sha256 of the token valid now; a new one after a partial failure */
    tokenHash: text().notNull(),
    /** sha256 over the items' digests: confirming re-reads them and refuses a changed ticket */
    stateDigest: text().notNull(),
    /** silent: the card closes the turn; continue: the model goes on (not used yet) */
    resumeMode: text().notNull().default('silent'),
    status: text().notNull().default('pending'),
    /** request id of the writes this card ran (events.request_id) */
    opId: uuid().notNull(),
    executedBy: uuid().references(() => users.id),
    executedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      name: 'assistant_actions_message_fk',
      columns: [t.workspaceId, t.messageId],
      foreignColumns: [assistantMessages.workspaceId, assistantMessages.id],
    }),
    // one card per answer; a second card for the same ticket is held off under a lock (ALREADY_PENDING)
    uniqueIndex('assistant_actions_message_key').on(t.messageId),
    uniqueIndex('assistant_actions_token_key').on(t.tokenHash),
    index('assistant_actions_actor_idx').on(t.actorUserId, t.status),
    enumCheck('assistant_actions_type_check', 'action_type', ASSISTANT_ACTION_TYPES),
    enumCheck('assistant_actions_status_check', 'status', ASSISTANT_ACTION_STATUSES),
    enumCheck('assistant_actions_resume_check', 'resume_mode', ['silent', 'continue']),
  ],
  { audit: false, ownerColumn: 'actor_user_id' },
);
