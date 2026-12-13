// The ticket's AI, the global assistant (M2d-1) and the Bot's questions (docs/06 §2.8, §5.6, §11.3; 01 §3.4, §4).
// Answers are never HTML or markdown from the model: the server assembles MessageBlock[] (a tagged
// envelope: id, block_type, fallback_text, one typed payload) out of the model's plain text and the
// sources it named, each source checked against what the server handed it.
import { Type, type Static, type TSchema } from 'typebox';
import type { TicketStatus } from './api-tickets.ts';
import { AttachmentIds, TicketAttachment } from './api-attachments.ts';
import { Nullable } from './schema-kit.ts';

const Lines = Type.Object({ from: Type.Integer(), to: Type.Integer() });

/** What a source of an answer points at; the page turns it into a link to that place. */
export const CitationKind = Type.Enum([
  'ticket',
  'delivery',
  'review',
  'diff',
  'log',
  'evidence',
  'question',
  /** the global assistant (M2d-1): a release row, a ticket source's collection status */
  'release',
  'intake',
]);
export type CitationKind = Static<typeof CitationKind>;

export const Citation = Type.Object({
  /** the id the model was given, e.g. diff:2:demo-web/src/a.ts */
  ref: Type.String(),
  kind: CitationKind,
  /** shown on the link, e.g. GroupPicker.tsx:45-49 */
  label: Type.String(),
  round_no: Nullable(Type.Integer()),
  /** diff: "<repo>/<path>"; log: the step's key; evidence: the screenshot's id */
  target: Nullable(Type.String()),
  /** diff: the lines the answer is about */
  lines: Nullable(Lines),
  /** the global assistant: the ticket the source belongs to (the ticket's AI knows its ticket) */
  ticket_id: Type.Optional(Nullable(Type.String())),
});
export type Citation = Static<typeof Citation>;

// ---------- the global assistant's blocks (M2d-1, 06 §11.3) ----------

/** A ticket row of an answer: what a lookup tool read from the database, never the model's words. */
export const AssistantTicketRow = Type.Object({
  id: Type.String(),
  no: Type.String(),
  /** collected: what people call it on its source */
  external_key: Nullable(Type.String()),
  title: Type.String(),
  status: Type.Unsafe<TicketStatus>(Type.String()),
  priority: Type.String(),
  current_round: Type.Integer(),
  project_name: Nullable(Type.String()),
  /** the caller fixes it: in review it is theirs to review (「去审核」) */
  is_assignee: Type.Boolean(),
  /** a delivery step waits on the caller (retest, merge review) */
  waiting_on_me: Nullable(Type.Enum(['retest', 'merge_review'])),
});
export type AssistantTicketRow = Static<typeof AssistantTicketRow>;

/** One step the assistant ran while answering (a lookup), or one item of a confirmed action. */
export const ActionProgressStep = Type.Object({
  key: Type.String(),
  /** what it did, in the reader's words */
  label: Type.String(),
  status: Type.Enum(['pending', 'running', 'done', 'failed']),
  /** failed: why, as a code */
  error: Nullable(Type.String()),
});
export type ActionProgressStep = Static<typeof ActionProgressStep>;

/** A place in a ticket's code change, with the lines from the real diff and the model's words. */
export const CodeRef = Type.Object({
  ticket_id: Type.String(),
  ticket_no: Type.String(),
  round_no: Type.Integer(),
  repo: Type.String(),
  path: Type.String(),
  lines: Nullable(Lines),
  /** the new file's lines as the diff has them (unchanged and added lines) */
  snippet: Type.String(),
  explanation: Type.String(),
});
export type CodeRef = Static<typeof CodeRef>;

// ---------- confirm cards (assistant_actions, 06 §2.8, §11.3) ----------

/**
 * review_reject (the global assistant): send tickets back on their code review. bot_instruct (the
 * ticket's AI): hand the Bot what it should do next, the way the ticket's status allows. plugin_call
 * (the global assistant): run one tool of a plugin, about one ticket or project.
 */
export const ASSISTANT_ACTION_TYPES = ['review_reject', 'bot_instruct', 'plugin_call'] as const;
export type AssistantActionType = (typeof ASSISTANT_ACTION_TYPES)[number];

export const ASSISTANT_ACTION_STATUSES = [
  'pending',
  'executed',
  'partial_failed',
  'expired',
  'cancelled',
] as const;
export type AssistantActionStatus = (typeof ASSISTANT_ACTION_STATUSES)[number];

/**
 * supplement: to the Bot working on the round now (06 §5.5); reject: sends the round back, the next
 * round answers it; retry: the stopped step runs again with it.
 */
export const BotInstructWay = Type.Enum(['supplement', 'reject', 'retry']);
export type BotInstructWay = Static<typeof BotInstructWay>;

export const AssistantActionItem = Type.Object({
  /** the ticket; plugin_call about no ticket: the project */
  target_id: Type.String(),
  label: Type.String(),
  /** not included: held out when the card was made (not in review, not the caller's to review) */
  included: Type.Boolean(),
  /** the question named tickets and this is not one of them: shown as a red warning (06 §11.3) */
  off_target: Type.Boolean(),
  /** included: pending until run; skipped: held out */
  result: Type.Enum(['pending', 'done', 'failed', 'skipped']),
  /** failed or skipped: why, as a code */
  error: Nullable(Type.String()),
  /** plugin_call that ended: the plugin's own words, plain text (failed: what went wrong) */
  output: Type.Optional(Type.String()),
  /** bot_instruct: how it reaches the Bot */
  how: Type.Optional(BotInstructWay),
});
export type AssistantActionItem = Static<typeof AssistantActionItem>;

/** What a plugin_call card runs, as the plugin's manifest names it. */
export const AssistantPluginCall = Type.Object({
  module_name: Type.String(),
  title: Type.String(),
  /** what the plugin says of itself; nothing checks it */
  read_only: Type.Boolean(),
  /** about a ticket, else about a project */
  about: Type.Enum(['ticket', 'project']),
  arguments: Type.Array(Type.Object({ name: Type.String(), value: Type.String() })),
  /** confirmed, and the plugin has not answered yet */
  running: Type.Boolean(),
});
export type AssistantPluginCall = Static<typeof AssistantPluginCall>;

export const AssistantActionView = Type.Object({
  id: Type.String(),
  action_type: Type.Enum(ASSISTANT_ACTION_TYPES),
  status: Type.Enum(ASSISTANT_ACTION_STATUSES),
  /** the words handed to the Bot */
  comment: Nullable(Type.String()),
  items: Type.Array(AssistantActionItem),
  /** plugin_call */
  plugin: Type.Optional(AssistantPluginCall),
  expires_at: Type.String(),
  /**
   * pending or partial_failed: the one-time token that confirms this card (a new one after a partial
   * failure, for the items left); null once resolved. Never handed to the model.
   */
  token: Nullable(Type.String()),
  /** pending: a ticket on the card changed since it was made; confirming will be refused */
  drifted: Type.Boolean(),
});
export type AssistantActionView = Static<typeof AssistantActionView>;

const block = <T extends string, P extends Record<string, TSchema>>(type: T, props: P) =>
  Type.Object({
    id: Type.String(),
    /** plain text for clients that do not know the block type */
    fallback_text: Type.String(),
    block_type: Type.Literal(type),
    ...props,
  });

export const MessageBlock = Type.Union([
  block('text', { text: Type.String() }),
  block('citations', { items: Type.Array(Citation) }),
  block('ticket_list', { items: Type.Array(AssistantTicketRow) }),
  block('action_progress', { steps: Type.Array(ActionProgressStep) }),
  block('code_ref', CodeRef.properties),
  /**
   * stored with the action's id only; the thread fills `action` from assistant_actions each time it
   * is read, so the card always shows what the database says (06 §11.3)
   */
  block('confirm_card', { action_id: Type.String(), action: Type.Optional(AssistantActionView) }),
  /** a question's pictures (M3d-3): evidences to read */
  block('attachments', { items: Type.Array(TicketAttachment) }),
]);
export type MessageBlock = Static<typeof MessageBlock>;

/** POST /v1/workspaces/:ws/assistant/actions/:id/resolve */
export const ResolveAssistantActionRequest = Type.Object({
  decision: Type.Union([Type.Literal('confirm'), Type.Literal('cancel')]),
  token: Type.String({ minLength: 1, maxLength: 128 }),
});
export type ResolveAssistantActionRequest = Static<typeof ResolveAssistantActionRequest>;

export const ASSISTANT_MESSAGE_STATUSES = ['pending', 'committed', 'failed'] as const;
export type AssistantMessageStatus = (typeof ASSISTANT_MESSAGE_STATUSES)[number];

export const AssistantMessage = Type.Object({
  id: Type.String(),
  role: Type.Enum(['user', 'assistant']),
  /** user: one text block */
  blocks: Type.Array(MessageBlock),
  status: Type.Enum(ASSISTANT_MESSAGE_STATUSES),
  /** failed: why, as a code (ticket_ai.no_model, ticket_ai.model_failed …) */
  error: Nullable(Type.String()),
  created_at: Type.String(),
});
export type AssistantMessage = Static<typeof AssistantMessage>;

/** GET /v1/workspaces/:ws/tickets/:id/ai: the caller's own conversation with this ticket's AI. */
export const TicketAiThread = Type.Object({
  items: Type.Array(AssistantMessage),
  /** an answer is on its way: the page waits for it before taking the next question */
  busy: Type.Boolean(),
});
export type TicketAiThread = Static<typeof TicketAiThread>;

/**
 * GET /v1/workspaces/:ws/assistant[?session_id=]: the caller's global assistant conversation; without
 * an id the last one, when it was used within 24 hours.
 */
export interface GlobalAiThread {
  session_id: string | null;
  items: AssistantMessage[];
  busy: boolean;
}

/** POST /v1/workspaces/:ws/assistant */
export const AskGlobalAiRequest = Type.Object({
  text: Type.String({ minLength: 1, maxLength: 2000 }),
  /** go on with this conversation; left out: the last one when it was used within 24 hours */
  session_id: Type.Optional(Type.String({ format: 'uuid' })),
  /** start a new conversation instead */
  new_session: Type.Optional(Type.Boolean()),
});
export type AskGlobalAiRequest = Static<typeof AskGlobalAiRequest>;

/** GET /v1/workspaces/:ws/assistant/sessions: the caller's conversations, the latest first. */
export interface GlobalAiSession {
  id: string;
  /** its first question */
  title: string;
  updated_at: string;
}

/** POST /v1/workspaces/:ws/tickets/:id/ai */
export const AskTicketAiRequest = Type.Object({
  text: Type.String({ minLength: 1, maxLength: 2000 }),
  /** pictures that go with the question (M3d-3) */
  attachment_ids: Type.Optional(AttachmentIds),
});
export type AskTicketAiRequest = Static<typeof AskTicketAiRequest>;

// ---------- the Bot's questions (06 §5.6, design PC-Bot提问回复) ----------

export const BOT_QUESTION_STATUSES = ['open', 'answered', 'cancelled'] as const;
export type BotQuestionStatus = (typeof BOT_QUESTION_STATUSES)[number];

/** A screenshot under a question: what it shows is said by the host, not by the model. */
export const QuestionEvidence = Type.Object({
  id: Type.String(),
  round_no: Type.Integer(),
  /** before the fix or after it (the replay's side) */
  side: Type.Union([Type.Literal('base'), Type.Literal('head')]),
  /** the replay's own name of it */
  name: Type.String(),
  available: Type.Boolean(),
});
export type QuestionEvidence = Static<typeof QuestionEvidence>;

export const BotQuestionView = Type.Object({
  id: Type.String(),
  round_no: Type.Integer(),
  /** the step that asked, as its workflow version names it */
  step_title: Nullable(Type.String()),
  title: Type.String(),
  why: Type.String(),
  tried: Nullable(Type.String()),
  /** at most 4 ready answers */
  options: Type.Array(Type.String()),
  /** screenshots it refers to, checked to be this ticket's; url-less when the file was cleared */
  evidence: Type.Array(QuestionEvidence),
  status: Type.Enum(BOT_QUESTION_STATUSES),
  answer: Nullable(Type.String()),
  answered_by: Nullable(Type.String()),
  asked_at: Type.String(),
  answered_at: Nullable(Type.String()),
  /** 「同时保存为项目规则」: the draft Skill kept from the answer, null: not kept or deleted */
  rule_skill_id: Nullable(Type.String()),
});
export type BotQuestionView = Static<typeof BotQuestionView>;

/** POST /v1/workspaces/:ws/tickets/:id/questions/:qid/answer */
export const AnswerQuestionRequest = Type.Object({
  answer: Type.String({ minLength: 1, maxLength: 2000 }),
  /** keep question and answer as a draft rule of the project; nothing loads it until it is enabled */
  save_rule: Type.Optional(Type.Boolean()),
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
