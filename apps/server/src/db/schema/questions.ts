// The Bot's questions (docs/06 §2.5 bot_questions, §5.6).
import { foreignKey, index, jsonb, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { BOT_QUESTION_STATUSES } from '@cloudcraft/core-protocol';
import { enumCheck, projectTable, users } from './tenant.ts';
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
