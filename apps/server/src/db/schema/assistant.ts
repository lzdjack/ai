// The Bot's questions and the conversations with the AI (docs/06 §2.5 bot_questions, §2.13
// assistant_sessions / assistant_messages, §5.6, §11.3).
// A session is one person's: the ticket's AI keeps one per person and ticket (scope 'ticket'); the
// global assistant (M2) will keep its own with no project (scope 'global'), which is why the tables
// take a project only when there is one.
import { sql } from 'drizzle-orm';
import { foreignKey, index, jsonb, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import {
  ASSISTANT_MESSAGE_STATUSES,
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
  { audit: false, ownerColumn: 'user_id', mixedProject: true },
);
