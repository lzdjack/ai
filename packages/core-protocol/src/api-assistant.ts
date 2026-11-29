// The ticket's AI and the Bot's questions (docs/06 §5.6, §11.3; 01 §3.4, §4).
// Answers are never HTML or markdown from the model: the server assembles MessageBlock[] (a tagged
// envelope: id, block_type, fallback_text, one typed payload) out of the model's plain text and the
// sources it named, each source checked against what the server handed it.
import { Type, type Static } from 'typebox';

/** What a source of an answer points at; the page turns it into a link to that place. */
export type CitationKind =
  'ticket' | 'delivery' | 'review' | 'diff' | 'log' | 'evidence' | 'question';

export interface Citation {
  /** the id the model was given, e.g. diff:2:demo-web/src/a.ts */
  ref: string;
  kind: CitationKind;
  /** shown on the link, e.g. GroupPicker.tsx:45-49 */
  label: string;
  round_no: number | null;
  /** diff: "<repo>/<path>"; log: the step's key; evidence: the screenshot's id */
  target: string | null;
  /** diff: the lines the answer is about */
  lines: { from: number; to: number } | null;
}

interface BlockBase {
  id: string;
  /** plain text for clients that do not know the block type */
  fallback_text: string;
}

export type MessageBlock =
  | (BlockBase & { block_type: 'text'; text: string })
  | (BlockBase & { block_type: 'citations'; items: Citation[] });

export const ASSISTANT_MESSAGE_STATUSES = ['pending', 'committed', 'failed'] as const;
export type AssistantMessageStatus = (typeof ASSISTANT_MESSAGE_STATUSES)[number];

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  /** user: one text block */
  blocks: MessageBlock[];
  status: AssistantMessageStatus;
  /** failed: why, as a code (ticket_ai.no_model, ticket_ai.model_failed …) */
  error: string | null;
  created_at: string;
}

/** GET /v1/workspaces/:ws/tickets/:id/ai: the caller's own conversation with this ticket's AI. */
export interface TicketAiThread {
  items: AssistantMessage[];
  /** an answer is on its way: the page waits for it before taking the next question */
  busy: boolean;
}

/** POST /v1/workspaces/:ws/tickets/:id/ai */
export const AskTicketAiRequest = Type.Object({
  text: Type.String({ minLength: 1, maxLength: 2000 }),
});
export type AskTicketAiRequest = Static<typeof AskTicketAiRequest>;

// ---------- the Bot's questions (06 §5.6, design PC-Bot提问回复) ----------

export const BOT_QUESTION_STATUSES = ['open', 'answered', 'cancelled'] as const;
export type BotQuestionStatus = (typeof BOT_QUESTION_STATUSES)[number];

export interface BotQuestionView {
  id: string;
  round_no: number;
  /** the step that asked, as its workflow version names it */
  step_title: string | null;
  title: string;
  why: string;
  tried: string | null;
  /** at most 4 ready answers */
  options: string[];
  status: BotQuestionStatus;
  answer: string | null;
  answered_by: string | null;
  asked_at: string;
  answered_at: string | null;
}

/** POST /v1/workspaces/:ws/tickets/:id/questions/:qid/answer */
export const AnswerQuestionRequest = Type.Object({
  answer: Type.String({ minLength: 1, maxLength: 2000 }),
});
export type AnswerQuestionRequest = Static<typeof AnswerQuestionRequest>;

/**
 * 「补充后让 Bot 重试」(06 §3.1 需要协助 → AI 修复中; 01 PC-执行日志报错): the step that stopped runs
 * again in the same round (earlier steps and the MR are kept); the note, if any, goes to it.
 */
export const RetryRoundRequest = Type.Object({
  note: Type.Optional(Type.String({ maxLength: 2000 })),
});
export type RetryRoundRequest = Static<typeof RetryRoundRequest>;
