// The Bot's questions and what people may tell it (docs/06 §5.6; design PC-Bot提问回复).
import { Type, type Static } from 'typebox';
import { Nullable } from './schema-kit.ts';

/**
 * How words reach the Bot. supplement: to the Bot working on the round now (06 §5.5); reject: sends the
 * round back, the next round answers it; retry: the stopped step runs again with it.
 */
export type BotInstructWay = 'supplement' | 'reject' | 'retry';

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
