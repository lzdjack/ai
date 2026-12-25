// 主对话里 AI 主动问的一句（docs/06 §16.20.1 第 20、27、41 条）：告诉全队、整理成 Skill、两个仓库放在一起。
// 读的时候现算，条件不满足就不在了；只有答过才记一笔，管多久以后再问。
import { Type, type Static } from 'typebox';
import { Nullable } from './schema-kit.ts';

const Uuid = Type.String({ format: 'uuid' });
const At = Type.String({ format: 'date-time' });
const Named = Type.Object({ id: Uuid, name: Type.String() });

export const AI_OFFER_KINDS = ['share', 'skill', 'together'] as const;
export type AiOfferKind = (typeof AI_OFFER_KINDS)[number];

/** 答的时候原样带回来 */
const id = Type.String({ minLength: 1, maxLength: 120 });

/** 要不要告诉全队的一件事 */
export const ShareOfferItem = Type.Object({
  memory_id: Uuid,
  rev: Type.Integer(),
  text: Type.String(),
  /** 说的是哪个地方；空 = 全团队 */
  place: Nullable(Type.String()),
});
export type ShareOfferItem = Static<typeof ShareOfferItem>;

export const AiOffer = Type.Union([
  /** 这几件事也告诉全队？答用 POST …/lessons/from-memories，「先不」用 …/ai/offers/answer */
  Type.Object({
    kind: Type.Literal('share'),
    id,
    /** 什么时候该问的：对话里按它排在哪 */
    at: At,
    items: Type.Array(ShareOfferItem),
  }),
  /** 一个项目记的多了，要不要整理成一份 Skill */
  Type.Object({
    kind: Type.Literal('skill'),
    id,
    at: At,
    project: Named,
    count: Type.Integer({ minimum: 1 }),
  }),
  /** 两个仓库总是一起改，要不要放在一起；同意就把 repo 放到 project */
  Type.Object({
    kind: Type.Literal('together'),
    id,
    at: At,
    repo: Named,
    other: Named,
    project: Named,
    tickets: Type.Integer({ minimum: 1 }),
  }),
]);
export type AiOffer = Static<typeof AiOffer>;
export type AiShareOffer = Extract<AiOffer, { kind: 'share' }>;
export const AiOfferList = Type.Object({
  items: Type.Array(AiOffer),
  next_cursor: Type.Null(),
  has_more: Type.Boolean(),
});
export type AiOfferList = Static<typeof AiOfferList>;

export const AnswerAiOfferRequest = Type.Object(
  { id, yes: Type.Boolean() },
  { additionalProperties: false },
);
export type AnswerAiOfferRequest = Static<typeof AnswerAiOfferRequest>;
/** 答应整理成 Skill 时：建好的那份草稿，和 AI 正在写它的话题 */
export const AnsweredAiOffer = Type.Object({
  skill_id: Nullable(Uuid),
  session_id: Nullable(Uuid),
});
export type AnsweredAiOffer = Static<typeof AnsweredAiOffer>;
