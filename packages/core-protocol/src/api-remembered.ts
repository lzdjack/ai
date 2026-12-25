// 「AI 记住的」契约（docs/06 §16.20.1 第 9～16、47 条）：全队共用的（shared_lessons）、只有本人的
// （memory_items）和本人记住的要求（constraints）拼成一个列表；改、删、点头走各自的写接口。
import { Type, type Static } from 'typebox';
import { Nullable, Page } from './schema-kit.ts';

const closed = { additionalProperties: false } as const;
const Uuid = Type.String({ format: 'uuid' });
const At = Type.String({ format: 'date-time' });
const Rev = Type.Integer({ minimum: 0 });

/** fix：修单和回答问题时用；triage：分单时用 */
export const LESSON_USES = ['fix', 'triage'] as const;
export type LessonUse = (typeof LESSON_USES)[number];
/** disabled：被新的一条换掉了 */
export const LESSON_STATUSES = ['pending', 'active', 'rejected', 'disabled'] as const;
export type LessonStatus = (typeof LESSON_STATUSES)[number];
/** 从哪学来的：对话、打回、问答反馈、告诉它代码在哪、自己写的 */
export const LESSON_SOURCES = ['chat', 'review', 'feedback', 'place', 'manual'] as const;
export type LessonSource = (typeof LESSON_SOURCES)[number];
/** 个人记忆要不要给全队用：suggested 等本人点头，点头之前别人看不到 */
export const AI_MEMORY_SHARES = ['private', 'suggested', 'declined'] as const;
export type AiMemoryShare = (typeof AI_MEMORY_SHARES)[number];

export const LESSON_TEXT_MAX = 300;
export const LESSON_MATCH_MAX = 60;
/** one character alone would take in tickets that have nothing to do with it */
export const LESSON_MATCH_MIN = 2;
/** 生效的上限：每个项目、全团队（修单用的），分单用的全空间合计 */
export const LESSON_ACTIVE_MAX = { project: 50, team: 30, triage: 100 } as const;
export const LESSON_PENDING_PER_USER_MAX = 10;
/** 同一范围同一用途里像到这个程度，默认换掉旧的 */
export const LESSON_SIMILAR_MIN = 0.6;

/** 这一轮带上的一条（rounds.lessons_snapshot）；via：开轮时带的、修单时自己查的、检查没过系统查的 */
export const LESSON_VIAS = ['start', 'recall', 'stuck'] as const;
export type LessonVia = (typeof LESSON_VIAS)[number];
export interface RoundLesson {
  id: string;
  text: string;
  scope: 'project' | 'team';
  via: LessonVia;
}

// ---------- 列表 ----------

export const REMEMBERED_KINDS = ['shared', 'mine', 'rule'] as const;
export type RememberedKind = (typeof REMEMBERED_KINDS)[number];
export const REMEMBERED_FILTERS = ['all', 'pending', 'mine'] as const;

export const RememberedQuery = Type.Object(
  {
    filter: Type.Optional(Type.Enum([...REMEMBERED_FILTERS])),
    q: Type.Optional(Type.String({ maxLength: 100 })),
    cursor: Type.Optional(
      Type.String({ pattern: '^[01]\\|[0-9T:.Z-]{20,32}\\|[0-9a-f-]{36}$', maxLength: 80 }),
    ),
  },
  closed,
);
export type RememberedQuery = Static<typeof RememberedQuery>;

/** 是哪一条：改、删、点头按 kind 走各自的写接口 */
export const RememberedRef = Type.Object({ kind: Type.Enum([...REMEMBERED_KINDS]), id: Uuid });
/** 从哪学来的，和当时的单子（只列本人看得到的） */
export const RememberedFrom = Type.Object({
  kind: Type.Enum([...LESSON_SOURCES]),
  ticket_refs: Type.Array(Type.String()),
});
export const RememberedRow = Type.Object({
  ref: RememberedRef,
  text: Type.String(),
  /** 什么时候用、谁用：按请求语言拼好，两端不自己判断 */
  scope_text: Type.String(),
  by: Nullable(
    Type.Object({
      user_id: Uuid,
      name: Type.String(),
      /** 已经离开这个空间 */
      left: Type.Boolean(),
    }),
  ),
  from: RememberedFrom,
  status: Type.Enum(['active', 'pending']),
  /** 近 60 天带在几张单上；只有本人的不算，为空 */
  used_60d: Nullable(Type.Integer({ minimum: 0 })),
  expires_at: Nullable(At),
  can: Type.Object({
    edit: Type.Boolean(),
    delete: Type.Boolean(),
    decide: Type.Boolean(),
  }),
  /** 等点头而我点不了时，能点头的人 */
  deciders: Type.Array(Type.String()),
  rev: Rev,
  updated_at: At,
});
export type RememberedRow = Static<typeof RememberedRow>;

export const RememberedList = Type.Object({
  ...Page(RememberedRow).properties,
  /** 我看得到的一共几条、其中几条等我点头（不受筛选和搜索影响） */
  total: Type.Integer({ minimum: 0 }),
  to_decide: Type.Integer({ minimum: 0 }),
});
export type RememberedList = Static<typeof RememberedList>;

// ---------- 全队共用的：提、改、点头 ----------

export const CreateLessonRequest = Type.Object(
  {
    /** 写了 match 时不用传，由系统拼 */
    text: Type.Optional(Type.String({ maxLength: 2000 })),
    /** 不传就是全队都用 */
    project_id: Type.Optional(Nullable(Uuid)),
    used_for: Type.Optional(Type.Enum([...LESSON_USES])),
    /** 分单用、说的是代码在哪：原单里逐字的一小段，要同时传 project_id 和 source_ticket_id */
    match: Type.Optional(Type.String({ minLength: 1, maxLength: LESSON_MATCH_MAX })),
    source_ticket_id: Type.Optional(Nullable(Uuid)),
    /** 换掉哪一条；不传就换掉最像的那条，传 null 两条都留 */
    replaces_id: Type.Optional(Nullable(Uuid)),
  },
  closed,
);
export type CreateLessonRequest = Static<typeof CreateLessonRequest>;

const Similar = Type.Object({ id: Uuid, text: Type.String() });
export const LessonRow = Type.Object({
  id: Uuid,
  text: Type.String(),
  status: Type.Enum([...LESSON_STATUSES]),
  used_for: Type.Enum([...LESSON_USES]),
  project_id: Nullable(Uuid),
  /** 生效时换掉的那条 */
  replaces: Nullable(Similar),
  rev: Rev,
});
export type LessonRow = Static<typeof LessonRow>;
/** 提的时候把很像的一起列出来；要别人点头的写上等谁 */
export const CreatedLesson = Type.Object({
  ...LessonRow.properties,
  similar: Type.Array(Similar),
  deciders: Type.Array(Type.String()),
});
export type CreatedLesson = Static<typeof CreatedLesson>;

export const UpdateLessonRequest = Type.Object(
  { text: Type.String({ maxLength: 2000 }), rev: Rev },
  closed,
);
export type UpdateLessonRequest = Static<typeof UpdateLessonRequest>;

/** 点头时可以改字，也可以改成两条都留 */
export const ApproveLessonRequest = Type.Object(
  {
    rev: Rev,
    text: Type.Optional(Type.String({ maxLength: 2000 })),
    replaces_id: Type.Optional(Nullable(Uuid)),
  },
  closed,
);
export type ApproveLessonRequest = Static<typeof ApproveLessonRequest>;

export const RejectLessonRequest = Type.Object(
  { rev: Rev, reason: Type.Optional(Nullable(Type.String({ maxLength: 200 }))) },
  closed,
);
export type RejectLessonRequest = Static<typeof RejectLessonRequest>;

export const DeleteLessonQuery = Type.Object({ rev: Rev }, closed);
export type DeleteLessonQuery = Static<typeof DeleteLessonQuery>;
